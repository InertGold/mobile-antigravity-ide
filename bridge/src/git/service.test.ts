import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JailedGitService } from "./service.ts";

describe("JailedGitService unborn repo branch handling", () => {
  test("includes active unborn branch and handles re-selecting it cleanly with 0 commits", async () => {
    const rawRoot = mkdtempSync(join(tmpdir(), "agy-git-unborn-"));
    const root = realpathSync(rawRoot);
    const projectDir = join(root, "demo-unborn");
    const service = new JailedGitService(root, 1024 * 1024);

    try {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(join(projectDir, "index.html"), "<!doctype html><h1>Hi</h1>");

      const init = await service.initRepo("demo-unborn", "p1", projectDir);
      expect(init.initialized).toBe(true);
      expect(init.status.branch).toBe("main");
      expect(init.status.branches).toContain("main");

      // Create branch on unborn repo (0 commits)
      const created = await service.switchOrCreateBranch(
        "demo-unborn",
        "p1",
        projectDir,
        "feature/newtest",
        true
      );
      expect(created.branch).toBe("feature/newtest");
      expect(created.status.branch).toBe("feature/newtest");
      expect(created.status.branches).toContain("feature/newtest");

      // Re-selecting the active unborn branch must NOT throw BRANCH_NOT_FOUND
      const reselected = await service.switchOrCreateBranch(
        "demo-unborn",
        "p1",
        projectDir,
        "feature/newtest",
        false
      );
      expect(reselected.ok).toBe(true);
      expect(reselected.branch).toBe("feature/newtest");

      // Stage and commit still succeed cleanly
      await service.stage("demo-unborn", "p1", projectDir, { all: true, action: "stage" });
      const committed = await service.commit("demo-unborn", "p1", projectDir, "initial commit");
      expect(committed.ok).toBe(true);
      expect(committed.commitHash.length).toBeGreaterThanOrEqual(7);
      expect(committed.status.branch).toBe("feature/newtest");
      expect(committed.status.branches).toContain("feature/newtest");
    } finally {
      rmSync(rawRoot, { recursive: true, force: true });
    }
  });
});
