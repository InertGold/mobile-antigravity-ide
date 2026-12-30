import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveChatTitle, EventStore, isGenericChatTitle } from "../db/store.ts";
import { buildStaticServerCommand } from "./process-manager.ts";

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Failed to get free port"));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

async function waitForServer(url: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // still starting
    }
    await Bun.sleep(50);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

describe("buildStaticServerCommand", () => {
  test("prefers short bun static-server.ts script (<=1000 chars) when python3 is absent and falls back to python3 if bun is absent", () => {
    const bunCmd = buildStaticServerCommand(8000, { hasBun: true, hasPython3: false });
    expect(bunCmd.command).toContain("static-server.ts 8000");
    expect(bunCmd.command.length).toBeLessThanOrEqual(1000);
    expect(bunCmd.command).not.toContain("python3");
    expect(bunCmd.command).not.toContain("bun -e");
    expect(bunCmd.command).not.toContain("bun ./index.html");

    const pyCmd = buildStaticServerCommand(8000, { hasBun: false, hasPython3: true });
    expect(pyCmd.command).toBe("python3 -m http.server 8000 --bind 127.0.0.1");
  });

  test("generated bun static server serves index.html, styles.css, and app.js with 200 OK and blocks traversal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-static-test-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><html><body>PeakFit</body></html>");
    writeFileSync(join(dir, "styles.css"), "body { color: #0f172a; }");
    writeFileSync(join(dir, "app.js"), "console.log('ready');");

    const port = await findFreePort();
    const { command } = buildStaticServerCommand(port, { hasBun: true, hasPython3: false });
    const proc = Bun.spawn(["sh", "-c", command], {
      cwd: dir,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    try {
      const base = `http://127.0.0.1:${port}`;
      await waitForServer(`${base}/`);

      const htmlRes = await fetch(`${base}/`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-type")).toContain("text/html");
      expect(await htmlRes.text()).toContain("PeakFit");

      const cssRes = await fetch(`${base}/styles.css`);
      expect(cssRes.status).toBe(200);
      expect(cssRes.headers.get("content-type")).toContain("text/css");
      expect(await cssRes.text()).toContain("color: #0f172a");

      const jsRes = await fetch(`${base}/app.js`);
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get("content-type")).toContain("javascript");
      expect(await jsRes.text()).toContain("console.log('ready')");

      // Encoded traversal attempt must never leak files outside cwd
      const travRes = await fetch(`${base}/%2e%2e/%2e%2e/etc/passwd`);
      expect([403, 404]).toContain(travRes.status);
    } finally {
      proc.kill("SIGKILL");
      await proc.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("chat auto-titling and backfill", () => {
  test("detects generic titles and derives compact clean titles", () => {
    expect(isGenericChatTitle(null)).toBe(true);
    expect(isGenericChatTitle("")).toBe(true);
    expect(isGenericChatTitle("   ")).toBe(true);
    expect(isGenericChatTitle("New Chat")).toBe(true);
    expect(isGenericChatTitle("Session 2b467c20")).toBe(true);
    expect(isGenericChatTitle("Build gym app")).toBe(false);

    expect(deriveChatTitle("\n  #  Build   a   PeakFit   gym app  \nmore details")).toBe(
      "Build a PeakFit gym app"
    );
    const truncated = deriveChatTitle(
      "Please investigate why the mobile preview iframe shows a blank white box on Android"
    );
    expect(truncated.endsWith("…")).toBe(true);
    expect(truncated.length).toBeLessThanOrEqual(38);
  });

  test("backfills generic SQLite session titles from the first user_prompt only", () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-title-test-"));
    const dbPath = join(dir, "state.db");
    const store = new EventStore(dbPath);
    try {
      const project = store.upsertProject("demo", dir);

      const sNull = store.createSession(project.id);
      store.appendEvent(sNull.id, "user_prompt", { text: "Fix mobile header spacing" });
      store.appendEvent(sNull.id, "user_prompt", { text: "Second prompt should be ignored" });

      const sNew = store.createSession(project.id);
      store.updateSessionTitle(sNew.id, "New Chat");
      store.appendEvent(sNew.id, "user_prompt", { text: "Add dark mode toggle\nwith tests" });

      const sHex = store.createSession(project.id);
      store.updateSessionTitle(sHex.id, "Session deadbeef");
      store.appendEvent(sHex.id, "user_prompt", { text: "Scaffold landing page" });

      const sCustom = store.createSession(project.id);
      store.updateSessionTitle(sCustom.id, "Keep Existing Title");
      store.appendEvent(sCustom.id, "user_prompt", { text: "Should NOT overwrite custom title" });

      const updated = store.backfillGenericSessionTitles();
      expect(updated).toBe(3);

      expect(store.getSessionById(sNull.id)?.title).toBe("Fix mobile header spacing");
      expect(store.getSessionById(sNew.id)?.title).toBe("Add dark mode toggle");
      expect(store.getSessionById(sHex.id)?.title).toBe("Scaffold landing page");
      expect(store.getSessionById(sCustom.id)?.title).toBe("Keep Existing Title");
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
