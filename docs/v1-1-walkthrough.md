# v1.1 Walkthrough — Prebuilt GHCR Devcontainer, Project Hygiene/Archive/Delete, Keepalive, Per-Hunk Diffs, Skills, Artifacts & Browser Error Capture

**Status:** **PASS**
**Date:** 2026-12-30
**Scope:** `v1.1` closing all remaining Phase 1 blueprint gaps (verified locally against `agy-gate1` on `http://localhost:8787`; GitHub Codespace kept stopped; real `~/.gemini` credentials untouched)

---

## 1. Pass / Fail Matrix

| Check | Result | Evidence |
| :--- | :---: | :--- |
| Prebuilt GHCR devcontainer & 1-click badge | PASS | `.devcontainer/devcontainer.json` switched to `"image": "ghcr.io/inertgold/mobile-antigravity-ide-devbox:latest"` (`sshd:1`, private port `8787`, `postCreateCommand`, `postStartCommand` preserved); `.devcontainer/README.md` updated; `README.md` adds official GitHub Codespaces 1-click badge (`quickstart=1`) |
| TypeScript check (`bridge/` & `app/`) | PASS | `bun run --cwd bridge typecheck` (`BRIDGE_TSC_OK`) and `bun run --cwd app typecheck` (`APP_TSC_OK`) exit `0` |
| Production build (`app/dist`) & bundle budget | PASS | `vite build` in `2.18s`; initial payload **`223.20 kB` gzipped** (`26.80 kB` under `< 250 kB` budget); lazy `ArtifactViewer` **`4.19 kB` gz**, `ConfigSheet` (4 tabs) **`6.77 kB` gz** |
| API & security suite (`test:security`) | PASS | **`14 / 14` checks passed** |
| Phase 1A regression (`test:phase1a`) | PASS | **`17 / 17` checks passed** |
| Phase 1B regression (`test:phase1b`) | PASS | **`13 / 13` checks passed** |
| Phase 1C regression (`test:phase1c`) | PASS | **`13 / 13` checks passed** |
| v1.1 suite (`test:v1-1`) | PASS | **`10 / 10` checks passed** (`POST /api/keepalive` `204`, missing-project auto-pruning & `404` on `/api/files`, `.tar.gz` archive excluding `node_modules/`/`.next/`/`dist/`/`.venv/`/`.env*`, jailed `DELETE /api/projects/:name` stopping processes & deleting shadow repo/DB/errors, Skills CRUD + traversal/symlink blocking, Artifacts listing/content jail, preview `capture.js` + strictly scoped CORS + ring-buffer cap `25` + redaction + clear, live smoke check) |
| Combined bridge test suites (`bun run test:bridge`) | PASS | **`67 / 67` checks passed (`100%`)** |
| Live stale-row auto-pruning (`agy-gate1`) | PASS | Stale `phase1b-ui-test` row from Phase 1C was automatically pruned from SQLite on the first `GET /api/projects` call |
| Browser Subagent (`390x844`): full v1.1 UI flow | PASS | `0` console/page/CORS/network errors across `38` requests; `0` page-level horizontal overflow (`390.4px` DPI-rounded width); confirmed Archive/Delete dropdown buttons, per-hunk revert (`2 -> 1` reject buttons + toast + verified on-disk revert of hunk 1 while preserving hunk 2!), Skills create/edit/delete, Artifacts drawer + inline Mermaid SVG flowchart, and Preview `Browser Errors (1)` → **Send to Antigravity** attaching chip in Chat |
| Real credential & cleanup audit (`agy-gate1`) | PASS | `v1-1-ui-test` deleted via `DELETE /api/projects/v1-1-ui-test`; `REAL_GEMINI_OK`; `GET /api/health` returned `{"authenticated":true,"memory":{"rssMiB":57.17}}` |

---

## 2. Production Bundle Sizes (`vite build` + `app/dist`)

Built inside `agy-gate1` with Vite `v6.4.6` (`bun 1.5.0`):

### Initial Page Load

| Asset | Raw Size | Gzip Size |
| :--- | ---: | ---: |
| `dist/index.html` | `1.23 kB` | `0.57 kB` |
| `dist/assets/index-CuecUwvv.css` | `47.69 kB` | `8.29 kB` |
| `dist/assets/index-B-ab0aOm.js` | `354.32 kB` | `102.60 kB` |
| `dist/assets/cm-7MVxV0zA.js` | `306.17 kB` | `99.73 kB` |
| `dist/assets/merge-5iaf2hhl.js` | `20.38 kB` | `7.65 kB` |
| `dist/assets/react-DHz4kLit.js` | `12.46 kB` | `4.36 kB` |
| **Initial JS Total** | **`693.33 kB`** | **`214.34 kB`** |
| **Initial Load Total (JS + CSS + HTML)** | **`742.25 kB`** | **`223.20 kB`** |

### Lazy-Loaded Chunks (Sheets/Modals + CodeMirror Languages)

| Chunk | Raw Size | Gzip Size |
| :--- | ---: | ---: |
| `dist/assets/AuthModal-CPx2rRe2.js` | `11.66 kB` | `3.60 kB` |
| `dist/assets/ProcessSheet-qO0tOz6P.js` | `12.31 kB` | `4.05 kB` |
| `dist/assets/ArtifactViewer-CokTuvqS.js` | `12.34 kB` | `4.19 kB` |
| `dist/assets/ConfigSheet-k-mwu1cm.js` | `30.49 kB` | `6.77 kB` |
| CodeMirror language chunks (`7` files) | `265.63 kB` | `105.04 kB` |

---

## 3. On-Disk Per-Hunk Revert Verification

Before clicking the first `Reject` button in `Diffs` (`390x844`), `src/hello.ts` had two separated hunks:
- Hunk 1: `"hello"` → `"hello v1.1"`
- Hunk 2: `"bye"` → `"see ya"`

After tapping the first **Reject** control:
- Toast displayed: `Reverted hunk (src/hello.ts)`
- Remaining hunk controls dropped from `2` to `1`
- Reading `/home/vscode/projects/v1-1-ui-test/src/hello.ts` directly on disk confirmed:
  - Line 1 reverted to `export const greeting = "hello";`
  - Line 12 preserved `export const farewell = "see ya";`

---

## 4. Browser Subagent Evidence

- Target URL: `http://localhost:8787` (host-verified origin; `0` blocked origins)
- Viewport: `390x844` | Horizontal overflow: `0` (`390.4px` DPI-rounded width) | Console/page/CORS/network errors: `0` (`38` captured requests)
- Host-verified screenshot (Chat tab at `390x844` showing `Artifacts` button, attached `Browser Errors (1)` context chip, and `Diffs` badge `1` matching the 1 remaining modified hunk):
  `C:/Users/ojas0/.gemini/antigravity/brain/edbcd721-3e19-457f-b74e-001a8e1b717e/browser_evidence/2f263485-f00c-431f-af18-a86a42d1a022/final_step_16.png`

---

## 5. Files Created / Updated in `v1.1`

### Devcontainer & Docs
- [.devcontainer/devcontainer.json](file:///c:/MobileAntigravityIDE/.devcontainer/devcontainer.json) — Switched to public prebuilt `ghcr.io/inertgold/mobile-antigravity-ide-devbox:latest`
- [.devcontainer/README.md](file:///c:/MobileAntigravityIDE/.devcontainer/README.md) — Updated prebuilt default docs & local-build override snippet
- [README.md](file:///c:/MobileAntigravityIDE/README.md) — Added 1-click GitHub Codespaces badge, `test:v1-1` documentation, and updated measured bundle/test metrics
- [docs/v1-1-walkthrough.md](file:///c:/MobileAntigravityIDE/docs/v1-1-walkthrough.md) — This report

### Backend (`bridge/`)
- [bridge/src/db/store.ts](file:///c:/MobileAntigravityIDE/bridge/src/db/store.ts) — Transactional `deleteProject()` removing checkpoints, events, sessions, and project rows safely under `foreign_keys = ON`
- [bridge/src/ws/hub.ts](file:///c:/MobileAntigravityIDE/bridge/src/ws/hub.ts) — Added `closeSession()` for deleted projects
- [bridge/src/acp/manager.ts](file:///c:/MobileAntigravityIDE/bridge/src/acp/manager.ts) — Added `shutdownProject()` to cancel permissions and reap ACP child processes
- [bridge/src/git/checkpoints.ts](file:///c:/MobileAntigravityIDE/bridge/src/git/checkpoints.ts) — Added `deleteProjectRepo()` jailed inside `checkpointsDir`
- [bridge/src/runtime/process-manager.ts](file:///c:/MobileAntigravityIDE/bridge/src/runtime/process-manager.ts) — Added `stopProject()` to stop and prune dev servers belonging to a deleted project
- [bridge/src/runtime/preview-errors.ts](file:///c:/MobileAntigravityIDE/bridge/src/runtime/preview-errors.ts) — In-memory ring buffer (`25`/project) + secret redaction + ~30-line `capture.js` snippet
- [bridge/src/config/manager.ts](file:///c:/MobileAntigravityIDE/bridge/src/config/manager.ts) — Added jailed Skills CRUD (`.agent/skills/<name>/SKILL.md`) with frontmatter description extraction and symlink/traversal rejection
- [bridge/src/types.ts](file:///c:/MobileAntigravityIDE/bridge/src/types.ts) — Added Skills, Artifacts, and Preview Error Zod schemas & types
- [bridge/src/index.ts](file:///c:/MobileAntigravityIDE/bridge/src/index.ts) — Wired `PreviewErrorBuffer`
- [bridge/src/server.ts](file:///c:/MobileAntigravityIDE/bridge/src/server.ts) — Auto-pruning `syncProjectsFromDisk` + `resolveStoredProject` (`404` instead of `500`), `DELETE /api/projects/:name`, `GET /api/projects/:name/archive`, `POST /api/keepalive`, `/api/config/skills`, `/api/artifacts`, `/api/artifacts/content`, and strictly CORS-scoped `/api/preview/capture.js` & `/api/preview/errors`
- [bridge/scripts/test-v1-1.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/test-v1-1.ts) — 10-check `v1.1` automated verification suite

### Frontend (`app/`)
- [app/src/types.ts](file:///c:/MobileAntigravityIDE/app/src/types.ts), [app/src/lib/api.ts](file:///c:/MobileAntigravityIDE/app/src/lib/api.ts), [app/src/lib/cache.ts](file:///c:/MobileAntigravityIDE/app/src/lib/cache.ts) — `v1.1` types, REST helpers, `removeCachedProject()`
- [app/src/store/useIdeStore.ts](file:///c:/MobileAntigravityIDE/app/src/store/useIdeStore.ts) — 60s active-turn keepalive interval strictly while `running`/`awaiting_approval`, `deleteProject()`, `artifactsOpen`, `resolvedDiffKeys`, `applyExternalFileSave()`, `browser_error` chip prompt formatting
- [app/src/components/TopBar.tsx](file:///c:/MobileAntigravityIDE/app/src/components/TopBar.tsx) & [app/src/components/DeleteProjectModal.tsx](file:///c:/MobileAntigravityIDE/app/src/components/DeleteProjectModal.tsx) — Compact **Archive (.tar.gz)** & **Delete** project actions with typed-name confirmation modal
- [app/src/components/DiffsPreviewTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/DiffsPreviewTab.tsx) & [app/src/index.css](file:///c:/MobileAntigravityIDE/app/src/index.css) — Custom mobile-friendly `@codemirror/merge` per-hunk Accept/Reject buttons (removed `EditorState.readOnly` so programmatic revert dispatches work cleanly), auto-save via `PUT /api/file`, working-tree git diff integration, **Revert File** / **Accept All**, and Preview **Browser Errors (N)** panel with **Copy Script Tag**, **Clear**, and **Send to Antigravity**
- [app/src/components/ConfigSheet.tsx](file:///c:/MobileAntigravityIDE/app/src/components/ConfigSheet.tsx) — Added 4th **Skills** tab (`grid-cols-4`: `.env`, `Rules`, `Skills`, `MCP`)
- [app/src/components/ArtifactViewer.tsx](file:///c:/MobileAntigravityIDE/app/src/components/ArtifactViewer.tsx) — Lazy-loaded zero-dependency XSS-safe Markdown & inline SVG Mermaid flowchart/sequence viewer (`4.19 kB` gz)
- [app/src/components/ChatTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/ChatTab.tsx) — Compact **Artifacts** drawer trigger & `browser_error` context chip styling
- [app/src/App.tsx](file:///c:/MobileAntigravityIDE/app/src/App.tsx) — Mounted lazy `ArtifactViewer`, `DeleteProjectModal`, and unified Diffs tab badge count
- [package.json](file:///c:/MobileAntigravityIDE/package.json), [bridge/package.json](file:///c:/MobileAntigravityIDE/bridge/package.json) — Wired `test:v1-1` into `test:bridge` and `test:all`

---

**Stopped after `v1.1` verification & GitHub push.** Codespace remains stopped.
