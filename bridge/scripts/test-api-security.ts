import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

const BASE_URL = process.env.BRIDGE_URL || "http://127.0.0.1:8787";
const PROJECTS_ROOT = process.env.PROJECTS_ROOT || "/home/vscode/projects";
const OUT_FILE = process.env.OUT_FILE || "/tmp/gate2/security-report.json";
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

interface CheckResult {
  name: string;
  passed: boolean;
  details: unknown;
}

const checks: CheckResult[] = [];

function record(name: string, passed: boolean, details: unknown): void {
  checks.push({ name, passed, details });
  console.log(`[security-test] ${passed ? "PASS" : "FAIL"} — ${name}`);
}

async function run(): Promise<void> {
  await mkdir("/tmp/gate2", { recursive: true });
  const testProjectName = `gate2-sec-${Date.now()}`;
  const testProjectDir = join(PROJECTS_ROOT, testProjectName);

  // 1. Served SPA index HTML (app/dist/index.html)
  const indexRes = await fetch(`${BASE_URL}/`);
  const indexHtml = await indexRes.text();
  const indexCt = indexRes.headers.get("content-type") ?? "";
  record(
    "GET / serves built app/dist/index.html",
    indexRes.status === 200 &&
      indexCt.includes("text/html") &&
      indexRes.headers.get("x-content-type-options") === "nosniff" &&
      indexHtml.includes("<title>Antigravity Mobile IDE</title>") &&
      indexHtml.includes('id="root"') &&
      indexHtml.includes("/assets/"),
    {
      status: indexRes.status,
      contentType: indexCt,
      nosniff: indexRes.headers.get("x-content-type-options"),
      hasRoot: indexHtml.includes('id="root"'),
      hasAssets: indexHtml.includes("/assets/"),
    }
  );

  // 2. GET /api/health & privacy check (no email)
  const healthRes = await fetch(`${BASE_URL}/api/health`);
  const healthText = await healthRes.text();
  const health = JSON.parse(healthText) as {
    ok: boolean;
    bunVersion: string;
    authenticated: boolean;
    memory: { rssMiB: number };
    activeSessions: number;
  };
  record(
    "GET /api/health schema & no-email check",
    healthRes.status === 200 &&
      health.ok === true &&
      typeof health.bunVersion === "string" &&
      health.authenticated === true &&
      health.memory.rssMiB > 0 &&
      !EMAIL_RE.test(healthText),
    health
  );

  // 3. GET /api/usage cache verification & privacy check
  const t1 = Date.now();
  const usageRes1 = await fetch(`${BASE_URL}/api/usage`);
  const usageText1 = await usageRes1.text();
  const d1 = Date.now() - t1;
  const usage1 = JSON.parse(usageText1) as { cached: boolean; data?: { status?: string } };

  const t2 = Date.now();
  const usageRes2 = await fetch(`${BASE_URL}/api/usage`);
  const usageText2 = await usageRes2.text();
  const d2 = Date.now() - t2;
  const usage2 = JSON.parse(usageText2) as { cached: boolean; data?: { status?: string } };

  record(
    "GET /api/usage live fetch + 60s cache + no-email",
    usageRes1.status === 200 &&
      usageRes2.status === 200 &&
      usage1.data?.status === "SUCCESS" &&
      usage2.cached === true &&
      !EMAIL_RE.test(usageText1) &&
      !EMAIL_RE.test(usageText2),
    {
      firstMs: d1,
      firstCached: usage1.cached,
      secondMs: d2,
      secondCached: usage2.cached,
      status: usage1.data?.status,
    }
  );

  // 4. Unknown /api/* returns 404 JSON (not HTML)
  const missingApiRes = await fetch(`${BASE_URL}/api/nonexistent-endpoint`);
  const missingApiCt = missingApiRes.headers.get("content-type") ?? "";
  record(
    "GET /api/nonexistent returns 404 JSON",
    missingApiRes.status === 404 && missingApiCt.includes("application/json"),
    { status: missingApiRes.status, contentType: missingApiCt }
  );

  // 5. Project CRUD & invalid project names
  const badProjRes = await fetch(`${BASE_URL}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "../escape" }),
  });
  record("POST /api/projects rejects traversal name", badProjRes.status === 400, { status: badProjRes.status });

  const createProjRes = await fetch(`${BASE_URL}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: testProjectName }),
  });
  const createdProj = (await createProjRes.json()) as { project: { id: string; name: string; path: string } };
  const projectId = createdProj.project?.id;
  record("POST /api/projects creates project", createProjRes.status === 201 && Boolean(projectId), createdProj.project);

  const dupProjRes = await fetch(`${BASE_URL}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: testProjectName }),
  });
  record("POST /api/projects rejects duplicate (409)", dupProjRes.status === 409, { status: dupProjRes.status });

  // 6. PUT/GET /api/file & GET /api/files happy path
  const putRes = await fetch(`${BASE_URL}/api/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, path: "src/hello.txt", content: "gate2-ok\n" }),
  });
  const getRes = await fetch(`${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=src/hello.txt`);
  const getData = (await getRes.json()) as { content: string };
  const listRes = await fetch(`${BASE_URL}/api/files?projectId=${encodeURIComponent(projectId)}&depth=3`);
  const listData = (await listRes.json()) as { entries: Array<{ path: string; kind: string }> };

  record(
    "File PUT/GET/list roundtrip",
    putRes.status === 200 &&
      getRes.status === 200 &&
      getData.content === "gate2-ok\n" &&
      listData.entries.some((e) => e.path === "src/hello.txt"),
    { putStatus: putRes.status, getStatus: getRes.status, entriesCount: listData.entries.length }
  );

  // 7. Path traversal & symlink jail tests
  const traversalPayloads = [
    "../../etc/passwd",
    "..%2F..%2Fetc%2Fpasswd",
    "src/../../../etc/passwd",
    "/etc/passwd",
    "..\\..\\etc\\passwd",
    "../../.gemini/antigravity-cli/antigravity-oauth-token-unified",
  ];
  const readTraversalResults: Array<{ payload: string; status: number }> = [];
  for (const payload of traversalPayloads) {
    const r = await fetch(
      `${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(payload)}`
    );
    readTraversalResults.push({ payload, status: r.status });
  }
  record(
    "GET /api/file rejects traversal payloads (400/403)",
    readTraversalResults.every((r) => r.status === 400 || r.status === 403),
    readTraversalResults
  );

  // Raw unencoded path check too
  const rawTraversalRes = await fetch(`${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=../../etc/passwd`);
  record("GET /api/file rejects raw ../../etc/passwd", rawTraversalRes.status === 400 || rawTraversalRes.status === 403, {
    status: rawTraversalRes.status,
  });

  // PUT traversal check
  const escapeTarget = "/tmp/gate2/should-not-exist.txt";
  await rm(escapeTarget, { force: true });
  const putTraversalRes = await fetch(`${BASE_URL}/api/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, path: "../../../tmp/gate2/should-not-exist.txt", content: "pwn" }),
  });
  record(
    "PUT /api/file rejects traversal (400/403) & writes nothing",
    (putTraversalRes.status === 400 || putTraversalRes.status === 403) && !existsSync(escapeTarget),
    { status: putTraversalRes.status, fileCreated: existsSync(escapeTarget) }
  );

  // GET /api/files traversal check
  const listTraversalRes = await fetch(`${BASE_URL}/api/files?projectId=${encodeURIComponent(projectId)}&path=../../etc`);
  record("GET /api/files rejects traversal (400/403)", listTraversalRes.status === 400 || listTraversalRes.status === 403, {
    status: listTraversalRes.status,
  });

  // Symlink escape check
  const symlinkPath = join(testProjectDir, "escape-link");
  await symlink("/etc/passwd", symlinkPath);
  const symReadRes = await fetch(`${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=escape-link`);
  const symWriteRes = await fetch(`${BASE_URL}/api/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, path: "escape-link", content: "nope" }),
  });
  const symListRes = await fetch(`${BASE_URL}/api/files?projectId=${encodeURIComponent(projectId)}&depth=2`);
  const symList = (await symListRes.json()) as { entries: Array<{ path: string }> };
  record(
    "Symlink escape rejected on read/write and omitted from listing",
    symReadRes.status === 403 &&
      symWriteRes.status === 403 &&
      !symList.entries.some((e) => e.path === "escape-link"),
    { readStatus: symReadRes.status, writeStatus: symWriteRes.status }
  );

  // WS invalid params rejected before upgrade
  const wsMissingRes = await fetch(`${BASE_URL}/ws`);
  const wsBadSessionRes = await fetch(`${BASE_URL}/ws?sessionId=does-not-exist`);
  record(
    "GET /ws validates sessionId before upgrade",
    wsMissingRes.status === 400 && wsBadSessionRes.status === 404,
    { missingStatus: wsMissingRes.status, badSessionStatus: wsBadSessionRes.status }
  );

  // Cleanup temp test folder created directly on disk (note: row remains or can be left harmlessly in test DB)
  await rm(testProjectDir, { recursive: true, force: true });

  const passed = checks.every((c) => c.passed);
  const report = {
    passed,
    totalChecks: checks.length,
    passedChecks: checks.filter((c) => c.passed).length,
    bridgeHealth: health,
    checks,
  };
  await writeFile(OUT_FILE, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("\n=== TEST C: API & SECURITY REPORT ===");
  console.log(JSON.stringify(report, null, 2));

  if (!passed) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error("[security-test] FAILED:", err);
  process.exit(1);
});
