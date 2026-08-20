# Report Quality Improvements Plan

Spec: `docs/superpowers/specs/2026-08-20-report-quality-design.md`

Branch `feature/report-quality` in a worktree under `.worktrees/`.
TDD per step: failing test → change → green.

- [ ] 1. Language in prompts: `content_analysis_system(topic, language=None)`
      appends a summary/reason language instruction; `ContentAnalyzer`
      accepts `language`; orchestrator passes `config.ai.languages[0]`
      only when a topic is set. Tests in `tests/test_analyzer.py`.
- [ ] 2. Score snapshot in Horizon: `HorizonRunResult.score_snapshot`,
      captured in `execute()` after filtering (top 5 by score, selected
      flag, noise included). Orchestrator-level test.
- [ ] 3. Min-items fill in `execute()`: `min_items` param, fill shortfall
      from analyzed items with `ai_score >= 3.0`, ordered by score.
      Orchestrator-level tests (fill, floor, no-op cases).
- [ ] 4. Adapter: `ReportExecutionResult.score_debug`; pass `min_items`;
      copy snapshot. Tests in `tests/infoservice/execution/test_horizon.py`.
- [ ] 5. DB: `Report.min_items` + `ReportRun.score_debug` columns, Alembic
      revision `20260820_05`; `record_success` persists `score_debug`;
      `UpdateReport.min_items`. PostgreSQL-gated tests.
- [ ] 6. Bot rules flow: new min-items step between max_items and language;
      validation `0 <= min_items <= max_items`. Handler tests.
- [ ] 7. Bot «Почему так?» button on the report card + `report:scores:`
      handler rendering the last completed run's snapshot. Handler tests.
- [ ] 8. Full verification: test DB up, CI env, `uv run pytest
      tests/infoservice -q`, then `uv run pytest -q`.
- [ ] 9. Merge to main, push, clean up worktree, notify Anton.
