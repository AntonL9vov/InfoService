# Telegram Mini App Settings — Design

## Context

InfoService is currently configured through conversational aiogram flows. Those
flows remain useful as a fallback, but editing several related values through
messages is slow and hard to review. The project already has owner-scoped
SQLAlchemy repositories, strict Pydantic source schemas, encrypted DeepSeek
credentials, PostgreSQL, Docker Compose, and a self-hosted GitHub Actions
deployment pipeline.

The new primary configuration interface will be a Telegram-only Mini App. It
will run on the same home server, use the existing database and domain logic,
and be exposed through a stable free ngrok development domain. No router port
forwarding or separate username/password login is required.

## Goals

- Make the Mini App the primary interface for all existing configuration:
  reports, report rules, sources, schedules, and the DeepSeek API key.
- Keep existing bot commands and conversational editors as a fallback.
- Authenticate exclusively with signed Telegram Mini App initialization data.
- Preserve existing ownership, limits, validation, encryption, and scheduling
  behavior instead of reimplementing it in the frontend.
- Deploy the frontend, API, and tunnel through the existing CI/CD path.
- Provide a responsive interface for official Telegram mobile and desktop apps.

## Non-goals

- A standalone browser login or public web admin panel.
- Replacing Telegram polling with a webhook.
- Moving PostgreSQL or background workers away from the home server.
- Supporting additional credential providers in this iteration.
- Removing the existing bot configuration flows.
- Report history, result viewing, or manual report execution in the first Mini
  App release; these remain available in the bot.

## Chosen approach

Use a React 19 + TypeScript single-page application built with Vite 8 and a
FastAPI service in the existing Python project. Vite produces a production
`dist` directory. FastAPI serves that SPA and an `/api` namespace from the same
origin. A separate ngrok container forwards the stable HTTPS development domain
to the internal FastAPI port.

This approach was selected over a build-free frontend because the full settings
surface benefits from reusable form components, typed API contracts, and clear
navigation. It was selected over a separate cloud backend because all
authoritative data and domain services already live on the home server.

## System architecture

```text
Telegram bot button
        |
        v
Telegram Mini App (React SPA)
        |
        | HTTPS + Telegram initData
        v
ngrok tunnel -> FastAPI web container
                    |
                    +-> existing owner-scoped repositories
                    +-> source catalog / Pydantic validation
                    +-> schedule calculator
                    +-> credential verifier + Fernet cipher
                    |
                    v
                PostgreSQL
```

### Web container

The new `web` service runs independently of the polling bot, scheduler, and
worker. It uses the same `Settings`, async SQLAlchemy session factory, database,
and encryption key. Its healthcheck must prove that the HTTP process responds
and that application startup completed; it must not expose PostgreSQL.

The production image uses a Node build stage for the React application and
copies only the compiled `dist` output into the Python runtime image. Node is
not installed in the final runtime stage.

### ngrok container

The tunnel is a separate Compose service. It connects outbound to ngrok and
forwards the account's stable `*.ngrok.dev` development domain to `web:8000`.
The ngrok auth token and assigned domain live only in the protected server env
file. The public hostname is also supplied to the bot as the Mini App URL.

The tunnel is not an authorization boundary. Every API request is independently
authenticated by FastAPI.

## Telegram launch and authentication

The bot's main menu gains an `Открыть настройки` Web App button. The existing
commands and inline menus remain unchanged and usable.

On startup, the frontend reads `Telegram.WebApp.initData`; it never trusts
`initDataUnsafe` for authorization. Every `/api` request sends the opaque
`initData` value in an `Authorization: tma <value>` header.

FastAPI authentication performs all of the following before opening a database
transaction:

1. Parse the query-string payload without normalizing or dropping signed fields.
2. Reconstruct Telegram's sorted data-check string.
3. Derive the Web App secret from the bot token and compare the HMAC-SHA-256
   digest with `hash` using a constant-time comparison.
4. Require `auth_date` and reject data older than one hour or dated materially
   in the future.
5. Require a valid private-chat user payload and extract `user.id`.
6. Resolve that Telegram user ID through the existing InfoService user record.

Missing, malformed, expired, or incorrectly signed data returns `401` without
revealing which signature check failed. The frontend asks the user to close and
reopen the Mini App. The API never accepts a user ID supplied in a path or JSON
body as proof of identity.

## API boundary

All API routes are below `/api/v1`. Responses use JSON. Successful mutations
return the resulting resource so the frontend can replace local state with
server-authoritative data.

### Bootstrap and metadata

- `GET /api/v1/bootstrap` returns the authenticated user's safe profile,
  reports summary, source-form catalog, supported schedule kinds, and DeepSeek
  credential status.
- The source-form catalog contains stable field identifiers, Russian labels,
  input types, defaults, constraints, examples, and whether a field is
  advanced. It contains no secrets.

The catalog is explicit backend metadata. It may reuse Pydantic constraints,
but user-facing labels and input widgets are not inferred heuristically in
React. Final validation always uses the existing source schemas.

### Reports

- `POST /api/v1/reports`
- `GET /api/v1/reports/{report_id}`
- `PATCH /api/v1/reports/{report_id}`
- `DELETE /api/v1/reports/{report_id}`

The create and update contracts cover name, enabled state, language,
`lookback_hours`, `ai_score_threshold`, `max_items`, categories, exclusions,
custom instruction, schedule kind, schedule value, and timezone. Schedule
changes recompute `next_run_at` with the existing calculator in the same
transaction. Existing limits of five reports per user remain enforced.

### Sources

- `GET /api/v1/reports/{report_id}/sources`
- `POST /api/v1/reports/{report_id}/sources`
- `PATCH /api/v1/sources/{source_id}`
- `DELETE /api/v1/sources/{source_id}`

Source create/update requests contain `source_type`, `enabled`, and a config
object. FastAPI validates source availability through `SourceCatalog` and the
corresponding strict Pydantic schema. The backend derives `display_name`; the
client cannot choose an arbitrary owner or report relationship. Existing limits
of thirty sources per report remain enforced.

### Credentials

- `GET /api/v1/credentials/deepseek` returns only presence, safe mask,
  validation status, and last validation time.
- `PUT /api/v1/credentials/deepseek` verifies a submitted key before encrypting
  and upserting it with the existing `CredentialCipher`.
- `DELETE /api/v1/credentials/deepseek` deletes the key and preserves the
  current safety behavior of disabling reports that cannot run without it.

The plaintext key exists only in the request-processing scope. It is excluded
from logs, validation-error bodies, tracing attributes, and API responses.

## Frontend information architecture

### Dashboard

The initial screen lists all reports as cards. Each card shows name, enabled
state, next run, and source count. The screen provides `Создать отчёт` and a
global `API-ключи` entry.

### Report editor

The editor uses four sections:

- `Основное`: name, language, lookback, item limit, and AI score threshold.
- `Источники`: source list and dynamic create/edit forms.
- `Фильтры`: categories, exclusions, and custom instruction.
- `Расписание`: daily, weekdays, weekly, or cron; schedule value; timezone;
  enabled state and calculated next run.

Rare source options are collapsed under `Расширенные настройки`. Destructive
actions use a confirmation sheet. Unsaved form state remains in React memory
when a network request fails.

### Credential editor

The screen shows whether a DeepSeek key exists and its safe mask. It supports
add, replace, and delete. The existing key is never placed into an input. A
replacement requires entering a complete new key.

### Telegram integration

The SPA applies Telegram theme parameters and safe-area insets. Telegram's
BackButton follows the internal navigation stack. The bottom MainButton becomes
`Сохранить` only when the current form is valid and dirty. Successful saves
show a compact confirmation without closing the Mini App.

## State and consistency

- PostgreSQL remains the only authoritative settings store.
- React holds server data in a small query cache and form drafts locally; it
  does not use Telegram CloudStorage for authoritative settings.
- API mutations use one database transaction and roll back on any validation or
  persistence failure.
- Mutation responses replace cached objects. The frontend refetches the affected
  resource after ambiguous network failures.
- Repository ownership filters are mandatory even after Telegram authentication.

No database migration is expected for the first release because the existing
models already represent the required settings.

## Error model

The API returns a stable error envelope with `code`, `message`, and optional
field errors.

- `400`: malformed request not attributable to individual fields.
- `401`: missing, invalid, or expired Telegram initialization data.
- `404`: resource absent or not owned by the authenticated user; ownership is
  intentionally not disclosed.
- `409`: report/source limits or state conflicts.
- `422`: field validation errors keyed by stable field identifiers.
- `503`: external DeepSeek verification unavailable.

The frontend renders field errors inline, conflicts as actionable notices, and
network/server failures with a retry action. API error bodies and logs redact
credentials, bot tokens, initData, and database URLs.

## Security controls

- Only HTTPS ngrok traffic reaches the public service.
- Telegram initData signature and freshness are verified for every API request.
- All resource access remains owner-scoped in the repository layer.
- Credential plaintext and Telegram initData are never logged.
- Request bodies have explicit size limits; credential and instruction fields
  retain strict maximum lengths.
- CORS is not enabled because SPA and API share one origin.
- State-changing routes accept JSON only and reject browser form submissions.
- FastAPI's interactive API documentation is disabled in production.

## Build, deployment, and operations

- Add frontend lockfiles and deterministic `npm` scripts for typecheck, test,
  and production build.
- Add FastAPI dependencies to the Python lockfile and an `infoservice-web`
  entry point.
- Extend Docker with a frontend build stage and include the SPA output in the
  runtime image.
- Add `web` and `ngrok` services to Compose. Existing bot, scheduler, worker,
  migrate, PostgreSQL, backup, and wait behavior remain intact.
- Add `NGROK_AUTHTOKEN`, `NGROK_DOMAIN`, and `MINI_APP_URL` to the protected
  production env contract. They are never GitHub repository secrets because the
  self-hosted deploy already reads the server env file.
- Configure the bot Web App button from `MINI_APP_URL`.
- The deployment waits for the `web` healthcheck. Tunnel reachability is checked
  separately after deployment so a transient ngrok outage does not restart the
  database or workers.

## Testing strategy

### Backend

- Known Telegram initData vectors: valid, altered, expired, future-dated,
  malformed, and missing user.
- Authentication dependency and safe error responses.
- Owner isolation for every report, source, and credential endpoint.
- Report CRUD, schedule recomputation, limits, and rollback behavior.
- Source metadata, strict validation, CRUD, derived display names, and limits.
- DeepSeek key add/replace/delete, verification failures, encryption, masking,
  redaction, and report-disable behavior.

### Frontend

- Dashboard loading, empty, error, and populated states.
- Report create/edit validation and dirty-state behavior.
- Dynamic source forms for every stable source type and advanced fields.
- Schedule variants and field-level backend errors.
- Credential status, replacement, deletion confirmation, and secret redaction.
- Telegram BackButton/MainButton adapters and expired-auth handling.
- TypeScript typecheck and production Vite build.

### Integration and deployment

- API tests use PostgreSQL and the real repository/session boundaries.
- A browser integration test covers bootstrap, report creation, source creation,
  schedule update, and credential status with authenticated test initData.
- CI runs Python tests, frontend tests, typecheck, and production build before
  the self-hosted deploy job.
- The first production rollout includes a manual Telegram smoke test through
  the ngrok URL while bot fallback commands remain available.

## Acceptance criteria

1. A user opens settings from the bot without entering separate credentials.
2. Invalid or expired Telegram initData cannot read or mutate API data.
3. The user can create, view, edit, enable/disable, and delete owned reports.
4. The user can configure all existing report rules and schedule variants.
5. The user can create, view, edit, enable/disable, and delete every currently
   available source type with the same validation as the bot.
6. The user can add, replace, view safe status for, and delete the DeepSeek key;
   plaintext is never returned or logged.
7. A second Telegram user cannot infer or access the first user's resources.
8. Existing bot configuration commands continue to work.
9. CI verifies both stacks and automatically deploys the healthy web service to
   the home server.
10. The Mini App is reachable through the stable ngrok HTTPS domain from
    Telegram mobile and desktop clients.

## Rollout and fallback

The release is additive. Deploy the web and tunnel services, verify their
health, configure the bot button, and run the acceptance smoke test. If the web
service or tunnel fails, remove or disable the Web App button while leaving the
bot, scheduler, worker, database, and conversational settings flows operational.
