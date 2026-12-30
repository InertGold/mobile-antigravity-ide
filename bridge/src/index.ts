import { websocket } from "@hono/bun";
import { mkdirSync } from "node:fs";
import { AcpSessionManager } from "./acp/manager.ts";
import { AgyCliService } from "./cli/agy-cli.ts";
import { AgyAuthFlowManager } from "./cli/auth-flow.ts";
import { loadConfig, redactSensitive } from "./config.ts";
import { ConfigManager } from "./config/manager.ts";
import { EventStore } from "./db/store.ts";
import { ShadowCheckpointManager } from "./git/checkpoints.ts";
import { JailedGitService } from "./git/service.ts";
import { PreviewErrorBuffer } from "./runtime/preview-errors.ts";
import {
  createBridgeFetchHandler,
  createPreviewWsHandlers,
} from "./runtime/preview-proxy.ts";
import { ProcessManager } from "./runtime/process-manager.ts";
import { createBridgeApp } from "./server.ts";
import { WsHub } from "./ws/hub.ts";

const config = loadConfig();
mkdirSync(config.projectsRoot, { recursive: true });
mkdirSync(config.checkpointsDir, { recursive: true });

const store = new EventStore(config.dbPath);
const hub = new WsHub(store);
const cli = new AgyCliService({
  agyBin: config.agyBin,
  authCacheTtlMs: config.authCacheTtlMs,
  usageCacheTtlMs: config.usageCacheTtlMs,
});
const authFlow = new AgyAuthFlowManager({
  agyBin: config.agyBin,
  authCache: cli,
});
const checkpoints = new ShadowCheckpointManager(config.projectsRoot, config.checkpointsDir, store);
const git = new JailedGitService(config.projectsRoot, config.maxFileBytes);
const processes = new ProcessManager(config.projectsRoot, config.maxRunningProcesses);
const previewErrors = new PreviewErrorBuffer();
const configManager = new ConfigManager(config.projectsRoot, config.mcpConfigPath);
const sessions = new AcpSessionManager(config, store, hub, checkpoints);

let listeningPort = config.port;

const app = createBridgeApp({
  config,
  store,
  hub,
  sessions,
  cli,
  authFlow,
  checkpoints,
  git,
  processes,
  configManager,
  previewErrors,
  getBridgePort: () => listeningPort,
});

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch: createBridgeFetchHandler({
    appFetch: app.fetch,
    getBridgePort: () => listeningPort,
    appDistDir: config.appDistDir,
  }),
  websocket: createPreviewWsHandlers(websocket),
});
listeningPort = server.port ?? config.port;

console.log(
  JSON.stringify({
    event: "bridge_started",
    url: `http://${config.host}:${server.port}`,
    projectsRoot: config.projectsRoot,
    dbPath: config.dbPath,
    bunVersion: Bun.version,
    pid: process.pid,
  })
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(JSON.stringify({ event: "bridge_stopping", signal }));
  hub.closeAll(1001, "Bridge shutting down");
  await authFlow.shutdown();
  await processes.shutdown();
  await sessions.shutdown();
  store.close();
  server.stop(true);
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

process.on("unhandledRejection", (reason) => {
  const raw = reason instanceof Error ? reason.stack || reason.message : String(reason);
  console.error(
    JSON.stringify({
      event: "unhandled_rejection",
      error: redactSensitive(raw),
      timestamp: new Date().toISOString(),
    })
  );
});

process.on("uncaughtException", (err) => {
  const raw = err instanceof Error ? err.stack || err.message : String(err);
  console.error(
    JSON.stringify({
      event: "uncaught_exception",
      error: redactSensitive(raw),
      timestamp: new Date().toISOString(),
    })
  );
});
