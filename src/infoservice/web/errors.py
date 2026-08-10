from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError
from starlette.exceptions import HTTPException

from src.infoservice.errors import Conflict, LimitExceeded, NotFound
from src.infoservice.llm.deepseek import (
    CredentialVerificationUnavailable,
    InvalidCredential,
)

from .auth import InvalidTelegramInitData


class ApiError(BaseModel):
    code: str
    message: str
    fields: dict[str, str] | None = None


def _response(status_code: int, error: ApiError) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"error": error.model_dump(mode="json", exclude_none=True)},
    )


def _validation_fields(errors: list[dict[str, Any]]) -> dict[str, str]:
    fields: dict[str, str] = {}
    for error in errors:
        location = [str(item) for item in error.get("loc", ()) if item not in {"body", "query", "path"}]
        field = ".".join(location) or "request"
        fields.setdefault(field, "Некорректное значение")
    return fields


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(InvalidCredential)
    async def invalid_credential_handler(
        request: Request, exc: InvalidCredential
    ) -> JSONResponse:
        return _response(
            422,
            ApiError(
                code="invalid_credential",
                message="Ключ DeepSeek отклонён провайдером",
            ),
        )

    @app.exception_handler(CredentialVerificationUnavailable)
    async def unavailable_credential_handler(
        request: Request, exc: CredentialVerificationUnavailable
    ) -> JSONResponse:
        return _response(
            503,
            ApiError(
                code="credential_verification_unavailable",
                message="Не удалось проверить ключ. Повторите попытку позже",
            ),
        )

    @app.exception_handler(InvalidTelegramInitData)
    async def invalid_telegram_handler(request: Request, exc: InvalidTelegramInitData) -> JSONResponse:
        return _response(401, ApiError(code="invalid_telegram_auth", message="Откройте Mini App заново"))

    @app.exception_handler(NotFound)
    async def not_found_handler(request: Request, exc: NotFound) -> JSONResponse:
        return _response(404, ApiError(code="not_found", message=str(exc)))

    @app.exception_handler(LimitExceeded)
    async def limit_handler(request: Request, exc: LimitExceeded) -> JSONResponse:
        return _response(409, ApiError(code="limit_exceeded", message=str(exc)))

    @app.exception_handler(Conflict)
    async def conflict_handler(request: Request, exc: Conflict) -> JSONResponse:
        return _response(409, ApiError(code="conflict", message=str(exc)))

    @app.exception_handler(RequestValidationError)
    async def request_validation_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
        return _response(
            422,
            ApiError(
                code="validation_error",
                message="Проверьте введённые данные",
                fields=_validation_fields(exc.errors()),
            ),
        )

    @app.exception_handler(ValidationError)
    async def pydantic_validation_handler(request: Request, exc: ValidationError) -> JSONResponse:
        return _response(
            422,
            ApiError(
                code="validation_error",
                message="Проверьте введённые данные",
                fields=_validation_fields(exc.errors()),
            ),
        )

    @app.exception_handler(HTTPException)
    async def http_error_handler(request: Request, exc: HTTPException) -> JSONResponse:
        errors = {
            400: ("bad_request", "Некорректный запрос"),
            404: ("not_found", "Ресурс не найден"),
            405: ("method_not_allowed", "Метод не поддерживается"),
        }
        code, message = errors.get(exc.status_code, ("request_error", "Не удалось выполнить запрос"))
        return _response(exc.status_code, ApiError(code=code, message=message))

    @app.exception_handler(Exception)
    async def unknown_error_handler(request: Request, exc: Exception) -> JSONResponse:
        return _response(500, ApiError(code="internal_error", message="Не удалось выполнить запрос"))
