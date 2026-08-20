"""Owner-scoped report viewing, quick actions, and history callbacks.

All configuration (creating, editing, deleting reports, sources, and
credentials) lives in the Mini App; the bot keeps only high-frequency
actions next to delivered reports.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import UUID

from aiogram import F, Router, html
from aiogram.filters import Command
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.bot.keyboards import report_list_menu, report_menu
from src.infoservice.bot.messages_ru import (HISTORY_EMPTY, MANUAL_RUN_COOLDOWN, MANUAL_RUN_UNAVAILABLE,
    REPORT_NOT_FOUND, REPORTS_MENU, REPORTS_MENU_EMPTY, SCORES_EMPTY, SCORES_HEADER)
from src.infoservice.db.models import LLMCredential, Report, ReportRun, RunStatus
from src.infoservice.db.repositories.reports import ReportRepository
from src.infoservice.db.repositories.manual_runs import ManualRunRepository, ManualRunResult
from src.infoservice.errors import NotFound
from src.infoservice.settings import Settings

router = Router(name="reports")


def callback_report_id(data: str | None) -> UUID | None:
    try:
        return UUID((data or "").rsplit(":", 1)[1])
    except (ValueError, IndexError, AttributeError):
        return None


async def _owned(callback: CallbackQuery, session: AsyncSession, user, report_id: UUID):
    try:
        return await ReportRepository(session).get_owned(report_id, user.id)
    except NotFound:
        await callback.answer(REPORT_NOT_FOUND, show_alert=True)
        return None


def _mini_app_url(settings: Settings) -> str | None:
    return str(settings.mini_app_url) if settings.mini_app_url else None


def _report_list(reports, settings: Settings) -> tuple[str, InlineKeyboardMarkup]:
    text = REPORTS_MENU if reports else REPORTS_MENU_EMPTY
    return text, report_list_menu(reports, _mini_app_url(settings))


@router.message(Command("reports"))
async def reports_command(message: Message, state: FSMContext, session, user, settings: Settings) -> None:
    await state.clear()
    reports = await ReportRepository(session).list_owned(user.id)
    text, markup = _report_list(reports, settings)
    await message.answer(text, reply_markup=markup)


@router.callback_query(F.data == "reports")
async def list_reports(callback: CallbackQuery, session: AsyncSession, user, settings: Settings) -> None:
    await callback.answer()
    reports = await ReportRepository(session).list_owned(user.id)
    text, markup = _report_list(reports, settings)
    await callback.message.answer(text, reply_markup=markup)


@router.callback_query(F.data.startswith("report:view:"))
async def view_report(callback: CallbackQuery, session: AsyncSession, user, settings: Settings) -> None:
    report_id = callback_report_id(callback.data)
    if report_id is None:
        await callback.answer(REPORT_NOT_FOUND, show_alert=True)
        return
    report = await _owned(callback, session, user, report_id)
    if report is None:
        return
    await callback.answer()
    status = "включён" if report.enabled else "выключен"
    await callback.message.answer(
        f"{report.name}\nСтатус: {status} · Порог: {report.ai_score_threshold}",
        reply_markup=report_menu(str(report.id), _mini_app_url(settings)),
    )


async def completed_history(session: AsyncSession, user_id, report_id: UUID):
    await ReportRepository(session).get_owned(report_id, user_id)
    rows = await session.execute(select(ReportRun).where(ReportRun.report_id == report_id).order_by(ReportRun.created_at.desc()).limit(20))
    return rows.scalars().all()


@router.callback_query(F.data.startswith("report:history:"))
async def report_history(callback: CallbackQuery, session: AsyncSession, user) -> None:
    report_id = callback_report_id(callback.data)
    try:
        history = await completed_history(session, user.id, report_id) if report_id else []
    except NotFound:
        await callback.answer(REPORT_NOT_FOUND, show_alert=True); return
    await callback.answer()
    if not history:
        await callback.message.answer(HISTORY_EMPTY); return
    buttons = [[InlineKeyboardButton(text=f"Повторить {run.created_at:%d.%m %H:%M}", callback_data=f"report:resend:{run.id}")]
               for run in history if run.status == RunStatus.SUCCEEDED and run.result_markdown and run.created_at >= datetime.now(timezone.utc) - timedelta(days=30)]
    await callback.message.answer("\n".join(f"{run.status}: {run.created_at:%d.%m %H:%M}" for run in history), reply_markup=InlineKeyboardMarkup(inline_keyboard=buttons) if buttons else None)


@router.callback_query(F.data.startswith("report:scores:"))
async def report_scores(callback: CallbackQuery, session: AsyncSession, user) -> None:
    report_id = callback_report_id(callback.data)
    if report_id is None or await _owned(callback, session, user, report_id) is None:
        return
    await callback.answer()
    run = await session.scalar(
        select(ReportRun)
        .where(ReportRun.report_id == report_id, ReportRun.status == RunStatus.SUCCEEDED, ReportRun.score_debug.is_not(None))
        .order_by(ReportRun.created_at.desc())
        .limit(1)
    )
    if run is None or not run.score_debug:
        await callback.message.answer(SCORES_EMPTY)
        return
    lines = [SCORES_HEADER]
    for entry in run.score_debug:
        marker = "✅" if entry.get("selected") else "▫️"
        title = html.quote(str(entry.get("title", ""))[:80])
        reason = html.quote(str(entry.get("reason", ""))[:200])
        lines.append(f"{marker} {entry.get('score', 0)} — {title}\n{reason}")
    await callback.message.answer("\n\n".join(lines), parse_mode="HTML")


@router.callback_query(F.data.startswith("report:run:"))
async def manual_run(callback: CallbackQuery, session: AsyncSession, user) -> None:
    report_id = callback_report_id(callback.data)
    try:
        if report_id is None:
            raise NotFound(REPORT_NOT_FOUND)
        credential = await session.scalar(select(LLMCredential.id).where(LLMCredential.user_id == user.id, LLMCredential.provider == "deepseek"))
        if credential is None:
            await callback.answer(MANUAL_RUN_UNAVAILABLE, show_alert=True); return
        now = datetime.now(timezone.utc)
        outcome = await ManualRunRepository(session).enqueue(user.id, report_id, now)
        if outcome is ManualRunResult.COOLDOWN:
            await callback.answer(MANUAL_RUN_COOLDOWN, show_alert=True); return
    except NotFound:
        await callback.answer(REPORT_NOT_FOUND, show_alert=True); return
    await callback.answer()
    await callback.message.answer("Запуск поставлен в очередь.")


@router.callback_query(F.data.startswith("report:resend:"))
async def resend_run(callback: CallbackQuery, session: AsyncSession, user) -> None:
    run_id = callback_report_id(callback.data)
    if run_id is None:
        await callback.answer(REPORT_NOT_FOUND, show_alert=True); return
    run = await session.scalar(select(ReportRun).join(Report).where(ReportRun.id == run_id, Report.user_id == user.id))
    if run is None or run.status != RunStatus.SUCCEEDED or not run.result_markdown or run.created_at < datetime.now(timezone.utc) - timedelta(days=30):
        await callback.answer(REPORT_NOT_FOUND, show_alert=True); return
    await callback.answer()
    await callback.message.answer(run.result_markdown)
