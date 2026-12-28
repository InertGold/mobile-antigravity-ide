# Gate 2 Walkthrough — Same-Origin Hono Bridge, `bun:sqlite` Replay & Live `session/request_permission`

**Status:** **PASS**
**Date:** 2026-12-29
**Scope:** Phase 0B — Gate 2 only (placeholder HTML served on `GET /*`; React frontend UI deferred to Phase 0C)

> Gate 2 builds and verifies the single-origin Bun + Hono v5 + `@hono/bun` + `bun:sqlite` (WAL mode) + `@agentclientprotocol/sdk` v2.16.1 bridge on port `8787` inside the running `agy-gate1` container. It closes the remaining Gate 1 follow-up by capturing a live `session/request_permission` JSON payload from `agy acp` and completing an `allow_once` approval roundtrip over WebSocket.

---

## 1. Pass / Fail Matrix

| Check | Result | Evidence |
| :--- | :---: | :--- |
| Hono version check & Bun WS wiring | PASS | `hono@5.0.6` moved the Bun adapter out of `hono/bun`; wired `upgradeWebSocket` + `websocket` from `@hono/bun@1.0.3` with `Bun.serve({ fetch: app.fetch, websocket })` |
| Strict TypeScript check (`bun run typecheck`) | PASS | `tsc --noEmit` exits `0` in `agy-gate1` (`bun 1.5.0`) |
| `bun:sqlite` WAL mode event store | PASS | `state.db`, `state.db-shm`, `state.db-wal` verified; synchronous `INSERT` before WS broadcast |
| Test A — Mid-stream WS disconnect & replay (`test:replay`) | PASS | Disconnected after 3 `agent_message_chunk`s (`event_id=62`), waited 2s, replayed `23` buffered events (`63..85`), streamed `22` live events (`86..107`), `0` duplicates, `0` gaps, `userPromptCount=1` |
| Test B — Live `session/request_permission` capture (`test:permission`) | PASS | `run_command` (`echo perm-check`) natively triggered permission request in default mode; `allow_once` (`optionId: "allow"`) reply executed command (`exit_code: 0`) and completed turn (`"perm-check"`) |
| Test C — API, caching & security checks (`test:security`) | PASS | `14/14` checks passed: placeholder HTML, `/api/health`, `/api/usage` 60s cache (`7455ms` → `1ms`), `404` JSON on unknown `/api/*`, traversal/symlink rejections (`400`/`403`), zero email leaks, WS validation |
| Graceful shutdown & child reaping | PASS | `SIGTERM` stopped bridge and cleanly reaped all 3 `agy acp --stdio` child processes |
| Cross-process `session/resume` in bridge | WIRED | `AcpSessionManager` calls `session/resume` when `acp_session_id` is present on a session record (live recall already verified in Gate 1; not re-triggered via bridge restart in Gate 2) |

---

## 2. Installed Packages & Key Runtime Findings

Updated in [bridge/package.json](file:///c:/MobileAntigravityIDE/bridge/package.json) (installed inside `agy-gate1` on `bun 1.5.0`):

- `@agentclientprotocol/sdk`: `^2.16.1` (stable v1 entrypoint)
- `hono`: `^5.0.6`
- `@hono/bun`: `^1.0.3` (replaces `hono/bun` in Hono v5; `createBunWebSocket` is deprecated in favor of direct `upgradeWebSocket` + `websocket` imports)
- `zod`: `^4.6.7`

### Important implementation notes discovered during Gate 2

1. **`@hono/bun` `WSContext` identity:** `@hono/bun/dist/websocket.js` wraps the underlying `BunServerWebSocket` in a **new** `WSContext` instance for every callback (`onOpen`, `onMessage`, `onClose`). [hub.ts](file:///c:/MobileAntigravityIDE/bridge/src/ws/hub.ts) keys subscriber tracking by `ws.raw ?? ws` so `onClose` always cleans up dead sockets cleanly.
2. **Synchronous replay-then-subscribe:** `WsHub.replayAndSubscribe(...)` runs with zero `await`s between the SQLite `SELECT ... WHERE event_id > ?` query and registering the socket in `subscribersBySession`. Coupled with synchronous `bun:sqlite` `INSERT` before `hub.broadcast(...)`, no event can slip into a gap or be delivered twice. Each subscriber also tracks `lastSentEventId` as a defense-in-depth invariant.
3. **`@agentclientprotocol/sdk` v2.16.1 schema differences vs. `agy 1.6.4` runtime:**
   - `ResumeSessionResponse` omits `sessionId` in the generated v1 `.d.ts` (handled safely with fallback to `record.acp_session_id`).
   - `PromptResponse` omits `usage` in the generated v1 `.d.ts` (read safely when present for `turn_complete.payload.usage`).
4. **Real `optionId` values in `session/request_permission`:** `agy 1.6.4` sends `optionId: "allow"` (`kind: "allow_once"`) and `optionId: "deny"` (`kind: "reject_once"`), **not** `"allow_once"` / `"reject_once"`. Phase 0C UI must always read `options[].optionId` dynamically and pick by `kind`.
5. **No `settings.json` override needed for shell approvals:** Default `agy acp` mode already prompts for `run_command` (`echo perm-check`) via `session/request_permission`.
6. **Container permissions note:** `bridge/package.json` from Gate 1 was owned by `root`; fixed with `chown -R vscode:vscode /home/vscode/ide/bridge`.

---

## 3. REST & WebSocket API Contracts (for Phase 0C Frontend Types)

All endpoints are served from the **same origin** on port `8787` (`HOST=0.0.0.0`, `PORT=8787`). Source types live in [bridge/src/types.ts](file:///c:/MobileAntigravityIDE/bridge/src/types.ts).

Global security headers set on all responses:
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`

Privacy guarantees:
- `~/.gemini/antigravity-cli/log/acp-server-*.log` is never served or read by the bridge.
- `agy login --status` stdout/stderr is discarded; only a boolean `authenticated` field is returned.
- Error/stderr/usage text passes through `redactSensitive()` (scrubs emails and `Bearer` tokens).
- Unmatched `/api/*` routes return `404` JSON `{ "error": "API route not found." }` (never HTML).

### 3.1 REST Endpoints

#### `GET /api/health`
Returns bridge health, Bun version, cached `agy login --status` boolean (15s TTL), RSS/heap memory, and session counts.
```json
{
  "ok": true,
  "status": "ok",
  "bridgeVersion": "0.1.0",
  "bunVersion": "1.5.0",
  "uptimeSeconds": 159,
  "memory": {
    "rssBytes": 59523072,
    "rssMiB": 56.77,
    "heapUsedBytes": 7906034,
    "heapTotalBytes": 8470528
  },
  "authenticated": true,
  "activeSessions": 3,
  "runningTurns": 0,
  "totalSessions": 3,
  "timestamp": "2026-12-28T21:25:43.330Z"
}
```

#### `GET /api/usage`
Runs `agy usage --json` with a **60s in-memory cache** and single-flight deduplication.
```json
{
  "cached": false,
  "fetchedAt": "2026-12-28T21:23:05.900Z",
  "expiresAt": "2026-12-28T21:24:05.900Z",
  "data": {
    "status": "SUCCESS",
    "response": "Gemini Models\tWeekly Limit Remaining\t...",
    "usage": { "input_tokens": 0, "output_tokens": 0, "thinking_tokens": 0, "cache_read_tokens": 0, "total_tokens": 0 },
    "command": { "name": "usage", "data": { "description": "...", "groups": [] } }
  }
}
```
Error: `502 { "error": "<redacted message>" }`.

#### `GET /api/projects`
Scans direct non-hidden subdirectories of `PROJECTS_ROOT` (`/home/vscode/projects`), skips escaping symlinks, syncs them to SQLite, and returns:
```json
{
  "projects": [
    {
      "id": "uuid",
      "name": "gate2-replay-test",
      "path": "/home/vscode/projects/gate2-replay-test",
      "created_at": 1798492993374,
      "last_opened_at": 1798492993374
    }
  ]
}
```

#### `POST /api/projects`
Request: `{ "name": "<1..64 chars: ^[a-zA-Z0-9][a-zA-Z0-9._-]*$>" }`
Creates directory under `PROJECTS_ROOT`, runs `git init -q`, upserts SQLite row.
- `201`: `{ "project": ProjectRecord }`
- `400`: Invalid/traversal name
- `409`: Project already exists

#### `GET /api/files?projectId=<id>&path=<relDir>&depth=<1..5>&includeHidden=<bool>`
Lists files/directories jailed to project root (skips `.git`, `node_modules`, and all symlinks; defaults: `path=""`, `depth=2`, `includeHidden=false`).
```json
{
  "projectId": "uuid",
  "path": "",
  "entries": [
    { "name": "src", "path": "src", "kind": "dir" },
    { "name": "hello.txt", "path": "src/hello.txt", "kind": "file", "size": 9, "modifiedAt": "2026-12-28T21:23:13.000Z" }
  ]
}
```
Errors: `400` (missing/bad params, backslash, null byte, non-dir), `403` (`..`, absolute path, symlink escape), `404` (project/dir not found).

#### `GET /api/file?projectId=<id>&path=<relPath>`
Reads UTF-8 file strictly jailed to project root (max `2 MiB`).
```json
{
  "projectId": "uuid",
  "path": "src/hello.txt",
  "content": "gate2-ok\n",
  "size": 9,
  "modifiedAt": "2026-12-28T21:23:13.000Z"
}
```
Errors: `400`, `403` (traversal/symlink escape), `404`, `413` (`> 2 MiB`).

#### `PUT /api/file`
Request: `{ "projectId": "uuid", "path": "src/hello.txt", "content": "..." }`
Validates path jail (including deepest existing ancestor and symlink checks), creates parent dirs inside jail, writes atomically via temp file + `rename` (max `2 MiB`).
- `200`: `{ "projectId": "uuid", "path": "src/hello.txt", "size": 9, "modifiedAt": "..." }`
- Errors: `400`, `403`, `404`, `413`.

#### `GET /api/sessions` (optional `?projectId=<id>`)
Returns `{ "sessions": SessionRecord[] }` ordered by `updated_at DESC`.

#### `POST /api/sessions`
Request:
```json
{
  "projectId": "uuid",
  "sessionId": "optional-existing-bridge-session-id",
  "resumeAcpSessionId": "optional-raw-acp-session-id"
}
```
Spawns `agy acp --stdio` scoped to project `cwd`, performs `initialize`, and runs `session/new` (or `session/resume` if an `acp_session_id` already exists).
- `201`:
```json
{
  "session": {
    "id": "uuid",
    "project_id": "uuid",
    "acp_session_id": "0ddf3b64-46fc-414c-b316-b31ad149454d",
    "title": null,
    "status": "idle",
    "created_at": 1798493040000,
    "updated_at": 1798493043000
  }
}
```

#### `GET /api/sessions/:id/events?after=<event_id>&limit=<1..2000>`
Reads persisted events from SQLite (default `after=0`, `limit=500`).
```json
{
  "sessionId": "uuid",
  "after": 0,
  "events": [
    {
      "event_id": 1,
      "session_id": "uuid",
      "type": "user_prompt",
      "payload": { "text": "..." },
      "created_at": 1798493043100
    }
  ],
  "latestEventId": 108,
  "hasMore": false
}
```

#### `GET /*`
Serves `app/dist` via `@hono/bun` `serveStatic` when `app/dist/index.html` exists (Phase 0C), otherwise returns a minimal HTML placeholder listing bridge version and endpoints.

---

### 3.2 WebSocket Protocol (`WS /ws?sessionId=<id>&last_event_id=<N>`)

- Validates `sessionId` exists (`400` missing, `404` unknown) and `last_event_id` is a non-negative integer (`400` invalid; also accepts `lastEventId` alias) **before** upgrading.
- On connect, replays all SQLite events where `event_id > last_event_id` in ascending order, sends `replay_complete`, and atomically subscribes to live events.

#### Server → Client Frames
1. **Persisted event frame (`event`):**
```json
{
  "kind": "event",
  "event_id": 63,
  "session_id": "54a3db63-3474-4dd6-9448-cb791e8433b4",
  "type": "agent_message_chunk",
  "payload": { "sessionId": "...", "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "..." }, "messageId": "..." } },
  "created_at": 1798493123000
}
```
Persisted `type` values:
- ACP `session/update` variants (exact raw `params`): `agent_thought_chunk`, `agent_message_chunk`, `tool_call`, `tool_call_update`, `usage_update`, `session_info_update`, `available_commands_update`
- ACP approval request: `session/request_permission` (`PermissionRequestPayload`)
- Bridge lifecycle events: `user_prompt` (`{ text }`), `session_status` (`{ status, reason? }`), `permission_resolved` (`PermissionResolvedPayload`), `turn_complete` (`{ stopReason, usage, durationMs }`), `turn_error` (`{ message, retryable: false, consecutiveErrors, circuitOpen }`)

2. **Replay boundary frame (`replay_complete`, ephemeral):**
```json
{
  "kind": "replay_complete",
  "sessionId": "54a3db63-3474-4dd6-9448-cb791e8433b4",
  "lastEventId": 62,
  "latestEventId": 85,
  "replayedCount": 23,
  "status": "running",
  "pendingPermissionRequestIds": []
}
```

3. **Error frame (`error`, ephemeral):**
```json
{ "kind": "error", "code": "TURN_ALREADY_RUNNING", "message": "..." }
```
Notable error codes: `UNSUPPORTED_FRAME`, `INVALID_JSON`, `INVALID_MESSAGE`, `TURN_ALREADY_RUNNING`, `PROMPT_LIMIT_REACHED`, `CIRCUIT_BREAKER_OPEN`, `SESSION_NOT_ACTIVE`, `PERMISSION_NOT_FOUND`, `INVALID_PERMISSION_OPTION`, `PROMPT_FAILED`, `CANCEL_FAILED`.

4. **Pong frame (`pong`, ephemeral):** `{ "kind": "pong", "ts": 1798493123000 }`

#### Client → Server Frames
```json
{ "type": "prompt", "text": "..." }
{ "type": "permission_response", "requestId": "perm_c94d07ac_1", "optionId": "allow" }
{ "type": "cancel" }
{ "type": "ping" }
```
- Sending `"optionId": "cancelled"` cancels the pending permission request cleanly (`{ outcome: { outcome: "cancelled" } }`).
- Safety circuit breaker: single-flight turn guard (`TURN_ALREADY_RUNNING`), zero automatic prompt retries on error/reconnect, per-session prompt cap (`MAX_PROMPTS_PER_SESSION=100`), and consecutive-error breaker (`CIRCUIT_BREAKER_THRESHOLD=3`, cooldown `30s`).

---

## 4. Captured Raw `session/request_permission` Shape & `allow_once` Roundtrip

Run command: `docker exec -w /home/vscode/ide agy-gate1 bun run --cwd bridge test:permission`
(Saved inside container at `/tmp/gate2/permission-capture.json`; `sessionId: "c94d07ac-c82a-454c-9c49-34e7f05c3d57"`, `acpSessionId: "0ddf3b64-46fc-414c-b316-b31ad149454d"`.)

### 4.1 Raw ACP `session/request_permission` params from `agy 1.6.4`
```json
{
  "sessionId": "0ddf3b64-46fc-414c-b316-b31ad149454d",
  "toolCall": {
    "toolCallId": "call_4594074329532711170",
    "kind": "execute",
    "status": "pending",
    "title": "echo perm-check",
    "name": "run_command",
    "rawInput": {
      "CommandLine": "echo perm-check",
      "WaitMsBeforeAsync": 5000,
      "toolSummary": "Run perm-check echo command"
    }
  },
  "options": [
    {
      "optionId": "allow",
      "name": "Allow",
      "kind": "allow_once"
    },
    {
      "optionId": "deny",
      "name": "Deny",
      "kind": "reject_once"
    }
  ]
}
```

### 4.2 Bridge WS event wrapper (`session/request_permission`)
Adds bridge-unique `requestId`, `acpRequestId`, `sessionId`, `acpSessionId`, `expiresAt` (5-minute timeout fallback), and preserves `rawParams`:
```json
{
  "requestId": "perm_c94d07ac_1",
  "acpRequestId": "1",
  "sessionId": "c94d07ac-c82a-454c-9c49-34e7f05c3d57",
  "acpSessionId": "0ddf3b64-46fc-414c-b316-b31ad149454d",
  "toolCall": {
    "toolCallId": "call_4594074329532711170",
    "kind": "execute",
    "status": "pending",
    "title": "echo perm-check",
    "name": "run_command",
    "rawInput": {
      "CommandLine": "echo perm-check",
      "WaitMsBeforeAsync": 5000,
      "toolSummary": "Run perm-check echo command"
    }
  },
  "options": [
    { "optionId": "allow", "name": "Allow", "kind": "allow_once", "_meta": null },
    { "optionId": "deny", "name": "Deny", "kind": "reject_once", "_meta": null }
  ],
  "_meta": null,
  "expiresAt": "2026-12-28T21:29:08.492Z",
  "rawParams": { "..." : "exact object in 4.1 above" }
}
```

### 4.3 Verified `allow_once` WebSocket reply & ACP outcome
- Client → Bridge WS message:
```json
{ "type": "permission_response", "requestId": "perm_c94d07ac_1", "optionId": "allow" }
```
- Bridge → `agy acp` `RequestPermissionResponse`:
```json
{ "outcome": { "outcome": "selected", "optionId": "allow" } }
```
- Persisted `permission_resolved` event payload:
```json
{
  "requestId": "perm_c94d07ac_1",
  "acpRequestId": "1",
  "outcome": { "outcome": "selected", "optionId": "allow" },
  "selectedKind": "allow_once",
  "reason": "user"
}
```
- Resulting tool lifecycle: `tool_call` (`in_progress`) → `tool_call_update` (`pending`) → `session/request_permission` → `permission_resolved` → `tool_call_update` (`in_progress`) → `tool_call_update` (`completed`, `rawOutput: { output: "Command exited with code 0.\n\nCommand output:\nperm-check\r\n", exit_code: 0 }`) → assistant reply `"perm-check"` (`stopReason: "end_turn"`, `durationMs: 4355`).

---

## 5. Test A — WebSocket Mid-Stream Disconnect & Replay Metrics

Run command: `docker exec -w /home/vscode/ide agy-gate1 bun run --cwd bridge test:replay`

> **Note:** An initial run disconnected on the first `agent_thought_chunk` (`event_id=6`); because thinking paused >2s before message streaming began, `replayedCount` was `0` while live continuity passed (`6 + 0 + 19 = 25`, `0` duplicates, `0` gaps). The script was tightened to disconnect after **3 `agent_message_chunk` events** so live mid-stream SQLite buffering + replay was actively exercised.

Final run metrics (saved inside container at `/tmp/gate2/replay-report.json`):

| Metric | Value |
| :--- | :--- |
| Session ID | `54a3db63-3474-4dd6-9448-cb791e8433b4` |
| Event ID range (through `turn_complete`) | `45..107` (`63` events; `64` total in SQLite incl. trailing `session_status: "idle"`) |
| Events received before disconnect | `18` (`event_id` `45..62`, disconnected on 3rd `agent_message_chunk`) |
| Disconnected wait window | `2000 ms` |
| Events replayed on reconnect (`?last_event_id=62`) | **`23`** (`event_id` `63..85`) |
| Live events received after `replay_complete` | **`22`** (`event_id` `86..107`) |
| `18 + 23 + 22` total | `63` (exact match to SQLite slice `45..107`) |
| `strictlyIncreasing` | `true` |
| **`duplicatesCount`** | **`0`** |
| `missingFromSqlCount` | **`0`** |
| `extraIds` | `[]` |
| `nonConsecutivePairs` | `[]` |
| `userPromptCount` (no retry on reconnect) | `1` |
| `sawTurnComplete` / `sawTurnError` | `true` / `false` |
| Event breakdown (`64` total) | `user_prompt: 1`, `session_status: 2`, `available_commands_update: 1`, `usage_update: 2`, `session_info_update: 1`, `agent_thought_chunk: 10`, `agent_message_chunk: 46`, `turn_complete: 1` |

---

## 6. Test C — API & Security Check Summary (`14/14` PASS)

Saved inside container at `/tmp/gate2/security-report.json`:
- `GET /` placeholder HTML → `200`, `text/html; charset=UTF-8`, `X-Content-Type-Options: nosniff`
- `GET /api/health` → `200`, `authenticated: true`, `bunVersion: "1.5.0"`, no email match
- `GET /api/usage` → call 1: `7455ms` (`cached: false`, `status: "SUCCESS"`), call 2: `1ms` (`cached: true`), no email match
- `GET /api/nonexistent-endpoint` → `404`, `application/json` (no HTML fallback)
- `POST /api/projects` traversal name `../escape` → `400`; valid create → `201`; duplicate → `409`
- `PUT /api/file` → `GET /api/file` → `GET /api/files` roundtrip → `200`
- `GET /api/file` traversal rejections:
  - `../../etc/passwd` (encoded and raw) → `403`
  - `..%2F..%2Fetc%2Fpasswd` → `403`
  - `src/../../../etc/passwd` → `403`
  - `/etc/passwd` → `403`
  - `..\..\etc\passwd` → `400`
  - `../../.gemini/antigravity-cli/antigravity-oauth-token-unified` → `403`
- `PUT /api/file` traversal (`../../../tmp/gate2/should-not-exist.txt`) → `403`, target file **not** created
- `GET /api/files` traversal (`../../etc`) → `403`
- Symlink escape (`escape-link -> /etc/passwd`): `GET /api/file` → `403`, `PUT /api/file` → `403`, omitted from `GET /api/files`
- `GET /ws` validation before upgrade: missing `sessionId` → `400`, unknown `sessionId` → `404`

---

## 7. Bridge & Child Process RSS Memory

Measured inside `agy-gate1` via `/api/health` (`process.memoryUsage().rss`) and `ps -eo pid,ppid,rss,comm,args`:

| State | Bridge RSS | Bridge Heap Used | `agy acp --stdio` Child RSS |
| :--- | ---: | ---: | ---: |
| Idle (`0` active ACP sessions, after `/api/health`) | **`48.88 MiB`** | `5.29 MiB` | — |
| Active (`1` live ACP session, after Test A v1) | **`56.96 MiB`** | `6.69 MiB` | — |
| Active (`2` live ACP sessions, after Test B) | **`55.96 MiB`** (`59000 KB` `ps`) | `7.14 MiB` | `281.2 MiB` + `279.6 MiB` |
| Active (`3` live ACP sessions, after Test A v2) | **`56.77 MiB`** (`58492 KB` `ps`) | `7.54 MiB` | `280.0 MiB` + `279.2 MiB` + `283.5 MiB` |

Total RSS with 3 concurrent live `agy` sessions is ~`900 MiB` (~`11%` of an 8 GB Codespace). Idle bridge alone is under `50 MiB`.

---

## 8. Files Created / Updated in Gate 2

- [package.json](file:///c:/MobileAntigravityIDE/package.json) — Added `start:bridge`, `dev:bridge`, `test:replay`, `test:permission`, `test:security` scripts
- [bridge/package.json](file:///c:/MobileAntigravityIDE/bridge/package.json) — Added `hono@^5.0.6`, `@hono/bun@^1.0.3`, `zod@^4.6.7`, and scripts
- [bridge/src/config.ts](file:///c:/MobileAntigravityIDE/bridge/src/config.ts) — Env config & `redactSensitive()`
- [bridge/src/types.ts](file:///c:/MobileAntigravityIDE/bridge/src/types.ts) — Shared REST/WS types & Zod schemas (ready for Phase 0C)
- [bridge/src/db/store.ts](file:///c:/MobileAntigravityIDE/bridge/src/db/store.ts) — `bun:sqlite` WAL store (`projects`, `sessions`, `events`)
- [bridge/src/fs/jail.ts](file:///c:/MobileAntigravityIDE/bridge/src/fs/jail.ts) — Strict canonical path & symlink jail
- [bridge/src/cli/agy-cli.ts](file:///c:/MobileAntigravityIDE/bridge/src/cli/agy-cli.ts) — Cached `agy login --status` (boolean only) & `agy usage --json` (60s TTL)
- [bridge/src/ws/hub.ts](file:///c:/MobileAntigravityIDE/bridge/src/ws/hub.ts) — Synchronous replay-then-subscribe WS hub keyed by `ws.raw`
- [bridge/src/acp/manager.ts](file:///c:/MobileAntigravityIDE/bridge/src/acp/manager.ts) — `AcpSessionManager` (`acp.client()` + `connectWith()`, sync persist-before-broadcast, async permissions, circuit breaker)
- [bridge/src/server.ts](file:///c:/MobileAntigravityIDE/bridge/src/server.ts) — Same-origin Hono app (REST + `/ws` + static/placeholder fallback)
- [bridge/src/index.ts](file:///c:/MobileAntigravityIDE/bridge/src/index.ts) — `Bun.serve({ fetch: app.fetch, websocket })` entrypoint & graceful `SIGTERM`/`SIGINT` shutdown
- [bridge/scripts/test-ws-replay.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/test-ws-replay.ts) — Test A
- [bridge/scripts/test-permission.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/test-permission.ts) — Test B
- [bridge/scripts/test-api-security.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/test-api-security.ts) — Test C

**Stopped after Gate 2 verification.** Ready to proceed to **Phase 0C — Gate 3 (React 19 + Vite + Tailwind v4 + CodeMirror 6 mobile UI served from `app/dist` on the same origin)**.
