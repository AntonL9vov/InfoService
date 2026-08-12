import re
from pathlib import Path

from cryptography.fernet import Fernet


ROOT = Path(__file__).resolve().parents[2]


def test_container_image_has_runtime_and_full_runtime_targets():
    dockerfile = (ROOT / "Dockerfile").read_text()

    assert "AS runtime" in dockerfile
    assert "AS runtime-full" in dockerfile
    assert "--extra twitter" in dockerfile
    assert "--extra openbb" in dockerfile


def test_runtime_image_does_not_package_frontend():
    dockerfile = (ROOT / "Dockerfile").read_text()

    assert "FROM node:" not in dockerfile
    assert "frontend/dist" not in dockerfile


def test_compose_runs_internal_healthy_web_service():
    compose = (ROOT / "docker-compose.yml").read_text()

    assert "  web:" in compose
    assert '["infoservice-web"]' in compose
    assert "8000:8000" not in compose


def test_production_compose_has_all_infoservice_processes_and_safe_dependencies():
    compose = (ROOT / "docker-compose.yml").read_text()

    for service in ("postgres:", "migrate:", "bot:", "scheduler:", "worker:"):
        assert service in compose
    assert "${APP_IMAGE_TARGET:-runtime}" in compose
    assert "${ENV_FILE:-.env}" in compose
    assert '"uv", "run", "--no-sync", "python", "scripts/healthcheck.py"' in compose
    assert "service_healthy" in compose
    assert "service_completed_successfully" in compose
    assert "./data:/app/data" not in compose


def test_operator_environment_template_contains_only_safe_placeholders():
    template = (ROOT / ".env.example").read_text()

    for name in (
        "DATABASE_URL=",
        "TELEGRAM_BOT_TOKEN=",
        "APP_ENCRYPTION_KEY=",
        "ENABLE_TWITTER=",
        "ENABLE_OPENBB=",
        "MAX_REPORTS_PER_USER=",
        "MAX_SOURCES_PER_REPORT=",
        "APIFY_TOKEN=",
    ):
        assert name in template
    assert "sk-" not in template


def test_ngrok_publishes_only_web_and_uses_protected_env():
    compose = (ROOT / "docker-compose.yml").read_text()

    assert "  ngrok:" in compose
    ngrok_service = compose.split("  ngrok:", 1)[1].split("\n\n  ", 1)[0]
    image_match = re.search(r"image: (ngrok/ngrok:\S+)", ngrok_service)
    assert image_match is not None
    image = image_match.group(1)
    assert "@sha256:" in image or re.fullmatch(
        r"ngrok/ngrok:\d+\.\d+\.\d+-(?:alpine|debian)(?:-[0-9a-f]+)?",
        image,
    )
    assert "NGROK_AUTHTOKEN" in ngrok_service
    assert "NGROK_DOMAIN" in ngrok_service
    assert "web:8000" in ngrok_service
    assert "service_healthy" in ngrok_service
    assert "ports:" not in ngrok_service
    assert "postgres:5432" not in ngrok_service


def test_env_template_documents_mini_app_contract():
    template = (ROOT / ".env.example").read_text()

    assert "MINI_APP_URL=https://replace.pages.dev" in template
    assert "MINI_APP_ORIGIN=https://replace.pages.dev" in template
    assert "NGROK_AUTHTOKEN=replace-with-ngrok-token" in template
    assert "NGROK_DOMAIN=replace.ngrok.dev" in template


def test_deploy_failure_diagnostics_cover_public_services_without_leaking_config():
    script = (ROOT / "scripts" / "deploy.sh").read_text()
    finish = script.split("finish() {", 1)[1].split("trap finish EXIT", 1)[0]

    assert "compose ps" in finish
    assert "compose logs --no-color --tail 200 migrate web ngrok bot scheduler worker" in finish
    assert "compose config" not in finish


def test_deploy_preserves_backup_before_rollout_and_fourteen_file_retention():
    script = (ROOT / "scripts" / "deploy.sh").read_text()

    backup = script.index("pg_dump")
    retention = script.index('"${backups[@]:14}"')
    rollout = script.index("compose up -d --build --remove-orphans")
    assert backup < retention < rollout


def test_ci_workflow_gates_private_self_hosted_deploy_to_main():
    workflow = (ROOT / ".github" / "workflows" / "test.yml").read_text()
    test_job = workflow.split("  test:", 1)[1].split("\n  deploy:", 1)[0]

    assert "workflow_dispatch:" in workflow
    assert "merge_group:" in workflow
    assert "types: [checks_requested]" in workflow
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

    setup_node = re.search(r"uses: actions/setup-node@([0-9a-f]{40})", test_job)
    assert setup_node is not None
    assert 'node-version: "22"' in test_job
    assert "cache: npm" in test_job
    assert "cache-dependency-path: frontend/package-lock.json" in test_job

    e2e_script = (ROOT / "scripts" / "run_mini_app_e2e.sh").read_text()
    required_commands = (
        "npm ci",
        "npx playwright install --with-deps chromium",
        "npm test",
        "npm run typecheck",
        "npm run build",
        "uv run pytest -q",
        "uv run python scripts/seed_mini_app_e2e.py --reset",
        "npm run e2e",
    )
    for command in required_commands:
        assert command in test_job or command in e2e_script
    assert test_job.index("npm ci") < test_job.index("npm test")
    assert test_job.index("npm test") < test_job.index("npm run typecheck")
    assert test_job.index("npm run typecheck") < test_job.index("npm run build")
    assert test_job.index("npm run build") < test_job.index("uv run pytest -q")
    assert test_job.index("uv run pytest -q") < test_job.index("bash ../scripts/run_mini_app_e2e.sh")
    assert "working-directory: frontend" in test_job
    assert "VITE_API_BASE_URL: http://127.0.0.1:8000" in test_job
    assert "MINI_APP_ORIGIN: http://127.0.0.1:4173" in test_job
    assert "bash ../scripts/run_mini_app_e2e.sh" in test_job
    assert "--host 127.0.0.1 --port 4173" in e2e_script
    assert "curl --fail --silent http://127.0.0.1:8000/healthz" in e2e_script


def test_ci_e2e_cleanup_owns_and_reaps_process_groups():
    script = (ROOT / "scripts" / "run_mini_app_e2e.sh").read_text()

    assert script.startswith("#!/usr/bin/env bash\nset -Eeuo pipefail")
    assert script.count("setsid") >= 2
    assert 'kill -TERM -- "-$api_pgid" "-$frontend_pgid"' in script
    assert 'kill -KILL -- "-$api_pgid" "-$frontend_pgid"' in script
    assert 'wait "$api_pid" "$frontend_pid"' in script
    assert "for _ in {1..50}" in script


def test_ci_browser_api_uses_a_valid_synthetic_encryption_key():
    """An invalid test key makes the E2E API exit before browser readiness."""
    workflow = (ROOT / ".github" / "workflows" / "test.yml").read_text()
    test_job = workflow.split("  test:", 1)[1].split("\n  deploy:", 1)[0]
    match = re.search(r"APP_ENCRYPTION_KEY: ([A-Za-z0-9_=-]+)", test_job)

    assert match is not None
    Fernet(match.group(1).encode())


def test_home_server_guide_documents_private_runner_and_recovery_contract():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()

    for fragment in (
        "/etc/infoservice/infoservice.env",
        "/opt/infoservice/backups",
        "infoservice-deploy",
        "infoservice-production",
        "actions-runner-linux-x64-2.336.0.tar.gz",
        "sudo /opt/actions-runner/svc.sh install infoservice-deploy",
        "sudo -iu infoservice-deploy bash -lc",
        "workflow_dispatch",
        "Run workflow",
        "docker compose --project-name infoservice",
        "--env-file /etc/infoservice/infoservice.env",
        "psql -v ON_ERROR_STOP=1",
        "Никогда не выполняйте `docker compose down -v`",
    ):
        assert fragment in guide
    assert re.search(
        r"Не импортируйте дамп в базу с\s+существующими данными",
        guide,
    )


def test_home_server_guide_provisions_protected_env_before_first_edit():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()

    provisioning = guide.index(
        'if ! id -u infoservice-deploy >/dev/null 2>&1; then'
    )
    protected_file = guide.index(
        'if ! sudo test -e /etc/infoservice/infoservice.env; then'
    )
    first_edit = guide.index("sudoedit /etc/infoservice/infoservice.env")
    first_use = guide.index("NGROK_AUTHTOKEN=replace-with-ngrok-token")
    assert provisioning < protected_file < first_edit < first_use
    useradd_commands = re.findall(r"sudo useradd [^\n]* infoservice-deploy", guide)
    assert len(useradd_commands) == 1
    assert "--user-group" in useradd_commands[0]
    assert "cat /etc/infoservice/infoservice.env" not in guide
    assert "printenv" not in guide


def test_home_server_guide_production_compose_uses_protected_env():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()
    production = guide.split("## 6. Запустить сервис", 1)[1]
    bash_blocks = re.findall(r"```bash\n(.*?)\n```", production, re.DOTALL)
    compose_commands: list[tuple[str, str]] = []

    for block in bash_blocks:
        normalized = re.sub(r"\\\n\s*", " ", block)
        for line in normalized.splitlines():
            if "docker compose" in line and not line.lstrip().startswith("#"):
                compose_commands.append((block, line))

    assert compose_commands
    for block, command in compose_commands:
        assert "--env-file /etc/infoservice/infoservice.env" in command
        assert (
            "ENV_FILE=/etc/infoservice/infoservice.env" in command
            or "export ENV_FILE=/etc/infoservice/infoservice.env" in block
        )

    first_start = production.split("## 7.", 1)[0]
    assert "sudo -iu infoservice-deploy bash -lc" in first_start
    assert "--file /opt/infoservice/docker-compose.yml" in first_start


def test_home_server_guide_documents_server_only_operations_compose_file():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()
    section_13 = guide.split("## 13. Автоматический и ручной деплой", 1)[1].split(
        "## 14. Диагностика и восстановление CI/CD",
        1,
    )[0]

    assert "/opt/infoservice/docker-compose.yml" in guide
    assert section_13.count("--file /opt/infoservice/docker-compose.yml") == 4
    assert guide.count("sudo -iu infoservice-deploy bash -lc") >= 5
    assert guide.count("--env-file /etc/infoservice/infoservice.env") >= 5


def test_home_server_guide_documents_safe_cicd_database_recovery():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()
    section_14 = guide.split("## 14. Диагностика и восстановление CI/CD", 1)[1]

    assert "заменяет процедуру восстановления из раздела 9" in section_14
    assert "sudo -iu infoservice-deploy" in section_14
    assert "compose()" in section_14
    assert "docker compose --project-name infoservice" in section_14
    assert "--env-file /etc/infoservice/infoservice.env" in section_14
    assert "--file /opt/infoservice/docker-compose.yml" in section_14
    assert "export ENV_FILE=/etc/infoservice/infoservice.env" in section_14
    assert "compose stop bot web ngrok scheduler worker" in section_14
    assert "compose up -d postgres" in section_14
    assert "compose ps" in section_14
    assert (
        "infoservice-$(date -u +%Y%m%dT%H%M%SZ)-pre-restore.sql"
        in section_14
    )
    assert "RESTORE_INFOSERVICE" in section_14
    assert "DROP DATABASE IF EXISTS infoservice WITH (FORCE);" in section_14
    assert section_14.count("psql -v ON_ERROR_STOP=1") >= 2
    assert 'read -r -p "Абсолютный путь к backup: "' in section_14
    assert (
        '[[ "$selected_backup_input" == /opt/infoservice/backups/* ]]'
        in section_14
    )
    assert 'realpath -e -- "$selected_backup_input"' in section_14
    assert '[[ "$selected_backup" == /opt/infoservice/backups/* ]]' in section_14
    assert '< "$selected_backup"' in section_14
    assert "compose up -d --wait --wait-timeout 300" in section_14
    assert section_14.index("compose stop bot web ngrok scheduler worker") < section_14.index("pg_dump")
    assert section_14.index('< "$selected_backup"') < section_14.index("compose run --rm migrate")
    assert section_14.index("compose run --rm migrate") < section_14.index("compose up -d --wait --wait-timeout 300")
    assert section_14.count("docker compose") == 2
    assert "\nexit\n" in section_14


def test_both_restore_runbooks_stop_writers_before_safety_dump_and_migrate_before_start():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()
    section_9 = guide.split("## 9. Резервные копии и восстановление", 1)[1].split("## 10.", 1)[0]
    section_14 = guide.split("## 14. Диагностика и восстановление CI/CD", 1)[1]

    for section in (section_9, section_14):
        stop = section.index("compose stop bot web ngrok scheduler worker")
        safety_dump = section.index("pre-restore")
        restore = section.index("< ")
        migrate = section.index("compose run --rm migrate")
        health = section.index("compose exec -T postgres pg_isready", migrate)
        start = section.index("compose up -d --wait --wait-timeout 300\n")
        assert stop < safety_dump < restore < migrate < health < start

    normal_available = section_9.index("Если текущий PostgreSQL доступен")
    assert section_9.index("compose stop bot web ngrok scheduler worker") < normal_available


def test_pages_git_production_is_gated_by_protected_main_required_check():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()
    pages = guide.split("### 5.2. Опубликовать приватный репозиторий в Cloudflare Pages", 1)[1].split("### 5.3.", 1)[0]

    protection = pages.index("required status check `test`")
    connection = pages.index("Connect to Git")
    assert protection < connection
    assert "merge queue" in pages
    assert "no bypass" in pages
    assert "каждый push в production branch" in " ".join(pages.split())


def test_ngrok_runbook_domains_match_the_static_pages_connect_policy():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()
    ngrok = guide.split("### 5.1. Получить постоянный ngrok-домен для API", 1)[1].split("### 5.2.", 1)[0]
    headers = (ROOT / "frontend" / "public" / "_headers").read_text()

    assert ".ngrok.dev" in ngrok
    assert ".ngrok-free.app" in ngrok
    assert "поддерживаются только hostname" in ngrok
    assert "даже если там показан другой ngrok-суффикс" not in ngrok
    assert "https://*.ngrok.dev" in headers
    assert "https://*.ngrok-free.app" in headers
    assert "https://*.ngrok-free.dev" in headers


def test_home_server_guide_targets_the_private_operations_repository():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()

    assert "https://github.com/AntonL9vov/InfoService-private.git" in guide
    assert "--url https://github.com/AntonL9vov/InfoService-private" in guide
