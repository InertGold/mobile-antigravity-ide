import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseAgyModelsOutput,
  parseModelDisplay,
  readConfiguredModelFromSettings,
} from "./agy-cli.ts";

describe("agy model and thinking effort parsing", () => {
  test("parses exact agy models tab-separated output", () => {
    const sample = [
      "Fetching available models...",
      "gemini-helium-high\tGemini Helium (High)",
      "gemini-helium-xhigh\tGemini Helium (XHigh)",
      "gemini-helium-medium\tGemini Helium (Medium)",
      "gemini-helium-low\tGemini Helium (Low)",
      "gemini-4-hydrogen-high\tGemini Hydrogen (High)",
      "gemini-4-hydrogen-xhigh\tGemini Hydrogen (XHigh)",
      "gemini-helium-high\tGemini Helium (High)",
    ].join("\n");

    const parsed = parseAgyModelsOutput(sample);
    expect(parsed.length).toBe(6);
    expect(parsed[0]).toEqual({
      id: "gemini-helium-high",
      name: "Gemini Helium (High)",
      family: "Gemini Helium",
      effort: "High",
    });
    expect(parsed[1]).toEqual({
      id: "gemini-helium-xhigh",
      name: "Gemini Helium (Extra High)",
      family: "Gemini Helium",
      effort: "Extra High",
    });
    expect(parsed[4]).toEqual({
      id: "gemini-4-hydrogen-high",
      name: "Gemini Hydrogen (High)",
      family: "Gemini Hydrogen",
      effort: "High",
    });
  });

  test("does not fabricate effort or model when missing", () => {
    expect(parseModelDisplay(null, null, null)).toEqual({
      id: null,
      baseId: null,
      label: "Default model",
      family: null,
      effort: null,
      effortValue: null,
    });
    expect(parseModelDisplay("custom-model", "Custom Model", null)).toEqual({
      id: "custom-model",
      baseId: "custom-model",
      label: "Custom Model",
      family: "Custom Model",
      effort: null,
      effortValue: null,
    });
    expect(parseModelDisplay("gemini-helium-low")).toEqual({
      id: "gemini-helium-low",
      baseId: "gemini-helium",
      label: "Gemini Helium (Low)",
      family: "Gemini Helium",
      effort: "Low",
      effortValue: "low",
    });
  });

  test("reads only safe model/effort keys from settings.json", () => {
    const home = mkdtempSync(join(tmpdir(), "agy-settings-test-"));
    try {
      const cfgDir = join(home, ".gemini", "antigravity-cli");
      mkdirSync(cfgDir, { recursive: true });
      writeFileSync(
        join(cfgDir, "settings.json"),
        JSON.stringify({
          model: { id: "gemini-4-hydrogen-medium", effort: "medium" },
          token: "super-secret-token-should-never-surface",
          email: "user@example.com",
        })
      );

      const model = readConfiguredModelFromSettings(home);
      expect(model).toEqual({
        id: "gemini-4-hydrogen-medium",
        baseId: "gemini-4-hydrogen",
        label: "Gemini 4 Hydrogen (Medium)",
        family: "Gemini 4 Hydrogen",
        effort: "Medium",
        effortValue: "medium",
      });
      expect(JSON.stringify(model)).not.toContain("super-secret-token");
      expect(JSON.stringify(model)).not.toContain("user@example.com");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
