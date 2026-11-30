import type { Tab } from "../stores/tabStore";
import { tabCwd } from "./tabDisplay";

/**
 * Show a file or folder in the OS file manager, with it selected (story RF1,
 * `.ade/context/reveal.md`). Only `revealItemInDir` is used: `openPath` would
 * launch the file (an `.app`, a `.command`, a script).
 */

/** The menu label, as each OS names its file manager. */
export function revealLabelFor(platform: string): string {
  if (/Mac|iPhone|iPad|iPod/i.test(platform)) return "Reveal in Finder";
  if (/Win/i.test(platform)) return "Show in Explorer";
  return "Open Containing Folder";
}

export const revealLabel = (): string =>
  revealLabelFor(typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent);

function toast(body: string) {
  window.dispatchEvent(new CustomEvent("agent-notification", { detail: { title: `Can't ${revealLabel().toLowerCase()}`, body } }));
}

/**
 * Reveal `path`. No path, or one that is gone (the plugin can't resolve it),
 * shows a toast and does nothing else. Resolves true once revealed.
 */
export async function revealPath(path: string | null | undefined): Promise<boolean> {
  if (!path) {
    toast("There is no file or folder here to show.");
    return false;
  }
  try {
    // Loaded on use: the opener stays out of the startup graph for this.
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
    return true;
  } catch (err) {
    toast(`${path}: ${String(err)}`);
    return false;
  }
}

/** What a tab reveals: its file, else its root, else its folder. */
export function tabRevealPath(tab: Tab, cwds: Record<string, string>): string | null {
  return tab.editorFilePath ?? tab.sourceRoot ?? tab.contractsRoot ?? tabCwd(tab, cwds);
}
