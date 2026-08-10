"""Trafilatura-based article extractor."""

import logging
from typing import Optional

import httpx

from .base import BaseExtractor
from ..models import TrafilaturaExtractorConfig
from ..url_security import UnsafeURLError, safe_request

logger = logging.getLogger(__name__)

_MAX_ARTICLE_BYTES = 5 * 1024 * 1024
_MAX_REDIRECTS = 5
_TOTAL_TIMEOUT_SECONDS = 30.0


class TrafilaturaExtractor(BaseExtractor):
    def __init__(self, config: TrafilaturaExtractorConfig):
        self._config = config

    async def extract(self, url: str, client: httpx.AsyncClient) -> Optional[str]:
        try:
            import trafilatura
        except ImportError:
            logger.warning("trafilatura is not installed; install with: uv pip install trafilatura>=2.1.0")
            return None

        try:
            response = await safe_request(
                client,
                "GET",
                url,
                max_redirects=_MAX_REDIRECTS,
                max_response_bytes=_MAX_ARTICLE_BYTES,
                total_timeout_seconds=_TOTAL_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
        except (httpx.HTTPError, UnsafeURLError) as exc:
            logger.warning("Article request failed (%s)", type(exc).__name__)
            return None

        try:
            return trafilatura.extract(
                response.text,
                favor_precision=self._config.favor_precision,
                favor_recall=self._config.favor_recall,
            ) or None
        except Exception as exc:
            logger.warning("Article extraction failed (%s)", type(exc).__name__)
            return None
