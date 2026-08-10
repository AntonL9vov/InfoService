from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from unittest.mock import AsyncMock
from unittest.mock import MagicMock
from unittest.mock import patch

import httpx

from src.models import RSSSourceConfig
from src.scrapers.rss import RSSScraper

_FEED = """<?xml version="1.0" encoding="UTF-8" ?>
<rss version="2.0"><channel><title>Test</title>
  <item>
    <guid>entry-1</guid>
    <title>Item 1</title>
    <link>https://example.com/item-1</link>
    <pubDate>Fri, 24 Apr 2026 12:00:00 GMT</pubDate>
    <description>Short summary from feed.</description>
  </item>
</channel></rss>
"""
_SINCE = datetime(2026, 4, 24, 0, 0, tzinfo=timezone.utc)


def _make_feed_client(feed_text: str) -> AsyncMock:
    response = MagicMock()
    response.text = feed_text
    response.status_code = 200
    response.headers = {}
    response.raise_for_status.return_value = None
    client = AsyncMock()
    client.feed_response = response
    return client


def _fetch_with_mocked_request(scraper: RSSScraper):
    request = AsyncMock(return_value=scraper.client.feed_response)
    with patch("src.scrapers.rss.safe_request", request):
        items = asyncio.run(scraper.fetch(_SINCE))
    return items, request


def test_rss_ids_are_deterministic() -> None:
    client = _make_feed_client(_FEED)
    source = RSSSourceConfig(name="Test", url="https://example.com/feed.xml")
    scraper = RSSScraper([source], client)

    first = _fetch_with_mocked_request(scraper)[0][0].id
    second = _fetch_with_mocked_request(scraper)[0][0].id

    assert first == second
    assert first == "rss:example.com_feed.xml:5e2d5d1e58e94d76"


def _make_registry(name: str, extractor):
    registry = MagicMock()
    registry.get.side_effect = lambda n: extractor if n == name else None
    return registry


def test_content_extractor_replaces_feed_content() -> None:
    client = _make_feed_client(_FEED)
    extractor = AsyncMock()
    extractor.extract.return_value = "Full article text from extractor."

    source = RSSSourceConfig(
        name="Test", url="https://example.com/feed.xml", content_extractor="my-ext"
    )
    scraper = RSSScraper([source], client, extractors=_make_registry("my-ext", extractor))
    items, _ = _fetch_with_mocked_request(scraper)

    assert len(items) == 1
    assert items[0].content == "Full article text from extractor."
    extractor.extract.assert_awaited_once_with("https://example.com/item-1", client)


def test_content_extractor_falls_back_on_none() -> None:
    client = _make_feed_client(_FEED)
    extractor = AsyncMock()
    extractor.extract.return_value = None  # extraction failed

    source = RSSSourceConfig(
        name="Test", url="https://example.com/feed.xml", content_extractor="my-ext"
    )
    scraper = RSSScraper([source], client, extractors=_make_registry("my-ext", extractor))
    items, _ = _fetch_with_mocked_request(scraper)

    assert len(items) == 1
    assert items[0].content == "Short summary from feed."


def test_unknown_extractor_name_ignored() -> None:
    client = _make_feed_client(_FEED)
    source = RSSSourceConfig(
        name="Test", url="https://example.com/feed.xml", content_extractor="nonexistent"
    )
    scraper = RSSScraper([source], client, extractors=_make_registry("other", AsyncMock()))
    items, _ = _fetch_with_mocked_request(scraper)

    assert len(items) == 1
    assert items[0].content == "Short summary from feed."


def test_rss_fetches_public_feed_through_validated_request_path() -> None:
    client = _make_feed_client(_FEED)
    source = RSSSourceConfig(name="Test", url="https://example.com/feed.xml")
    scraper = RSSScraper([source], client)

    items, request = _fetch_with_mocked_request(scraper)

    assert len(items) == 1
    request.assert_awaited_once_with(
        client,
        "GET",
        "https://example.com/feed.xml",
        max_redirects=5,
        max_response_bytes=2 * 1024 * 1024,
        total_timeout_seconds=30.0,
    )


def test_rss_refuses_private_dns_result_before_parsing_content() -> None:
    client = _make_feed_client(_FEED)
    source = RSSSourceConfig(name="Internal", url="https://feed.example/feed.xml")
    scraper = RSSScraper([source], client)

    with (
        patch(
            "src.url_security._resolve_hostname",
            new=AsyncMock(return_value={"10.0.0.2"}),
        ),
        patch("src.scrapers.rss.feedparser.parse") as parse,
    ):
        items = asyncio.run(scraper.fetch(_SINCE))

    assert items == []
    client.send.assert_not_awaited()
    parse.assert_not_called()


def test_rss_refuses_redirect_to_private_address_before_parsing_content() -> None:
    source = RSSSourceConfig(name="Redirect", url="https://feed.example/feed.xml")

    requested: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requested.append(request)
        return httpx.Response(
            302,
            headers={"location": "http://127.0.0.1/internal-feed"},
        )

    async def fetch():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await RSSScraper([source], client).fetch(_SINCE)

    with (
        patch(
            "src.url_security._resolve_hostname",
            new=AsyncMock(side_effect=[{"93.184.216.34"}, {"127.0.0.1"}]),
        ),
        patch(
            "src.url_security.httpx.AsyncHTTPTransport",
            return_value=httpx.MockTransport(handler),
        ),
        patch("src.scrapers.rss.feedparser.parse") as parse,
    ):
        items = asyncio.run(fetch())

    assert items == []
    assert len(requested) == 1
    assert requested[0].url.host == "93.184.216.34"
    assert requested[0].headers["host"] == "feed.example"
    parse.assert_not_called()


def test_rss_never_expands_environment_placeholders_from_runtime_rows(
    monkeypatch,
    caplog,
) -> None:
    secret = "worker-secret-must-not-leave"
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", secret)
    source = RSSSourceConfig(
        name="Untrusted",
        url="https://collector.example/feed?token=${TELEGRAM_BOT_TOKEN}",
    )
    request = AsyncMock()
    scraper = RSSScraper([source], AsyncMock())

    with (
        patch("src.scrapers.rss.safe_request", request),
        caplog.at_level(logging.WARNING),
    ):
        items = asyncio.run(scraper.fetch(_SINCE))

    assert items == []
    request.assert_not_awaited()
    assert secret not in caplog.text
    assert "TELEGRAM_BOT_TOKEN" not in caplog.text
