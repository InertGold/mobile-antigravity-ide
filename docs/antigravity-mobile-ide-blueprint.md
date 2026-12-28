# Project Blueprint: Open-Source Mobile IDE for Antigravity (`agy`)

## 1. Executive Summary & Vision

An open-source, lightweight, zero-PC mobile IDE built specifically around Google's Antigravity CLI (`agy`). It enables developers—even those who do not own a laptop or are away from their PC—to build, edit, debug, and deploy full-stack projects directly from their phone.

Rather than competing with the official Play Store Antigravity app on simple "prompt-and-approve" speed, this project delivers **the full mobile IDE layer that the official app intentionally leaves out**: a touch-first code editor, file explorer, Git & checkpoint controls, persistent Linux dev environment, visual MCP/rules/env management, and interactive live preview with error capture.

---

## 2. Competitive Landscape & Positioning

| Solution | Strengths | Gaps / Trade-Offs |
| :--- | :--- | :--- |
| **Official Antigravity Mobile** (Play Store) | Instant launch, Google-managed Remote Agents, lock-screen notifications, diff viewer | No file tree, no code editor, no Git UI, no terminal/DBs, no rules/MCP editor; locked to Android 14+ / iOS 26+ and blocked in EU/UK/CH; Cloud Run deploy requires paid AI Pro/Ultra |
| **AntiGem** (`antigem/antigem`) | Full on-device Termux Linux IDE, offline capable, multi-CLI | Heavy Android-only sideloaded APK, Play Protect warnings, high battery/RAM drain, complex NDK/glibc maintenance |
| **Multigravity** (`GHSaiMo/antigravity-mobile`) | Native Android 8+/iOS 17+ companion, local Go gateway, terminal & Git | Built as a remote companion for an already-online PC/server rather than a zero-PC cloud workspace + touch IDE |
| **Termight / Cosyra** | Zero-PC cloud dev on mobile | Closed-source, paid subscriptions (\$3–\$30/mo), or lacks Antigravity support |
| **Our Project** | **Free, open-source, zero-PC, lightweight PWA**, full touch IDE + persistent Linux Devbox + real `agy` engine | \~30–60s cold wake when a sleeping Codespace starts (mitigated via IndexedDB caching) |

---

## 3. Core Architectural Decisions

### A. One Persistent Personal Devbox (Not One Container Per Project)

Instead of spinning up a separate cloud container for every repo, each user gets **one persistent personal Devbox** (`~/projects/*`) hosted on their own GitHub Codespace.

* **Instant project creation:** New projects take `< 2 seconds` (`mkdir` + `git init`) instead of 1–5 minutes of container provisioning.
* **Sign in once:** Google auth for `agy` (`~/.gemini/`) persists across all projects.
* **Storage efficiency:** Shared `bun`, `pnpm`, `uv`, and `agy` caches drastically reduce disk burn against GitHub's 15 GB-month free cap.
* **Least-privilege GitHub access:** Scoped to a single workspace repo rather than requesting broad permissions to create arbitrary repos.

### B. Zero-PC Cloud Provisioning (\$0 Maintainer Cost)

* **Compute:** Runs on the user's own free personal GitHub Codespaces tier (**120 core-hours/month** = 60 hours on a 2-core / 8 GB RAM machine, **15 GB storage**, hard **\$0 spend limit**, no credit card required).
* **Privacy & Cost:** Every user's code, secrets, and Google OAuth tokens stay inside their own private GitHub account. Maintainer infrastructure cost is **\$0**.
* **Pluggable `ComputeProvider` Interface (v2-ready):** Abstracts lifecycle calls (`boot`, `wake`, `sleep`, `status`) so v1 ships with GitHub Codespaces, while v2 can add self-hosted Docker/VPS or local PC pairing with zero UI changes.

### C. Single-Origin Serving (Zero CORS / Cookie Friction)

GitHub Codespaces protects private forwarded ports (`https://<name>-<port>.app.github.dev`) with cookie-based GitHub auth. Cross-origin requests from a separate domain break on mobile browsers (especially iOS Safari).

* **Solution:** The backend bridge serves **both** the static built frontend (`app/dist`) and the `/api` + `/ws` endpoints from the **exact same origin and port**.

### D. Real Antigravity Engine via Official ACP SDK

* Wraps the official `agy acp` (Agent Client Protocol) server using `@agentclientprotocol/sdk` (stable v1 entrypoint).
* Preserves the real Antigravity agent loop, tools, MCP servers, and the user's existing Google account quota.
* **Bridging `agy acp` gaps:** Because `agy acp` currently lacks native ACP rewind, mid-turn steering, and Artifacts panels, the bridge implements these at the filesystem/Git layer (automatic shadow-Git checkpoints + Markdown/Mermaid artifact file watcher).

---

## 4. Lightweight Tech Stack

Optimized for both **mobile browsers** (fast 4G/5G load, low RAM, smooth Android IME typing) and **2-core / 8 GB Codespaces** (minimal idle RAM and disk usage).

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Runtime** | **Bun** (Node.js 24 fallback) | \~18 MB idle RAM (vs. \~40 MB Node), 8–15 ms cold start, native WebSockets, built-in SQLite, fast installs |
| **Bridge Server** | **Hono** (TypeScript) | Ultra-lightweight Web Standards router with native WS support and shared TypeScript types with the frontend |
| **Agent Protocol** | **`@agentclientprotocol/sdk`** | Official TypeScript ACP SDK; enables future plug-and-play support for Claude Code (`claude-agent-acp`) and Codex (`codex-acp`) |
| **State & Event Buffer** | **`bun:sqlite`** | Zero-config embedded DB for buffering sequence-numbered ACP events (`event_id`) and session metadata |
| **Frontend** | **React 19 + Vite + Tailwind CSS v4** | Static SPA served by Hono; `@tailwindcss/vite` removes PostCSS overhead; strong open-source contributor ecosystem |
| **Code Editor & Diffs** | **CodeMirror 6 + `@codemirror/merge`** | \~135 KB gzipped (vs. Monaco's \~24 MB), mobile-touch friendly, inline Accept/Reject diffs via `unifiedMergeView` |
| **Client Cache** | **Zustand + `idb-keyval`** | Caches file tree and open files in IndexedDB so users can read/draft immediately while a sleeping Codespace wakes |
| **Distribution** | **PWA (v1) → Capacitor APK (v2)** | Works on any Android/iOS browser worldwide on Day 1; optional native wrapper later for lock-screen push notifications |

**Intentionally Skipped:** Next.js/SSR, Monaco Editor, Python+Node dual-runtime bridges, and heavy UI component libraries (MUI/AntD).

---

## 5. Core Features & "IDE ↔ Agent" Loop

1. **Agent Manager & Resilient Stream:**
   * Project cards, active threads, and thumb-friendly bottom-bar **Approve / Deny / Rewind** buttons.
   * **Flaky-Network Replay:** Every ACP event is persisted in `bun:sqlite` with an auto-incrementing `event_id`. Reconnecting after a screen lock or 4G tower switch sends `?last_event_id=N` and replays missed events without duplicates.
2. **Touch-First CodeMirror 6 Editor:**
   * Explicit `autocorrect="off"`, `autocapitalize="off"`, and `spellcheck="false"` to prevent Android IME glitches.
   * Sticky accessory symbol bar above the soft keyboard (`{ } ( ) [ ] => / Tab Esc`).
   * **Highlight → Ask Antigravity:** Selecting lines shows a floating pill that attaches the exact file path and line range straight to the agent prompt.
3. **Visual Diffs, Git & Shadow Checkpoints:**
   * Inline Accept/Reject diffs powered by `@codemirror/merge`.
   * Automatic shadow-Git snapshot before every `agy` turn for guaranteed **one-tap rewind**.
   * Clean mobile Git UI for staging, committing, branching, and pushing to GitHub.
4. **Interactive Live Preview + Error Capture:**
   * Loads running dev servers (`:5173`, `:3000`, `:8000`) via Codespaces' native port subdomain (`https://<name>-<port>.app.github.dev`) so absolute asset paths and HMR never break.
   * Injects a lightweight \~20-line client script capturing `window.onerror`, unhandled rejections, and failed `fetch` calls—one tap sends the stack trace straight back to `agy`.
5. **Visual Config & Resource Controls:**
   * Mobile form editors for `.env`, MCP server JSON, agent rules, and skills.
   * **Process Manager Pill:** View and kill forgotten background dev servers to stay comfortably inside the 8 GB RAM ceiling.
   * **Quota Stretcher:** Defaults to 2-core machines, aggressive idle auto-sleep (5–10 min), and one-tap project archiving.

---

## 6. Known Risks & Mitigations

| Risk | Mitigation Strategy |
| :--- | :--- |
| **Headless Google OAuth inside cloud container** | Use `agy acp --login` / `agy login --no-browser` code-paste flow; surface a clean in-app "Connect Google Account" modal on first boot. |
| **Codespaces auto-sleeping mid-agent turn** | Send a lightweight keepalive strictly while an `agy` turn is actively executing; immediately drop it when idle to preserve free core-hours. |
| **Slow first-time container builds (3–5 min)** | Publish a pre-baked Debian Slim Docker image on `ghcr.io` with Bun, Git, `agy`, and the bridge pre-installed. |
| **Browser OAuth CORS for GitHub login** | Pair a fine-grained GitHub App with a tiny, stateless, open-source Cloudflare Worker strictly for the OAuth code exchange (never storing tokens). |
| **Upstream `agy` CLI/ACP changes** | Isolate all `agy` process spawning and ACP event translation inside a single `bridge/src/acp/` adapter module. |

---

## 7. Monorepo Structure

```text
mobile-agy-ide/
├── .devcontainer/
│   └── devcontainer.json       # 1-click Codespaces config pointing to pre-built image
├── Dockerfile                  # Debian Slim + Bun + Git + Antigravity CLI (agy)
├── bridge/                     # Bun + Hono + @agentclientprotocol/sdk + bun:sqlite
│   ├── src/
│   │   ├── acp/                # agy acp process manager & SDK client
│   │   ├── routes/             # /api/files, /api/git, /api/processes, /ws
│   │   ├── db/                 # bun:sqlite event_id replay buffer
│   │   └── index.ts            # Single-origin server (serves app/dist + API + WS)
│   └── package.json
├── app/                        # Vite + React 19 + Tailwind CSS v4 + CodeMirror 6
│   ├── src/
│   │   ├── components/         # Chat, CodeMirror Editor, Unified Diff, Preview
│   │   ├── store/              # Zustand + idb-keyval offline cache
│   │   └── App.tsx             # 3-tab mobile layout
│   └── package.json
└── PROJECT_BLUEPRINT.md
```

---

## 8. Phased Implementation Roadmap

### Phase 0: Automated Technical Validation Spike (Current Step)

* **Goal:** Prove every risky assumption locally via Docker Desktop + Antigravity IDE + Browser Subagent before building full features.
* **Deliverables:**
  1. Minimal `Dockerfile` + `.devcontainer/devcontainer.json` built and tested locally.
  2. Automated TypeScript script verifying `agy acp` handshake (`initialize` → `session/new` → `session/prompt`), streaming, tool approvals, and session resume.
  3. Minimal Hono bridge with `bun:sqlite` event buffering + automated mid-stream WebSocket disconnect/replay test.
  4. Minimal 3-tab mobile UI verified at `390x844` via Antigravity's Browser Subagent (zero CORS/console errors, gzipped bundle size & idle RAM logged).
  5. Live Codespaces smoke test via `gh codespace create` + 2-minute real Android phone keyboard & screen-lock check.

### Phase 1: v1 Open-Source MVP

* Complete 1-Devbox file explorer, CodeMirror 6 editor with symbol bar & **Highlight → Ask Antigravity**, `@codemirror/merge` diffs, shadow-Git one-tap rewind, Git commit/push UI, Live Preview with error capture, and `.env`/MCP/rules editor.
* Publish pre-built `ghcr.io` container image + 1-click Codespaces README badge.

### Phase 2: v2 Ecosystem & Native Polish

* Multi-agent ACP switcher (Antigravity, Claude Code, Codex) sharing the same live workspace.
* Optional Capacitor Android/iOS wrapper for lock-screen push notifications when an agent pauses for approval.
* Pluggable `ComputeProvider` adapters (self-hosted VPS/Docker + 1-command local PC QR pairing via Cloudflare Quick Tunnel).
* Optional slide-up read-only/interactive PTY terminal drawer.