# Implementation Plan: Open-Source Mobile IDE for Antigravity (`agy`)

This document translates `PROJECT_BLUEPRINT.md` into concrete technical specifications, data schemas, API contracts, and step-by-step build tasks for **Phase 0 (Validation Spike)** and **Phase 1 (v1 Open-Source MVP)**.

---

## 1. Monorepo & Dependency Specification

Initialize a Bun workspace monorepo with strict TypeScript across both packages so WebSocket and API types are shared without duplication.

### Root `package.json`

* **Workspaces:** `["bridge", "app", "shared"]` (or keep shared types in `bridge/src/types.ts` imported via path alias in `app/`).
* **Root scripts:**
  * `dev`: Runs `bridge` (watch mode on `:8080`) and `app` (Vite dev server on `:5173` proxying `/api` and `/ws` to `:8080`).
  * `build`: Builds `app/dist` via Vite, ready to be served statically by Hono on `:8080`.
  * `test:phase0`: Runs the automated ACP smoke test and WebSocket reconnect replay test.

### `bridge/` Dependencies

* **Runtime:** `bun` (v1.2+)
* **Core:** `hono`, `@agentclientprotocol/sdk` (stable v1 entrypoint)
* **Built-in (zero-install):** `bun:sqlite`, `Bun.spawn`, native WebSocket (`hono/bun`)
* **Utilities:** `zod` (request validation)

### `app/` Dependencies

* **Core:** `react` (19), `react-dom` (19), `vite`, `@vitejs/plugin-react`
* **Styling:** `tailwindcss` (v4), `@tailwindcss/vite`, `lucide-react` (tree-shaken icons)
* **Editor & Diffs:** `codemirror`, `@codemirror/view`, `@codemirror/state`, `@codemirror/merge`, `@codemirror/lang-javascript`, `@codemirror/lang-python`, `@codemirror/lang-json`, `@codemirror/lang-markdown`, `@codemirror/theme-one-dark`
* **State & Offline Cache:** `zustand`, `idb-keyval`
* **Markdown / Artifacts:** `react-markdown`, `remark-gfm`

---

## 2. Container & Devbox Infrastructure

### A. `Dockerfile` (Pre-Baked Image for `ghcr.io`)

Base on `debian:bookworm-slim` to minimize disk footprint against GitHub's 15 GB storage cap.

1. Install minimal system packages: `git`, `curl`, `ca-certificates`, `unzip`, `procps`, `openssh-client`.
2. Install **Bun** globally (`/usr/local/bin/bun`).
3. Install **Antigravity CLI (`agy`)** and verify `agy --version` and `agy acp --help`.
4. Create workspace root `/workspace/projects` and persistent config dir `/root/.gemini` (or `$HOME/.gemini` for non-root `vscode` user).
5. Copy `bridge/` and built `app/dist`, run `bun install --production`.
6. Expose port `8080` (single-origin Hono server).
7. Default entrypoint: `bun run bridge/src/index.ts`.

### B. `.devcontainer/devcontainer.json`

* **`image`:** Points to the pre-built `ghcr.io/<owner>/mobile-agy-ide:latest` image (eliminating 3–5 minute cold builds).
* **`forwardPorts`:** `[8080, 5173, 3000, 8000]`
  * `8080`: Label `"Antigravity Mobile IDE"`, `onAutoForward: "silent"`.
  * `5173, 3000, 8000`: Label `"Live Preview"`, `onAutoForward: "silent"`.
* **`postAttachCommand`:** Starts the bridge server in the background if not already running (`pgrep -f "bridge/src/index.ts" || nohup bun run /opt/ide/bridge/src/index.ts > /tmp/bridge.log 2>&1 &`).
* **`hostRequirements`:** `{ "cpus": 2, "memory": "8gb", "storage": "32gb" }` (aligns with free-tier 2-core Codespaces).

---

## 3. Backend Bridge Specification (`bridge/`)

### A. Single-Origin Server (`bridge/src/index.ts`)

Hono serves everything from port `8080` to avoid cross-origin cookie/CORS issues on GitHub Codespaces:

* `/api/*` → REST API routes
* `/ws` → WebSocket endpoint for ACP streaming & replay
* `/*` → Static files from `app/dist` with SPA fallback to `index.html`

### B. SQLite Schema (`bridge/src/db/schema.ts`)

Stored at `~/.mobile-agy-ide/state.db` using `bun:sqlite` with WAL mode (`PRAGMA journal_mode = WAL;`).

```sql
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_opened_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  acp_session_id TEXT,
  status TEXT NOT NULL DEFAULT 'idle', -- idle | running | awaiting_approval | error
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id)
);

CREATE TABLE IF NOT EXISTS events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  type TEXT NOT NULL, -- chunk | tool_call | approval_request | artifact_update | status | error
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE INDEX IF NOT EXISTS idx_events_session_seq ON events(session_id, event_id);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  git_ref TEXT NOT NULL, -- e.g. refs/agy-checkpoints/<timestamp>
  prompt_preview TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
```

### C. ACP Adapter (`bridge/src/acp/manager.ts`)

Encapsulates all `agy` CLI interactions behind a clean interface so future CLI updates or multi-agent adapters (`claude-agent-acp`, `codex-acp`) only touch this module.

1. **Auth Check (`GET /api/auth/status`):**
   * Checks if `~/.gemini/` contains valid `agy` credentials.
   * If unauthenticated, `POST /api/auth/login` spawns `agy acp --login` (or `agy login --no-browser`), captures the printed Google OAuth URL from stdout, and returns `{ authUrl }` to the mobile UI.
   * `POST /api/auth/callback` writes the user's pasted authorization code to the process's `stdin` and confirms login success.
2. **Process & Session Lifecycle:**
   * Spawns `agy acp` via `Bun.spawn` with `cwd` set to the active project path.
   * Connects `@agentclientprotocol/sdk` client over `stdin`/`stdout`.
   * Executes `initialize` → `session/new` (or resumes existing `acp_session_id`).
3. **Event Persistence & Broadcast:**
   * Every incoming ACP notification (text chunks, tool calls, permission requests) is immediately inserted into the `events` table, assigned an `event_id`, and broadcast to all connected WebSocket clients for that `session_id`.
4. **Active-Turn Keepalive:**
   * While `session.status === 'running'`, emit a lightweight heartbeat ping every 60 seconds to prevent Codespaces idle hibernation mid-build. Immediately clear the interval when status returns to `idle` or `awaiting_approval`.

### D. Shadow-Git Checkpoint Engine (`bridge/src/git/checkpoints.ts`)

Provides guaranteed one-tap rewind without polluting the user's visible commit history:

* **Before every `session/prompt`:**
  1. Ensure the project folder is a Git repo (`git init` if not).
  2. Create a temporary index (`GIT_INDEX_FILE=/tmp/agy-idx-<id>`) and stage all tracked + untracked (non-ignored) files (`git add -A`).
  3. Write tree (`git write-tree`) and create a dangling commit (`git commit-tree <tree> -m "checkpoint: <prompt>"`).
  4. Store the commit SHA under a hidden ref: `git update-ref refs/agy-checkpoints/<id> <sha>`.
  5. Record metadata in the `checkpoints` SQLite table.
* **On One-Tap Rewind (`POST /api/checkpoints/:id/restore`):**
  1. Clean untracked files created after the checkpoint and restore the working tree from `refs/agy-checkpoints/<id>` (`git read-tree --reset -u <sha>`).
  2. Emit a `status` event so the mobile editor refreshes open files.

### E. REST API Contract (`bridge/src/routes/`)

| Endpoint | Method | Purpose |
| :--- | :--- | :--- |
| `/api/health` | `GET` | Returns bridge uptime, memory usage (`process.memoryUsage()`), and `agy` auth status |
| `/api/projects` | `GET / POST` | List projects in `/workspace/projects` or create a new project (`mkdir` + `git init` in `<2s`) |
| `/api/files/tree?projectId=...` | `GET` | Returns lightweight nested file tree (excluding `node_modules`, `.git`, `dist`) |
| `/api/files/content?projectId=...&path=...` | `GET / PUT` | Read or save UTF-8 file contents |
| `/api/git/status?projectId=...` | `GET` | Returns branch name, staged/unstaged/untracked files, and raw diffs |
| `/api/git/commit` | `POST` | Stages selected files and creates a commit (`{ projectId, message, files }`) |
| `/api/git/push` | `POST` | Pushes current branch to remote (`git push`) |
| `/api/checkpoints?projectId=...` | `GET` | Lists recent shadow-Git checkpoints |
| `/api/checkpoints/:id/restore` | `POST` | Executes one-tap rewind to the selected checkpoint |
| `/api/config/files?projectId=...` | `GET / PUT` | Reads/writes `.env`, MCP JSON, and agent rules/skills files |
| `/api/processes` | `GET / DELETE` | Lists active child dev servers (ports `5173`, `3000`, `8000`) and allows 1-tap `SIGTERM`/`SIGKILL` |

### F. WebSocket Replay Protocol (`/ws`)

* **Connection URL:** `wss://<host>/ws?sessionId=<id>&lastEventId=<N>`
* **On Connect:**
  1. Server queries `SELECT * FROM events WHERE session_id = ? AND event_id > ? ORDER BY event_id ASC`.
  2. Server streams all missed events in order, followed by `{ type: "replay_complete", latestEventId }`.
  3. Server subscribes the socket to live events for `sessionId`.
* **Client → Server Messages:**
  * `{ type: "prompt", text: string, context?: { filePath: string, startLine: number, endLine: number, snippet: string } }`
  * `{ type: "approval_response", requestId: string, decision: "allow_once" | "allow_always" | "deny" }`
  * `{ type: "cancel" }`

---

## 4. Frontend Mobile IDE Specification (`app/`)

### A. Layout & Navigation (Thumb-First `390x844`)

* **Top Compact Header (44px):** Project switcher pill, connection status dot (`Connected` / `Reconnecting...` / `Waking Devbox`), and Process/RAM pill.
* **Main Viewport:** Full-height content area with safe-area padding (`env(safe-area-inset-bottom)`).
* **Bottom 3-Tab Bar (56px):**
  1. **Chat:** Agent stream, collapsible tool-call pills, inline Artifacts viewer (Markdown), and sticky bottom **Approve / Deny / Rewind** bar when an approval is pending.
  2. **Code:** Collapsible slide-over file tree + CodeMirror 6 editor.
  3. **Review & Preview:** Segmented toggle between **Diffs/Git** (`@codemirror/merge` `unifiedMergeView` + Commit/Push) and **Live Preview** (iframe pointing to Codespaces' forwarded port subdomain).

### B. CodeMirror 6 Mobile Ergonomics (`app/src/components/CodeEditor.tsx`)

* **IME & Keyboard Hardening:**
  * Set `EditorView.contentAttributes.of({ autocorrect: "off", autocapitalize: "off", spellcheck: "false" })`.
* **Sticky Symbol Bar:** Positioned directly above the mobile virtual keyboard (using `visualViewport` resize listener) with one-tap keys: `Tab`, `{`, `}`, `(`, `)`, `[`, `]`, `=>`, `/`, `;`, `"`, `'`.
* **"Highlight → Ask Antigravity":**
  * Listen to `EditorView.updateListener` for non-empty selection ranges.
  * Render a floating pill (`Ask Antigravity (L12–L18)`).
  * Tapping switches to the **Chat** tab with a removable context chip attached to the prompt input.

### C. Live Preview & One-Tap Error Capture

* **URL Resolution:** Derives the preview URL automatically from `window.location.hostname` when running on Codespaces (replacing `-8080.` with `-5173.` or user-selected port) so HMR and root-relative assets work natively.
* **Injected Error Capture Snippet (\~20 lines):**
  * Provide a lightweight dev helper script (`/api/preview-agent.js`) that projects can include (or that the bridge injects when starting Vite/Node dev servers) to catch `window.onerror`, `unhandledrejection`, and non-2xx `fetch` responses and send them via `window.parent.postMessage({ type: "PREVIEW_ERROR", payload })`.
  * The Preview tab displays a red error counter badge; tapping **"Fix with Antigravity"** attaches the stack trace + route directly into a new agent prompt.

### D. Offline & Cold-Start Resilience (`app/src/store/cache.ts`)

* On every successful file tree or file content fetch, persist to IndexedDB via `idb-keyval` keyed by `projectId`.
* On app open, immediately hydrate UI from IndexedDB so the user can browse files and type a prompt while the Devbox wakes up; queue the prompt and flush automatically on WebSocket `open`.

---

## 5. Phase 0: Automated Validation Suite

Before building full Phase 1 features, execute and pass all four automated verification gates:

1. **Gate 1 — Container & `agy acp` Smoke Test (`bridge/tests/acp-smoke.test.ts`):**
   * Build `Dockerfile` locally via Docker Desktop and verify idle RAM (`docker stats --no-stream`) is `< 150 MB`.
   * Complete one-time `agy acp --login`.
   * Run automated TypeScript test spawning `agy acp` via `@agentclientprotocol/sdk`, asserting:
     * `initialize` succeeds.
     * `session/new` returns a valid `sessionId`.
     * `session/prompt` streams at least 1 text chunk and completes cleanly.
     * Tool-approval event is received and responds cleanly to `allow_once`.
2. **Gate 2 — WebSocket Reconnect Replay Test (`bridge/tests/ws-replay.test.ts`):**
   * Start Hono bridge, connect WebSocket client, trigger a mock/live multi-chunk stream.
   * Force-close socket after `event_id = 3` while server emits events `4..10`.
   * Reconnect with `?lastEventId=3` and assert client receives exact sequence `4..10` with zero duplicates and zero gaps.
3. **Gate 3 — Browser Subagent Mobile Verification (`390x844`):**
   * Open `http://localhost:8080` in Antigravity's Browser Subagent at `390x844` viewport.
   * Assert zero console errors and zero CORS/network failures.
   * Verify sending a prompt, editing a file in CodeMirror 6, and viewing an inline `@codemirror/merge` diff.
   * Record total gzipped frontend bundle size from `vite build` output (target `< 250 KB` gzipped).
4. **Gate 4 — Live Codespaces & Real Phone Check:**
   * Push spike to a private GitHub test repo, run `gh codespace create -m basicLinux32gb`.
   * Open `https://<name>-8080.app.github.dev` on a real Android phone.
   * Verify: Android keyboard typing in CodeMirror, screen-lock mid-prompt → unlock event replay, and active-turn keepalive behavior.

---

## 6. Phase 1 Shipping & Open-Source Release Checklist

* \[ \] **GitHub Actions CI (`.github/workflows/publish-image.yml`):** Automatically builds and pushes the pre-baked Debian Slim + Bun + `agy` image to `ghcr.io` on every release tag.
* \[ \] **One-Click Onboarding:** Add **"Open in GitHub Codespaces"** badge to `README.md` pointing to the template repo.
* \[ \] **Zero-PC Launcher (Optional Polish):** Host a tiny static landing page on GitHub Pages + a 20-line open-source Cloudflare Worker for fine-grained GitHub App OAuth code exchange, allowing phone-only users to tap **"Sign in with GitHub → Boot My Devbox"** without manually opening GitHub's desktop web UI.
* \[ \] **Documentation:** Include clear instructions on GitHub's free 120 core-hours / 15 GB storage limits, auto-sleep defaults, and how to archive old projects to stay at `$0/month`.