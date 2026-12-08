/**
 * The right side of the window (story CT7, ADR 0033): one panel at a time.
 *
 * - Changes and Artifact are app-wide; their open flags live in
 *   `useRightPanelStore`, with Preview's open flag and ⌘⇧B focus request.
 * - Preview pops out over the window (story PO1): it is not a side panel, so
 *   it never takes the right side, and opening or closing it leaves Changes,
 *   Artifact and the trail as they are (and they leave it).
 * - Each terminal tab has a Code trail panel, by its `trailPanel`: unset shows
 *   the empty message, "open" the trail, "closed" and "dismissed" nothing.
 * - What shows (`rightSideView`): an open Changes or Artifact, never the
 *   trail; otherwise the active terminal tab's trail panel. Other tab types
 *   and a zoomed pane show no trail frame.
 * - Opening Changes or Artifact closes the other and only hides the trail:
 *   it never writes `trailPanel`. Only the toggle and the trail's Close
 *   button write it; an agent start opens it from unset or "dismissed".
 *
 * Small and eager: it never imports lib/codeTrail.ts, whose code loads with
 * the trail itself.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { useTabStore, allTabPanes, type Tab } from "../stores/tabStore";
import { useAgentStatusStore } from "../stores/agentStatusStore";
import { usePaneCwd } from "../stores/paneMetaStore";
import { tabFolderPaneId } from "./tabDisplay";
import { trailFolder } from "./newTab";

export type SidePanel = "changes" | "artifact";

/** The trail panel's width, app-wide (story CT7). */
export const TRAIL_PANEL_WIDTH_KEY = "ade-trail-panel-width";

interface RightPanelState {
  changes: boolean;
  artifact: boolean;
  /** Preview's pop-out (story PO1); not a side panel. */
  preview: boolean;
  /**
   * Preview's focus request: ⌘⇧B bumps it so focus goes into the pop-out; a
   * file click opens without one. Back to 0 whenever Preview closes, so a
   * pop-out a click opens later never mounts with an old request.
   */
  focusRequest: number;
}

export const useRightPanelStore = create<RightPanelState>(() => ({
  changes: false,
  preview: false,
  artifact: false,
  focusRequest: 0,
}));

/** What the right side shows. */
export type RightView = SidePanel | "trail" | "empty" | null;

export function isTerminalTab(tab: Tab | undefined): tab is Tab {
  return !!tab && (!tab.type || tab.type === "terminal");
}

/**
 * The rule: an open side panel first, then the terminal tab's trail panel.
 * Preview pops out over the window (story PO1), so it never shows here.
 */
export function rightSideView(
  tab: Tab | undefined,
  panels: Pick<RightPanelState, SidePanel>,
  zoomed = false,
): RightView {
  if (panels.changes) return "changes";
  if (panels.artifact) return "artifact";
  if (zoomed || !isTerminalTab(tab)) return null;
  if (tab.trailPanel === "open") return "trail";
  if (tab.trailPanel === undefined) return "empty";
  return null;
}

/**
 * Marks the Preview pop-out's body, as PreviewPanel renders it (story PO1);
 * the pop-out itself is the nearest `role="dialog"` around it.
 */
export const PREVIEW_PANEL_SELECTOR = "[data-preview-popout]";

/** The terminal's input: what Esc focuses (useKeybindings). */
const TERMINAL_INPUT_SELECTOR = ".xterm-helper-textarea";

/** Before Preview closes: if focus is inside it, move it to the terminal. */
export function closePreviewFocus(panelEl: Element | null): void {
  const active = document.activeElement;
  if (!panelEl || !active || !panelEl.contains(active)) return;
  document.querySelector<HTMLElement>(TERMINAL_INPUT_SELECTOR)?.focus();
}

/** Focus inside Preview (its whole dialog) goes back to the terminal before Preview closes. */
function leavePreview(): void {
  if (!useRightPanelStore.getState().preview) return;
  const content = document.querySelector(PREVIEW_PANEL_SELECTOR);
  closePreviewFocus(content?.closest('[role="dialog"]') ?? content);
}

/** Open `panel` and close the other. Never writes any tab's `trailPanel`; never touches Preview. */
export function openExclusive(panel: SidePanel): void {
  useRightPanelStore.setState({ changes: panel === "changes", artifact: panel === "artifact" });
}

export function closePanel(panel: SidePanel): void {
  useRightPanelStore.setState({ [panel]: false } as Partial<RightPanelState>);
}

/** Close `panel` when open, else open it alone. */
export function togglePanel(panel: SidePanel): void {
  if (useRightPanelStore.getState()[panel]) closePanel(panel);
  else openExclusive(panel);
}

function closeAllPanels(): void {
  useRightPanelStore.setState({ changes: false, artifact: false });
}

/**
 * Pop Preview out (story PO1), over whatever the right side shows. With
 * `focus` (⌘⇧B, the palette) it asks for focus; a file click opens it
 * without a request. Changes, Artifact and the trail stay as they are.
 */
export function openPreview(opts: { focus?: boolean } = {}): void {
  const s = useRightPanelStore.getState();
  useRightPanelStore.setState({ preview: true, focusRequest: s.focusRequest + (opts.focus ? 1 : 0) });
}

/** Close the pop-out: focus inside goes to the terminal, and the request goes back to 0. */
export function closePreview(): void {
  leavePreview();
  useRightPanelStore.setState({ preview: false, focusRequest: 0 });
}

/** Close the pop-out when open, else open it. */
export function togglePreview(opts: { focus?: boolean } = {}): void {
  if (useRightPanelStore.getState().preview) closePreview();
  else openPreview(opts);
}

const activeTab = (): Tab | undefined => {
  const { tabs, activeTabId } = useTabStore.getState();
  return tabs.find((t) => t.id === activeTabId);
};

/**
 * The palette's "Toggle Code trail", ⌘⇧E and the Changes panel's trail
 * button, on the active tab, by what is on screen: the trail showing →
 * "closed"; otherwise → "open" and Changes and Artifact close (Preview's
 * pop-out, over the window, stays). Nothing on a
 * tab that is not a terminal. While a pane is `zoomed` (App's zoom) the frame
 * is hidden, so nothing is on screen: the toggle calls `unzoom` and shows the
 * trail (owner, 2026-12-03); with no `unzoom` it does nothing.
 */
export function toggleCodeTrail(zoomed = false, unzoom?: () => void): void {
  const tab = activeTab();
  if (!isTerminalTab(tab)) return;
  if (zoomed && !unzoom) return;
  if (zoomed) unzoom!();
  const { setTrailPanel } = useTabStore.getState();
  if (!zoomed && rightSideView(tab, useRightPanelStore.getState()) === "trail") {
    setTrailPanel(tab.id, "closed");
    return;
  }
  closeAllPanels();
  setTrailPanel(tab.id, "open");
  if (!tab.trailFolder) void resolveTrailFolder(tab.id, tabFolderPaneId(tab));
}

/** The panel's Close button: on the trail → "closed"; on the empty message → "dismissed". */
export function closeTrailPanel(tabId: string): void {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (!isTerminalTab(tab)) return;
  useTabStore.getState().setTrailPanel(tabId, tab.trailPanel === undefined ? "dismissed" : "closed");
}

/**
 * One resolve in flight per tab. A call that arrives meanwhile (another pane,
 * or after a `cd`) is not dropped: its pane is kept (the latest wins) and read
 * once the read in flight settles, if the tab still has no folder.
 */
const resolving = new Map<string, Promise<void>>();
const again = new Map<string, string>();

/** For tests: forget resolves in flight. */
export function __resetTrailResolves(): void {
  resolving.clear();
  again.clear();
}

/**
 * Fix the tab's trail folder from a fresh read of `paneId`'s cwd. A folder,
 * once resolved, stays; refused (home, `/`, `~/.claude*`) and failed (no cwd,
 * or it can't be resolved) are tried again on the next agent start or show.
 */
export function resolveTrailFolder(tabId: string, paneId: string): Promise<void> {
  const pending = resolving.get(tabId);
  if (pending) {
    again.set(tabId, paneId);
    return pending;
  }
  const run = (async () => {
    // Dynamic so this small, eager module (the rule, loaded by the frame, the
    // agent picker and their tests) has no static edge to the terminal hook
    // and its xterm graph; App already loads it, so in the app this is free.
    const { getPtyCwd } = await import("../hooks/useTerminal");
    const cwd = await getPtyCwd(paneId);
    const result = cwd ? await trailFolder(cwd) : { failed: true as const };
    const store = useTabStore.getState();
    const tab = store.tabs.find((t) => t.id === tabId);
    if (!tab || tab.trailFolder) return;
    if ("folder" in result) store.setTrailFolder(tabId, result.folder);
    else store.setTrailFolder(tabId, null, "refused" in result);
  })()
    .catch(() => {})
    .then(() => {
      resolving.delete(tabId);
      const next = again.get(tabId);
      again.delete(tabId);
      const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
      if (next !== undefined && tab && !tab.trailFolder) return resolveTrailFolder(tabId, next);
    });
  resolving.set(tabId, run);
  return run;
}

/** An agent started in `paneId` of terminal tab `tabId`. */
function agentStarted(tabId: string, paneId: string): void {
  const store = useTabStore.getState();
  const tab = store.tabs.find((t) => t.id === tabId);
  if (!isTerminalTab(tab)) return;
  usePaneCwd.getState().markAgentTab(tabId); // story MT1: the tab shows the mascot
  if (tab.trailPanel === undefined || tab.trailPanel === "dismissed") store.setTrailPanel(tabId, "open");
  if (!tab.trailFolder) void resolveTrailFolder(tabId, paneId);
}

/** The tab holding pane `paneId`. */
function tabOfPane(paneId: string): Tab | undefined {
  return useTabStore.getState().tabs.find((t) => allTabPanes(t).some((p) => p.id === paneId));
}

/** The agent picker launched an agent in `paneId` (works with Agent status off). */
export function noteAgentLaunch(paneId: string): void {
  const tab = tabOfPane(paneId);
  if (tab) agentStarted(tab.id, paneId);
}

/**
 * A PTY joining `agentStatusStore.byPty` is an agent start (Agent status on):
 * keys are diffed, so a state change for a pane already there does nothing,
 * and one that leaves and comes back counts again. A key is counted only once
 * it maps to a pane, so one that joins before its pane's `setPtyId` fires when
 * that lands. Returns the unsubscribe.
 */
export function watchTrailAutoOpen(): () => void {
  const counted = new Set<number>();
  const check = () => {
    const keys = new Set(Object.keys(useAgentStatusStore.getState().byPty).map(Number));
    for (const id of counted) if (!keys.has(id)) counted.delete(id);
    let unmapped = false;
    for (const id of keys) {
      if (counted.has(id)) continue;
      let hit: { tab: Tab; paneId: string } | null = null;
      for (const tab of useTabStore.getState().tabs) {
        const pane = allTabPanes(tab).find((p) => p.ptyId === id);
        if (pane) { hit = { tab, paneId: pane.id }; break; }
      }
      if (!hit) { unmapped = true; continue; }
      counted.add(id);
      agentStarted(hit.tab.id, hit.paneId);
    }
    waiting = unmapped;
  };
  // Tab changes matter only while a key waits for its pane.
  let waiting = false;
  const offStatus = useAgentStatusStore.subscribe((s, prev) => { if (s.byPty !== prev.byPty) check(); });
  const offTabs = useTabStore.subscribe(() => { if (waiting) check(); });
  check();
  return () => { offStatus(); offTabs(); };
}

/** App mounts this once. */
export function useAutoOpenTrail(): void {
  useEffect(() => watchTrailAutoOpen(), []);
}
