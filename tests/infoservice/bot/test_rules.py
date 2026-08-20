from types import SimpleNamespace
from uuid import uuid4

import pytest

from src.infoservice.bot.handlers import reports, rules
from src.infoservice.bot.states import EditRules


class State:
    def __init__(self):
        self.data = {}
        self.value = None

    async def set_state(self, value): self.value = value
    async def update_data(self, **data): self.data.update(data)
    async def get_data(self): return self.data
    async def clear(self): self.data = {}


class Message:
    def __init__(self, text):
        self.text = text
        self.answers = []

    async def answer(self, text, **_kwargs):
        self.answers.append(text)


def test_build_rule_update_carries_min_items():
    update = rules.build_rule_update("7", "10", "3", "ru", "24", "", "")
    assert update.min_items == 3
    assert update.max_items == 10


@pytest.mark.parametrize("min_items", ["-1", "31", "11"])
def test_build_rule_update_rejects_invalid_min_items(min_items):
    # 11 exceeds max_items=10; a guaranteed minimum above the cap is unsatisfiable.
    with pytest.raises(ValueError):
        rules.build_rule_update("7", "10", min_items, "ru", "24", "", "")


@pytest.mark.asyncio
async def test_max_items_step_advances_to_min_items():
    state = State()
    message = Message("10")

    await rules.receive_max_items(message, state)

    assert state.value == EditRules.min_items
    assert state.data["max_items"] == "10"


@pytest.mark.asyncio
async def test_min_items_step_advances_to_language():
    state = State()
    message = Message("3")

    await rules.receive_min_items(message, state)

    assert state.value == EditRules.language
    assert state.data["min_items"] == "3"


@pytest.mark.asyncio
async def test_min_items_step_rejects_garbage():
    state = State()
    message = Message("много")

    await rules.receive_min_items(message, state)

    assert state.value is None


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
