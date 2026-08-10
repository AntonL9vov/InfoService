import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from ..db.session import create_session_factory
from ..llm.deepseek import DeepSeekVerifier
from ..security.credentials import CredentialCipher
from ..settings import Settings
from .body_limit import RequestBodyLimitMiddleware
from .errors import install_error_handlers
from .routes import api_router


def create_app(settings: Settings | None = None) -> FastAPI:
    """Create the API-only application for the Telegram Mini App."""
    resolved = settings or Settings()
    app = FastAPI(
        title="InfoService Mini App",
        docs_url=None if resolved.mini_app_url else "/docs",
        redoc_url=None,
    )
    app.state.settings = resolved
    app.state.session_factory = create_session_factory(resolved.database_url)
    app.state.credential_cipher = CredentialCipher(
        resolved.app_encryption_key.get_secret_value()
    )
    app.state.deepseek_verifier = DeepSeekVerifier()
    install_error_handlers(app)

    # Buffer and bound the body before FastAPI resolves request models or auth.
    app.add_middleware(
        RequestBodyLimitMiddleware,
        max_body_bytes=resolved.mini_app_max_request_body_bytes,
    )

    if resolved.mini_app_origin:
        # Starlette also includes CORS-safelisted headers in preflight responses.
        app.add_middleware(
            CORSMiddleware,
            allow_origins=[str(resolved.mini_app_origin).rstrip("/")],
            allow_credentials=False,
            allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
            allow_headers=["Authorization", "Content-Type", "ngrok-skip-browser-warning"],
        )

    @app.get("/healthz", include_in_schema=False)
    async def healthz() -> dict[str, str]:
        return {"status": "ok", "role": "web"}

    app.include_router(api_router)

    return app


def main() -> None:
    uvicorn.run(
        "src.infoservice.web.app:create_app",
        factory=True,
        host="0.0.0.0",
        port=8000,
    )
