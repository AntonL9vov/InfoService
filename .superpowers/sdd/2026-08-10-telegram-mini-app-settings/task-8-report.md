# Task 8 report — Mini App dashboard and report editor

## Outcome

- Added the Russian, responsive Telegram-themed report dashboard with bootstrap
  loading, error/retry, empty, and populated states.
- Added internal navigation for `dashboard`, `report-create`, `report-edit`, and
  `credentials`, including Telegram BackButton behavior without a router.
- Added a controlled report editor for `Основное`, `Фильтры`, and `Расписание`.
  It covers every backend report field and all `daily`, `weekdays`, `weekly`,
  and `cron` schedule variants.
- Added create, partial patch, delete confirmation, inline 422 field errors,
  dirty-draft retry, server-authoritative success replacement, and report
  refetch after ambiguous edit/delete network failures.
- Added safe 204 handling to the existing API client so the backend's report
  DELETE contract works end to end.

## TDD evidence

### Initial RED

Command:

```sh
cd frontend && npm test -- App.test.tsx ReportEditor.test.tsx api.test.ts
```

Observed exit 1:

```text
Test Files  3 failed (3)
Tests       6 failed | 8 passed (14)
```

The dashboard was still the Task 7 null placeholder, `ReportEditor` did not
exist, and the existing API client rejected the backend's empty 204 DELETE
response with `ApiError(status=204, code=invalid_response)`.

### Focused RED/GREEN additions

Telegram MainButton lifecycle:

```sh
cd frontend && npm test -- ReportEditor.test.tsx -t "Telegram MainButton"
```

RED: exit 1, `setText("Сохранить")` had zero calls after the behavior was
removed. GREEN: exit 0, 1 passed and 8 skipped after restoring the tested
lifecycle.

List editing regression:

```sh
cd frontend && npm test -- ReportEditor.test.tsx -t "list separators"
```

RED: exit 1, expected `AI, Наука` but received `AIНаука`. GREEN: exit 0,
1 passed and 9 skipped after separating raw controlled text from normalized
array payload state.

Numeric correction regression:

```sh
cd frontend && npm test -- ReportEditor.test.tsx -t "emptied numeric"
```

RED: exit 1, an emptied numeric input immediately displayed `0`. GREEN: exit
0, 1 passed and 10 skipped after retaining raw numeric input text while keeping
typed numeric payload state.

### Final GREEN

Command:

```sh
cd frontend && npm test && npm run typecheck && npm run build && git diff --check
```

Output, exit 0:

```text
Test Files  5 passed (5)
Tests       28 passed (28)
tsc -b --pretty false
vite v8.2.1 building client environment for production...
✓ 23 modules transformed.
✓ built in 150ms
```

`git diff --check` also exited 0.

## Documentation evidence

Context7 resolved and queried the current primary documentation for:

- React `/react/react/v19.2.7`: controlled inputs and effect subscription
  cleanup; the implementation keeps drafts controlled and cleans up Telegram
  listeners.
- Vitest `/vitest-dev/vitest/v4.1.6`: hoisted module mocks, rejected/resolved
  async calls, and jsdom setup.
- Testing Library `/testing-library/testing-library-docs`: accessible label and
  role queries plus async user-visible assertions.

## Files

- `frontend/src/App.tsx`, `frontend/src/App.test.tsx`
- `frontend/src/components/AppShell.tsx`
- `frontend/src/components/FieldError.tsx`
- `frontend/src/components/ConfirmSheet.tsx`
- `frontend/src/features/dashboard/Dashboard.tsx`
- `frontend/src/features/reports/ReportEditor.tsx`
- `frontend/src/features/reports/ReportEditor.test.tsx`
- `frontend/src/styles.css`
- `frontend/src/api.ts`, `frontend/src/api.test.ts`
- `frontend/src/test/setup.ts`

## Self-review

- Create sends all backend request names and normalized values; patch sends
  only changed fields, including explicit `custom_instruction: null` when
  cleared. Successful mutations replace the draft and snapshot with the exact
  returned `ReportResponse`.
- 422 errors use stable backend field identifiers and accessible inline
  messages. Request/server failures keep the raw draft and expose `Повторить`.
- Only status-0 ambiguous network failures trigger an affected-resource GET;
  ordinary 4xx/5xx failures do not refetch. A matching refetch is treated as an
  acknowledged save; a differing refetch updates the snapshot while retaining
  the user's draft.
- Delete requires an accessible modal confirmation. A network-ambiguous delete
  refetch treats owner-scoped 404 as successful deletion.
- The dashboard renders only safe report summaries. Telegram user IDs,
  credential details, owner IDs, secrets, and request authentication data are
  never rendered.
- Telegram CSS variables and platform safe-area values drive the palette and
  insets. Interactive targets are at least 44 px and layouts collapse to one
  column below 720 px.
- Source management and the detailed credential editor remain reserved for
  Tasks 9 and 10; Task 8 provides only their required navigation boundaries.

## Concerns

- No E2E scenarios were added or run, as required for this task.
- Telegram MainButton/BackButton support is intentionally defensive against a
  missing bridge. Task 10 remains responsible for completing the shared typed
  adapter lifecycle across the credential and source editors.

## Independent review and fix round

An independent review of `604292a..4a488d1` reported no Critical issues and
five Important plus two Minor edge cases. Each was reproduced or checked
against the actual backend contract before implementation:

- Backend `ReportResponse.timezone` is nullable. A regression test reproduced
  the null `.trim()` crash; edit drafts now use the authenticated user's
  bootstrap timezone as the display/validation fallback.
- A POST response lost after commit could be retried as a duplicate. Create
  reconciliation now refetches bootstrap, excludes all IDs known before POST,
  fetches only newly visible owned reports, and adopts only an exact full-draft
  match.
- Late report GET responses could overwrite a newer navigation target. App
  report loads now use a monotonically increasing request token and ignore
  stale success, error, and completion state.
- Parent adoption of a mutation response cleared `Сохранено`. The editor now
  recognizes the exact locally adopted server fingerprint and keeps the
  acknowledgement while retaining normal external-prop synchronization.
- Telegram MainButton could submit while delete confirmation was open. Native
  and Telegram save controls, report delete, and the confirmation state now
  mutually exclude concurrent save/delete mutations.
- `ConfirmSheet` now moves focus inside, traps keyboard focus, closes with
  Escape only when idle, restores previous focus, and cannot be dismissed
  while deletion is pending.
- The visible toggle retains its 30px track but now has a 50×44px interactive
  target.

Review-fix regression tests were added for nullable timezone, ambiguous create,
stale report loads, persistent success acknowledgement, save/delete exclusion,
confirmation focus/Escape, and pending-delete modal behavior.

Final review-fix verification:

```sh
cd frontend && npm test && npm run typecheck && npm run build && git diff --check
```

Output, exit 0:

```text
Test Files  5 passed (5)
Tests       35 passed (35)
tsc -b --pretty false
vite v8.2.1 building client environment for production...
✓ 23 modules transformed.
✓ built in 140ms
```

`git diff --check` also exited 0.
