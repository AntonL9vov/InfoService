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
    if [[ "${FAKE_PS_FAIL:-0}" == "1" ]]; then
      exit 29
    fi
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
    ps_fail: bool = False,
    backup_fail: bool = False,
    up_fail: bool = False,
) -> tuple[subprocess.CompletedProcess[str], Path, Path]:
    bin_dir, log_path = _fake_docker(tmp_path)
    env_file = tmp_path / "infoservice.env"
    backup_dir = tmp_path / "backups"
    operations_compose_file = tmp_path / "operations" / "docker-compose.yml"
    if create_env:
        env_file.write_text(
            "POSTGRES_USER=infoservice\\nPOSTGRES_DB=infoservice\\n",
            encoding="utf-8",
        )
    env = os.environ | {
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "FAKE_DOCKER_LOG": str(log_path),
        "FAKE_RUNNING_SERVICES": running_services,
        "FAKE_PS_FAIL": "1" if ps_fail else "0",
        "FAKE_BACKUP_FAIL": "1" if backup_fail else "0",
        "FAKE_UP_FAIL": "1" if up_fail else "0",
        "INFOSERVICE_ENV_FILE": str(env_file),
        "INFOSERVICE_BACKUP_DIR": str(backup_dir),
        "INFOSERVICE_OPERATIONS_COMPOSE_FILE": str(operations_compose_file),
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


def test_deploy_copies_compose_file_to_server_operations_path(tmp_path):
    result, _, _ = _run_deploy(tmp_path)

    operations_compose_file = tmp_path / "operations" / "docker-compose.yml"
    assert result.returncode == 0, result.stderr
    assert operations_compose_file.read_text() == (ROOT / "docker-compose.yml").read_text()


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
    assert not list(backup_dir.glob("infoservice-*.sql"))
    assert "Database backup:" not in result.stdout
    assert " up " not in log_path.read_text()
    assert not (tmp_path / "operations" / "docker-compose.yml").exists()


def test_running_services_probe_failure_stops_before_backup_and_compose_up(tmp_path):
    result, log_path, backup_dir = _run_deploy(tmp_path, ps_fail=True)

    assert result.returncode == 29
    log = log_path.read_text()
    assert "exec -T postgres pg_dump" not in log
    assert " up " not in log
    assert not list(backup_dir.glob("infoservice-*.sql"))


def test_failed_start_prints_safe_diagnostics(tmp_path):
    result, log_path, _ = _run_deploy(tmp_path, up_fail=True)

    assert result.returncode == 17
    log = log_path.read_text()
    assert (
        "logs --no-color --tail 200 migrate web ngrok bot scheduler worker"
        in log
    )
    assert "Deployment failed with exit code 17" in result.stderr
