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
