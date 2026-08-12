# Telegram Failure Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Durably stage one detailed, secret-safe Telegram notification intent for every failed scheduled run and deliver it with at-least-once semantics.

**Architecture:** Extend `TelegramReportRenderer` with a dedicated failure renderer that returns the existing `RenderedReport` delivery contract. `ExecutionService` sanitizes the final exception or aggregate source failure and transactionally commits both the terminal run state and one stable outbox intent. A separate lease-and-claim-token-fenced consumer delivers and durably marks the intent sent without retrying report execution.

**Tech Stack:** Python 3.11+, asyncio, aiogram HTML formatting, cryptography/Fernet, pytest, unittest.mock.

## Global Constraints

- Create one durable intent for every failed run and never disable the report automatically.
- Include the report name, scheduled time in the report timezone, exception type, and technical message.
- Add an actionable DeepSeek credential hint for `InvalidToken`.
- Replace API keys, tokens, passwords, and actual runtime credentials with `[REDACTED]`.
- Never send traceback text, environment variables, `TELEGRAM_BOT_TOKEN`, `APP_ENCRYPTION_KEY`, or `DATABASE_URL`.
- A notification delivery failure must not alter the durable failed status or create another report run.

> **Final-review durability amendment:** Telegram has no external idempotency
> key. Delivery is therefore at-least-once: a lost Telegram response or a crash
> after Telegram accepts the message but before `sent` commits can produce a
> duplicate. The stable outbox identity and durable `sent` state prevent normal
> re-delivery, while recoverable retries prevent a committed failure from being
> silently missed. This amendment supersedes later historical checklist wording
> that says “exactly one” external send.

---

### Task 1: Render bounded Telegram failure messages

**Files:**
- Modify: `src/infoservice/delivery/telegram.py`
- Test: `tests/infoservice/delivery/test_telegram.py`

**Interfaces:**
- Consumes: `RenderedReport(messages: list[str], document: BufferedInputFile | None)` and `MESSAGE_LIMIT`.
- Produces: `TelegramReportRenderer.render_failure(report_name: str, scheduled_for: datetime, timezone_name: str, error_summary: str) -> RenderedReport`.

- [ ] **Step 1: Write failing renderer tests**

Add tests that assert the exact contract, HTML safety, timezone conversion, bounded output, and the credential hint:

```python
def test_failure_renderer_returns_safe_delivery_contract(renderer: TelegramReportRenderer) -> None:
    rendered = renderer.render_failure(
        "Новости <Москвы>",
        datetime(2026, 8, 12, 14, 1, tzinfo=timezone.utc),
        "Europe/Moscow",
        "InvalidToken: ",
    )

    assert rendered.document is None
    assert len(rendered.messages) == 1
    message = rendered.messages[0]
    assert "Новости &lt;Москвы&gt;" in message
    assert "12.08.2026 17:01" in message
    assert "InvalidToken" in message
    assert "сохраните ключ DeepSeek заново" in message
    assert _is_valid_html(message)


def test_failure_renderer_bounds_untrusted_details(renderer: TelegramReportRenderer) -> None:
    rendered = renderer.render_failure(
        "x" * 5000,
        datetime(2026, 8, 12, tzinfo=timezone.utc),
        "UTC",
        "ValueError: <broken> " + "z" * 5000,
    )

    assert len(rendered.messages[0]) <= MESSAGE_LIMIT
    assert "<broken>" not in rendered.messages[0]
    assert _is_valid_html(rendered.messages[0])
```

- [ ] **Step 2: Run the renderer tests and verify RED**

Run:

```bash
uv run pytest tests/infoservice/delivery/test_telegram.py -q
```

Expected: FAIL because `TelegramReportRenderer.render_failure` does not exist.

- [ ] **Step 3: Implement the minimal failure renderer**

Add `ZoneInfo` and implement a renderer that builds escaped Telegram HTML and fits it within `MESSAGE_LIMIT`:

```python
def render_failure(
    self,
    report_name: str,
    scheduled_for: datetime,
    timezone_name: str,
    error_summary: str,
) -> RenderedReport:
    local_time = scheduled_for.astimezone(ZoneInfo(timezone_name))
    title = Text(Bold("❌ Ошибка отчёта"), "\n", report_name).as_html()
    details = Text(
        "\nЗапуск: ", local_time.strftime("%d.%m.%Y %H:%M"),
        "\nОшибка: ", error_summary,
    ).as_html()
    hint = "\nСохраните ключ DeepSeek заново в разделе «API-ключи»." if error_summary.startswith("InvalidToken") else ""
    message = self._fit_failure_message(title, details, hint)
    return RenderedReport(messages=[message])
```

Implement `_fit_failure_message` using the existing escaped-prefix helpers so that the title, error, ellipsis, and hint always form valid HTML and never exceed `MESSAGE_LIMIT`. If `ZoneInfo(timezone_name)` unexpectedly fails, render the UTC timestamp rather than failing the notification.

- [ ] **Step 4: Run renderer tests and verify GREEN**

Run:

```bash
uv run pytest tests/infoservice/delivery/test_telegram.py -q
```

Expected: all Telegram delivery and renderer tests PASS.

- [ ] **Step 5: Commit the renderer slice**

```bash
git add src/infoservice/delivery/telegram.py tests/infoservice/delivery/test_telegram.py
git commit -m "feat: render Telegram report failure notices"
```

---

### Task 2: Deliver one sanitized notification for each failed run

**Files:**
- Modify: `src/infoservice/security/credentials.py`
- Modify: `src/infoservice/execution/service.py`
- Test: `tests/infoservice/security/test_credentials.py`
- Test: `tests/infoservice/execution/test_worker.py`

**Interfaces:**
- Consumes: `TelegramReportRenderer.render_failure(...) -> RenderedReport` from Task 1.
- Produces: `redact_secret_text(value: object, *, secrets: tuple[str, ...] = ()) -> str` that removes known key formats, exact runtime secrets, bearer credentials, URL userinfo, and secret assignment values.
- Produces: `_failure_summary(error: Exception, *, runtime_secret: str = "") -> str`, capped at 1000 characters before rendering.

- [ ] **Step 1: Write failing redaction tests**

Add cases for exact nonstandard runtime keys and common technical secret forms:

```python
def test_redact_secret_text_removes_runtime_and_structured_secrets() -> None:
    text = redact_secret_text(
        "Bearer abc123 password=hunter2 https://user:dbpass@example.test runtime-odd-secret",
        secrets=("runtime-odd-secret",),
    )

    assert "abc123" not in text
    assert "hunter2" not in text
    assert "dbpass" not in text
    assert "runtime-odd-secret" not in text
    assert text.count("[REDACTED]") >= 4
```

- [ ] **Step 2: Run the redaction test and verify RED**

Run:

```bash
uv run pytest tests/infoservice/security/test_credentials.py -q
```

Expected: FAIL because bearer, assignment, and URL-userinfo values remain visible.

- [ ] **Step 3: Implement structured redaction**

Extend `redact_secret_text` with compiled, case-insensitive patterns for:

```python
_BEARER_PATTERN = re.compile(r"(?i)(bearer\s+)[^\s,;]+")
_SECRET_ASSIGNMENT_PATTERN = re.compile(
    r"(?i)\b(password|passwd|token|api[_-]?key|secret)\b(\s*[:=]\s*)([^\s,;]+)"
)
_URL_USERINFO_PATTERN = re.compile(r"(?<=://)([^/@\s:]+):([^/@\s]+)@")
```

Preserve labels and URL usernames while replacing only secret values. Keep exact runtime-secret replacement first and known key-prefix replacement last.

- [ ] **Step 4: Run security tests and verify GREEN**

Run:

```bash
uv run pytest tests/infoservice/security/test_credentials.py -q
```

Expected: all credential security tests PASS.

- [ ] **Step 5: Write failing worker notification tests**

Update the memory fixture report with `language="ru"`, `timezone="Europe/Moscow"`, and use the real `RenderedReport` contract. Add tests proving one detailed notification, lost-claim suppression, and Telegram failure isolation:

```python
@pytest.mark.asyncio
async def test_worker_delivers_one_detailed_safe_failure_notice() -> None:
    context = _context()
    store = MemoryRunStore(context)
    runtime_key = "nonstandard-runtime-secret"
    executor = SimpleNamespace(
        execute=AsyncMock(side_effect=ValueError(f"provider rejected password=hunter2 {runtime_key}"))
    )
    delivery = SimpleNamespace(send=AsyncMock(return_value=DeliveryResult("sent")))
    worker = ExecutionService(
        store=store,
        executor=executor,
        delivery=delivery,
        renderer=TelegramReportRenderer(),
        cipher=SimpleNamespace(decrypt=lambda _: runtime_key),
        worker_id="test",
        sleep=AsyncMock(),
    )

    await worker.run_once()

    assert len(store.failed) == 1
    delivery.send.assert_awaited_once()
    rendered = delivery.send.await_args.args[1]
    assert isinstance(rendered, RenderedReport)
    message = rendered.messages[0]
    assert "ValueError" in message
    assert "Morning" in message
    assert runtime_key not in message
    assert "hunter2" not in message
```

Also change existing all-sources-failed assertions to inspect `rendered.messages[0]` instead of treating the delivery payload as a string.

- [ ] **Step 6: Run worker tests and verify RED**

Run:

```bash
uv run pytest tests/infoservice/execution/test_worker.py -q
```

Expected: FAIL because current `_failure_notification` returns a string and omits technical details.

- [ ] **Step 7: Wire sanitized failure rendering into `ExecutionService`**

Replace `_failure_notification` with calls to `self.renderer.render_failure`. For exception failures:

```python
safe_summary = _failure_summary(error, runtime_secret=plaintext)
finalized = await self.store.record_failure(context, safe_summary)
if finalized is not False:
    rendered = self.renderer.render_failure(
        context.report.name,
        context.claim.scheduled_for,
        context.report.timezone or "UTC",
        safe_summary,
    )
    delivery_result = await self.delivery.send(context.chat_id, rendered)
    if getattr(delivery_result, "status", "failed") != "sent":
        logger.warning("report_failure_notification_failed", extra={"run_id": str(claim.id)})
```

For an execution result where all sources failed, derive an aggregate sanitized summary from each failed source's label and error, use `render_failure`, and retain `record_success(..., status="failed")` because source result persistence already succeeded. Catch delivery exceptions and non-`sent` statuses without modifying the stored run or raising back into retry logic.

Implement:

```python
def _failure_summary(error: Exception, *, runtime_secret: str = "") -> str:
    return redact_secret_text(
        f"{type(error).__name__}: {error}",
        secrets=(runtime_secret,) if runtime_secret else (),
    )[:1000]
```

Use this same sanitized value for PostgreSQL, Telegram, and structured logs so those surfaces cannot disagree.

- [ ] **Step 8: Run focused execution and delivery tests and verify GREEN**

Run:

```bash
uv run pytest \
  tests/infoservice/security/test_credentials.py \
  tests/infoservice/delivery/test_telegram.py \
  tests/infoservice/execution/test_worker.py -q
```

Expected: all focused tests PASS.

- [ ] **Step 9: Commit the execution slice**

```bash
git add \
  src/infoservice/security/credentials.py \
  src/infoservice/execution/service.py \
  tests/infoservice/security/test_credentials.py \
  tests/infoservice/execution/test_worker.py
git commit -m "feat: notify owners about failed report runs"
```

---

### Task 3: Full verification and deployment handoff

**Files:**
- Modify only if a verification failure reveals a defect within this feature's agreed scope.

**Interfaces:**
- Consumes: the renderer, redaction, and execution behavior from Tasks 1–2.
- Produces: verified commits ready for the existing private-repository PR and `main` deployment workflow.

- [ ] **Step 1: Run the complete backend suite with PostgreSQL**

Run the repository's documented PostgreSQL test command from the worktree, using a fresh test database as configured by `tests/infoservice/db/conftest.py`:

```bash
uv run pytest -q
```

Expected: all tests PASS with no unexpected skips or collection errors.

- [ ] **Step 2: Run static and diff checks**

```bash
uv run python -m compileall -q src
git diff --check
git status --short
```

Expected: compilation and diff checks exit 0; status contains only intentional plan tracking changes, if any.

- [ ] **Step 3: Review the final diff against the design**

Confirm from `git diff private/main...HEAD` that:

- every failed run has at most one notification path;
- `TelegramDelivery.send` always receives `RenderedReport`;
- notification failures cannot overwrite run status;
- all exception text is sanitized before DB, Telegram, and logs;
- no environment dump, traceback, token, password, or credential value was added.

- [ ] **Step 4: Commit any plan bookkeeping**

```bash
git add docs/superpowers/plans/2026-08-12-telegram-failure-notifications.md
git commit -m "docs: add Telegram failure notification plan"
```

Skip this commit only if the plan was already committed unchanged before execution.

- [ ] **Step 5: Publish through the existing workflow**

Push the feature branch, open or update the private repository PR, wait for required tests, merge into `main`, and verify the self-hosted deploy job reports healthy `bot`, `scheduler`, and `worker` containers. Then schedule a test report several minutes ahead and confirm exactly one detailed, redacted Telegram error notification arrives for a deliberately invalid credential.
