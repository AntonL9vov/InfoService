"""SSRF-safe HTTP URL validation and request execution."""

from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
import zlib
from collections.abc import Mapping
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx


class UnsafeURLError(ValueError):
    """Raised when a URL may target a non-public network resource."""


class ResponseTooLargeError(httpx.HTTPError):
    """Raised when an HTTP response exceeds its configured byte budget."""


class ResponseTotalTimeoutError(httpx.TimeoutException):
    """Raised when an HTTP request exceeds its total wall-clock deadline."""


DEFAULT_MAX_REDIRECTS = 5
DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
DEFAULT_TOTAL_TIMEOUT_SECONDS = 30.0
_REDIRECT_STATUSES = {301, 302, 303, 307, 308}
_ENTITY_KWARGS = {"content", "data", "files", "json"}
_ENVIRONMENT_PLACEHOLDER_RE = re.compile(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}")


def reject_environment_placeholders(url: str) -> str:
    """Reject shell-style environment selectors at untrusted URL boundaries."""
    if _ENVIRONMENT_PLACEHOLDER_RE.search(url):
        raise UnsafeURLError("Environment placeholders are not allowed in URLs")
    return url


def _is_non_public_address(
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> bool:
    return (
        not address.is_global
        or address.is_loopback
        or address.is_private
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        or address.is_unspecified
    )


def validate_http_url(url: str) -> str:
    """Validate the non-network portions of an HTTP(S) URL."""
    reject_environment_placeholders(url)
    try:
        parsed = urlsplit(url)
        port = parsed.port
    except ValueError as exc:
        raise UnsafeURLError(f"Invalid URL: {exc}") from exc

    if parsed.scheme.lower() not in {"http", "https"}:
        raise UnsafeURLError("URL must use http or https")
    if not parsed.hostname:
        raise UnsafeURLError("URL has no hostname")
    if parsed.username is not None or parsed.password is not None:
        raise UnsafeURLError("URL must not contain embedded credentials")
    if port is not None and not 1 <= port <= 65535:
        raise UnsafeURLError("URL port is out of range")

    hostname = parsed.hostname.rstrip(".").lower()
    if hostname == "localhost" or hostname.endswith(".localhost"):
        raise UnsafeURLError("localhost destinations are not allowed")
    try:
        literal_address = ipaddress.ip_address(hostname)
    except ValueError:
        pass
    else:
        if _is_non_public_address(literal_address):
            raise UnsafeURLError("URL host is a non-public IP address")
    return url


async def _resolve_hostname(hostname: str, port: int) -> set[str]:
    try:
        literal = ipaddress.ip_address(hostname)
    except ValueError:
        try:
            results = await asyncio.to_thread(
                socket.getaddrinfo,
                hostname,
                port,
                type=socket.SOCK_STREAM,
            )
        except socket.gaierror as exc:
            raise UnsafeURLError(f"Could not resolve hostname: {hostname}") from exc
        return {str(result[4][0]) for result in results}
    return {str(literal)}


async def validate_public_http_url(url: str) -> str:
    """Resolve a URL hostname and require every result to be globally routable."""
    await _resolve_public_http_url(url)
    return url


async def _resolve_public_http_url(url: str) -> tuple[str, ...]:
    """Validate *url* and return the exact public addresses vetted for a request."""
    validate_http_url(url)
    parsed = urlsplit(url)
    hostname = parsed.hostname or ""
    addresses = await _resolve_hostname(
        hostname.rstrip("."),
        parsed.port or (443 if parsed.scheme.lower() == "https" else 80),
    )
    if not addresses:
        raise UnsafeURLError("Hostname resolved to no addresses")

    vetted: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    for address in addresses:
        try:
            ip = ipaddress.ip_address(address.split("%", 1)[0])
        except ValueError as exc:
            raise UnsafeURLError("Resolver returned an invalid address") from exc
        if _is_non_public_address(ip):
            raise UnsafeURLError(f"Destination resolves to a non-public address: {address}")
        vetted.append(ip)

    # A stable order makes the chosen connection target predictable without
    # performing another DNS lookup between validation and connection.
    vetted.sort(key=lambda address: (address.version, int(address)))
    return tuple(str(address) for address in vetted)


def _without_entity(kwargs: Mapping[str, Any]) -> dict[str, Any]:
    result = {key: value for key, value in kwargs.items() if key not in _ENTITY_KWARGS}
    if "headers" in result:
        headers = httpx.Headers(result["headers"])
        for name in ("content-length", "content-type", "transfer-encoding"):
            headers.pop(name, None)
        result["headers"] = headers
    return result


def _without_cross_origin_secrets(kwargs: Mapping[str, Any]) -> dict[str, Any]:
    result = dict(kwargs)
    # Caller-defined header names are arbitrary (for example X-Webhook-Secret),
    # so a generic transport cannot safely distinguish public metadata from
    # credentials. Rebuild cross-origin requests without caller headers.
    result.pop("headers", None)
    result.pop("auth", None)
    result.pop("cookies", None)
    return result


def _origin(url: httpx.URL) -> tuple[str, str, int]:
    return (url.scheme, url.host.rstrip("."), url.port or (443 if url.scheme == "https" else 80))


def _materialized_response(
    response: httpx.Response,
    *,
    content: bytes,
    original_request: httpx.Request,
) -> httpx.Response:
    decoded_headers = [
        (name, value)
        for name, value in response.headers.multi_items()
        if name.lower() not in {"content-encoding", "content-length", "transfer-encoding"}
    ]
    return httpx.Response(
        response.status_code,
        headers=decoded_headers,
        content=content,
        request=original_request,
        extensions=response.extensions,
    )


def _extract_response_cookies(
    cookies: httpx.Cookies,
    response: httpx.Response,
    *,
    original_request: httpx.Request,
) -> None:
    """Persist cookies against the validated hostname, not the pinned IP."""
    cookie_response = httpx.Response(
        response.status_code,
        headers=response.headers,
        request=original_request,
    )
    cookies.extract_cookies(cookie_response)


def _domain_scoped_cookies(cookies: httpx.Cookies) -> httpx.Cookies:
    """Exclude caller cookies that are valid for every host after an origin change."""
    scoped = httpx.Cookies()
    for cookie in cookies.jar:
        if cookie.domain:
            scoped.jar.set_cookie(cookie)
    return scoped


class _BoundedGzipDecoder:
    """Incrementally decode gzip without allocating past the caller's budget."""

    def __init__(self) -> None:
        self._decoder = zlib.decompressobj(zlib.MAX_WBITS | 16)
        self._saw_input = False

    def decode(self, data: bytes, remaining: int) -> bytes:
        pending = data
        decoded: list[bytes] = []
        decoded_length = 0

        while pending:
            if self._decoder.eof:
                # RFC 1952 permits concatenated gzip members.
                self._decoder = zlib.decompressobj(zlib.MAX_WBITS | 16)
            self._saw_input = True
            try:
                chunk = self._decoder.decompress(
                    pending,
                    remaining - decoded_length + 1,
                )
            except zlib.error as exc:
                raise httpx.DecodingError("Invalid gzip response body") from exc
            if decoded_length + len(chunk) > remaining:
                raise ResponseTooLargeError(
                    "HTTP response exceeds the configured size limit"
                )
            decoded.append(chunk)
            decoded_length += len(chunk)

            if self._decoder.unconsumed_tail:
                pending = self._decoder.unconsumed_tail
                continue
            if self._decoder.unused_data:
                pending = self._decoder.unused_data
                continue
            break

        return b"".join(decoded)

    def finish(self) -> None:
        if not self._saw_input or not self._decoder.eof:
            raise httpx.DecodingError("Incomplete gzip response body")


async def _read_bounded_response(
    response: httpx.Response,
    *,
    max_response_bytes: int,
    original_request: httpx.Request,
) -> httpx.Response:
    declared_length = response.headers.get("content-length")
    if declared_length is not None:
        try:
            parsed_length = int(declared_length, 10)
        except ValueError as exc:
            raise ResponseTooLargeError("HTTP response has an invalid size declaration") from exc
        if parsed_length < 0 or parsed_length > max_response_bytes:
            raise ResponseTooLargeError("HTTP response exceeds the configured size limit")

    content_encoding = response.headers.get("content-encoding", "").strip().lower()
    if content_encoding not in {"", "identity", "gzip", "x-gzip"}:
        raise httpx.DecodingError("Unsupported HTTP content encoding")
    decoder = _BoundedGzipDecoder() if content_encoding in {"gzip", "x-gzip"} else None

    content = bytearray()
    encoded_length = 0
    actual_length = 0

    def append_raw_chunk(raw_chunk: bytes) -> None:
        nonlocal actual_length, encoded_length
        encoded_length += len(raw_chunk)
        if encoded_length > max_response_bytes:
            raise ResponseTooLargeError("HTTP response exceeds the configured size limit")
        chunk = decoder.decode(raw_chunk, max_response_bytes - actual_length) if decoder else raw_chunk
        actual_length += len(chunk)
        if actual_length > max_response_bytes:
            raise ResponseTooLargeError("HTTP response exceeds the configured size limit")
        if chunk:
            content.extend(chunk)

    # Mock/custom transports may return an already materialized response even
    # when ``send(stream=True)`` is requested. Real network responses stay on
    # the streaming branch, which is the security boundary used in production.
    if response.is_stream_consumed:
        append_raw_chunk(response.content)
    else:
        async for raw_chunk in response.aiter_raw():
            append_raw_chunk(raw_chunk)
    if decoder is not None:
        decoder.finish()
    return _materialized_response(
        response,
        content=bytes(content),
        original_request=original_request,
    )


async def _safe_request_with_deadline(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    max_redirects: int,
    max_response_bytes: int,
    pinned_transport: httpx.AsyncBaseTransport | None,
    kwargs: Mapping[str, Any],
) -> httpx.Response:
    current_method = method.upper()
    current_url = url
    current_kwargs = dict(kwargs)
    allow_client_secrets = True
    redirect_cookies = httpx.Cookies(client.cookies)

    for redirect_count in range(max_redirects + 1):
        vetted_addresses = await _resolve_public_http_url(current_url)
        original_url = httpx.URL(current_url)
        original_host = original_url.host.rstrip(".")
        for address_index, vetted_address in enumerate(vetted_addresses):
            pinned_url = original_url.copy_with(host=vetted_address)
            request_kwargs = dict(current_kwargs)
            supplied_extensions = dict(request_kwargs.pop("extensions", {}) or {})
            if original_url.scheme == "https":
                supplied_extensions["sni_hostname"] = original_host

            auth = request_kwargs.pop("auth", httpx.USE_CLIENT_DEFAULT)
            request = client.build_request(
                current_method,
                original_url,
                extensions=supplied_extensions,
                **request_kwargs,
            )
            if not allow_client_secrets:
                request.headers.clear()
            if redirect_count > 0:
                # HTTPX redirect semantics discard any explicit Cookie header
                # or per-request cookie overlay and rebuild from the jar after
                # applying Set-Cookie from the previous response.
                request.headers.pop("cookie", None)
                cookies = (
                    redirect_cookies
                    if allow_client_secrets
                    else _domain_scoped_cookies(redirect_cookies)
                )
                cookies.set_cookie_header(request)
            # Only advertise an encoding that the bounded decoder can process
            # incrementally. This prevents an optional brotli/zstd decoder from
            # materializing an unbounded expansion inside HTTPX.
            request.headers["Accept-Encoding"] = "gzip"
            original_request = httpx.Request(
                current_method,
                original_url,
                headers=request.headers,
            )
            request.url = pinned_url
            request.headers["Host"] = original_url.netloc.decode("ascii")

            transport = pinned_transport or httpx.AsyncHTTPTransport(
                trust_env=client.trust_env,
                retries=0,
            )
            async with httpx.AsyncClient(
                transport=transport,
                timeout=client.timeout,
                trust_env=False,
            ) as isolated_client:
                request_auth = (
                    auth
                    if auth is not httpx.USE_CLIENT_DEFAULT
                    else client.auth if allow_client_secrets else None
                )
                try:
                    response = await isolated_client.send(
                        request,
                        stream=True,
                        follow_redirects=False,
                        auth=request_auth,
                    )
                except (httpx.ConnectError, httpx.ConnectTimeout):
                    if address_index + 1 < len(vetted_addresses):
                        continue
                    raise
                _extract_response_cookies(
                    client.cookies,
                    response,
                    original_request=original_request,
                )
                _extract_response_cookies(
                    redirect_cookies,
                    response,
                    original_request=original_request,
                )
                try:
                    if response.status_code not in _REDIRECT_STATUSES:
                        return await _read_bounded_response(
                            response,
                            max_response_bytes=max_response_bytes,
                            original_request=original_request,
                        )

                    location = response.headers.get("location")
                    if not location:
                        return await _read_bounded_response(
                            response,
                            max_response_bytes=max_response_bytes,
                            original_request=original_request,
                        )
                    if redirect_count == max_redirects:
                        raise UnsafeURLError("Too many redirects")

                    next_url = httpx.URL(urljoin(current_url, location))
                    cross_origin = _origin(next_url) != _origin(original_url)
                    converts_to_get = response.status_code == 303 or (
                        response.status_code in {301, 302}
                        and current_method == "POST"
                    )
                    if cross_origin:
                        preserves_entity = not converts_to_get and (
                            current_method not in {"GET", "HEAD"}
                            or any(key in current_kwargs for key in _ENTITY_KWARGS)
                        )
                        if preserves_entity:
                            raise UnsafeURLError(
                                "A cross-origin redirect cannot preserve a request body"
                            )
                        current_kwargs = _without_cross_origin_secrets(
                            current_kwargs
                        )
                        allow_client_secrets = False
                    current_url = str(next_url)
                    if converts_to_get:
                        current_method = "GET"
                        current_kwargs = _without_entity(current_kwargs)
                finally:
                    await response.aclose()
            break

    raise UnsafeURLError("Too many redirects")


async def safe_request(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    max_redirects: int = DEFAULT_MAX_REDIRECTS,
    max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
    total_timeout_seconds: float = DEFAULT_TOTAL_TIMEOUT_SECONDS,
    pinned_transport: httpx.AsyncBaseTransport | None = None,
    **kwargs,
) -> httpx.Response:
    """Fetch a bounded response through a DNS-pinned, SSRF-safe request chain."""
    if max_redirects < 0:
        raise ValueError("max_redirects must not be negative")
    if max_response_bytes <= 0:
        raise ValueError("max_response_bytes must be positive")
    if total_timeout_seconds <= 0:
        raise ValueError("total_timeout_seconds must be positive")

    try:
        async with asyncio.timeout(total_timeout_seconds):
            return await _safe_request_with_deadline(
                client,
                method,
                url,
                max_redirects=max_redirects,
                max_response_bytes=max_response_bytes,
                pinned_transport=pinned_transport,
                kwargs=kwargs,
            )
    except TimeoutError as exc:
        raise ResponseTotalTimeoutError("HTTP response deadline exceeded") from exc
