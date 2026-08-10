# Telegram Mini App final-review fix report

Date: 2026-08-10

Base commit: `fd777fb20ef1ba220b4696c09f18e90315c15d6d`

Scope: the consolidated final-review fix wave for the Telegram Mini App. No
push, pull request, deployment, GitHub setting change, Cloudflare resource, or
other external resource was created or modified.

## Outcome

All twelve requested findings and the security-header recommendation were
implemented with regressions. The final local verification is green: 742
Python tests, 135 frontend unit tests, TypeScript typecheck, production frontend
build, the real cross-origin Playwright journey, Compose validation, the runtime
Docker image build, lock validation, Python compilation, shell syntax, and Git
whitespace validation.

## Finding-to-change ledger

### CRITICAL 1 — RSS environment exfiltration

Implementation:

- `src/infoservice/sources/schemas.py` rejects `${ENV_VAR}` selectors before an
  RSS source can be written.
- `src/url_security.py` rejects environment selectors again at the execution
  boundary, protecting old database rows and other URL consumers.
- `src/scrapers/rss.py` no longer expands the worker process environment.
- `src/storage/manager.py` retains expansion only at the trusted, operator-owned
  file-configuration boundary and documents that distinction.
- `src/scrapers/rss.py`, `src/extractors/trafilatura.py`, and
  `src/services/webhook.py` log error types rather than secret-bearing URLs or
  exception strings.

Regression coverage:

- `tests/infoservice/web/test_sources_api.py`: POST and PATCH reject a
  placeholder without storing it.
- `tests/infoservice/sources/test_catalog.py`: raw catalog validation rejects a
  placeholder in a path or query value.
- `tests/infoservice/execution/test_horizon.py`: an existing stored row is
  rejected when the worker revalidates it.
- `tests/test_rss.py`: the scraper never expands an ambient worker variable and
  does not expose it in output.
- `tests/test_url_security.py`: the common URL boundary rejects placeholders.

### IMPORTANT 1 — DNS-rebinding TOCTOU

Implementation:

- `src/url_security.py` resolves once per logical hop, rejects the entire answer
  set if any address is non-public, and connects to an address from that exact
  vetted set instead of letting the transport resolve the hostname again.
- The request retains the logical authority in `Host`; HTTPS passes the original
  hostname through HTTPX/httpcore's `sni_hostname` request extension so SNI and
  certificate verification remain bound to the requested host.
- Each address attempt/hop gets an isolated client/connection boundary, avoiding
  IP-keyed keep-alive reuse across different logical TLS hosts. A connection
  failure may fall back only to another address from the already-vetted answer
  set, without a second DNS lookup.
- Every redirect is resolved and pinned independently. Cross-origin redirects
  drop all caller-defined headers/auth/cookies and client defaults; a
  body-preserving cross-origin redirect is rejected. POST-to-GET redirects also
  remove entity arguments and entity headers.

Regression coverage:

- `tests/test_url_security.py`: alternating DNS answers cannot change the actual
  connection target; `Host` and TLS SNI remain original; a second vetted address
  is used after a connect failure without re-resolution; cross-origin redirects
  use a fresh connection and cannot forward standard or arbitrary secret
  headers, webhook bodies, or stale entity headers.

### IMPORTANT 2 — outbound response resource limits

Implementation:

- `src/url_security.py` uses streaming responses, checks declared length, counts
  encoded and decoded bytes, incrementally decodes gzip with bounded zlib output,
  rejects unsupported encodings, limits redirects, applies one wall-clock
  `asyncio.timeout` across DNS, connections, redirects, and body streaming, and
  closes every network stream before returning a materialized bounded response.
- Limits at call sites are explicit: RSS feed 2 MiB/5 redirects/30 seconds;
  article extraction 5 MiB/5/30; bot RSS-title probe 2 MiB/5/10; webhook 64
  KiB/5/30.
- `src/services/webhook.py` distinguishes oversize and timeout failures from an
  invalid URL while preserving a buffered response for its existing consumer.

Regression coverage:

- `tests/test_url_security.py`: declared oversize, actual oversize, encoded
  oversize, decompression-bomb allocation bounds, malformed/incomplete gzip,
  redirect bounds/closure, and a slow body exceeding the total deadline.
- `tests/test_rss.py`, `tests/test_extractors_trafilatura.py`,
  `tests/test_webhook.py`, and bot/source-form tests verify the consumer limits
  and existing call-site behavior.

### IMPORTANT 3 — API body and field limits

Implementation:

- New `src/infoservice/web/body_limit.py` is a pure outer ASGI boundary. It
  rejects an invalid or oversized `Content-Length`, counts requests without a
  length while reading receive chunks, caps receive fragmentation at 1,024
  messages, accumulates at most the configured 64 KiB into one `bytearray`, and
  replays a bounded message sequence.
- `src/infoservice/web/app.py` installs the boundary before FastAPI auth/model
  parsing and inside the CORS wrapper, producing a CORS-compatible safe 413.
- `src/infoservice/settings.py` exposes the 64 KiB setting.
- `src/infoservice/web/schemas.py`, `src/infoservice/sources/schemas.py`, and
  `src/infoservice/web/source_forms.py` consistently bound report category and
  exclusion counts/items, source string-list counts/items, credentials, and
  instructions. Frontend constraints match those server limits.

Regression coverage:

- `tests/infoservice/web/test_app.py`: unauthenticated declared oversize,
  chunked/missing-length oversize, invalid length, and excessive zero-length
  fragmentation all fail at the outer boundary with a safe envelope and the
  configured CORS headers.
- `tests/infoservice/web/test_reports_api.py`,
  `tests/infoservice/web/test_sources_api.py`, and
  `tests/infoservice/web/test_credentials_api.py` cover count, item, instruction,
  and credential limits.

### IMPORTANT 4 — transaction completion before response

Implementation:

- `src/infoservice/web/dependencies.py` defines the one canonical authenticated
  dependency with `Depends(..., scope="function")`.
- All routes in `src/infoservice/web/routes/` use that alias, and the redundant
  router-level parent dependency was removed.
- `pyproject.toml` and `uv.lock` raise the FastAPI floor to `>=0.121`, where
  dependency scopes are supported.

Regression coverage:

- `tests/infoservice/web/test_dependencies.py`: an ASGI-level commit failure is
  observed before a success response, returns a safe non-2xx response, rolls
  back, and uses one session; a route-graph contract enforces exactly one
  function-scoped auth dependency on every protected route.

### IMPORTANT 5 — UI mutation, Back, and cache races

Implementation:

- `frontend/src/App.tsx` and `frontend/src/components/AppShell.tsx` synchronously
  block native discard/Back and Telegram Back while credential, report, or source
  mutation/reconciliation is active.
- `frontend/src/features/credentials/CredentialEditor.tsx`,
  `frontend/src/features/reports/ReportEditor.tsx`, and
  `frontend/src/features/sources/SourceEditor.tsx` propagate the full mutation
  lifecycle, including ambiguous-response reconciliation.
- Completed report create/update/delete and credential mutations always update
  authoritative dashboard state even if the user is now on a newer navigation
  epoch; navigation itself remains protected from stale responses.
- Ambiguous creates remain locked in safe GET reconciliation, preventing Back or
  a duplicate POST.

Regression coverage:

- `frontend/src/App.test.tsx`: controlled promises cover report POST/PUT/DELETE,
  credential PUT/DELETE, source mutations, ambiguous create reconciliation,
  Back suppression, and late authoritative cache updates.
- `frontend/src/features/reports/ReportEditor.test.tsx` and
  `frontend/src/features/sources/SourceEditor.test.tsx`: uncertain-create locks
  and stale Telegram callback protection.

### IMPORTANT 6 — report typing during save

Implementation:

- `frontend/src/features/reports/ReportEditor.tsx` disables every report field
  and its report actions for the complete save/reconciliation interval. Nested
  source editing and report mutation mutually exclude one another.

Regression coverage:

- `frontend/src/features/reports/ReportEditor.test.tsx`: a controlled delayed
  response verifies every field stays disabled until the server response is
  adopted, and a separate test covers the report/source cross-editor lock.

### IMPORTANT 7 — destructive recovery writers

Implementation:

- Both restore procedures in `DEPLOY_HOME_SERVER_RU.md` stop `bot`, `web`,
  `ngrok`, `scheduler`, and `worker` before the safety dump or destructive
  database work and keep them stopped through restore, migration, and
  `pg_isready`; the stack starts only after those succeed.

Regression coverage:

- `tests/infoservice/test_deployment.py` parses both runbook procedures and
  asserts writer shutdown precedes safety dump/restore, while migrate and health
  verification precede restart.

### IMPORTANT 8 — Cloudflare Pages production gating

Implementation:

- `.github/workflows/test.yml` handles `merge_group: checks_requested`, so the
  required `test` check exists for merge-queue commits.
- `DEPLOY_HOME_SERVER_RU.md` makes protected `main`, pull-request-only changes,
  required/up-to-date `test`, merge-queue coverage, and no bypass/direct push a
  prerequisite to enabling Pages Git production publishing.

Regression coverage:

- `tests/infoservice/test_deployment.py` enforces the workflow trigger and the
  documented protected-main/no-bypass contract.

No repository code can configure the external GitHub ruleset. The operator must
apply and verify it before connecting Pages, as the runbook now requires.

### MINOR 1 — stale `source_count`

Implementation:

- `frontend/src/features/sources/SourceList.tsx`,
  `frontend/src/features/reports/ReportEditor.tsx`, and `frontend/src/App.tsx`
  propagate the authoritative list length after source mutations into the
  dashboard cache.

Regression coverage:

- `frontend/src/features/sources/SourceList.test.tsx` verifies count publication.
- `frontend/src/App.test.tsx` and `frontend/e2e/settings.spec.ts` verify the
  dashboard count after the settings journey.

### MINOR 2 — concurrent full-list source reconciliation

Implementation:

- `frontend/src/features/sources/SourceList.tsx` owns one SourceList-wide ref
  lock shared by toggle, delete, create/edit, and reconciliation, serializing
  mutations even when they affect different source IDs.
- `frontend/src/features/sources/SourceEditor.tsx` participates in that same lock.

Regression coverage:

- `frontend/src/features/sources/SourceList.test.tsx` uses controlled mutations
  on different source IDs and proves the second cannot race a full-list
  reconciliation.

### MINOR 3 — CI cleanup wrappers

Implementation:

- New executable `scripts/run_mini_app_e2e.sh` launches API and preview in
  distinct `setsid` process groups, sends TERM to each group, waits for a bounded
  five seconds, sends a KILL fallback, waits/reaps both leaders, and emits only
  bounded logs on failure.
- `.github/workflows/test.yml` calls the tested script on the GitHub Linux runner.

Regression coverage:

- `tests/infoservice/test_deployment.py` enforces process-group ownership,
  TERM/wait/KILL/reap behavior, and workflow use of the wrapper.
- The final real Playwright run additionally verified ports 8000 and 4173 were
  free after cleanup.

### Security recommendation — Pages response headers

Implementation:

- New `frontend/public/_headers` supplies CSP, no-referrer,
  `X-Content-Type-Options`, and a restrictive `Permissions-Policy`.
- CSP permits only the official `https://telegram.org` bridge script and the
  documented HTTPS ngrok API suffixes; `frame-ancestors` permits Telegram Web.
  `X-Frame-Options` is intentionally omitted so the bridge is not broken.
- `DEPLOY_HOME_SERVER_RU.md` documents the Telegram exception and requires an
  explicit header/test update before using another ngrok suffix.

Regression coverage:

- `frontend/src/index.test.ts` verifies bridge ordering and header compatibility.
- `tests/infoservice/test_deployment.py` verifies the runbook's supported ngrok
  domains match `connect-src`.

## TDD evidence

Tests were written or strengthened before each production change, observed RED
for the missing behavior, then taken GREEN:

| Defect group | RED evidence | GREEN evidence |
| --- | --- | --- |
| RSS placeholder boundary | 5 new API/catalog/runtime cases failed because placeholders were accepted/expanded | The same 5 passed after schema, common-boundary, and worker changes |
| DNS pinning and limits | New tests initially failed on missing pinning/limit exceptions; later adversarial gzip-allocation, custom-secret redirect, body-preserving redirect, encoded-empty-gzip, and vetted-address fallback cases each failed before their fixes | `uv run pytest -q tests/test_url_security.py` → `37 passed` |
| ASGI body cap | 4 new oversize/invalid-length cases returned auth/model errors instead of 413; the fragmentation case returned 401 instead of the bounded rejection | All body-limit application cases passed, including 1,025 zero-byte chunks |
| Transaction timing | Function-scope alias was absent and the ASGI commit-failure regression observed a false success path | Dependency suite passed with one function-scoped dependency and safe 500 on commit failure |
| UI Back/cache/save races | 5 controlled-promise App assertions initially found Back enabled/stale cache; report/source cross-editor and uncertain-create tests also failed before locking | App, report, source-list, and source-editor suites passed; full frontend total `135 passed` |
| Restore, Pages, cleanup | 5 deployment contract tests initially failed; follow-up restore-order and CSP/domain parity regressions failed against the intermediate implementation | `uv run pytest -q tests/infoservice/test_deployment.py` → `21 passed` |
| Static security headers | Header contract failed while `_headers` was absent | Both index/header tests passed |

## Current-documentation decisions

The implementation was checked against the current primary documentation before
coding:

- FastAPI yield dependencies and early exit/function scope:
  <https://fastapi.tiangolo.com/tutorial/dependencies/dependencies-with-yield/#early-exit-and-scope>
- HTTPX async streaming and explicit response closure:
  <https://www.python-httpx.org/async/>
- HTTPX SSL behavior:
  <https://www.python-httpx.org/advanced/ssl/>
- React 19 reference:
  <https://react.dev/reference/react>
- GitHub merge queues and `merge_group` checks:
  <https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue>
- Cloudflare Pages Git integration:
  <https://developers.cloudflare.com/pages/configuration/git-integration/>
- Cloudflare Pages `_headers`:
  <https://developers.cloudflare.com/pages/configuration/headers/>

HTTPX 0.28 exposes no public custom-resolver hook on `AsyncHTTPTransport`.
Consequently the safe connection boundary uses a numeric vetted URL, original
`Host`, the documented request extension consumed by httpcore for SNI, and a
fresh per-attempt transport boundary. This is an actual connection pin, not a
second cosmetic validation lookup.

## Final verification evidence

All commands below ran from the isolated worktree.

### Fresh PostgreSQL-backed Python suite

```text
$ docker exec telegram-mini-app-postgres-1 dropdb --if-exists --force -U infoservice infoservice_test
$ docker exec telegram-mini-app-postgres-1 createdb -U infoservice infoservice_test
$ DATABASE_URL=postgresql+asyncpg://infoservice:infoservice@127.0.0.1:5432/infoservice_test uv run alembic upgrade head
... -> 20260720_01 -> 20260720_02 -> 20260720_03 -> 20260721_04
$ TEST_DATABASE_URL=postgresql+asyncpg://infoservice:infoservice@127.0.0.1:5432/infoservice_test uv run pytest -q
742 passed, 1 warning; exit 0
$ uv run pytest --collect-only
742 tests collected in 3.19s
```

The one warning is the installed `google.genai` dependency's use of Python
3.14's deprecated private `_UnionGenericAlias`; no project test warned or
failed.

### Frontend unit tests, types, and production build

```text
$ cd frontend && npm test && npm run typecheck && VITE_API_BASE_URL=http://127.0.0.1:8000 npm run build
Test Files  8 passed (8)
Tests       135 passed (135)
typecheck: exit 0
vite v8.2.1 building client environment for production...
dist/index.html                  0.46 kB │ gzip:  0.29 kB
dist/assets/index-*.css         14.40 kB │ gzip:  3.52 kB
dist/assets/index-*.js         248.80 kB │ gzip: 75.50 kB
built in 156ms
```

### Real cross-origin browser journey

```text
$ TEST_DATABASE_URL=postgresql+asyncpg://infoservice:infoservice@127.0.0.1:5432/infoservice_test uv run python scripts/seed_mini_app_e2e.py
$ MINI_APP_ORIGIN=http://127.0.0.1:4173 ... bash scripts/run_mini_app_e2e.sh
1 passed (1.8s); test body 1.4s; exit 0
$ lsof -iTCP:8000 -sTCP:LISTEN; lsof -iTCP:4173 -sTCP:LISTEN
no listeners (both process groups reaped)
```

### Packaging and configuration

```text
$ ENV_FILE=.env.example docker compose --env-file .env.example config --quiet
exit 0
$ docker build --target runtime --tag infoservice-telegram-mini-app-final-fix:local .
exit 0; Python 3.11.15; FastAPI 0.128.8; HTTPX 0.28.1
image manifest list sha256:9941b0e0db5a08247d92fa8e996bb7eb1b5a108fb1d3af0b64bf259c90284a15
$ bash -n scripts/run_mini_app_e2e.sh
exit 0
$ uv lock --check
Resolved 174 packages in 0.70ms; exit 0
$ uv run python -m compileall -q src tests
exit 0
```

`git diff --check` is run once more after this report is added and before the
fix-wave commit.

## Remaining concerns and operator actions

- GitHub's protected-branch/ruleset state is external to this repository. The
  operator still must enforce required/up-to-date `test`, pull-request-only
  `main`, merge-queue coverage, and no bypass before enabling Cloudflare Pages
  Git production publishing.
- Hosted GitHub Actions, the production Pages/ngrok pair, and a real Telegram
  client were not exercised because this wave was explicitly forbidden from
  pushing, deploying, or creating/changing external resources. Their exact local
  contracts and the real cross-origin browser flow are covered.
- The local full Python suite ran under the worktree's Python 3.14 environment;
  the final production runtime image independently built and resolved under
  Python 3.11.15.
- The bounded HTTP layer intentionally advertises and accepts only identity/gzip.
  A server that ignores `Accept-Encoding: gzip` and sends Brotli/Zstandard fails
  closed instead of risking an unbounded optional decoder.
