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

/** The canonical folder to open a Code trail for, or null when there is none (story CT6). */
async function trailFolder(path: string): Promise<string | null> {
  try {
    const home = await homeDir();
    if (!home || trailRefused(path, home)) return null;
    const folder = await invoke<string>("canonical_dir", { dir: path });
    return folder && !trailRefused(folder, home) ? folder : null;
  } catch {
    return null;
  }
}

/**
 * Open a terminal tab in a project folder and remember it, then a Code trail
 * tab for the folder right after it (one per folder: an open one is reused).
 * The terminal keeps the focus. Nothing is written into the folder.
 */
export async function openProjectTab(path: string): Promise<void> {
  rememberProject(path);
  const terminal = useTabStore.getState().addTab(undefined, path);
  const folder = await trailFolder(path);
  if (!folder) return;
  const store = useTabStore.getState();
  store.addCodeTrailTab(folder);
  if (useTabStore.getState().tabs.some((t) => t.id === terminal)) store.setActiveTab(terminal);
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
