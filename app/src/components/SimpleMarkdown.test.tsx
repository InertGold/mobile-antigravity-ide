import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { extractPreviewTarget, SimpleMarkdown } from "./SimpleMarkdown.tsx";

describe("SimpleMarkdown GFM tables and Preview path preservation", () => {
  test("renders GFM markdown tables cleanly inside an overflow-x-auto dark container", () => {
    const md = [
      "| File | Status | Link |",
      "| :--- | :---: | ---: |",
      "| `styles.css` | **200 OK** | http://localhost:8080/styles.css |",
      "| `app.js` | 200 OK | http://127.0.0.1:8080/app.js |",
      "| `index.html` | 200 OK | http://localhost:8080/ |",
    ].join("\n");

    const html = renderToStaticMarkup(
      <SimpleMarkdown text={md} onPreviewPort={() => {}} />
    );

    expect(html).toContain('data-testid="markdown-table-wrap"');
    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("<table");
    expect(html).toContain("<thead");
    expect(html).toContain("<tbody");
    expect(html).toContain(">File<");
    expect(html).toContain(">Status<");
    expect(html).toContain(">Link<");
    expect(html).toContain("text-center");
    expect(html).toContain("text-right");
    expect(html).toContain('<strong class="font-semibold text-ink">200 OK</strong>');
    expect(html).toContain("Preview :8080/styles.css");
    expect(html).toContain("Preview :8080/app.js");
    expect(html).toContain(">Preview :8080<");
  });

  test("extractPreviewTarget preserves non-root paths and rejects bridge port 8787", () => {
    expect(extractPreviewTarget("http://localhost:8080")).toEqual({
      port: 8080,
      path: "/",
    });
    expect(extractPreviewTarget("http://localhost:8080/")).toEqual({
      port: 8080,
      path: "/",
    });
    expect(extractPreviewTarget("http://localhost:8080/styles.css")).toEqual({
      port: 8080,
      path: "/styles.css",
    });
    expect(extractPreviewTarget("http://127.0.0.1:3000/api/items?page=2")).toEqual({
      port: 3000,
      path: "/api/items?page=2",
    });
    expect(extractPreviewTarget("http://localhost:8787/")).toBeNull();
  });

  test("renders Preview chip data-preview-path attributes for root and subpath URLs", () => {
    const md = "Check http://localhost:8080/styles.css and [root](http://localhost:8080/)";
    const html = renderToStaticMarkup(
      <SimpleMarkdown text={md} onPreviewPort={() => {}} />
    );

    expect(html).toContain('data-preview-port="8080"');
    expect(html).toContain('data-preview-path="/styles.css"');
    expect(html).toContain('data-preview-path="/"');
    expect(html).toContain("Preview :8080/styles.css");
    expect(html).toContain(">Preview :8080<");
  });
});
