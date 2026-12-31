# Changelog

All notable changes to **Zero Gravity IDE** (`mobile-antigravity-ide`) are documented in this file.

Headings follow `## [vX.Y.Z]` so `.github/workflows/build-android-apk.yml` can automatically extract release notes for each pushed tag.

## [v1.2.2.1] - 2026-12-31

- **Android Launcher (`versionCode 12`):** Show an immediate one-time setup notice inside the Codespace card status strip the instant `+ Create Workspace` is tapped (`Creating your Devbox (one-time setup)` — `Usually takes 2–3 minutes the first time. Future wakes take ~20–30s.`), styled with an amber accent matching `● CREATING`.
- **Android Launcher:** Enter the creating state optimistically before `createCodespace` requests complete, ignore late failures after `Stop waiting`, and guard `isWorking` cleanup by controller identity so a canceled request cannot clear a newer run.
- **Versioning:** Set `versionName` and `LAUNCHER_VERSION` to `1.2.2.1` while keeping `mobile-launcher/package.json` and `package-lock.json` at semver `1.2.2` for clean `npm ci`.

## [v1.2.2] - 2026-12-31

- **Android Launcher (`versionCode 11`):** Switch Codespace creation from `POST /repos/{owner}/{repo}/codespaces` to `POST /user/codespaces` using `repository_id` resolved via `GET /repos/{owner}/{repo}`, fixing `403 Must have admin rights to Repository.` during `+ Create Workspace` without adding `repo`/`public_repo` scopes.
- **Android Launcher:** Fall back to `basicLinux32gb` when `GET /repos/{owner}/{repo}/codespaces/machines` returns `403` or `404`, while still propagating other errors (such as `401` and `500`).
- **Android Launcher:** Enrich `GitHubApiError` with `endpoint`, `oauthScopes`, and `acceptedOAuthScopes` via case-insensitive header lookup and include them in formatted `403` error messages; align `mobile-launcher` `package.json` and `package-lock.json` to `1.2.2`.
- **Docs:** Streamline `README.md` layout, add live badges, and remove internal audit notes.

## [v1.2.1] - 2026-12-31

- **Android Launcher:** Precision dark telemetry UI with bundled Plus Jakarta Sans and JetBrains Mono fonts, transparent Zero Gravity header logo, updated Android adaptive icons and splash assets, refined login screen hierarchy, accordion/footer spacing fixes, bottom safe-area clearance, and live waking/connecting status overrides.
- **Android Launcher:** Default Codespace idle timeout to `60m`, request `cache: "no-store"` on status fetches, refresh live status on app resume, poll active non-`ShuttingDown` workspaces every 30s in the foreground, and recover cleanly when stopping an already-stopped or removed workspace.
- **Web IDE & Bridge:** Same-origin reverse proxy on `:8787` with 1-tap localhost preview links and anti-inception guard, bridge crash fix with auto-restart watchdog, dark git branch picker, grouped model and effort picker, Request Review/Auto command mode, collapsible diffs, `Proceed` hang fix, bun static server preset, auto-titled chats, active model/effort pill, live permission approval payload/resync with pinned Allow/Deny bar, bottom-sheet usage/folder/thread switchers, decluttered top bar, GFM chat table rendering, and compact preview toolbar.
- **Docs:** Refresh `README.md` with Zero Gravity branding, `v1.2.1` screenshot gallery, architecture notes, and `60m` auto-stop documentation; clean up dev walkthroughs.

## [v1.2.0.2] - 2026-12-30

- **CI & Android:** Build signed release APKs in `.github/workflows/build-android-apk.yml` using `ANDROID_KEYSTORE_*` secrets, verify signatures with `apksigner`, and always remove the temporary keystore after build.
- **Android Launcher:** Replace the launcher icon with the custom Zero Gravity adaptive icon and add `ShuttingDown` polling (3s interval) with transitional disabled CTA states until the Codespace stops.

## [v1.2.0.1] - 2026-12-30

- **Android Launcher:** Handle Android background DNS suspension and transient network errors during GitHub Device Flow polling, pausing while backgrounded and waking immediately on foreground resume with single-flight manual checks.
- **Android:** Fix system bar insets in `MainActivity.java` and update `AndroidManifest.xml`.

## [v1.2.0.0] - 2026-12-30

- **Android Launcher:** Initial Capacitor Android APK launcher (`Zero Gravity IDE`, `versionName "1.2.0.0"`) with GitHub Device Flow sign-in (`codespace read:user`), Codespaces lookup/create/wake/stop, and on-device token storage.
- **CI:** Add `Build Android APK` workflow to compile `ZeroGravityIDE-android.apk`, upload it as an artifact, and attach it to `v*` GitHub Releases.
- **Docs:** Update `README.md` and add initial v2 APK launcher walkthrough.

[v1.2.2.1]: https://github.com/InertGold/mobile-antigravity-ide/compare/v1.2.2...v1.2.2.1
[v1.2.2]: https://github.com/InertGold/mobile-antigravity-ide/compare/v1.2.1...v1.2.2
[v1.2.1]: https://github.com/InertGold/mobile-antigravity-ide/compare/v1.2.0.2...v1.2.1
[v1.2.0.2]: https://github.com/InertGold/mobile-antigravity-ide/compare/v1.2.0.1...v1.2.0.2
[v1.2.0.1]: https://github.com/InertGold/mobile-antigravity-ide/compare/v1.2.0.0...v1.2.0.1
[v1.2.0.0]: https://github.com/InertGold/mobile-antigravity-ide/compare/6f770b8...v1.2.0.0
