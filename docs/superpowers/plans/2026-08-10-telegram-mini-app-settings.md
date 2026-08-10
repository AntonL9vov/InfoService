# Telegram Mini App Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and deploy a Telegram-only React Mini App that becomes the primary interface for InfoService reports, rules, schedules, sources, and the encrypted DeepSeek key while retaining the existing bot flows as fallback.

**Architecture:** A React 19 + TypeScript SPA is built by Vite 8 and published at a stable Cloudflare Pages origin. A new FastAPI process stays on the home server and is exposed only through a stable ngrok API domain. Every API request carries signed Telegram `initData` and the ngrok browser-warning bypass header; FastAPI validates auth, enforces exact-origin CORS, and resolves the existing owner before using current domain services. CI tests both stacks, Cloudflare Pages publishes the frontend from `main`, and the self-hosted job deploys the API.

**Tech Stack:** Python 3.11, FastAPI, Uvicorn, Pydantic 2, SQLAlchemy 2 async, PostgreSQL 16, aiogram 3, React 19, TypeScript 6, Vite 8, Vitest, React Testing Library, Playwright, Cloudflare Pages, Docker Compose, ngrok.

## Global Constraints

- The Mini App is Telegram-only; do not add username/password or standalone browser authentication.
- Validate `Telegram.WebApp.initData`, never `initDataUnsafe`, on every API request.
- Accept initData for at most 3,600 seconds and reject materially future-dated data.
- All report, source, and credential access remains owner-scoped at the repository/query layer.
- Never log or return bot tokens, initData, database URLs, Fernet keys, or plaintext DeepSeek keys.
- Enable CORS only for the exact configured `MINI_APP_ORIGIN`; never use `*` or credentialed CORS.
- The frontend API client must use `VITE_API_BASE_URL` and send `ngrok-skip-browser-warning: 1` on every API request.
- Keep current bot configuration commands and callback flows working as fallback.
- Do not add a database migration unless implementation proves the existing schema cannot satisfy an acceptance criterion.
- Node.js 22.12+ is Pages/CI/local build tooling only; the Python runtime image must not contain Node or SPA assets.
- PostgreSQL stays internal; ngrok publishes only the FastAPI `web:8000` service.
- Use Russian user-facing copy and Telegram theme/safe-area variables.
- Preserve existing limits: at most 5 reports per user and 30 sources per report.

---

## File map

### Python backend

- `src/infoservice/web/app.py`: API-only FastAPI factory, route registration, exact CORS, health endpoint.
- `src/infoservice/web/auth.py`: Telegram initData parsing, signature/freshness validation, identity type.
- `src/infoservice/web/dependencies.py`: settings/session/authenticated-user dependencies and transaction lifecycle.
- `src/infoservice/web/errors.py`: stable API error envelope and exception handlers.
- `src/infoservice/web/schemas.py`: public request/response contracts; no ORM or secret leakage.
- `src/infoservice/web/source_forms.py`: explicit source form metadata and safe source serialization.
- `src/infoservice/web/routes/bootstrap.py`: bootstrap metadata endpoint.
- `src/infoservice/web/routes/reports.py`: report CRUD and schedule recomputation.
- `src/infoservice/web/routes/sources.py`: source CRUD through `SourceCatalog`.
- `src/infoservice/web/routes/credentials.py`: DeepSeek safe status, verify/encrypt/upsert/delete.
- `src/infoservice/db/repositories/users.py`: lookup by Telegram user ID without creating an unbound account.
- `src/infoservice/settings.py`: Pages URL/origin and initData max-age settings.

### React frontend

- `frontend/src/types.ts`: API and source-form metadata types.
- `frontend/src/telegram.ts`: narrow adapter around `window.Telegram.WebApp`.
- `frontend/src/api.ts`: configured cross-origin authenticated JSON client, ngrok bypass header, and structured API errors.
- `frontend/src/App.tsx`: bootstrap state and internal navigation stack.
- `frontend/src/features/dashboard/Dashboard.tsx`: report cards and global credential entry.
- `frontend/src/features/reports/ReportEditor.tsx`: basic, filters, and schedule sections.
- `frontend/src/features/sources/SourceList.tsx`: owned source list and actions.
- `frontend/src/features/sources/SourceEditor.tsx`: metadata-driven source form.
- `frontend/src/features/credentials/CredentialEditor.tsx`: safe DeepSeek add/replace/delete UI.
- `frontend/src/components/*`: shared field, error, confirm, loading, and layout primitives.
- `frontend/src/styles.css`: Telegram-themed responsive styles.

### Deployment and documentation

- `Dockerfile`: Python-only API runtime; no frontend build stage or SPA assets.
- `docker-compose.yml`: `web` and `ngrok` services and healthchecks.
- `.github/workflows/test.yml`: Node setup, frontend checks, backend tests, image/deploy gate.
- `.env.example`: safe placeholders for Pages origin and ngrok API settings.
- `scripts/healthcheck.py`: `web` role support if Compose uses the common healthcheck.
- `scripts/deploy.sh`: include web/ngrok diagnostics without changing backup semantics.
- `DEPLOY_HOME_SERVER_RU.md`: Cloudflare Pages, ngrok API, CORS, and BotFather setup.

---

### Task 1: Add the FastAPI process and settings contract

**Files:**
- Modify: `pyproject.toml`
- Modify: `src/infoservice/settings.py`
- Create: `src/infoservice/web/__init__.py`
- Create: `src/infoservice/web/app.py`
- Test: `tests/infoservice/web/test_app.py`
- Modify: `tests/infoservice/test_settings.py`

**Interfaces:**
- Produces: `create_app(settings: Settings | None = None) -> FastAPI`
- Produces: CLI entry point `infoservice-web = src.infoservice.web.app:main`
- Produces settings: `mini_app_url: AnyHttpUrl | None`, `mini_app_origin: AnyHttpUrl | None`, `telegram_init_data_max_age_seconds: int = 3600`

- [ ] **Step 1: Write failing settings and health tests**

```python
def test_mini_app_settings_are_optional(monkeypatch):
    monkeypatch.delenv("MINI_APP_URL", raising=False)
    monkeypatch.delenv("MINI_APP_ORIGIN", raising=False)
    settings = Settings()
    assert settings.mini_app_url is None
    assert settings.mini_app_origin is None
    assert settings.telegram_init_data_max_age_seconds == 3600

def test_healthz_is_public():
    client = TestClient(create_app(settings=test_settings()))
    assert client.get("/healthz").json() == {"status": "ok", "role": "web"}

def test_cors_allows_only_configured_pages_origin():
    client = TestClient(create_app(settings=test_settings(
        mini_app_origin="https://infoservice.pages.dev",
    )))
    allowed = client.options(
        "/api/v1/bootstrap",
        headers={
            "Origin": "https://infoservice.pages.dev",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization,ngrok-skip-browser-warning",
        },
    )
    assert allowed.headers["access-control-allow-origin"] == "https://infoservice.pages.dev"
    rejected = client.options(
        "/api/v1/bootstrap",
        headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"},
    )
    assert "access-control-allow-origin" not in rejected.headers
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `uv run pytest tests/infoservice/test_settings.py tests/infoservice/web/test_app.py -q`

Expected: FAIL because Mini App settings and `src.infoservice.web` do not exist.

- [ ] **Step 3: Add dependencies and minimal application**

Run:

```bash
uv add "fastapi>=0.115,<1" "uvicorn>=0.30,<1"
```

Add the script:

```toml
infoservice-web = "src.infoservice.web.app:main"
```

Implement the API-only factory with docs disabled when `settings.mini_app_url`
is set. When `mini_app_origin` exists, add `CORSMiddleware` with exactly that
origin, `allow_credentials=False`, methods `GET`, `POST`, `PATCH`, `PUT`,
`DELETE`, `OPTIONS`, and headers `Authorization`, `Content-Type`, and
`ngrok-skip-browser-warning`:

```python
def create_app(settings: Settings | None = None) -> FastAPI:
    resolved = settings or Settings()
    app = FastAPI(
        title="InfoService Mini App",
        docs_url=None if resolved.mini_app_url else "/docs",
        redoc_url=None,
    )

    @app.get("/healthz", include_in_schema=False)
    async def healthz() -> dict[str, str]:
        return {"status": "ok", "role": "web"}

    return app

def main() -> None:
    uvicorn.run("src.infoservice.web.app:create_app", factory=True, host="0.0.0.0", port=8000)
```

- [ ] **Step 4: Run focused tests and the existing settings suite**

Run: `uv run pytest tests/infoservice/test_settings.py tests/infoservice/web/test_app.py -q`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pyproject.toml uv.lock src/infoservice/settings.py src/infoservice/web tests/infoservice/test_settings.py tests/infoservice/web/test_app.py
git commit -m "feat: add Mini App web process"
```

---

### Task 2: Validate Telegram initData and resolve the existing owner

**Files:**
- Create: `src/infoservice/web/auth.py`
- Create: `src/infoservice/web/dependencies.py`
- Modify: `src/infoservice/db/repositories/users.py`
- Test: `tests/infoservice/web/test_auth.py`
- Test: `tests/infoservice/db/test_repositories.py`

**Interfaces:**
- Produces: `TelegramIdentity(user_id: int, language_code: str | None)`
- Produces: `validate_init_data(init_data: str, bot_token: str, now: datetime, max_age_seconds: int) -> TelegramIdentity`
- Produces: `UserRepository.get_by_telegram_user_id(telegram_user_id: int) -> User`
- Produces: `AuthenticatedContext(session: AsyncSession, user: User)`
- Produces FastAPI dependency: `get_authenticated_context(request: Request, authorization: Annotated[str | None, Header()] = None) -> AsyncIterator[AuthenticatedContext]`; it reads settings/session factory from `request.app.state`.

- [ ] **Step 1: Add a fixed valid vector and rejection tests**

```python
VALID = (
    "auth_date=1700000000&query_id=AAEAAAE&"
    "user=%7B%22id%22%3A42%2C%22first_name%22%3A%22Anton%22%2C"
    "%22language_code%22%3A%22ru%22%7D&"
    "hash=8a91acc466d09c17161f4250600e660e0e73ab952fc0145409c678e93becbe10"
)

def test_validate_known_init_data_vector():
    identity = validate_init_data(
        VALID,
        "123456:TEST_TOKEN",
        datetime.fromtimestamp(1700000100, timezone.utc),
        3600,
    )
    assert identity == TelegramIdentity(user_id=42, language_code="ru")

@pytest.mark.parametrize("payload", [
    VALID.replace("%3A42", "%3A43"),
    VALID.replace("hash=8a91", "hash=0a91"),
    VALID.split("&hash=", 1)[0],
    "auth_date=1700000000&hash=" + "0" * 64,
])
def test_rejects_tampered_or_incomplete_init_data(payload):
    with pytest.raises(InvalidTelegramInitData, match="authorization is invalid"):
        validate_init_data(
            payload,
            "123456:TEST_TOKEN",
            datetime.fromtimestamp(1700000100, timezone.utc),
            3600,
        )

def test_rejects_expired_and_future_auth_dates():
    with pytest.raises(InvalidTelegramInitData):
        validate_init_data(
            VALID,
            "123456:TEST_TOKEN",
            datetime.fromtimestamp(1700003601, timezone.utc),
            3600,
        )
    with pytest.raises(InvalidTelegramInitData):
        validate_init_data(
            VALID,
            "123456:TEST_TOKEN",
            datetime.fromtimestamp(1699999900, timezone.utc),
            3600,
        )
```

Implement each parametrized mutation explicitly in the test; all must raise
`InvalidTelegramInitData` without including raw initData in `str(error)`.

- [ ] **Step 2: Run auth tests and verify RED**

Run: `uv run pytest tests/infoservice/web/test_auth.py -q`

Expected: FAIL because auth types/functions do not exist.

- [ ] **Step 3: Implement byte-correct validation**

```python
secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
check_string = "\n".join(
    f"{key}={value}" for key, value in sorted(fields.items()) if key != "hash"
)
expected = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
if not hmac.compare_digest(expected, supplied_hash):
    raise InvalidTelegramInitData("Telegram authorization is invalid")
```

Parse the JSON `user`, require an integer `id`, enforce `0 <= age <=
max_age_seconds` with at most 30 seconds of future clock skew, and return only
the narrow identity dataclass.

- [ ] **Step 4: Add owner lookup and transaction dependency**

```python
async def get_by_telegram_user_id(self, telegram_user_id: int) -> User:
    user = await self.session.scalar(
        select(User).where(User.telegram_user_id == telegram_user_id)
    )
    if user is None:
        raise NotFound("Пользователь не найден")
    return user
```

The dependency must read `Authorization`, require the case-insensitive `tma`
scheme, validate the payload, open one async session, resolve the existing user,
yield `(session, user)`, commit on success, and roll back on exception.

- [ ] **Step 5: Run auth and repository tests**

Run: `uv run pytest tests/infoservice/web/test_auth.py tests/infoservice/db/test_repositories.py -q`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/infoservice/web/auth.py src/infoservice/web/dependencies.py src/infoservice/db/repositories/users.py tests/infoservice/web/test_auth.py tests/infoservice/db/test_repositories.py
git commit -m "feat: authenticate Telegram Mini App requests"
```

---

### Task 3: Establish safe API errors, schemas, source metadata, and bootstrap

**Files:**
- Create: `src/infoservice/web/errors.py`
- Create: `src/infoservice/web/schemas.py`
- Create: `src/infoservice/web/source_forms.py`
- Create: `src/infoservice/web/routes/__init__.py`
- Create: `src/infoservice/web/routes/bootstrap.py`
- Modify: `src/infoservice/web/app.py`
- Test: `tests/infoservice/web/conftest.py`
- Test: `tests/infoservice/web/test_bootstrap.py`
- Test: `tests/infoservice/web/test_errors.py`

**Interfaces:**
- Produces: `ApiError(code: str, message: str, fields: dict[str, str] | None)`
- Produces: `SourceFormDefinition(type, label, stability, fields)` and `SourceFieldDefinition(name, label, input_type, required, advanced, default, constraints, options)`
- Produces: `GET /api/v1/bootstrap`
- Produces authenticated `api_client` and second-user fixtures for later tasks.

- [ ] **Step 1: Write failing bootstrap and redaction tests**

```python
async def test_bootstrap_returns_only_owned_safe_data(api_client, user, report):
    response = await api_client.get("/api/v1/bootstrap")
    assert response.status_code == 200
    body = response.json()
    assert body["user"]["telegram_user_id"] == user.telegram_user_id
    assert body["reports"][0]["id"] == str(report.id)
    assert {item["type"] for item in body["source_forms"]} >= {
        "rss", "telegram", "github", "hackernews"
    }
    assert "ciphertext" not in response.text

async def test_error_envelope_does_not_echo_secret(unauthenticated_client):
    response = await unauthenticated_client.get(
        "/api/v1/bootstrap",
        headers={"Authorization": "tma this-must-not-be-echoed"},
    )
    assert response.status_code == 401
    assert response.json() == {
        "error": {"code": "invalid_telegram_auth", "message": "Откройте Mini App заново"}
    }
    assert "this-must-not-be-echoed" not in response.text
```

- [ ] **Step 2: Run tests and verify RED**

Run: `uv run pytest tests/infoservice/web/test_bootstrap.py tests/infoservice/web/test_errors.py -q`

- [ ] **Step 3: Implement explicit form metadata**

Define metadata for every `SourceCatalog.available(settings)` type. Cover these
field groups exactly:

```python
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
```

Give every field a Russian label, concrete input type (`text`, `url`, `number`,
`toggle`, `select`, or `string_list`), required/default/advanced state, numeric
limits, and select options. Assert at module import or in a unit test that the
metadata keys exactly match each capability's Pydantic `model_fields`.

- [ ] **Step 4: Implement safe serializers and bootstrap route**

The bootstrap response must include user ID/language/timezone, report summary,
source definitions filtered through `SourceCatalog.available(settings)`,
schedule kinds `daily`, `weekdays`, `weekly`, `cron`, and DeepSeek status with
only `present`, `key_mask`, `validation_status`, and `last_validated_at`.

- [ ] **Step 5: Register routes before SPA mount and install error handlers**

Map `NotFound` to 404, `LimitExceeded`/`Conflict` to 409, Pydantic field errors
to 422, invalid Telegram data to 401, and unknown exceptions to a generic 500.
Do not place exception reprs in response bodies.

- [ ] **Step 6: Run tests**

Run: `uv run pytest tests/infoservice/web/test_bootstrap.py tests/infoservice/web/test_errors.py tests/infoservice/sources/test_catalog.py -q`

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/infoservice/web tests/infoservice/web
git commit -m "feat: add Mini App bootstrap API"
```

---

### Task 4: Add owner-scoped report and schedule API

**Files:**
- Modify: `src/infoservice/web/schemas.py`
- Create: `src/infoservice/web/routes/reports.py`
- Modify: `src/infoservice/web/app.py`
- Modify: `src/infoservice/db/repositories/reports.py`
- Test: `tests/infoservice/web/test_reports_api.py`
- Modify: `tests/infoservice/db/test_repositories.py`

**Interfaces:**
- Produces: `ReportCreateRequest`, `ReportUpdateRequest`, `ReportResponse`
- Produces: `POST /api/v1/reports`, `GET/PATCH/DELETE /api/v1/reports/{report_id}`

- [ ] **Step 1: Write failing CRUD, ownership, limit, and schedule tests**

```python
async def test_create_report_computes_next_run(api_client):
    response = await api_client.post("/api/v1/reports", json={
        "name": "AI daily",
        "enabled": True,
        "language": "ru",
        "lookback_hours": 24,
        "ai_score_threshold": 7,
        "max_items": 10,
        "categories": ["AI"],
        "exclusions": [],
        "custom_instruction": None,
        "schedule_kind": "daily",
        "schedule_value": "09:00",
        "timezone": "Europe/Moscow",
    })
    assert response.status_code == 201
    assert response.json()["next_run_at"] is not None

async def test_second_user_get_patch_delete_returns_same_404(second_user_client, report):
    path = f"/api/v1/reports/{report.id}"
    get_response = await second_user_client.get(path)
    patch_response = await second_user_client.patch(path, json={"name": "stolen"})
    delete_response = await second_user_client.delete(path)
    assert [get_response.status_code, patch_response.status_code, delete_response.status_code] == [404, 404, 404]
    assert get_response.json() == patch_response.json() == delete_response.json()

async def test_sixth_report_returns_409(api_client):
    for index in range(5):
        response = await api_client.post(
            "/api/v1/reports", json=valid_report_payload(name=f"Report {index}")
        )
        assert response.status_code == 201
    response = await api_client.post(
        "/api/v1/reports", json=valid_report_payload(name="Report 6")
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "limit_exceeded"

async def test_invalid_cron_returns_field_error(api_client):
    payload = valid_report_payload(name="Bad cron")
    payload.update(schedule_kind="cron", schedule_value="* * * * *")
    response = await api_client.post("/api/v1/reports", json=payload)
    assert response.status_code == 422
    assert "schedule_value" in response.json()["error"]["fields"]
```

- [ ] **Step 2: Run tests and verify RED**

Run: `uv run pytest tests/infoservice/web/test_reports_api.py -q`

- [ ] **Step 3: Implement request schemas and mapping**

Use Pydantic bounds matching the model/rules: name 1..255, language `ru|en`,
lookback at least 1, score 0..10, max items 1..30, instruction at most 2,000.
Convert create/update schemas to existing `CreateReport`/`UpdateReport`
dataclasses; do not pass raw dicts into ORM constructors.

Make explicit `custom_instruction: null` clear the stored instruction while an
omitted field remains unchanged. Introduce a repository sentinel used only for
that nullable update field:

```python
class _Unset:
    pass

UNSET = _Unset()

@dataclass(frozen=True, slots=True)
class UpdateReport:
    # existing fields remain unchanged
    custom_instruction: str | None | _Unset = UNSET
```

`ReportRepository.update` skips `UNSET` but assigns `None`; add a repository
regression test proving a previously stored instruction can be cleared. Update
the bot rules flow to continue passing `None` when the user enters `-`.

- [ ] **Step 4: Recompute schedule atomically**

For create, enabled schedule updates, or timezone changes, first merge omitted
PATCH fields with the owned report's current schedule values, then calculate:

```python
spec = ScheduleSpec(request.schedule_kind, request.schedule_value, timezone_name)
next_run_at = next_occurrence(spec, datetime.now(timezone.utc)) if request.enabled else None
```

Call `ReportRepository` with the authenticated user's UUID. Return 404 for both
absent and foreign reports.

- [ ] **Step 5: Run report API and scheduler tests**

Run: `uv run pytest tests/infoservice/web/test_reports_api.py tests/infoservice/scheduling -q`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/infoservice/web/schemas.py src/infoservice/web/routes/reports.py src/infoservice/web/app.py tests/infoservice/web/test_reports_api.py
git commit -m "feat: add report settings API"
```

---

### Task 5: Add metadata-validated source API

**Files:**
- Modify: `src/infoservice/web/schemas.py`
- Create: `src/infoservice/web/routes/sources.py`
- Modify: `src/infoservice/web/app.py`
- Test: `tests/infoservice/web/test_sources_api.py`

**Interfaces:**
- Produces: `SourceWriteRequest(source_type: str, enabled: bool, config: dict[str, Any])`
- Produces: `SourceResponse`
- Produces source list/create/update/delete endpoints from the specification.

- [ ] **Step 1: Write failing tests for each source family**

Use a parametrized valid payload table containing all available families:

```python
VALID_CONFIGS = {
    "rss": {"name": "Python", "url": "https://example.com/feed.xml", "enabled": True},
    "telegram": {"channel": "python_news", "enabled": True, "fetch_limit": 20},
    "github": {"type": "repo_releases", "owner": "pallets", "repo": "flask", "enabled": True},
    "hackernews": {"enabled": True, "fetch_top_stories": 30, "min_score": 100},
    "reddit": {"subreddit": "python", "enabled": True, "sort": "hot", "time_filter": "day", "fetch_limit": 25, "min_score": 10},
    "google_news": {"query": "artificial intelligence", "enabled": True, "language": "en", "country": "US", "max_results": 50},
    "gdelt": {"query": "AI", "enabled": True, "mode": "ArtList", "max_records": 75},
    "ossinsight": {"enabled": True, "period": "past_24_hours", "languages": ["Python"], "keywords": [], "min_stars": 5, "max_items": 30},
}
```

Add Twitter/OpenBB cases only when their settings flags are enabled. Also test
unsafe RSS URL, foreign report/source, unavailable optional type, unknown extra
field, derived display name, the 31st source, toggle, update, and delete.

- [ ] **Step 2: Run tests and verify RED**

Run: `uv run pytest tests/infoservice/web/test_sources_api.py -q`

- [ ] **Step 3: Implement validation and normalized storage**

```python
capability = next(
    item for item in SourceCatalog.available(settings)
    if item.type == request.source_type
)
parsed_input = capability.schema.model_validate({
    **request.config,
    "enabled": request.enabled,
})
SourceCatalog.validate(request.source_type, parsed_input.model_dump(), settings)
config = parsed_input.model_dump(mode="json", exclude_none=True)
display_name = source_display_name(request.source_type, config)
```

Extract the existing display-name rule into one shared source helper if both bot
and API need it. Keep `enabled` consistent in the stored config and `Source`
column, with the column authoritative for execution toggling.

- [ ] **Step 4: Implement owner-scoped routes**

Creation must resolve the report with `get_owned`; updates/deletes must use
`get_source_owned`. Never accept `report_id` on update. Serialize config only
after normalization.

- [ ] **Step 5: Run source API and domain tests**

Run: `uv run pytest tests/infoservice/web/test_sources_api.py tests/infoservice/sources tests/infoservice/execution/test_horizon.py -q`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/infoservice/web src/infoservice/sources src/infoservice/bot/handlers/sources.py tests/infoservice/web/test_sources_api.py
git commit -m "feat: add source settings API"
```

---

### Task 6: Add safe DeepSeek credential API

**Files:**
- Create: `src/infoservice/credentials.py`
- Modify: `src/infoservice/bot/handlers/credentials.py`
- Modify: `src/infoservice/web/schemas.py`
- Create: `src/infoservice/web/routes/credentials.py`
- Modify: `src/infoservice/web/app.py`
- Test: `tests/infoservice/web/test_credentials_api.py`
- Modify: `tests/infoservice/bot/test_credentials.py`

**Interfaces:**
- Produces shared `save_deepseek_key(session: AsyncSession, user: User, key: str, cipher: CredentialCipher, verifier: DeepSeekVerifier) -> LLMCredential` and `delete_deepseek_key(session: AsyncSession, user: User) -> bool`
- Produces credential GET/PUT/DELETE endpoints from the specification.

- [ ] **Step 1: Write failing secret-safety tests**

```python
async def test_put_verifies_encrypts_and_never_returns_plaintext(api_client, session):
    response = await api_client.put(
        "/api/v1/credentials/deepseek", json={"key": "sk-secret-value"}
    )
    assert response.status_code == 200
    assert "sk-secret-value" not in response.text
    stored = await session.scalar(select(LLMCredential))
    assert stored.ciphertext != b"sk-secret-value"
    assert response.json()["key_mask"] == stored.key_mask

async def test_invalid_key_is_422_and_unavailable_verifier_is_503(api_client, verifier):
    verifier.verify.side_effect = InvalidCredential()
    invalid = await api_client.put(
        "/api/v1/credentials/deepseek", json={"key": "bad-key"}
    )
    assert invalid.status_code == 422
    verifier.verify.side_effect = CredentialVerificationUnavailable()
    unavailable = await api_client.put(
        "/api/v1/credentials/deepseek", json={"key": "sk-unreachable"}
    )
    assert unavailable.status_code == 503

async def test_delete_disables_owned_reports_only(api_client, session, user, second_user):
    owned = Report(user_id=user.id, name="Owned", enabled=True, schedule_kind="daily", schedule_value="09:00")
    foreign = Report(user_id=second_user.id, name="Foreign", enabled=True, schedule_kind="daily", schedule_value="09:00")
    session.add_all([owned, foreign])
    await session.commit()
    response = await api_client.delete("/api/v1/credentials/deepseek")
    await session.refresh(owned)
    await session.refresh(foreign)
    assert response.status_code == 204
    assert owned.enabled is False
    assert foreign.enabled is True

async def test_get_never_contains_ciphertext(api_client, stored_credential):
    response = await api_client.get("/api/v1/credentials/deepseek")
    assert response.status_code == 200
    assert response.json()["key_mask"] == stored_credential.key_mask
    assert "ciphertext" not in response.text
```

- [ ] **Step 2: Run tests and verify RED**

Run: `uv run pytest tests/infoservice/web/test_credentials_api.py -q`

- [ ] **Step 3: Extract shared credential service**

Move verification, encryption, masking, repository upsert, and report enable/
disable behavior from the bot handler into `src/infoservice/credentials.py`.
Keep the plaintext key in a local variable only. Make bot and API call the same
service so behavior cannot drift.

- [ ] **Step 4: Implement routes and exception mapping**

Use `asyncio.to_thread(verifier.verify, key)`. Return only:

```json
{
  "present": true,
  "key_mask": "sk-…abcd",
  "validation_status": "unknown",
  "last_validated_at": null
}
```

Never serialize the ORM object directly.

- [ ] **Step 5: Run bot, credential, and web tests**

Run: `uv run pytest tests/infoservice/web/test_credentials_api.py tests/infoservice/bot/test_credentials.py tests/infoservice/security/test_credentials.py -q`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/infoservice/credentials.py src/infoservice/bot/handlers/credentials.py src/infoservice/web tests/infoservice/web/test_credentials_api.py tests/infoservice/bot/test_credentials.py
git commit -m "feat: add credential settings API"
```

---

### Task 7: Scaffold the React/Vite application and authenticated client

**Files:**
- Create: `frontend/package.json`
- Create: `frontend/package-lock.json`
- Create: `frontend/tsconfig.json`
- Create: `frontend/tsconfig.app.json`
- Create: `frontend/tsconfig.node.json`
- Create: `frontend/vite.config.ts`
- Create: `frontend/index.html`
- Create: `frontend/src/main.tsx`
- Create: `frontend/src/types.ts`
- Create: `frontend/src/telegram.ts`
- Create: `frontend/src/api.ts`
- Create: `frontend/src/test/setup.ts`
- Test: `frontend/src/api.test.ts`
- Test: `frontend/src/telegram.test.ts`

**Interfaces:**
- Produces: `telegram.ready()`, `telegram.initData()`, `telegram.backButton`, `telegram.mainButton`, `telegram.theme()`
- Produces: `api.request<T>(path: string, init?: RequestInit) -> Promise<T>`
- Produces: `ApiError` with `status`, `code`, `message`, and `fields`.

- [ ] **Step 1: Create deterministic Vite package scripts**

```json
{
  "scripts": {
    "dev": "vite",
    "preview": "vite preview",
    "test": "vitest run",
    "typecheck": "tsc -b --pretty false",
    "build": "tsc -b && vite build"
  }
}
```

Install React 19, React DOM 19, Vite 8, TypeScript 6, plugin-react 6,
Vitest, jsdom, React Testing Library, and `@playwright/test`; commit the
generated lockfile. Set `engines.node` to `>=22.12.0`. Add an `e2e` script:
`playwright test`.

- [ ] **Step 2: Write failing client and Telegram adapter tests**

```tsx
it("sends initData without logging or exposing it in errors", async () => {
  window.Telegram = fakeTelegram("signed-init-data");
  mockFetch.mockResolvedValue(jsonResponse({ reports: [] }));
  await api.request("/api/v1/bootstrap");
  expect(mockFetch).toHaveBeenCalledWith(
    "https://api.example.ngrok.dev/api/v1/bootstrap",
    expect.objectContaining({
      headers: expect.objectContaining({
        Authorization: "tma signed-init-data",
        "ngrok-skip-browser-warning": "1",
      }),
    }),
  );
});

it("maps 401 to reopen guidance and 422 fields to ApiError", async () => {
  mockFetch
    .mockResolvedValueOnce(jsonResponse({ error: { code: "invalid_telegram_auth", message: "Откройте Mini App заново" } }, 401))
    .mockResolvedValueOnce(jsonResponse({ error: { code: "validation_error", message: "Проверьте поля", fields: { name: "Обязательное поле" } } }, 422));
  await expect(api.request("/api/v1/bootstrap")).rejects.toMatchObject({
    status: 401,
    code: "invalid_telegram_auth",
  });
  await expect(api.request("/api/v1/reports", { method: "POST", body: "{}" })).rejects.toMatchObject({
    status: 422,
    fields: { name: "Обязательное поле" },
  });
});
```

- [ ] **Step 3: Run tests and verify RED**

Run: `cd frontend && npm test`

- [ ] **Step 4: Implement the narrow global adapter and API client**

Declare only Telegram APIs actually used. Call `ready()` and `expand()` once.
The client requires and normalizes `import.meta.env.VITE_API_BASE_URL`, prefixes
every API path with it, and sends `ngrok-skip-browser-warning: 1`. It sets
`Content-Type: application/json` for bodies, parses the stable error envelope,
and never includes request headers/body in thrown messages. Tests set the API
base explicitly and reject a missing/invalid production value.

- [ ] **Step 5: Add canonical React 19 entry point**

```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode><App /></StrictMode>,
);
```

- [ ] **Step 6: Run frontend tests, typecheck, and build**

Run: `cd frontend && npm test && npm run typecheck && npm run build`

Expected: all commands exit 0 and `frontend/dist/index.html` exists.

- [ ] **Step 7: Commit**

```bash
git add frontend
git commit -m "feat: scaffold Telegram Mini App frontend"
```

---

### Task 8: Build dashboard and report editor

**Files:**
- Create: `frontend/src/App.tsx`
- Create: `frontend/src/components/AppShell.tsx`
- Create: `frontend/src/components/FieldError.tsx`
- Create: `frontend/src/components/ConfirmSheet.tsx`
- Create: `frontend/src/features/dashboard/Dashboard.tsx`
- Create: `frontend/src/features/reports/ReportEditor.tsx`
- Create: `frontend/src/styles.css`
- Test: `frontend/src/App.test.tsx`
- Test: `frontend/src/features/reports/ReportEditor.test.tsx`

**Interfaces:**
- Consumes: bootstrap/report API contracts and Telegram adapter from Task 7.
- Produces: navigation states `dashboard`, `report-create`, `report-edit`, `credentials`.
- Produces: controlled `ReportDraft` matching backend request names exactly.

- [ ] **Step 1: Write failing dashboard/navigation/form tests**

```tsx
it("renders owned report cards and opens the editor", async () => {
  render(<App />);
  expect(await screen.findByText("AI daily")).toBeVisible();
  await user.click(screen.getByText("AI daily"));
  expect(screen.getByRole("heading", { name: "Настройка отчёта" })).toBeVisible();
});

it("keeps a dirty draft after a failed save and retries it", async () => {
  mockRequest.mockRejectedValueOnce(new ApiError(503, "unavailable", "Сервис недоступен"));
  render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
  await user.clear(screen.getByLabelText("Название"));
  await user.type(screen.getByLabelText("Название"), "Новый отчёт");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(screen.getByLabelText("Название")).toHaveValue("Новый отчёт");
  mockRequest.mockResolvedValueOnce({ ...reportFixture, name: "Новый отчёт" });
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Сохранено")).toBeVisible();
});

it("confirms report deletion before sending DELETE", async () => {
  render(<ReportEditor report={reportFixture} onDeleted={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Удалить отчёт" }));
  expect(mockRequest).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "DELETE" }));
  await user.click(screen.getByRole("button", { name: "Да, удалить" }));
  expect(mockRequest).toHaveBeenCalledWith(`/api/v1/reports/${reportFixture.id}`, expect.objectContaining({ method: "DELETE" }));
});

it("uses Telegram BackButton to return to dashboard", async () => {
  render(<App />);
  await user.click(await screen.findByText("AI daily"));
  fakeTelegram.backButton.emitClick();
  expect(await screen.findByRole("heading", { name: "Мои отчёты" })).toBeVisible();
});
```

- [ ] **Step 2: Run tests and verify RED**

Run: `cd frontend && npm test -- App.test.tsx ReportEditor.test.tsx`

- [ ] **Step 3: Implement dashboard and internal navigation stack**

Bootstrap once on app mount. Render loading/error/retry/empty/populated states.
Keep navigation in React state so no public deep links are required. Report
cards show name, enabled state, source count, and localized next run.

- [ ] **Step 4: Implement report sections and validation**

Use controlled fields for `Основное`, `Фильтры`, and `Расписание`. Disable
Telegram MainButton unless the draft is valid and differs from the last server
snapshot. On 422, map backend field identifiers to `FieldError`. On save,
replace state with the returned `ReportResponse`.

- [ ] **Step 5: Add Telegram-themed responsive CSS**

Use `--tg-theme-bg-color`, `--tg-theme-text-color`, `--tg-theme-hint-color`,
`--tg-theme-button-color`, and safe-area insets. Maintain touch targets of at
least 44px and a single-column layout below 720px.

- [ ] **Step 6: Run tests/typecheck/build**

Run: `cd frontend && npm test && npm run typecheck && npm run build`

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add frontend/src
git commit -m "feat: add Mini App report dashboard"
```

---

### Task 9: Build metadata-driven source management

**Files:**
- Create: `frontend/src/components/DynamicField.tsx`
- Create: `frontend/src/features/sources/SourceList.tsx`
- Create: `frontend/src/features/sources/SourceEditor.tsx`
- Modify: `frontend/src/features/reports/ReportEditor.tsx`
- Test: `frontend/src/features/sources/SourceEditor.test.tsx`
- Test: `frontend/src/features/sources/SourceList.test.tsx`

**Interfaces:**
- Consumes: `SourceFormDefinition` from bootstrap and source endpoints.
- Produces: generic conversion between UI values and `SourceWriteRequest.config`.

- [ ] **Step 1: Write failing dynamic-form tests**

```tsx
it.each(["rss", "telegram", "github", "hackernews"])(
  "renders required and advanced fields for %s",
  async (sourceType) => {
    const definition = sourceFormFixtures.find((item) => item.type === sourceType)!;
    render(<SourceEditor definition={definition} reportId="report-1" onSaved={vi.fn()} />);
    for (const field of definition.fields.filter((item) => item.required && !item.advanced)) {
      expect(screen.getByLabelText(field.label)).toBeVisible();
    }
    await user.click(screen.getByRole("button", { name: "Расширенные настройки" }));
    for (const field of definition.fields.filter((item) => item.advanced)) {
      expect(screen.getByLabelText(field.label)).toBeVisible();
    }
  },
);

it("switches GitHub target fields between repository and user modes", async () => {
  render(<SourceEditor definition={githubDefinition} reportId="report-1" onSaved={vi.fn()} />);
  await user.selectOptions(screen.getByLabelText("Что отслеживать"), "user_events");
  expect(screen.getByLabelText("Пользователь")).toBeVisible();
  expect(screen.queryByLabelText("Репозиторий")).not.toBeVisible();
});

it("converts string_list inputs to trimmed unique arrays", async () => {
  render(<SourceEditor definition={twitterDefinition} reportId="report-1" onSaved={vi.fn()} />);
  await user.type(screen.getByLabelText("Пользователи"), "alice, bob, alice");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(mockRequest).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    body: expect.stringContaining('"users":["alice","bob"]'),
  }));
});

it("keeps values and renders backend field errors after failed save", async () => {
  mockRequest.mockRejectedValueOnce(new ApiError(422, "validation_error", "Проверьте поля", { url: "Недоступный URL" }));
  render(<SourceEditor definition={rssDefinition} reportId="report-1" onSaved={vi.fn()} />);
  await user.type(screen.getByLabelText("URL"), "http://127.0.0.1/feed");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByText("Недоступный URL")).toBeVisible();
  expect(screen.getByLabelText("URL")).toHaveValue("http://127.0.0.1/feed");
});

it("confirms delete and updates the owned list", async () => {
  render(<SourceList reportId="report-1" initialSources={[rssSource]} />);
  await user.click(screen.getByRole("button", { name: "Удалить Python" }));
  await user.click(screen.getByRole("button", { name: "Да, удалить" }));
  expect(mockRequest).toHaveBeenCalledWith(`/api/v1/sources/${rssSource.id}`, expect.objectContaining({ method: "DELETE" }));
  expect(screen.queryByText("Python")).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run tests and verify RED**

Run: `cd frontend && npm test -- SourceEditor.test.tsx SourceList.test.tsx`

- [ ] **Step 3: Implement generic fields from metadata**

Map `text/url/number/toggle/select/string_list` to focused components. Keep
advanced fields collapsed initially. Required/default/options/min/max values
come from the backend catalog; do not maintain a second per-source schema in
React.

- [ ] **Step 4: Implement source CRUD UX**

List display name, type label, and enabled state. Create/edit uses the same
editor. Toggle and delete update the list from server responses. Preserve the
draft after network/422 failure and require confirmation before delete.

- [ ] **Step 5: Run frontend verification**

Run: `cd frontend && npm test && npm run typecheck && npm run build`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/DynamicField.tsx frontend/src/features/sources frontend/src/features/reports/ReportEditor.tsx
git commit -m "feat: add Mini App source editor"
```

---

### Task 10: Build credential UI and complete Telegram controls

**Files:**
- Create: `frontend/src/features/credentials/CredentialEditor.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/telegram.ts`
- Modify: `frontend/src/styles.css`
- Test: `frontend/src/features/credentials/CredentialEditor.test.tsx`
- Modify: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes credential status and endpoints from Task 6.
- Completes Telegram MainButton/BackButton lifecycle for every editor.

- [ ] **Step 1: Write failing credential and auth-expiry tests**

```tsx
it("shows only the safe mask and never pre-fills a stored key", async () => {
  render(<CredentialEditor status={storedStatus} />);
  expect(screen.getByText("sk-…abcd")).toBeVisible();
  expect(screen.getByLabelText("Новый ключ")).toHaveValue("");
});

it("requires confirmation before replacement and deletion", async () => {
  render(<CredentialEditor status={storedStatus} onChanged={vi.fn()} />);
  await user.type(screen.getByLabelText("Новый ключ"), "sk-new-secret");
  await user.click(screen.getByRole("button", { name: "Заменить ключ" }));
  expect(mockRequest).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Да, заменить" }));
  expect(mockRequest).toHaveBeenCalledWith("/api/v1/credentials/deepseek", expect.objectContaining({ method: "PUT" }));
});

it("keeps a rejected key in the input for correction", async () => {
  mockRequest.mockRejectedValueOnce(new ApiError(422, "invalid_key", "Ключ не принят"));
  render(<CredentialEditor status={emptyStatus} onChanged={vi.fn()} />);
  await user.type(screen.getByLabelText("Новый ключ"), "bad-key");
  await user.click(screen.getByRole("button", { name: "Сохранить ключ" }));
  expect(await screen.findByText("Ключ не принят")).toBeVisible();
  expect(screen.getByLabelText("Новый ключ")).toHaveValue("bad-key");
});

it("shows reopen guidance for any API 401", async () => {
  mockRequest.mockRejectedValueOnce(new ApiError(401, "invalid_telegram_auth", "Откройте Mini App заново"));
  render(<App />);
  expect(await screen.findByText("Откройте Mini App заново")).toBeVisible();
  expect(screen.getByRole("button", { name: "Закрыть" })).toBeVisible();
});
```

- [ ] **Step 2: Run tests and verify RED**

Run: `cd frontend && npm test -- CredentialEditor.test.tsx App.test.tsx`

- [ ] **Step 3: Implement add/replace/delete flows**

Never render plaintext outside the password input. Clear it only after a
successful PUT or explicit navigation confirmation. Update global credential
status from the server response; deleting shows the report-disable warning.

- [ ] **Step 4: Finalize Telegram control cleanup**

Every screen that registers BackButton/MainButton callbacks must unregister
them on unmount. Call `enableClosingConfirmation()` only while a form is dirty,
then disable it after save/discard.

- [ ] **Step 5: Run all frontend checks**

Run: `cd frontend && npm test && npm run typecheck && npm run build`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src
git commit -m "feat: add Mini App credential settings"
```

---

### Task 11: Add the Mini App launch button without removing fallback UI

**Files:**
- Modify: `src/infoservice/bot/keyboards.py`
- Modify: `src/infoservice/bot/handlers/start.py`
- Test: `tests/infoservice/bot/test_onboarding.py`
- Test: `tests/infoservice/bot/test_commands.py`

**Interfaces:**
- Consumes: `Settings.mini_app_url`
- Produces: main-menu `WebAppInfo(url=mini_app_url)` button only when configured.

- [ ] **Step 1: Write failing configured/unconfigured menu tests**

```python
def test_main_menu_adds_web_app_button_when_url_is_configured():
    markup = main_menu("https://example.ngrok.dev")
    button = next(
        button for row in markup.inline_keyboard for button in row
        if button.text == "⚙️ Открыть настройки"
    )
    assert str(button.web_app.url) == "https://example.ngrok.dev/"

def test_main_menu_keeps_fallback_callbacks_without_url():
    markup = main_menu(None)
    callback_data = {
        button.callback_data
        for row in markup.inline_keyboard
        for button in row
        if button.callback_data
    }
    assert {"reports", "report:create", "llm", "settings", "help"} <= callback_data
    assert all(button.web_app is None for row in markup.inline_keyboard for button in row)
```

- [ ] **Step 2: Run tests and verify RED**

Run: `uv run pytest tests/infoservice/bot/test_onboarding.py tests/infoservice/bot/test_commands.py -q`

- [ ] **Step 3: Pass the configured URL into menu construction**

Change `main_menu()` to accept `mini_app_url: str | None`. Insert a
`KeyboardButton`/Web App control supported in the private bot chat while keeping
the current reports, DeepSeek, settings, and help callback controls. Update all
call sites to pass `settings.mini_app_url` via injected settings; do not delete
FSM routers.

- [ ] **Step 4: Run full bot tests**

Run: `uv run pytest tests/infoservice/bot -q`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/infoservice/bot tests/infoservice/bot
git commit -m "feat: launch settings Mini App from bot"
```

---

### Task 12: Package the API web process in Docker

**Files:**
- Modify: `Dockerfile`
- Modify: `docker-compose.yml`
- Modify: `scripts/healthcheck.py`
- Modify: `tests/infoservice/test_deployment.py`

**Interfaces:**
- Produces Compose service `web` on internal port 8000.
- Keeps the runtime image Python-only, with no SPA files or Node.js.
- Produces a web healthcheck consumed by deploy `--wait`.

- [ ] **Step 1: Add failing deployment contract tests**

```python
def test_runtime_image_does_not_package_frontend():
    dockerfile = (ROOT / "Dockerfile").read_text()
    assert "FROM node:" not in dockerfile
    assert "frontend/dist" not in dockerfile

def test_compose_runs_internal_healthy_web_service():
    compose = (ROOT / "docker-compose.yml").read_text()
    assert "  web:" in compose
    assert '["infoservice-web"]' in compose
    assert "8000:8000" not in compose
```

- [ ] **Step 2: Run tests and verify RED**

Run: `uv run pytest tests/infoservice/test_deployment.py -q`

- [ ] **Step 3: Keep the image API-only**

Ensure the existing Python runtime installs the new FastAPI/Uvicorn dependencies
and exposes the `infoservice-web` command. Do not copy `frontend`, `dist`, or
`node_modules` and do not add a Node stage; Pages owns the frontend artifact.

- [ ] **Step 4: Add web service and healthcheck**

The service uses the same build target and env file as bot/worker, depends on
successful migration, runs `infoservice-web`, exposes only `8000` to the Compose
network, and checks `http://127.0.0.1:8000/healthz` without curl dependency
(extend the Python healthcheck script or use Python stdlib).

- [ ] **Step 5: Verify tests and Compose resolution**

Run:

```bash
uv run pytest tests/infoservice/test_deployment.py -q
ENV_FILE=.env.example docker compose --env-file .env.example config --quiet
docker build --target runtime -t infoservice-mini-app:test .
```

Expected: all commands exit 0.

- [ ] **Step 6: Commit**

```bash
git add Dockerfile docker-compose.yml scripts/healthcheck.py tests/infoservice/test_deployment.py
git commit -m "build: package Mini App API service"
```

---

### Task 13: Publish the frontend with Cloudflare Pages and expose the API through ngrok

**Files:**
- Modify: `docker-compose.yml`
- Modify: `.env.example`
- Modify: `scripts/deploy.sh`
- Modify: `tests/infoservice/test_deployment.py`
- Modify: `DEPLOY_HOME_SERVER_RU.md`

**Interfaces:**
- Consumes on server: `NGROK_AUTHTOKEN`, `NGROK_DOMAIN`, `MINI_APP_URL`, `MINI_APP_ORIGIN`.
- Consumes in Pages build: public `VITE_API_BASE_URL`.
- Produces Compose service `ngrok` forwarding the stable domain to `web:8000`.
- Produces a stable `https://<project>.pages.dev` Mini App URL from private-repo Git integration.

- [ ] **Step 1: Write failing env/Compose/diagnostic contract tests**

```python
def test_ngrok_publishes_only_web_and_uses_protected_env():
    compose = (ROOT / "docker-compose.yml").read_text()
    assert "  ngrok:" in compose
    assert "NGROK_AUTHTOKEN" in compose
    assert "NGROK_DOMAIN" in compose
    assert "web:8000" in compose
    assert "postgres:5432" not in compose.split("  ngrok:", 1)[1]

def test_env_template_documents_mini_app_contract():
    template = (ROOT / ".env.example").read_text()
    assert "MINI_APP_URL=https://replace.pages.dev" in template
    assert "MINI_APP_ORIGIN=https://replace.pages.dev" in template
    assert "NGROK_AUTHTOKEN=replace-with-ngrok-token" in template
    assert "NGROK_DOMAIN=replace.ngrok.dev" in template
```

- [ ] **Step 2: Run tests and verify RED**

Run: `uv run pytest tests/infoservice/test_deployment.py -q`

- [ ] **Step 3: Add the ngrok Compose service**

Use the official ngrok image pinned to a non-floating release or digest. Pass
the auth token through environment and invoke HTTP forwarding for the assigned
domain to `web:8000`. Depend on healthy `web`; do not expose an ngrok inspector
port to the host.

- [ ] **Step 4: Extend deployment diagnostics safely**

On failure, include `web` and `ngrok` in Compose status/log diagnostics. Do not
print the effective Compose config or environment, because it contains tunnel
and application secrets. Preserve the existing pre-deploy backup order and
14-backup retention exactly.

- [ ] **Step 5: Document ngrok API and Cloudflare Pages setup**

Add exact Russian steps to create/sign in to ngrok, copy the assigned free
development domain and auth token into `/etc/infoservice/infoservice.env`.
Then document Cloudflare Dashboard -> Workers & Pages -> Create -> Pages ->
Connect to Git, authorize the private repository, production branch `main`, root
directory `frontend`, build command `npm run build`, output directory `dist`,
and public build variable `VITE_API_BASE_URL=https://<ngrok-domain>`.

Set `MINI_APP_URL` and `MINI_APP_ORIGIN` to the exact resulting
`https://<project>.pages.dev` origin. Do not include a trailing slash in the
origin. Explain that BotFather and the bot button use the Pages URL, while ngrok
is API-only. Verify `/healthz` with the ngrok bypass header and verify a CORS
preflight from the Pages origin. Reiterate never to paste tokens in chat/GitHub.

- [ ] **Step 6: Run deployment tests and Compose config check**

Run:

```bash
uv run pytest tests/infoservice/test_deployment.py tests/infoservice/test_settings.py -q
ENV_FILE=.env.example docker compose --env-file .env.example config --quiet
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add docker-compose.yml .env.example scripts/deploy.sh tests/infoservice/test_deployment.py DEPLOY_HOME_SERVER_RU.md
git commit -m "ops: publish Mini App frontend and API"
```

---

### Task 14: Gate deployment on both stacks and prove the complete flow

**Files:**
- Modify: `.github/workflows/test.yml`
- Create: `tests/infoservice/web/test_acceptance.py`
- Create: `scripts/seed_mini_app_e2e.py`
- Create: `frontend/playwright.config.ts`
- Create: `frontend/e2e/settings.spec.ts`
- Modify: `tests/infoservice/test_acceptance.py`
- Modify: `README_RU.md`
- Modify: `DEPLOY_HOME_SERVER_RU.md`

**Interfaces:**
- Produces one CI test job that validates Python, React, and the production build before deploy.
- Produces acceptance evidence for auth, report, source, schedule, and credential-safe status.

- [ ] **Step 1: Write failing acceptance and workflow contract tests**

```python
async def test_authenticated_mini_app_settings_journey(api_client):
    created = await api_client.post("/api/v1/reports", json=valid_report_payload())
    report_id = created.json()["id"]
    source = await api_client.post(
        f"/api/v1/reports/{report_id}/sources",
        json={"source_type": "rss", "enabled": True, "config": valid_rss()},
    )
    assert source.status_code == 201
    changed = await api_client.patch(
        f"/api/v1/reports/{report_id}",
        json={"schedule_kind": "weekdays", "schedule_value": "08:30", "timezone": "Europe/Moscow"},
    )
    assert changed.json()["next_run_at"] is not None
    status = await api_client.get("/api/v1/credentials/deepseek")
    assert set(status.json()) <= {"present", "key_mask", "validation_status", "last_validated_at"}
```

Add deployment assertions for `actions/setup-node` pinned by full SHA, Node 22,
`npm ci`, `npm test`, `npm run typecheck`, and `npm run build` before pytest/deploy.

Add an executable E2E seed script that accepts `--reset`, reads only
`TEST_DATABASE_URL`, truncates test users with cascade, and creates user
`telegram_user_id=424242`, `chat_id=424242`, timezone `Europe/Moscow`. It must
refuse to run unless `TEST_DATABASE_URL` is set and contains a database name
ending in `_test`.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `uv run pytest tests/infoservice/web/test_acceptance.py tests/infoservice/test_deployment.py -q`

- [ ] **Step 3: Update CI deterministically**

Add pinned `actions/setup-node` with `node-version: "22"` and npm cache keyed by
`frontend/package-lock.json`. Run frontend commands in `frontend`. Keep current
Python/uv action pins, PostgreSQL service, main/workflow_dispatch deploy gate,
self-hosted labels, concurrency, and `persist-credentials: false`.

Install Playwright Chromium in CI after `npm ci`. Build with
`VITE_API_BASE_URL=http://127.0.0.1:8000`, start FastAPI on port 8000 with
`MINI_APP_ORIGIN=http://127.0.0.1:4173`, and serve the built SPA with
`vite preview --host 127.0.0.1 --port 4173`. This deliberately tests two origins
and a real successful CORS preflight. The browser journey generates a fresh
Telegram signature using Node's `createHmac` and installs this minimal Telegram
object before page load:

```ts
await page.addInitScript(({ initData }) => {
  window.Telegram = {
    WebApp: {
      initData,
      ready() {},
      expand() {},
      close() {},
      BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} },
      MainButton: { show() {}, hide() {}, setText() {}, onClick() {}, offClick() {}, enable() {}, disable() {} },
      themeParams: {},
    },
  };
}, { initData: signInitData({ id: 424242 }, process.env.TELEGRAM_BOT_TOKEN!) });

await page.goto("http://127.0.0.1:4173/");
await page.getByRole("button", { name: "Создать отчёт" }).click();
await page.getByLabel("Название").fill("E2E report");
await page.getByRole("button", { name: "Сохранить" }).click();
await expect(page.getByText("E2E report")).toBeVisible();
```

Continue the same test by adding an RSS source, changing the schedule to
weekdays at `08:30`, reopening the page, and asserting persisted values. Check
the credential screen contains only `Ключ не добавлен`; do not call DeepSeek in
browser E2E.

- [ ] **Step 4: Document user flow and fallback**

Update Russian README/operations guide with: open bot, tap `Открыть настройки`,
manage reports/sources/schedule/key, and use old bot commands if tunnel or web is
unavailable. Include no secret values or screenshots containing tokens.

- [ ] **Step 5: Run complete local verification**

Run:

```bash
uv sync --frozen --extra dev
uv run alembic upgrade head
uv run pytest -q
cd frontend
npm ci
npx playwright install chromium
npm test
npm run typecheck
VITE_API_BASE_URL=http://127.0.0.1:8000 npm run build
cd ..
uv run python scripts/seed_mini_app_e2e.py --reset
MINI_APP_ORIGIN=http://127.0.0.1:4173 \
uv run infoservice-web > /tmp/infoservice-web-e2e.log 2>&1 &
web_pid=$!
trap 'kill "$web_pid"' EXIT
cd frontend
npm run preview -- --host 127.0.0.1 --port 4173 > /tmp/infoservice-frontend-e2e.log 2>&1 &
frontend_pid=$!
trap 'kill "$frontend_pid" "$web_pid"' EXIT
npm run e2e
cd ..
ENV_FILE=.env.example docker compose --env-file .env.example config --quiet
docker build --target runtime -t infoservice-mini-app:final .
git diff --check
```

Expected: every command exits 0; pytest has no failures; frontend tests,
typecheck, and build pass; Compose config and Docker build succeed.

- [ ] **Step 6: Run manual Telegram smoke test after server env setup**

Verify in official Telegram mobile and desktop clients:

1. Web App button opens the Cloudflare Pages HTTPS URL without an ngrok warning page.
2. Dashboard loads owned reports without a login prompt.
3. Create and edit one report, RSS source, and schedule.
4. Replace the DeepSeek key and confirm only its mask is displayed.
5. Close/reopen Mini App and confirm persisted values reload.
6. Confirm old `/reports` and DeepSeek bot controls still work.
7. Confirm browser devtools show API requests only to the configured ngrok
   domain and no CORS failures.

- [ ] **Step 7: Commit**

```bash
git add .github/workflows/test.yml tests/infoservice README_RU.md DEPLOY_HOME_SERVER_RU.md
git commit -m "ci: verify and deploy Telegram Mini App"
```

---

## Final review gate

Before opening or merging a PR:

1. Use `superpowers:verification-before-completion` and rerun Task 14 Step 5.
2. Use `superpowers:requesting-code-review` against this plan and the design
   specification.
3. Confirm `git status --short` contains no generated `node_modules`, `.env`,
   ngrok token/config, database dump, or unrelated user changes.
4. Open a PR from `agent/telegram-mini-app` to `InfoService-private/main`.
5. Merge only after hosted Python/frontend checks pass.
6. Confirm the Cloudflare Pages `main` deployment is successful.
7. Watch the self-hosted deploy job to completion and perform Task 14 Step 6.
