from __future__ import annotations

import asyncio
import sys
from unittest.mock import AsyncMock, MagicMock, patch

import httpx

from src.extractors import TrafilaturaExtractor
from src.models import TrafilaturaExtractorConfig

URL = "https://example.com/article"


def _extractor() -> TrafilaturaExtractor:
    return TrafilaturaExtractor(TrafilaturaExtractorConfig())


def _client(text: str = "<html><body><p>Article text.</p></body></html>", status: int = 200) -> AsyncMock:
    response = MagicMock()
    response.text = text
    response.raise_for_status.return_value = None
    if status >= 400:
        response.raise_for_status.side_effect = httpx.HTTPStatusError(
            message=str(status), request=MagicMock(), response=MagicMock()
        )
    client = AsyncMock()
    client.article_response = response
    return client


def _extract_with_mocked_request(client: AsyncMock, extracted: str):
    request = AsyncMock(return_value=client.article_response)
    with (
        patch("src.extractors.trafilatura.safe_request", request),
        patch.dict(sys.modules, {"trafilatura": _trafilatura_mock(extracted)}),
    ):
        result = asyncio.run(_extractor().extract(URL, client))
    return result, request


def _trafilatura_mock(extracted: str) -> MagicMock:
    mod = MagicMock()
    mod.extract.return_value = extracted
    return mod


def test_returns_extracted_text():
    client = _client()
    result, request = _extract_with_mocked_request(client, "Extracted article text.")
    assert result == "Extracted article text."
    request.assert_awaited_once_with(
        client,
        "GET",
        URL,
        max_redirects=5,
        max_response_bytes=5 * 1024 * 1024,
        total_timeout_seconds=30.0,
    )


def test_returns_none_when_trafilatura_returns_empty():
    client = _client()
    result, _ = _extract_with_mocked_request(client, "")
    assert result is None


def test_returns_none_on_http_error():
    client = _client(status=404)
    result, _ = _extract_with_mocked_request(client, "text")
    assert result is None


def test_returns_none_when_trafilatura_raises():
    client = _client()
    mock_traf = _trafilatura_mock("text")
    mock_traf.extract.side_effect = RuntimeError("parse error")
    request = AsyncMock(return_value=client.article_response)
    with (
        patch("src.extractors.trafilatura.safe_request", request),
        patch.dict(sys.modules, {"trafilatura": mock_traf}),
    ):
        result = asyncio.run(_extractor().extract(URL, client))
    assert result is None


def test_returns_none_when_not_installed():
    client = _client()
    with patch.dict(sys.modules, {"trafilatura": None}):
        result = asyncio.run(_extractor().extract(URL, client))
    assert result is None
