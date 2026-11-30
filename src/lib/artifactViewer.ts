// Story AV1: the Artifact panel's tabs and where its native web view goes.
// Loaded with the panel (lazily), never from App's static graph.
import { isArtifactUrl } from "./artifactLinks";
import { readJson } from "./storage";

/** The open tabs' URLs and the active one; never titles or page content. */
export const ARTIFACT_TABS_KEY = "ade-artifact-tabs";
export const MAX_TABS = 12;

export interface ArtifactTab {
  id: string;
  url: string;
  title: string;
}

export interface TabsState {
  tabs: ArtifactTab[];
  active: string | null;
}

export const emptyTabs: TabsState = { tabs: [], active: null };

export type TabsAction =
  | { type: "open"; url: string }
  | { type: "activate"; id: string }
  | { type: "close"; id: string }
  | { type: "title"; title: string };

let seq = 0;
const newId = () => `av${Date.now().toString(36)}-${++seq}`;

/** A readable label from the URL, until the page names itself. */
export function urlLabel(url: string): string {
  try {
    const id = new URL(url).pathname.split("/")[2] ?? "";
    return id ? `Artifact ${id.slice(0, 8)}` : "Artifact";
  } catch {
    return "Artifact";
  }
}

export function tabsReducer(s: TabsState, a: TabsAction): TabsState {
  switch (a.type) {
    case "open": {
      if (!isArtifactUrl(a.url)) return s;
      const found = s.tabs.find((t) => t.url === a.url);
      if (found) return { ...s, active: found.id };
      const tab = { id: newId(), url: a.url, title: urlLabel(a.url) };
      const tabs = [...s.tabs, tab].slice(-MAX_TABS);
      return { tabs, active: tab.id };
    }
    case "activate":
      return s.tabs.some((t) => t.id === a.id) ? { ...s, active: a.id } : s;
    case "close": {
      const i = s.tabs.findIndex((t) => t.id === a.id);
      if (i < 0) return s;
      const tabs = s.tabs.filter((t) => t.id !== a.id);
      if (tabs.length === 0) return emptyTabs;
      const active = s.active === a.id ? tabs[Math.min(i, tabs.length - 1)].id : s.active;
      return { tabs, active };
    }
    case "title": {
      const title = a.title.trim().slice(0, 120);
      if (!title || !s.active) return s;
      return { ...s, tabs: s.tabs.map((t) => (t.id === s.active ? { ...t, title } : t)) };
    }
  }
}

export function activeTab(s: TabsState): ArtifactTab | null {
  return s.tabs.find((t) => t.id === s.active) ?? null;
}

/** The saved tabs, artifact links only. */
export function loadTabs(): TabsState {
  const saved = readJson<{ urls?: unknown; active?: unknown } | null>(ARTIFACT_TABS_KEY, null);
  if (!saved || !Array.isArray(saved.urls)) return emptyTabs;
  let s = emptyTabs;
  for (const u of saved.urls) if (typeof u === "string") s = tabsReducer(s, { type: "open", url: u });
  if (typeof saved.active === "string") s = { ...s, active: s.tabs.find((t) => t.url === saved.active)?.id ?? s.active };
  return s;
}

export function saveTabs(s: TabsState): void {
  try {
    localStorage.setItem(ARTIFACT_TABS_KEY, JSON.stringify({ urls: s.tabs.map((t) => t.url), active: activeTab(s)?.url ?? null }));
  } catch {
    // Storage full or unavailable: the tabs are a convenience.
  }
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where the native web view goes, in the window's CSS pixels: the panel's body,
 * cut to the panel and the window, so it never reaches the terminal on the
 * panel's left. Null (hide) when the panel is hidden, something is over the
 * body (a dialog, a menu, a drag), or nothing is left.
 */
export function webviewBounds(o: {
  body: Rect;
  panel: Rect;
  window: { width: number; height: number };
  visible: boolean;
  covered: boolean;
}): Bounds | null {
  if (!o.visible || o.covered) return null;
  const left = Math.max(o.body.left, o.panel.left, 0);
  const top = Math.max(o.body.top, o.panel.top, 0);
  const right = Math.min(o.body.right, o.panel.right, o.window.width);
  const bottom = Math.min(o.body.bottom, o.panel.bottom, o.window.height);
  if (![left, top, right, bottom].every(Number.isFinite)) return null;
  if (right - left < 1 || bottom - top < 1) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
