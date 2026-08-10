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

## Controller Fix round 1

All five Important controller findings were addressed without expanding the
Task 8 source or credential scope:

- An ambiguous create now enters an explicit uncertain state. Both native and
  Telegram save controls are disabled, and the only recovery request is
  `Проверить ещё раз`, which repeats GET reconciliation and can never issue a
  second POST. Bootstrap failure, no-new-candidate, and candidate-GET failure
  are covered separately.
- App navigation now has a synchronous epoch. Create, edit, and delete
  callbacks captured by an older editor are ignored after BackButton/newer
  navigation, so late completions cannot reopen an editor or force dashboard.
- Save and delete share a synchronous ref-backed mutation lock. It closes the
  same-turn gap left by render-state booleans, including native/Telegram
  duplicate save activation and stale-save/delete cross-operation races. The
  lock is released from `finally`, including request failures.
- Delete failure recovery is operation-specific: `Повторить удаление` reopens
  the destructive confirmation and never calls PATCH. Dirty drafts remain
  untouched.
- Client schedule validation now checks five-field cron syntax and ranges,
  rejects minute schedules that can run more than hourly, and validates IANA
  timezone names through `Intl.supportedValuesOf` with
  `Intl.DateTimeFormat` fallback. No new dependency or lockfile change was
  needed.

### RED evidence

Command:

```sh
cd frontend && npm test -- --run src/features/reports/ReportEditor.test.tsx src/App.test.tsx
```

Observed exit 1 before implementation:

```text
Test Files  2 failed (2)
Tests       16 failed | 26 passed (42)
```

The failures comprised all three ambiguous-create reconciliation branches,
all three post-BackButton mutation completions, rapid duplicate and
cross-operation mutations, pristine and dirty delete recovery, and invalid
cron/timezone cases.

### Focused GREEN evidence

The same focused command exited 0 after implementation:

```text
Test Files  2 passed (2)
Tests       42 passed (42)
Duration    1.92s
```

### Final GREEN evidence

Command:

```sh
cd frontend && npm test && npm run typecheck && npm run build && git diff --check
```

Observed exit 0:

```text
Test Files  5 passed (5)
Tests       54 passed (54)
tsc -b --pretty false
vite v8.2.1 building client environment for production...
✓ 23 modules transformed.
✓ built in 85ms
```

`git diff --check` also exited 0.

### Documentation evidence

Context7 current primary documentation was consulted for React 19 refs and
stale asynchronous work (`/react/react/v19.2.7`), Vitest controlled promises
and mocks (`/vitest-dev/vitest/v4.1.6`), and Testing Library `act`, `waitFor`,
accessible roles, and labels (`/testing-library/testing-library-docs`). This
informed the ref-backed atomic guards, navigation epoch, and deterministic
async regression tests.

### Controller Fix round 1 self-review

- Once a create receives status 0, there is no UI or Telegram path back to
  POST. Reconciliation retains the submitted normalized draft in a ref and
  only adopts an exact server response.
- Navigation epochs advance synchronously for dashboard return, report open,
  creation, credentials, and accepted save transitions. Callback guards check
  the captured editor epoch before any parent state mutation.
- Mutation exclusion does not depend on React scheduling: the shared ref is
  acquired before the first await and released in `finally`. Existing visual
  busy/disabled states remain as user feedback.
- Delete recovery always requires renewed confirmation; tests additionally
  prove that a dirty editor keeps its draft and sends no PATCH.
- Cron validation accepts hourly/daily examples such as `0 * * * *` and
  `15 9 * * 1-5`, while rejecting `* * * * *`, `*/15 * * * *`, malformed and
  out-of-range expressions. Daily time, `UTC`, and `Europe/Moscow` remain
  valid; unknown and path-like timezones are rejected before a request.
- No owner identifier, Telegram user ID, secret, or credential value was added
  to the rendered UI. No backend, deployment, router, E2E, or dependency
  changes were made.

### Controller Fix round 1 concerns

- The frontend cron validator deliberately supports the conventional
  five-field numeric/name syntax used by the editor and backend tests. Exotic
  croniter extensions are rejected client-side rather than approximated.
- No E2E scenarios were added or run, per the Task 8 boundary.

## Controller Fix round 2

The remaining ambiguous-create recovery gaps were closed without changing the
existing navigation epoch, mutation lock, delete recovery, or validation:

- Every save callback, including a Telegram callback captured before the
  original POST, now reads the submitted-draft ref synchronously. Once status
  0 makes creation uncertain, no stale closure can issue another POST after
  the mutation lock is released.
- Editing any report field while creation is uncertain preserves the
  `Проверить ещё раз` notice and action. Reconciliation continues to compare
  candidates with the originally submitted normalized draft held in the ref,
  never the subsequently edited UI draft.

### Controller Fix round 2 RED evidence

Command:

```sh
cd frontend && npm test -- --run src/features/reports/ReportEditor.test.tsx -t "stale pre-POST|keeps ambiguous-create"
```

Observed exit 1 before implementation:

```text
Test Files  1 failed (1)
Tests       2 failed | 33 skipped (35)
```

The stale Telegram callback produced four requests instead of the expected
single POST plus one bootstrap GET, proving it sent a second POST and a second
reconciliation. Editing the name removed the accessible
`Проверить ещё раз` button entirely.

A stricter preservation assertion then held the retry bootstrap GET pending:

```sh
cd frontend && npm test -- --run src/features/reports/ReportEditor.test.tsx -t "keeps ambiguous-create"
```

It exited 1 with `1 failed | 34 skipped (35)`, proving the action was also
being hidden while reconciliation itself remained unresolved.

### Controller Fix round 2 focused GREEN evidence

The same focused command exited 0 after implementation:

```text
Test Files  1 passed (1)
Tests       2 passed | 33 skipped (35)
Duration    785ms
```

### Controller Fix round 2 final GREEN evidence

Command:

```sh
cd frontend && npm test && npm run typecheck && npm run build && git diff --check
```

Observed exit 0:

```text
Test Files  5 passed (5)
Tests       56 passed (56)
tsc -b --pretty false
vite v8.2.1 building client environment for production...
✓ 23 modules transformed.
✓ built in 100ms
```

`git diff --check` also exited 0.

### Controller Fix round 2 documentation evidence

Context7 resolved React and queried the current React 19.2.7 documentation
(`/react/react/v19.2.7`) for mutable refs read at event invocation time and
stale callback behavior. The implementation follows that documented pattern:
the delayed Telegram callback reads `uncertainCreateDraft.current` rather than
depending only on render-time state captured by its closure.

### Controller Fix round 2 self-review

- The ref-backed guard is checked before acquiring the mutation lock or
  building/sending a payload. The ref is populated before the original save's
  `finally` releases that lock and is cleared only on authoritative adoption
  or editor replacement/navigation.
- The native disabled state and Telegram MainButton state remain driven by
  `createUncertain`; the ref is the independent synchronous safety invariant.
- All field edits routed through `update`, plus schedule-kind changes, preserve
  the unresolved reconciliation notice. Other transient save/delete notices
  still clear normally on edits.
- The reconciliation regression submits `Исходный черновик`, edits the visible
  field afterward, then adopts only the matching original server candidate.
  It asserts one POST total and the expected bootstrap/candidate GET sequence.
- No dependency, lockfile, backend, deployment, router, source editor,
  credential editor, or E2E change was introduced.

### Controller Fix round 2 concerns

- While an ambiguous create remains unresolved, further edits are retained in
  the visible draft but are intentionally not eligible for POST; authoritative
  reconciliation or leaving the editor is required first.
- No E2E scenarios were added or run, per the Task 8 boundary.
