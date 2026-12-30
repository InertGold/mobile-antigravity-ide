import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DiffCardHeader, setAllCollapsedIds, toggleCollapsedId } from "./DiffsPreviewTab.tsx";

describe("DiffsPreviewTab collapsible file cards", () => {
  test("toggles individual file collapse state and supports collapse all / expand all", () => {
    let state: Record<string, true> = {};
    state = toggleCollapsedId(state, "a");
    expect(state).toEqual({ a: true });

    state = toggleCollapsedId(state, "b");
    expect(state).toEqual({ a: true, b: true });

    state = toggleCollapsedId(state, "a");
    expect(state).toEqual({ b: true });

    const allCollapsed = setAllCollapsedIds(["a", "b", "c"], true);
    expect(allCollapsed).toEqual({ a: true, b: true, c: true });

    const allExpanded = setAllCollapsedIds(["a", "b", "c"], false);
    expect(allExpanded).toEqual({});
  });

  test("renders DiffCardHeader with chevron, filename, stats, source badge, and Code button", () => {
    const expandedHtml = renderToStaticMarkup(
      <DiffCardHeader
        relPath="src/App.tsx"
        source="acp"
        added={12}
        removed={3}
        collapsed={false}
        onToggleCollapse={() => {}}
        onOpenInCode={() => {}}
      />
    );
    expect(expandedHtml).toContain('data-testid="diff-card-toggle"');
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain("src/App.tsx");
    expect(expandedHtml).toContain(">acp<");
    expect(expandedHtml).toContain("+12");
    expect(expandedHtml).toContain("-3");
    expect(expandedHtml).toContain('data-testid="diff-open-in-code"');

    const collapsedHtml = renderToStaticMarkup(
      <DiffCardHeader
        relPath="src/styles.css"
        source="git"
        added={4}
        removed={1}
        collapsed={true}
        onToggleCollapse={() => {}}
        onOpenInCode={() => {}}
      />
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain("src/styles.css");
    expect(collapsedHtml).toContain(">git<");
    expect(collapsedHtml).toContain('data-testid="diff-open-in-code"');
  });
});
