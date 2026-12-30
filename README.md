# Antigravity Mobile IDE

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/InertGold/mobile-antigravity-ide?quickstart=1)

**A lightweight, open-source, zero-PC mobile IDE for Google's Antigravity CLI (`agy`).**

Build, edit, preview, debug, commit, and manage full-stack projects straight from your phone—with no laptop required and **\$0 maintainer infrastructure cost**. Each user runs **one persistent personal Devbox** inside their own free GitHub Codespace (or self-hosted Docker container), keeping all source code, secrets, and Google OAuth tokens strictly inside their own environment.

---

## Key Features

- **One Personal Devbox (`~/projects/*`)** — Create new projects in `< 2s` (`mkdir` + `git init -b main`) while sharing a single persistent `~/.gemini` login and package caches across all repos.
- **Zero-PC In-App Auth** — Headless `agy login --no-browser` modal right inside the mobile web app: tap to open Google Sign-In, paste the authorization code or callback URL, and handle Google's account verification flow with a direct link if required.
- **Mobile CodeMirror 6 Editor** — Touch-tuned editing with `autocorrect="off"`, `autocapitalize="off"`, `spellcheck="false"`, a `visualViewport`-anchored symbol accessory bar (`Tab`, `Undo`, `Redo`, `{ } ( ) [ ] => / ; " '`), File Tree CRUD, and **Highlight → Ask Antigravity** line-range context chips.
- **Flaky-Network Event Replay** — Every ACP event is persisted in `bun:sqlite` (WAL mode) with a monotonic `event_id`. Reconnecting after screen locks or cellular handoffs replays missed events with zero gaps and zero duplicates.
- **Shadow-Git One-Tap Rewind** — Isolated pre-turn snapshots stored in `~/.mobile-agy-ide/checkpoints/<project>.git` (never polluting your project's `.git/` history) with change previews and one-tap restore.
- **Mobile Git Control Sheet** — Initialize repos with a safe default `.gitignore`, view unified `@codemirror/merge` diffs, stage/unstage with sensitive-file warnings, commit, create/switch branches, and push/pull.
- **Dev Server & Process Manager + Smart Preview** — Launch scripts/commands in detached process groups, auto-detect listening ports, monitor live `/proc` RSS RAM, stream SSE logs, send error tails straight to Chat (**Error-to-Chat**), and stop processes with zombie-aware group reaping (max `3` concurrent servers).
- **Visual Config Editor (`.env` / Rules / MCP)** — Comment-preserving `.env` editor (`0600`, masked values, gitignore warning), `AGENTS.md` / `.agent/rules/*.md` CRUD, and validated visual/raw editor for `~/.gemini/config/mcp_config.json` (`0600`).
- **Live Quota Pill** — Compact header readout showing remaining 5-hour and weekly Gemini quota (`60s` bridge cache with stale-cache fallback on timeout).

---

## Architecture

Everything is served from a **single origin and port (`:8787`)**, eliminating CORS issues and working seamlessly behind GitHub Codespaces' cookie-authenticated private port forwarding.

```text
+-----------------------------------+
|  Phone Browser / Installed PWA    |
|  React 19 + Vite + Tailwind v4    |
|  CodeMirror 6 + @codemirror/merge |
|  Zustand + idb-keyval cache       |
+-----------------+-----------------+
                  |  HTTPS + WSS (same origin, :8787)
                  |  / (app/dist)  •  /api/*  •  /ws?sessionId=&last_event_id=
+-----------------v-----------------+
|  Hono Bridge (Bun + TypeScript)   |
|  - REST API (strict path jail)    |
|  - bun:sqlite event_id replay DB  |
|  - Shadow-Git checkpoints         |
|  - ProcessManager (/proc + SSE)   |
|  - AgyAuthFlowManager (no-browser)|
+-----------------+-----------------+
                  |  @agentclientprotocol/sdk (stdio NDJSON)
+-----------------v-----------------+
|  Unmodified Official `agy acp`    |
|  - User's own `~/.gemini` auth    |
|  - Persistent `~/projects/*`      |
+-----------------------------------+
```

---

## Quickstart — Zero-PC GitHub Codespaces

1. **Fork or clone** this repository into your GitHub account.
2. Open the repository on GitHub (mobile or desktop browser) and launch **Code → Codespaces → Create codespace on main**.
   - Provisions a 2-core / 8 GB RAM / 32 GB disk Linux Devbox (`basicLinux32gb`) with Bun, Git, and the official `agy` CLI.
   - `postStartCommand` (`bridge/scripts/start-devbox.sh`) automatically starts the same-origin bridge on **private** port `8787`.
3. Open the **Ports** tab and tap the forwarded **8787** private URL on your phone.
4. On first boot, tap the top **"Antigravity not signed in — Tap to sign in on this device"** banner:
   - Tap **Start Google Sign-In** → **Open Google Sign-In** (or copy the URL).
   - Authorize in Google, then paste the authorization code (or full callback URL) and tap **Complete Sign-In**.
   - If Google asks for account verification, tap **Complete Account Verification**, finish it, and tap **Retry Sign-In**.
5. *(Optional)* **Add to Home Screen** from Chrome/Safari for full-screen PWA mode.
6. Set a short Codespaces idle timeout (e.g., `15m`) to stretch GitHub's free monthly core-hours.

> **Prebuilt GHCR Image (Active by Default):** [`.devcontainer/devcontainer.json`](.devcontainer/devcontainer.json) pulls the public prebuilt `ghcr.io/inertgold/mobile-antigravity-ide-devbox:latest` image by default (built automatically by [`.github/workflows/build-devbox.yml`](.github/workflows/build-devbox.yml) on `docker/**` pushes to `main` or `workflow_dispatch`) for faster fresh Codespace creation. See [`.devcontainer/README.md`](.devcontainer/README.md) if you want to switch back to `"build"` or `"cacheFrom"` when modifying `docker/Dockerfile`.

---

## Local Docker Self-Hosting

```bash
# 1. Build the Devbox image
docker build -f docker/Dockerfile -t mobile-agy-ide:local .

# 2. Run with persistent named volumes for projects and agy auth
docker volume create agy-devbox-projects
docker volume create agy-devbox-gemini

docker run -d --name agy-devbox \
  -p 127.0.0.1:8787:8787 \
  -v agy-devbox-projects:/home/vscode/projects \
  -v agy-devbox-gemini:/home/vscode/.gemini \
  mobile-agy-ide:local

# 3. Open http://localhost:8787 and sign in via the in-app banner
```

### Local Development & Test Commands (inside container or with Bun >= 1.2)

```bash
bun install
bun run typecheck       # Typechecks bridge/ and app/
bun run build:app       # Builds app/dist
bun run start:bridge    # Starts single-origin bridge on :8787
bun run test:bridge     # Runs security + Phase 1A + Phase 1B + Phase 1C + v1.1 suites
```

Individual test scripts:

- `bun run test:security` — API security, path jail, symlink escape, live health/usage, served SPA HTML (`14` checks)
- `bun run test:phase1a` — Shadow-Git rewind, File Tree CRUD, jailed Git control (`17` checks)
- `bun run test:phase1b` — `agy usage` stale-cache fallback, Process Manager & group reaping, `.env`/Rules/MCP APIs (`13` checks)
- `bun run test:phase1c` — Auth-flow parser, split-chunk OAuth URL assembly, Gate 1 verification path, sanitization, cancel/TTL/shutdown reaping, live `/api/auth/status` (`13` checks)
- `bun run test:v1-1` — Auto-prune missing projects, `.tar.gz` archive exclusions, jailed project delete, active-turn keepalive, Skills CRUD, Artifacts jail, preview runtime error capture & CORS (`10` checks)

---

## Security & ToS Compliance

- **Unmodified official `agy` binary** — All agent turns invoke `agy acp --stdio` via the official `@agentclientprotocol/sdk`; authentication uses `agy login --no-browser` directly inside the user's container.
- **Zero token extraction or centralized storage** — OAuth credentials stay strictly inside each user's container (`~/.gemini/`). No tokens, authorization codes, callback URLs, or email addresses are ever returned by APIs, cached in browser storage, or written to logs.
- **Strict isolation & path jail** — Every file, Git, rule, and `.env` route resolves canonical paths inside `~/projects/<project>` with symlink-escape rejection, `.git` write protection, and explicit `.env` allowlists (`.env`, `.env.local`, `.env.example`) written with mode `0600`.
- **Single-origin & private port forwarding** — Codespaces forwards port `8787` privately behind GitHub cookie authentication; local Docker binds to `127.0.0.1:8787`.
- **Safe process hygiene** — Detached POSIX process groups prevent orphaned dev servers or lingering login helpers, with clean `SIGTERM` → `SIGKILL` group reaping on stop, cancel, TTL expiry, and bridge shutdown.

---

## Measured Footprint & Verification Metrics

Recorded across Gate 1–4 and Phase 1A–1C verification runs (`debian:bookworm-slim`, `bun 1.5.0`, `agy 1.6.4`):

| Metric | Measured Value | Notes |
| :--- | ---: | :--- |
| Initial web app bundle (gzipped) | **`223.20 kB`** | `214.34 kB` JS + `8.29 kB` CSS + `0.57 kB` HTML (`< 250 kB` budget) |
| Lazy-loaded `AuthModal` / `ProcessSheet` / `ArtifactViewer` / `ConfigSheet` | `3.60 / 4.05 / 4.19 / 6.77 kB` gz | Loaded on demand via `React.lazy` |
| Idle container RAM (`sleep infinity`) | `1.45–2.68 MiB` | Baseline Linux Devbox |
| Bridge idle RSS (`/api/health`) | `44.19–57.17 MiB` | `44.19 MiB` in Codespaces; `57.17 MiB` local Docker |
| Active `agy acp --stdio` child RSS | `201–290 MiB` | Comfortable inside 8 GB Codespaces |
| Docker image pull size (compressed) | `291 MB` | `1.08 GB` unpacked (`agy`: `361 MB`, `bun`: `152 MB`) |
| Cold Codespace create (`basicLinux32gb`, pre-GHCR) | `150.89s` | 2 cores / 8 GB RAM / 32 GB disk (`1.2 GB` / `4%` disk used) |
| Codespace wake → bridge healthy (`postStartCommand`) | `~20s` | Auto-restarts with persisted projects, SQLite DB & auth |
| Automated bridge test suites | **`67 / 67` PASS** | Security (`14`), Phase 1A (`17`), Phase 1B (`13`), Phase 1C (`13`), v1.1 (`10`) |

---

## Project Structure

```text
├── .devcontainer/          # Codespaces devcontainer config + GHCR toggle guide
├── .github/workflows/      # Automated GHCR Devbox image build workflow
├── docker/Dockerfile       # Debian Bookworm Slim + Bun + Git + agy CLI
├── bridge/                 # Bun + Hono single-origin server, ACP SDK, SQLite, Git, Processes, Auth
│   ├── src/
│   │   ├── acp/            # agy acp --stdio session manager
│   │   ├── cli/            # agy usage/status cache & headless login flow manager
│   │   ├── config/         # .env, AGENTS.md rules, and mcp_config.json manager
│   │   ├── db/             # bun:sqlite monotonic event_id replay store
│   │   ├── fs/             # Canonical path jail & symlink checks
│   │   ├── git/            # Shadow-Git checkpoints & jailed Git service
│   │   ├── runtime/        # Detached dev server process manager + SSE logs
│   │   └── ws/             # Gapless replay-then-subscribe WebSocket hub
│   └── scripts/            # start-devbox.sh + automated test suites
├── app/                    # React 19 + Vite + Tailwind v4 + CodeMirror 6 PWA
└── docs/                   # Blueprint, implementation plan & gate/phase walkthroughs
```

---

## License

MIT (or update with your chosen license file before public release).
