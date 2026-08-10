from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from src.infoservice.settings import Settings
from src.infoservice.sources.catalog import SourceCatalog, Stability


InputType = Literal["text", "url", "number", "toggle", "select", "string_list"]


class SourceFieldOption(BaseModel):
    value: str
    label: str


class SourceFieldDefinition(BaseModel):
    name: str
    label: str
    input_type: InputType
    required: bool
    advanced: bool
    default: Any = None
    constraints: dict[str, int | float] = Field(default_factory=dict)
    options: list[SourceFieldOption] = Field(default_factory=list)


class SourceFormDefinition(BaseModel):
    type: str
    label: str
    stability: Stability
    fields: list[SourceFieldDefinition]


def _field(
    name: str,
    label: str,
    input_type: InputType,
    *,
    required: bool = False,
    advanced: bool = False,
    default: Any = None,
    constraints: dict[str, int | float] | None = None,
    options: list[tuple[str, str]] | None = None,
) -> SourceFieldDefinition:
    return SourceFieldDefinition(
        name=name,
        label=label,
        input_type=input_type,
        required=required,
        advanced=advanced,
        default=default,
        constraints=constraints or {},
        options=[SourceFieldOption(value=value, label=option_label) for value, option_label in options or []],
    )


SOURCE_FIELDS: dict[str, tuple[SourceFieldDefinition, ...]] = {
    "rss": (
        _field("name", "Название", "text", required=True, constraints={"min_length": 1, "max_length": 255}),
        _field("url", "Адрес RSS-ленты", "url", required=True),
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
        _field("content_extractor", "Экстрактор текста", "text", advanced=True, constraints={"max_length": 128}),
    ),
    "telegram": (
        _field("channel", "Канал", "text", required=True, constraints={"min_length": 5, "max_length": 33}),
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("fetch_limit", "Количество публикаций", "number", default=20, constraints={"min": 1, "max": 100}),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
    ),
    "github": (
        _field(
            "type", "Тип данных", "select", required=True,
            options=[("user_events", "События пользователя"), ("repo_releases", "Релизы репозитория")],
        ),
        _field("username", "Пользователь", "text", constraints={"max_length": 39}),
        _field("owner", "Владелец репозитория", "text", constraints={"max_length": 39}),
        _field("repo", "Репозиторий", "text", constraints={"max_length": 100}),
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
    ),
    "hackernews": (
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("fetch_top_stories", "Количество лучших историй", "number", default=30, constraints={"min": 1, "max": 500}),
        _field("min_score", "Минимальный рейтинг", "number", default=100, constraints={"min": 0, "max": 100000}),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
    ),
    "reddit": (
        _field("subreddit", "Сабреддит", "text", constraints={"max_length": 21}),
        _field("username", "Пользователь", "text", constraints={"max_length": 20}),
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("sort", "Сортировка", "select", default="hot", options=[("hot", "Популярные"), ("new", "Новые"), ("top", "Лучшие"), ("rising", "Набирающие популярность")]),
        _field("time_filter", "Период", "select", default="day", advanced=True, options=[("hour", "Час"), ("day", "День"), ("week", "Неделя"), ("month", "Месяц"), ("year", "Год"), ("all", "Всё время")]),
        _field("fetch_limit", "Количество публикаций", "number", default=25, constraints={"min": 1, "max": 100}),
        _field("min_score", "Минимальный рейтинг", "number", default=10, constraints={"min": 0, "max": 100000}),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
    ),
    "google_news": (
        _field("query", "Поисковый запрос", "text", required=True, constraints={"min_length": 1, "max_length": 500}),
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("language", "Язык", "text", default="en", constraints={"min_length": 2, "max_length": 16}),
        _field("country", "Страна", "text", default="US", constraints={"min_length": 2, "max_length": 2}),
        _field("ceid", "Код издания CEID", "text", advanced=True, constraints={"max_length": 32}),
        _field("max_results", "Количество результатов", "number", default=100, constraints={"min": 1, "max": 100}),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
    ),
    "gdelt": (
        _field("query", "Поисковый запрос", "text", required=True, constraints={"min_length": 1, "max_length": 500}),
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("mode", "Режим", "select", default="ArtList", options=[("ArtList", "Список материалов"), ("TimelineVol", "Динамика публикаций"), ("TimelineTone", "Динамика тональности")]),
        _field("max_records", "Количество записей", "number", default=75, constraints={"min": 1, "max": 250}),
        _field("timespan", "Период", "text", advanced=True, constraints={"max_length": 32}),
        _field("language", "Язык", "text", advanced=True, constraints={"max_length": 64}),
        _field("country", "Страна", "text", advanced=True, constraints={"max_length": 64}),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
    ),
    "ossinsight": (
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("period", "Период", "select", default="past_24_hours", options=[("past_24_hours", "Последние 24 часа"), ("past_28_days", "Последние 28 дней")]),
        _field("languages", "Языки программирования", "string_list", default=["All", "Python", "TypeScript"], constraints={"min_length": 1, "max_length": 100, "item_max_length": 64}),
        _field("keywords", "Ключевые слова", "string_list", default=[], constraints={"max_length": 100, "item_max_length": 128}),
        _field("min_stars", "Минимум звёзд", "number", default=5, constraints={"min": 0}),
        _field("max_items", "Количество проектов", "number", default=30, constraints={"min": 1, "max": 100}),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
    ),
    "twitter": (
        _field("users", "Пользователи", "string_list", required=True, constraints={"min_length": 1, "max_length": 100, "item_max_length": 32}),
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("mode", "Режим получения", "select", default="apify", advanced=True, options=[("apify", "Apify"), ("playwright", "Playwright")]),
        _field("fetch_limit", "Количество публикаций", "number", default=10, constraints={"min": 1, "max": 100}),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
    ),
    "openbb": (
        _field("name", "Название списка", "text", required=True, constraints={"min_length": 1, "max_length": 255}),
        _field("symbols", "Тикеры", "string_list", required=True, constraints={"min_length": 1, "max_length": 100, "item_max_length": 32}),
        _field("enabled", "Источник включён", "toggle", default=True),
        _field("provider", "Провайдер", "text", default="yfinance", advanced=True, constraints={"min_length": 1, "max_length": 64}),
        _field("fetch_limit", "Количество записей", "number", default=20, constraints={"min": 1, "max": 100}),
        _field("category", "Категория", "text", advanced=True, constraints={"max_length": 255}),
    ),
}


SOURCE_FIELD_UI = {
    "rss": ("name", "url", "enabled", "category", "content_extractor"),
    "telegram": ("channel", "enabled", "fetch_limit", "category"),
    "github": ("type", "username", "owner", "repo", "enabled", "category"),
    "hackernews": ("enabled", "fetch_top_stories", "min_score", "category"),
    "reddit": ("subreddit", "username", "enabled", "sort", "time_filter", "fetch_limit", "min_score", "category"),
    "google_news": ("query", "enabled", "language", "country", "ceid", "max_results", "category"),
    "gdelt": ("query", "enabled", "mode", "max_records", "timespan", "language", "country", "category"),
    "ossinsight": ("enabled", "period", "languages", "keywords", "min_stars", "max_items", "category"),
    "twitter": ("users", "enabled", "mode", "fetch_limit", "category"),
    "openbb": ("name", "symbols", "enabled", "provider", "fetch_limit", "category"),
}


for _capability in SourceCatalog._CAPABILITIES:
    assert _capability.type in SOURCE_FIELD_UI
    assert tuple(field.name for field in SOURCE_FIELDS[_capability.type]) == SOURCE_FIELD_UI[_capability.type]
    assert SOURCE_FIELD_UI[_capability.type] == tuple(_capability.schema.model_fields)
    assert tuple(field.required for field in SOURCE_FIELDS[_capability.type]) == tuple(
        field.is_required() for field in _capability.schema.model_fields.values()
    )


def available_source_forms(settings: Settings) -> list[SourceFormDefinition]:
    return [
        SourceFormDefinition(
            type=capability.type,
            label=capability.label,
            stability=capability.stability,
            fields=list(SOURCE_FIELDS[capability.type]),
        )
        for capability in SourceCatalog.available(settings)
    ]
