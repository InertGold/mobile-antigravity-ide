#!/usr/bin/env bash
set -euo pipefail

# Ensure agy and bun resolve even in minimal non-interactive shells
export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-8787}"
export PROJECTS_ROOT="${PROJECTS_ROOT:-$HOME/projects}"

LOG_FILE="${AGY_BRIDGE_LOG:-/tmp/agy-bridge.log}"
PID_FILE="${AGY_BRIDGE_PID:-/tmp/agy-bridge.pid}"
HEALTH_URL="http://127.0.0.1:${PORT}/api/health"

mkdir -p "$PROJECTS_ROOT" "$HOME/.gemini/antigravity-cli"

if curl -sf --max-time 2 "$HEALTH_URL" >/dev/null 2>&1; then
  echo "[start-devbox] Bridge already healthy on ${HEALTH_URL}; skipping start."
  exit 0
fi

# Clean up stale PID file if watchdog process is no longer alive
WATCHDOG_RUNNING=0
if [[ -f "$PID_FILE" ]]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [[ -n "$OLD_PID" ]] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "[start-devbox] Watchdog process ${OLD_PID} is running; waiting for health..."
    WATCHDOG_RUNNING=1
  else
    rm -f "$PID_FILE"
  fi
fi

# Ensure dependencies and frontend bundle exist before launching
if [[ ! -d "$REPO_ROOT/node_modules" ]]; then
  echo "[start-devbox] node_modules missing; running bun install..." >>"$LOG_FILE"
  (cd "$REPO_ROOT" && bun install >>"$LOG_FILE" 2>&1)
fi

if [[ ! -f "$REPO_ROOT/app/dist/index.html" ]]; then
  echo "[start-devbox] app/dist missing; building frontend..." >>"$LOG_FILE"
  (cd "$REPO_ROOT" && bun run --cwd app build >>"$LOG_FILE" 2>&1)
fi

if [[ "$WATCHDOG_RUNNING" -eq 0 ]]; then
  echo "[start-devbox] $(date -u +%Y-%m-%dT%H:%M:%SZ) Starting bridge watchdog on ${HOST}:${PORT} (repo=${REPO_ROOT})" >>"$LOG_FILE"
  cd "$REPO_ROOT"
  if command -v setsid >/dev/null 2>&1; then
    setsid bash "$SCRIPT_DIR/watchdog-bridge.sh" </dev/null >>"$LOG_FILE" 2>&1 &
  else
    nohup bash "$SCRIPT_DIR/watchdog-bridge.sh" </dev/null >>"$LOG_FILE" 2>&1 &
  fi
  BRIDGE_PID=$!
  echo "$BRIDGE_PID" > "$PID_FILE"
  disown "$BRIDGE_PID" 2>/dev/null || true
fi

# Wait up to 15 seconds for /api/health to respond 200
for _ in $(seq 1 30); do
  if curl -sf --max-time 2 "$HEALTH_URL" >/dev/null 2>&1; then
    echo "[start-devbox] Bridge is healthy at ${HEALTH_URL} (pid=$(cat "$PID_FILE" 2>/dev/null || echo unknown))."
    exit 0
  fi
  sleep 0.5
done

echo "[start-devbox] ERROR: Bridge did not become healthy within 15s. Recent logs:" >&2
tail -n 40 "$LOG_FILE" >&2 || true
exit 1
