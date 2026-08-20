from types import SimpleNamespace
from uuid import uuid4

import pytest

from src.infoservice.bot.handlers import reports


class Message:
    def __init__(self, text=""):
        self.text = text
        self.answers = []

    async def answer(self, text, **_kwargs):
        self.answers.append(text)


@pytest.mark.asyncio
async def test_report_scores_renders_last_run_snapshot(monkeypatch):
    report_id = uuid4()

    class Repository:
        def __init__(self, session): pass
        async def get_owned(self, rid, uid): return SimpleNamespace(id=report_id)

    monkeypatch.setattr(reports, "ReportRepository", Repository)

    run = SimpleNamespace(score_debug=[
        {"title": "Матч дня", "score": 8.5, "reason": "финал", "selected": True},
        {"title": "Слух", "score": 4.0, "reason": "непроверено", "selected": False},
    ])

    class Session:
        async def scalar(self, stmt): return run

    class Callback:
        data = f"report:scores:{report_id}"
        message = Message("")
        async def answer(self, *_args, **_kwargs): pass

    callback = Callback()
    await reports.report_scores(callback, Session(), SimpleNamespace(id="user-id"))

    text = callback.message.answers[0]
    assert "8.5" in text and "Матч дня" in text and "финал" in text
    assert "4.0" in text and "Слух" in text


@pytest.mark.asyncio
async def test_report_scores_without_snapshot_reports_empty(monkeypatch):
    report_id = uuid4()

    class Repository:
        def __init__(self, session): pass
        async def get_owned(self, rid, uid): return SimpleNamespace(id=report_id)

    monkeypatch.setattr(reports, "ReportRepository", Repository)

    class Session:
        async def scalar(self, stmt): return None

    class Callback:
        data = f"report:scores:{report_id}"
        message = Message("")
        async def answer(self, *_args, **_kwargs): pass

    callback = Callback()
    await reports.report_scores(callback, Session(), SimpleNamespace(id="user-id"))

    assert callback.message.answers  # a human-readable "no data yet" notice
