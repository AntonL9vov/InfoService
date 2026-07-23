# Home Server CI/CD Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a private-repository GitHub Actions pipeline that tests every change and deploys verified `main` commits to the home Ubuntu server through a repository-scoped self-hosted runner.

**Architecture:** GitHub-hosted Ubuntu runs the existing PostgreSQL-backed pytest suite. A deploy job, gated to `push` or manual dispatch on `main`, checks out the verified commit on the self-hosted runner and invokes one focused shell script that validates configuration, backs up PostgreSQL, starts Docker Compose, waits for healthchecks, and prints safe diagnostics.

**Tech Stack:** GitHub Actions, GitHub-hosted and self-hosted runners, Bash, Docker Compose v2, PostgreSQL 16, Python 3.11, uv, pytest, systemd.

## Global Constraints

- The default branch is `main`; do not create or reference `master`.
- The GitHub repository must be private before registering the self-hosted runner.
- Pull requests run CI only and must never schedule work on the self-hosted runner.
- Automatic deploy runs only after successful CI for a push to `main`.
- Manual deploy uses `workflow_dispatch` and runs only when `main` is selected.
- Production secrets remain only in `/etc/infoservice/infoservice.env`; no production secret is added to GitHub.
- Every Compose command uses project name `infoservice`.
- Database state remains in Docker volume `infoservice_infoservice-postgres`.
- A database backup is required before updating an already-running installation.
- Keep the 14 newest `infoservice-*.sql` backups in `/opt/infoservice/backups`.
- Do not automatically restore PostgreSQL or delete its Docker volume.
- Permit only one `infoservice-production` deploy at a time and never cancel an in-progress deploy.
- Pin third-party GitHub Actions to full commit SHAs.
- The required path must work on GitHub Free. A `production` Environment is optional because private-repository Environments require GitHub Pro, Team, or Enterprise.

---

## File Map

- `scripts/deploy.sh`: the single production deployment interface used by the runner.
- `tests/infoservice/test_deploy_script.py`: subprocess tests for backup, rotation, failure stopping, health wait, and diagnostics using a fake `docker` executable.
- `.github/workflows/test.yml`: the existing CI workflow extended with manual dispatch and the gated deploy job.
- `tests/infoservice/test_deployment.py`: static repository contract tests for Compose, workflow security, and operator documentation.
- `DEPLOY_HOME_SERVER_RU.md`: exact private-repository, runner, env-file, backup, deployment, and recovery procedure.

### Task 1: Production deploy script

**Files:**
- Create: `scripts/deploy.sh`
- Create: `tests/infoservice/test_deploy_script.py`

**Interfaces:**
- Consumes: `docker-compose.yml`; `/etc/infoservice/infoservice.env`; an optional running Compose project named `infoservice`.
- Produces: executable `scripts/deploy.sh` with no arguments; test overrides `INFOSERVICE_ENV_FILE`, `INFOSERVICE_BACKUP_DIR`, `INFOSERVICE_COMPOSE_PROJECT`, and `INFOSERVICE_WAIT_TIMEOUT`.

- [ ] **Step 1: Write subprocess tests around a fake Docker CLI**

Create `tests/infoservice/test_deploy_script.py`:

```python
import os
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "deploy.sh"


def _fake_docker(tmp_path: Path) -> tuple[Path, Path]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log_path = tmp_path / "docker.log"
    docker = bin_dir / "docker"
    docker.write_text(
        """#!/usr/bin/env bash
set -u
printf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"
case "$*" in
  *" ps --status running --services")
    printf '%s\\n' "${FAKE_RUNNING_SERVICES:-}"
    ;;
  *" exec -T postgres pg_dump -U infoservice infoservice")
    if [[ "${FAKE_BACKUP_FAIL:-0}" == "1" ]]; then
      exit 23
    fi
    printf 'backup-data\\n'
    ;;
  *" up -d --build --remove-orphans --wait --wait-timeout 300")
    if [[ "${FAKE_UP_FAIL:-0}" == "1" ]]; then
      exit 17
    fi
    ;;
esac
""",
        encoding="utf-8",
    )
    docker.chmod(0o755)
    return bin_dir, log_path


def _run_deploy(
    tmp_path: Path,
    *,
    create_env: bool = True,
    running_services: str = "",
    backup_fail: bool = False,
    up_fail: bool = False,
) -> tuple[subprocess.CompletedProcess[str], Path, Path]:
    bin_dir, log_path = _fake_docker(tmp_path)
    env_file = tmp_path / "infoservice.env"
    backup_dir = tmp_path / "backups"
    if create_env:
        env_file.write_text(
            "POSTGRES_USER=infoservice\\nPOSTGRES_DB=infoservice\\n",
            encoding="utf-8",
        )
    env = os.environ | {
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "FAKE_DOCKER_LOG": str(log_path),
        "FAKE_RUNNING_SERVICES": running_services,
        "FAKE_BACKUP_FAIL": "1" if backup_fail else "0",
        "FAKE_UP_FAIL": "1" if up_fail else "0",
        "INFOSERVICE_ENV_FILE": str(env_file),
        "INFOSERVICE_BACKUP_DIR": str(backup_dir),
    }
    result = subprocess.run(
        ["bash", str(SCRIPT)],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    return result, log_path, backup_dir


def test_deploy_stops_before_docker_when_env_file_is_missing(tmp_path):
    result, log_path, _ = _run_deploy(tmp_path, create_env=False)

    assert result.returncode == 1
    assert "Production env file is not readable" in result.stderr
    assert not log_path.exists()


def test_deploy_backs_up_running_postgres_rotates_and_waits(tmp_path):
    backup_dir = tmp_path / "backups"
    backup_dir.mkdir()
    for day in range(1, 17):
        (backup_dir / f"infoservice-202501{day:02d}T000000Z.sql").write_text("old")

    result, log_path, backup_dir = _run_deploy(
        tmp_path,
        running_services="postgres",
    )

    assert result.returncode == 0, result.stderr
    assert len(list(backup_dir.glob("infoservice-*.sql"))) == 14
    log = log_path.read_text()
    assert "config --quiet" in log
    assert "exec -T postgres pg_dump -U infoservice infoservice" in log
    assert "up -d --build --remove-orphans --wait --wait-timeout 300" in log
    assert log.rstrip().endswith("ps")


def test_backup_failure_stops_before_compose_up(tmp_path):
    result, log_path, backup_dir = _run_deploy(
        tmp_path,
        running_services="postgres",
        backup_fail=True,
    )

    assert result.returncode == 23
    assert not list(backup_dir.glob("*.tmp"))
    assert " up " not in log_path.read_text()


def test_failed_start_prints_safe_diagnostics(tmp_path):
    result, log_path, _ = _run_deploy(tmp_path, up_fail=True)

    assert result.returncode == 17
    log = log_path.read_text()
    assert "logs --no-color --tail 200 migrate bot scheduler worker" in log
    assert "Deployment failed with exit code 17" in result.stderr
```

- [ ] **Step 2: Run the focused tests and verify the missing script failure**

Run:

```bash
uv run pytest tests/infoservice/test_deploy_script.py -q
```

Expected: four failures whose cause is that `scripts/deploy.sh` does not exist.

- [ ] **Step 3: Implement the minimal production deploy script**

Create `scripts/deploy.sh`:

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

env_file="${INFOSERVICE_ENV_FILE:-/etc/infoservice/infoservice.env}"
backup_dir="${INFOSERVICE_BACKUP_DIR:-/opt/infoservice/backups}"
project_name="${INFOSERVICE_COMPOSE_PROJECT:-infoservice}"
wait_timeout="${INFOSERVICE_WAIT_TIMEOUT:-300}"
backup_path=""

if [[ ! -r "$env_file" ]]; then
  printf 'Production env file is not readable: %s\n' "$env_file" >&2
  exit 1
fi

export ENV_FILE="$env_file"

compose() {
  docker compose \
    --project-name "$project_name" \
    --env-file "$env_file" \
    "$@"
}

finish() {
  local status=$?
  trap - EXIT
  if ((status != 0)); then
    printf 'Deployment failed with exit code %d\n' "$status" >&2
    compose ps || true
    compose logs --no-color --tail 200 migrate bot scheduler worker || true
  fi
  if [[ -n "$backup_path" ]]; then
    printf 'Database backup: %s\n' "$backup_path"
  fi
  exit "$status"
}
trap finish EXIT

compose config --quiet
mkdir -p "$backup_dir"

if compose ps --status running --services | grep -Fxq postgres; then
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  backup_path="$backup_dir/infoservice-$timestamp.sql"
  backup_tmp="$backup_path.tmp"
  if compose exec -T postgres pg_dump -U infoservice infoservice >"$backup_tmp"; then
    mv -- "$backup_tmp" "$backup_path"
  else
    status=$?
    rm -- "$backup_tmp"
    exit "$status"
  fi

  mapfile -t backups < <(
    find "$backup_dir" -maxdepth 1 -type f -name 'infoservice-*.sql' \
      -printf '%f\n' | sort -r
  )
  for stale_backup in "${backups[@]:14}"; do
    rm -- "$backup_dir/$stale_backup"
  done
fi

compose up -d --build --remove-orphans --wait --wait-timeout "$wait_timeout"
compose ps
```

Make the script executable:

```bash
chmod +x scripts/deploy.sh
```

- [ ] **Step 4: Run focused and existing deployment tests**

Run:

```bash
uv run pytest tests/infoservice/test_deploy_script.py tests/infoservice/test_deployment.py -q
```

Expected: all tests pass.

- [ ] **Step 5: Run shell syntax validation**

Run:

```bash
bash -n scripts/deploy.sh
```

Expected: exit code 0 and no output.

- [ ] **Step 6: Commit the deploy unit**

```bash
git add scripts/deploy.sh tests/infoservice/test_deploy_script.py
git commit -m "feat: add safe home server deploy script"
```

### Task 2: Gated CI/CD workflow

**Files:**
- Modify: `.github/workflows/test.yml`
- Modify: `tests/infoservice/test_deployment.py`

**Interfaces:**
- Consumes: executable `scripts/deploy.sh` from Task 1 and runner labels `self-hosted`, `linux`, `x64`, `infoservice-production`.
- Produces: workflow jobs `test` and `deploy`; `deploy` runs only after `test` for `main` push or manual dispatch.

- [ ] **Step 1: Add a failing workflow contract test**

Append to `tests/infoservice/test_deployment.py`:

```python
def test_ci_workflow_gates_private_self_hosted_deploy_to_main():
    workflow = (ROOT / ".github" / "workflows" / "test.yml").read_text()

    assert "workflow_dispatch:" in workflow
    assert "permissions:\n  contents: read" in workflow
    assert "needs: test" in workflow
    assert "runs-on: [self-hosted, linux, x64, infoservice-production]" in workflow
    assert "github.ref == 'refs/heads/main'" in workflow
    assert "github.event_name == 'push'" in workflow
    assert "github.event_name == 'workflow_dispatch'" in workflow
    assert "group: infoservice-production" in workflow
    assert "cancel-in-progress: false" in workflow
    assert "persist-credentials: false" in workflow
    assert "bash scripts/deploy.sh" in workflow
    assert "uv sync --frozen --extra dev" in workflow
    assert "uses: actions/checkout@v" not in workflow
    assert "uses: actions/setup-python@v" not in workflow
    assert "uses: astral-sh/setup-uv@v" not in workflow
```

- [ ] **Step 2: Run the contract test and verify it fails**

Run:

```bash
uv run pytest tests/infoservice/test_deployment.py::test_ci_workflow_gates_private_self_hosted_deploy_to_main -q
```

Expected: failure because `workflow_dispatch` and the `deploy` job are absent.

- [ ] **Step 3: Replace the CI workflow with the gated pipeline**

Replace `.github/workflows/test.yml` with:

```yaml
name: tests

on:
  push:
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    services:
      postgres:
        image: postgres:16-alpine
        env:
          POSTGRES_USER: infoservice
          POSTGRES_PASSWORD: infoservice
          POSTGRES_DB: infoservice_test
        ports: ["55432:5432"]
        options: >-
          --health-cmd "pg_isready -U infoservice -d infoservice_test"
          --health-interval 5s --health-timeout 5s --health-retries 12
    env:
      DATABASE_URL: postgresql+asyncpg://infoservice:infoservice@localhost:55432/infoservice_test
      TEST_DATABASE_URL: postgresql+asyncpg://infoservice:infoservice@localhost:55432/infoservice_test
      TELEGRAM_BOT_TOKEN: test-token
      APP_ENCRYPTION_KEY: WmYxSnI2TWUyQjdIaU1Fd2hSM0tyY1M5blRyT0d3UjNuU0o2b1Y2OD0=
    steps:
      - name: Check out tested commit
        uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
      - name: Set up Python
        uses: actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1
        with:
          python-version: "3.11"
      - name: Set up uv
        uses: astral-sh/setup-uv@d0cc045d04ccac9d8b7881df0226f9e82c39688e
        with:
          version: "0.11.26"
      - name: Install locked dependencies
        run: uv sync --frozen --extra dev
      - name: Apply test migrations
        run: uv run alembic upgrade head
      - name: Run all tests
        run: uv run pytest -q

  deploy:
    if: >-
      github.ref == 'refs/heads/main' &&
      (github.event_name == 'push' || github.event_name == 'workflow_dispatch')
    needs: test
    runs-on: [self-hosted, linux, x64, infoservice-production]
    timeout-minutes: 45
    concurrency:
      group: infoservice-production
      cancel-in-progress: false
    steps:
      - name: Check out verified commit
        uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
        with:
          persist-credentials: false
      - name: Deploy verified commit
        run: bash scripts/deploy.sh
```

- [ ] **Step 4: Run workflow and deploy tests**

Run:

```bash
uv run pytest tests/infoservice/test_deployment.py tests/infoservice/test_deploy_script.py -q
```

Expected: all tests pass.

- [ ] **Step 5: Verify the exact action pins still resolve**

Run:

```bash
git ls-remote https://github.com/actions/checkout.git refs/tags/v6 \
  | rg '^d23441a48e516b6c34aea4fa41551a30e30af803'
git ls-remote https://github.com/actions/setup-python.git refs/tags/v6 \
  | rg '^ece7cb06caefa5fff74198d8649806c4678c61a1'
git ls-remote https://github.com/astral-sh/setup-uv.git 'refs/tags/v6^{}' \
  | rg '^d0cc045d04ccac9d8b7881df0226f9e82c39688e'
```

Expected: each command exits 0. Confirm the SHAs against the upstream `v6`,
`v6`, and peeled `v6` tag respectively before committing.

- [ ] **Step 6: Commit the workflow**

```bash
git add .github/workflows/test.yml tests/infoservice/test_deployment.py
git commit -m "ci: deploy verified main commits to home server"
```

### Task 3: Ubuntu runner and recovery guide

**Files:**
- Modify: `DEPLOY_HOME_SERVER_RU.md`
- Modify: `tests/infoservice/test_deployment.py`

**Interfaces:**
- Consumes: runner label and filesystem contract from Tasks 1 and 2.
- Produces: a copy-paste operator procedure for Ubuntu x64 and GitHub Actions Runner v2.336.0.

- [ ] **Step 1: Add a failing documentation contract test**

Append to `tests/infoservice/test_deployment.py`:

```python
def test_home_server_guide_documents_private_runner_and_recovery_contract():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()

    for fragment in (
        "/etc/infoservice/infoservice.env",
        "/opt/infoservice/backups",
        "infoservice-deploy",
        "infoservice-production",
        "actions-runner-linux-x64-2.336.0.tar.gz",
        "sudo ./svc.sh install infoservice-deploy",
        "workflow_dispatch",
        "Run workflow",
        "docker compose --project-name infoservice",
        "Никогда не выполняйте `docker compose down -v`",
    ):
        assert fragment in guide
```

- [ ] **Step 2: Run the documentation test and verify it fails**

Run:

```bash
uv run pytest tests/infoservice/test_deployment.py::test_home_server_guide_documents_private_runner_and_recovery_contract -q
```

Expected: failure on `/etc/infoservice/infoservice.env`.

- [ ] **Step 3: Replace the obsolete CI/CD placeholder with the exact server setup**

Replace section `## 11. GitHub CI/CD — позже` in
`DEPLOY_HOME_SERVER_RU.md` with these sections:

````markdown
## 11. Подготовить production-файлы для CI/CD

До регистрации runner репозиторий должен быть приватным. На сервере создайте
отдельного deploy-пользователя и постоянные каталоги:

```bash
sudo useradd --create-home --shell /bin/bash infoservice-deploy
sudo usermod -aG docker infoservice-deploy
sudo install -d -m 0750 -o infoservice-deploy -g infoservice-deploy \
  /etc/infoservice /opt/infoservice/backups /opt/actions-runner
sudo install -m 0600 -o infoservice-deploy -g infoservice-deploy \
  /dev/null /etc/infoservice/infoservice.env
sudoedit /etc/infoservice/infoservice.env
```

Перенесите в этот файл значения из раздела 5. Не добавляйте production-секреты
в GitHub Secrets: deploy читает их непосредственно на сервере.

## 12. Установить self-hosted runner

Скачайте и проверьте GitHub Actions Runner v2.336.0:

```bash
cd /opt/actions-runner
sudo -u infoservice-deploy curl -fL \
  -o actions-runner-linux-x64-2.336.0.tar.gz \
  https://github.com/actions/runner/releases/download/v2.336.0/actions-runner-linux-x64-2.336.0.tar.gz
echo "04cf0be1aff4c3ec3554466c39124ca250e3effd8873bb7e8d68535aa9505d5d  actions-runner-linux-x64-2.336.0.tar.gz" \
  | sha256sum -c -
sudo -u infoservice-deploy tar xzf actions-runner-linux-x64-2.336.0.tar.gz
sudo ./bin/installdependencies.sh
```

В приватном репозитории откройте **Settings → Actions → Runners → New
self-hosted runner** и скопируйте одноразовый registration token. Настройте
runner от выделенного пользователя:

```bash
sudo -iu infoservice-deploy
cd /opt/actions-runner
read -rsp "Runner registration token: " RUNNER_REGISTRATION_TOKEN
echo
./config.sh \
  --url https://github.com/AntonL9vov/InfoService \
  --token "$RUNNER_REGISTRATION_TOKEN" \
  --name infoservice-home \
  --labels infoservice-production \
  --unattended
unset RUNNER_REGISTRATION_TOKEN
exit
```

Установите runner как системную службу:

```bash
cd /opt/actions-runner
sudo ./svc.sh install infoservice-deploy
sudo ./svc.sh start
sudo ./svc.sh status
sudo systemctl enable --now docker
```

В GitHub runner должен отображаться как **Idle** с метками `self-hosted`,
`linux`, `x64` и `infoservice-production`. Runner принимает задания через
исходящий HTTPS-порт 443; открывать входящий SSH-порт для CI/CD не требуется.

## 13. Автоматический и ручной деплой

Push в `main` сначала выполняет тесты на GitHub-hosted runner. Только после их
успеха deploy-job поступает на `infoservice-home`.

Для ручного запуска откройте **Actions → tests → Run workflow**, выберите
ветку `main` и нажмите **Run workflow**. Событие `workflow_dispatch` выполняет
те же тесты и тот же deploy-скрипт.

Во время deploy runner использует:

```bash
docker compose --project-name infoservice \
  --env-file /etc/infoservice/infoservice.env \
  up -d --build --remove-orphans --wait --wait-timeout 300
```

Перед обновлением работающей установки создаётся backup в
`/opt/infoservice/backups`; сохраняются 14 последних дампов.

## 14. Диагностика и восстановление CI/CD

При ошибке откройте deploy-job в GitHub Actions. Он выводит состояние Compose и
последние 200 строк логов без содержимого env-файла.

Проверить runner на сервере:

```bash
cd /opt/actions-runner
sudo ./svc.sh status
sudo journalctl -u "$(systemctl list-units --type=service --all \
  'actions.runner.AntonL9vov-InfoService.*' --no-legend \
  | awk 'NR==1 {print $1}')" --since "30 minutes ago"
```

Восстановление базы выполняйте только вручную по разделу 9. Автоматический
rollback базы не используется. Никогда не выполняйте `docker compose down -v`,
если хотите сохранить пользователей, отчёты и credentials.
````

- [ ] **Step 4: Update the earlier manual commands to use the production contract**

In sections 5, 8, 9, and 10, keep the local `.env` instructions for a first
manual installation, then add this sentence immediately after section 5:

```markdown
Для CI/CD итоговый файл переносится в
`/etc/infoservice/infoservice.env`; checkout runner не содержит `.env`.
```

Add these exact CI/CD operations after the new section 13 so operators never
depend on the runner checkout path:

```bash
# Validate production configuration
ENV_FILE=/etc/infoservice/infoservice.env \
docker compose --project-name infoservice config --quiet

# Show production status
ENV_FILE=/etc/infoservice/infoservice.env \
docker compose --project-name infoservice ps

# Show safe recent service logs
ENV_FILE=/etc/infoservice/infoservice.env \
docker compose --project-name infoservice \
  logs --tail=200 migrate bot scheduler worker

# Restart only the worker
ENV_FILE=/etc/infoservice/infoservice.env \
docker compose --project-name infoservice restart worker
```

Do not change the destructive-operation warning or the manual restore ordering.

- [ ] **Step 5: Run documentation and deployment tests**

Run:

```bash
uv run pytest tests/infoservice/test_deployment.py tests/infoservice/test_deploy_script.py -q
```

Expected: all tests pass.

- [ ] **Step 6: Check Markdown and shell snippets for stale names**

Run:

```bash
rg -n 'master|GitHub CI/CD — позже|docker-compose( |$)' \
  DEPLOY_HOME_SERVER_RU.md .github/workflows/test.yml scripts/deploy.sh
```

Expected: no matches.

- [ ] **Step 7: Commit the operator guide**

```bash
git add DEPLOY_HOME_SERVER_RU.md tests/infoservice/test_deployment.py
git commit -m "docs: add home server runner operations guide"
```

### Task 4: Repository activation and end-to-end acceptance

**Files:**
- Verify only; no new repository files.

**Interfaces:**
- Consumes: the three committed units above and physical access to the Ubuntu server.
- Produces: private repository, online repository-scoped runner, successful automatic and manual production deployments.

- [ ] **Step 1: Run the complete local verification before external changes**

Run:

```bash
bash -n scripts/deploy.sh
uv run pytest -q
ENV_FILE=.env.example docker compose --project-name infoservice config --quiet
git diff --check
git status --short --branch
```

Expected: shell syntax succeeds, all tests pass, Compose validation succeeds,
no whitespace errors exist, and the worktree is clean.

- [ ] **Step 2: Confirm repository and branch identity**

Run:

```bash
gh repo view AntonL9vov/InfoService \
  --json nameWithOwner,visibility,defaultBranchRef,url
git log --oneline origin/main..main
```

Expected: repository is `AntonL9vov/InfoService`, default branch is `main`, and
the output lists exactly the local commits intended for publication.

- [ ] **Step 3: Make the repository private before runner registration**

Run:

```bash
gh repo edit AntonL9vov/InfoService \
  --visibility private \
  --accept-visibility-change-consequences
gh repo view AntonL9vov/InfoService --json visibility --jq .visibility
```

Expected: `PRIVATE`.

- [ ] **Step 4: Install and register the server runner**

Follow sections 11 and 12 of `DEPLOY_HOME_SERVER_RU.md` on the Ubuntu laptop.
Then verify from the development machine:

```bash
gh api repos/AntonL9vov/InfoService/actions/runners \
  --jq '.runners[] | select(.name == "infoservice-home") |
        {name,status,busy,labels:[.labels[].name]}'
```

Expected: one runner named `infoservice-home`, status `online`, `busy` false,
with labels `self-hosted`, `linux`, `x64`, and `infoservice-production`.

- [ ] **Step 5: Publish the pipeline to `main` and watch automatic deployment**

Run:

```bash
git push origin main
head_sha="$(git rev-parse HEAD)"
run_id=""
for attempt in {1..20}; do
  run_id="$(
    gh run list --workflow test.yml --branch main --event push \
      --commit "$head_sha" --limit 1 --json databaseId \
      --jq '.[0].databaseId // empty'
  )"
  [[ -n "$run_id" ]] && break
  sleep 3
done
test -n "$run_id"
gh run watch "$run_id" --exit-status
```

Expected: `test` succeeds on a GitHub-hosted runner, then `deploy` succeeds on
`infoservice-home`.

- [ ] **Step 6: Verify the manual deployment path**

Run:

```bash
previous_run_id="$(
  gh run list --workflow test.yml --branch main \
    --event workflow_dispatch --limit 1 --json databaseId \
    --jq '.[0].databaseId // empty'
)"
gh workflow run test.yml --ref main
run_id=""
for attempt in {1..20}; do
  candidate_run_id="$(
    gh run list --workflow test.yml --branch main \
      --event workflow_dispatch --limit 1 --json databaseId \
      --jq '.[0].databaseId // empty'
  )"
  if [[ -n "$candidate_run_id" && "$candidate_run_id" != "$previous_run_id" ]]; then
    run_id="$candidate_run_id"
    break
  fi
  sleep 3
done
test -n "$run_id"
gh run watch "$run_id" --exit-status
```

Expected: the manually dispatched `test` and `deploy` jobs both succeed.

- [ ] **Step 7: Record final acceptance evidence**

Run:

```bash
gh run view "$run_id" --json url,headSha,status,conclusion,jobs \
  --jq '{url,headSha,status,conclusion,jobs:[.jobs[] |
        {name,status,conclusion}]}'
gh api repos/AntonL9vov/InfoService/actions/runners \
  --jq '.runners[] | select(.name == "infoservice-home") |
        {name,status,busy}'
git status --short --branch
```

Expected: the manual run is completed successfully, both jobs show
`conclusion: success`, the runner is online and idle again, and the local
worktree is clean and aligned with `origin/main`.
