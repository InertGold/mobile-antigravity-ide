# v2.0 Walkthrough — Zero Gravity IDE Android APK Launcher

## Overview

Added the **Zero Gravity IDE** Android APK launcher in a self-contained `mobile-launcher/` workspace (leaving `bridge/`, `app/`, and root `package.json` untouched so existing `67/67` bridge tests and the `223.20 kB` gz web bundle remain unchanged), added the GitHub Actions APK build workflow, and rewrote `README.md` for end users.

## What Changed

### 1. Standalone Launcher App (`mobile-launcher/`)
- **Stack:** React 19, Vite 6, Tailwind CSS v4, Lucide icons, TypeScript 5.8, and **Capacitor 7** (`@capacitor/core@^7.6.11`, `@capacitor/cli@^7.6.11`, `@capacitor/android@^7.6.11`, `@capacitor/browser@^7.0.5`, `@capacitor/preferences@^7.0.4`, `@capacitor/clipboard@^7.0.4`).
  - *Why Capacitor 7:* `@capacitor/cli` v9 requires Node `>=24`, whereas Capacitor 7 supports Node `>=20` and Java 21, matching the CI workflow cleanly.
- **Capacitor config ([`capacitor.config.ts`](../mobile-launcher/capacitor.config.ts)):**
  - `appId: "io.github.inertgold.zerogravityide"`
  - `appName: "Zero Gravity"` (in-app display title: `Zero Gravity IDE`)
  - `webDir: "dist"`
  - `plugins.CapacitorHttp.enabled: true` (native HTTP bypasses CORS for GitHub Device Flow)
  - Dark `#0b101b` background across web and Android shell
- **Public config ([`src/config.ts`](../mobile-launcher/src/config.ts)):**
  - Defaults to public GitHub OAuth Device Flow Client ID `Ov23lihHfcMKO3NsEk3k` (overridable via `VITE_GITHUB_CLIENT_ID` or the collapsible **Advanced: Custom Client ID / Repo** panel).
  - Defaults to `InertGold/mobile-antigravity-ide`. Never stores or requests a client secret.

### 2. GitHub Device Flow & Codespaces Engine ([`src/github.ts`](../mobile-launcher/src/github.ts))
- Device Flow via `CapacitorHttp.request` (lazy-imported so unit tests run cleanly in pure Node):
  - `POST https://github.com/login/device/code` with `scope: "codespace read:user"`.
  - Polls `POST https://github.com/login/oauth/access_token`, honoring `interval`, `authorization_pending`, `slow_down`, `expired_token`, `access_denied`, and `AbortSignal` cancellation.
  - Persists tokens strictly on-device via `@capacitor/preferences` (never logged) and fetches `GET /user`.
- Codespaces lifecycle:
  - Matches `InertGold/mobile-antigravity-ide` (exact repo preferred, then forks named `mobile-antigravity-ide`).
  - Selects `basicLinux32gb` first (with lowest-cost 2-core fallback) and creates with `{ ref: "main", machine, display_name: "zero-gravity-ide", idle_timeout_minutes: 15 }`.
  - Wakes stopped workspaces, polls every `3s` with progress states (`Creating Devbox...` → `Waking Devbox...` → `Starting Bridge...` → `Ready`), opens `https://<name>-8787.app.github.dev` in fullscreen `@capacitor/browser` (`toolbarColor: "#0b101b"`), and stops running workspaces via **Stop Workspace (Save Free Hours)**.

### 3. Mobile-First Launcher UI ([`src/App.tsx`](../mobile-launcher/src/App.tsx))
- Palette anchored at `#0b101b` canvas with `#121926` surfaces and `#5b9dff` primary accent.
- **Welcome screen:** 3-step visual overview + **Sign in with GitHub** CTA + collapsible **Advanced: Custom Client ID / Repo** settings.
- **Device Code screen:** Large tappable code display (`XXXX - XXXX`) with 1-tap copy, **Open GitHub & Authorize** button, live polling indicator, and **Cancel**.
- **Devbox Dashboard:** GitHub avatar/username badge, status badge (`Available` / `Shutdown` / `Starting` / `No Devbox yet`), single primary CTA (**Create & Launch IDE** / **Wake & Open IDE** / **Open IDE**), secondary **Stop Workspace (Save Free Hours)** button when running, first-time Google sign-in tip, and **Sign Out**.

### 4. Android Native Project & CI APK Workflow
- Generated `mobile-launcher/android/` via `npx cap add android` and synced assets (`npx cap sync android`).
- Configured `#0b101b` splash, window, status bar, navigation bar, and adaptive icon background in `values/colors.xml`, `values/styles.xml`, and `values/ic_launcher_background.xml`.
- Set `android:allowBackup="false"` in `AndroidManifest.xml` so on-device tokens are excluded from automatic cloud backups.
- Updated `mobile-launcher/android/app/build.gradle` `versionName` to `"2.0.0"` (`compileSdkVersion = 35`, `targetSdkVersion = 35`, `minSdkVersion = 23`).
- Uncommented `*.jks` and `*.keystore` and added `app/build/` in `mobile-launcher/android/.gitignore`; reinforced root `.gitignore` with `*.keystore`, `*.jks`, `local.properties`, `android/app/build/`, `mobile-launcher/android/app/build/`, and `*.apk`.
- Added [`.github/workflows/build-android-apk.yml`](../.github/workflows/build-android-apk.yml) (Node 20 + Java 21 Temurin → `npm ci` → `typecheck` → `build` → `cap sync android` → `./gradlew assembleDebug` → `ZeroGravityIDE-android.apk` artifact + automatic GitHub Release upload on `v*` tags).

### 5. User-Friendly README ([`README.md`](../README.md))
- Retitled to **Zero Gravity IDE** with `$0 hosting` subtitle and independent open-source disclaimer.
- Added side-by-side **Download Android APK** and **Open in GitHub Codespaces** CTAs, 3-step overview, and 4-step Android / Browser quickstarts (no forced fork).
- Collapsed **Architecture**, **Local Docker Self-Hosting**, **Dev & Test Commands**, **Security & Privacy**, and **Measured Metrics & Project Structure** into `<details>` sections while keeping all existing metrics intact.

## Verification

- `npm run typecheck` (`tsc --noEmit` in `mobile-launcher/`): **PASS (0 errors)**
- `npm test` (`node --test src/github.test.ts` on Node `v24.19.0`): **14 / 14 PASS** (`Device Flow`, `slow_down`, `expired_token`, `access_denied`, abort, `basicLinux32gb` preference, 2-core fallback, repo/fork matching, port `8787` URL construction & validation, progress transitions, repo slug config validation)
- `npm run build` (`vite build` in `mobile-launcher/`): **PASS** (`dist/index.html` `0.37 kB` gz + CSS `3.91 kB` gz + JS `84.32 kB` gz = **`88.6 kB` gz total**)
- `npx cap sync android`: **PASS** (`@capacitor/browser@7.0.5`, `@capacitor/clipboard@7.0.4`, `@capacitor/preferences@7.0.4` linked)
- Browser Subagent preview at `390x844` (`http://127.0.0.1:4175/`): **PASS** — zero console/page errors, dark `#0b101b` background confirmed, Welcome screen rendered cleanly with zero horizontal overflow (`minLeft: 0`, `maxRight: 390.4`), and expanded Advanced panel verified (`Ov23lihHfcMKO3NsEk3k` placeholder, `InertGold/mobile-antigravity-ide` default repo, zero horizontal overflow).
- Scope check: `bridge/`, `app/`, and root `package.json` are unmodified.
- Note: Local Gradle compilation was not executed because the Android SDK build runs in GitHub Actions (`.github/workflows/build-android-apk.yml`).

## Next Steps (After Push)

- Trigger or verify the first **Build Android APK** run in GitHub Actions (push touching `mobile-launcher/**` or manual `workflow_dispatch`).
- When ready to publish a downloadable APK at `/releases/latest`, push a version tag (e.g., `git tag v2.0.0 && git push origin v2.0.0`).
