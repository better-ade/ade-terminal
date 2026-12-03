import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { useSettingsStore } from "../stores/settingsStore";
import { useTabStore } from "../stores/tabStore";

const KEY = "ade-recent-projects";
const MAX = 8;

/** Open a new tab: ask "terminal or project?" first unless that's turned off. */
export function requestNewTab() {
  if (useSettingsStore.getState().askOnNewTab) window.dispatchEvent(new CustomEvent("request-new-tab"));
  else useTabStore.getState().addTab();
}

export function recentProjects(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

export function rememberProject(path: string) {
  const list = [path, ...recentProjects().filter((p) => p !== path)].slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Storage full or blocked: recents are a convenience.
  }
}

export function forgetProject(path: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify(recentProjects().filter((p) => p !== path)));
  } catch {
    // As above.
  }
}

/**
 * Home, a folder holding home (`/` among them) and `~/.claude*` in any letter
 * case: the folders Code trail's backend refuses (story CT1), so a folder
 * opened there gets no trail rather than an error tab.
 */
export function trailRefused(dir: string, home: string): boolean {
  const trim = (p: string) => p.replace(/\/+$/, "") || "/";
  const d = trim(dir);
  const h = trim(home);
  if (h === d || h.startsWith(d === "/" ? "/" : `${d}/`)) return true;
  return d.startsWith(`${h}/`) && d.slice(h.length + 1).toLowerCase().startsWith(".claude");
}

/** What a folder gives Code trail (story CT7): its canonical folder, refused, or failed. */
export type TrailFolderResult = { folder: string } | { refused: true } | { failed: true };

/**
 * The canonical folder to show a Code trail for. Home, `/` and `~/.claude*`
 * (before or after resolving) are refused; an unknown home or a folder that
 * can't be resolved is failed.
 */
export async function trailFolder(path: string): Promise<TrailFolderResult> {
  try {
    const home = await homeDir();
    if (!home) return { failed: true };
    if (trailRefused(path, home)) return { refused: true };
    const folder = await invoke<string>("canonical_dir", { dir: path });
    if (!folder) return { failed: true };
    return trailRefused(folder, home) ? { refused: true } : { folder };
  } catch {
    return { failed: true };
  }
}

/**
 * Open a terminal tab in a project folder and remember it. Its Code trail
 * docks on the tab's right (story CT7): no trail tab is added. Nothing is
 * written into the folder.
 */
export async function openProjectTab(path: string): Promise<void> {
  rememberProject(path);
  useTabStore.getState().addTab(undefined, path);
}

/**
 * The folder picker behind "Open project…": the New tab dialog's row and the
 * Welcome card's "Open a project" (story D1). The path, or null if cancelled.
 */
export async function pickProjectFolder(): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title: "Open a project folder" });
  return typeof picked === "string" ? picked : null;
}

/** Start a new project in a folder: git init. openProjectTab then opens it. */
export async function initProject(path: string): Promise<void> {
  await invoke("project_git_init", { root: path });
}
