# Topic-Relative Scoring Design

Date: 2026-08-20
Status: approved by Anton (Telegram, 2026-08-20)

## Problem

InfoService reports on non-technical topics deliver empty results. Example:
a "Баскетбол" report saw 5 items and selected 0; "Новости москвы" saw 20 and
selected 0. The subscriber receives only the metadata header ("Items seen /
Items selected") with no content.

Root cause: item selection requires `ai_score >= ai_score_threshold`
(default 7.0), and the scoring rubric in `CONTENT_ANALYSIS_SYSTEM`
(`src/ai/prompts.py`) is Horizon's original prompt, hardwired to judge
importance for "software engineering, AI/ML, and systems research". It
explicitly scores "off-topic content" 0–2, so sports and city news can never
reach the threshold regardless of quality.

## Decision

Score items relative to the report's topic. The topic is the report's
existing `name` column ("Баскетбол", "Новости москвы") — no new field, no
migration. The bot wizard already requires a meaningful name.

Out of scope (explicitly declined by Anton): changing the empty-report
Telegram message; it stays the bare statistics header.

## Design

### 1. Prompt (`src/ai/prompts.py`)

Add a builder, e.g. `content_analysis_system(topic: str | None) -> str`:

- `topic is None` → return the current `CONTENT_ANALYSIS_SYSTEM` text
  unchanged. Horizon's CLI, webhook, and MCP paths keep today's behavior.
- `topic` given → return a rubric with the same 0–10 band structure and the
  same untrusted-content guardrail paragraph, but importance and relevance
  are defined **relative to the topic**:
  - 9–10: major events or announcements central to the topic
  - 7–8: clearly on-topic, substantive developments worth the reader's time
  - 5–6: on-topic but minor or routine
  - 3–4: weakly related
  - 0–2: off-topic, spam, or low quality
  The topic string is untrusted user input: it is interpolated as data
  (delimited the way `build_analysis_prompt` delimits custom rules), and the
  guardrail keeps "may only change relevance, style, exclusions" semantics.

`CONTENT_ANALYSIS_SYSTEM` remains exported for backward compatibility.

### 2. Threading the topic

One optional keyword parameter along the existing chain:

- `ContentAnalyzer(__init__)` gains `topic: str | None = None`; `_analyze_item`
  uses `content_analysis_system(self.topic)` instead of the constant.
- `HorizonOrchestrator.execute()` and `_analyze_content()` gain
  `topic: str | None = None` and pass it to the analyzer. `run()` (legacy CLI
  path) does not pass a topic.
- `HorizonReportExecutor.execute()` (`src/infoservice/execution/horizon.py`)
  passes `topic=getattr(request.config, "name", None)`. `request.config` is
  the Report ORM object, so no contract change is needed.

`custom_instruction` is unchanged and continues to compose with the new
rubric as an additional user-level rule.

### 3. Error handling

No new failure modes: prompt building is pure string work. A missing or
empty report name degrades to `topic=None` (current behavior).

### 4. Testing

- `tests/test_analyzer.py`: `content_analysis_system(None)` returns the
  legacy rubric; with a topic, the rubric mentions the topic, keeps the
  guardrail paragraph, and neutralizes delimiter injection in the topic
  string; `ContentAnalyzer` uses the topic-aware system prompt in
  `_analyze_item`.
- `tests/infoservice/execution/test_horizon.py`: the adapter passes the
  report name as `topic` to the orchestrator.
- Existing suites must stay green (Horizon CLI path unchanged).
