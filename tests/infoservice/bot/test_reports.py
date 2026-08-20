from types import SimpleNamespace
from uuid import uuid4

import pytest

from src.infoservice.bot.handlers import reports
from src.infoservice.bot.keyboards import main_menu, report_list_menu, report_menu


def _settings(url: str | None = "https://app.example.com"):
    return SimpleNamespace(mini_app_url=url)


def _buttons(markup):
    return [button for row in markup.inline_keyboard for button in row]


def test_main_menu_opens_mini_app_instead_of_wizards():
    buttons = _buttons(main_menu("https://app.example.com"))

    web_app_urls = [button.web_app.url for button in buttons if button.web_app]
    assert web_app_urls == ["https://app.example.com/"]
    callbacks = [button.callback_data for button in buttons if button.callback_data]
    assert "report:create" not in callbacks
    assert "llm" not in callbacks


def test_main_menu_without_mini_app_url_has_no_web_app_button():
    buttons = _buttons(main_menu(None))
    assert all(button.web_app is None for button in buttons)


def test_report_menu_deep_links_to_report_settings():
    report_id = str(uuid4())
    buttons = _buttons(report_menu(report_id, "https://app.example.com"))

    web_app_urls = [button.web_app.url for button in buttons if button.web_app]
    assert web_app_urls == [f"https://app.example.com/?report={report_id}"]
    callbacks = [button.callback_data for button in buttons if button.callback_data]
    assert f"report:run:{report_id}" in callbacks
    assert f"report:scores:{report_id}" in callbacks
    assert f"report:history:{report_id}" in callbacks
    # Configuration callbacks are gone — the Mini App owns them.
    assert not any(cb and (cb.startswith("report:rules") or cb.startswith("report:delete")) for cb in callbacks)


def test_report_list_offers_creation_only_through_mini_app():
    report = SimpleNamespace(id=uuid4(), name="Python")
    buttons = _buttons(report_list_menu([report], "https://app.example.com"))

    assert [b.web_app.url for b in buttons if b.web_app] == ["https://app.example.com/"]
    assert f"report:view:{report.id}" in [b.callback_data for b in buttons if b.callback_data]


@pytest.mark.asyncio
async def test_foreign_report_callback_is_hidden(monkeypatch):
    class Repository:
        def __init__(self, session): pass
        async def get_owned(self, *_args):
            from src.infoservice.errors import NotFound
            raise NotFound("Отчёт не найден")

    class Callback:
        data = f"report:view:{uuid4()}"
        calls = []
        async def answer(self, text=None, **kwargs): self.calls.append((text, kwargs))

    monkeypatch.setattr(reports, "ReportRepository", Repository)
    callback = Callback()
    await reports.view_report(callback, object(), SimpleNamespace(id="user-id"), _settings())

    assert callback.calls == [("Отчёт не найден", {"show_alert": True})]


@pytest.mark.asyncio
async def test_manual_run_requires_credential(monkeypatch):
    report = SimpleNamespace(id=uuid4())

    class Repository:
        def __init__(self, session): pass
        async def get_owned(self, *_args): return report

    class Session:
        async def scalar(self, *_args): return None

    class Callback:
        data = f"report:run:{report.id}"
        calls = []
        async def answer(self, text=None, **kwargs): self.calls.append((text, kwargs))

    monkeypatch.setattr(reports, "ReportRepository", Repository)
    callback = Callback()
    await reports.manual_run(callback, Session(), SimpleNamespace(id=uuid4()))
    assert callback.calls == [("Для запуска добавьте ключ DeepSeek.", {"show_alert": True})]


@pytest.mark.asyncio
async def test_reports_command_clears_state_and_lists_owned_reports(monkeypatch):
    owned_reports = [SimpleNamespace(id=uuid4(), name="Python")]

    class Repository:
        def __init__(self, _session):
            pass

        async def list_owned(self, user_id):
            assert user_id == "user-id"
            return owned_reports

    class Message:
        replies = []

        async def answer(self, text, **kwargs):
            self.replies.append((text, kwargs))

    class State:
        cleared = False

        async def clear(self):
            self.cleared = True

    monkeypatch.setattr(reports, "ReportRepository", Repository)
    message = Message()
    state = State()
    await reports.reports_command(
        message, state, object(), SimpleNamespace(id="user-id"), _settings()
    )

    assert state.cleared is True
    callbacks = [
        button.callback_data
        for row in message.replies[-1][1]["reply_markup"].inline_keyboard
        for button in row
    ]
    assert f"report:view:{owned_reports[0].id}" in callbacks
