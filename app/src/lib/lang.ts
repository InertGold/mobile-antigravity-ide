import type { Extension } from "@codemirror/state";

/**
 * Lazy-load CodeMirror 6 language extensions by file extension
 * so the initial mobile bundle stays lean.
 */
export async function loadLanguageExtension(filePath: string): Promise<Extension[]> {
  const lower = filePath.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";

  try {
    switch (ext) {
      case "js":
      case "mjs":
      case "cjs": {
        const mod = await import("@codemirror/lang-javascript");
        return [mod.javascript()];
      }
      case "jsx": {
        const mod = await import("@codemirror/lang-javascript");
        return [mod.javascript({ jsx: true })];
      }
      case "ts":
      case "mts":
      case "cts": {
        const mod = await import("@codemirror/lang-javascript");
        return [mod.javascript({ typescript: true })];
      }
      case "tsx": {
        const mod = await import("@codemirror/lang-javascript");
        return [mod.javascript({ typescript: true, jsx: true })];
      }
      case "py":
      case "pyw": {
        const mod = await import("@codemirror/lang-python");
        return [mod.python()];
      }
      case "json":
      case "jsonc":
      case "webmanifest": {
        const mod = await import("@codemirror/lang-json");
        return [mod.json()];
      }
      case "html":
      case "htm":
      case "svg": {
        const mod = await import("@codemirror/lang-html");
        return [mod.html()];
      }
      case "css":
      case "scss": {
        const mod = await import("@codemirror/lang-css");
        return [mod.css()];
      }
      case "md":
      case "mdx":
      case "markdown": {
        const mod = await import("@codemirror/lang-markdown");
        return [mod.markdown()];
      }
      default:
        return [];
    }
  } catch {
    return [];
  }
}
