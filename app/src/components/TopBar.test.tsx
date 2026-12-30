import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectFolderSheet, TopBar } from "./TopBar.tsx";

describe("TopBar declutter and Workspace Config placement", () => {
  test("removes the redundant Settings gear button from TopBar and keeps status pill unclipped", () => {
    const html = renderToStaticMarkup(<TopBar />);
    expect(html).not.toContain('data-testid="config-btn"');
    expect(html).not.toContain('aria-label="Open configuration sheet"');
    expect(html).toContain('data-testid="project-selector"');
    expect(html).toContain('data-testid="ws-status-pill"');
    expect(html).toContain("shrink-0");
  });

  test("keeps Workspace Config accessible inside the Project Folder bottom sheet", () => {
    const sample = {
      id: "p1",
      name: "my-nobile-app",
      path: "/home/vscode/projects/my-nobile-app",
      created_at: 0,
      last_opened_at: 0,
    };
    const html = renderToStaticMarkup(
      <ProjectFolderSheet
        projects={[sample]}
        activeProjectId="p1"
        activeProject={sample}
        gitStatus={{ initialized: true, branch: "main" }}
        onClose={() => {}}
        onNewProject={() => {}}
        onOpenWorkspaceConfig={() => {}}
        onSelectProject={() => {}}
        onDeleteProject={() => {}}
      />
    );

    expect(html).toContain('data-testid="project-folder-sheet"');
    expect(html).toContain('data-testid="sheet-workspace-config-btn"');
    expect(html).toContain("Workspace Config (.env, Rules, Skills, MCP)");
    expect(html).toContain("my-nobile-app");
  });
});
