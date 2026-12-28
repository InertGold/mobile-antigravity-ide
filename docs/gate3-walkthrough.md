# Gate 3 Walkthrough — Lightweight 3-Tab Mobile UI, CodeMirror 6 & Inline Diffs

**Status:** **PASS**
**Date:** 2026-12-29
**Scope:** Phase 0C — Gate 3 only (local verification against `http://localhost:8787`; GitHub Codespaces push deferred to Phase 0D)

> Gate 3 builds the lightweight React 19 + Vite + Tailwind CSS v4 + Zustand + `idb-keyval` + CodeMirror 6 mobile IDE SPA in `app/`, serves `app/dist/` from the same origin via the Hono v5 bridge on port `8787` inside `agy-gate1`, and verifies the full end-to-end mobile workflow at `390x844` using the Browser Subagent.

---

## 1. Pass / Fail Matrix

| Check | Result | Evidence |
| :--- | :---: | :--- |
| TypeScript check (`bridge/` & `app/`) | PASS | `bun run --cwd bridge typecheck` (`BRIDGE_TSC_OK`) and `bun run --cwd app typecheck` (`APP_TSC_OK`) exit `0` |
| Production build (`app/dist`) | PASS | `vite build` completed in `1.99s`; initial payload **`204.33 kB` gzipped** (under `< 250 KB` target) |
| Same-origin serving & container port `8787` | PASS | Recreated `agy-gate1` with `-p 127.0.0.1:8787:8787` reusing `agy-devbox-projects` & `agy-devbox-gemini`; `agy login --status` exited `0`; `/`, `/manifest.webmanifest`, `/assets/*.css`, `/assets/*.js`, and `/api/health` return `200` with proper MIME types |
| `docker/Dockerfile` updated for `app/dist` | PASS | Installs workspace manifests (`bridge` + `app`), runs `bun install`, builds `app/dist`, exposes `8787`, starts bridge from `/home/vscode/ide` |
| Mobile viewport (`390x844`) overflow check | PASS | All 3 tabs (`Chat`, `Code`, `Diffs` + `Preview` sub-tab) report `html`/`body` width `390.4px` (1.25x DPI rounding of `390px`) with zero horizontal page overflow |
| Zero console / page / CORS / HTTP errors | PASS | `0` console errors, `0` uncaught page errors, `0` CORS errors, `0` HTTP 4xx/5xx responses (only StrictMode initial mount abort `status: 0` immediately succeeded by HTTP `200`) |
| Header project selector & quota pill | PASS | Selected `gate3-mobile-test`; quota pill loaded live from `/api/usage` (`70% / 84%`, then `69% / 84%` after reload); WS pill showed `Connected` |
| Live prompt + dynamic Permission Card (`echo gate3-ok`) | PASS | Single prompt triggered `run_command` (`echo gate3-ok`) & `hello.js` edit; dynamic buttons rendered (`"Allow"` with `optionId: "allow"` / `kind: "allow_once"`, `"Deny"` with `optionId: "deny"` / `kind: "reject_once"`); clicked allow, exited `0`, printed `gate3-ok`, turn completed (`Done · 21.6s`) |
| Unified inline diff (`@codemirror/merge`) | PASS | Diffs tab badge showed `1`; rendered `unifiedMergeView` for `hello.js` (`+2 -2`: `"hello "` → `"Hi, "`, `"1.0.0"` → `"1.1.0"`) with jump button to open in Code |
| CodeMirror 6 edit, Save & reload persistence | PASS | `.cm-content` has `autocorrect="off"`, `autocapitalize="off"`, `spellcheck="false"`; appended `// gate3-saved`, dirty dot appeared, Save cleared dot & persisted across full page reload (confirmed on disk inside `agy-devbox-projects`) |
| Selection → "Ask Antigravity" context chip | PASS | Selecting lines 1–2 surfaced `Ask Antigravity (L1-2)` pill; clicking switched to Chat tab with `hello.js:1-2` chip attached above composer |

---

## 2. Production Bundle Sizes (`vite build` + `app/dist`)

Built with Vite `v6.4.6` inside `agy-gate1` (`bun 1.5.0`). Language extensions are lazy-loaded per file extension so only the core editor and merge view ship in the initial load.

### Initial Page Load (referenced by `app/dist/index.html`)

| Asset | Role | Raw Size | Gzip Size |
| :--- | :--- | ---: | ---: |
| `index.html` | App shell + PWA manifest tags | `1.18 kB` | `0.55 kB` |
| `assets/index-C7cX08NO.css` | Tailwind CSS v4 + CodeMirror mobile rules | `31.19 kB` | `6.15 kB` |
| `assets/index-LaatFy8f.js` | React 19 app, Zustand, `idb-keyval`, `lucide-react`, UI | `282.76 kB` | `85.93 kB` |
| `assets/cm-7MVxV0zA.js` | CodeMirror 6 core + One Dark theme | `306.17 kB` | `99.73 kB` |
| `assets/merge-RgljELUJ.js` | `@codemirror/merge` (`unifiedMergeView`) | `20.27 kB` | `7.61 kB` |
| `assets/react-DHz4kLit.js` | React core chunk | `12.46 kB` | `4.36 kB` |
| **Initial JS Total** | | **`621.66 kB`** | **`197.63 kB`** |
| **Initial CSS Total** | | **`31.19 kB`** | **`6.15 kB`** |
| **Initial Load Total (JS + CSS + HTML)** | | **`654.03 kB`** | **`204.33 kB`** |

### Lazy-Loaded CodeMirror Language Chunks (fetched on demand)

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
| **All `app/dist` Combined** | **`926.28 kB`** | **`310.14 kB`** |

*(Exact `System.IO.Compression.GZipStream` Optimal byte measurements on `app/dist` match Vite's gzip reporting within ~1 kB across all files.)*

---

## 3. Browser Subagent Verification Results (`390x844`)

Target URL: `http://localhost:8787` (host-verified visited origin; `0` blocked origins).

1. **Header & Quota Pill:**
   - Selected seeded project `gate3-mobile-test`.
   - Quota pill transitioned from `— / —` to `70% / 84%` after `/api/usage` completed (`69% / 84%` after page reload).
   - WebSocket status pill showed `Connected`.
2. **Chat & Dynamic Approvals (1 prompt turn total):**
   - Prompt: `Edit hello.js to change "hello " to "Hi, " and change version to "1.1.0". Also run the command: echo gate3-ok`
   - Permission Card rendered dynamically from `options[]`:
     - `Allow` (`data-testid="perm-btn-allow"`, `data-option-kind="allow_once"`)
     - `Deny` (`data-testid="perm-btn-deny"`, `data-option-kind="reject_once"`)
   - Approved both the `hello.js` edit and `echo gate3-ok` (`exit_code: 0`, output `gate3-ok`); turn completed with `Done · 21.6s`.
3. **Diffs & Preview Tab:**
   - `Diffs` tab badge displayed `1` and rendered `@codemirror/merge` `unifiedMergeView` (`364.8px` wide inside `390.4px` viewport) showing `+2 -2` for `hello.js`.
   - Checked `Preview` sub-tab (`390.4px` width, zero horizontal overflow), returned to `Diffs`, and tapped `Code` button to open `hello.js`.
4. **Code Tab (CodeMirror 6):**
   - Verified `.cm-content` attributes: `autocorrect="off"`, `autocapitalize="off"`, `spellcheck="false"`, `contenteditable="true"`.
   - Appended `// gate3-saved` → dirty dot appeared and `Save` enabled → tapped `Save` → dirty dot cleared, toast `"Saved hello.js"` appeared.
   - Full page reload → opened `hello.js` → confirmed `// gate3-saved` persisted (also verified directly inside `agy-devbox-projects`).
   - Selected lines 1–2 → `Ask Antigravity (L1-2)` pill appeared and clicked → switched to Chat tab with `hello.js:1-2` context chip docked above composer (confirmed visually in host-verified screenshot `final_step_23.png`).

### Mobile Layout / UI Quirks Found (for Phase 1 Polish)

1. **Toast placement over Symbol Bar:** The `"Saved hello.js"` toast (`bottom-[72px]`) overlaps the sticky thumb symbol accessory bar while visible in the Code tab; shifting it upward (or top-anchored under header) in Code tab avoids covering `{ } ( )` keys.
2. **Symbol bar scroll discoverability:** Horizontal scroll works cleanly with zero page overflow, keeping `Tab`, `Undo`, and `Redo` offscreen until scrolled right. Consider subtle edge fade or reordering frequently used keys (`Tab`/`Undo`) closer to center.
3. **Markdown links in Chat:** `SimpleMarkdown` currently formats inline code, bold, and fenced code blocks, leaving markdown file links such as `[hello.js](file:///...)` as literal text; converting them to tappable Code-tab file openers is a great Phase 1 enhancement.
4. **Selection pill paint timing:** During automated screenshot capture, `ask-antigravity-pill` was present/clickable in the DOM (`isVisible() === true`, valid `boundingBox`) immediately after selection, though its first paint frame lagged a single animation frame (`transition-transform`). Removing initial enter transition delay keeps it instantaneous.
5. **Sub-tab `scrollWidth` inspection note:** `page.evaluate` is disabled in the browser subagent sandbox, so overflow checks used element `boundingBox()` dimensions (`390.4 x 844`) plus visual inspection across all tabs; `document.documentElement.scrollWidth <= clientWidth` can also be double-checked during real Android testing in Gate 4.
6. **StrictMode dev-free check:** Browser network logs showed initial canceled (`status: 0`) fetches on mount immediately retried as `200` — confirm no unexpected abort warnings in production (note: Vite production build disables React StrictMode double-effects, so `status: 0` may be fast navigation/reload cancellations on `/api/usage` or `/api/file`).

### Host-Verified Screenshot

- Latest verified capture (Chat tab with `gate3-mobile-test`, `69% / 84%`, `Connected`, completed `hello.js` + `echo gate3-ok` turn, `hello.js:1-2` composer chip, bottom 3-tab bar with `Diffs` badge `1`):
  `C:/Users/ojas0/.gemini/antigravity/brain/761095c2-6864-41a0-9780-ed7df7876504/browser_evidence/87ad96e2-1d32-44bc-8913-3c177069b771/final_step_23.png`

---

## 4. Bridge + UI Combined Memory Footprint (RSS)

Measured live inside `agy-gate1` after Gate 3 verification via `GET /api/health`, `ps -eo pid,ppid,rss,comm,args`, and `docker stats --no-stream`:

| Process / Scope | RSS | Notes |
| :--- | ---: | :--- |
| Bridge idle (`0` active sessions, serving `app/dist`) | **`52.14 MiB`** | `6.08 MiB` heap used |
| Bridge active (`1` live session, serving `app/dist` + `/api` + `/ws`) | **`56.96 MiB`** | `58,824 KB` (`ps`), `7.20 MiB` heap used |
| `bun run --cwd bridge start` parent wrapper | `6.85 MiB` | `7,012 KB` (`ps`) |
| `agy acp --stdio` child (`1` live session) | **`285.96 MiB`** | `292,824 KB` (`ps`) |
| **Combined Bridge + 1 Active `agy` Session RSS** | **`~349.8 MiB`** | **`~4.3%`** of an 8 GB Codespace |
| Full container (`docker stats --no-stream`) | **`383.3 MiB / 7.4 GiB`** | **`5.06%`** total RAM |

---

## 5. Files Created / Updated in Phase 0C

- Root & Docker:
  - [package.json](file:///c:/MobileAntigravityIDE/package.json) — Added `"app"` workspace, `dev:app`, `build:app`, updated `typecheck`
  - [docker/Dockerfile](file:///c:/MobileAntigravityIDE/docker/Dockerfile) — Copies `app/` manifest + sources, builds `app/dist`, exposes `8787`, runs bridge from `/home/vscode/ide`
- Frontend SPA (`app/`):
  - [app/package.json](file:///c:/MobileAntigravityIDE/app/package.json), [app/tsconfig.json](file:///c:/MobileAntigravityIDE/app/tsconfig.json), [app/vite.config.ts](file:///c:/MobileAntigravityIDE/app/vite.config.ts), [app/index.html](file:///c:/MobileAntigravityIDE/app/index.html)
  - [app/public/manifest.webmanifest](file:///c:/MobileAntigravityIDE/app/public/manifest.webmanifest), [app/public/icon.svg](file:///c:/MobileAntigravityIDE/app/public/icon.svg)
  - [app/src/index.css](file:///c:/MobileAntigravityIDE/app/src/index.css), [app/src/types.ts](file:///c:/MobileAntigravityIDE/app/src/types.ts), [app/src/main.tsx](file:///c:/MobileAntigravityIDE/app/src/main.tsx), [app/src/App.tsx](file:///c:/MobileAntigravityIDE/app/src/App.tsx)
  - [app/src/lib/api.ts](file:///c:/MobileAntigravityIDE/app/src/lib/api.ts), [app/src/lib/cache.ts](file:///c:/MobileAntigravityIDE/app/src/lib/cache.ts), [app/src/lib/events.ts](file:///c:/MobileAntigravityIDE/app/src/lib/events.ts), [app/src/lib/lang.ts](file:///c:/MobileAntigravityIDE/app/src/lib/lang.ts)
  - [app/src/store/useIdeStore.ts](file:///c:/MobileAntigravityIDE/app/src/store/useIdeStore.ts)
  - [app/src/components/TopBar.tsx](file:///c:/MobileAntigravityIDE/app/src/components/TopBar.tsx), [app/src/components/NewProjectModal.tsx](file:///c:/MobileAntigravityIDE/app/src/components/NewProjectModal.tsx), [app/src/components/SimpleMarkdown.tsx](file:///c:/MobileAntigravityIDE/app/src/components/SimpleMarkdown.tsx)
  - [app/src/components/ChatTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/ChatTab.tsx), [app/src/components/CodeTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/CodeTab.tsx), [app/src/components/DiffsPreviewTab.tsx](file:///c:/MobileAntigravityIDE/app/src/components/DiffsPreviewTab.tsx)

**Stopped after Gate 3 verification.** Did **not** push to GitHub Codespaces (Phase 0D). Ready to proceed to **Phase 0D — Gate 4 (GitHub Codespaces + real Android phone keyboard & screen-lock replay test)**.
