# Gate 1 Walkthrough — Scaffold, Headless Devbox Container & `agy acp` Smoke Test

**Status:** **PASS (with 1 noted Phase 0B follow-up)**
**Date:** 2026-12-29
**Scope:** Phase 0 — Gate 1 only (no Hono server or React UI built yet)

> Gate 1 validates the headless container image, non-interactive `agy` CLI installation, persistent Google OAuth across container restarts, `agy usage --json`, `@agentclientprotocol/sdk` v2.16.1 (stable v1 entrypoint) integration, streaming events, file creation, and cross-process `session/resume` multi-turn recall.
>
> **Open follow-up for Phase 0B:** `session/request_permission` was **not triggered** during Turn 1 (`write_file` inside `cwd` succeeded automatically in default mode with no `settings.json`). Phase 0B should explicitly trigger a permission prompt (e.g. via a shell command tool call) to capture the live `session/request_permission` JSON shape and verify `allow_once` / `reject_once` handling end-to-end.

---

## 1. Pass / Fail Matrix

| Check | Result | Evidence |
| :--- | :---: | :--- |
| Monorepo scaffold (`bridge/`, `app/`, `docker/Dockerfile`, `.devcontainer/devcontainer.json`, root configs) | PASS | Files created; `bun run typecheck` exits `0` |
| Docker image build (`mobile-agy-ide:gate1`) | PASS | Built cleanly in 1m 18s from `debian:bookworm-slim` |
| Tool versions (`bun`, `git`, `agy`) | PASS | `bun 1.5.0`, `git 2.39.5`, `agy 1.6.4` |
| Non-interactive `agy` Linux install | PASS | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` → `/home/vscode/.local/bin/agy` |
| Idle container RAM (`< 150 MB` target) | PASS | `1.453 MiB` (initial) / `2.68 MiB` (post-restart) |
| Headless Google auth persists across `docker restart` | PASS | `agy login --status` exits `0` after restart; file token in `~/.gemini` volume |
| `agy usage --json` quota output | PASS | Exit `0`, structured JSON (`weekly` & `5h` buckets) |
| ACP `initialize` → `session/new` → `session/prompt` | PASS | `protocolVersion: 1`, `stopReason: "end_turn"`, `/tmp/smoke-test/hello.txt` created |
| Streaming updates (`session/update`) | PASS | 14 updates across 7 distinct `sessionUpdate` types |
| Cross-process `session/resume` + Turn 2 context recall | PASS | New `agy acp` process resumed same `sessionId` and returned `SMOKE_TOKEN_7391` with zero tools |
| Live `session/request_permission` roundtrip | PENDING (0B) | Handler registered & typechecked, but `permissionRequests: 0` on in-`cwd` `write_file` |

---

## 2. Container Image, Disk & Memory Metrics

- **Image:** `mobile-agy-ide:gate1` (built from [docker/Dockerfile](file:///c:/MobileAntigravityIDE/docker/Dockerfile))
- **Content size (compressed / pull size):** `291 MB`
- **Disk usage (unpacked):** `1.08 GB`
  - `/home/vscode/.local/bin/agy`: `361 MB`
  - `/usr/local/bin/bun`: `152 MB`
  - `/home/vscode/ide/node_modules` (includes TypeScript & `@types/bun` devDeps): `54 MB`
  - *Phase 1 note:* Using `bun install --production` in the published `ghcr.io` image trims devDeps.
- **Container (`agy-gate1`) runtime layout:**
  - Non-root user `vscode` (UID/GID `1000`), `HOME=/home/vscode`
  - Named volume `agy-devbox-projects` → `/home/vscode/projects`
  - Named volume `agy-devbox-gemini` → `/home/vscode/.gemini`
- **Memory measurements:**
  - Idle container (`sleep infinity`, fresh start): **`1.453 MiB`**
  - Idle container (`sleep infinity`, after `docker restart`): **`2.68 MiB`**
  - Active `agy acp --stdio` child process RSS right after `initialize`: **`201.3 MiB`**
  - Active `agy acp --stdio` child process RSS after Turn 1: **`279.5 MiB`**
  - *Design implication for Phase 0B:* The container and Bun/Hono bridge stay well below 150 MB idle, while a **live** `agy acp` process uses ~201–280 MiB RSS (comfortable in a 2-core / 8 GB Codespace). Consider lazy-spawning `agy acp` on first chat turn and reaping idle agent processes if memory gets tight alongside dev servers.

---

## 3. `agy` CLI Version, Headless Auth & Persistence

- **Version:** `1.6.4` (`Antigravity ACP Server`)
- **Install command:** `curl -fsSL https://antigravity.google/cli/install.sh | bash` (works non-interactively in `debian:bookworm-slim` with `ca-certificates`, `curl`, `git`, `unzip`, `procps`, `openssh-client`).
- **Confirmed CLI auth commands:**
  - `agy acp --login` — interactive ACP terminal auth
  - `agy login --no-browser` — prints URL and accepts pasted authorization code
  - `agy login --status` — exits `0` when signed in, `1` when signed out
- **Unauthenticated ACP behavior:**
  - `initialize` succeeds without login and lists `authMethods`: `oauth-personal`, `gemini-api-key`, `agent-platform`.
  - `session/new` fails with `RequestError { code: -32000, message: "Authentication required" }`.
- **Credential storage & restart persistence:**
  - Stored without D-Bus via file-based token storage at `~/.gemini/antigravity-cli/antigravity-oauth-token-unified` (mode `0600`).
  - Also present in `~/.gemini/antigravity-cli/`: `antigravity-oauth-token-unified-session`, `conversation_summaries.db`, `conversations/`, `brain/`, `implicit/`, `cache/`, `crashes/`, `builtin/`, `updater/`, `log/`.
  - After `docker restart agy-gate1`, `agy login --status` exited `0` (`Signed in as <redacted> (Google OAuth).`), and both ACP turns authenticated cleanly using the persisted volume token.
- **ACP launch flags of interest (from `agy acp --help`):**
  - `--stdio` (default transport)
  - `--log-file <path>` (override default log path)
  - `--add-dir <dir>` (repeatable)
  - `--agent <name>`
  - `--dangerously-skip-permissions`
  - `--process-per-session`
  - `--sandbox` (note: fails with `EPERM` user-namespace warning inside unprivileged Docker)
  - `--gemini-dir <abs-path>` (must be absolute; see log quirk below)

---

## 4. `agy usage --json` Output

`docker exec agy-gate1 agy usage --json` exits `0` and returns clean machine-readable JSON (ideal for a lightweight quota badge in the Phase 1 mobile header):

```json
{
  "conversation_id": "",
  "status": "SUCCESS",
  "response": "Gemini Models\tWeekly Limit Remaining\t89%\t2027-01-04T05:21:36Z\nGemini Models\tFive Hour Limit Remaining\t92%\t2026-12-29T01:40:44Z\n",
  "duration_seconds": 0,
  "num_turns": 0,
  "usage": {
    "input_tokens": 0,
    "output_tokens": 0,
    "thinking_tokens": 0,
    "cache_read_tokens": 0,
    "total_tokens": 0
  },
  "command": {
    "name": "usage",
    "data": {
      "description": "Within each group, models share a weekly limit and a 5-hour limit. Quota is consumed proportionally to the cost of the tokens. Thus, limits will last longer with shorter tasks or using more cost-effective models. The 5-hour limit smooths out aggregate demand to fairly distribute global capacity across all users, while your weekly limit is tied directly to your individual tier.",
      "groups": [
        {
          "name": "Gemini Models",
          "description": "Models within this group: Gemini Helium, Gemini Hydrogen",
          "buckets": [
            {
              "id": "gemini-weekly",
              "name": "Weekly Limit Remaining",
              "description": "You have used some of your weekly limit, it will fully refresh in 6 days, 8 hours.",
              "window": "weekly",
              "remaining_fraction": 0.8932802677154541,
              "reset_time": "2027-01-04T05:21:36Z"
            },
            {
              "id": "gemini-5h",
              "name": "Five Hour Limit Remaining",
              "description": "You have used some of your 5-hour limit, it will fully refresh in 4 hours, 33 minutes.",
              "window": "5h",
              "remaining_fraction": 0.9164398908615112,
              "reset_time": "2026-12-29T01:40:44Z"
            }
          ]
        }
      ]
    }
  }
}
```

---

## 5. `@agentclientprotocol/sdk` v2.16.1 Patterns (for Phase 0B)

Installed and pinned in [bridge/package.json](file:///c:/MobileAntigravityIDE/bridge/package.json) at `"@agentclientprotocol/sdk": "^2.16.1"`.

- **Stable ACP v1 entrypoint:** Default import `@agentclientprotocol/sdk` maps to `./dist/v1/stable/acp.js`.
  - Other entrypoints exist (`/unstable`, `/experimental/v2`, `/experimental/v2/unstable`), but we standardize on the default stable v1 entrypoint.
- **Deprecated API to avoid:** Do **not** use `ClientSideConnection` (deprecated). Use `acp.client({ name })` + `methods` constants + `connectWith(...)` or `connect(...)`.
- **`AppOptions` quirk:** `acp.client({ name })` only accepts `{ name }` (passing `version` causes `TS2353`). Put `{ name, version }` in `clientInfo` of the `initialize` request instead.
- **Bun stdio transport:** Wrap `Bun.spawn`'s `proc.stdin` (`FileSink`) into a `WritableStream<Uint8Array>` with `flush()` on every chunk, and pass `proc.stdout` directly into `acp.ndJsonStream(output, proc.stdout)`.
- **Long-lived connection (Phase 0B bridge):**
  - Use `const conn = clientApp.connect(stream)` → `conn.agent.request(...)`, `conn.signal`, `conn.closed`, `conn.close()`.
  - For one-shot scripts (like [smoke-acp.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/smoke-acp.ts)), use `await clientApp.connectWith(stream, async (ctx) => { ... })`.
- **Handler signatures:**
  - `.onNotification(acp.methods.client.session.update, ({ method, params, signal, agent }) => ...)`
  - `.onRequest(acp.methods.client.session.requestPermission, ({ method, requestId, params, signal, agent }) => ...)`
  - Fallback handlers: `.onRequest("*", ...)` (throw `acp.RequestError.methodNotFound(method)` for unsupported requests) and `.onNotification("*", ...)`.
  - **Ordering caveat from SDK `bindings.d.ts`:** The connection dispatches one message per event-loop task and does **not** await async handlers before starting the next. In Phase 0B, serialize any async persistence/broadcast work per `sessionId` (or insert synchronously into `bun:sqlite` before awaiting).
- **Permission response shape (`RequestPermissionResponse`):**
  - `PermissionOptionKind`: `"allow_once" | "allow_always" | "reject_once" | "reject_always"`
  - Return `{ outcome: { outcome: "selected", optionId } }` or `{ outcome: { outcome: "cancelled" } }`.

Minimal Phase 0B skeleton:

```ts
import * as acp from "@agentclientprotocol/sdk";

const proc = Bun.spawn(["agy", "acp", "--stdio"], {
  cwd: projectPath,
  stdin: "pipe",
  stdout: "pipe",
  stderr: "pipe",
});

const stdinSink = proc.stdin;
const output = new WritableStream<Uint8Array>({
  write(chunk) {
    stdinSink.write(chunk);
    stdinSink.flush();
  },
  close() {
    stdinSink.end();
  },
  abort() {
    stdinSink.end();
  },
});

const stream = acp.ndJsonStream(output, proc.stdout);

const clientApp = acp
  .client({ name: "mobile-agy-ide-bridge" })
  .onNotification(acp.methods.client.session.update, ({ params }) => {
    // Persist synchronously to bun:sqlite, assign event_id, broadcast over WS
  })
  .onRequest(acp.methods.client.session.requestPermission, ({ requestId, params }) => {
    // Forward to WS clients and await user decision matching params.options[].optionId
    const chosen = params.options.find((o) => o.kind === "allow_once");
    return chosen
      ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
      : { outcome: { outcome: "cancelled" } };
  })
  .onRequest("*", ({ method }) => {
    throw acp.RequestError.methodNotFound(method);
  });

const conn = clientApp.connect(stream);
const init = await conn.agent.request(acp.methods.agent.initialize, {
  protocolVersion: acp.PROTOCOL_VERSION,
  clientCapabilities: {},
  clientInfo: { name: "mobile-agy-ide-bridge", version: "0.1.0" },
});
```

---

## 6. Observed Smoke Test Summary & Raw ACP Event Shapes

Smoke test command: `docker exec -w /home/vscode/ide agy-gate1 bun run smoke:acp`
(Strictly 2 prompt turns; full trace saved in container at `/tmp/smoke-test/acp-events.jsonl`; exit code `0`, total duration `36s`, `stderrLineCount: 0`).

### Run Summary

- `sessionId`: `9b6d8f62-6f7e-4ddb-8652-1e04a18ec3c2`
- `turnCount`: `2`
- `turn1FileExists`: `true` (`/tmp/smoke-test/hello.txt` → `Hello from Antigravity ACP smoke test! (SMOKE_TOKEN_7391)\n`)
- `crossProcessResume`: `{ attempted: true, method: "session/resume", ok: true, recalled: true }`
- `turn2Reply`: `"SMOKE_TOKEN_7391"`
- `counts`:
  - `sessionUpdates`: `14`
  - `available_commands_update`: `2` (once on `session/new`, once on `session/resume`)
  - `usage_update`: `4`
  - `session_info_update`: `2` (once per process start/resume)
  - `agent_thought_chunk`: `1`
  - `tool_call`: `1`
  - `tool_call_update`: `1`
  - `agent_message_chunk`: `3`
  - `permissionRequests`: `0`
  - `fallbackRequests`: `0`
  - `fallbackNotifications`: `0`

### 6.1 `initialize` response

```json
{
  "protocolVersion": 1,
  "agentCapabilities": {
    "loadSession": true,
    "load_session": true,
    "promptCapabilities": {
      "image": true,
      "audio": true,
      "embeddedContext": true
    },
    "sessionCapabilities": {
      "resume": {},
      "close": {},
      "load": {},
      "list": {},
      "additionalDirectories": {},
      "fork": {}
    },
    "session_capabilities": {
      "resume": {},
      "close": {},
      "load": {},
      "list": {},
      "additionalDirectories": {},
      "fork": {}
    },
    "mcpCapabilities": { "http": true },
    "mcp_capabilities": { "http": true },
    "auth": { "logout": {} },
    "_meta": {
      "antigravity": {
        "tier": true,
        "systemPrompt": { "append": true },
        "autoReview": true,
        "turnUsage": true
      }
    }
  },
  "agentInfo": { "name": "Antigravity ACP Server", "version": "1.6.4" },
  "authMethods": [
    { "id": "oauth-personal", "name": "Continue with Google", "description": "Log in with your Google account" },
    { "id": "gemini-api-key", "name": "Gemini API key", "description": "Use an API key with Gemini Developer API" },
    { "id": "agent-platform", "name": "Gemini Enterprise Agent Platform", "description": "Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials" }
  ]
}
```

### 6.2 `session/new` & `session/resume` response

Both return the same rich structure including `models`, `modes`, `configOptions`, and `_meta.antigravity.tier`:

```json
{
  "sessionId": "9b6d8f62-6f7e-4ddb-8652-1e04a18ec3c2",
  "models": {
    "availableModels": [
      { "modelId": "gemini-helium-high", "name": "Gemini Helium (High)" },
      { "modelId": "gemini-helium-xhigh", "name": "Gemini Helium (XHigh)" },
      { "modelId": "gemini-helium-medium", "name": "Gemini Helium (Medium)" },
      { "modelId": "gemini-helium-low", "name": "Gemini Helium (Low)" },
      { "modelId": "gemini-4-hydrogen-high", "name": "Gemini Hydrogen (High)" },
      { "modelId": "gemini-4-hydrogen-xhigh", "name": "Gemini Hydrogen (XHigh)" },
      { "modelId": "gemini-4-hydrogen-medium", "name": "Gemini Hydrogen (Medium)" },
      { "modelId": "gemini-4-hydrogen-low", "name": "Gemini Hydrogen (Low)" }
    ],
    "currentModelId": "gemini-helium-high"
  },
  "modes": {
    "currentModeId": "default",
    "availableModes": [
      { "id": "default", "name": "Default", "description": "Ask before edits and commands, per your permission settings." },
      { "id": "accept-edits", "name": "Accept edits", "description": "Approve file edits in the workspace without asking." },
      { "id": "plan", "name": "Plan", "description": "Plan carefully before executing a task." }
    ]
  },
  "configOptions": [
    {
      "id": "model",
      "name": "Model",
      "category": "model",
      "type": "select",
      "currentValue": "gemini-helium",
      "options": [
        { "value": "gemini-helium", "name": "Gemini Helium" },
        { "value": "gemini-4-hydrogen", "name": "Gemini Hydrogen" }
      ]
    },
    {
      "id": "thought_level",
      "name": "Thinking Level",
      "category": "thought_level",
      "type": "select",
      "currentValue": "high",
      "options": [
        { "value": "low", "name": "Low" },
        { "value": "medium", "name": "Medium" },
        { "value": "high", "name": "High" },
        { "value": "xhigh", "name": "Extra" }
      ]
    },
    {
      "id": "mode",
      "name": "Mode",
      "category": "mode",
      "type": "select",
      "currentValue": "default",
      "options": [
        { "value": "default", "name": "Default", "description": "Ask before edits and commands, per your permission settings." },
        { "value": "accept-edits", "name": "Accept edits", "description": "Approve file edits in the workspace without asking." },
        { "value": "plan", "name": "Plan", "description": "Plan carefully before executing a task." }
      ]
    }
  ],
  "_meta": {
    "antigravity": {
      "tier": {
        "name": "Google AI Pro · Trial",
        "id": "g1-pro-tier",
        "upgradeUri": "https://antigravity.google/g1-upgrade"
      }
    }
  }
}
```

### 6.3 `session/update` variants observed

- **`available_commands_update`** (14 entries — slash commands + built-in skills):
```json
{
  "sessionId": "9b6d8f62-6f7e-4ddb-8652-1e04a18ec3c2",
  "update": {
    "availableCommands": [
      { "name": "goal", "description": "Run until the specified goal is completely finished." },
      { "name": "compact", "description": "Compact the conversation now (summarize history to free up the context window)." }
    ],
    "sessionUpdate": "available_commands_update"
  }
}
```

- **`session_info_update`** (auto-generated thread title):
```json
{
  "sessionId": "9b6d8f62-6f7e-4ddb-8652-1e04a18ec3c2",
  "update": {
    "title": "Create smoke test hello file",
    "sessionUpdate": "session_info_update"
  }
}
```

- **`agent_thought_chunk`**:
```json
{
  "sessionId": "9b6d8f62-6f7e-4ddb-8652-1e04a18ec3c2",
  "update": {
    "content": { "text": "...", "type": "text" },
    "messageId": "step-1",
    "sessionUpdate": "agent_thought_chunk"
  }
}
```

- **`tool_call`**:
```json
{
  "sessionId": "9b6d8f62-6f7e-4ddb-8652-1e04a18ec3c2",
  "update": {
    "toolCallId": "call_8856828898721093527",
    "title": "File hello.txt",
    "name": "write_file",
    "kind": "edit",
    "status": "in_progress",
    "locations": [{ "path": "/tmp/smoke-test/hello.txt" }],
    "rawInput": {
      "Content": "Hello from Antigravity ACP smoke test! (SMOKE_TOKEN_7391)\n",
      "Overwrite": true,
      "Path": "/tmp/smoke-test/hello.txt"
    },
    "sessionUpdate": "tool_call"
  }
}
```

- **`tool_call_update`** (note built-in `diff` content block for UI rendering!):
```json
{
  "sessionId": "9b6d8f62-6f7e-4ddb-8652-1e04a18ec3c2",
  "update": {
    "toolCallId": "call_8856828898721093527",
    "kind": "edit",
    "status": "completed",
    "title": "File hello.txt",
    "name": "write_file",
    "content": [
      {
        "path": "/tmp/smoke-test/hello.txt",
        "newText": "Hello from Antigravity ACP smoke test! (SMOKE_TOKEN_7391)\n",
        "type": "diff"
      }
    ],
    "locations": [{ "path": "/tmp/smoke-test/hello.txt" }],
    "rawInput": {
      "Content": "Hello from Antigravity ACP smoke test! (SMOKE_TOKEN_7391)\n",
      "Overwrite": true,
      "Path": "/tmp/smoke-test/hello.txt"
    },
    "rawOutput": {},
    "sessionUpdate": "tool_call_update"
  }
}
```

- **`agent_message_chunk`** (note markdown `file:///` links may appear in assistant text):
```json
{
  "sessionId": "9b6d8f62-6f7e-4ddb-8652-1e04a18ec3c2",
  "update": {
    "content": { "text": "SMOKE_TOKEN_7391", "type": "text" },
    "messageId": "step-6",
    "sessionUpdate": "agent_message_chunk"
  }
}
```

- **`usage_update`** (initial `used: 0` omits `_meta`; subsequent updates carry `_meta.antigravity.turnUsage`):
```json
{
  "sessionId": "9b6d8f62-6f7e-4ddb-8652-1e04a18ec3c2",
  "update": {
    "used": 12390,
    "size": 1048576,
    "_meta": {
      "antigravity": {
        "turnUsage": {
          "inputTokens": 2322,
          "outputTokens": 108,
          "cachedReadTokens": 9960,
          "cachedWriteTokens": 0,
          "thoughtTokens": 98,
          "totalTokens": 12390
        }
      }
    },
    "sessionUpdate": "usage_update"
  }
}
```

### 6.4 `session/prompt` response

```json
{
  "stopReason": "end_turn",
  "usage": {
    "inputTokens": 2322,
    "outputTokens": 108,
    "cachedReadTokens": 9960,
    "cachedWriteTokens": 0,
    "thoughtTokens": 98,
    "totalTokens": 12390
  }
}
```

---

## 7. ACP Server Log Inspection & Quirks

Inspected logs in `/home/vscode/.gemini/antigravity-cli/log/`:
- `acp-server-20261228_204848-289.log` (unauthenticated probe)
- `acp-server-20261228_210802-156.log` (Turn 1 process, PID 156)
- `acp-server-20261228_210830-176.log` (Turn 2 cross-process resume, PID 176)

Observed quirks (none fatal; all useful to know before building `bridge/src/acp/`):

1. **Log filename pattern:** Files are named `acp-server-<YYYYMMDD_HHMMSS>-<pid>.log` (not `acp-*.log`).
2. **Duplicate capability keys in `initialize`:** `agentCapabilities` emits both camelCase and snake_case copies (`loadSession`/`load_session`, `sessionCapabilities`/`session_capabilities`, `mcpCapabilities`/`mcp_capabilities`).
3. **Relative `--gemini-dir` error (benign fallback):**
   `E... launcher.go:291] Failed to resolve GeminiDir ".gemini": .gemini must be an absolute path: path is not absolute, falling back to default`
   Pass an absolute path if ever overriding `--gemini-dir`.
4. **Missing default CLI settings file:**
   `boot.go:109] Failed to load CLI settings, using defaults: open /home/vscode/.gemini/antigravity-cli/settings.json: no such file or directory`
   *(Good place to configure explicit approval behavior if we want `session/request_permission` on edits.)*
5. **No D-Bus / file-based keyring fallback:**
   `composite_token_storage.go:182] Using file-based token storage because no D-Bus session bus detected`
   Expected in headless containers; persists cleanly across restarts.
6. **Terminal sandbox unavailable inside unprivileged Docker:**
   `W... store.go:34] Terminal sandbox unavailable: cannot create the sandbox's user namespace: fork/exec /home/vscode/.local/bin/agy: operation not permitted (EPERM)`
   Expected without privileged user-namespace capabilities.
7. **Harmless pre-auth startup warnings:** `Cache(userInfo)`, `Cache(peopleInfo)`, and `rpcs_plugin_auth.go:139` log `You are not logged into Antigravity` ~30 ms before `keyringAuth: loaded unified token` succeeds.
8. **Benign internal warnings:** `defaults.go:699] failed to get cs path: cs path /usr/bin/cs invalid`, and `file_watcher.go:194] skipping empty or temp file:` during SIGTERM shutdown.
9. **Timing profile:** `initialize` ~2 ms; first `session/new` or `session/resume` boots internal Go language server in ~35 ms (listening on a random `localhost` HTTP port) and completes auth/model bootstrap in ~3.5 s (`loadCodeAssist` ~2.2 s + `fetchAvailableModels` ~1.1 s).
10. **PII in logs:** `acp-server-*.log` logs the signed-in email address via `server_oauth.go` — ensure logs are never committed or surfaced raw in public bug reports.
11. **`RemoteControl` stays off:** `[RemoteControl] Session toggle is off, staying disconnected`.

---

## 8. Files Created / Updated in Gate 1

- [package.json](file:///c:/MobileAntigravityIDE/package.json) — Bun workspace root (`workspaces: ["bridge"]`)
- [tsconfig.json](file:///c:/MobileAntigravityIDE/tsconfig.json) — Strict Bun/TS base config
- [.gitignore](file:///c:/MobileAntigravityIDE/.gitignore) — Ignores `node_modules/`, `.env`, SQLite files, `.gemini/`, `.mobile-agy-ide/`, logs, builds
- [.dockerignore](file:///c:/MobileAntigravityIDE/.dockerignore) — Excludes `node_modules`, `.git`, `.gemini`, `docs`, etc.
- [docker/Dockerfile](file:///c:/MobileAntigravityIDE/docker/Dockerfile) — `debian:bookworm-slim` + Bun + Git + `agy` + non-root `vscode` layout
- [.devcontainer/devcontainer.json](file:///c:/MobileAntigravityIDE/.devcontainer/devcontainer.json) — 1-Devbox-per-user (`~/projects`), named volumes for `projects` and `.gemini`, ports `[8080, 5173, 3000, 8000]`, 2-core / 8 GB `hostRequirements`
- [bridge/package.json](file:///c:/MobileAntigravityIDE/bridge/package.json) — `@agentclientprotocol/sdk` pinned to `^2.16.1`
- [bridge/tsconfig.json](file:///c:/MobileAntigravityIDE/bridge/tsconfig.json) — Bridge TS config
- [bridge/scripts/smoke-acp.ts](file:///c:/MobileAntigravityIDE/bridge/scripts/smoke-acp.ts) — Automated 2-turn ACP smoke test (file write + cross-process `session/resume` recall)
- [app/README.md](file:///c:/MobileAntigravityIDE/app/README.md) — Placeholder for Phase 0C

---

## 9. Ready for Phase 0B (Clean Chat Starting Point)

Do not re-run Gate 1 or re-login — container `agy-gate1` is running with authenticated volume `agy-devbox-gemini`.

Next tasks for **Phase 0B — Gate 2 (Hono Bridge, `bun:sqlite` Replay Buffer & WS Reconnect Test)**:
1. Add `hono` and `zod` to `bridge/package.json` and build the single-origin Hono server (`bridge/src/index.ts`), SQLite schema (`bridge/src/db/schema.ts`), and ACP adapter (`bridge/src/acp/manager.ts`) using the v2.16.1 patterns in Section 5 above.
2. Serialize `session/update` persistence/broadcasts per `sessionId`, persist every event with auto-incrementing `event_id` in `bun:sqlite` (WAL mode), and support `?sessionId=...&lastEventId=N` replay on `/ws`.
3. Explicitly verify a live `session/request_permission` prompt (e.g. via a command tool call or explicit permission setting) to capture its raw JSON shape and verify `allow_once` / `reject_once` roundtrip.
4. Optionally expose `agy usage --json` in `/api/health` or `/api/usage` for the mobile header quota pill.
5. Pass `bridge/tests/ws-replay.test.ts` (force-disconnect mid-stream, emit events `4..10`, reconnect with `?lastEventId=3`, assert exact gapless/duplicate-free replay).
