from __future__ import annotations

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.db.repositories.reports import CreateReport, ReportRepository, UpdateReport
from src.infoservice.db.repositories.users import UserRepository
from src.infoservice.errors import Conflict, LimitExceeded, NotFound


@pytest_asyncio.fixture
async def user_a(session: AsyncSession):
    return await UserRepository(session).get_or_create(10001, 10001)


@pytest_asyncio.fixture
async def user_b(session: AsyncSession):
    return await UserRepository(session).get_or_create(10002, 10002)


@pytest_asyncio.fixture
async def report_repo(session: AsyncSession) -> ReportRepository:
    return ReportRepository(session)


@pytest.mark.asyncio
async def test_get_owned_hides_foreign_report(report_repo, user_a, user_b):
    report = await report_repo.create(user_a.id, CreateReport(name="AI"))

    with pytest.raises(NotFound, match="Отчёт не найден"):
        await report_repo.get_owned(report.id, user_b.id)


@pytest.mark.asyncio
async def test_report_limit_is_enforced(report_repo, user_a):
    for index in range(5):
        await report_repo.create(user_a.id, CreateReport(name=f"R{index}"))

    with pytest.raises(LimitExceeded, match="5"):
        await report_repo.create(user_a.id, CreateReport(name="R6"))


@pytest.mark.asyncio
async def test_report_update_can_explicitly_clear_custom_instruction(report_repo, user_a):
    """Treating explicit None as an omitted update would make instructions impossible to clear."""
    report = await report_repo.create(
        user_a.id,
        CreateReport(name="AI", custom_instruction="Keep this only until cleared"),
    )

    updated = await report_repo.update(
        report.id,
        user_a.id,
        UpdateReport(custom_instruction=None),
    )

    assert updated.custom_instruction is None


@pytest.mark.asyncio
async def test_get_or_create_rejects_cross_linked_user_mapping(session: AsyncSession):
    repository = UserRepository(session)
    await repository.get_or_create(10001, 10001)
    await repository.get_or_create(10002, 10002)

    with pytest.raises(Conflict, match="Этот чат уже привязан к другому пользователю"):
        await repository.get_or_create(10001, 10002)


@pytest.mark.asyncio
async def test_get_by_telegram_user_id_returns_only_the_existing_owner(session: AsyncSession):
    """Removing the owner filter or auto-creating a record breaks this lookup."""
    repository = UserRepository(session)
    owner = await repository.get_or_create(10001, 10001)

    assert await repository.get_by_telegram_user_id(10001) is owner

    with pytest.raises(NotFound, match="Пользователь не найден"):
        await repository.get_by_telegram_user_id(99999)
