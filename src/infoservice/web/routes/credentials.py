from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select

from src.infoservice.credentials import delete_deepseek_key, save_deepseek_key
from src.infoservice.db.models import LLMCredential
from src.infoservice.web.dependencies import (
    AuthenticatedContext,
    get_authenticated_context,
)
from src.infoservice.web.schemas import (
    DeepSeekCredentialRequest,
    DeepSeekCredentialStatus,
)


router = APIRouter(prefix="/credentials/deepseek")


@router.get("", response_model=DeepSeekCredentialStatus)
async def get_deepseek_credential(
    context: AuthenticatedContext = Depends(get_authenticated_context),
) -> DeepSeekCredentialStatus:
    credential = (
        await context.session.execute(
            select(
                LLMCredential.key_mask,
                LLMCredential.validation_status,
                LLMCredential.last_validated_at,
            ).where(
                LLMCredential.user_id == context.user.id,
                LLMCredential.provider == "deepseek",
            )
        )
    ).one_or_none()
    if credential is None:
        return DeepSeekCredentialStatus(present=False)
    return DeepSeekCredentialStatus(
        present=True,
        key_mask=credential.key_mask,
        validation_status=credential.validation_status.value,
        last_validated_at=credential.last_validated_at,
    )


@router.put("", response_model=DeepSeekCredentialStatus)
async def put_deepseek_credential(
    payload: DeepSeekCredentialRequest,
    request: Request,
    context: AuthenticatedContext = Depends(get_authenticated_context),
) -> DeepSeekCredentialStatus:
    key = payload.key.get_secret_value()
    credential = await save_deepseek_key(
        context.session,
        context.user,
        key,
        request.app.state.credential_cipher,
        request.app.state.deepseek_verifier,
    )
    return DeepSeekCredentialStatus(
        present=True,
        key_mask=credential.key_mask,
        validation_status=credential.validation_status.value,
        last_validated_at=credential.last_validated_at,
    )


@router.delete("", status_code=204)
async def delete_deepseek_credential(
    context: AuthenticatedContext = Depends(get_authenticated_context),
) -> Response:
    await delete_deepseek_key(context.session, context.user)
    return Response(status_code=204)
