import { describe, expect, test } from "bun:test";
import { mergeModelCatalog, resolveModelSelection } from "./model-catalog.ts";

describe("unified base model and thinking effort catalog", () => {
  test("deduplicates composite agy models into base models with sorted effort levels", () => {
    const groups = mergeModelCatalog({
      flatModels: [
        { id: "gemini-helium-high", name: "Gemini Helium (High)", family: "Gemini Helium", effort: "High" },
        { id: "gemini-helium-xhigh", name: "Gemini Helium (XHigh)", family: "Gemini Helium", effort: "Extra High" },
        { id: "gemini-helium-medium", name: "Gemini Helium (Medium)", family: "Gemini Helium", effort: "Medium" },
        { id: "gemini-helium-low", name: "Gemini Helium (Low)", family: "Gemini Helium", effort: "Low" },
        { id: "gemini-4-hydrogen-high", name: "Gemini Hydrogen (High)", family: "Gemini Hydrogen", effort: "High" },
        { id: "gemini-4-hydrogen-low", name: "Gemini Hydrogen (Low)", family: "Gemini Hydrogen", effort: "Low" },
        { id: "argon-fast", name: "Argon Fast", family: "Argon Fast", effort: null },
      ],
    });

    expect(groups.length).toBe(3);

    const helium = groups.find((g) => g.id === "gemini-helium")!;
    expect(helium.name).toBe("Gemini Helium");
    expect(helium.efforts.map((e) => e.value)).toEqual(["low", "medium", "high", "xhigh"]);
    expect(helium.efforts.map((e) => e.label)).toEqual(["Low", "Medium", "High", "Extra High"]);
    expect(helium.variantIds?.xhigh).toBe("gemini-helium-xhigh");

    const hydrogen = groups.find((g) => g.id === "gemini-4-hydrogen")!;
    expect(hydrogen.name).toBe("Gemini Hydrogen");
    expect(hydrogen.efforts.map((e) => e.value)).toEqual(["low", "high"]);

    const argon = groups.find((g) => g.id === "argon-fast")!;
    expect(argon.efforts).toEqual([]);
  });

  test("preserves effort options across pre-session -> live ACP configOptions partial updates", () => {
    const preSession = mergeModelCatalog({
      flatModels: [
        { id: "gemini-helium-low", name: "Gemini Helium (Low)", family: "Gemini Helium", effort: "Low" },
        { id: "gemini-helium-medium", name: "Gemini Helium (Medium)", family: "Gemini Helium", effort: "Medium" },
        { id: "gemini-helium-high", name: "Gemini Helium (High)", family: "Gemini Helium", effort: "High" },
        { id: "gemini-helium-xhigh", name: "Gemini Helium (XHigh)", family: "Gemini Helium", effort: "Extra High" },
        { id: "gemini-4-hydrogen-high", name: "Gemini Hydrogen (High)", family: "Gemini Hydrogen", effort: "High" },
      ],
    });

    // Live ACP partial config_option_update sending ONLY base model list without thought_level
    const afterPartialUpdate = mergeModelCatalog({
      existing: preSession,
      configModels: [
        { value: "gemini-helium", name: "Gemini Helium" },
        { value: "gemini-4-hydrogen", name: "Gemini Hydrogen" },
      ],
    });

    const helium = afterPartialUpdate.find((g) => g.id === "gemini-helium")!;
    expect(helium.efforts.map((e) => e.value)).toEqual(["low", "medium", "high", "xhigh"]);
    expect(helium.variantIds?.high).toBe("gemini-helium-high");

    // Resolving base model without effort keeps the user's previous effort selection
    const resolved = resolveModelSelection(
      afterPartialUpdate,
      { baseModelId: "gemini-helium" },
      {
        id: "gemini-helium-xhigh",
        baseId: "gemini-helium",
        label: "Gemini Helium (Extra High)",
        family: "Gemini Helium",
        effort: "Extra High",
        effortValue: "xhigh",
      }
    );
    expect(resolved.baseId).toBe("gemini-helium");
    expect(resolved.effortValue).toBe("xhigh");
    expect(resolved.compositeId).toBe("gemini-helium-xhigh");
    expect(resolved.info.effort).toBe("Extra High");
  });

  test("resolves composite modelId and base+effort selections accurately", () => {
    const groups = mergeModelCatalog({
      configModels: [
        { value: "gemini-helium", name: "Gemini Helium" },
        { value: "gemini-4-hydrogen", name: "Gemini Hydrogen" },
      ],
      thoughtLevels: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra" },
      ],
    });

    const byBase = resolveModelSelection(groups, {
      baseModelId: "gemini-4-hydrogen",
      effort: "xhigh",
    });
    expect(byBase.baseId).toBe("gemini-4-hydrogen");
    expect(byBase.effortValue).toBe("xhigh");
    expect(byBase.info.family).toBe("Gemini Hydrogen");
    expect(byBase.info.effort).toBe("Extra High");
  });
});
