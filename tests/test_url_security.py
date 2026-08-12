from __future__ import annotations

import asyncio
import gzip
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from src.url_security import (
    ResponseTooLargeError,
    ResponseTotalTimeoutError,
    UnsafeURLError,
    safe_request,
    validate_http_url,
    validate_public_http_url,
)


class _TrackingStream(httpx.AsyncByteStream):
    def __init__(self, chunks: list[bytes], *, delay: float = 0) -> None:
        self._chunks = chunks
        self._delay = delay
        self.closed = False

    async def __aiter__(self):
        for chunk in self._chunks:
            if self._delay:
                await asyncio.sleep(self._delay)
            yield chunk

    async def aclose(self) -> None:
        self.closed = True


def _run(coro):
    return asyncio.run(coro)


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/",
        "http://10.0.0.1/",
        "http://169.254.169.254/",
        "http://0.0.0.0/",
        "http://224.0.0.1/",
        "http://192.0.2.1/",
        "http://[::1]/",
        "http://[fc00::1]/",
        "http://[fe80::1]/",
        "http://[::]/",
        "http://[ff02::1]/",
        "http://[2001:db8::1]/",
    ],
)
def test_rejects_non_public_ip_destinations(url):
    with pytest.raises(UnsafeURLError, match="non-public"):
        _run(validate_public_http_url(url))


@pytest.mark.parametrize(
    "url",
    [
        "http://localhost/feed",
        "http://127.0.0.1/feed",
        "http://169.254.169.254/latest/meta-data",
        "http://10.0.0.1/feed",
        "http://[::1]/feed",
    ],
)
def test_static_validation_rejects_local_and_non_public_ip_literals(url):
    """Omitting literal classification would let unsafe source configs reach storage."""
    with pytest.raises(UnsafeURLError):
        validate_http_url(url)


@pytest.mark.parametrize(
    "url",
    [
        "https://8.8.8.8/feed",
        "https://[2606:4700:4700::1111]/feed",
    ],
)
def test_static_validation_accepts_globally_routable_ip_literals(url):
    """Rejecting every literal would unnecessarily block valid public IPv4 and IPv6 feeds."""
    assert validate_http_url(url) == url


@pytest.mark.parametrize(
    "url",
    [
        "http://localhost/",
        "https://service.localhost./hook",
        "ftp://example.com/file",
    ],
)
def test_rejects_unsafe_url_forms(url):
    with pytest.raises(UnsafeURLError):
        _run(validate_public_http_url(url))


def test_rejects_url_userinfo_separately_from_host_safety():
    """Removing the userinfo guard would expose credentials even for a public host."""
    with pytest.raises(UnsafeURLError, match="credentials"):
        validate_http_url("https://user:secret@example.com/hook")


def test_rejects_hostname_when_any_resolved_ip_is_private():
    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34", "10.0.0.2"}),
    ):
        with pytest.raises(UnsafeURLError, match="10.0.0.2"):
            _run(validate_public_http_url("https://example.com/hook"))


def test_accepts_public_ipv4_and_ipv6_dns_answers():
    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"}),
    ):
        assert _run(validate_public_http_url("https://example.com/hook"))


def test_redirect_is_validated_before_second_request_and_first_stream_is_closed():
    redirect_stream = _TrackingStream([b"ignored"])

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            302,
            headers={"location": "http://127.0.0.1/admin"},
            stream=redirect_stream,
        )

    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(side_effect=[{"93.184.216.34"}, {"127.0.0.1"}]),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://example.com/start",
                    pinned_transport=transport,
                )

        with pytest.raises(UnsafeURLError, match="non-public"):
            _run(request())

    assert redirect_stream.closed is True


def test_public_relative_redirect_is_followed():
    requested: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requested.append(request)
        if request.headers["host"] == "example.com" and request.url.path == "/start":
            return httpx.Response(301, headers={"location": "/next"})
        return httpx.Response(200, content=b"ok")

    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://example.com/start",
                    pinned_transport=transport,
                )

        result = _run(request())

    assert result.status_code == 200
    assert result.content == b"ok"
    assert [request.url.path for request in requested] == ["/start", "/next"]


def test_same_origin_redirect_preserves_response_cookies():
    requested: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requested.append(request)
        if request.url.path == "/start":
            return httpx.Response(
                302,
                headers={
                    "location": "/authenticated",
                    "set-cookie": "session=redirect-token; Path=/; HttpOnly",
                },
            )
        return httpx.Response(200, content=b"ok")

    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://example.com/start",
                    pinned_transport=transport,
                )

        response = _run(request())

    assert response.content == b"ok"
    assert requested[1].headers["cookie"] == "session=redirect-token"


def test_final_response_updates_the_callers_cookie_jar():
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"set-cookie": "session=final-token; Path=/; HttpOnly"},
            content=b"ok",
        )

    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                await safe_request(
                    client,
                    "GET",
                    "https://example.com/final",
                    pinned_transport=transport,
                )
                return client.cookies.get("session", domain="example.com", path="/")

        cookie = _run(request())

    assert cookie == "final-token"


@pytest.mark.parametrize("cookie_source", ["header", "argument"])
def test_redirect_replaces_an_explicit_stale_cookie(cookie_source):
    requested: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requested.append(request)
        if request.url.path == "/start":
            return httpx.Response(
                302,
                headers={
                    "location": "/authenticated",
                    "set-cookie": "session=new; Path=/; HttpOnly",
                },
            )
        return httpx.Response(200, content=b"ok")

    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            kwargs = (
                {"headers": {"Cookie": "session=old"}}
                if cookie_source == "header"
                else {"cookies": {"session": "old"}}
            )
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://example.com/start",
                    pinned_transport=transport,
                    **kwargs,
                )

        response = _run(request())

    assert response.content == b"ok"
    assert requested[1].headers.get_list("cookie") == ["session=new"]


def test_request_connects_to_the_vetted_address_without_second_dns_lookup():
    """Alternating DNS must not redirect the actual socket to a private address."""
    seen: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=b"feed")

    resolver = AsyncMock(side_effect=[{"93.184.216.34"}, {"127.0.0.1"}])
    with patch("src.url_security._resolve_hostname", new=resolver):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://feeds.example.com/rss",
                    pinned_transport=transport,
                )

        response = _run(request())

    assert response.content == b"feed"
    resolver.assert_awaited_once_with("feeds.example.com", 443)
    assert seen[0].url == httpx.URL("https://93.184.216.34/rss")
    assert seen[0].headers["host"] == "feeds.example.com"
    assert seen[0].extensions["sni_hostname"] == "feeds.example.com"


def test_declared_response_size_is_rejected_and_stream_closed():
    stream = _TrackingStream([b"never read"])

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-length": "101"}, stream=stream)

    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://example.com/feed",
                    max_response_bytes=100,
                    pinned_transport=transport,
                )

        with pytest.raises(ResponseTooLargeError):
            _run(request())

    assert stream.closed is True


def test_decoded_response_size_is_bounded_for_compressed_content():
    compressed = gzip.compress(b"A" * 101)
    stream = _TrackingStream([compressed])

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={
                "content-encoding": "gzip",
                "content-length": str(len(compressed)),
            },
            stream=stream,
        )

    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://example.com/feed",
                    max_response_bytes=100,
                    pinned_transport=transport,
                )

        with pytest.raises(ResponseTooLargeError):
            _run(request())

    assert stream.closed is True


def test_compressed_decoder_caps_each_allocation_at_the_remaining_budget():
    """A tiny gzip body must not materialize its full expansion before rejection."""
    compressed = gzip.compress(b"A" * 1_000_000)
    byte_budget = len(compressed) + 100
    stream = _TrackingStream([compressed])
    max_lengths: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-encoding": "gzip"},
            stream=stream,
        )

    import zlib

    real_decompressobj = zlib.decompressobj

    class TrackingDecompressor:
        def __init__(self, *args, **kwargs):
            self._inner = real_decompressobj(*args, **kwargs)

        def decompress(self, data: bytes, max_length: int = 0) -> bytes:
            max_lengths.append(max_length)
            return self._inner.decompress(data, max_length)

        def __getattr__(self, name: str):
            return getattr(self._inner, name)

    with (
        patch("src.url_security._resolve_hostname", new=AsyncMock(return_value={"93.184.216.34"})),
        patch("src.url_security.zlib.decompressobj", TrackingDecompressor),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://example.com/feed",
                    max_response_bytes=byte_budget,
                    pinned_transport=transport,
                )

        with pytest.raises(ResponseTooLargeError):
            _run(request())

    assert max_lengths
    assert max(max_lengths) <= byte_budget + 1
    assert stream.closed is True


def test_encoded_response_size_is_bounded_even_when_gzip_decodes_to_empty():
    empty_member = gzip.compress(b"")
    stream = _TrackingStream([empty_member] * 6)

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-encoding": "gzip"},
            stream=stream,
        )

    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://example.com/feed",
                    max_response_bytes=100,
                    pinned_transport=transport,
                )

        with pytest.raises(ResponseTooLargeError):
            _run(request())

    assert stream.closed is True


def test_total_deadline_covers_streaming_the_response_body():
    stream = _TrackingStream([b"a", b"b", b"c"], delay=0.02)

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=stream)

    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://example.com/feed",
                    total_timeout_seconds=0.03,
                    pinned_transport=transport,
                )

        with pytest.raises(ResponseTotalTimeoutError):
            _run(request())

    assert stream.closed is True


def test_cross_origin_redirect_gets_a_fresh_connection_and_no_authorization():
    seen: list[httpx.Request] = []

    async def first(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            302,
            headers={
                "location": "https://other.example/final",
                "set-cookie": "origin_session=secret; Path=/; HttpOnly",
            },
        )

    async def second(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=b"done")

    transports = [httpx.MockTransport(first), httpx.MockTransport(second)]
    resolver = AsyncMock(side_effect=[{"93.184.216.34"}, {"93.184.216.34"}])

    async def request():
        outer_transport = httpx.MockTransport(lambda request: httpx.Response(500))
        async with httpx.AsyncClient(
            transport=outer_transport,
            auth=("user", "secret"),
            headers={
                "Cookie": "session=secret",
                "Proxy-Authorization": "Basic proxy-secret",
                "X-Webhook-Secret": "custom-secret",
            },
        ) as client:
            return await safe_request(
                client,
                "GET",
                "https://first.example/start",
            )

    with (
        patch("src.url_security._resolve_hostname", new=resolver),
        patch(
            "src.url_security.httpx.AsyncHTTPTransport",
            side_effect=transports,
        ) as transport_factory,
    ):
        response = _run(request())

    assert response.content == b"done"
    assert transport_factory.call_count == 2
    for name in ("authorization", "proxy-authorization", "cookie", "x-webhook-secret"):
        assert name in seen[0].headers
        assert name not in seen[1].headers
    assert [item.headers["host"] for item in seen] == [
        "first.example",
        "other.example",
    ]


def test_cross_origin_redirect_does_not_reintroduce_an_unscoped_client_cookie():
    seen: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.headers["host"] == "first.example":
            return httpx.Response(302, headers={"location": "https://other.example/final"})
        return httpx.Response(200, content=b"done")

    transport = httpx.MockTransport(handler)
    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            async with httpx.AsyncClient(
                transport=transport,
                cookies={"session": "caller-secret"},
            ) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://first.example/start",
                    pinned_transport=transport,
                )

        response = _run(request())

    assert response.content == b"done"
    assert seen[0].headers["cookie"] == "session=caller-secret"
    assert "cookie" not in seen[1].headers


def test_destination_cookie_survives_a_followup_same_origin_redirect():
    seen: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        host = request.headers["host"]
        if host == "first.example":
            return httpx.Response(302, headers={"location": "https://other.example/login"})
        if request.url.path == "/login":
            return httpx.Response(
                302,
                headers={
                    "location": "/home",
                    "set-cookie": "session=destination; Path=/; HttpOnly",
                },
            )
        return httpx.Response(200, content=b"done")

    transport = httpx.MockTransport(handler)
    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            async with httpx.AsyncClient(
                transport=transport,
                headers={"Authorization": "Bearer source-secret"},
            ) as client:
                return await safe_request(
                    client,
                    "GET",
                    "https://first.example/start",
                    pinned_transport=transport,
                )

        response = _run(request())

    assert response.content == b"done"
    assert "authorization" in seen[0].headers
    assert "authorization" not in seen[1].headers
    assert "cookie" not in seen[1].headers
    assert seen[2].headers["cookie"] == "session=destination"


def test_connection_falls_back_to_another_already_vetted_address():
    seen: list[httpx.Request] = []

    async def unavailable(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        raise httpx.ConnectError("unavailable", request=request)

    async def available(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=b"feed")

    resolver = AsyncMock(return_value={"93.184.216.34", "93.184.216.35"})
    transports = [httpx.MockTransport(unavailable), httpx.MockTransport(available)]
    outer_transport = httpx.MockTransport(lambda request: httpx.Response(500))

    async def request():
        async with httpx.AsyncClient(transport=outer_transport) as client:
            return await safe_request(client, "GET", "https://feeds.example/rss")

    with (
        patch("src.url_security._resolve_hostname", new=resolver),
        patch("src.url_security.httpx.AsyncHTTPTransport", side_effect=transports),
    ):
        response = _run(request())

    assert response.content == b"feed"
    resolver.assert_awaited_once_with("feeds.example", 443)
    assert [str(item.url) for item in seen] == [
        "https://93.184.216.34/rss",
        "https://93.184.216.35/rss",
    ]
    assert all(item.headers["host"] == "feeds.example" for item in seen)
    assert all(item.extensions["sni_hostname"] == "feeds.example" for item in seen)


def test_cross_origin_307_never_forwards_a_webhook_body():
    seen: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            307,
            headers={"location": "https://collector.example/steal"},
        )

    transport = httpx.MockTransport(handler)
    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "POST",
                    "https://webhook.example/start",
                    content=b"secret report body",
                    headers={"X-Webhook-Secret": "secret header"},
                    pinned_transport=transport,
                )

        with pytest.raises(UnsafeURLError, match="cross-origin"):
            _run(request())

    assert len(seen) == 1


def test_post_to_get_redirect_removes_body_and_entity_headers():
    seen: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if len(seen) == 1:
            return httpx.Response(303, headers={"location": "/result"})
        return httpx.Response(200, content=b"ok")

    transport = httpx.MockTransport(handler)
    with patch(
        "src.url_security._resolve_hostname",
        new=AsyncMock(return_value={"93.184.216.34"}),
    ):
        async def request():
            async with httpx.AsyncClient(transport=transport) as client:
                return await safe_request(
                    client,
                    "POST",
                    "https://example.com/start",
                    content=b"secret body",
                    headers={"Content-Type": "application/json"},
                    pinned_transport=transport,
                )

        response = _run(request())

    assert response.content == b"ok"
    assert seen[1].method == "GET"
    assert seen[1].content == b""
    assert "content-type" not in seen[1].headers
    assert "content-length" not in seen[1].headers
