# Phase 1A Walkthrough — Real-Device UI Polish, Shadow-Git Turn Rewind, File Tree CRUD & Mobile Git Control

**Status:** **PASS**
**Date:** 2026-12-29
**Scope:** Phase 1A only (verified locally against `agy-gate1` on `http://localhost:8787`; GitHub Codespace kept stopped)

> Prior to Phase 1A work, the untracked `docs/gate4-walkthrough.md` report was committed cleanly as `913314b` (`docs: add Phase 0 Gate 4 Codespaces walkthrough`) and pushed to `origin main`.

---

## 1. Pass / Fail Matrix

| Check | Result | Evidence |
| :--- | :---: | :--- |
| TypeScript check (`bridge/` & `app/`) | PASS | `bun run --cwd bridge typecheck` (`BRIDGE_TSC_OK`) and `bun run --cwd app typecheck` (`APP_TSC_OK`) exit `0` |
| Production build (`app/dist`) & bundle budget | PASS | `vite build` built in `2.04s`; initial payload **`214.52 kB` gzipped** (`35.48 kB` under `< 250 kB` target) |
| Shadow-Git Checkpoint & Rewind backend (`test-phase1a.ts`) | PASS | Pre-turn snapshot stored isolated at `~/.mobile-agy-ide/checkpoints/<project>.git`; preview reports `modify`/`restore`/`delete`; rewind restores edited & deleted files, removes newly created files, prunes empty parent dirs, preserves `node_modules/`, and leaves project `.git/` log & refs byte-for-byte unchanged |
| File CRUD & Jail security (`test-phase1a.ts`) | PASS | `create` (file/dir, 409 dup check), `rename` (blocks moving dir into itself), `delete` (file & recursive dir); rejects traversal (`..`), symlink parent escapes, root deletion (`.`), and `.git`/`.git/config` mutations (`PUT`, `create`, `rename`, `delete`) |
| Jailed Git Control API (`test-phase1a.ts`) | PASS | Non-git folder returns `initialized: false`; `POST /api/git/init` creates safe default `.gitignore` (`.env`, `.env.*`, `!.env.example`, `*.key`, `*.pem`, `node_modules/`); stage/unstage, commit (fallback author `dev@antigravity.local`), diff (`unifiedDiff` + `oldText`/`newText`), branch create/switch, structured `NO_REMOTE` errors on push/pull, and shell/flag injection safety (`$(touch ...)`, `--upload-pack=evil`, `--output=/tmp/pwn`) |
| Backend suite total (`bridge/scripts/test-phase1a.ts`) | PASS | **`17 / 17` checks passed** |
| Browser Subagent (`390x844`): Idle `Ready` pill & typography | PASS | `phase1a-ui-test` (0 sessions) showed **`Ready`** (NOT `Offline`); transitioned to **`Connected`** once chat started; `body` computed font stack `system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif` |
| Browser Subagent (`390x844`): Header pills & horizontal overflow | PASS | Zero horizontal overflow (`390.4px`); all 4 header pills fit on one row (`project-selector` `8..130`, `git-badge-btn` `210.2..262.9`, `quota-pill` `266.9..325.8`, `ws-status-pill` `329.8..382.4`) |
| Browser Subagent (`390x844`): Symbol bar & top toast | PASS | Symbol bar order: `Tab`, `Undo`, `Redo`, `{`, `}`, `(`, `)`, `[`, `]`, `=>`, `/`, `;`, `"`, `'`; `"Saved notes.txt"` toast anchored at top (`y=54..89.6`), never overlapping symbol bar (`y=747.2..787.2`) |
| Browser Subagent (`390x844`): File Tree CRUD | PASS | Created `tmp-folder`, created & edited `notes.txt` (`phase1a-crud-ok`), saved, renamed to `notes-v2.txt`, deleted `tmp-folder` via confirmation banner; dirty count updated to `1` |
| Browser Subagent (`390x844`): Mobile Git Control Sheet | PASS | Opened `notes-v2.txt` unified diff (`phase1a-crud-ok`), staged, committed `add notes-v2` (`888f1f9`), verified `Working tree clean.` and dirty badge cleared |
| Browser Subagent (`390x844`): 1 Chat prompt, file chip & Rewind | PASS | Single prompt edited `hello.js` (`Done · 6.4s`); clickable `hello.js` markdown file chip jumped to Code tab (`"rewound-test"`); Rewind sheet listed `hello.js` (`REVERT`); confirmed rewind (`Rewound 1 file to checkpoint e83abbb`); verified `hello.js` reverted to `export const greeting = "hello";` both in UI and on disk inside `agy-gate1` |
| Project `.git/` isolation check on disk | PASS | `git log --all --oneline` inside `phase1a-ui-test` contains only `888f1f9 add notes-v2` and `f073cbf initial commit`; shadow ref isolated at `~/.mobile-agy-ide/checkpoints/phase1a-ui-test.git/refs/agy-checkpoints/cp_my7v0qmm_3d4ee4a8` |

---

## 2. Production Bundle Sizes (`vite build` + `app/dist`)

Built inside `agy-gate1` with Vite `v6.4.6` (`bun 1.5.0`):

### Initial Page Load

| Asset | Raw Size | Gzip Size |
| :--- | ---: | ---: |
| `index.html` | `1.23 kB` | `0.57 kB` |
| `assets/index-m_3j1xDg.css` | `41.39 kB` | `7.61 kB` |
| `assets/index-DuyDVF5R.js` | `323.59 kB` | `94.64 kB` |
| `assets/cm-7MVxV0zA.js` | `306.17 kB` | `99.73 kB` |
| `assets/merge-BXulotKz.js` | `20.27 kB` | `7.61 kB` |
| `assets/react-DHz4kLit.js` | `12.46 kB` | `4.36 kB` |
| **Initial JS Total** | **`662.49 kB`** | **`206.34 kB`** |
| **Initial Load Total (JS + CSS + HTML)** | **`705.11 kB`** | **`214.52 kB`** |

### Lazy-Loaded CodeMirror Language Chunks

| Chunk | Raw Size | Gzip Size |
| :--- | ---: | ---: |
| `assets/dist-BjMUd5-4.js` | `2.42 kB` | `1.50 kB` |
| `assets/index-DiR67Puc.js` | `8.36 kB` | `3.61 kB` |
| `assets/index-DVJkbdsy.js` | `27.07 kB` | `8.97 kB` |
| `assets/dist-GN6jtv6n.js` | `28.25 kB` | `12.43 kB` |
| `assets/dist-BxYtJkaw.js` | `28.85 kB` | `11.64 kB` |
| `assets/dist-DWDlNAjb.js` | `44.60 kB` | `18.35 kB` |
| `assets/dist-BkLVVmyH.js` | `45.60 kB` | `15.77 kB` |
| `assets/dist-g7wPHqQB.js` | `87.10 kB` | `33.54 kB` |
| **Lazy Total** | **`272.25 kB`** | **`105.81 kB`** |
| **All `app/dist` Combined** | **`977.36 kB`** | **`320.33 kB`** |

---

## 3. Notable Findings & Bugs Caught During Verification

1. **Git ignored pathspec quirk in Shadow-Git:** Passing explicit negative pathspecs (`git add -A -- . :!node_modules/`) caused Git 2.39.5 to exit `1` whenever a project `.gitignore` also ignored `node_modules/`. Fixed by relying on `<shadowRepo>/info/exclude` (rewritten before every snapshot) with plain `git add -A`.
2. **Default branch consistency (`main`):** `POST /api/projects` now runs `git init -q -b main` (falling back to `git init -q`) so newly created projects match `POST /api/git/init` on `main`.
3. **Observed `GET /api/usage` timeout (`502`):** During verification, `agy usage --json` took longer than `AgyCliService`'s `15s` timeout (`502 Bad Gateway`; quota pill safely rendered `— / —` with zero UI breakage). Candidate follow-up for Phase 1B: kill process group cleanly on timeout and consider caching stale usage or increasing timeout slightly.
4. **Initial pre-settle `/api/health`:** Browser Subagent noted 1 aborted (`status: 0`) initial `/api/health` request during mount before settling to `Ready` (`0` console errors, `0` page errors, `0` CORS errors across 50 requests).
5. **Memory Footprint (`agy-gate1`):** Bridge idle RSS `49.93 MiB`; active RSS (`1` live `agy` session) `55.63 MiB` (`agy acp --stdio`: ~`290 MiB`).

---

## 4. Browser Subagent Evidence

- Target URL: `http://localhost:8787` (host-verified origin; `0` blocked origins)
- Console errors: `0` | Page errors: `0` | CORS errors: `0`
- Host-verified screenshot (Code tab at `390x844` showing compact 4-pill header, `hello.js` reverted to `export const greeting = "hello";`, `Tab`/`Undo`/`Redo` + brackets at front of Symbol Bar, `Diffs` badge `1`):
  `C:/Users/ojas0/.gemini/antigravity/brain/ab48e4eb-8f56-43b0-a48b-d9f6ee2cf06d/browser_evidence/9d533737-8dbb-4c45-adad-279013d8ab5f/final_step_24.png`

---

## 5. Files Created / Updated in Phase 1A

### Backend (`bridge/`)
- [bridge/src/config.ts](file:///c:/MobileAntigravityIDE/bridge/src/config.ts) — Added `checkpointsDir`
- [bridge/src/types.ts](file:///c:/MobileAntigravityIDE/bridge/src/types.ts) — Added Checkpoint, File CRUD, Git schemas & types
- [bridge/src/db/store.ts](file:///c:/MobileAntigravityIDE/bridge/src/db/store.ts) — Added `checkpoints` SQLite table & queries
- [bridge/src/fs/jail.ts](file:///c:/MobileAntigravityIDE/bridge/src/fs/jail.ts) — Added `isProtectedGitPath`, `assertNotProtectedPath`, `resolveNoFollowInProjectJail`
- [bridge/src/git/checkpoints.ts](file:///c:/MobileAntigravityIDE/bridge/src/git/checkpoints.ts) — Isolated Shadow-Git checkpoint & rewind engine (`GIT_DIR` + `GIT_WORK_TREE` + `info/exclude`)
- [bridge/src/git/service.ts](file:///c:/MobileAntigravityIDE/bridge/src/git/service.ts) — Jailed Git service (`Bun.spawn(["git", ...])` argument arrays, default `.gitignore` on `init`, fallback author, branch validation, structured remote errors, sensitive file detection)
- [bridge/src/acp/manager.ts](file:///c:/MobileAntigravityIDE/bridge/src/acp/manager.ts) — Pre-turn checkpoint creation + `checkpoint_created` / `session_rewound` events
- [bridge/src/server.ts](file:///c:/MobileAntigravityIDE/bridge/src/server.ts) — Checkpoints/rewind, File CRUD (`create`/`rename`/`delete`), and Git REST endpoints; `.git` write protection on `PUT /api/file`; `git init -q -b main` on project creation
- [bridge/src/index.ts](file:///c:/MobileAntigravityIDE/bridge/src/index.ts) — Wired `ShadowCheckpointManager` and `JailedGitService`
- [bridge/scripts/test-phase1a.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/test-phase1a.ts) — 17-check Phase 1A automated verification script

### Frontend (`app/`)
- [app/index.html](file:///c:/MobileAntigravityIDE/app/index.html) — Added `interactive-widget=resizes-content` and `font-sans`
- [app/src/index.css](file:///c:/MobileAntigravityIDE/app/src/index.css) — Explicit `system-ui` sans-serif & monospace stacks
- [app/src/types.ts](file:///c:/MobileAntigravityIDE/app/src/types.ts) — Added `ready` WS state, Checkpoint, File CRUD, and Git types
- [app/src/lib/api.ts](file:///c:/MobileAntigravityIDE/app/src/lib/api.ts) — API client helpers for checkpoints, rewind, file CRUD, and Git endpoints
- [app/src/lib/cache.ts](file:///c:/MobileAntigravityIDE/app/src/lib/cache.ts) — Added cache eviction helpers for renamed/deleted files
- [app/src/lib/events.ts](file:///c:/MobileAntigravityIDE/app/src/lib/events.ts) — Associated `checkpoint_created` with completed turns and parsed `session_rewound`
- [app/src/store/useIdeStore.ts](file:///c:/MobileAntigravityIDE/app/src/store/useIdeStore.ts) — `bridgeReachable` / `ready` pill logic, File CRUD actions, Git actions, Rewind action
- [app/src/components/TopBar.tsx](file:///c:/MobileAntigravityIDE/app/src/components/TopBar.tsx) — Calm teal `Ready` pill + compact Git branch/dirty badge button
- [app/src/components/SimpleMarkdown.tsx](file:///c:/MobileAntigravityIDE/app/src/components/SimpleMarkdown.tsx) — Clickable `file://` chips jumping to Code tab + unbroken inline code pills
- [app/src/components/ChatTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/ChatTab.tsx) — Tool-call JSON overflow fix, turn **Rewind** trigger, `session_rewound` chip
- [app/src/components/RewindSheet.tsx](file:///c:/MobileAntigravityIDE/app/src/components/RewindSheet.tsx) — Confirmation bottom sheet listing preview changes before rewind
- [app/src/components/CodeTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/CodeTab.tsx) — `visualViewport`-anchored Symbol Bar (`Tab`, `Undo`, `Redo` + brackets first + scroll fade), crisp `ask-antigravity-pill` paint, `+ File`/`+ Folder`/Rename/Delete drawer controls
- [app/src/components/GitSheet.tsx](file:///c:/MobileAntigravityIDE/app/src/components/GitSheet.tsx) — Mobile Git Control bottom sheet (init, branch switch/create, pull/push, sensitive-file staging warning, stage/unstage, commit, inline `@codemirror/merge` diff view)
- [app/src/App.tsx](file:///c:/MobileAntigravityIDE/app/src/App.tsx) — Top-anchored toast banner + mounted `GitSheet`

### Repo Root & Security Hygiene
- [.gitignore](file:///c:/MobileAntigravityIDE/.gitignore) — Added `*.key` and `*.pem` (alongside `.env`, `.env.*`, `!.env.example`, `*.db*`, `.gemini/`, `node_modules/`, `app/dist/`, `*.log`, `acp-server-*.log`)
- [package.json](file:///c:/MobileAntigravityIDE/package.json), [bridge/package.json](file:///c:/MobileAntigravityIDE/bridge/package.json) — Added `test:phase1a` script
- [docs/phase1a-walkthrough.md](file:///c:/MobileAntigravityIDE/docs/phase1a-walkthrough.md) — This report

---

**Stopped after Phase 1A verification & GitHub push.** Codespace remains stopped.
