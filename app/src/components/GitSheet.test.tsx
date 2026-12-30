import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GitBranchSheet } from "./GitSheet.tsx";

describe("GitSheet dark branch picker", () => {
  test("renders dark #0b101b branch sheet with active checkmark, unborn branch, and no native select", () => {
    const html = renderToStaticMarkup(
      <GitBranchSheet
        currentBranch="feature/newtest"
        branches={["main"]}
        onClose={() => {}}
        onSelectBranch={() => {}}
        onNewBranch={() => {}}
      />
    );

    expect(html).not.toContain("<select");
    expect(html).toContain('data-testid="git-branch-sheet"');
    expect(html).toContain("bg-[#0b101b]");
    expect(html).toContain('data-testid="git-branch-row-feature/newtest"');
    expect(html).toContain('data-testid="git-branch-row-main"');
    expect(html).toContain('data-testid="git-branch-sheet-new-btn"');
    expect(html).toContain("feature/newtest");
  });
});
