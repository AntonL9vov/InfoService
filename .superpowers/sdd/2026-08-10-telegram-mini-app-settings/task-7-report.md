# Task 7 report — React/Vite scaffold and authenticated client

## TDD evidence

### RED

Command:

```sh
cd frontend && npm test
```

Output (exit 1):

```text
Test Files  2 failed (2)
Tests  7 failed (7)
```

Each test failed at its initial `expect(...).toBeDefined()` assertion because
`api` and `telegram` had no implementation. This established the missing client
and adapter behavior before production implementation.

### GREEN

Command:

```sh
cd frontend && npm test && npm run typecheck && npm run build && test -f dist/index.html
```

Output (exit 0):

```text
Test Files  2 passed (2)
Tests  7 passed (7)
vite v8.2.1 building client environment for production...
✓ built in 110ms
```

`test -f dist/index.html` also exited 0.

## Files

- Added the React 19/Vite 8/TypeScript 6/Vitest scaffold and deterministic
  `package-lock.json` under `frontend/`.
- Added the narrow Telegram adapter, typed stable API error, authenticated API
  client, entry point, test setup, API tests, and Telegram tests.
- Added a minimal placeholder `App.tsx` and `styles.css` only so the requested
  React entry point can build; the actual UI remains Task 8 scope.
- Added `frontend/.gitignore` so generated `node_modules/` and `dist/` are not
  committed.

## Self-review

- Authentication reads only `Telegram.WebApp.initData`; no `initDataUnsafe`
  declaration or use exists.
- API paths are restricted to `/api/`, the public base URL is normalized and
  validated, and every request supplies `Authorization: tma ...` plus ngrok's
  bypass header.
- Thrown client errors are stable `ApiError` values and do not include request
  headers, request bodies, initData, fetch exception text, or logging.
- Error handling covers 401 reopen guidance, envelope field errors, malformed
  or non-JSON responses, invalid/missing configuration, and network failures.
- `git diff --check` exited 0; generated `node_modules/` and `dist/` are ignored.

## Concerns

- The `e2e` script is present as required, but no Playwright scenarios belong to
  this scaffold-only task; it is not run because Playwright reports no tests.
