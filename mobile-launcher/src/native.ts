import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Clipboard } from "@capacitor/clipboard";
import { Preferences } from "@capacitor/preferences";
import { LAUNCHER_BG_COLOR } from "./config.ts";

export async function readPref(key: string): Promise<string | null> {
  const { value } = await Preferences.get({ key });
  return value;
}

export async function writePref(key: string, value: string): Promise<void> {
  await Preferences.set({ key, value });
}

export async function removePref(key: string): Promise<void> {
  await Preferences.remove({ key });
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await Clipboard.write({ string: text });
    return true;
  } catch {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

export async function openExternalBrowser(
  url: string,
  options: { fullscreen?: boolean } = {},
): Promise<void> {
  await Browser.open({
    url,
    toolbarColor: LAUNCHER_BG_COLOR,
    presentationStyle: options.fullscreen ? "fullscreen" : "popover",
  });
}

export interface ForegroundResumeHandlers {
  onBackground: () => void;
  onForeground: (source: "app" | "browser" | "visibility") => void;
}

export function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

export function subscribeLifecycleEvents(
  handlers: ForegroundResumeHandlers,
): () => void {
  let disposed = false;
  const removers: Array<() => void> = [];

  const registerCapacitorListener = (
    subscribe: () => Promise<{ remove: () => Promise<void> }>,
  ) => {
    void subscribe()
      .then((handle) => {
        if (disposed) {
          void handle.remove().catch(() => {});
          return;
        }
        removers.push(() => {
          void handle.remove().catch(() => {});
        });
      })
      .catch(() => {
        // Ignore when running outside native Capacitor (e.g. desktop web preview).
      });
  };

  registerCapacitorListener(() =>
    App.addListener("appStateChange", ({ isActive }) => {
      if (disposed) return;
      if (isActive) {
        handlers.onForeground("app");
      } else {
        handlers.onBackground();
      }
    }),
  );

  registerCapacitorListener(() =>
    Browser.addListener("browserFinished", () => {
      if (disposed) return;
      handlers.onForeground("browser");
    }),
  );

  if (typeof document !== "undefined") {
    const onVisibilityChange = () => {
      if (disposed) return;
      if (document.visibilityState === "hidden") {
        handlers.onBackground();
      } else if (document.visibilityState === "visible") {
        handlers.onForeground("visibility");
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    removers.push(() => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    });
  }

  return () => {
    disposed = true;
    while (removers.length > 0) {
      removers.pop()?.();
    }
  };
}
