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
