import { existsSync, statSync } from "node:fs";
import { Socket } from "node:net";
import { resolve, sep } from "node:path";

export const DEFAULT_DEV_PORTS = [3000, 3001, 4173, 5173, 5174, 8000, 8080, 8888] as const;
const PORT_PROBE_TIMEOUT_MS = 150;
const MIN_PREVIEW_PORT = 1024;
const MAX_PREVIEW_PORT = 65535;
const MAX_PENDING_WS_FRAMES = 128;

const HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
] as const;

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

const HTML_ROOT_RELATIVE_ATTR_RE =
  /\b(href|src|action|poster)=("\/(?!\/|preview\/|api\/preview\/)[^"]*"|'\/(?!\/|preview\/|api\/preview\/)[^']*')/gi;

const PREVIEW_PATH_RE = /^\/preview\/([^/]+)(\/.*)?$/;

export interface ParsedPreviewMatch {
  portRaw: string;
  restPath: string;
  hasTrailingSlash: boolean;
}

export function matchPreviewPath(pathname: string): ParsedPreviewMatch | null {
  const match = PREVIEW_PATH_RE.exec(pathname);
  if (!match) return null;
  const portRaw = match[1] ?? "";
  const restPath = match[2] ?? "";
  return {
    portRaw,
    restPath,
    hasTrailingSlash: restPath.startsWith("/"),
  };
}

export function parsePreviewPort(
  rawPort: string,
  bridgePort: number
): { ok: true; port: number } | { ok: false; status: 400; error: string } {
  if (!/^\d+$/.test(rawPort)) {
    return {
      ok: false,
      status: 400,
      error: `Invalid preview port "${rawPort}". Expected an integer between ${MIN_PREVIEW_PORT} and ${MAX_PREVIEW_PORT}.`,
    };
  }
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port < MIN_PREVIEW_PORT || port > MAX_PREVIEW_PORT) {
    return {
      ok: false,
      status: 400,
      error: `Preview port ${port} is out of range (${MIN_PREVIEW_PORT}-${MAX_PREVIEW_PORT}).`,
    };
  }
  const envPortRaw = process.env.PORT;
  const envPort = envPortRaw && /^\d+$/.test(envPortRaw) ? Number.parseInt(envPortRaw, 10) : null;
  if (port === bridgePort || (envPort !== null && envPort === bridgePort && port === envPort)) {
    return {
      ok: false,
      status: 400,
      error: `Refusing to proxy bridge's own port (${port}).`,
    };
  }
  return { ok: true, port };
}

export function extractPreviewPortFromReferer(
  refererHeader: string | null | undefined,
  bridgePort: number
): number | null {
  if (!refererHeader) return null;
  let pathname: string;
  try {
    pathname = new URL(refererHeader, "http://127.0.0.1").pathname;
  } catch {
    return null;
  }
  const matched = matchPreviewPath(pathname);
  if (!matched) return null;
  const parsed = parsePreviewPort(matched.portRaw, bridgePort);
  return parsed.ok ? parsed.port : null;
}

export function isIdeStaticFile(pathname: string, appDistDir: string): boolean {
  if (!pathname.startsWith("/") || pathname === "/" || pathname === "/index.html") {
    return false;
  }
  if (!appDistDir) return false;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decodedPath.includes("\0")) return false;
  const root = resolve(appDistDir);
  const candidate = resolve(root, `.${decodedPath}`);
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
    return false;
  }
  try {
    return existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function isIdeOwnedPath(pathname: string, appDistDir: string): boolean {
  if (
    pathname === "/" ||
    pathname === "/index.html" ||
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/ws" ||
    pathname === "/preview" ||
    pathname.startsWith("/preview/")
  ) {
    return true;
  }
  return isIdeStaticFile(pathname, appDistDir);
}

export function stripFrameAncestorsCsp(headerValue: string): string | null {
  const directives = headerValue
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^frame-ancestors\b/i.test(part));
  return directives.length > 0 ? directives.join("; ") : null;
}

export function rewriteLocationHeader(location: string, port: number): string {
  const prefix = `/preview/${port}`;
  const trimmed = location.trim();
  if (!trimmed) return location;

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    if (trimmed === prefix || trimmed.startsWith(`${prefix}/`)) {
      return trimmed;
    }
    return `${prefix}${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const effectivePort = parsed.port
      ? Number.parseInt(parsed.port, 10)
      : parsed.protocol === "https:"
        ? 443
        : 80;
    if (
      (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1") &&
      effectivePort === port &&
      parsed.protocol === "http:"
    ) {
      const pathWithQuery = `${parsed.pathname || "/"}${parsed.search}${parsed.hash}`;
      if (pathWithQuery === prefix || pathWithQuery.startsWith(`${prefix}/`)) {
        return pathWithQuery;
      }
      return `${prefix}${pathWithQuery}`;
    }
  } catch {
    // Non-URL relative location (e.g., "dashboard") resolves natively under /preview/:port/
  }
  return location;
}

export function rewriteHtmlAttributes(html: string, port: number): string {
  const prefix = `/preview/${port}`;
  return html.replace(HTML_ROOT_RELATIVE_ATTR_RE, (_full, attr: string, quoted: string) => {
    const quote = quoted[0] ?? '"';
    const rawValue = quoted.slice(1, -1);
    return `${attr}=${quote}${prefix}${rawValue}${quote}`;
  });
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderPreviewOfflineHtml(port: number, detail?: string): string {
  const safeDetail = detail ? escapeHtml(detail) : "";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>No server on port ${port} — Zero Gravity IDE</title>
    <style>
      :root { color-scheme: dark; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100dvh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
        background: #0b101b;
        color: #eef2f8;
        font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      }
      .card {
        width: 100%;
        max-width: 380px;
        background: #121926;
        border: 1px solid #233046;
        border-radius: 16px;
        padding: 24px 20px;
        text-align: center;
      }
      .badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        background: #1e293b;
        border: 1px solid #334155;
        color: #98a8c0;
        font-size: 12px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        margin-bottom: 14px;
      }
      .dot { width: 7px; height: 7px; border-radius: 999px; background: #f87171; }
      h1 { font-size: 18px; margin: 0 0 8px; letter-spacing: -0.01em; }
      p { margin: 0 0 18px; font-size: 13.5px; line-height: 1.5; color: #98a8c0; }
      code {
        background: #0b101b;
        border: 1px solid #233046;
        border-radius: 6px;
        padding: 1px 5px;
        font-size: 12px;
        color: #c7d6ec;
      }
      .btn {
        appearance: none;
        border: 0;
        border-radius: 10px;
        background: #5b9dff;
        color: #07111f;
        font-weight: 600;
        font-size: 14px;
        padding: 10px 18px;
        cursor: pointer;
      }
      .detail {
        margin-top: 14px;
        font-size: 11px;
        color: #6c7d97;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        word-break: break-word;
      }
    </style>
  </head>
  <body>
    <main class="card">
      <div class="badge"><span class="dot"></span>127.0.0.1:${port}</div>
      <h1>No dev server running on :${port}</h1>
      <p>Start your app on port <code>${port}</code> (or ask Antigravity to start it), then tap retry.</p>
      <button class="btn" type="button" onclick="location.reload()">Retry Preview</button>
      ${safeDetail ? `<div class="detail">${safeDetail}</div>` : ""}
    </main>
  </body>
</html>`;
}

function buildUpstreamRequestHeaders(req: Request, port: number): Headers {
  const headers = new Headers(req.headers);
  for (const h of HOP_BY_HOP_HEADERS) {
    headers.delete(h);
  }
  headers.delete("host");
  headers.set("host", `localhost:${port}`);
  headers.set("accept-encoding", "identity");

  const reqUrl = new URL(req.url);
  headers.set("x-forwarded-host", reqUrl.host);
  headers.set("x-forwarded-proto", reqUrl.protocol.replace(":", ""));

  if (headers.has("origin")) {
    headers.set("origin", `http://localhost:${port}`);
  }

  const referer = headers.get("referer");
  if (referer) {
    try {
      const refUrl = new URL(referer);
      const refMatch = matchPreviewPath(refUrl.pathname);
      if (refMatch && Number.parseInt(refMatch.portRaw, 10) === port) {
        const refPath = refMatch.restPath || "/";
        headers.set("referer", `http://localhost:${port}${refPath}${refUrl.search}`);
      }
    } catch {
      // Leave referer untouched if malformed
    }
  }

  return headers;
}

export async function proxyHttpToPort(
  req: Request,
  port: number,
  upstreamPath: string,
  search: string
): Promise<Response> {
  const normalizedPath = upstreamPath.startsWith("/") ? upstreamPath : `/${upstreamPath}`;
  const targetUrl = `http://127.0.0.1:${port}${normalizedPath}${search}`;
  const headers = buildUpstreamRequestHeaders(req, port);
  const method = req.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method,
      headers,
      body: hasBody ? req.body : undefined,
      redirect: "manual",
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Connection refused";
    return new Response(renderPreviewOfflineHtml(port, detail), {
      status: 502,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const respHeaders = new Headers();
  const rawSetCookies =
    typeof upstream.headers.getSetCookie === "function"
      ? upstream.headers.getSetCookie()
      : [];

  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "set-cookie") return;
    if ((HOP_BY_HOP_HEADERS as readonly string[]).includes(lower)) return;
    if (lower === "content-length" || lower === "content-encoding") return;
    respHeaders.append(key, value);
  });

  for (const cookie of rawSetCookies) {
    respHeaders.append("set-cookie", cookie);
  }

  const location = respHeaders.get("location");
  if (location) {
    respHeaders.set("location", rewriteLocationHeader(location, port));
  }

  respHeaders.set("Referrer-Policy", "same-origin");

  const contentType = (respHeaders.get("content-type") ?? "").toLowerCase();
  const isHtml = contentType.includes("text/html");
  if (isHtml) {
    respHeaders.delete("x-frame-options");
    for (const cspHeader of ["content-security-policy", "content-security-policy-report-only"]) {
      const existing = respHeaders.get(cspHeader);
      if (!existing) continue;
      const cleaned = stripFrameAncestorsCsp(existing);
      if (cleaned) {
        respHeaders.set(cspHeader, cleaned);
      } else {
        respHeaders.delete(cspHeader);
      }
    }
    respHeaders.set("Cache-Control", "no-store");

    if (NULL_BODY_STATUSES.has(upstream.status) || method === "HEAD") {
      return new Response(null, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders,
      });
    }

    const rawHtml = await upstream.text();
    const rewrittenHtml = rewriteHtmlAttributes(rawHtml, port);
    return new Response(rewrittenHtml, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: respHeaders,
    });
  }

  if (NULL_BODY_STATUSES.has(upstream.status) || method === "HEAD") {
    return new Response(null, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: respHeaders,
    });
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: respHeaders,
  });
}

export function probeLocalPort(port: number, timeoutMs = PORT_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise<boolean>((resolveProbe) => {
    const socket = new Socket();
    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolveProbe(open);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, "127.0.0.1");
  });
}

export async function detectListeningDevPorts(
  trackedPorts: number[],
  bridgePort: number,
  timeoutMs = PORT_PROBE_TIMEOUT_MS
): Promise<number[]> {
  const candidates = new Set<number>();
  for (const port of [...DEFAULT_DEV_PORTS, ...trackedPorts]) {
    if (
      Number.isInteger(port) &&
      port >= MIN_PREVIEW_PORT &&
      port <= MAX_PREVIEW_PORT &&
      port !== bridgePort
    ) {
      candidates.add(port);
    }
  }
  const list = Array.from(candidates).sort((a, b) => a - b);
  const results = await Promise.all(
    list.map(async (port) => ({ port, open: await probeLocalPort(port, timeoutMs) }))
  );
  return results.filter((entry) => entry.open).map((entry) => entry.port);
}

// ---------- WebSocket Proxy for Vite / Next.js HMR ----------

export interface PreviewWsProxyData {
  kind: "preview_proxy";
  targetUrl: string;
  port: number;
  protocols: string[];
  upstream?: WebSocket;
  pending: Array<string | ArrayBuffer | Uint8Array>;
  closed: boolean;
}

function sanitizeWsCloseCode(code: number | undefined): number | undefined {
  if (code === undefined) return undefined;
  if (code === 1000 || (code >= 3000 && code <= 4999)) return code;
  return undefined;
}

export function createPreviewWsHandlers<TData>(
  honoWs: Bun.WebSocketHandler<TData>
): Bun.WebSocketHandler<TData | PreviewWsProxyData> {
  const isPreview = (
    ws: Bun.ServerWebSocket<TData | PreviewWsProxyData>
  ): ws is Bun.ServerWebSocket<PreviewWsProxyData> => {
    const data = ws.data as { kind?: unknown } | undefined;
    return Boolean(data && data.kind === "preview_proxy");
  };

  return {
    open(ws) {
      if (!isPreview(ws)) {
        honoWs.open?.(ws as Bun.ServerWebSocket<TData>);
        return;
      }

      const data = ws.data;
      let upstream: WebSocket;
      try {
        const wsOptions: { headers: Record<string, string>; protocols?: string[] } = {
          headers: {
            Host: `localhost:${data.port}`,
            Origin: `http://localhost:${data.port}`,
          },
        };
        if (data.protocols.length > 0) {
          wsOptions.protocols = data.protocols;
        }
        // Bun supports headers in WebSocket constructor options.
        upstream = new WebSocket(data.targetUrl, wsOptions as unknown as string[]);
        upstream.binaryType = "arraybuffer";
      } catch {
        data.closed = true;
        try {
          ws.close(1011, "Upstream connection failed");
        } catch {
          // ignore
        }
        return;
      }

      data.upstream = upstream;

      upstream.addEventListener("open", () => {
        if (data.closed) {
          upstream.close();
          return;
        }
        for (const msg of data.pending) {
          try {
            upstream.send(msg);
          } catch {
            break;
          }
        }
        data.pending.length = 0;
      });

      upstream.addEventListener("message", (evt) => {
        if (data.closed) return;
        try {
          const payload = evt.data;
          if (typeof payload === "string" || payload instanceof ArrayBuffer) {
            ws.send(payload);
          } else if (ArrayBuffer.isView(payload)) {
            ws.send(new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength));
          }
        } catch {
          // Client socket may have closed
        }
      });

      upstream.addEventListener("close", (evt) => {
        if (data.closed) return;
        data.closed = true;
        try {
          const code = sanitizeWsCloseCode(evt.code);
          ws.close(code, evt.reason ? evt.reason.slice(0, 120) : undefined);
        } catch {
          // ignore
        }
      });

      upstream.addEventListener("error", () => {
        if (data.closed) return;
        data.closed = true;
        try {
          ws.close(1011, "Upstream WebSocket error");
        } catch {
          // ignore
        }
      });
    },
    message(ws, message) {
      if (!isPreview(ws)) {
        honoWs.message?.(ws as Bun.ServerWebSocket<TData>, message);
        return;
      }

      const data = ws.data;
      if (data.closed) return;
      const upstream = data.upstream;
      if (upstream && upstream.readyState === WebSocket.OPEN) {
        try {
          upstream.send(message);
        } catch {
          // ignore send errors on closing upstream
        }
      } else if (data.pending.length < MAX_PENDING_WS_FRAMES) {
        data.pending.push(
          typeof message === "string" ? message : new Uint8Array(message)
        );
      }
    },
    close(ws, code, reason) {
      if (!isPreview(ws)) {
        honoWs.close?.(ws as Bun.ServerWebSocket<TData>, code, reason);
        return;
      }

      const data = ws.data;
      data.closed = true;
      data.pending.length = 0;
      const upstream = data.upstream;
      if (upstream && upstream.readyState <= WebSocket.OPEN) {
        try {
          const safeCode = sanitizeWsCloseCode(code);
          upstream.close(safeCode, reason ? reason.slice(0, 120) : undefined);
        } catch {
          // ignore
        }
      }
    },
    drain(ws) {
      if (!isPreview(ws)) {
        honoWs.drain?.(ws as Bun.ServerWebSocket<TData>);
      }
    },
  };
}

export function createBridgeFetchHandler(options: {
  appFetch: (req: Request, server: Bun.Server<unknown>) => Response | Promise<Response>;
  getBridgePort: () => number;
  appDistDir: string;
}): (req: Request, server: Bun.Server<unknown>) => Response | undefined | Promise<Response | undefined> {
  return (req, server) => {
    const upgradeHeader = req.headers.get("upgrade");
    if (upgradeHeader && upgradeHeader.toLowerCase() === "websocket") {
      const url = new URL(req.url);
      const bridgePort = options.getBridgePort();

      let targetPort: number | null = null;
      let upstreamPath = url.pathname;

      const previewMatch = matchPreviewPath(url.pathname);
      if (previewMatch) {
        const parsed = parsePreviewPort(previewMatch.portRaw, bridgePort);
        if (!parsed.ok) {
          return new Response(JSON.stringify({ error: parsed.error }), {
            status: parsed.status,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        targetPort = parsed.port;
        upstreamPath = previewMatch.restPath || "/";
      } else if (url.pathname !== "/ws" && !isIdeOwnedPath(url.pathname, options.appDistDir)) {
        targetPort = extractPreviewPortFromReferer(req.headers.get("referer"), bridgePort);
      }

      if (targetPort !== null) {
        const rawProto = req.headers.get("sec-websocket-protocol") ?? "";
        const protocols = rawProto
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
        const targetUrl = `ws://127.0.0.1:${targetPort}${upstreamPath}${url.search}`;
        const wsData: PreviewWsProxyData = {
          kind: "preview_proxy",
          targetUrl,
          port: targetPort,
          protocols,
          pending: [],
          closed: false,
        };
        const upgraded = server.upgrade(req, { data: wsData });
        if (upgraded) {
          return undefined;
        }
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
    }

    return options.appFetch(req, server);
  };
}
