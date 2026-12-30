<div align="center">
  <img src="mobile-launcher/assets/Transparent_Logo_Zero_Gravity.png" width="88" alt="Zero Gravity logo" />
  <h1>Zero Gravity</h1>
  <p><strong>Self-hosted Linux IDE for Antigravity running inside your own GitHub Codespace</strong></p>
  <p>
    <a href="https://github.com/InertGold/mobile-antigravity-ide/releases/latest"><img src="https://img.shields.io/badge/release-v1.2.1-5b9dff" alt="Release v1.2.1" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-34d399" alt="MIT License" /></a>
    <a href="https://github.com/InertGold/mobile-antigravity-ide/releases/latest"><img src="https://img.shields.io/badge/Android-APK%20Release-3ddc84?logo=android&amp;logoColor=white" alt="Android APK Release" /></a>
    <a href="#local-development-testing--verified-metrics"><img src="https://img.shields.io/badge/launcher%20tests-32%2F32%20passing-34d399" alt="Launcher Tests 32/32 Passing" /></a>
    <a href="#local-development-testing--verified-metrics"><img src="https://img.shields.io/badge/bridge%20%26%20app-67%20checks%20%7C%2053%20unit-64748b" alt="Bridge and App Test Inventory" /></a>
  </p>
  <p><sub><em>Unofficial open-source community project; not affiliated with or endorsed by Google.</em></sub></p>
  <p>
    <a href="https://github.com/InertGold/mobile-antigravity-ide/releases/latest"><strong>Download Android APK</strong></a>
    &nbsp;&middot;&nbsp;
    <a href="https://codespaces.new/InertGold/mobile-antigravity-ide?quickstart=1"><strong>Open in GitHub Codespaces</strong></a>
  </p>
</div>

Zero Gravity is built for phones instead of shrinking desktop VS Code onto a touchscreen. Your Android launcher connects straight to your own private GitHub Codespace over HTTPS/WebSocket—no third-party middleman server, no SaaS fee, and GitHub's free tier covers personal use.

---

## Screenshots

<table>
  <tr>
    <td align="center" valign="top" width="25%">
      <img src="docs/screenshots/00-launcher.jpg" width="190" alt="Zero Gravity Android launcher showing an available Codespace with Open IDE and Stop Workspace controls" /><br />
      <strong>Android Launcher</strong><br />
      <sub>1-tap Open IDE &amp; Stop Workspace</sub>
    </td>
    <td align="center" valign="top" width="25%">
      <img src="docs/screenshots/01-chat-approval.jpg" width="190" alt="Agent Chat showing an Approval required command card with Allow and Deny buttons" /><br />
      <strong>Agent Chat &amp; Safety Gate</strong><br />
      <sub><code>Allow</code> / <code>Deny</code> command approvals</sub>
    </td>
    <td align="center" valign="top" width="25%">
      <img src="docs/screenshots/02-diffs.jpg" width="190" alt="Expanded inline diff view of app.js with Revert File, Accept All, and per-hunk Accept and Reject controls" /><br />
      <strong>Inline Diff Review</strong><br />
      <sub>Per-hunk <code>Accept</code> / <code>Reject</code>, <code>Revert File</code></sub>
    </td>
    <td align="center" valign="top" width="25%">
      <img src="docs/screenshots/03-preview.jpg" width="190" alt="Live Port Preview showing /preview/8000/, port pills, logs button, and a rendered gym dashboard app" /><br />
      <strong>Live Port Preview</strong><br />
      <sub><code>/preview/8000/</code>, port pills, live logs</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>More Screenshots (12 views — Onboarding, Editor, Config, Diffs, Git, Processes &amp; Quota)</strong></summary>

<br />

**Onboarding &amp; Workspace Config**

<table>
  <tr>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/04-welcome.jpg" width="210" alt="Zero Gravity welcome screen showing the 3-step GitHub Device Flow and 60m auto-stop overview" /><br />
      <em>3-Step GitHub Device Flow &amp; $0 Hosting</em>
    </td>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/10-config-models.jpg" width="210" alt="Workspace Config Model tab showing Gemini Helium, Gemini Hydrogen, and Thinking Effort selector" /><br />
      <em>Model Picker &amp; Thinking Effort</em>
    </td>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/11-config-execution.jpg" width="210" alt="Workspace Config showing Request Review, Auto, and Always Proceed command execution modes" /><br />
      <em>Command Execution Modes (<code>Request Review</code> / <code>Auto</code> / <code>Always Proceed</code>)</em>
    </td>
  </tr>
</table>

**Agent &amp; Mobile Coding**

<table>
  <tr>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/05-chat-auto.jpg" width="210" alt="Agent Chat showing AUTO-APPROVED command badges in Always Proceed mode and an inline Preview :8000 chip" /><br />
      <em>Auto-Approved Runs (<code>Always Proceed</code>) &amp; Inline <code>:8000</code> Preview</em>
    </td>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/06-editor.jpg" width="210" alt="Mobile Code Editor showing app.js syntax highlighting, sticky symbol bar, and Android keyboard" /><br />
      <em>Mobile Code Editor &amp; Sticky Symbol Bar</em>
    </td>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/07-files.jpg" width="210" alt="File Explorer drawer with new file, new folder, rename, and delete actions" /><br />
      <em>File Explorer Drawer</em>
    </td>
  </tr>
</table>

**Code Review, Runtime &amp; Git**

<table>
  <tr>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/08-diffs-list.jpg" width="210" alt="Collapsed Diffs list showing 7 files changed, Expand All, and per-file Code buttons" /><br />
      <em>Changed Files Overview</em>
    </td>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/09-dev-servers.jpg" width="210" alt="Dev Servers and Processes sheet showing static server RAM, port 8000, logs, and Send Errors to Antigravity" /><br />
      <em>Dev Servers, RAM &amp; Error Handoff</em>
    </td>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/12-git.jpg" width="210" alt="Git Control sheet with branch picker, new branch button, unstaged changes, and commit box" /><br />
      <em>Git Branches, Staging &amp; Commit</em>
    </td>
  </tr>
</table>

**Workspace Management**

<table>
  <tr>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/13-projects.jpg" width="210" alt="Project Folders sheet with New Project Folder, Workspace Config, Download Archive, and Delete buttons" /><br />
      <em>Project Folders &amp; Archive Export</em>
    </td>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/14-chats.jpg" width="210" alt="Chats bottom sheet showing New Chat and previous chat threads for the active project" /><br />
      <em>Per-Project Chat Threads</em>
    </td>
    <td align="center" valign="top" width="33%">
      <img src="docs/screenshots/15-quota.jpg" width="210" alt="Gemini Quota bottom sheet showing 5-hour remaining 68%, weekly remaining 58%, and Account Sign-In" /><br />
      <em>Gemini 5-Hour &amp; Weekly Quota</em>
    </td>
  </tr>
</table>

</details>

> <sub><strong>Note:</strong> Newly created Codespaces default to a <code>60m</code> idle auto-stop (as shown in <code>04-welcome.jpg</code>). Existing Codespaces keep the idle timeout they were created with—for example, <code>15m</code> on the workspace shown in <code>00-launcher.jpg</code>.</sub>

---

## Core Features

1. **Your Cloud, Your Keys (Zero Middleman)**
   The Android launcher authenticates via direct GitHub OAuth Device Flow (`codespace read:user`) with a public Client ID and no client secret. Your GitHub token stays strictly on-device (`@capacitor/preferences`), and the app connects straight to your private Codespace (`basicLinux32gb`, 2 cores / 8 GB RAM / 32 GB disk, with lowest-cost 2-core fallback)—free-tier friendly with no third-party relay server.

2. **1-Tap Full Project Export (`.tar.gz`) & Folder Management**
   Create, switch, delete, or download an entire project folder (`~/projects/<name>`) as a `.tar.gz` archive directly to your phone. Archives automatically exclude `node_modules`, `.next`, `dist`, `.venv`, and `.env*` files so downloads stay small and avoid leaking local secrets. Missing project folders are auto-pruned from SQLite; deleting a project stops its dev servers, shuts down its ACP session, and cleans up its shadow-Git checkpoint repo.

3. **Built for `390×844` Touchscreens**
   Organized around a 3-tab mobile layout (**Chat**, **Code**, **Diffs / Preview**) with a non-clipping single-row top status bar, dark `#0b101b` slide-up bottom sheets instead of jarring native dropdowns, horizontally scrollable GFM Markdown tables, and auto-titled chat threads per project. The Code tab uses CodeMirror 6 with touch-friendly IME handling, a sticky symbol bar, file CRUD, and highlight-to-ask-Antigravity.

4. **Zero-Friction Same-Origin Live Preview (`/preview/:port/`)**
   The bridge reverse-proxies HTTP and WebSocket HMR traffic from local dev server ports through the single Codespaces port `:8787`, rewriting root-relative HTML paths and `Location` headers while stripping `X-Frame-Options` and CSP `frame-ancestors`. Chat preview chips preserve subpaths (for example, `:8000/styles.css`), and the compact toolbar provides live port pills, **Logs** (server logs + captured browser errors), **New Tab**, and **Fullscreen**.

5. **Full Antigravity Control + Safe `Auto` Mode**
   Pick models from a grouped **Base Model + Thinking Effort** selector (`Low` / `Medium` / `High` / `Extra High`), and switch execution modes between **Request Review**, **Auto**, and **Always Proceed**. Under `Auto`, commands approved by the bridge's conservative allowlist run without pausing and show an `AUTO-APPROVED` badge in Chat; anything destructive, inline-eval, redirected, or outside the project folder still pauses for approval.

6. **Mobile-Resilient Sessions & Auto-Restart Watchdog**
   Every ACP event is stored in `bun:sqlite` and replayed on WebSocket reconnect (`?sessionId=&last_event_id=`), with UUID-tracked sticky **Allow / Deny** prompts so screen locks, app switches, or flaky cellular networks do not strand a turn. A single-instance watchdog ([`bridge/scripts/watchdog-bridge.sh`](bridge/scripts/watchdog-bridge.sh), locked via `flock` with `mkdir` fallback) automatically restarts the bridge after unexpected crashes (`2s` restart delay, back online in ~`2–3 seconds`).

7. **1-Tap Dev Servers & Error Forwarding**
   Start a zero-dependency Bun static server (`static`, powered by `bridge/src/runtime/static-server.ts`, falling back to `python3 -m http.server` if Bun is absent), detected `package.json` scripts, or custom commands. The Process Manager enforces a `max 3` concurrent server cap, reads live RSS from `/proc/<pid>/status`, streams logs over SSE, reaps full POSIX process groups (`SIGTERM` -> `SIGKILL`) on stop, and offers 1-tap **Send Errors to Antigravity** to attach recent logs or captured browser errors straight into Chat.

8. **Mobile Code Review & Git Control**
   The **Diffs** view combines ACP edit diffs and working-tree Git diffs into collapsible per-file cards with **Expand All** / **Collapse All**, per-hunk Accept/Reject via `@codemirror/merge`, **Revert File**, and a `</> Code` jump button. The dark mobile Git sheet handles repo init (with a safe default `.gitignore`), branch switching and creation (including unborn repos with `0` commits), staging with sensitive-file warnings, commits, pull, and push. Shadow-Git checkpoints live separately under `~/.mobile-agy-ide/checkpoints/` so rewinding never pollutes your repo's commit history.

9. **Touch-Friendly Workspace Config**
   Dedicated tabs inside **Workspace Config** (opened from the Project Folder bottom sheet) edit `.env` / `.env.local` / `.env.example` (preserving comments, writing `.env` / `.env.local` with mode `0600` and `.env.example` with `0644`, plus a warning banner when a file is not in `.gitignore`), **Rules** (`AGENTS.md` and `.agent/rules/*.md`), **Skills** (`.agent/skills/<name>/SKILL.md`), and global **MCP** (`~/.gemini/config/mcp_config.json`, validated and written atomically with mode `0600`).

10. **Lightweight & Verified**
    Distributed as a signed Capacitor 7 Android APK (`v1.2.1`, `versionCode 10`, built via GitHub Actions). Because the IDE frontend lives inside your Codespace (`app/dist`), IDE UI and bridge updates roll out without reinstalling the APK. Bridge idle RSS measures ~`44–57 MiB` in recorded runs, and automated suites cover `bridge`, `app`, and `mobile-launcher` (exact inventory below).

---

## Architecture

Everything inside the Codespace is served from one origin and port (`:8787`), avoiding CORS issues and fitting cleanly behind GitHub Codespaces' cookie-authenticated private port forwarding.

```text
+--------------------------------------------------+
|  mobile-launcher/  (Android APK, Capacitor 7)    |
|  GitHub OAuth Device Flow (public Client ID)     |
|  Create / Wake / Open / Stop Codespace           |
|  Token stored only on-device                     |
+------------------------+-------------------------+
                         |  Direct HTTPS + WSS (no middleman server)
                         |  GitHub API + https://<name>-8787.app.github.dev
                         v
+--------------------------------------------------+
|  Your GitHub Codespace  (2 CPU / 8 GB / 32 GB)   |
|                                                  |
|  +--------------------------------------------+  |
|  |  app/  (React 19 + Vite + Tailwind v4)     |  |
|  |  Served from app/dist on :8787             |  |
|  |  CodeMirror 6, @codemirror/merge, Zustand  |  |
|  +---------------------+----------------------+  |
|                        |  Same-origin :8787      |
|  +---------------------v----------------------+  |
|  |  bridge/  (Bun + Hono + bun:sqlite)        |  |
|  |  - Path-jailed FS, Git, .env/Rules/Skills  |  |
|  |  - Preview HTTP + WS HMR reverse proxy     |  |
|  |  - SQLite event replay + Auto allowlist    |  |
|  |  - ProcessManager + watchdog auto-restart  |  |
|  |  - AgyAuthFlowManager (no-browser login)   |  |
|  +---------------------+----------------------+  |
|                        |  ACP SDK (stdio NDJSON) |
|  +---------------------v----------------------+  |
|  |  Unmodified official `agy acp --stdio`     |  |
|  |  Auth: ~/.gemini/   Projects: ~/projects/  |  |
|  +--------------------------------------------+  |
+--------------------------------------------------+
```

| Path | Stack / Role |
| :--- | :--- |
| `mobile-launcher/` | Capacitor 7 + React 19 + Vite 6 + Tailwind v4 Android launcher (`io.github.inertgold.zerogravityide`, `v1.2.1`, `versionCode 10`). Handles GitHub Device Flow, Codespace lifecycle, `60m` idle timeout default, and live status refresh on resume. |
| `app/` | React 19 + Vite 6 + Tailwind v4 + CodeMirror 6 + `@codemirror/merge` + Zustand + `idb-keyval` mobile web IDE (`Chat`, `Code`, `Diffs / Preview`, Git sheet, Process sheet, Workspace Config, Artifact viewer). |
| `bridge/` | Bun + Hono + Zod + `bun:sqlite` + `@agentclientprotocol/sdk` single-origin backend on `:8787`, plus [`start-devbox.sh`](bridge/scripts/start-devbox.sh) and [`watchdog-bridge.sh`](bridge/scripts/watchdog-bridge.sh). |
| `docker/` & `.devcontainer/` | Prebuilt Devbox image ([`docker/Dockerfile`](docker/Dockerfile)) published to GHCR by [`.github/workflows/build-devbox.yml`](.github/workflows/build-devbox.yml) and referenced by [`.devcontainer/devcontainer.json`](.devcontainer/devcontainer.json). See [`.devcontainer/README.md`](.devcontainer/README.md) to switch back to local builds. |
| `.github/workflows/` | Automated signed release APK builder ([`build-android-apk.yml`](.github/workflows/build-android-apk.yml)) and GHCR container image builder ([`build-devbox.yml`](.github/workflows/build-devbox.yml)). |
| `docs/` | Architecture [blueprint](docs/antigravity-mobile-ide-blueprint.md), [implementation plan](docs/antigravity-mobile-ide-implementation-plan.md), and `docs/screenshots/` gallery assets. |

---

## Quick Start (Android)

1. **Install the APK:** Download `ZeroGravityIDE-android.apk` from the [latest GitHub Release](https://github.com/InertGold/mobile-antigravity-ide/releases/latest) and install it (allow "Install unknown apps" when prompted).
2. **Sign in with GitHub:** Tap **Sign in with GitHub**, copy the 8-character device code, and approve it in your browser.
   *Optional:* Expand **Advanced: Custom Client ID / Repo** on the welcome screen if you run your own GitHub OAuth App or fork.
3. **Create or wake your Devbox:** Tap **Create & Launch IDE** (first run) or **Wake & Open IDE**. New Codespaces are provisioned as `basicLinux32gb` named `zero-gravity-ide` with a **`60-minute` idle auto-stop** default and open `https://<name>-8787.app.github.dev` once port `8787` is ready.
4. **Sign in with Google inside the IDE:** Tap the top **"Antigravity not signed in"** banner once to authenticate `agy` (`agy login --no-browser`). Your credentials persist inside `~/.gemini/` on that Codespace.
5. **Stop when you are done:** Closing the browser tab does **not** immediately stop your Codespace. New Codespaces auto-stop after **`60 minutes`** of inactivity, or immediately when you tap **Stop Workspace · Save Free Hours** in the launcher.

### Alternative: Browser / iOS (No APK)

1. Tap [Open in GitHub Codespaces](https://codespaces.new/InertGold/mobile-antigravity-ide?quickstart=1) on `main` (2-core / 8 GB machine).
2. Once startup finishes, open the forwarded private **port `8787`** URL in your phone browser.
3. Tap the top **"Antigravity not signed in"** banner to connect Google.
4. *(Optional)* Use **Add to Home Screen** in Chrome or Safari for full-screen standalone mode.

### Alternative: Local Docker Self-Hosting

```bash
docker build -f docker/Dockerfile -t mobile-agy-ide:local .

docker volume create agy-devbox-projects
docker volume create agy-devbox-gemini

docker run -d --name agy-devbox \
  -p 127.0.0.1:8787:8787 \
  -v agy-devbox-projects:/home/vscode/projects \
  -v agy-devbox-gemini:/home/vscode/.gemini \
  mobile-agy-ide:local
```

Open `http://localhost:8787` and sign in via the in-app banner.

---

## Security & Privacy Notes

- **No third-party middleman server:** The Android app talks directly to GitHub's API and your own Codespace URL. There is no Zero Gravity backend, analytics endpoint, or centralized token store.
- **On-device GitHub token & in-container Google auth:** The launcher stores your GitHub OAuth token strictly on-device in `@capacitor/preferences` (`android:allowBackup="false"`). Google OAuth runs via unmodified `agy login --no-browser` directly inside your Codespace (`~/.gemini/`), and bridge APIs/logs redact emails and bearer tokens and never expose tokens, auth codes, or callback URLs.
- **Secrets and `.env` boundaries:** `.env` and `.env.local` are written with mode `0600` (`.env.example` uses `0644`), and the UI warns when a file is not covered by `.gitignore`. Note that any secrets you place in `.env` or run in a project still execute inside your own GitHub Codespace container—Zero Gravity does not change Codespaces' own trust boundary.
- **Honest `Auto` mode tradeoffs:** GitHub Codespaces containers disable OS user-namespace sandboxing (`EPERM`), so `Auto` mode relies on a **bridge-side conservative command allowlist** ([`bridge/src/acp/command-safety.ts`](bridge/src/acp/command-safety.ts)) rather than an OS kernel sandbox. It allows safe read-only inspections, project test/build/lint commands, and GET/HEAD localhost `curl`, while blocking destructive commands, inline script execution (`node -e`, `bun -e`, `python3 -c`, `sh -c`), redirections, command substitution outside restricted read-only loops, and paths outside the workspace. Use **Request Review** to pause on every command; **Always Proceed** is strictly opt-in for isolated devboxes.
- **Path jail & sensitive file protection:** File, Git, Rules, Skills, Artifacts, and `.env` routes resolve canonical paths inside `~/projects/<project>`, reject traversal and symlink escapes, block writes to `.git`, exclude `.env*` from `.tar.gz` exports, and flag sensitive files before Git staging.
- **Network exposure & idle billing:** Codespaces forwards port `8787` privately behind GitHub cookie authentication; local Docker binds only to `127.0.0.1:8787`. Closing the IDE tab leaves the Codespace running until either its idle timeout triggers (`60 minutes` default on new Codespaces) or you tap **Stop Workspace · Save Free Hours** in the launcher.
- **Process cleanup:** Dev servers and login helpers run in detached POSIX process groups and are reaped with `SIGTERM` -> `SIGKILL` on stop, cancel, TTL expiry, project delete, or bridge shutdown.

### Troubleshooting

- **Bridge exited unexpectedly:** The watchdog in [`bridge/scripts/watchdog-bridge.sh`](bridge/scripts/watchdog-bridge.sh) restarts it automatically after `2s`. Inspect `/tmp/agy-bridge.log` inside the Codespace if it stays offline.
- **GitHub Device Flow stalled after switching apps on Android:** Android may briefly suspend DNS while backgrounded. The launcher skips polls while paused, retries transient DNS/network/5xx errors, and wakes immediately when you return to the app.
- **Live quota pill stale or slow:** `agy usage` uses a `25s` timeout with a stale-cache fallback so temporary CLI errors still return the last known snapshot.
- **Codespace wakes slowly or stays `ShuttingDown`:** Cold creation is much faster with the prebuilt GHCR image; after tapping **Stop Workspace**, the launcher polls every `3s` (up to `90s`) and disables the primary launch CTA until GitHub reports `Shutdown`.

---

## Local Development, Testing & Verified Metrics

### Web IDE & Bridge (`Bun >= 1.2`)

```bash
bun install
bun run typecheck             # Typechecks bridge/ and app/
bun run build:app             # Builds app/dist
bun run start:bridge          # Starts single-origin bridge on :8787
bun run test:bridge           # Runs security + Phase 1A + 1B + 1C + v1.1 suites
bun run --cwd bridge test:all # Same 5 scripts + preview-proxy unit tests
```

Individual bridge integration scripts:

- `bun run test:security` — API security, path jail, symlink escape, live health/usage, SPA HTML (`14` checks)
- `bun run test:phase1a` — Shadow-Git rewind, file CRUD, jailed Git control (`17` checks)
- `bun run test:phase1b` — `agy usage` stale-cache fallback, ProcessManager & group reaping, `.env`/Rules/MCP APIs (`13` checks)
- `bun run test:phase1c` — Auth-flow parser, split-chunk OAuth URL assembly, verification path, sanitization, cancel/TTL/shutdown reaping, live `/api/auth/status` (`13` checks)
- `bun run test:v1-1` — Auto-prune missing projects, `.tar.gz` exclusions, jailed project delete, active-turn keepalive, Skills CRUD, Artifacts jail, preview error capture & CORS (`10` checks)
- `bun run --cwd bridge test:preview-proxy` — Reverse proxy unit + integration tests (`12` tests; counted within the `32` `bridge/src/` unit tests below)

Unit test files run with `bun test`:

- `bridge/src/` — `32` tests across 7 files (`command-safety`: 4, `permissions`: 5, `agy-cli`: 3, `model-catalog`: 3, `git/service`: 1, `preview-proxy`: 12, `process-manager`: 4)
- `app/src/` — `21` tests across 6 files (`ChatTab`: 7, `DiffsPreviewTab`: 2, `GitSheet`: 1, `SimpleMarkdown`: 3, `TopBar`: 2, `events`: 6)

### Android Launcher (`mobile-launcher/`, Node `>= 20`; unit tests run on Node `24`)

```bash
cd mobile-launcher
npm ci
npm run typecheck            # Verified: 0 errors
npm test                     # Verified on Node v24.19.0: 32 / 32 pass (6 suites)
npm run build                # Builds mobile-launcher/dist
npx cap sync android         # Syncs assets into mobile-launcher/android
```

[`.github/workflows/build-android-apk.yml`](.github/workflows/build-android-apk.yml) builds and signs `ZeroGravityIDE-android.apk` (verifying with `apksigner`) on pushes to `main` touching `mobile-launcher/**` or the workflow itself, on `v*` release tags (which attach the APK to a GitHub Release), and on manual `workflow_dispatch`.

### Test Inventory & Baseline Metrics

| Category | Value | Source / Notes |
| :--- | ---: | :--- |
| `mobile-launcher` unit tests (`npm test`) | **`32 / 32` PASS** | 6 suites, verified live on Node `v24.19.0` |
| `bridge` integration suites (`bun run test:bridge`) | **`67` checks** | Security (`14`), Phase 1A (`17`), 1B (`13`), 1C (`13`), v1.1 (`10`); last recorded `67 / 67` in v1.1 verification |
| `bridge/src/` Bun unit tests | **`32` tests** | 7 `*.test.ts` files (including `12` in `preview-proxy.test.ts`) |
| `app/src/` Bun unit tests | **`21` tests** | 6 `*.test.ts(x)` files |
| Android APK release version | **`1.2.1` (`versionCode 10`)** | Signed Capacitor 7 release APK via GitHub Actions; UI lives in Codespace |
| Bridge idle RSS (`/api/health`) | **`44.19–57.17 MiB`** | `44.19 MiB` Codespaces; `57.17 MiB` local Docker (`debian:bookworm-slim`, `bun 1.5.0`, `agy 1.6.4`) |
| Active `agy acp --stdio` child RSS | `201–290 MiB` | Recorded on 8 GB Codespaces |
| Initial web bundle (v1.1 baseline, gz) | `223.20 kB` | `214.34 kB` JS + `8.29 kB` CSS + `0.57 kB` HTML (lazy sheets: `3.60–6.77 kB` gz) |
| Container pull size / cold create (pre-GHCR) | `291 MB` / `150.89s` | `1.08 GB` unpacked; wake -> bridge healthy `~20s` via `postStartCommand` |

> **Note:** On the `v1.2.1` release README pass, `mobile-launcher` `npm test` (`32/32`, 6 suites) and `npm run typecheck` (`0` errors) were executed live on Node `v24.19.0`. Bun was not installed in that Windows environment, so `bridge/` and `app/` counts reflect the exact test definitions present on disk (`67` integration checks + `53` unit tests) and previously recorded runtime baselines.

---

## License

[MIT](LICENSE)
