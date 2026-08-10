# Task 12 report — Docker API web process

## Outcome

- Added the `web` Compose service using the same immutable `runtime` build
  target and environment-file contract as the other Python processes.
- `web` waits for a successful `migrate` job, runs `infoservice-web`, and
  makes only port `8000` available to the Compose network via `expose`; it
  does not publish a host port.
- Added an HTTP mode to the existing Python healthcheck. It uses the standard
  library to request `http://127.0.0.1:8000/healthz`, so the healthcheck needs
  neither curl nor another runtime dependency.
- The runtime Dockerfile was already Python-only and already installed the
  locked FastAPI/Uvicorn dependencies and `infoservice-web` entry point. No
  Node stage, frontend copy, `dist`, or `node_modules` copy was added.
- Existing PostgreSQL, migration, bot, scheduler, worker, and backup/deploy
  behavior was left unchanged. Compose `up --wait` now waits for the `web`
  service's healthcheck as well as the existing services.

## Files changed

- `docker-compose.yml`
- `scripts/healthcheck.py`
- `tests/infoservice/test_deployment.py`

## TDD evidence

### RED

Command:

```text
uv run pytest tests/infoservice/test_deployment.py -q
```

Result: `1 failed, 9 passed`. The new
`test_compose_runs_internal_healthy_web_service` failed because the Compose
file had no `web` service.

### GREEN

Command:

```text
uv run pytest tests/infoservice/test_deployment.py -q
```

Result: `10 passed`.

## Docker Compose documentation evidence

Context7 was used to query current Docker Compose documentation. It confirms
that `condition: service_completed_successfully` waits for migrations to exit
zero, and `docker compose up --wait` waits for services to become running or
healthy when they define healthchecks. This implementation therefore gives
deployment `--wait` the web `/healthz` signal without changing deploy scripts.

## Final verification

All commands exited 0:

```text
uv run pytest tests/infoservice/test_deployment.py -q
ENV_FILE=.env.example docker compose --env-file .env.example config --quiet
docker build --target runtime -t infoservice-mini-app:test .
docker run --rm --entrypoint sh infoservice-mini-app:test -c 'test ! -e /app/frontend && test ! -e /app/dist && test ! -e /app/node_modules'
git diff --check
```

An additional isolated runtime smoke check started `infoservice-web` in the
built image and ran the exact Python healthcheck command against
`127.0.0.1:8000/healthz`; it exited 0. The test used a newly generated,
ephemeral Fernet key only because `.env.example` intentionally contains an
invalid placeholder and is not a runnable application configuration.

## Self-review

- `web` has no `ports` mapping and has only `expose: "8000"`.
- The web healthcheck is local to the container and contains no credentials.
- The runtime remains Python-only; no frontend build artifact is present.
- No effective environment or secret values were printed during Compose
  validation or verification.

## Concerns

None. `.env.example` remains intentionally non-runnable until an operator
replaces its Fernet placeholder, which is the expected template behavior.
