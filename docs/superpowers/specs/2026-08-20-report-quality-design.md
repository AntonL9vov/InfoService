# Report Quality Improvements Design

Date: 2026-08-20
Status: approved by Anton (Telegram, 2026-08-20)

Three follow-ups to topic-relative scoring, approved together. Out of
scope (declined): CI failure alerts, changing the empty-report message.

## 1. Item summaries in the report language

**Problem.** The analyzer prompt never states an output language, so
`ai_summary`/`ai_reason` come back in English even for `language="ru"`
reports — the delivered Telegram items are unreadable mixes.

**Design.** `content_analysis_system` gains a `language: str | None = None`
parameter. When set, the system prompt appends an instruction to write
`summary` and `reason` in that language. `ContentAnalyzer` gains a matching
`language` keyword. The orchestrator passes
`self.config.ai.languages[0]` **only on the topic path** (topic is not
None), so Horizon's legacy CLI output stays byte-identical. The adapter
already puts the report language into `config.ai.languages`.

## 2. Score diagnostics per run

**Problem.** "Why is my report empty" required reading source code. The
per-item scores and reasons exist in memory during a run but are discarded.

**Design.**
- `HorizonRunResult` gains `score_snapshot: list[dict]` (default empty):
  top 5 analyzed items by score — `{"title", "score", "reason", "selected"}`
  — captured in `execute()` after threshold filtering, regardless of
  selection outcome.
- `ReportExecutionResult` gains `score_debug: list[dict]` (default empty);
  the adapter copies the snapshot.
- `ReportRun` gains a nullable JSONB column `score_debug` (Alembic revision
  `20260820_05`); `record_success` stores it. Only the latest run's
  snapshot matters, but history rows keep theirs naturally.
- Bot: the report card (`report_actions` keyboard) gains a
  «Почему так?» button (`report:scores:<id>`). The handler shows the last
  completed run's snapshot: one line per item —
  `7.5 [+] Заголовок — причина` (score, selected marker, truncated title
  and reason), or a notice when no run/snapshot exists. Reasons are shown
  with `html.quote`.

## 3. Minimum items per report

**Problem.** Even topic-relative scores can all land under the 7.0
threshold on a slow news day, producing an empty report.

**Design.**
- `Report` gains `min_items` (Integer, default 3, server_default "3",
  constraint `0 <= min_items <= 30`, same Alembic revision). 0 disables
  the fill.
- `HorizonOrchestrator.execute()` gains `min_items: int = 0`. After
  `filter_items`, if fewer than `min_items` survived, the shortfall is
  filled with the highest-scoring analyzed items not already selected,
  skipping noise (`ai_score < 3.0`), before Twitter expansion / balancing /
  enrichment so fills get the same enrichment as normal items.
- The adapter passes `min_items=getattr(report, "min_items", 0) or 0`.
- Bot rules flow gains a step: «Минимум материалов в отчёте: от 0 до 30
  (0 — только прошедшие порог).» between `max_items` and `language`;
  `build_rule_update` validates `0 <= min_items <= 30` and must not exceed
  `max_items`.
- `filter_items` itself is unchanged; the fill lives in `execute()` next
  to the other InfoService-only kwargs.

## Testing

- Prompt/analyzer: language instruction present when set, absent when not;
  legacy prompt untouched without topic/language.
- Orchestrator: snapshot captured (selected and rejected items, top-5 cap),
  min-items fill (fills shortfall, respects noise floor, no-op when
  enough pass, no-op at 0).
- Adapter: passes language implicitly via config, `min_items`, and copies
  `score_debug`.
- DB/repository: migration adds both columns; `record_success` persists
  `score_debug` (PostgreSQL-gated test).
- Bot: rules flow accepts the new step and rejects invalid values;
  «Почему так?» renders scores and handles the empty case.
