"""Orchestrator-level tests for score snapshots and the minimum-items fill."""

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace

from src.models import AIConfig, Config, ContentItem, FilteringConfig, SourceType, SourcesConfig
from src.orchestrator import HorizonOrchestrator


def _item(item_id: str, score: float, *, reason: str = "why") -> ContentItem:
    return ContentItem(
        id=item_id,
        source_type=SourceType.RSS,
        title=item_id,
        url=f"https://example.com/{item_id}",
        published_at=datetime.now(timezone.utc),
        ai_score=score,
        ai_reason=reason,
    )


def _orchestrator(items, tmp_path, monkeypatch, *, threshold=7.0) -> HorizonOrchestrator:
    config = Config(
        ai=AIConfig(provider="openai", model="test", api_key_env="TEST_API_KEY", languages=[]),
        sources=SourcesConfig(),
        filtering=FilteringConfig(ai_score_threshold=threshold, max_items=10),
    )
    orchestrator = HorizonOrchestrator(config, SimpleNamespace())

    async def fetch_all_sources(since):
        return items

    async def analyze_content(input_items, **kwargs):
        return input_items

    async def merge_topic_duplicates(input_items, *, log=True):
        return input_items

    async def expand_twitter_discussion(input_items, **kwargs):
        return None

    async def enrich_important_items(input_items):
        return None

    monkeypatch.setattr(orchestrator, "fetch_all_sources", fetch_all_sources)
    monkeypatch.setattr(orchestrator, "_analyze_content", analyze_content)
    monkeypatch.setattr(orchestrator, "merge_topic_duplicates", merge_topic_duplicates)
    monkeypatch.setattr(orchestrator, "_expand_twitter_discussion", expand_twitter_discussion)
    monkeypatch.setattr(orchestrator, "_enrich_important_items", enrich_important_items)
    monkeypatch.chdir(tmp_path)
    return orchestrator


def test_execute_captures_top_scores_snapshot(tmp_path, monkeypatch):
    items = [_item(f"item-{i}", score) for i, score in enumerate([9.0, 6.0, 5.0, 4.0, 3.0, 2.0, 1.0])]
    orchestrator = _orchestrator(items, tmp_path, monkeypatch)

    result = asyncio.run(orchestrator.execute())

    assert len(result.score_snapshot) == 5
    assert [entry["score"] for entry in result.score_snapshot] == [9.0, 6.0, 5.0, 4.0, 3.0]
    assert result.score_snapshot[0] == {"title": "item-0", "score": 9.0, "reason": "why", "selected": True}
    assert result.score_snapshot[1]["selected"] is False


def test_execute_snapshot_empty_without_items(tmp_path, monkeypatch):
    orchestrator = _orchestrator([], tmp_path, monkeypatch)

    result = asyncio.run(orchestrator.execute())

    assert result.score_snapshot == []


def test_execute_fills_up_to_min_items_with_best_rejects(tmp_path, monkeypatch):
    items = [_item("top", 9.0), _item("close", 6.5), _item("weak", 3.5), _item("noise", 2.0)]
    orchestrator = _orchestrator(items, tmp_path, monkeypatch)

    result = asyncio.run(orchestrator.execute(min_items=3))

    assert [item.id for item in result.important_items] == ["top", "close", "weak"]


def test_execute_min_items_never_adds_noise(tmp_path, monkeypatch):
    items = [_item("top", 9.0), _item("noise", 2.0), _item("junk", 0.0)]
    orchestrator = _orchestrator(items, tmp_path, monkeypatch)

    result = asyncio.run(orchestrator.execute(min_items=3))

    assert [item.id for item in result.important_items] == ["top"]


def test_execute_min_items_noop_when_threshold_suffices(tmp_path, monkeypatch):
    items = [_item("a", 9.0), _item("b", 8.0), _item("c", 6.0)]
    orchestrator = _orchestrator(items, tmp_path, monkeypatch)

    result = asyncio.run(orchestrator.execute(min_items=2))

    assert [item.id for item in result.important_items] == ["a", "b"]


def test_execute_min_items_zero_keeps_current_behavior(tmp_path, monkeypatch):
    items = [_item("a", 6.0)]
    orchestrator = _orchestrator(items, tmp_path, monkeypatch)

    result = asyncio.run(orchestrator.execute())

    assert result.important_items == []
