"""Outer ASGI request-body resource boundary."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from starlette.responses import JSONResponse


ASGIMessage = dict[str, Any]
Receive = Callable[[], Awaitable[ASGIMessage]]
Send = Callable[[ASGIMessage], Awaitable[None]]
_MAX_BODY_CHUNKS = 1_024


class RequestBodyLimitMiddleware:
    """Reject oversized HTTP bodies before authentication or JSON parsing."""

    def __init__(self, app: Any, *, max_body_bytes: int) -> None:
        if max_body_bytes <= 0:
            raise ValueError("max_body_bytes must be positive")
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def _reject(self, scope: dict[str, Any], receive: Receive, send: Send) -> None:
        response = JSONResponse(
            status_code=413,
            content={
                "error": {
                    "code": "request_too_large",
                    "message": "Размер запроса превышает допустимый",
                }
            },
        )
        await response(scope, receive, send)

    def _declared_length(self, scope: dict[str, Any]) -> int | None:
        values = [
            value.decode("latin-1").strip()
            for name, value in scope.get("headers", [])
            if name.lower() == b"content-length"
        ]
        if not values:
            return None
        if len(values) != 1 or not values[0].isascii() or not values[0].isdigit():
            raise ValueError("invalid content length")
        return int(values[0], 10)

    async def __call__(self, scope: dict[str, Any], receive: Receive, send: Send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        try:
            declared_length = self._declared_length(scope)
        except ValueError:
            await self._reject(scope, receive, send)
            return
        if declared_length is not None and declared_length > self.max_body_bytes:
            await self._reject(scope, receive, send)
            return

        body = bytearray()
        actual_length = 0
        chunk_count = 0
        complete = False
        terminal_message: ASGIMessage | None = None
        while True:
            message = await receive()
            if message.get("type") != "http.request":
                terminal_message = message
                break
            chunk_count += 1
            if chunk_count > _MAX_BODY_CHUNKS:
                await self._reject(scope, receive, send)
                return
            chunk = message.get("body", b"")
            actual_length += len(chunk)
            if actual_length > self.max_body_bytes:
                await self._reject(scope, receive, send)
                return
            body.extend(chunk)
            if not message.get("more_body", False):
                complete = True
                break

        replay_messages: list[ASGIMessage] = []
        if chunk_count:
            replay_messages.append(
                {
                    "type": "http.request",
                    "body": bytes(body),
                    "more_body": not complete,
                }
            )
        if terminal_message is not None:
            replay_messages.append(terminal_message)
        iterator = iter(replay_messages)

        async def replay() -> ASGIMessage:
            try:
                return next(iterator)
            except StopIteration:
                return await receive()

        await self.app(scope, replay, send)
