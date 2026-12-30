# Zero Gravity IDE

**Code with Google Antigravity CLI (`agy`) straight from your phone — no laptop required, $0 hosting.**

*Independent open-source community project; not affiliated with or endorsed by Google.*

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://github.com/InertGold/mobile-antigravity-ide/releases/latest"><strong>⬇ Download Android APK</strong></a><br />
      <sub>Easiest on Android: Install APK → Sign in with GitHub → Sign in with Google → Code.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="https://codespaces.new/InertGold/mobile-antigravity-ide?quickstart=1"><strong>☁ Open in GitHub Codespaces</strong></a><br />
      <sub>Browser / iOS / No APK install.</sub>
    </td>
  </tr>
</table>

---

## How It Works (3 Steps)

1. **Sign in with GitHub** — Zero Gravity creates one free personal Linux Devbox in your own GitHub Codespaces account (no credit card, $0 spend limit).
2. **Wake your Devbox** — Your projects, installed packages, and login persist inside your own cloud workspace. It auto-stops when idle to save free monthly hours.
3. **Sign in with Google & code** — Connect your Antigravity (`agy`) account inside the IDE banner, then edit, run dev servers, preview, diff, rewind, and push to GitHub from your phone.

---

## Quickstart — Android APK (Recommended)

1. Download **`ZeroGravityIDE-android.apk`** from the [latest GitHub Release](https://github.com/InertGold/mobile-antigravity-ide/releases/latest) and install it (allow "Install unknown apps" when prompted).
2. Tap **Sign in with GitHub**, copy the 8-character device code, and approve it in your browser.
3. Tap **Create & Launch IDE** (first time) or **Wake & Open IDE**.
4. Tap the top banner inside the IDE to sign in with Google once, then start building.

> **Tip:** When you finish coding, tap **Stop Workspace (Save Free Hours)** in the launcher app so your free GitHub monthly hours last longer.

---

## Quickstart — Browser / iOS (No APK Needed)

1. Tap **[Open in GitHub Codespaces](https://codespaces.new/InertGold/mobile-antigravity-ide?quickstart=1)** and create your workspace on `main` (uses the free 2-core / 8 GB machine).
2. Wait for startup to finish, then open the forwarded **port `8787`** URL in your phone browser.
3. Tap the top **"Antigravity not signed in"** banner to connect your Google account on this device.
4. *(Optional)* Tap **Add to Home Screen** in Chrome or Safari for full-screen app mode.

---

## What You Get Inside the IDE

- **One Personal Devbox (`~/projects/*`)** — Create new projects in under 2 seconds while sharing one persistent `~/.gemini` login and package caches.
- **Touch-First Code Editor** — CodeMirror 6 with Android-friendly IME settings, a sticky symbol bar above the keyboard, File Tree CRUD, and **Highlight → Ask Antigravity**.
- **Survives Flaky Mobile Networks** — Every agent event is stored locally in SQLite and replayed seamlessly after screen locks or cellular switches.
- **Safe Checkpoints & Mobile Git** — One-tap shadow-Git rewind (never pollutes your repo history), inline diffs, staging with sensitive-file warnings, branches, and push/pull.
- **Dev Server Manager & Live Preview** — Start up to 3 dev servers, auto-detect ports, monitor RAM, stream logs, send errors straight to chat, and preview live.
- **Visual Settings** — Edit `.env`, `AGENTS.md` / `.agent/rules/*.md`, and MCP configs cleanly from your phone.
- **Live Quota Pill** — Compact header indicator for your remaining 5-hour and weekly Gemini quota.

---

<details>
<summary><strong>Architecture</strong></summary>

Everything is served from a **single origin and port (`:8787`)**, eliminating CORS issues and working seamlessly behind GitHub Codespaces' cookie-authenticated private port forwarding.

```text
+-----------------------------------+
|  Zero Gravity Android APK         |
|  (Capacitor + GitHub Device Flow) |
|  Create / Wake / Open / Stop      |
+-----------------+-----------------+
                  |  GitHub API (on-device token)
                  v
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

> **Prebuilt GHCR Image (Active by Default):** [`.devcontainer/devcontainer.json`](.devcontainer/devcontainer.json) pulls `ghcr.io/inertgold/mobile-antigravity-ide-devbox:latest` (built by [`.github/workflows/build-devbox.yml`](.github/workflows/build-devbox.yml)) for faster Codespace creation. See [`.devcontainer/README.md`](.devcontainer/README.md) if you want to switch back to `"build"` or `"cacheFrom"` when modifying `docker/Dockerfile`.

</details>

<details>
<summary><strong>Local Docker Self-Hosting</strong></summary>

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

</details>

<details>
<summary><strong>Dev &amp; Test Commands</strong></summary>

**Web IDE & Bridge (Bun >= 1.2):**

```bash
bun install
bun run typecheck       # Typechecks bridge/ and app/
bun run build:app       # Builds app/dist
bun run start:bridge    # Starts single-origin bridge on :8787
bun run test:bridge     # Runs security + Phase 1A + Phase 1B + Phase 1C + v1.1 suites
```

Individual bridge test scripts:

- `bun run test:security` — API security, path jail, symlink escape, live health/usage, served SPA HTML (`14` checks)
- `bun run test:phase1a` — Shadow-Git rewind, File Tree CRUD, jailed Git control (`17` checks)
- `bun run test:phase1b` — `agy usage` stale-cache fallback, Process Manager & group reaping, `.env`/Rules/MCP APIs (`13` checks)
- `bun run test:phase1c` — Auth-flow parser, split-chunk OAuth URL assembly, Gate 1 verification path, sanitization, cancel/TTL/shutdown reaping, live `/api/auth/status` (`13` checks)
- `bun run test:v1-1` — Auto-prune missing projects, `.tar.gz` archive exclusions, jailed project delete, active-turn keepalive, Skills CRUD, Artifacts jail, preview runtime error capture & CORS (`10` checks)

**Android APK Launcher (`mobile-launcher/`, Node >= 20 / tests on Node 24):**

```bash
cd mobile-launcher
npm ci
npm run typecheck       # Typechecks launcher TypeScript
npm test                # Runs Device Flow, machine selection & URL unit tests
npm run build           # Builds mobile-launcher/dist
npx cap sync android    # Syncs web assets to mobile-launcher/android
```

GitHub Actions automatically builds `ZeroGravityIDE-android.apk` via [`.github/workflows/build-android-apk.yml`](.github/workflows/build-android-apk.yml) on pushes touching `mobile-launcher/**`, on `v*` release tags, and via manual `workflow_dispatch`.

</details>

<details>
<summary><strong>Security &amp; Privacy</strong></summary>

- **Unmodified official `agy` binary** — All agent turns invoke `agy acp --stdio` via the official `@agentclientprotocol/sdk`; authentication uses `agy login --no-browser` directly inside the user's container.
- **No client secret or centralized token server** — The Android launcher uses GitHub OAuth Device Flow with a public Client ID only. GitHub tokens stay strictly on-device (`@capacitor/preferences`), and Google OAuth credentials stay strictly inside your container (`~/.gemini/`).
- **Zero credential leaks** — No tokens, authorization codes, callback URLs, or personal emails are returned by bridge APIs, cached in browser storage, or written to logs.
- **Strict isolation & path jail** — Every file, Git, rule, and `.env` route resolves canonical paths inside `~/projects/<project>` with symlink-escape rejection, `.git` write protection, and explicit `.env` allowlists (`.env`, `.env.local`, `.env.example`) written with mode `0600`.
- **Single-origin & private port forwarding** — Codespaces forwards port `8787` privately behind GitHub cookie authentication; local Docker binds to `127.0.0.1:8787`.
- **Safe process hygiene** — Detached POSIX process groups prevent orphaned dev servers or lingering login helpers, with clean `SIGTERM` → `SIGKILL` group reaping on stop, cancel, TTL expiry, and bridge shutdown.

</details>

<details>
<summary><strong>Measured Metrics &amp; Project Structure</strong></summary>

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

```text
├── .devcontainer/          # Codespaces devcontainer config + GHCR toggle guide
├── .github/workflows/      # GHCR Devbox image + Android APK builder workflows
├── docker/Dockerfile       # Debian Bookworm Slim + Bun + Git + agy CLI
├── bridge/                 # Bun + Hono single-origin server, ACP SDK, SQLite, Git, Processes, Auth
├── app/                    # React 19 + Vite + Tailwind v4 + CodeMirror 6 PWA (< 250 kB gz)
├── mobile-launcher/        # Capacitor Android APK launcher (Device Flow + Codespaces lifecycle)
└── docs/                   # Blueprint, implementation plan & release walkthroughs
```

</details>

---

## License

[MIT](LICENSE)
