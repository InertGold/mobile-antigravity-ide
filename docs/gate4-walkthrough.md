# Gate 4 Walkthrough — Real GitHub Codespaces Deployment, Auto-Start on Wake, Persistence & Real Phone Test

**Status:** **PASS**
**Date:** 2026-12-29
**Scope:** Phase 0D — Gate 4 only (no Phase 1 features implemented)

> Gate 4 pushes the clean Gate 1–3 baseline to a **private** GitHub repository (`InertGold/mobile-antigravity-ide`), provisions a real 2-core GitHub Codespace (`basicLinux32gb`), verifies `postStartCommand` auto-starts the same-origin Hono bridge on private port `8787`, confirms headless Google OAuth (`agy login --no-browser`) works from a Codespaces Azure IP, passes every real Android phone check (same-origin WS, IME typing, lock-screen event replay, PWA install), and verifies auth + project + bridge auto-restart persistence across a full stop → wake cycle.

---

## 1. Environment & Provisioned Resources

| Item | Value |
| :--- | :--- |
| Private GitHub Repository | `InertGold/mobile-antigravity-ide` (`visibility: PRIVATE`, branch `main`) |
| Initial Baseline Commit | `c4a43b8` (`chore: Gate 1-3 baseline + Codespaces devcontainer & auto-start bridge`) |
| Codespace Name | `agy-mobile-gate4-q79r596r9gjpf9qpw` (display name: `agy-mobile-gate4`) |
| Machine Spec | `basicLinux32gb` (2 cores, 8 GB RAM, 32 GB disk) |
| Idle Timeout | `15m` (`--idle-timeout 15m`) |
| Remote User | `vscode` (`uid=1000`, `gid=1000`) |
| Forwarded Port | `8787` (`Antigravity Mobile IDE`, **`private`**, `onAutoForward: "silent"`) |
| Private URL | `https://agy-mobile-gate4-q79r596r9gjpf9qpw-8787.app.github.dev` |
| Final Codespace State | Stopped via `gh codespace stop -c agy-mobile-gate4-q79r596r9gjpf9qpw` (`ShuttingDown` verified at `22:15:28Z`) |

---

## 2. Pass / Fail Matrix

| Check | Result | Evidence |
| :--- | :---: | :--- |
| `.gitignore` excludes secrets, DBs, `node_modules`, `app/dist`, raw logs | PASS | Verified via `git status --short` (50 clean files staged; zero `node_modules`, `app/dist`, `*.db*`, `.env`, `.gemini`, or logs) |
| Private repo created & pushed | PASS | `gh repo view InertGold/mobile-antigravity-ide` confirmed `visibility: "PRIVATE"` on `main` |
| 2-core Codespace cold create (`basicLinux32gb`) | PASS | Provisioned in **`150.89s` (2m 31s)**; became `Available` |
| Non-interactive SSH tools on default `PATH` | PASS | `PATH=/home/vscode/.local/bin:/usr/local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`; `bun 1.5.0`, `git 2.39.5`, `agy 1.6.4` |
| `postStartCommand` auto-start on boot | PASS | `/tmp/agy-bridge.log` logged `[start-devbox] 2026-12-28T21:48:05Z Starting bridge on 0.0.0.0:8787`; `GET /api/health` → `200`, `GET /` → `200 text/html; charset=utf-8` serving `app/dist/index.html` |
| Private port forwarding (`8787`) | PASS | `gh codespace ports` confirmed `Antigravity Mobile IDE \| 8787 \| private \| https://agy-mobile-gate4-q79r596r9gjpf9qpw-8787.app.github.dev` (retained after wake) |
| Azure IP Google OAuth (`agy login --no-browser`) | PASS | Completed cleanly over `gh codespace ssh` from Codespaces Azure IP |
| Real Phone — Header, Quota & Same-Origin WS | PASS | Quota pill (`64% / 100%`) and WS pill (`Connected`) worked over GitHub cookie-authenticated private URL |
| Real Phone — Project, Chat, Permissions & Diffs | PASS | Created `my-nobile-app`, streamed responses, handled live `run_command` + `write_file` Permission Cards, viewed `@codemirror/merge` diffs |
| Real Phone — Lock-Screen Disconnect (20s) & Replay | PASS | Full 5-line response completed cleanly after unlock with zero duplicates |
| Real Phone — CodeMirror 6 Android IME Typing & Save | PASS | Zero autocorrect interference; syntax highlighting, dirty dot, and Save worked |
| Real Phone — PWA Installability | PASS | Chrome displayed `"Install and create shortcut"` menu option |
| Stop → Wake Persistence: `agy login --status` | PASS | Returned exit code `0` (`authenticated: true` in `/api/health`) after full `Shutdown` → wake |
| Stop → Wake Persistence: Bridge Auto-Restart | PASS | `postStartCommand` auto-restarted bridge at `22:13:49Z` (`pid 133`, `44.19 MiB` RSS, `totalSessions: 1`) with zero manual start |
| Stop → Wake Persistence: Project & SQLite Data | PASS | `/home/vscode/projects/my-nobile-app`, `~/.gemini` (`2.0M`), and `~/.mobile-agy-ide` (`780K`) persisted across stop/wake |
| Quota Hygiene (Final Stop) | PASS | Stopped cleanly via `gh codespace stop` immediately after verification |

---

## 3. Timing Metrics

| Operation | Measured Duration | Notes |
| :--- | ---: | :--- |
| Cold Codespace creation (`gh codespace create`) | **`150.89s`** (2m 31s) | Includes custom Debian Slim image build, `sshd` feature, `postCreateCommand` (`bun install && bun run --cwd app build`), and `postStartCommand` |
| Stop → `Shutdown` state | ~`26s` | Confirmed transitioning from `ShuttingDown` → `Shutdown` at `WAIT_13` (2s poll interval) |
| Wake → Bridge healthy (`postStartCommand`) | **~`20s`** | Wake initiated at ~`22:13:29Z`; `[start-devbox]` launched bridge at `22:13:49Z` (`uptimeSeconds: 57` at `22:14:49Z`) |
| Wake SSH connection (1st attempt) | `30.97s` | Hit transient Dev Tunnels connect error (`inc1.rel.tunnels.api.visualstudio.com`); retry completed in `11.9s` |

> **Note:** During `gh codespace create --status`, the CLI printed a transient `vscode@localhost: Permission denied (publickey,password)` polling error while `sshd` finished initializing. `gh codespace ssh` succeeded immediately on the next command.

---

## 4. Disk Footprint & Memory Usage

Measured against GitHub's free **15 GB storage cap** and **8 GB RAM** (`basicLinux32gb`):

| Path / Metric | Cold Boot (Pre-Login) | Post-Login & Post-Wake |
| :--- | ---: | ---: |
| Overlay filesystem `/` (`df -h`) | `1.2G` / `32G` (`4%`) | `1.2G` / `32G` (`4%`) |
| `/workspaces/mobile-antigravity-ide` | `203M` | `203M` |
| `/home/vscode/ide` *(Dockerfile warm-build dir)* | `203M` | — *(unchanged)* |
| `/home/vscode/.local` *(includes `agy`)* | `361M` | — *(unchanged)* |
| `/home/vscode/.bun` | `6.5M` | — *(unchanged)* |
| `/home/vscode/.gemini` | `8.0K` | **`2.0M`** *(persisted)* |
| `/home/vscode/.mobile-agy-ide` (`state.db` + WAL) | `100K` | **`780K`** *(persisted, `totalSessions: 1`)* |
| `/home/vscode/projects` | `4.0K` | **`128K`** *(`my-nobile-app`, persisted)* |
| Bridge Idle RSS (`/api/health`) | `47.64 MiB` (`heap: 5.49 MiB`) | **`44.19 MiB`** (`heap: 5.78 MiB`) |

---

## 5. Wake Verification Evidence (Raw Snapshot)

Verified over `gh codespace ssh -c agy-mobile-gate4-q79r596r9gjpf9qpw -- bash -s` at `2026-12-28T22:14:48Z`:

- `AGY_LOGIN_EXIT=0` (stdout/stderr discarded; no email logged)
- `GET http://127.0.0.1:8787/api/health`:
  ```json
  {
    "ok": true,
    "status": "ok",
    "bridgeVersion": "0.1.0",
    "bunVersion": "1.5.0",
    "uptimeSeconds": 57,
    "memory": {
      "rssBytes": 46333952,
      "rssMiB": 44.19,
      "heapUsedBytes": 6064569,
      "heapTotalBytes": 7665664
    },
    "authenticated": true,
    "activeSessions": 0,
    "runningTurns": 0,
    "totalSessions": 1,
    "timestamp": "2026-12-28T22:14:49.025Z"
  }
  ```
- `/tmp/agy-bridge.log` *(reset on stop/start because `/tmp` is ephemeral, freshly populated by `postStartCommand`)*:
  ```text
  [start-devbox] 2026-12-28T22:13:49Z Starting bridge on 0.0.0.0:8787 (repo=/workspaces/mobile-antigravity-ide)
  $ bun run src/index.ts
  {"event":"bridge_started","url":"http://0.0.0.0:8787","projectsRoot":"/home/vscode/projects","dbPath":"/home/vscode/.mobile-agy-ide/state.db","bunVersion":"1.5.0","pid":133}
  ```
- `/home/vscode/projects`: `my-nobile-app` present (`vscode:vscode`).
- `gh codespace ports`: `8787` remained **`private`**.

---

## 6. Real-Device Phase 1 UI Polish Backlog

Captured directly from real Android Chrome testing during Gate 4:

1. **Idle WS pill state:** Shows `"Offline"` before a chat session is created — should show `"Ready"` when `/api/health` returns `200`.
2. **Code tab symbol bar + Android soft keyboard:** Sticky symbol accessory bar gets hidden/pushed offscreen when the Android soft keyboard opens — add `interactive-widget=resizes-content` in the viewport meta tag and/or anchor via `visualViewport` resize listener.
3. **Chat markdown links & inline code wrapping:** `file:///` markdown links render as raw text instead of clickable Code-tab jump links, and long inline code pills (e.g., `ReferenceError`) split mid-word.
4. **Android Chrome typography & tool-call JSON clipping:** Body font falls back to serif on Android Chrome (set an explicit sans-serif font stack in CSS), and expanded tool-call JSON clips slightly horizontally on narrow viewports.

### Infrastructure / Devbox Optimization Notes for Phase 1

- **Deduplicate `/home/vscode/ide` (saves `203M`):** In the pre-built `ghcr.io` image workflow, avoid keeping a second full `node_modules` + build copy at `/home/vscode/ide` alongside `/workspaces/<repo>` (or serve the pre-built bridge/app directly from `/opt/ide` / symlink cache).
- **Pre-baked `ghcr.io` image:** Cuts cold creation time well below `150.89s` by skipping Debian apt + Bun + `agy` installs during Codespace creation.
- **Persistent bridge log path:** `/tmp/agy-bridge.log` resets on Codespace stop/start (expected); optionally rotate into `~/.mobile-agy-ide/bridge.log` (redacted, size-capped) if crash diagnostics across wakes are desired in Phase 1.

---

## 7. Files Created / Updated in Phase 0D

- [.devcontainer/devcontainer.json](file:///c:/MobileAntigravityIDE/.devcontainer/devcontainer.json) — Removed local Docker Desktop named-volume mounts and `workspaceFolder` override; added `ghcr.io/devcontainers/features/sshd:1`, `remoteEnv`, private `forwardPorts: [8787]`, `postCreateCommand` (`bun install && bun run --cwd app build`), and `postStartCommand` (`bash bridge/scripts/start-devbox.sh`).
- [bridge/scripts/start-devbox.sh](file:///c:/MobileAntigravityIDE/bridge/scripts/start-devbox.sh) — Idempotent detached launcher (`setsid`, LF line endings, executable bit set in Git, `/tmp/agy-bridge.log`, skips if `/api/health` is already `200`).
- [docker/Dockerfile](file:///c:/MobileAntigravityIDE/docker/Dockerfile) — Symlinked `agy` into `/usr/local/bin/agy` and configured `PATH` in `/etc/environment`, `.bashrc`, and `.profile` for non-interactive shells.
- [.gitignore](file:///c:/MobileAntigravityIDE/.gitignore) — Explicitly added `app/dist/` and `acp-server-*.log`.
- [.gitattributes](file:///c:/MobileAntigravityIDE/.gitattributes) — Enforces LF line endings for `*.sh`, `Dockerfile`, and `*.json`.
- [docs/gate4-walkthrough.md](file:///c:/MobileAntigravityIDE/docs/gate4-walkthrough.md) — This report.

---

**Phase 0 (Gates 1–4) is COMPLETE and PASSED.** Stopped strictly after Gate 4 verification. Ready to begin Phase 1 features and UI polish when requested.
