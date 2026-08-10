# Task 9 report — metadata-driven source management

## Outcome

- Added source-form API types and a generic `DynamicField` renderer for
  `text`, `url`, `number`, `toggle`, `select`, and `string_list` metadata.
- Added one create/edit `SourceEditor` driven by backend
  `SourceFormDefinition` fields, defaults, options, required flags,
  constraints, and advanced flags. No source-family React schema was copied
  from the backend.
- Added the owned `SourceList` with load/retry, create, edit, enable/disable,
  and confirmed delete flows through the exact source API routes.
- Wired bootstrap `source_forms` into persisted report editors. Source
  management remains outside the report `<form>`, avoiding nested forms and
  independent report/source submissions.
- Added Russian Telegram-themed source cards and editors with 44px-or-larger
  controls and a responsive single-column mobile layout.

## TDD evidence

### Initial dynamic-form RED

Command:

```sh
cd frontend && npm test -- SourceEditor.test.tsx SourceList.test.tsx
```

Observed exit 1:

```text
Test Files  2 failed (2)
Tests       no tests
```

Both suites failed import resolution because `SourceEditor` and `SourceList`
did not exist.

### Report integration RED/GREEN

Command:

```sh
cd frontend && npm test -- App.test.tsx -t "source manager"
```

RED: exit 1 because the report editor did not render the `Источники` heading
or load `/api/v1/reports/report-1/sources`. GREEN: exit 0 with 1 passed and 9
skipped after typed bootstrap metadata was passed to `ReportEditor` and
`SourceList`.

### Draft and ambiguous-create safety RED/GREEN

Command:

```sh
cd frontend && npm test -- SourceEditor.test.tsx -t "required field|ambiguous create"
```

RED: exit 1 with 2 failed and 8 skipped. Touched required fields did not yet
show client errors, and the cancel control remained enabled after a lost create
response. GREEN: exit 0 with 2 passed and 8 skipped after touched-field errors
and reconciliation-only uncertain-create locking were added.

### Immutable type and toggle reconciliation RED/GREEN

Command:

```sh
cd frontend && npm test -- SourceEditor.test.tsx SourceList.test.tsx -t "pins source_type|lost toggle"
```

RED: exit 1 with 2 failed and 15 skipped. Edit payloads still trusted the
incoming definition type, and a successfully reconciled toggle displayed a
false failure. GREEN: exit 0 with 2 passed and 15 skipped after update payloads
were pinned to the existing `SourceResponse.source_type` and list
reconciliation recognized the requested authoritative state.

### Final GREEN

Command:

```sh
cd frontend && npm test && npm run typecheck && npm run build && git diff --check
```

Output, exit 0:

```text
Test Files  7 passed (7)
Tests       74 passed (74)
tsc -b --pretty false
vite v8.2.1 building client environment for production...
✓ 26 modules transformed.
✓ built in 103ms
```

`git diff --check` also exited 0.

## Current documentation evidence

Context7 resolved and queried current primary documentation for:

- React `/react/react/v19.2.7`: controlled input/select/checkbox state and
  draft preservation. The editor keeps raw controlled values so empty numbers,
  lists, and failed drafts survive rerenders.
- Vitest `/vitest-dev/vitest/v4.1.6`: hoisted module mocks,
  `mockRejectedValueOnce`, mock reset, and awaited asynchronous assertions.
- Testing Library `/testing-library/testing-library-docs`: accessible
  label/role queries and awaited async DOM updates.

## API and authority review

- List: `GET /api/v1/reports/{report_id}/sources`.
- Create: `POST /api/v1/reports/{report_id}/sources`.
- Edit/toggle: `PATCH /api/v1/sources/{source_id}`.
- Delete: `DELETE /api/v1/sources/{source_id}` after an accessible modal
  confirmation.
- Create chooses `source_type` only from bootstrap definitions. Edit pins it to
  the existing response. Payloads never include `report_id`, user ownership,
  `display_name`, or any other relationship field.
- The single visible enabled toggle supplies both top-level `enabled` and
  `config.enabled` with the same value. List toggles do the same.
- Successful create/edit/toggle operations replace local records with the exact
  returned `SourceResponse`; no client display-name normalization is invented.
- Backend field errors map by metadata field name and retain raw draft values.
  Required/default/options/min/max/min_length/max_length rules are generic.
- String lists split on commas/newlines, trim entries, remove blanks, and
  preserve first-occurrence order while deduplicating.
- Advanced metadata fields start collapsed under `Расширенные настройки`.
  GitHub's target-dependent field visibility changes behavior only; its labels,
  types, options, constraints, and payload fields still come from metadata.

## Mutation and navigation review

- Ref-backed locks close same-render duplicate save, toggle, and delete races.
- A lost create response enters an uncertain state: save and cancel are locked,
  and every retry is a safe owned-list GET, never a second POST.
- Lost edit/toggle/delete responses reconcile against the owned source list.
  Matching edit/toggle results and absent deleted records adopt authoritative
  server state.
- Component/request generations and mounted checks prevent late source loads or
  saves from adopting into a newer report/editor state. Report-level callback
  epochs from Task 8 remain intact.
- Dirty create/edit cancellation requires confirmation inside `SourceList`.

## Files

- `frontend/src/types.ts`
- `frontend/src/components/DynamicField.tsx`
- `frontend/src/features/sources/SourceEditor.tsx`
- `frontend/src/features/sources/SourceEditor.test.tsx`
- `frontend/src/features/sources/SourceList.tsx`
- `frontend/src/features/sources/SourceList.test.tsx`
- `frontend/src/features/reports/ReportEditor.tsx`
- `frontend/src/App.tsx`, `frontend/src/App.test.tsx`
- `frontend/src/styles.css`

## Concerns

- No backend, credential, deploy, or E2E code was changed or run, as required by
  the Task 9 scope.
- Existing unavailable optional source families remain visible and can be
  disabled/deleted, but editing is intentionally withheld when bootstrap no
  longer supplies that family's form definition.
