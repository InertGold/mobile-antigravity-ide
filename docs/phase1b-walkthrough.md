# Phase 1B Walkthrough — Dev Server & Process Manager, Smart Preview + Error-to-Chat, Visual Config Editor & `agy usage` Hardening

**Status:** **PASS**
**Date:** 2026-12-29
**Scope:** Phase 1B only (verified locally against `agy-gate1` on `http://localhost:8787`; GitHub Codespace kept stopped)

---

## 1. Pass / Fail Matrix

| Check | Result | Evidence |
| :--- | :---: | :--- |
| TypeScript check (`bridge/` & `app/`) | PASS | `bun run --cwd bridge typecheck` and `bun run --cwd app typecheck` exit `0` |
| Production build (`app/dist`) & bundle budget | PASS | `vite build` built in `2.14s`; initial payload **`217.42 kB` gzipped** (`32.58 kB` under `< 250 kB` target); `ProcessSheet` (`4.05 kB` gz) & `ConfigSheet` (`6.12 kB` gz) lazy-loaded |
| `agy usage` timeout (`25s`) & stale-cache fallback (`test-phase1b.ts`) | PASS | Default timeout increased `15s → 25s` with detached process-group kill on timeout; returns `200 OK` cached snapshot with `stale: true` on exit-`1` failure and timeout instead of `502` |
| Live `GET /api/usage` on `agy-gate1` | PASS | Live quota pill settled cleanly at `33/93` → `29/92` (previously timed out at `15s`; `test:security` recorded live fetch latency `10.8s`) |
| Process Manager & port auto-detection (`test-phase1b.ts`) | PASS | Detected `package.json` scripts & `Vite`/`Bun` stack hints; spawned detached Bun HTTP server, detected `:18421`, read live `/proc/<pid>/status` (`VmRSS` > `0`), captured stdout/stderr ring buffer, streamed SSE log events |
| Process-group reaping & concurrency cap (`test-phase1b.ts`) | PASS | Stopped Bun server and forked shell child tree (`sleep 30 &`) with zero living orphan PIDs/PGIDs (zombie-aware check handles PID 1 `sleep infinity`); enforced max `3` concurrent running processes (`429 MAX_PROCESSES_REACHED`) |
| `.env` API allowlist, comment preservation & `0600` (`test-phase1b.ts`) | PASS | Rejected `../.env`, `.env.production`, `sub/.env`, `/etc/passwd`, and symlinked `.env.local` (`403`); preserved comments & inline notes on write; enforced file mode `0600`; detected `gitignored` status accurately |
| Agent Rules API CRUD & traversal rejection (`test-phase1b.ts`) | PASS | Created/listed/deleted `AGENTS.md` and `.agent/rules/style.md`; rejected `../AGENTS.md`, nested subdirs, non-`.md`, and `README.md` |
| MCP Config API schema validation & atomic write (`test-phase1b.ts`) | PASS | Verified exact `agy 1.6.4` path `~/.gemini/config/mcp_config.json`; handled missing/0-byte file; rejected dual `command`+`serverUrl` & unknown keys (`400`); wrote atomically with mode `0600` |
| Backend Phase 1B suite total (`bridge/scripts/test-phase1b.ts`) | PASS | **`13 / 13` checks passed** |
| Backend Phase 1A regression (`bridge/scripts/test-phase1a.ts`) | PASS | **`17 / 17` checks passed** |
| Browser Subagent (`390x844`): Header fit (idle & running) | PASS | Zero horizontal overflow (`390.4px` DPI-rounded width); all 6 controls (`project-selector`, `git-badge-btn`, `processes-pill`, `config-btn`, `quota-pill`, `ws-status-pill`) fit on 1 row (`top=10..38`) in both idle and expanded `1 · 23M` states |
| Browser Subagent (`390x844`): Processes & Error-to-Chat | PASS | Started `dev` script (`PID 3593`, `23.2 MiB`), detected `:18517`, streamed live logs + `SAMPLE_ERR`, tapped **Send Errors to Antigravity**, switched to Chat with `Logs: dev` context chip attached, stopped process cleanly (`stopped (143)`, pill reset) |
| Browser Subagent (`390x844`): Smart Preview | PASS | Auto-listed live green `:18517` chip; mapped to `http://localhost:18517`; showed **Open in New Tab** (`href="http://localhost:18517"`), **Logs / Send Errors**, and localhost port-forwarding hint |
| Browser Subagent (`390x844`): Config Sheet & reload persistence | PASS | Verified amber `.env` gitignore warning, masked `DEMO_VAR=123` (`type="password"` → eye toggle `"text"` → re-masked), saved `.env` and `AGENTS.md`, inspected `~/.gemini/config/mcp_config.json` + Raw JSON toggle; persisted across reload |
| Browser Subagent (`390x844`): Overlay over Preview iframe fix | PASS | Unmounting the `<iframe>` while any modal sheet is open (`iframeCountWhileOpen: 0`) eliminated Chromium OOPIF error-surface bleed; `ConfigSheet` `.env` tab rendered 100% unoccluded over Preview |
| Cleanup check inside `agy-gate1` | PASS | Removed temporary `phase1b-ui-test` project and `/tmp/setup-phase1b-ui.sh`; verified `NO_ORPHAN_DEV_SERVERS`, zero running processes (`proc_my7vnnqv_92ae02` in-memory record is `stopped`, `exitCode: 143`, `0 MiB` RSS), and `~/.gemini/config/mcp_config.json` clean (`{"mcpServers":{}}`) |

> Note on `bridge/scripts/test-api-security.ts`: `13 / 14` passed; the single failure is the legacy Phase 0B check expecting placeholder HTML on `GET /`, which now correctly serves the built React SPA (`app/dist/index.html`).

---

## 2. Verified `agy 1.6.4` MCP Config Path & Schema

Inspected directly inside `agy-gate1` via `agy mcp --help`, `agy mcp add`, `agy mcp disable`, and `agy mcp remove`:

- **Verified Path:** `~/.gemini/config/mcp_config.json` (NOT `~/.gemini/antigravity/mcp_config.json`; that directory does not exist in `agy 1.6.4`).
- **Permissions:** Written with mode **`0600`** (`-rw-------`), matching `agy mcp` CLI behavior.
- **Empty Initial State:** Fresh `agy 1.6.4` creates a `0`-byte `mcp_config.json` (handled cleanly as `{"mcpServers":{}}`).
- **Verified JSON Schema:**
  ```json
  {
    "mcpServers": {
      "probe-stdio": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
        "env": { "FOO": "bar" },
        "disabled": false
      },
      "probe-http": {
        "serverUrl": "https://example.com/mcp",
        "headers": { "X-Test": "1" },
        "disabled": false
      }
    }
  }
  ```
  - HTTP transport uses **`serverUrl`** (not `url`).
  - Zod enforces strict fields (`command` XOR `serverUrl`, valid `http://`/`https://` URL, optional `args`, `env`, `headers`, `disabled`).

---

## 3. Process Reaping & Orphan Prevention Results

- Spawning uses `Bun.spawn(..., { detached: true })` so every managed process leads its own POSIX process group (`pgid === proc.pid`).
- `stop()` sends `SIGTERM` to `-pgid`, waits up to `3s`, and falls back to `SIGKILL` if any non-zombie member remains.
- **Container PID 1 insight:** Inside Docker where PID 1 is `sleep infinity`, killed grandchildren remain in `/proc` as `State: Z (zombie)` with `process.kill(-pgid, 0) === 0`. `isProcessGroupAlive()` parses `/proc/<pid>/stat` to ignore `Z`/`X` states, making `stop()` fast and accurate without false timeouts.
- Live memory sums `VmRSS` from `/proc/<pid>/status` across all PIDs sharing `pgrp === leaderPid`.
- Bridge `SIGINT`/`SIGTERM` shutdown calls `await processes.shutdown()` before exiting.

---

## 4. Production Bundle Sizes (`vite build` + `app/dist`)

Built inside `agy-gate1` with Vite `v6.4.6` (`bun 1.5.0`):

### Initial Page Load

| Asset | Raw Size | Gzip Size |
| :--- | ---: | ---: |
| `index.html` | `1.23 kB` | `0.57 kB` |
| `assets/index-DXY-MGOa.css` | `44.20 kB` | `7.85 kB` |
| `assets/index-CfbjjOva.js` | `333.32 kB` | `97.30 kB` |
| `assets/cm-7MVxV0zA.js` | `306.17 kB` | `99.73 kB` |
| `assets/merge-BXulotKz.js` | `20.27 kB` | `7.61 kB` |
| `assets/react-DHz4kLit.js` | `12.46 kB` | `4.36 kB` |
| **Initial JS Total** | **`672.22 kB`** | **`209.00 kB`** |
| **Initial Load Total (JS + CSS + HTML)** | **`717.65 kB`** | **`217.42 kB`** |

### Lazy-Loaded Chunks (Phase 1B Sheets + CodeMirror Languages)

| Chunk | Raw Size | Gzip Size |
| :--- | ---: | ---: |
| `assets/ProcessSheet-D2EEV_4S.js` | `12.31 kB` | `4.05 kB` |
| `assets/ConfigSheet-A8tEtDVY.js` | `24.66 kB` | `6.12 kB` |
| `assets/dist-BjMUd5-4.js` | `2.42 kB` | `1.50 kB` |
| `assets/index-DiR67Puc.js` | `8.36 kB` | `3.61 kB` |
| `assets/index-DVJkbdsy.js` | `27.07 kB` | `8.97 kB` |
| `assets/dist-GN6jtv6n.js` | `28.25 kB` | `12.43 kB` |
| `assets/dist-BxYtJkaw.js` | `28.85 kB` | `11.64 kB` |
| `assets/dist-DWDlNAjb.js` | `44.60 kB` | `18.35 kB` |
| `assets/dist-BkLVVmyH.js` | `45.60 kB` | `15.77 kB` |
| `assets/dist-g7wPHqQB.js` | `87.10 kB` | `33.54 kB` |
| **Lazy Total** | **`309.22 kB`** | **`115.98 kB`** |
| **All `app/dist` Combined** | **`1,026.87 kB`** | **`333.40 kB`** |

---

## 5. Browser Subagent Evidence

- Target URL: `http://localhost:8787` (host-verified origin; `0` blocked origins)
- Console errors: `0` | Page errors: `0` | CORS errors: `0`
- Only expected network warnings: `http://localhost:18517/` (`net::ERR_CONNECTION_REFUSED`, unpublished container port), SSE abort on sheet close, and `/api/health` abort during reload.
- Host-verified screenshots:
  - Rules tab (`390x844`): `C:/Users/ojas0/.gemini/antigravity/brain/fc6bdc0e-593c-4868-a240-1074db815ad5/browser_evidence/e2574a6f-639c-4868-a240-1074db815ad5/final_step_32.png`
  - Smart Preview tab (`390x844`): `C:/Users/ojas0/.gemini/antigravity/brain/fc6bdc0e-593c-4868-a240-1074db815ad5/browser_evidence/e2574a6f-639c-4868-a240-1074db815ad5/final_step_43.png`
  - `.env` ConfigSheet over Preview after OOPIF unmount fix (`390x844`): `C:/Users/ojas0/.gemini/antigravity/brain/fc6bdc0e-593c-4868-a240-1074db815ad5/browser_evidence/e2574a6f-639c-4868-a240-1074db815ad5/final_step_51.png`

---

## 6. Files Created / Updated in Phase 1B

### Backend (`bridge/`)
- [bridge/src/cli/agy-cli.ts](file:///c:/MobileAntigravityIDE/bridge/src/cli/agy-cli.ts) — `25s` timeout default, detached process-group timeout kill, stale-cache fallback (`stale: true`, `200 OK`)
- [bridge/src/config.ts](file:///c:/MobileAntigravityIDE/bridge/src/config.ts) — Added `maxRunningProcesses` (`3`) and `mcpConfigPath` (`~/.gemini/config/mcp_config.json`)
- [bridge/src/types.ts](file:///c:/MobileAntigravityIDE/bridge/src/types.ts) — Added `stale`/`staleReason`, Process Manager schemas/types, and `.env`/Rules/MCP Zod schemas & types
- [bridge/src/runtime/process-manager.ts](file:///c:/MobileAntigravityIDE/bridge/src/runtime/process-manager.ts) — Detached process-group manager, stack/script detection, `/proc` RSS sum, zombie-aware group reaping, bounded 500-line ring buffer, SSE pub/sub, port auto-detection
- [bridge/src/config/manager.ts](file:///c:/MobileAntigravityIDE/bridge/src/config/manager.ts) — Strict `.env` allowlist + comment-preserving writer (`0600`) + gitignore check; `AGENTS.md` / `.agent/rules/*.md` CRUD; atomic `0600` MCP config manager
- [bridge/src/server.ts](file:///c:/MobileAntigravityIDE/bridge/src/server.ts) — Added `/api/processes/*` (including SSE `/logs/stream`) and `/api/config/{env,rules,mcp}` routes
- [bridge/src/index.ts](file:///c:/MobileAntigravityIDE/bridge/src/index.ts) — Wired `ProcessManager` + `ConfigManager` and added `processes.shutdown()` on `SIGINT`/`SIGTERM`
- [bridge/scripts/test-phase1b.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/test-phase1b.ts) — 13-check Phase 1B automated backend verification suite

### Frontend (`app/`)
- [app/src/types.ts](file:///c:/MobileAntigravityIDE/app/src/types.ts) — Added Process, Config, `stale` usage, and `process_error` context chip types
- [app/src/lib/api.ts](file:///c:/MobileAntigravityIDE/app/src/lib/api.ts) — Added client helpers for Processes and Config REST APIs
- [app/src/store/useIdeStore.ts](file:///c:/MobileAntigravityIDE/app/src/store/useIdeStore.ts) — Added process list, sheet controls, preview port routing, and error-log prompt formatting
- [app/src/components/TopBar.tsx](file:///c:/MobileAntigravityIDE/app/src/components/TopBar.tsx) — Compact 6-item `390px` header with Processes pill (`1 · 23M` when running), Config gear button, and stale-cache indicator in quota popover
- [app/src/components/ChatTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/ChatTab.tsx) — Styled `process_error` context chip with terminal icon
- [app/src/components/DiffsPreviewTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/DiffsPreviewTab.tsx) — Live detected port chips, Codespaces/localhost URL builder, **Open in New Tab**, **Logs / Send Errors** trigger, and OOPIF unmount when sheets are open
- [app/src/components/ProcessSheet.tsx](file:///c:/MobileAntigravityIDE/app/src/components/ProcessSheet.tsx) — Lazy-loaded bottom sheet with quick-start scripts, custom command runner, RSS/PID/port cards, Restart/Stop, SSE live logs, and **Send Errors to Antigravity**
- [app/src/components/ConfigSheet.tsx](file:///c:/MobileAntigravityIDE/app/src/components/ConfigSheet.tsx) — Lazy-loaded 3-tab bottom sheet (`.env` with masked values & gitignore warning, `Rules`, `MCP` with visual cards + validated Raw JSON toggle)
- [app/src/App.tsx](file:///c:/MobileAntigravityIDE/app/src/App.tsx) — `React.lazy` + `Suspense` mounting for `ProcessSheet`/`ConfigSheet`, `6s` visible-tab process poll, and `isolate` stacking boundary

### Repo Root & Scripts
- [package.json](file:///c:/MobileAntigravityIDE/package.json), [bridge/package.json](file:///c:/MobileAntigravityIDE/bridge/package.json) — Added `test:phase1b` script
- [docs/phase1b-walkthrough.md](file:///c:/MobileAntigravityIDE/docs/phase1b-walkthrough.md) — This report

---

**Stopped after Phase 1B verification & GitHub push.** Codespace remains stopped.
