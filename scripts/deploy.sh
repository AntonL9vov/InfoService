#!/usr/bin/env bash
set -Eeuo pipefail

env_file="${INFOSERVICE_ENV_FILE:-/etc/infoservice/infoservice.env}"
backup_dir="${INFOSERVICE_BACKUP_DIR:-/opt/infoservice/backups}"
operations_compose_file="${INFOSERVICE_OPERATIONS_COMPOSE_FILE:-/opt/infoservice/docker-compose.yml}"
project_name="${INFOSERVICE_COMPOSE_PROJECT:-infoservice}"
wait_timeout="${INFOSERVICE_WAIT_TIMEOUT:-300}"
backup_path=""
checkout_compose_file="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/docker-compose.yml"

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
    compose logs --no-color --tail 200 migrate web ngrok bot scheduler worker || true
  fi
  if [[ -n "$backup_path" ]]; then
    printf 'Database backup: %s\n' "$backup_path"
  fi
  exit "$status"
}
trap finish EXIT

compose config --quiet
mkdir -p "$backup_dir"

running_services="$(compose ps --status running --services)"
if grep -Fxq postgres <<<"$running_services"; then
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  backup_file="$backup_dir/infoservice-$timestamp.sql"
  backup_tmp="$backup_file.tmp"
  if compose exec -T postgres pg_dump -U infoservice infoservice >"$backup_tmp"; then
    mv -- "$backup_tmp" "$backup_file"
    backup_path="$backup_file"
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

mkdir -p "$(dirname "$operations_compose_file")"
operations_compose_tmp="$(mktemp "${operations_compose_file}.tmp.XXXXXX")"
if cp -- "$checkout_compose_file" "$operations_compose_tmp"; then
  mv -- "$operations_compose_tmp" "$operations_compose_file"
else
  rm -f -- "$operations_compose_tmp"
  exit 1
fi

compose up -d --build --remove-orphans --wait --wait-timeout "$wait_timeout"
compose ps
