#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-8787}"
export PROJECTS_ROOT="${PROJECTS_ROOT:-$HOME/projects}"

LOG_FILE="${AGY_BRIDGE_LOG:-/tmp/agy-bridge.log}"
PID_FILE="${AGY_BRIDGE_PID:-/tmp/agy-bridge.pid}"
LOCK_FILE="${AGY_BRIDGE_LOCK:-/tmp/agy-bridge-watchdog.lock}"
RESTART_DELAY_SEC="${AGY_BRIDGE_RESTART_DELAY:-2}"

# Enforce single-instance watchdog via flock (fallback to atomic mkdir lock)
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "[watchdog] Another watchdog instance is already running; exiting." >>"$LOG_FILE"
    exit 0
  fi
else
  LOCK_DIR="${LOCK_FILE}.d"
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "[watchdog] Another watchdog instance holds ${LOCK_DIR}; exiting." >>"$LOG_FILE"
    exit 0
  fi
  trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT
fi

STOPPING=0
CHILD_PID=""

cleanup() {
  STOPPING=1
  if [[ -n "$CHILD_PID" ]] && kill -0 "$CHILD_PID" 2>/dev/null; then
    echo "[watchdog] $(date -u +%Y-%m-%dT%H:%M:%SZ) Stopping bridge child pid=${CHILD_PID}..." >>"$LOG_FILE"
    kill -TERM "$CHILD_PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      if ! kill -0 "$CHILD_PID" 2>/dev/null; then
        break
      fi
      sleep 0.25
    done
    if kill -0 "$CHILD_PID" 2>/dev/null; then
      kill -KILL "$CHILD_PID" 2>/dev/null || true
    fi
  fi
  rm -f "$PID_FILE"
  exit 0
}

trap cleanup SIGTERM SIGINT

echo "$$" > "$PID_FILE"
echo "[watchdog] $(date -u +%Y-%m-%dT%H:%M:%SZ) Watchdog started (pid=$$, host=${HOST}, port=${PORT})" >>"$LOG_FILE"

cd "$REPO_ROOT"

while [[ "$STOPPING" -eq 0 ]]; do
  echo "[watchdog] $(date -u +%Y-%m-%dT%H:%M:%SZ) Launching bridge..." >>"$LOG_FILE"
  bun run --cwd bridge start >>"$LOG_FILE" 2>&1 &
  CHILD_PID=$!

  set +e
  wait "$CHILD_PID"
  EXIT_CODE=$?
  set -e
  CHILD_PID=""

  if [[ "$STOPPING" -eq 1 ]]; then
    break
  fi

  echo "[watchdog] $(date -u +%Y-%m-%dT%H:%M:%SZ) Bridge exited unexpectedly (code=${EXIT_CODE}); restarting in ${RESTART_DELAY_SEC}s..." >>"$LOG_FILE"
  sleep "$RESTART_DELAY_SEC"
done

rm -f "$PID_FILE"
