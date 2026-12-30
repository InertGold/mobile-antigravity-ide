import type { ActiveModelInfo, EffortOption, ModelGroup, ModelOption } from "../types.ts";

export const EFFORT_ORDER = ["none", "low", "medium", "high", "xhigh", "max"] as const;

const EFFORT_LABELS: Record<string, string> = {
  none: "None",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const EFFORT_SUFFIX_RE = /-(none|low|medium|high|xhigh|max)$/i;
const PAREN_EFFORT_RE = /^(.+?)\s*\(([^)]+)\)\s*$/;

export function normalizeEffortValue(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!cleaned) return null;
  if (cleaned === "extra" || cleaned === "extrahigh" || cleaned === "xhigh") return "xhigh";
  if (cleaned === "med" || cleaned === "medium") return "medium";
  if (cleaned === "none" || cleaned === "low" || cleaned === "high" || cleaned === "max") {
    return cleaned;
  }
  return cleaned;
}

export function normalizeEffortLabel(raw: string | null | undefined): string | null {
  const value = normalizeEffortValue(raw);
  if (!value) return null;
  return EFFORT_LABELS[value] ?? raw!.trim();
}

export function sortEfforts(efforts: EffortOption[]): EffortOption[] {
  const byValue = new Map<string, EffortOption>();
  for (const eff of efforts) {
    const val = normalizeEffortValue(eff.value);
    if (!val) continue;
    byValue.set(val, {
      value: val,
      label: EFFORT_LABELS[val] ?? eff.label ?? val,
    });
  }
  return Array.from(byValue.values()).sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(a.value as (typeof EFFORT_ORDER)[number]);
    const ib = EFFORT_ORDER.indexOf(b.value as (typeof EFFORT_ORDER)[number]);
    const ra = ia === -1 ? 999 : ia;
    const rb = ib === -1 ? 999 : ib;
    return ra !== rb ? ra - rb : a.value.localeCompare(b.value);
  });
}

export function stripEffortFromId(rawId: string): { baseId: string; effortValue: string | null } {
  const trimmed = rawId.trim();
  const match = EFFORT_SUFFIX_RE.exec(trimmed);
  if (!match?.[1]) {
    return { baseId: trimmed, effortValue: null };
  }
  return {
    baseId: trimmed.slice(0, match.index),
    effortValue: normalizeEffortValue(match[1]),
  };
}

export function stripEffortFromLabel(rawLabel: string): { baseName: string; effortValue: string | null } {
  const trimmed = rawLabel.trim();
  const match = PAREN_EFFORT_RE.exec(trimmed);
  if (!match?.[1] || !match[2]) {
    return { baseName: trimmed, effortValue: null };
  }
  return {
    baseName: match[1].trim(),
    effortValue: normalizeEffortValue(match[2]),
  };
}

function humanizeModelId(baseId: string): string {
  return baseId
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Splits an `agy` model ID/label (e.g. `gemini-helium-high` / `Gemini Helium (High)`)
 * into baseId + family + human-readable effort without fabricating missing values.
 */
export function parseModelDisplay(
  rawId: string | null | undefined,
  rawLabel?: string | null,
  rawEffort?: string | null
): ActiveModelInfo {
  const id = typeof rawId === "string" && rawId.trim() ? rawId.trim() : null;
  const label = typeof rawLabel === "string" && rawLabel.trim() ? rawLabel.trim() : null;

  let effortValue = normalizeEffortValue(rawEffort);
  if (!id && !label) {
    return {
      id: null,
      baseId: null,
      label: "Default model",
      family: null,
      effort: effortValue ? normalizeEffortLabel(effortValue) : null,
      effortValue,
    };
  }

  let baseId: string | null = null;
  let family: string | null = null;

  if (id) {
    const splitId = stripEffortFromId(id);
    baseId = splitId.baseId;
    if (!effortValue && splitId.effortValue) {
      effortValue = splitId.effortValue;
    }
  }

  if (label) {
    const splitLabel = stripEffortFromLabel(label);
    family = splitLabel.baseName;
    if (!effortValue && splitLabel.effortValue) {
      effortValue = splitLabel.effortValue;
    }
  } else if (baseId) {
    family = humanizeModelId(baseId);
  }

  const effort = effortValue ? normalizeEffortLabel(effortValue) : null;
  const displayLabel =
    family && effort ? `${family} (${effort})` : family ?? label ?? id!;

  return {
    id,
    baseId,
    label: displayLabel,
    family: family ?? displayLabel,
    effort,
    effortValue,
  };
}

/**
 * Builds a unified catalog of base models + supported effort levels from any mix of:
 * - existing base groups (so partial updates never wipe out efforts!)
 * - flat composite model lists (`agy models` or ACP `models.availableModels`)
 * - ACP `configOptions[category="model"]` base model options
 * - ACP `configOptions[category="thought_level"]` effort options
 */
export function mergeModelCatalog(input: {
  existing?: ModelGroup[];
  flatModels?: ModelOption[];
  configModels?: Array<{ value: string; name: string }>;
  thoughtLevels?: Array<{ value: string; name: string }>;
}): ModelGroup[] {
  const byBaseId = new Map<
    string,
    {
      id: string;
      name: string;
      efforts: Map<string, EffortOption>;
      variantIds: Record<string, string>;
      hasExplicitComposite: boolean;
    }
  >();

  const getOrCreate = (baseId: string, preferredName?: string) => {
    let entry = byBaseId.get(baseId);
    if (!entry) {
      entry = {
        id: baseId,
        name: preferredName || humanizeModelId(baseId),
        efforts: new Map(),
        variantIds: {},
        hasExplicitComposite: false,
      };
      byBaseId.set(baseId, entry);
    } else if (preferredName && preferredName.trim()) {
      // Prefer explicit friendly names (e.g. "Gemini Hydrogen") over humanized slugs ("Gemini 4 Hydrogen")
      const isSlugGuess = entry.name === humanizeModelId(baseId);
      if (isSlugGuess || preferredName !== humanizeModelId(baseId)) {
        entry.name = preferredName.trim();
      }
    }
    return entry;
  };

  for (const group of input.existing ?? []) {
    if (!group.id) continue;
    const entry = getOrCreate(group.id, group.name);
    for (const eff of group.efforts ?? []) {
      const val = normalizeEffortValue(eff.value);
      if (!val) continue;
      entry.efforts.set(val, {
        value: val,
        label: normalizeEffortLabel(val) ?? eff.label,
      });
    }
    if (group.variantIds) {
      for (const [k, v] of Object.entries(group.variantIds)) {
        const normK = normalizeEffortValue(k);
        if (normK && v) {
          entry.variantIds[normK] = v;
          entry.hasExplicitComposite = true;
        }
      }
    }
  }

  for (const flat of input.flatModels ?? []) {
    const parsed = parseModelDisplay(flat.id, flat.name, flat.effort);
    const baseId = parsed.baseId ?? flat.id;
    const entry = getOrCreate(baseId, parsed.family ?? flat.family ?? flat.name);
    if (parsed.effortValue) {
      entry.efforts.set(parsed.effortValue, {
        value: parsed.effortValue,
        label: normalizeEffortLabel(parsed.effortValue) ?? parsed.effort ?? parsed.effortValue,
      });
      if (flat.id !== baseId) {
        entry.variantIds[parsed.effortValue] = flat.id;
        entry.hasExplicitComposite = true;
      }
    }
  }

  const sharedThoughtLevels = sortEfforts(
    (input.thoughtLevels ?? [])
      .map((t) => {
        const val = normalizeEffortValue(t.value);
        if (!val) return null;
        return { value: val, label: normalizeEffortLabel(val) ?? t.name };
      })
      .filter((x): x is EffortOption => x !== null)
  );

  for (const cm of input.configModels ?? []) {
    const splitId = stripEffortFromId(cm.value);
    const splitLabel = stripEffortFromLabel(cm.name);
    const entry = getOrCreate(splitId.baseId, splitLabel.baseName || cm.name);
    const effVal = splitId.effortValue ?? splitLabel.effortValue;
    if (effVal) {
      entry.efforts.set(effVal, {
        value: effVal,
        label: normalizeEffortLabel(effVal) ?? effVal,
      });
      if (cm.value !== splitId.baseId) {
        entry.variantIds[effVal] = cm.value;
        entry.hasExplicitComposite = true;
      }
    }
  }

  // Attach shared ACP thought_level options to base models that either already support efforts
  // or came purely from configOptions without per-model variant lists (so updates never wipe efforts!).
  if (sharedThoughtLevels.length > 0) {
    const configBaseIds = new Set(
      (input.configModels ?? []).map((cm) => stripEffortFromId(cm.value).baseId)
    );
    for (const entry of byBaseId.values()) {
      const shouldAttach =
        entry.efforts.size === 0 && (configBaseIds.size === 0 || configBaseIds.has(entry.id));
      if (shouldAttach || (entry.hasExplicitComposite && configBaseIds.has(entry.id))) {
        for (const eff of sharedThoughtLevels) {
          if (!entry.efforts.has(eff.value)) {
            entry.efforts.set(eff.value, eff);
          }
        }
      }
    }
  }

  return Array.from(byBaseId.values()).map((entry) => ({
    id: entry.id,
    name: entry.name,
    efforts: sortEfforts(Array.from(entry.efforts.values())),
    ...(Object.keys(entry.variantIds).length > 0 ? { variantIds: entry.variantIds } : {}),
  }));
}

/**
 * Resolves a user selection (composite modelId OR baseModelId + effort) against the unified catalog.
 */
export function resolveModelSelection(
  groups: ModelGroup[],
  selection: { modelId?: string | null; baseModelId?: string | null; effort?: string | null },
  previousActive?: ActiveModelInfo | null
): {
  baseId: string;
  effortValue: string | null;
  compositeId: string | null;
  info: ActiveModelInfo;
} {
  let rawBase = selection.baseModelId?.trim() || "";
  let rawEffort = normalizeEffortValue(selection.effort);
  let explicitComposite: string | null = null;

  if (selection.modelId?.trim()) {
    const split = stripEffortFromId(selection.modelId.trim());
    if (!rawBase) rawBase = split.baseId;
    if (!rawEffort && split.effortValue) rawEffort = split.effortValue;
    if (selection.modelId.trim() !== split.baseId) {
      explicitComposite = selection.modelId.trim();
    }
  }

  if (!rawBase && previousActive?.baseId) {
    rawBase = previousActive.baseId;
  }

  const group =
    groups.find((g) => g.id === rawBase) ??
    groups.find((g) => g.variantIds && Object.values(g.variantIds).includes(selection.modelId?.trim() ?? "")) ??
    null;

  if (group) {
    if (group.efforts.length === 0) {
      rawEffort = null;
    } else if (!rawEffort) {
      const prevEff = previousActive?.effortValue;
      rawEffort =
        (prevEff && group.efforts.some((e) => e.value === prevEff) ? prevEff : null) ??
        (group.efforts.some((e) => e.value === "high") ? "high" : null) ??
        group.efforts[0]!.value;
    } else if (!group.efforts.some((e) => e.value === rawEffort)) {
      rawEffort =
        (group.efforts.some((e) => e.value === "high") ? "high" : null) ??
        group.efforts[0]!.value;
    }

    const compositeId =
      (rawEffort && group.variantIds?.[rawEffort]) ||
      explicitComposite ||
      (rawEffort ? `${group.id}-${rawEffort}` : group.id);
    const effortLabel = rawEffort ? normalizeEffortLabel(rawEffort) : null;
    return {
      baseId: group.id,
      effortValue: rawEffort,
      compositeId,
      info: {
        id: compositeId,
        baseId: group.id,
        label: effortLabel ? `${group.name} (${effortLabel})` : group.name,
        family: group.name,
        effort: effortLabel,
        effortValue: rawEffort,
      },
    };
  }

  const fallback = parseModelDisplay(explicitComposite ?? rawBase, null, rawEffort);
  return {
    baseId: fallback.baseId ?? rawBase,
    effortValue: fallback.effortValue ?? null,
    compositeId: explicitComposite ?? (fallback.baseId && fallback.effortValue ? `${fallback.baseId}-${fallback.effortValue}` : fallback.id),
    info: fallback,
  };
}
