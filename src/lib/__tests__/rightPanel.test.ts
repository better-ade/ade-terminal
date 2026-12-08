import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story CT7: Code trail docks on the right of each agent tab. The rule and
 * its store-level acceptance criteria; the frame's are in
 * components/__tests__/RightPanelFrame.test.tsx.
 */

const h = vi.hoisted(() => ({
  home: "/Users/me" as string | null,
  /** getPtyCwd's answer per pane id. */
  cwds: {} as Record<string, string | null>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => (cmd === "canonical_dir" ? String(args.dir) : null)),
  Channel: class { onmessage: unknown = null; },
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => h.home) }));
vi.mock("../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async (paneId: string) => h.cwds[paneId] ?? null),
  serializeTerminalBuffer: vi.fn(() => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { getPtyCwd } from "../../hooks/useTerminal";
import { useTabStore, saveSession, loadSession, allTabPanes, type Tab } from "../../stores/tabStore";
import { useAgentStatusStore } from "../../stores/agentStatusStore";
import { usePaneCwd } from "../../stores/paneMetaStore";
import {
  rightSideView,
  useRightPanelStore,
  toggleCodeTrail,
  openExclusive,
  togglePanel,
  closePanel,
  openPreview,
  closePreview,
  togglePreview,
  closeTrailPanel,
  noteAgentLaunch,
  watchTrailAutoOpen,
  __resetTrailResolves,
  resolveTrailFolder,
} from "../rightPanel";

const store = () => useTabStore.getState();
const tab = (id: string) => store().tabs.find((t) => t.id === id)!;
const paneOf = (id: string) => allTabPanes(tab(id))[0];
const panels = () => useRightPanelStore.getState();
const view = (id = store().activeTabId) => rightSideView(tab(id), panels());
const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const setByPty = (byPty: Record<number, "working" | "ready">) => useAgentStatusStore.setState({ byPty });

/** A terminal tab in `cwd` whose pane has PTY `ptyId` (or none yet). */
function terminal(cwd: string, ptyId: number | null): string {
  const id = store().addTab(undefined, cwd);
  const pane = paneOf(id);
  h.cwds[pane.id] = cwd;
  if (ptyId !== null) store().setPtyId(pane.id, ptyId);
  return id;
}

let stop: (() => void) | null = null;

beforeEach(() => {
  stop?.();
  stop = null;
  h.home = "/Users/me";
  h.cwds = {};
  vi.mocked(getPtyCwd).mockClear();
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  __resetTrailResolves();
  useAgentStatusStore.setState({ byPty: {} });
  useRightPanelStore.setState({ changes: false, preview: false, artifact: false, focusRequest: 0 });
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
});

describe("ct7_panel_per_tab", () => {
  it("ct7_panel_per_tab: two tabs in different folders keep their own state and folder across switches", async () => {
    const a = terminal("/p/a", 1);
    const b = terminal("/p/b", 2);
    store().setActiveTab(a);
    toggleCodeTrail();
    await flush();
    store().setActiveTab(b);
    expect(view(b)).toBe("empty");
    toggleCodeTrail();
    await flush();
    toggleCodeTrail(); // b's trail showing → closed
    store().setActiveTab(a);
    expect(tab(a).trailPanel).toBe("open");
    expect(tab(a).trailFolder).toBe("/p/a");
    expect(tab(b).trailPanel).toBe("closed");
    expect(tab(b).trailFolder).toBe("/p/b");
    expect(view(a)).toBe("trail");
    expect(view(b)).toBe(null);
  });
});

describe("ct7_plain_shell_empty", () => {
  it("ct7_plain_shell_empty: a new plain tab shows the empty message; toggle shows the trail; Close on the empty message → dismissed", async () => {
    const a = terminal("/p/a", 1);
    expect(tab(a).trailPanel).toBeUndefined();
    expect(view()).toBe("empty");
    toggleCodeTrail();
    expect(tab(a).trailPanel).toBe("open");
    expect(view()).toBe("trail");
    await flush();
    expect(tab(a).trailFolder).toBe("/p/a");

    const b = terminal("/p/b", 2);
    expect(view()).toBe("empty");
    closeTrailPanel(b);
    expect(tab(b).trailPanel).toBe("dismissed");
    expect(view()).toBe(null);
    // On the trail, Close → closed.
    closeTrailPanel(a);
    expect(tab(a).trailPanel).toBe("closed");
  });
});

describe("ct7_auto_open", () => {
  it("ct7_auto_open: a picker launch (Agent status off) opens from unset and from dismissed, not from closed", async () => {
    const a = terminal("/p/a", 1);
    noteAgentLaunch(paneOf(a).id);
    expect(tab(a).trailPanel).toBe("open");
    await flush();
    expect(tab(a).trailFolder).toBe("/p/a");

    const b = terminal("/p/b", 2);
    closeTrailPanel(b); // empty → dismissed
    noteAgentLaunch(paneOf(b).id);
    expect(tab(b).trailPanel).toBe("open");

    const c = terminal("/p/c", 3);
    store().setTrailPanel(c, "closed");
    noteAgentLaunch(paneOf(c).id);
    expect(tab(c).trailPanel).toBe("closed");
  });

  it("ct7_auto_open: a typed agent (a ptyId joining byPty) opens; an update for a pane already in byPty does nothing; leave and rejoin counts again", () => {
    const a = terminal("/p/a", 7);
    stop = watchTrailAutoOpen();
    setByPty({ 7: "working" });
    expect(tab(a).trailPanel).toBe("open");

    closeTrailPanel(a); // on the trail → closed
    store().setTrailPanel(a, "dismissed");
    setByPty({ 7: "ready" }); // same key, new state: not a start
    expect(tab(a).trailPanel).toBe("dismissed");

    setByPty({}); // leaves
    setByPty({ 7: "working" }); // rejoins: a new start
    expect(tab(a).trailPanel).toBe("open");

    store().setTrailPanel(a, "closed");
    setByPty({});
    setByPty({ 7: "working" });
    expect(tab(a).trailPanel).toBe("closed");
  });

  it("ct7_auto_open: a key that joins byPty before its pane's ptyId is set fires once setPtyId lands (from dismissed, not closed)", () => {
    const a = terminal("/p/a", null);
    const b = terminal("/p/b", null);
    store().setTrailPanel(a, "dismissed");
    store().setTrailPanel(b, "closed");
    stop = watchTrailAutoOpen();
    setByPty({ 11: "working", 12: "working" });
    expect(tab(a).trailPanel).toBe("dismissed");
    store().setPtyId(paneOf(a).id, 11);
    store().setPtyId(paneOf(b).id, 12);
    expect(tab(a).trailPanel).toBe("open");
    expect(tab(b).trailPanel).toBe("closed");
  });

  it("ct7_auto_open: status on + a picker launch with a resolvable folder resolves once", async () => {
    const a = terminal("/p/a", 5);
    stop = watchTrailAutoOpen();
    noteAgentLaunch(paneOf(a).id);
    setByPty({ 5: "working" });
    await flush();
    await flush();
    expect(tab(a).trailFolder).toBe("/p/a");
    expect(vi.mocked(getPtyCwd).mock.calls).toEqual([[paneOf(a).id]]);
    // A later start: the folder is fixed, nothing is resolved again.
    setByPty({});
    setByPty({ 5: "working" });
    await flush();
    expect(vi.mocked(getPtyCwd)).toHaveBeenCalledTimes(1);
  });

  it("ct7_auto_open: a background tab opens too, and the state survives save/load", async () => {
    const a = terminal("/p/a", 21);
    const b = terminal("/p/b", 22);
    expect(store().activeTabId).toBe(b);
    stop = watchTrailAutoOpen();
    setByPty({ 21: "working" });
    expect(tab(a).trailPanel).toBe("open");
    expect(tab(b).trailPanel).toBeUndefined();
    await flush();
    await saveSession();
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    const [ra, rb] = store().tabs;
    expect(ra.trailPanel).toBe("open");
    expect(ra.trailFolder).toBe("/p/a");
    expect(rb.trailPanel).toBeUndefined();
  });
});

/** Story MT1: an agent start marks its tab, so the tab bar shows the mascot. */
describe("mt1_marks_agent_tab", () => {
  const agentTabs = () => usePaneCwd.getState().agentTabs;
  beforeEach(() => usePaneCwd.setState({ agentTabs: {} }));

  it("mt1_picker_launch_marks_tab: noteAgentLaunch(<pane>) marks that pane's tab and no other", () => {
    const a = terminal("/p/a", 1);
    const b = terminal("/p/b", 2);
    store().splitPane(b, paneOf(b).id, "horizontal", "/p/b/sub");
    const split = allTabPanes(tab(b))[1];
    noteAgentLaunch(split.id);
    expect(agentTabs()).toEqual({ [b]: true });

    // Marked whatever its trail panel is: a closed trail stays closed.
    store().setTrailPanel(a, "closed");
    noteAgentLaunch(paneOf(a).id);
    expect(tab(a).trailPanel).toBe("closed");
    expect(agentTabs()).toEqual({ [a]: true, [b]: true });
  });

  it("mt1_hook_start_marks_tab: a PTY joining byPty marks its tab; a non-terminal tab is never marked", () => {
    const a = terminal("/p/a", 7);
    terminal("/p/b", 8);
    const w = store().addBrowserTab("http://x");
    store().setPtyId(paneOf(w).id, 9);
    stop = watchTrailAutoOpen();
    setByPty({ 7: "working", 9: "working" });
    expect(agentTabs()).toEqual({ [a]: true });

    noteAgentLaunch(paneOf(w).id);
    expect(agentTabs()).toEqual({ [a]: true });
  });
});

describe("ct7_one_panel_at_a_time", () => {
  it("ct7_one_panel_at_a_time: opening either side panel closes the other", () => {
    terminal("/p/a", 1);
    openExclusive("changes");
    expect(panels()).toMatchObject({ changes: true, artifact: false });
    openExclusive("artifact");
    expect(panels()).toMatchObject({ changes: false, artifact: true });
    togglePanel("changes");
    expect(panels()).toMatchObject({ changes: true, artifact: false });
    togglePanel("changes");
    expect(panels()).toMatchObject({ changes: false, artifact: false });
  });

  it("ct7_one_panel_at_a_time: trail open → Preview pops out over it → the trail still shows, trailPanel still open (story PO1)", async () => {
    const a = terminal("/p/a", 1);
    toggleCodeTrail();
    await flush();
    openPreview();
    expect(view()).toBe("trail");
    expect(tab(a).trailPanel).toBe("open");
    closePreview();
    expect(view()).toBe("trail");
    expect(tab(a).trailPanel).toBe("open");
  });

  it("ct7_one_panel_at_a_time: a file link (open for file) pops Preview out over Changes, which stays open (story PO1)", () => {
    terminal("/p/a", 1);
    openExclusive("changes");
    openPreview();
    expect(panels().changes).toBe(true);
    expect(panels().preview).toBe(true);
    expect(panels().focusRequest).toBe(0);
  });

  it("ct7_one_panel_at_a_time: a tab switch or an auto-open while Changes is open leaves Changes showing", () => {
    const a = terminal("/p/a", 1);
    const b = terminal("/p/b", 2);
    openExclusive("changes");
    store().setActiveTab(a);
    expect(view()).toBe("changes");
    stop = watchTrailAutoOpen();
    setByPty({ 1: "working", 2: "working" });
    expect(tab(a).trailPanel).toBe("open");
    expect(panels().changes).toBe(true);
    expect(view(a)).toBe("changes");
    expect(view(b)).toBe("changes");
  });
});

describe("ct7_toggle_replaces_tab", () => {
  it("ct7_toggle_replaces_tab: a hidden trail behind Changes shows, and Changes closes; no codetrail tab is added", async () => {
    const a = terminal("/p/a", 1);
    toggleCodeTrail();
    await flush();
    openExclusive("changes");
    expect(view()).toBe("changes");
    toggleCodeTrail();
    expect(panels().changes).toBe(false);
    expect(tab(a).trailPanel).toBe("open");
    expect(view()).toBe("trail");
    toggleCodeTrail();
    expect(tab(a).trailPanel).toBe("closed");
    expect(store().tabs.some((t) => t.type === "codetrail")).toBe(false);
  });

  it.each([
    ["browser", () => store().addBrowserTab("http://x")],
    ["editor", () => store().addEditorTab("/p/a/x.ts")],
    ["codetrail", () => store().addCodeTrailTab("/p/a")],
    ["fleet", () => store().addFleetTab()],
  ])("ct7_toggle_replaces_tab: a %s tab shows no frame and the toggle does nothing", (_label, add) => {
    terminal("/p/a", 1);
    const id = add();
    expect(view(id)).toBe(null);
    toggleCodeTrail();
    expect(tab(id).trailPanel).toBeUndefined();
    expect(view(id)).toBe(null);
  });

  it("ct7_toggle_replaces_tab: toggling while a pane is zoomed unzooms and shows the trail (owner 2026-12-03)", () => {
    const a = terminal("/p/a", 1);
    const unzoom = vi.fn();
    openExclusive("changes");
    toggleCodeTrail(true, unzoom);
    expect(unzoom).toHaveBeenCalledTimes(1);
    expect(tab(a).trailPanel).toBe("open");
    expect(panels().changes).toBe(false);
    // Trail already "open" but hidden by the zoom: it stays open, never closes unseen.
    toggleCodeTrail(true, unzoom);
    expect(unzoom).toHaveBeenCalledTimes(2);
    expect(tab(a).trailPanel).toBe("open");
    // Without a way to unzoom, a zoomed toggle still changes nothing.
    store().setTrailPanel(a, "closed");
    toggleCodeTrail(true);
    expect(tab(a).trailPanel).toBe("closed");
  });

  it("ct7_toggle_replaces_tab: zoomed on a tab that is not a terminal, the toggle neither unzooms nor opens", () => {
    terminal("/p/a", 1);
    const id = store().addBrowserTab("http://x");
    const unzoom = vi.fn();
    toggleCodeTrail(true, unzoom);
    expect(unzoom).not.toHaveBeenCalled();
    expect(tab(id).trailPanel).toBeUndefined();
  });

  it("ct7_toggle_replaces_tab: a zoomed pane hides the frame, never another panel", () => {
    terminal("/p/a", 1);
    expect(rightSideView(tab(store().activeTabId), panels(), true)).toBe(null);
    openExclusive("changes");
    expect(rightSideView(tab(store().activeTabId), panels(), true)).toBe("changes");
  });
});

describe("ct7_preview_focus", () => {
  it("ct7_preview_focus: Preview open by ⌘⇧B, then closed, then a file click: no focus request", () => {
    terminal("/p/a", 1);
    togglePreview({ focus: true });
    expect(panels().focusRequest).toBe(1);
    closePreview();
    expect(panels().preview).toBe(false);
    expect(panels().focusRequest).toBe(0);
    openPreview(); // a file click
    expect(panels().preview).toBe(true);
    expect(panels().focusRequest).toBe(0);
  });
});

/** Story PO1: Preview pops out over the window; it is no longer a side panel. */
describe("po1_terminal_keeps_width", () => {
  it("po1_terminal_keeps_width: rightSideView never returns preview; it gives the trail, the empty message, Changes or Artifact", async () => {
    terminal("/p/a", 1);
    openPreview();
    expect(view()).toBe("empty");
    toggleCodeTrail();
    await flush();
    expect(view()).toBe("trail");
    openExclusive("changes");
    expect(view()).toBe("changes");
    openExclusive("artifact");
    expect(view()).toBe("artifact");
    expect(panels().preview).toBe(true);
    expect(rightSideView(tab(store().activeTabId), { changes: false, artifact: false }, true)).toBe(null);
  });

  it("po1_terminal_keeps_width: opening Preview leaves Changes or Artifact open, and they leave Preview open", () => {
    terminal("/p/a", 1);
    openExclusive("changes");
    openPreview({ focus: true });
    expect(panels()).toMatchObject({ changes: true, preview: true, artifact: false, focusRequest: 1 });
    openExclusive("artifact");
    expect(panels()).toMatchObject({ changes: false, preview: true, artifact: true, focusRequest: 1 });
    closePanel("artifact");
    expect(panels()).toMatchObject({ preview: true, focusRequest: 1 });
    togglePanel("changes");
    expect(panels()).toMatchObject({ changes: true, preview: true });
    closePreview();
    expect(panels()).toMatchObject({ changes: true, preview: false, focusRequest: 0 });
  });

  it("po1_terminal_keeps_width: the Code trail toggle leaves the pop-out and its focus request alone", async () => {
    terminal("/p/a", 1);
    togglePreview({ focus: true });
    toggleCodeTrail();
    await flush();
    expect(view()).toBe("trail");
    expect(panels()).toMatchObject({ preview: true, focusRequest: 1 });
  });

  it("po1_shortcut: togglePreview opens with a focus request and closes when open; a file click opens with none", () => {
    terminal("/p/a", 1);
    togglePreview({ focus: true });
    expect(panels()).toMatchObject({ preview: true, focusRequest: 1 });
    togglePreview({ focus: true });
    expect(panels()).toMatchObject({ preview: false, focusRequest: 0 });
    openPreview();
    expect(panels()).toMatchObject({ preview: true, focusRequest: 0 });
    // A second click while it is open keeps it open, still with no request.
    openPreview();
    expect(panels()).toMatchObject({ preview: true, focusRequest: 0 });
  });
});

describe("ct7_refused_folder", () => {
  it("ct7_refused_folder: a refused folder is stored as refused and gets no folder", async () => {
    const a = terminal("/Users/me", 1);
    toggleCodeTrail();
    await flush();
    expect(tab(a).trailFolderRefused).toBe(true);
    expect(tab(a).trailFolder).toBeUndefined();
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "trail_open")).toBe(false);
  });

  it.each([["active", true], ["background", false]])(
    "ct7_refused_folder: a tab started in ~ resolves its project folder after cd + agent start (%s tab), read with the starting pane's id",
    async (_label, active) => {
      const a = terminal("/Users/me", 31);
      toggleCodeTrail();
      await flush();
      expect(tab(a).trailFolderRefused).toBe(true);
      if (!active) terminal("/p/other", 32);
      h.cwds[paneOf(a).id] = "/Users/me/proj";
      vi.mocked(getPtyCwd).mockClear();
      stop = watchTrailAutoOpen();
      setByPty({ 31: "working" });
      await flush();
      await flush();
      expect(vi.mocked(getPtyCwd).mock.calls).toEqual([[paneOf(a).id]]);
      expect(tab(a).trailFolder).toBe("/Users/me/proj");
      expect(tab(a).trailFolderRefused).toBe(false);
    },
  );

  it("ct7_refused_folder: a failed read (null) is resolved again on the next show", async () => {
    const a = terminal("/p/a", 1);
    h.cwds[paneOf(a).id] = null;
    toggleCodeTrail();
    await flush();
    expect(tab(a).trailFolder).toBeUndefined();
    expect(tab(a).trailFolderRefused).toBeFalsy();
    toggleCodeTrail(); // closed
    h.cwds[paneOf(a).id] = "/p/a";
    toggleCodeTrail(); // shown again
    await flush();
    expect(tab(a).trailFolder).toBe("/p/a");
  });

  it("ct7_refused_folder: a start during a read in flight is read again once it settles (one read at a time)", async () => {
    const a = terminal("/p/a", 1);
    const pane = paneOf(a).id;
    let answer!: (cwd: string) => void;
    vi.mocked(getPtyCwd).mockImplementationOnce(() => new Promise<string | null>((r) => { answer = r; }));
    const first = resolveTrailFolder(a, pane);
    await flush();
    await flush();
    expect(vi.mocked(getPtyCwd)).toHaveBeenCalledTimes(1);
    // Two more starts while the first read is in flight (the shell has cd'd).
    void resolveTrailFolder(a, pane);
    const third = resolveTrailFolder(a, pane);
    expect(vi.mocked(getPtyCwd)).toHaveBeenCalledTimes(1);
    answer("/Users/me");
    await first;
    await third;
    // The first read was refused; the start that came during it is read again, once.
    expect(vi.mocked(getPtyCwd)).toHaveBeenCalledTimes(2);
    expect(tab(a).trailFolder).toBe("/p/a");
    expect(tab(a).trailFolderRefused).toBeFalsy();
  });

  it("ct7_refused_folder: a start during a read that finds the folder reads nothing more", async () => {
    const a = terminal("/p/a", 1);
    const pane = paneOf(a).id;
    const first = resolveTrailFolder(a, pane);
    const second = resolveTrailFolder(a, pane);
    await first;
    await second;
    expect(tab(a).trailFolder).toBe("/p/a");
    expect(vi.mocked(getPtyCwd)).toHaveBeenCalledTimes(1);
  });

  it("ct7_refused_folder: a split launch uses that split's folder", async () => {
    const a = terminal("/p/a", 1);
    store().splitPane(a, paneOf(a).id, "horizontal", "/p/a/sub");
    const split = allTabPanes(tab(a))[1];
    store().setPtyId(split.id, 2);
    h.cwds[split.id] = "/p/a/sub";
    noteAgentLaunch(split.id);
    await flush();
    expect(vi.mocked(getPtyCwd).mock.calls).toEqual([[split.id]]);
    expect(tab(a).trailFolder).toBe("/p/a/sub");
  });
});

describe("ct7_restore", () => {
  it("ct7_restore: an old saved codetrail tab still restores", () => {
    localStorage.setItem("ade-session", JSON.stringify({
      tabs: [{ id: "t1", name: "Trail: app", type: "codetrail", root: { type: "pane", pane: { id: "p1" } }, activePaneId: "p1", trailFolder: "/p/app", trailAdded: ["/p/lib"] }],
      activeTabId: "t1",
      savedAt: 1,
    }));
    expect(loadSession()).toBe(true);
    const [t] = store().tabs;
    expect(t.type).toBe("codetrail");
    expect(t.trailFolder).toBe("/p/app");
    expect(t.trailAdded).toEqual(["/p/lib"]);
  });

  it("ct7_restore: a terminal tab restores trailPanel, folder, refused flag and added repos", async () => {
    const a = terminal("/p/a", 1);
    store().setTrailPanel(a, "closed");
    store().setTrailFolder(a, "/p/a");
    store().setTrailAdded(a, ["/p/lib"]);
    const b = terminal("/Users/me", 2);
    store().setTrailPanel(b, "dismissed");
    store().setTrailFolder(b, null, true);
    await saveSession();
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    const [ra, rb] = store().tabs as Tab[];
    expect(ra).toMatchObject({ trailPanel: "closed", trailFolder: "/p/a", trailAdded: ["/p/lib"] });
    expect(rb).toMatchObject({ trailPanel: "dismissed", trailFolderRefused: true });
  });

  it("ct7_restore: a saved trailPanel that is not one of the states is dropped", () => {
    localStorage.setItem("ade-session", JSON.stringify({
      tabs: [{ id: "t1", name: "Terminal", root: { type: "pane", pane: { id: "p1" } }, activePaneId: "p1", trailPanel: "sideways" }],
      activeTabId: "t1",
      savedAt: 1,
    }));
    expect(loadSession()).toBe(true);
    expect(store().tabs[0].trailPanel).toBeUndefined();
  });

  it("ct7_restore: ⌘⇧T reopen keeps them", () => {
    const keep = terminal("/p/keep", 9);
    const a = terminal("/p/a", 1);
    store().setTrailPanel(a, "open");
    store().setTrailFolder(a, "/p/a");
    store().setTrailAdded(a, ["/p/lib"]);
    store().closeTab(a);
    expect(store().tabs.map((t) => t.id)).toEqual([keep]);
    store().reopenClosedTab();
    const re = store().tabs[1];
    expect(re).toMatchObject({ trailPanel: "open", trailFolder: "/p/a", trailAdded: ["/p/lib"] });
  });

  it("ct7_restore: closing a terminal tab (and an old codetrail tab) calls trail_close with its id", () => {
    terminal("/p/keep", 9);
    const a = terminal("/p/a", 1);
    const t = store().addCodeTrailTab("/p/a");
    store().closeTab(a);
    store().closeTab(t);
    const closes = vi.mocked(invoke).mock.calls.filter(([c]) => c === "trail_close");
    expect(closes).toEqual([["trail_close", { tabId: a }], ["trail_close", { tabId: t }]]);
  });

  it("ct7_restore: closing a browser tab calls no trail_close", () => {
    terminal("/p/keep", 9);
    const b = store().addBrowserTab("http://x");
    store().closeTab(b);
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "trail_close")).toBe(false);
  });
});

describe("ct5b_saved_state", () => {
  it("ct5b_saved_state: a terminal tab's trailTree survives save/load (trailFields); non-boolean values are dropped on load", async () => {
    const a = terminal("/p/a", 1);
    store().setTrailTree(a, { "repo\t/p/a": false, "files\t/p/a": true });
    await saveSession();
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    expect(store().tabs[0].trailTree).toEqual({ "repo\t/p/a": false, "files\t/p/a": true });

    const saved = JSON.parse(localStorage.getItem("ade-session")!);
    saved.tabs[0].trailTree = { "repo\t/p/a": true, "changes\t/p/a": "yes", "opened\t/p/a": 1, "files\t/p/a": null };
    localStorage.setItem("ade-session", JSON.stringify(saved));
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    expect(store().tabs[0].trailTree).toEqual({ "repo\t/p/a": true });
  });
});
