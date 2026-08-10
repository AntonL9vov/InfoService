# Task 10 report: credential UI and Telegram controls

## Status

Implemented the DeepSeek credential settings screen and completed the shared Telegram BackButton, MainButton, and closing-confirmation lifecycle for dashboard, report, source, credential, and expired-auth states.

## Scope delivered

- Added a Russian, accessible DeepSeek credential editor with a password input (`autocomplete="new-password"`), safe masked status, add/replace/delete flows, replacement and deletion confirmation sheets, stable recovery actions, and explicit report enable/disable consequences.
- Kept an existing credential out of the input and React state. The new draft lives only in the password element, is never repeated in notices/dialogs, and is cleared after successful PUT, successful/reconciled DELETE, confirmed navigation, auth expiry/unmount, and normal unmount.
- Runtime-validates PUT/GET credential responses as the exact safe status projection. Unknown fields and unsafe mask shapes are not adopted or rendered.
- Added ref-backed PUT/DELETE mutation locks, mounted/generation guards, safe ambiguous-DELETE GET reconciliation, retained rejected drafts, and stale-response protection.
- Added application-wide 401 notification and the stable “Откройте Mini App заново” screen with Telegram close control.
- Updates bootstrap credential status from the authoritative PUT response and mirrors backend report implications: PUT enables owned report summaries; DELETE disables them.
- Added priority-based Telegram MainButton ownership so a nested source editor exclusively owns the button over its report editor. All registrations remove the exact callback on cleanup and restore the next owner safely.
- Added dirty-form closing confirmation for report, source, and credential editors; clean/save/discard/unmount transitions disable it. Dashboard and expired-auth screens explicitly hide an unowned MainButton, and BackButton cleanup remains exact.
- Added credential-specific responsive styling using existing Telegram theme and safe-area variables; controls retain the shared 44px minimum target size.

## TDD evidence

Observed expected RED states before the corresponding implementation:

- `npm test -- CredentialEditor.test.tsx App.test.tsx`: credential module import failed because `CredentialEditor.tsx` did not exist; existing App tests remained green (10/10).
- `npm test -- api.test.ts`: unauthorized subscription test failed with `onUnauthorized is not a function`.
- `npm test -- ReportEditor.test.tsx SourceEditor.test.tsx`: new report closing-confirmation and source MainButton lifecycle tests failed because neither lifecycle was registered.
- `npm test -- CredentialEditor.test.tsx`: unsafe bootstrap mask test failed because plaintext-shaped status was rendered.
- `npm test -- CredentialEditor.test.tsx`: ambiguous DELETE reconciliation test failed because no safe GET recovery occurred.
- `npm test -- telegram.test.ts`: dashboard reset test failed because `hideMainButton` did not exist.

Each RED case was followed by a focused GREEN run. Credential tests additionally cover exact PUT JSON, safe response adoption, no secret in dialogs/notices, replacement/delete confirmation, 422/503 draft retention, malformed/extra-field response rejection, ambiguous DELETE reconciliation without a second DELETE, atomic PUT/DELETE behavior, StrictMode-safe Telegram cleanup, password clearing, and stale unmount responses.

## Documentation evidence

Used Context7 current primary documentation before implementation:

- React 19.2 documentation for external subscription/effect cleanup and StrictMode setup-cleanup behavior.
- Vitest 4.1 documentation for async rejected mocks and async tests.
- React Testing Library documentation for user-facing labels/roles, asynchronous assertions, and accessible form testing.
- Official Telegram Mini Apps documentation for BackButton `onClick`/`offClick`, MainButton state/progress/callback lifecycle, `enableClosingConfirmation`/`disableClosingConfirmation`, theme variables, and safe-area insets.

## Final verification

Fresh command run from `frontend` after the final code changes:

```text
npm test && npm run typecheck && npm run build

Test Files  8 passed (8)
Tests       111 passed (111)
typecheck   exit 0
vite build  exit 0
27 modules transformed
dist/index.html                  0.46 kB (gzip 0.29 kB)
dist/assets/index-sZVCqUj4.css  14.40 kB (gzip 3.52 kB)
dist/assets/index-C8VEAOFU.js  244.76 kB (gzip 74.20 kB)
```

The final duplicate-DELETE regression is included in these totals; the focused credential suite also passed 14/14.

`git diff --check`: clean.

## Self-review

- Checked the brief line by line: no backend, bot, deployment, or E2E changes were made.
- Checked mutation boundaries: PUT sends only `{ key }`; DELETE sends no body; credential response adoption rejects extra fields; UI never renders ciphertext or a plaintext-shaped mask.
- Checked recovery boundaries: no automatic second PUT/DELETE is sent; ambiguous DELETE reconciles with GET; explicit retries re-enter the operation-specific confirmation where required.
- Checked lifecycle boundaries: callbacks are unregistered by identity; nested editors use priority ownership; dirty confirmation is reference-counted across mounted forms; auth/dashboard hide controls.
- Checked stale navigation: app navigation epochs guard parent adoption and credential generation/mounted guards block late local adoption.

## Concerns

No known blockers. Browser E2E and live Telegram-client validation were intentionally out of scope; behavior is covered by Vitest/RTL fakes and the production build.

---

## Controller fix round 1/5

### Findings addressed

- Replaced permissive mask handling with the exact accepted UI grammar: `…`, or an ASCII key prefix/suffix mask with exactly three safe characters, one Unicode ellipsis, and four safe characters. Boundary and adversarial plaintext-shaped masks are rejected before rendering or retention.
- Added a single runtime credential-status projector. Bootstrap projects `deepseek` into a new exact four-key object before `setBootstrap`; `CredentialEditor` projects again before initializing or synchronizing local state. Bootstrap-only extras such as `ciphertext`, `model`, and `base_url` are dropped, while unsafe status values become the empty safe status. PUT and reconciliation GET still require the exact response shape.
- Removed all credential use of `ApiError.message` and `ApiError.fields`. PUT, DELETE, and reconciliation GET failures now map only trusted local status/code values to fixed Russian copy, preserving the password draft without echoing it.
- Parent exit confirmation now suspends credential native controls and ref-guards stale Telegram MainButton callbacks, so the callback cannot issue PUT or open a second confirmation sheet behind the parent sheet.
- Report deletion confirmation now propagates suspension through `ReportEditor` to `SourceList` and `SourceEditor`. Ref-backed SourceEditor save/reconciliation guards and disabled native list/editor controls prevent stale MainButton or native mutations while the report delete sheet owns the interaction.

### RED evidence

Ran before the production changes:

```text
npm test -- CredentialEditor.test.tsx App.test.tsx ReportEditor.test.tsx

Test Files  3 failed (3)
Tests       10 failed
```

The expected failures covered five unsafe/adversarial mask cases, mutation of the unprojected bootstrap response changing retained credential state, credential PUT error message/field secret echo, DELETE/reconciliation GET error secret echo, a stale credential MainButton callback issuing PUT behind the parent exit sheet, and a stale nested SourceEditor MainButton callback saving behind report deletion confirmation.

### Focused GREEN evidence

```text
npm test -- CredentialEditor.test.tsx App.test.tsx ReportEditor.test.tsx && npm run typecheck

Test Files  3 passed (3)
Tests       79 passed (79)
typecheck   exit 0
```

### Final GREEN evidence

Fresh run after the final self-review change:

```text
npm test && npm run typecheck && npm run build

Test Files  8 passed (8)
Tests       126 passed (126)
typecheck   exit 0
vite build  exit 0
28 modules transformed
dist/index.html                   0.46 kB (gzip 0.29 kB)
dist/assets/index-sZVCqUj4.css   14.40 kB (gzip 3.52 kB)
dist/assets/index-C00uXnZY.js   247.02 kB (gzip 74.84 kB)
```

`git diff --check`: clean.

### Fix-round self-review

- Credential production code does not read, retain, render, or log API error messages or error fields.
- Bootstrap and editor status objects contain only `present`, `key_mask`, `validation_status`, and `last_validated_at`; response objects are cloned rather than retained by reference.
- PUT remains exactly `{ "key": <complete new password> }`; DELETE remains bodyless; mutation locks and generation/mounted stale guards remain intact.
- Suspension is checked through current refs inside stale Telegram callbacks, not only through render-time button state.
- No backend, bot, deployment, or E2E files were changed.

### Fix-round concerns

No known blockers. Live Telegram-client validation remains outside this task's requested frontend test scope.
