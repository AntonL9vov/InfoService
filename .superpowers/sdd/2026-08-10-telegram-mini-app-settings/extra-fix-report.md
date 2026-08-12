# Human-authorized extra corrective wave

Base: `12fc3be91d72e4aa1126b4c065e8d370271e8b2e`

## Scope

- Reconcile an ambiguous DeepSeek credential PUT through the authoritative GET endpoint before unlocking retry/navigation state.
- Treat `string_list.constraints.max_length` as an entry-count limit, not a browser textarea character limit.
- Preserve HTTPX response cookies across same-origin manual redirects and in the caller client's cookie jar while retaining cross-origin secret stripping, unscoped caller-cookie isolation, and DNS pinning.

## Changes

- `CredentialEditor` reconciles status-0 PUT failures through GET. A first-time add with an authoritative present result adopts success without resending; an ambiguous replacement refreshes the safe status but does not claim success because the masked response cannot prove which key is stored, preserving the draft for an explicit retry. The submitted secret is not cached, logged, or rendered.
- `DynamicField` no longer maps a list entry-count constraint to `textarea.maxLength`; `SourceEditor` continues enforcing list count and per-item length from metadata.
- URL fetching extracts `Set-Cookie` against the validated original request hostname rather than the numeric pinned address and persists it in both the caller jar and an isolated redirect-chain jar. Redirects rebuild cookies from that chain; after an origin change, caller cookies without a domain scope are excluded while destination-issued cookies remain available to that destination's later same-origin redirects.

## TDD evidence

- Credential ambiguous-PUT regression failed before the reconciliation branch, passed after it, failed again when that branch was deliberately disabled, and passed after restoration.
- The source-list regression observed `textarea.maxLength === 100` before the fix and `-1` after it; the test submits a server-valid list whose serialized input exceeds 100 characters.
- Same-origin redirect, cookie rotation, destination-followup, final-response, and unscoped cross-origin cookie tests failed before their respective fixes and pass now.

## Fresh verification

- `TEST_DATABASE_URL=... uv run pytest -q`: exit 0; `748 tests collected`.
- `npm test`: 8 files, 139 tests passed.
- `npm run typecheck`: exit 0.
- `VITE_API_BASE_URL=http://127.0.0.1:8000 npm run build`: exit 0.
- Real authenticated cross-origin Playwright journey: 1/1 passed; ports 8000 and 4173 were reaped.
- `ENV_FILE=.env.example docker compose --env-file .env.example config --quiet`: exit 0.
- Runtime Docker build: exit 0.
- `uv lock --check`, Python compileall, shell syntax, and `git diff --check`: exit 0.

Independent read-only review returned `Ready` after focused verification of the final cross-origin cookie isolation fix.
