import type { CodespaceSummary } from "./github.ts";

export type StatusTone =
  | "available"
  | "stopped"
  | "waking"
  | "stopping"
  | "error"
  | "empty";

export interface StatusPresentation {
  label: string;
  tone: StatusTone;
  dotClass: string;
  textClass: string;
}

const KNOWN_MACHINE_SPECS: Record<string, string> = {
  basiclinux32gb: "2-Core · 32G",
  standardlinux32gb: "4-Core · 32G",
  standardlinux: "4-Core",
  largepremiumlinux: "8-Core · 32G",
};

const WAKING_LABELS: Record<string, string> = {
  Starting: "WAKING",
  Queued: "QUEUED",
  Provisioning: "PROVISIONING",
  Rebuilding: "REBUILDING",
  Exporting: "EXPORTING",
  Moving: "MOVING",
  Updating: "UPDATING",
};

const ERROR_STATES = new Set(["Failed", "Archived", "Unavailable"]);

const DEFAULT_MACHINE_SPEC = "2-Core · 32G";

export function formatMachineSpec(
  machine?: CodespaceSummary["machine"] | string | null,
): string {
  if (!machine) {
    return DEFAULT_MACHINE_SPEC;
  }

  const rawName = typeof machine === "string" ? machine.trim() : (machine.name?.trim() ?? "");
  const displayName =
    typeof machine === "string" ? "" : (machine.display_name?.trim() ?? "");
  const cpus =
    typeof machine === "object" &&
    typeof machine.cpus === "number" &&
    Number.isFinite(machine.cpus) &&
    machine.cpus > 0
      ? Math.round(machine.cpus)
      : null;
  const memoryBytes =
    typeof machine === "object" &&
    typeof machine.memory_in_bytes === "number" &&
    Number.isFinite(machine.memory_in_bytes) &&
    machine.memory_in_bytes > 0
      ? machine.memory_in_bytes
      : null;

  if (rawName) {
    const known = KNOWN_MACHINE_SPECS[rawName.toLowerCase()];
    if (known) {
      return known;
    }

    const storageMatch = rawName.match(/(\d+)\s*gb$/i);
    if (cpus !== null && storageMatch) {
      return `${cpus}-Core · ${storageMatch[1]}G`;
    }
  }

  if (cpus !== null && memoryBytes !== null) {
    const memGb = Math.max(1, Math.round(memoryBytes / 1024 ** 3));
    return `${cpus}-Core · ${memGb}G`;
  }

  if (cpus !== null) {
    return `${cpus}-Core`;
  }

  if (displayName) {
    const coreMatch = displayName.match(/(\d+)\s*-?\s*core/i);
    const storageMatch = displayName.match(/(\d+)\s*gb\s*(?:storage|disk)/i);
    const ramMatch = displayName.match(/(\d+)\s*gb/i);
    if (coreMatch && (storageMatch || ramMatch)) {
      const cap = storageMatch?.[1] ?? ramMatch?.[1];
      return `${coreMatch[1]}-Core · ${cap}G`;
    }
    if (coreMatch) {
      return `${coreMatch[1]}-Core`;
    }
    return displayName;
  }

  return rawName || DEFAULT_MACHINE_SPEC;
}

export function getMachineRawLabel(
  machine?: CodespaceSummary["machine"] | string | null,
): string {
  if (!machine) return "basicLinux32gb";
  if (typeof machine === "string") return machine.trim() || "basicLinux32gb";
  return (
    machine.display_name?.trim() ||
    machine.name?.trim() ||
    "basicLinux32gb"
  );
}

export function getStatusPresentation(
  state: string | null | undefined,
): StatusPresentation {
  if (!state) {
    return {
      label: "NO DEVBOX",
      tone: "empty",
      dotClass: "bg-[#64748b]",
      textClass: "text-[#94a3b8]",
    };
  }

  if (state === "Available") {
    return {
      label: "AVAILABLE",
      tone: "available",
      dotClass: "bg-[#10b981]",
      textClass: "text-[#34d399]",
    };
  }

  if (state === "ShuttingDown") {
    return {
      label: "STOPPING",
      tone: "stopping",
      dotClass: "bg-[#38bdf8]",
      textClass: "text-[#7dd3fc]",
    };
  }

  if (state === "Shutdown" || state === "Stopped") {
    return {
      label: "STOPPED",
      tone: "stopped",
      dotClass: "bg-[#64748b]",
      textClass: "text-[#94a3b8]",
    };
  }

  if (Object.prototype.hasOwnProperty.call(WAKING_LABELS, state)) {
    return {
      label: WAKING_LABELS[state],
      tone: "waking",
      dotClass: "bg-[#f59e0b]",
      textClass: "text-[#fbbf24]",
    };
  }

  if (ERROR_STATES.has(state)) {
    return {
      label: state.toUpperCase(),
      tone: "error",
      dotClass: "bg-[#f87171]",
      textClass: "text-[#fca5a5]",
    };
  }

  return {
    label: state.toUpperCase(),
    tone: "stopped",
    dotClass: "bg-[#64748b]",
    textClass: "text-[#94a3b8]",
  };
}

export function formatEllipsis(label: string): string {
  return label.replace(/\.{3}$/, "…");
}

export interface LiveStatusInput {
  state: string | null | undefined;
  isWorking?: boolean;
  isStopping?: boolean;
  progressLabel?: string | null;
}

export function resolveLiveStatusPresentation(
  input: LiveStatusInput,
): StatusPresentation {
  if (input.isStopping || input.state === "ShuttingDown") {
    return {
      label: "STOPPING",
      tone: "stopping",
      dotClass: "bg-[#38bdf8]",
      textClass: "text-[#7dd3fc]",
    };
  }

  if (input.isWorking) {
    if (input.progressLabel === "Creating Devbox...") {
      return {
        label: "CREATING",
        tone: "waking",
        dotClass: "bg-[#f59e0b]",
        textClass: "text-[#fbbf24]",
      };
    }

    if (input.progressLabel === "Starting Bridge...") {
      return {
        label: "CONNECTING",
        tone: "waking",
        dotClass: "bg-[#f59e0b]",
        textClass: "text-[#fbbf24]",
      };
    }

    if (input.progressLabel !== "Ready") {
      return {
        label: "WAKING",
        tone: "waking",
        dotClass: "bg-[#f59e0b]",
        textClass: "text-[#fbbf24]",
      };
    }
  }

  return getStatusPresentation(input.state);
}

export function formatStatusStripProgress(
  progressLabel: string | null | undefined,
  port: number,
): string {
  if (progressLabel === "Starting Bridge...") {
    return `Waiting for bridge on :${port}…`;
  }
  return formatEllipsis(progressLabel ?? "Working…");
}

export function getBusyPrimaryCtaLabel(options: {
  isStopping?: boolean;
  isWorking?: boolean;
  progressLabel?: string | null;
  state?: string | null;
}): string {
  if (options.isStopping || options.state === "ShuttingDown") {
    return "Stopping…";
  }
  if (options.isWorking && options.progressLabel === "Starting Bridge...") {
    return "Connecting…";
  }
  return "Starting…";
}
