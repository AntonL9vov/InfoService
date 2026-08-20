# Topic-Relative Scoring Plan

Spec: `docs/superpowers/specs/2026-08-20-topic-relative-scoring-design.md`

Branch: `feature/topic-relative-scoring` in a worktree under `.worktrees/`.
Each step is TDD: failing test first, then the change, then green.

- [x] 1. Prompt builder. Tests in `tests/test_analyzer.py`:
      `content_analysis_system(None)` returns `CONTENT_ANALYSIS_SYSTEM`
      verbatim; `content_analysis_system("Баскетбол")` contains the topic,
      keeps the untrusted-content guardrail sentence, and escapes
      `</custom_rule>`/`</source_content>` sequences inside the topic.
      Implement `content_analysis_system` in `src/ai/prompts.py`.
- [x] 2. Analyzer uses the topic. Test: `ContentAnalyzer(client,
      topic="Баскетбол")._analyze_item(...)` calls `client.complete` with the
      topic-aware system prompt; without `topic` it sends the legacy prompt.
      Implement the `topic` keyword in `ContentAnalyzer.__init__` and use it
      in `_analyze_item`.
- [x] 3. Orchestrator threads the topic. Test (new or existing orchestrator
      test file): `execute(topic=...)` reaches `ContentAnalyzer` with that
      topic; `run()` still analyzes with `topic=None`. Implement optional
      `topic` on `execute()` and `_analyze_content()`.
- [x] 4. Adapter passes the report name. Test in
      `tests/infoservice/execution/test_horizon.py`: `HorizonReportExecutor`
      calls `orchestrator.execute` with `topic` equal to the report's `name`;
      a report without a name yields `topic=None`. Implement in
      `src/infoservice/execution/horizon.py`.
- [x] 5. Full verification: start the test database, export CI env, run
      `uv run pytest tests/infoservice -q` then `uv run pytest -q`.
- [x] 6. Commit (`feat: score report items relative to the report topic`),
      merge to `main`, notify Anton on Telegram with the result.
