"""Shared DeepSeek credential lifecycle operations."""

from __future__ import annotations

import asyncio

from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.db.models import CredentialStatus, LLMCredential, Report, User
from src.infoservice.db.repositories.credentials import (
    CreateCredential,
    CredentialRepository,
)
from src.infoservice.llm.deepseek import DeepSeekVerifier
from src.infoservice.security.credentials import CredentialCipher


DEEPSEEK_PROVIDER = "deepseek"
DEEPSEEK_MODEL = "deepseek-v4-flash"


def encrypt_deepseek_key(cipher: CredentialCipher, key: str) -> tuple[str, str]:
    """Return encrypted storage data and a safe display mask for ``key``."""
    return cipher.encrypt(key), cipher.mask(key)


async def save_deepseek_key(
    session: AsyncSession,
    user: User,
    key: str,
    cipher: CredentialCipher,
    verifier: DeepSeekVerifier,
) -> LLMCredential:
    """Verify and persist one user's DeepSeek key without owning the transaction."""
    await asyncio.to_thread(verifier.verify, key)
    ciphertext, key_mask = encrypt_deepseek_key(cipher, key)
    credential = await CredentialRepository(session).upsert(
        user.id,
        CreateCredential(
            provider=DEEPSEEK_PROVIDER,
            model=DEEPSEEK_MODEL,
            ciphertext=ciphertext.encode(),
            key_mask=key_mask,
        ),
    )
    credential.validation_status = CredentialStatus.UNKNOWN
    credential.last_validated_at = None
    await session.execute(
        update(Report).where(Report.user_id == user.id).values(enabled=True)
    )
    return credential


async def delete_deepseek_key(session: AsyncSession, user: User) -> bool:
    """Delete one user's DeepSeek key and disable only that user's reports."""
    credential_id = await session.scalar(
        delete(LLMCredential)
        .where(
            LLMCredential.user_id == user.id,
            LLMCredential.provider == DEEPSEEK_PROVIDER,
        )
        .returning(LLMCredential.id)
    )
    if credential_id is None:
        return False
    await session.execute(
        update(Report).where(Report.user_id == user.id).values(enabled=False)
    )
    await session.flush()
    return True
