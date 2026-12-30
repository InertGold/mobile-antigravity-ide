import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { websocket } from "@hono/bun";
import { AcpSessionManager } from "../acp/manager.ts";
import { AgyCliService } from "../cli/agy-cli.ts";
import { AgyAuthFlowManager } from "../cli/auth-flow.ts";
import { childEnvWithoutPort, type BridgeConfig } from "../config.ts";
import { ConfigManager } from "../config/manager.ts";
import { EventStore } from "../db/store.ts";
import { ShadowCheckpointManager } from "../git/checkpoints.ts";
import { JailedGitService } from "../git/service.ts";
import { PreviewErrorBuffer } from "./preview-errors.ts";
import {
  createBridgeFetchHandler,
  createPreviewWsHandlers,
  rewriteHtmlAttributes,
  rewriteLocationHeader,
  stripFrameAncestorsCsp,
} from "./preview-proxy.ts";
import { ProcessManager } from "./process-manager.ts";
import { createBridgeApp } from "../server.ts";
import { WsHub } from "../ws/hub.ts";

async function findFreeClosedPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

describe("preview proxy helpers", () => {
  test("strips frame-ancestors while keeping remaining CSP directives", () => {
    expect(
      stripFrameAncestorsCsp("default-src 'self'; frame-ancestors 'none'; img-src *")
    ).toBe("default-src 'self'; img-src *");
    expect(stripFrameAncestorsCsp("frame-ancestors 'self' https://example.com")).toBeNull();
  });

  test("rewrites root-relative and localhost Location headers safely", () => {
    expect(rewriteLocationHeader("/login?next=/home", 3000)).toBe("/preview/3000/login?next=/home");
    expect(rewriteLocationHeader("http://localhost:3000/dashboard", 3000)).toBe(
      "/preview/3000/dashboard"
    );
    expect(rewriteLocationHeader("http://127.0.0.1:3000/settings?tab=1", 3000)).toBe(
      "/preview/3000/settings?tab=1"
    );
    expect(rewriteLocationHeader("https://example.com/oauth", 3000)).toBe(
      "https://example.com/oauth"
    );
    expect(rewriteLocationHeader("//cdn.example.com/file.js", 3000)).toBe(
      "//cdn.example.com/file.js"
    );
    expect(rewriteLocationHeader("/preview/3000/already", 3000)).toBe(
      "/preview/3000/already"
    );
  });

  test("rewrites HTML root-relative attributes without touching //, external, or capture.js", () => {
    const html = [
      '<link rel="stylesheet" href="/styles.css">',
      '<script src="/@vite/client"></script>',
      "<script src='/app.js'></script>",
      '<form action="/login">',
      '<script src="//cdn.example.com/lib.js"></script>',
      '<a href="https://example.com/docs">Docs</a>',
      '<a href="about.html">About</a>',
      '<script src="/api/preview/capture.js?project=demo"></script>',
      '<a href="/preview/3000/home">Home</a>',
    ].join("\n");

    const rewritten = rewriteHtmlAttributes(html, 3000);
    expect(rewritten).toContain('href="/preview/3000/styles.css"');
    expect(rewritten).toContain('src="/preview/3000/@vite/client"');
    expect(rewritten).toContain("src='/preview/3000/app.js'");
    expect(rewritten).toContain('action="/preview/3000/login"');
    expect(rewritten).toContain('src="//cdn.example.com/lib.js"');
    expect(rewritten).toContain('href="https://example.com/docs"');
    expect(rewritten).toContain('href="about.html"');
    expect(rewritten).toContain('src="/api/preview/capture.js?project=demo"');
    expect(rewritten).toContain('href="/preview/3000/home"');
  });

  test("childEnvWithoutPort strips PORT so child dev servers never inherit bridge port", () => {
    const prev = process.env.PORT;
    process.env.PORT = "8787";
    try {
      const clean = childEnvWithoutPort({ FORCE_COLOR: "0" });
      expect(clean.PORT).toBeUndefined();
      expect("PORT" in clean).toBe(false);
      expect(clean.FORCE_COLOR).toBe("0");
    } finally {
      if (prev === undefined) delete process.env.PORT;
      else process.env.PORT = prev;
    }
  });
});

describe("same-origin preview proxy integration", () => {
  let sandbox = "";
  let upstreamServer: Bun.Server<undefined>;
  let bridgeServer: Bun.Server<unknown>;
  let store: EventStore;
  let authFlow: AgyAuthFlowManager;
  let processes: ProcessManager;
  let sessions: AcpSessionManager;
  let upstreamPort = 0;
  let bridgePort = 0;
  let closedPort = 0;

  beforeAll(async () => {
    sandbox = await mkdtemp(join(tmpdir(), "preview-proxy-test-"));
    const projectsRoot = join(sandbox, "projects");
    const checkpointsDir = join(sandbox, "checkpoints");
    const appDistDir = join(sandbox, "dist");
    const dbPath = join(sandbox, "state.db");
    const mcpPath = join(sandbox, "mcp.json");
    await mkdir(projectsRoot, { recursive: true });
    await mkdir(checkpointsDir, { recursive: true });
    await mkdir(join(appDistDir, "assets"), { recursive: true });
    await writeFile(join(appDistDir, "index.html"), "<!doctype html><html><body>IDE</body></html>");
    await writeFile(join(appDistDir, "assets", "ide-main.js"), "console.log('ide');");

    upstreamServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === "/hmr" && req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          if (srv.upgrade(req)) return undefined;
          return new Response("Upgrade failed", { status: 400 });
        }
        if (url.pathname === "/") {
          return new Response(
            `<!doctype html><html><head><link rel="stylesheet" href="rel.css"><link rel="stylesheet" href="/root.css"><script src="/app.js"></script></head><body>Host=${req.headers.get("host")}</body></html>`,
            {
              status: 200,
              headers: {
                "Content-Type": "text/html; charset=utf-8",
                "X-Frame-Options": "DENY",
                "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
              },
            }
          );
        }
        if (url.pathname === "/rel.css") {
          return new Response("body { color: white; }", {
            status: 200,
            headers: { "Content-Type": "text/css; charset=utf-8" },
          });
        }
        if (url.pathname === "/root.css") {
          return new Response("h1 { color: cyan; }", {
            status: 200,
            headers: { "Content-Type": "text/css; charset=utf-8" },
          });
        }
        if (url.pathname === "/app.js") {
          return new Response("export const ok = true;", {
            status: 200,
            headers: { "Content-Type": "application/javascript; charset=utf-8" },
          });
        }
        if (url.pathname === "/@vite/client") {
          return new Response("/* vite client */", {
            status: 200,
            headers: { "Content-Type": "application/javascript; charset=utf-8" },
          });
        }
        if (url.pathname === "/redirect-rel") {
          return new Response(null, {
            status: 302,
            headers: { Location: "/login" },
          });
        }
        if (url.pathname === "/redirect-abs") {
          return new Response(null, {
            status: 302,
            headers: { Location: `http://localhost:${upstreamServer.port}/after-login?ok=1` },
          });
        }
        if (url.pathname === "/echo") {
          return new Response(JSON.stringify({ method: req.method, q: url.search }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
      websocket: {
        message(ws, msg) {
          ws.send(`echo:${String(msg)}`);
        },
      },
    });
    upstreamPort = upstreamServer.port!;
    closedPort = await findFreeClosedPort();

    const config: BridgeConfig = {
      port: 0,
      host: "127.0.0.1",
      projectsRoot,
      dbPath,
      checkpointsDir,
      appDistDir,
      agyBin: "agy",
      permissionTimeoutMs: 5000,
      turnTimeoutMs: 5000,
      usageCacheTtlMs: 60_000,
      authCacheTtlMs: 60_000,
      maxFileBytes: 2 * 1024 * 1024,
      maxRunningProcesses: 2,
      mcpConfigPath: mcpPath,
      circuitBreakerThreshold: 3,
      circuitBreakerCooldownMs: 1000,
      maxPromptsPerSession: 10,
    };

    store = new EventStore(dbPath);
    const hub = new WsHub(store);
    const cli = new AgyCliService({
      agyBin: "agy",
      authCacheTtlMs: 60_000,
      usageCacheTtlMs: 60_000,
    });
    authFlow = new AgyAuthFlowManager({ agyBin: "agy", authCache: cli });
    const checkpoints = new ShadowCheckpointManager(projectsRoot, checkpointsDir, store);
    const git = new JailedGitService(projectsRoot, config.maxFileBytes);
    processes = new ProcessManager(projectsRoot, 2);
    const configManager = new ConfigManager(projectsRoot, mcpPath);
    const previewErrors = new PreviewErrorBuffer();
    sessions = new AcpSessionManager(config, store, hub, checkpoints);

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
      getBridgePort: () => bridgePort,
    });

    bridgeServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: createBridgeFetchHandler({
        appFetch: app.fetch,
        getBridgePort: () => bridgePort,
        appDistDir,
      }),
      websocket: createPreviewWsHandlers(websocket),
    });
    bridgePort = bridgeServer.port!;
  });

  afterAll(async () => {
    await authFlow.shutdown();
    await processes.shutdown();
    await sessions.shutdown();
    store.close();
    bridgeServer.stop(true);
    upstreamServer.stop(true);
    await rm(sandbox, { recursive: true, force: true });
  });

  test("/preview/:port redirects to /preview/:port/ with 307", async () => {
    const res = await fetch(`http://127.0.0.1:${bridgePort}/preview/${upstreamPort}?a=1`, {
      redirect: "manual",
    });
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`/preview/${upstreamPort}/?a=1`);
  });

  test("proxies HTML, strips X-Frame-Options and frame-ancestors, sets same-origin Referrer-Policy, and serves relative/root-relative CSS & JS", async () => {
    const res = await fetch(`http://127.0.0.1:${bridgePort}/preview/${upstreamPort}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("content-security-policy")).toBe("default-src 'self'");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");

    const html = await res.text();
    expect(html).toContain(`Host=localhost:${upstreamPort}`);
    expect(html).toContain('href="rel.css"');
    expect(html).toContain(`href="/preview/${upstreamPort}/root.css"`);
    expect(html).toContain(`src="/preview/${upstreamPort}/app.js"`);

    const relCss = await fetch(`http://127.0.0.1:${bridgePort}/preview/${upstreamPort}/rel.css`);
    expect(relCss.status).toBe(200);
    expect(await relCss.text()).toContain("color: white");

    const rootCss = await fetch(`http://127.0.0.1:${bridgePort}/preview/${upstreamPort}/root.css`);
    expect(rootCss.status).toBe(200);
    expect(await rootCss.text()).toContain("color: cyan");

    const appJs = await fetch(`http://127.0.0.1:${bridgePort}/preview/${upstreamPort}/app.js`);
    expect(appJs.status).toBe(200);
    expect(await appJs.text()).toContain("export const ok = true");
  });

  test("proxies Referer-matched Vite sub-requests while protecting IDE assets and /api/*", async () => {
    const viteRes = await fetch(`http://127.0.0.1:${bridgePort}/@vite/client`, {
      headers: { Referer: `http://127.0.0.1:${bridgePort}/preview/${upstreamPort}/` },
    });
    expect(viteRes.status).toBe(200);
    expect(await viteRes.text()).toContain("vite client");

    const ideAsset = await fetch(`http://127.0.0.1:${bridgePort}/assets/ide-main.js`, {
      headers: { Referer: `http://127.0.0.1:${bridgePort}/preview/${upstreamPort}/` },
    });
    expect(ideAsset.status).toBe(200);
    expect(await ideAsset.text()).toContain("ide");

    const apiRes = await fetch(`http://127.0.0.1:${bridgePort}/api/health`, {
      headers: { Referer: `http://127.0.0.1:${bridgePort}/preview/${upstreamPort}/` },
    });
    expect(apiRes.status).toBe(200);
    const json = (await apiRes.json()) as { ok: boolean };
    expect(json.ok).toBe(true);
  });

  test("rewrites relative and localhost redirect Location headers into /preview/:port/", async () => {
    const rel = await fetch(`http://127.0.0.1:${bridgePort}/preview/${upstreamPort}/redirect-rel`, {
      redirect: "manual",
    });
    expect(rel.status).toBe(302);
    expect(rel.headers.get("location")).toBe(`/preview/${upstreamPort}/login`);

    const abs = await fetch(`http://127.0.0.1:${bridgePort}/preview/${upstreamPort}/redirect-abs`, {
      redirect: "manual",
    });
    expect(abs.status).toBe(302);
    expect(abs.headers.get("location")).toBe(`/preview/${upstreamPort}/after-login?ok=1`);
  });

  test("rejects self-proxy to bridge's own port and invalid ports with 400", async () => {
    const selfRes = await fetch(`http://127.0.0.1:${bridgePort}/preview/${bridgePort}/`);
    expect(selfRes.status).toBe(400);

    const lowPort = await fetch(`http://127.0.0.1:${bridgePort}/preview/80/`);
    expect(lowPort.status).toBe(400);

    const badPort = await fetch(`http://127.0.0.1:${bridgePort}/preview/notaport/`);
    expect(badPort.status).toBe(400);

    // /preview, /preview/, and /api/unknown must NEVER fall through to IDE index.html
    for (const path of ["/preview", "/preview/"]) {
      const res = await fetch(`http://127.0.0.1:${bridgePort}${path}`);
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain("application/json");
    }
    const unknownApi = await fetch(`http://127.0.0.1:${bridgePort}/api/does-not-exist`);
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.headers.get("content-type")).toContain("application/json");
  });

  test("returns friendly dark 502 HTML page for closed port", async () => {
    const res = await fetch(`http://127.0.0.1:${bridgePort}/preview/${closedPort}/`);
    expect(res.status).toBe(502);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain(`No dev server running on :${closedPort}`);
    expect(html).toContain("Retry Preview");
  });

  test("proxies WebSocket upgrades for HMR", async () => {
    const reply = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bridgePort}/preview/${upstreamPort}/hmr`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("WebSocket proxy timed out"));
      }, 4000);
      ws.addEventListener("open", () => ws.send("ping-hmr"));
      ws.addEventListener("message", (evt) => {
        clearTimeout(timer);
        ws.close();
        resolve(String(evt.data));
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("WebSocket proxy error"));
      });
    });
    expect(reply).toBe("echo:ping-hmr");
  });

  test("GET /api/preview/ports detects live tracked dev server port and excludes bridge port", async () => {
    const projectDir = join(sandbox, "projects", "demo-port");
    await mkdir(projectDir, { recursive: true });
    const dynamicPort = await findFreeClosedPort();
    const liveProc = await processes.start({
      project: "demo-port",
      command: `bun -e "Bun.serve({hostname:'127.0.0.1',port:${dynamicPort},fetch:()=>new Response('ok')}); console.log('listening on http://localhost:${dynamicPort}'); setTimeout(()=>{}, 15000)"`,
      label: "live-srv",
    });

    try {
      // Wait for process log parser to detect the port
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const list = await processes.list("demo-port");
        if (list[0]?.detectedPorts.includes(dynamicPort)) break;
        await new Promise((r) => setTimeout(r, 80));
      }

      const portsRes = await fetch(`http://127.0.0.1:${bridgePort}/api/preview/ports`);
      expect(portsRes.status).toBe(200);
      const data = (await portsRes.json()) as { ports: number[] };
      expect(data.ports).toContain(dynamicPort);
      expect(data.ports).not.toContain(bridgePort);
    } finally {
      await processes.stop(liveProc.id);
    }
  });
});
