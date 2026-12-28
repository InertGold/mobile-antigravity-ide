import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as acp from "@agentclientprotocol/sdk";

const WORK_DIR = "/tmp/smoke-test";
const HELLO_FILE = join(WORK_DIR, "hello.txt");
const TRACE_FILE = join(WORK_DIR, "acp-events.jsonl");
const MARKER = "SMOKE_TOKEN_7391";
const TURN_TIMEOUT_MS = 120_000;

interface TraceEntry {
  ts: string;
  phase: string;
  event: string;
  data: unknown;
}

const trace: TraceEntry[] = [];
const counts = {
  sessionUpdates: 0,
  updateTypes: {} as Record<string, number>,
  permissionRequests: 0,
  fallbackRequests: 0,
  fallbackNotifications: 0,
};

function record(phase: string, event: string, data: unknown): void {
  const entry: TraceEntry = {
    ts: new Date().toISOString(),
    phase,
    event,
    data,
  };
  trace.push(entry);
  console.log(`\n[${phase}] ${event}:\n${JSON.stringify(data, null, 2)}`);
}

function getProcessRssKb(pid: number): number | null {
  try {
    const text = readFileSync(`/proc/${pid}/status`, "utf8");
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(text);
    return match?.[1] ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: Timer | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms during ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

interface SpawnedAgent {
  proc: ReturnType<typeof Bun.spawn>;
  stream: acp.Stream;
  stderrLines: string[];
}

function spawnAgyAcp(cwd: string): SpawnedAgent {
  const args = ["acp", "--stdio"];
  console.log(`Spawning: agy ${args.join(" ")} (cwd=${cwd})`);

  const proc = Bun.spawn(["agy", ...args], {
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  if (!proc.stdin || typeof proc.stdin === "number" || !proc.stdout || typeof proc.stdout === "number") {
    throw new Error("Failed to open stdin/stdout pipes for agy acp");
  }

  const stderrLines: string[] = [];
  if (proc.stderr && typeof proc.stderr !== "number") {
    const reader = proc.stderr.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim()) {
              stderrLines.push(line);
              console.error(`[agy stderr] ${line}`);
            }
          }
        }
        if (buffer.trim()) {
          stderrLines.push(buffer);
          console.error(`[agy stderr] ${buffer}`);
        }
      } catch {
        // Ignore stream shutdown errors during cleanup
      }
    })();
  }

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
  return { proc, stream, stderrLines };
}

function buildClient(phaseRef: { current: string }, collectedTextRef: { current: string }) {
  return acp
    .client({ name: "mobile-agy-ide-smoke" })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      counts.sessionUpdates += 1;
      const updateKind = params.update.sessionUpdate;
      counts.updateTypes[updateKind] = (counts.updateTypes[updateKind] ?? 0) + 1;

      if (updateKind === "agent_message_chunk" && params.update.content.type === "text") {
        collectedTextRef.current += params.update.content.text;
      }

      // Record every distinct shape in full; keep raw JSON exact
      record(phaseRef.current, `session/update (${updateKind})`, params);
    })
    .onRequest(acp.methods.client.session.requestPermission, ({ requestId, params }) => {
      counts.permissionRequests += 1;
      record(phaseRef.current, `session/request_permission (id=${String(requestId)})`, params);

      const allowOnce = params.options.find((opt) => opt.kind === "allow_once");
      const allowAny = params.options.find((opt) => opt.kind === "allow_always");
      const chosen = allowOnce ?? allowAny ?? params.options[0];

      const response: acp.RequestPermissionResponse = chosen
        ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
        : { outcome: { outcome: "cancelled" } };

      record(phaseRef.current, "session/request_permission -> response", {
        chosenOption: chosen ?? null,
        response,
      });
      return response;
    })
    .onRequest("*", ({ method, requestId, params }) => {
      counts.fallbackRequests += 1;
      record(phaseRef.current, `fallback request ${method} (id=${String(requestId)})`, params);
      throw acp.RequestError.methodNotFound(method);
    })
    .onNotification("*", ({ method, params }) => {
      counts.fallbackNotifications += 1;
      record(phaseRef.current, `fallback notification ${method}`, params);
    });
}

async function run(): Promise<void> {
  await rm(WORK_DIR, { recursive: true, force: true });
  await mkdir(WORK_DIR, { recursive: true });

  const phaseRef = { current: "boot" };
  const textRef = { current: "" };
  const clientApp = buildClient(phaseRef, textRef);

  const agent1 = spawnAgyAcp(WORK_DIR);
  let sessionId = "";
  const state: { initResult: acp.InitializeResponse | null } = { initResult: null };
  let rssAfterInitKb: number | null = null;
  let rssAfterTurn1Kb: number | null = null;
  let turn1Text = "";
  let turn2Text = "";
  let turnCount = 0;
  const resumeResult: {
    attempted: boolean;
    method: string | null;
    ok: boolean;
    error?: string;
    recalled: boolean;
    fallbackTried?: string;
    fallbackOk?: boolean;
    fallbackError?: string;
  } = {
    attempted: false,
    method: null,
    ok: false,
    recalled: false,
  };

  try {
    await clientApp.connectWith(agent1.stream, async (ctx) => {
      // 1. Initialize
      phaseRef.current = "initialize";
      state.initResult = await withTimeout(
        ctx.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: {
            name: "mobile-agy-ide-smoke",
            version: "0.1.0",
          },
        }),
        TURN_TIMEOUT_MS,
        "initialize"
      );
      record("initialize", "initialize -> response", state.initResult);
      rssAfterInitKb = getProcessRssKb(agent1.proc.pid);
      console.log(`\n[metrics] agy acp RSS after initialize: ${rssAfterInitKb !== null ? `${(rssAfterInitKb / 1024).toFixed(1)} MiB` : "unknown"}`);

      // 2. Create new session
      phaseRef.current = "session/new";
      const sessionRes = await withTimeout(
        ctx.request(acp.methods.agent.session.new, {
          cwd: WORK_DIR,
          mcpServers: [],
        }),
        TURN_TIMEOUT_MS,
        "session/new"
      );
      sessionId = sessionRes.sessionId;
      record("session/new", "session/new -> response", sessionRes);

      // 3. Turn 1: create hello-world file in /tmp/smoke-test
      phaseRef.current = "turn-1";
      textRef.current = "";
      turnCount += 1;
      const turn1Prompt =
        `Create a file at ${HELLO_FILE} containing exactly this single line:\n` +
        `Hello from Antigravity ACP smoke test! (${MARKER})\n` +
        `Then confirm in one short sentence.`;

      const turn1Res = await withTimeout(
        ctx.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: turn1Prompt }],
        }),
        TURN_TIMEOUT_MS,
        "turn-1 session/prompt"
      );
      turn1Text = textRef.current;
      rssAfterTurn1Kb = getProcessRssKb(agent1.proc.pid);
      record("turn-1", "session/prompt -> response", turn1Res);

      const fileCreated = existsSync(HELLO_FILE);
      const fileContent = fileCreated ? await readFile(HELLO_FILE, "utf8") : null;
      record("turn-1", "file-verification", { path: HELLO_FILE, fileCreated, fileContent });

      if (!fileCreated) {
        console.warn(`WARNING: Expected file ${HELLO_FILE} was not created during turn 1.`);
      }
    });
  } finally {
    agent1.proc.kill();
    await agent1.proc.exited.catch(() => undefined);
  }

  // 4. Turn 2 (cross-process session resume, capped at 2 prompt turns total)
  const caps = state.initResult?.agentCapabilities;
  const canResume = Boolean(caps?.sessionCapabilities?.resume);
  const canLoad = Boolean(caps?.loadSession);

  if (sessionId && (canResume || canLoad)) {
    resumeResult.attempted = true;
    const phase2Ref = { current: "resume-boot" };
    const text2Ref = { current: "" };
    const clientApp2 = buildClient(phase2Ref, text2Ref);
    const agent2 = spawnAgyAcp(WORK_DIR);

    try {
      await clientApp2.connectWith(agent2.stream, async (ctx) => {
        phase2Ref.current = "resume-init";
        await withTimeout(
          ctx.request(acp.methods.agent.initialize, {
            protocolVersion: acp.PROTOCOL_VERSION,
            clientCapabilities: {},
            clientInfo: { name: "mobile-agy-ide-smoke", version: "0.1.0" },
          }),
          TURN_TIMEOUT_MS,
          "resume initialize"
        );

        let attached = false;
        if (canResume) {
          resumeResult.method = "session/resume";
          phase2Ref.current = "session/resume";
          try {
            const resumeRes = await withTimeout(
              ctx.request(acp.methods.agent.session.resume, {
                sessionId,
                cwd: WORK_DIR,
                mcpServers: [],
              }),
              TURN_TIMEOUT_MS,
              "session/resume"
            );
            record("session/resume", "session/resume -> response", resumeRes);
            resumeResult.ok = true;
            attached = true;
          } catch (err) {
            const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
            resumeResult.error = message;
            record("session/resume", "session/resume -> error", { message });
          }
        }

        if (!attached && canLoad) {
          resumeResult.fallbackTried = "session/load";
          phase2Ref.current = "session/load";
          try {
            const loadRes = await withTimeout(
              ctx.request(acp.methods.agent.session.load, {
                sessionId,
                cwd: WORK_DIR,
                mcpServers: [],
              }),
              TURN_TIMEOUT_MS,
              "session/load"
            );
            record("session/load", "session/load -> response", loadRes);
            resumeResult.fallbackOk = true;
            resumeResult.method = "session/load";
            attached = true;
          } catch (err) {
            const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
            resumeResult.fallbackError = message;
            record("session/load", "session/load -> error", { message });
          }
        }

        if (attached) {
          phase2Ref.current = "turn-2-after-resume";
          text2Ref.current = "";
          turnCount += 1;
          const turn2Res = await withTimeout(
            ctx.request(acp.methods.agent.session.prompt, {
              sessionId,
              prompt: [
                {
                  type: "text",
                  text:
                    "Without reading any files or calling any tools, what exact token string in parentheses did you just write into hello.txt in the previous turn? Reply with just the token.",
                },
              ],
            }),
            TURN_TIMEOUT_MS,
            "turn-2 session/prompt"
          );
          turn2Text = text2Ref.current;
          record("turn-2-after-resume", "session/prompt -> response", turn2Res);
          resumeResult.recalled = turn2Text.includes(MARKER);
          record("turn-2-after-resume", "context-check", {
            expectedMarker: MARKER,
            assistantReply: turn2Text.trim(),
            recalled: resumeResult.recalled,
          });
        }
      });
    } catch (err) {
      const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      if (!resumeResult.error) resumeResult.error = message;
      record("turn-2-error", "resume-turn-error", { message });
    } finally {
      agent2.proc.kill();
      await agent2.proc.exited.catch(() => undefined);
    }
  }

  const summary = {
    sdkVersion: "2.16.1 (stable v1 entrypoint)",
    protocolVersion: acp.PROTOCOL_VERSION,
    turnCount,
    sessionId,
    agentInfo: state.initResult?.agentInfo ?? null,
    agentCapabilities: state.initResult?.agentCapabilities ?? null,
    rssAfterInitMiB: rssAfterInitKb !== null ? Number((rssAfterInitKb / 1024).toFixed(1)) : null,
    rssAfterTurn1MiB: rssAfterTurn1Kb !== null ? Number((rssAfterTurn1Kb / 1024).toFixed(1)) : null,
    counts,
    turn1TextLength: turn1Text.length,
    turn1FileExists: existsSync(HELLO_FILE),
    turn2Reply: turn2Text.trim(),
    turn2RecalledMarker: turn2Text.includes(MARKER),
    crossProcessResume: resumeResult,
    stderrLineCount: agent1.stderrLines.length,
  };

  await writeFile(TRACE_FILE, trace.map((entry) => JSON.stringify(entry)).join("\n") + "\n", "utf8");
  console.log("\n=== SMOKE TEST SUMMARY ===");
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nFull raw event trace saved to: ${TRACE_FILE}`);

  const passed =
    Boolean(sessionId) &&
    turnCount === 2 &&
    counts.sessionUpdates > 0 &&
    existsSync(HELLO_FILE) &&
    turn2Text.includes(MARKER);

  if (!passed) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error("Smoke test failed:", err);
  process.exit(1);
});
