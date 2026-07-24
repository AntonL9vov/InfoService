import re
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_container_image_has_runtime_and_full_runtime_targets():
    dockerfile = (ROOT / "Dockerfile").read_text()

    assert "AS runtime" in dockerfile
    assert "AS runtime-full" in dockerfile
    assert "--extra twitter" in dockerfile
    assert "--extra openbb" in dockerfile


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


def test_home_server_guide_documents_server_only_operations_compose_file():
    guide = (ROOT / "DEPLOY_HOME_SERVER_RU.md").read_text()

    assert "/opt/infoservice/docker-compose.yml" in guide
    assert guide.count("--file /opt/infoservice/docker-compose.yml") == 4
    assert guide.count("sudo -iu infoservice-deploy bash -lc") >= 5
    assert guide.count("--env-file /etc/infoservice/infoservice.env") >= 5
