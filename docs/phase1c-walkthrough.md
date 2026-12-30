# Phase 1C Walkthrough — Zero-PC In-App `agy` Login Flow, Prebuilt GHCR Container Workflow, Full Test Suite Hygiene & Open-Source README

**Status:** **PASS**
**Date:** 2026-12-30
**Scope:** Phase 1C only (verified locally against `agy-gate1` on `http://localhost:8787`; GitHub Codespace kept stopped; real `~/.gemini` credentials untouched)

---

## 1. Pass / Fail Matrix

| Check | Result | Evidence |
| :--- | :---: | :--- |
| Safe `agy login --no-browser` pipe probe (`HOME=/tmp/agy-auth-probe`) | PASS | Confirmed `agy 1.6.4` writes unbuffered OAuth URL directly to stdout over standard pipes (no TTY wrapper needed; `/usr/bin/script` & `/usr/bin/stdbuf` also present); deleted `/tmp/agy-auth-probe`; real `agy login --status` exited `0` |
| TypeScript check (`bridge/` & `app/`) | PASS | `bun run --cwd bridge typecheck` (`BRIDGE_TSC_OK`) and `bun run --cwd app typecheck` (`APP_TSC_OK`) exit `0` |
| Production build (`app/dist`) & bundle budget | PASS | `vite build` built in `2.10s`; initial payload **`218.12 kB` gzipped** (`31.88 kB` under `< 250 kB` target); `AuthModal` lazy chunk **`3.70 kB` gzipped** |
| API & security suite (`test-api-security.ts`) | PASS | **`14 / 14` checks passed** (legacy `GET /` updated to validate served `app/dist/index.html`, live `GET /api/usage` `7.5s` fresh → `0ms` cached) |
| Phase 1A regression (`test-phase1a.ts`) | PASS | **`17 / 17` checks passed** |
| Phase 1B regression (`test-phase1b.ts`) | PASS | **`13 / 13` checks passed** |
| Phase 1C auth-flow suite (`test-phase1c.ts`) | PASS | **`13 / 13` checks passed** (pure parsers, split-chunk OAuth URL assembly, happy path + usage cache invalidation, Gate 1 `Account verification is required` + `v3/signin/continue?...` URL extraction, error sanitization, cancel/single-flight/TTL/shutdown process-group reaping, console log leak audit, live `/api/auth/status`, intact real `~/.gemini`) |
| Combined bridge test suites (`bun run test:bridge`) | PASS | **`57 / 57` checks passed (`100%`)** |
| GHCR Devbox workflow (`.github/workflows/build-devbox.yml`) | PASS | Added Buildx + `type=gha` layer-caching workflow pushing lowercase `ghcr.io/<owner>/mobile-antigravity-ide-devbox:latest` + `:sha-<short>` on `docker/**` pushes to `main` and `workflow_dispatch`; `.devcontainer/devcontainer.json` kept working out of the box with toggle documented in `.devcontainer/README.md` |
| Open-source `README.md` | PASS | Added contributor-ready root `README.md` with ASCII architecture diagram, Codespaces + local Docker quickstarts, security/ToS compliance, and measured metrics (zero personal emails, private URLs, or local paths) |
| Browser Subagent (`390x844`): Auth Modal, header & zero errors | PASS | `0` console errors, `0` page errors, `0` CORS errors, `0` horizontal overflow (`390.4px` DPI-rounded width); unauthenticated banner hidden while signed in; TopBar controls fit on 1 row (`91/89`, `Ready`); Auth Modal opened cleanly from both ConfigSheet (`Account`) and Quota popover (`Account Sign-In`) without invoking `/api/auth/login/start` |
| Real credential & cleanup audit (`agy-gate1`) | PASS | `NO_AGY_AUTH_PROBE`, `REAL_GEMINI_OK`, live `GET /api/auth/status` returned `{"authenticated":true,"pendingLogin":null}` with bridge RSS **`51.02 MiB`** |

---

## 2. `agy login --no-browser` Probe Findings

Verified inside `agy-gate1` with `HOME=/tmp/agy-auth-probe` (completely isolated from real `~/.gemini`, deleted immediately after):

- `PIPE_RC=1` (expected on `/dev/null` EOF after 0s wait)
- `STDOUT_BYTES=542` — printed immediately without TTY buffering:
  - Prompt header: `Open this URL in a browser to sign in with Google:`
  - OAuth URL: `https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=...&code_challenge=...&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=...&state=...`
  - Input prompt: `Paste the authorization code (or full callback URL) and press Enter:`
- `STDERR_BYTES=58` — `Error: login cancelled: no authorization code was entered`
- Real `~/.gemini` untouched (`agy login --status` exit `0`).

---

## 3. Bug Caught & Fixed During Phase 1C Verification

- **Split-chunk OAuth URL premature termination:** The first run of `test-phase1c.ts` caught a subtle bug in `AgyAuthFlowManager.waitForOAuthUrl`: concatenating `${session.stdoutBuf}\n${session.stderrBuf}` placed a synthetic `\n` immediately after a URL split across two stdout chunks, causing `/\s/.test(nextChar)` to treat it as end-of-URL prematurely. Fixed by inspecting `stdoutBuf` and `stderrBuf` independently and extending the settle window (`250ms`, reset on chunk arrival) until real whitespace or process exit appears.
- **Note from Browser Subagent (non-Phase 1C):** A stale SQLite project row (`phase1b-ui-test`) whose folder was removed during Phase 1B cleanup caused background `GET /api/files` (`500`), `GET /api/git/status` (`404`), and `GET /api/config/env` (`404`) requests during initial load; `0` console/page/CORS errors occurred. Follow-up candidate: prune missing on-disk folders in `syncProjectsFromDisk`.

---

## 4. Production Bundle Sizes (`vite build` + `app/dist`)

Built inside `agy-gate1` with Vite `v6.4.6` (`bun 1.5.0`):

### Initial Page Load

| Asset | Raw Size | Gzip Size |
| :--- | ---: | ---: |
| `dist/index.html` | `1.23 kB` | `0.57 kB` |
| `dist/assets/index-BlxbtikZ.css` | `45.92 kB` | `8.00 kB` |
| `dist/assets/index-CFuls8FC.js` | `335.77 kB` | `97.85 kB` |
| `dist/assets/cm-7MVxV0zA.js` | `306.17 kB` | `99.73 kB` |
| `dist/assets/merge-BXulotKz.js` | `20.27 kB` | `7.61 kB` |
| `dist/assets/react-DHz4kLit.js` | `12.46 kB` | `4.36 kB` |
| **Initial JS Total** | **`674.67 kB`** | **`209.55 kB`** |
| **Initial Load Total (JS + CSS + HTML)** | **`721.82 kB`** | **`218.12 kB`** |

### Lazy-Loaded Chunks (Modals/Sheets + CodeMirror Languages)

| Chunk | Raw Size | Gzip Size |
| :--- | ---: | ---: |
| `dist/assets/AuthModal-xeDS8ISO.js` | `12.01 kB` | `3.70 kB` |
| `dist/assets/ProcessSheet-ZDi81jSz.js` | `12.31 kB` | `4.05 kB` |
| `dist/assets/ConfigSheet-ClF5ts-S.js` | `24.81 kB` | `6.17 kB` |
| `dist/assets/dist-BjMUd5-4.js` | `2.42 kB` | `1.50 kB` |
| `dist/assets/index-DiR67Puc.js` | `8.36 kB` | `3.61 kB` |
| `dist/assets/index-DVJkbdsy.js` | `27.07 kB` | `8.97 kB` |
| `dist/assets/dist-GN6jtv6n.js` | `28.25 kB` | `12.43 kB` |
| `dist/assets/dist-BxYtJkaw.js` | `28.85 kB` | `11.64 kB` |
| `dist/assets/dist-DWDlNAjb.js` | `44.60 kB` | `18.35 kB` |
| `dist/assets/dist-BkLVVmyH.js` | `45.60 kB` | `15.77 kB` |
| `dist/assets/dist-g7wPHqQB.js` | `87.10 kB` | `33.54 kB` |
| **Lazy Total** | **`321.38 kB`** | **`119.73 kB`** |

---

## 5. Browser Subagent Evidence

- Target URL: `http://localhost:8787` (host-verified origin; `0` blocked origins)
- Viewport: `390x844` | Horizontal overflow: `0` | Console errors: `0` | Page errors: `0` | CORS errors: `0`
- Host-verified screenshot (`AuthModal` opened cleanly at `390x844` showing green signed-in badge and `Start Google Sign-In` button; button NOT clicked):
  `C:/Users/ojas0/.gemini/antigravity/brain/96c2f7bf-8dd5-4318-a01e-eb3f8fdb8c1a/browser_evidence/94646b62-8f54-4606-86d7-56e77942b457/final_step_12.png`

---

## 6. Files Created / Updated in Phase 1C

### Backend (`bridge/`)
- [bridge/src/cli/auth-flow.ts](file:///c:/MobileAntigravityIDE/bridge/src/cli/auth-flow.ts) — Single-flight `AgyAuthFlowManager`, OAuth URL & Gate 1 verification extractors, secret/email/code sanitizer, 5-min TTL, zombie-aware process-group reaping
- [bridge/src/cli/agy-cli.ts](file:///c:/MobileAntigravityIDE/bridge/src/cli/agy-cli.ts) — Added `invalidateAuthCache()`, `invalidateUsageCache()`, generation counters, and `isAuthenticated({ force })`
- [bridge/src/types.ts](file:///c:/MobileAntigravityIDE/bridge/src/types.ts) — Added Auth Flow Zod schemas and response types
- [bridge/src/server.ts](file:///c:/MobileAntigravityIDE/bridge/src/server.ts) — Exposed `/api/auth/status`, `/api/auth/login/start`, `/api/auth/login/submit`, `/api/auth/login/cancel`
- [bridge/src/index.ts](file:///c:/MobileAntigravityIDE/bridge/src/index.ts) — Wired `authFlow` and added `await authFlow.shutdown()` to `SIGINT`/`SIGTERM` handler
- [bridge/scripts/test-api-security.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/test-api-security.ts) — Updated legacy `GET /` assertion to validate served `app/dist/index.html` (`14 / 14` PASS)
- [bridge/scripts/test-phase1b.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/test-phase1b.ts) — Passed `authFlow` dependency to `createBridgeApp`
- [bridge/scripts/test-phase1c.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/test-phase1c.ts) — 13-check Phase 1C automated verification suite

### Frontend (`app/`)
- [app/src/components/AuthModal.tsx](file:///c:/MobileAntigravityIDE/app/src/components/AuthModal.tsx) — Lazy-loaded mobile Google Sign-In modal (Step 1 open/copy URL, Step 2 paste code/callback URL, amber Gate 1 verification card, safe `https:` URL check, immediate input clearing)
- [app/src/App.tsx](file:///c:/MobileAntigravityIDE/app/src/App.tsx) — Non-intrusive top sign-in banner when `authenticated === false` + `React.lazy` / `Suspense` mount for `AuthModal`
- [app/src/components/ConfigSheet.tsx](file:///c:/MobileAntigravityIDE/app/src/components/ConfigSheet.tsx) — Compact header `Account` / `Sign in` button opening `AuthModal`
- [app/src/components/TopBar.tsx](file:///c:/MobileAntigravityIDE/app/src/components/TopBar.tsx) — Subtle `Account Sign-In` action inside quota popover (zero added TopBar pill width at `390px`)
- [app/src/components/DiffsPreviewTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/DiffsPreviewTab.tsx) — Added `authModalOpen` to OOPIF iframe unmount guard
- [app/src/types.ts](file:///c:/MobileAntigravityIDE/app/src/types.ts), [app/src/lib/api.ts](file:///c:/MobileAntigravityIDE/app/src/lib/api.ts), [app/src/store/useIdeStore.ts](file:///c:/MobileAntigravityIDE/app/src/store/useIdeStore.ts) — Auth flow client types, REST helpers, `authenticated` / `authModalOpen` state, `refreshHealthAndUsage()`

### DevOps, Docs & Root Scripts
- [.github/workflows/build-devbox.yml](file:///c:/MobileAntigravityIDE/.github/workflows/build-devbox.yml) — GHCR Buildx image workflow with `type=gha` caching
- [.devcontainer/README.md](file:///c:/MobileAntigravityIDE/.devcontainer/README.md) — Prebuilt GHCR `image` / `cacheFrom` toggle guide (keeps `.devcontainer/devcontainer.json` valid and working out of the box)
- [README.md](file:///c:/MobileAntigravityIDE/README.md) — Open-source launch README
- [package.json](file:///c:/MobileAntigravityIDE/package.json), [bridge/package.json](file:///c:/MobileAntigravityIDE/bridge/package.json) — Added `test:phase1c`, `test:bridge`, and `test:all` scripts
- [docs/phase1c-walkthrough.md](file:///c:/MobileAntigravityIDE/docs/phase1c-walkthrough.md) — This report

---

**Stopped after Phase 1C verification & GitHub push.** Codespace remains stopped.
