import asyncio
import json

from fastapi.testclient import TestClient

from src.infoservice.settings import Settings
from src.infoservice.web.app import create_app


def make_settings(**overrides: object) -> Settings:
    return Settings(
        database_url="postgresql+asyncpg://user:password@localhost/infoservice",
        telegram_bot_token="telegram-token",
        app_encryption_key="MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
        **overrides,
    )


def test_healthz_is_public():
    client = TestClient(create_app(settings=make_settings()))

    assert client.get("/healthz").json() == {"status": "ok", "role": "web"}


def test_cors_allows_only_configured_pages_origin():
    client = TestClient(
        create_app(settings=make_settings(mini_app_origin="https://infoservice.pages.dev"))
    )

    allowed = client.options(
        "/api/v1/bootstrap",
        headers={
            "Origin": "https://infoservice.pages.dev",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization,ngrok-skip-browser-warning",
        },
    )
    rejected = client.options(
        "/api/v1/bootstrap",
        headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"},
    )

    assert allowed.headers["access-control-allow-origin"] == "https://infoservice.pages.dev"
    assert "access-control-allow-credentials" not in allowed.headers
    assert allowed.headers["access-control-allow-methods"] == "GET, POST, PATCH, PUT, DELETE, OPTIONS"
    # Starlette adds CORS-safelisted headers; only the three application headers
    # configured in create_app are Authorization, Content-Type, and ngrok's header.
    assert allowed.headers["access-control-allow-headers"] == (
        "Accept, Accept-Language, Authorization, Content-Language, Content-Type, "
        "ngrok-skip-browser-warning"
    )
    assert "access-control-allow-origin" not in rejected.headers


def test_docs_are_disabled_when_mini_app_url_is_configured():
    client = TestClient(
        create_app(settings=make_settings(mini_app_url="https://infoservice.pages.dev"))
    )

    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404


def test_declared_oversized_body_is_rejected_before_auth_with_cors_headers():
    origin = "https://infoservice.pages.dev"
    client = TestClient(
        create_app(
            settings=make_settings(
                mini_app_origin=origin,
                mini_app_max_request_body_bytes=32,
            )
        )
    )

    response = client.post(
        "/api/v1/reports",
        content=b"x" * 33,
        headers={"Content-Type": "application/json", "Origin": origin},
    )

    assert response.status_code == 413
    assert response.json() == {
        "error": {
            "code": "request_too_large",
            "message": "Размер запроса превышает допустимый",
        }
    }
    assert response.headers["access-control-allow-origin"] == origin


def test_chunked_oversized_body_is_counted_without_content_length():
    client = TestClient(
        create_app(settings=make_settings(mini_app_max_request_body_bytes=32))
    )

    response = client.post(
        "/api/v1/reports",
        content=iter([b"x" * 20, b"y" * 20]),
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "request_too_large"


def test_missing_content_length_is_counted_by_outer_asgi_boundary():
    app = create_app(settings=make_settings(mini_app_max_request_body_bytes=8))
    sent: list[dict] = []
    received = False

    async def receive():
        nonlocal received
        if received:
            return {"type": "http.disconnect"}
        received = True
        return {"type": "http.request", "body": b"123456789", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": "/api/v1/reports",
        "raw_path": b"/api/v1/reports",
        "query_string": b"",
        "headers": [(b"content-type", b"application/json")],
        "client": ("127.0.0.1", 1234),
        "server": ("testserver", 443),
    }

    asyncio.run(app(scope, receive, send))

    start = next(message for message in sent if message["type"] == "http.response.start")
    body = b"".join(
        message.get("body", b"")
        for message in sent
        if message["type"] == "http.response.body"
    )
    assert start["status"] == 413
    assert json.loads(body)["error"]["code"] == "request_too_large"


def test_fragmented_zero_length_body_cannot_bypass_the_outer_memory_boundary():
    app = create_app(settings=make_settings(mini_app_max_request_body_bytes=8))
    sent: list[dict] = []
    receive_calls = 0

    async def receive():
        nonlocal receive_calls
        receive_calls += 1
        if receive_calls <= 1_025:
            return {"type": "http.request", "body": b"", "more_body": True}
        return {"type": "http.request", "body": b"{}", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": "/api/v1/reports",
        "raw_path": b"/api/v1/reports",
        "query_string": b"",
        "headers": [(b"content-type", b"application/json")],
        "client": ("127.0.0.1", 1234),
        "server": ("testserver", 443),
    }

    asyncio.run(app(scope, receive, send))

    start = next(message for message in sent if message["type"] == "http.response.start")
    assert start["status"] == 413
    assert receive_calls <= 1_025


def test_invalid_content_length_fails_closed_without_echoing_body():
    client = TestClient(
        create_app(settings=make_settings(mini_app_max_request_body_bytes=32))
    )
    secret = "submitted-secret-value"

    response = client.post(
        "/api/v1/reports",
        content=secret,
        headers={"Content-Length": "invalid", "Content-Type": "application/json"},
    )

    assert response.status_code == 413
    assert secret not in response.text
