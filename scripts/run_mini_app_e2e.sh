#!/usr/bin/env bash
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_root="$(cd -- "$script_dir/.." && pwd)"
log_root="${RUNNER_TEMP:-$(mktemp -d)}"
api_log="$log_root/infoservice-web-e2e.log"
frontend_log="$log_root/infoservice-frontend-e2e.log"

setsid bash -c 'cd -- "$1" && exec uv run infoservice-web' _ "$project_root" \
  >"$api_log" 2>&1 &
api_pid=$!
api_pgid=$api_pid

setsid bash -c 'cd -- "$1" && exec npm run preview -- --host 127.0.0.1 --port 4173 --strictPort' _ "$project_root/frontend" \
  >"$frontend_log" 2>&1 &
frontend_pid=$!
frontend_pgid=$frontend_pid

cleanup() {
  exit_code=$?
  trap - EXIT INT TERM

  kill -TERM -- "-$api_pgid" "-$frontend_pgid" 2>/dev/null || true
  for _ in {1..50}; do
    if ! kill -0 -- "-$api_pgid" 2>/dev/null && ! kill -0 -- "-$frontend_pgid" 2>/dev/null; then
      break
    fi
    sleep 0.1
  done
  kill -KILL -- "-$api_pgid" "-$frontend_pgid" 2>/dev/null || true
  wait "$api_pid" "$frontend_pid" 2>/dev/null || true

  if (( exit_code != 0 )); then
    printf '%s\n' 'API log (last 200 lines):' >&2
    tail -n 200 "$api_log" >&2 || true
    printf '%s\n' 'Frontend log (last 200 lines):' >&2
    tail -n 200 "$frontend_log" >&2 || true
  fi
  exit "$exit_code"
}
trap cleanup EXIT INT TERM

ready=0
for _ in {1..60}; do
  if curl --fail --silent http://127.0.0.1:8000/healthz >/dev/null; then
    ready=1
    break
  fi
  kill -0 -- "-$api_pgid" 2>/dev/null || break
  sleep 1
done
(( ready == 1 ))

ready=0
for _ in {1..60}; do
  if curl --fail --silent http://127.0.0.1:4173/ >/dev/null; then
    ready=1
    break
  fi
  kill -0 -- "-$frontend_pgid" 2>/dev/null || break
  sleep 1
done
(( ready == 1 ))

cd -- "$project_root/frontend"
npm run e2e
