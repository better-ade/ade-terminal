import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * Story RT1: restart terminals after an account change, and Close All.
 * The tab menu, the command palette and the guarded close are the real ones,
 * and so is useTerminal (xterm and the backend faked): a restart is seen as
 * the backend sees it, kill_pty and create_pty, and as the screen does.
 */

const UUID = "0f8c2a5e-3b1d-4c6e-9a7f-1d2e3f4a5b6c";

const h = vi.hoisted(() => {
  type Args = Record<string, unknown>;
  /** Every invoke, in order, with what it answered. */
  const log: Array<{ cmd: string; args: Args; result?: unknown }> = [];
  const state = {
    next: 100,
    /** What each PTY runs (pty_foreground_job); a shell when absent. */
    fg: new Map<number, unknown>(),
    /** Each PTY's live Claude sessions (agent_pane_sessions). */
    sessions: new Map<number, Array<{ id: string; cwd: string | null }>>(),
    /** Each live PTY's folder (get_pty_cwd). */
    cwd: new Map<number, string>(),
    /** PTYs the backend no longer has: killed, or exited. */
    gone: new Set<number>(),
    /** Each PTY's output channel. */
    channels: new Map<number, { onmessage: ((e: unknown) => void) | null }>(),
  };
  const invoke = vi.fn(async (cmd: string, args: Args = {}) => {
    const entry: { cmd: string; args: Args; result?: unknown } = { cmd, args };
    log.push(entry);
    const id = args.id as number;
    switch (cmd) {
      case "create_pty": {
        const pty = state.next++;
        state.channels.set(pty, args.onEvent as { onmessage: ((e: unknown) => void) | null });
        entry.result = pty;
        return pty;
      }
      case "kill_pty":
        state.gone.add(id);
        return null;
      case "pty_foreground_job":
        if (state.gone.has(id)) throw "PTY not found";
        return state.fg.get(id) ?? { kind: "shell" };
      case "get_pty_cwd":
        if (state.gone.has(id) || !state.cwd.has(id)) throw "PTY not found";
        return state.cwd.get(id);
      case "agent_pane_sessions":
        return state.sessions.get(args.ptyId as number) ?? [];
      case "pty_line_editor_ready":
        return true;
      default:
        return null;
    }
  });

  /** Every terminal made, in order: the screen a pane shows. */
  const terms: FakeTerminal[] = [];
  class FakeTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    element: HTMLElement | undefined = undefined;
    buffer = { active: { length: 0, getLine: () => undefined } };
    /** What was written since the last reset. */
    shown: string[] = [];
    resets = 0;
    constructor(options: Record<string, unknown>) {
      this.options = { scrollSensitivity: 1, ...options };
      terms.push(this);
    }
    open(parent: HTMLElement) {
      this.element = document.createElement("div");
      parent.appendChild(this.element);
    }
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
    }
    loadAddon(addon: { activate: (t: FakeTerminal) => void }) { addon.activate(this); }
    write(data: string | Uint8Array) { this.shown.push(typeof data === "string" ? data : new TextDecoder().decode(data)); }
    writeln(data: string) { this.shown.push(data); }
    reset() { this.resets++; this.shown = []; }
    focus() {}
    refresh() {}
    dispose() {}
    onData() { return { dispose() {} }; }
    onResize() { return { dispose() {} }; }
    attachCustomKeyEventHandler() {}
  }

  class Addon {
    term: FakeTerminal | null = null;
    activate(term: FakeTerminal) { this.term = term; }
    dispose() {}
    onContextLoss() { return { dispose() {} }; }
    fit() {}
    proposeDimensions() { return { cols: 80, rows: 24 }; }
  }

  return { log, state, invoke, terms, FakeTerminal, Addon };
});

vi.mock("@xterm/xterm", () => ({ Terminal: h.FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: h.Addon }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: h.Addon }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: h.Addon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: h.Addon }));
vi.mock("@xterm/addon-image", () => ({ ImageAddon: h.Addon }));
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: h.Addon }));
vi.mock("../../lib/terminalFileLinks", () => ({ registerFileLinks: () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke, Channel: class { onmessage: unknown = null; } }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.0.0" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));

// jsdom has no layout engine: the palette scrolls its selected row into view.
Element.prototype.scrollIntoView = vi.fn();

import TabBar from "../../components/TabBar";
import CommandPalette from "../../components/CommandPalette";
import ConfirmDialog from "../../components/ConfirmDialog";
import { useGuardedClose } from "../useGuardedClose";
import { createSubTerminalInstance, destroyInstance, stopIdlePolling } from "../useTerminal";
import { useTabStore, ownViewOnly, allTabPanes, type Tab, type PaneNode } from "../../stores/tabStore";
import { usePaneCwd } from "../../stores/paneMetaStore";
import { useAgentTrackerStore } from "../../stores/agentTrackerStore";
import { relaunchLine } from "../../lib/restartTerminals";

function Host() {
  const { confirmDialog, setConfirmDialog } = useGuardedClose();
  if (!confirmDialog) return null;
  return (
    <ConfirmDialog
      title={confirmDialog.title}
      message={confirmDialog.message}
      confirmLabel={confirmDialog.confirmLabel}
      onConfirm={confirmDialog.onConfirm}
      onCancel={() => setConfirmDialog(null)}
    />
  );
}

const leaf = (id: string): PaneNode => ({ type: "pane", pane: { id, ptyId: null } });
const split = (...ids: string[]): PaneNode => ({ type: "split", direction: "horizontal", children: ids.map(leaf) });
const makeTab = (id: string, root: PaneNode, extra: Partial<Tab> = {}): Tab => {
  const first = root.type === "pane" ? root.pane.id : (root.children[0] as { pane: { id: string } }).pane.id;
  return { id, name: id, ...ownViewOnly(root, first), ...extra };
};
const tab = (id: string) => useTabStore.getState().tabs.find((t) => t.id === id)!;
const paneOf = (paneId: string) => useTabStore.getState().tabs.flatMap(allTabPanes).find((p) => p.id === paneId)!;
const openMenu = (tabId: string) => fireEvent.contextMenu(document.querySelector(`[data-tab-id="${tabId}"]`)!);
const menuItem = (label: string) => screen.queryByRole("button", { name: label });
const calls = (cmd: string) => h.log.filter((c) => c.cmd === cmd);
const killed = () => calls("kill_pty").map((c) => c.args.id as number);
const created = () => calls("create_pty").map((c) => ({ pty: c.result as number, cwd: c.args.cwd as string | null }));
const typed = () => calls("write_pty").map((c) => ({ pty: c.args.id as number, text: new TextDecoder().decode(new Uint8Array(c.args.data as number[])) }));
const at = (cmd: string, match: (args: Record<string, unknown>, result: unknown) => boolean) =>
  h.log.findIndex((c) => c.cmd === cmd && match(c.args, c.result));
/** A tab's layout and pane ids, without the PTYs. */
const layout = (t: Tab) => JSON.parse(JSON.stringify(t, (k, v) => (k === "ptyId" ? undefined : v)));
const pause = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

/** Start pane `paneId`'s terminal and shell, in `cwd`: the PTY id it got. */
async function shell(paneId: string, cwd: string | null = null): Promise<number> {
  await createSubTerminalInstance(paneId, useTabStore.getState().setPtyId, { cwd, size: { cols: 80, rows: 24 }, requestId: 0 });
  return paneOf(paneId).ptyId!;
}

/** The terminal of the pane whose first PTY was `pty`. */
const termOf = (pty: number) => h.terms[pty - 100];

const busy = (label: string, names = [label]) => ({ kind: "busy", label, names });

let panes: string[] = [];

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});

afterAll(() => {
  vi.unstubAllGlobals();
  stopIdlePolling();
});

beforeEach(() => {
  h.log.length = 0;
  h.terms.length = 0;
  h.state.next = 100;
  h.state.fg.clear();
  h.state.sessions.clear();
  h.state.cwd.clear();
  h.state.gone.clear();
  h.state.channels.clear();
  localStorage.clear();
  useAgentTrackerStore.setState({ sessions: [] });
  usePaneCwd.setState({ cwds: {}, projects: {}, attention: {} });
  panes = [];
});

afterEach(() => {
  cleanup();
  for (const id of panes) destroyInstance(id);
});

/** Put `tabs` in the store and start a shell in each of `shells` (pane id to folder), in order. */
async function setup(tabs: Tab[], shells: Array<[string, string | null]>): Promise<number[]> {
  useTabStore.setState({ tabs, activeTabId: tabs[0].id, closedTabs: [] });
  const ptys: number[] = [];
  for (const [paneId, cwd] of shells) {
    panes.push(paneId);
    ptys.push(await shell(paneId, cwd));
  }
  h.log.length = 0;
  return ptys;
}

function renderBar() {
  return render(<><TabBar /><Host /></>);
}

describe("RT1 restart terminals", () => {
  it("restart_in_place", async () => {
    const [a1, a2, b1] = await setup(
      [makeTab("a", split("a1", "a2")), makeTab("b", leaf("b1"))],
      [["a1", "/code/api"], ["a2", "/code/web"], ["b1", "/code/docs"]],
    );
    // a1 moved since it started; a2's shell exited (the backend dropped it),
    // and its last folder is the one the pane store last saw.
    h.state.cwd.set(a1, "/code/api/src");
    h.state.cwd.set(b1, "/code/docs");
    act(() => { h.state.channels.get(a2)!.onmessage!({ type: "exit" }); });
    h.state.gone.add(a2);
    usePaneCwd.setState({ cwds: { a1: "/code/api", a2: "/code/web/app", b1: "/code/docs" }, projects: {}, attention: {} });
    expect(termOf(a2).shown.join("")).toContain("[Process exited]");
    const before = layout(tab("a"));
    renderBar();

    openMenu("a");
    fireEvent.click(menuItem("Restart Terminal")!);

    await waitFor(() => expect(created()).toHaveLength(2));
    await waitFor(() => expect(paneOf("a2").ptyId).not.toBe(a2));
    expect(killed().sort()).toEqual([a1, a2]);
    const new1 = paneOf("a1").ptyId!;
    const new2 = paneOf("a2").ptyId!;
    expect(created()).toEqual(expect.arrayContaining([{ pty: new1, cwd: "/code/api/src" }, { pty: new2, cwd: "/code/web/app" }]));
    // Each old shell is ended before its pane's new one starts.
    expect(at("kill_pty", (a) => a.id === a1)).toBeLessThan(at("create_pty", (_, r) => r === new1));
    expect(at("kill_pty", (a) => a.id === a2)).toBeLessThan(at("create_pty", (_, r) => r === new2));
    // Same panes, same layout, the same terminal: its screen cleared.
    expect(layout(tab("a"))).toEqual(before);
    expect(termOf(a1).resets).toBe(1);
    expect(termOf(a2).resets).toBe(1);
    expect(termOf(a2).shown.join("")).not.toContain("[Process exited]");
    expect(h.terms).toHaveLength(3);
    // The new shell's output reaches the pane; the old one's late exit does not.
    act(() => {
      h.state.channels.get(new1)!.onmessage!({ type: "output", data: Array.from(new TextEncoder().encode("fresh$ ")) });
      h.state.channels.get(a1)!.onmessage!({ type: "exit" });
    });
    expect(termOf(a1).shown.join("")).toBe("fresh$ ");
    // The other tab is left alone, nothing is typed, and no confirm was asked.
    expect(paneOf("b1").ptyId).toBe(b1);
    expect(termOf(b1).resets).toBe(0);
    expect(typed()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
  });

  it("restart_sub_terminals", async () => {
    useTabStore.setState({ tabs: [makeTab("a", leaf("a1"))], activeTabId: "a", closedTabs: [] });
    const view = useTabStore.getState().addView("a", { name: "dev server", cwd: "/code/api", focus: false })!;
    const sub = tab("a").views[view].activePaneId;
    const [a1, s1] = await setup([tab("a")], [["a1", "/code/api"], [sub, "/code/api"]]);
    const before = layout(tab("a"));
    renderBar();

    openMenu("a");
    fireEvent.click(menuItem("Restart Terminal")!);

    await waitFor(() => expect(created()).toHaveLength(2));
    await waitFor(() => expect(paneOf(sub).ptyId).not.toBe(s1));
    expect(killed().sort()).toEqual([a1, s1]);
    expect(paneOf("a1").ptyId).not.toBe(a1);
    expect(layout(tab("a"))).toEqual(before);
    expect(tab("a").viewOrder).toEqual(["own", view]);
  });

  it("restart_all_terminals_only", async () => {
    const editor = makeTab("e", leaf("e1"), { type: "editor", editorFilePath: "/code/api/a.ts" });
    const browser = makeTab("w", leaf("w1"), { type: "browser", browserUrl: "http://localhost:3000" });
    const [a1, b1] = await setup(
      [makeTab("a", leaf("a1")), editor, makeTab("b", leaf("b1"), { type: "terminal" }), browser],
      [["a1", "/code/api"], ["b1", "/code/web"]],
    );
    renderBar();

    openMenu("e");
    fireEvent.click(menuItem("Restart All Terminals")!);

    await waitFor(() => expect(created()).toHaveLength(2));
    await waitFor(() => expect(paneOf("b1").ptyId).not.toBe(b1));
    expect(killed().sort()).toEqual([a1, b1]);
    expect(paneOf("a1").ptyId).not.toBe(a1);
    expect(tab("e")).toEqual(editor);
    expect(tab("w")).toEqual(browser);
    expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(["a", "e", "b", "w"]);
  });

  it("restart_confirm", async () => {
    const [a1, a2, b1] = await setup(
      [makeTab("a", split("a1", "a2")), makeTab("b", leaf("b1"))],
      [["a1", "/code/api"], ["a2", "/code/web"], ["b1", "/code/docs"]],
    );
    h.state.fg.set(a1, busy("claude", ["2.1.301", "claude"]));
    h.state.fg.set(a2, busy("npm", ["node", "npm"]));
    renderBar();

    // Busy panes: one confirm naming what runs, and nothing ends before it.
    openMenu("b");
    fireEvent.click(menuItem("Restart All Terminals")!);
    await waitFor(() => expect(screen.getByText("Restart 3 terminals?")).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByText("2 are running a program (claude, npm). Restarting ends them.")).toBeTruthy();
    expect(killed()).toEqual([]);
    expect(created()).toEqual([]);

    // Cancel ends nothing.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await pause(300);
    expect(screen.queryByText("Restart 3 terminals?")).toBeNull();
    expect(killed()).toEqual([]);
    expect(created()).toEqual([]);
    expect([paneOf("a1").ptyId, paneOf("a2").ptyId, paneOf("b1").ptyId]).toEqual([a1, a2, b1]);

    // Confirmed: then it restarts.
    openMenu("a");
    fireEvent.click(menuItem("Restart Terminal")!);
    await waitFor(() => expect(screen.getByText("Restart 2 terminals?")).toBeTruthy(), { timeout: 3000 });
    expect(killed()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    await waitFor(() => expect(killed().sort()).toEqual([a1, a2]));
    await waitFor(() => expect(created()).toHaveLength(2));
    expect(screen.queryByText("Restart 2 terminals?")).toBeNull();

    // Nothing running: no confirm.
    h.log.length = 0;
    openMenu("b");
    fireEvent.click(menuItem("Restart Terminal")!);
    await waitFor(() => expect(killed()).toEqual([b1]));
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
  });

  it("restart_confirm: one busy pane reads in the singular", async () => {
    const [a1] = await setup([makeTab("a", leaf("a1"))], [["a1", "/code/api"]]);
    h.state.fg.set(a1, busy("npm", ["node", "npm"]));
    renderBar();
    openMenu("a");
    fireEvent.click(menuItem("Restart Terminal")!);
    await waitFor(() => expect(screen.getByText("Restart 1 terminal?")).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByText("1 is running a program (npm). Restarting ends it.")).toBeTruthy();
  });

  it("claude_resumed", async () => {
    const [a1] = await setup([makeTab("a", leaf("a1"))], [["a1", "/code"]]);
    h.state.fg.set(a1, busy("claude", ["2.1.301", "claude"]));
    h.state.cwd.set(a1, "/code/api/src");
    h.state.sessions.set(a1, [{ id: UUID, cwd: "/code/api" }]);
    // Launched from the agent picker: the tracker still says it runs.
    useAgentTrackerStore.getState().startSession("a1", "Claude Code", "C", "claude");
    renderBar();

    openMenu("a");
    fireEvent.click(menuItem("Restart Terminal")!);
    await waitFor(() => expect(screen.getByText("Restart 1 terminal?")).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));

    await waitFor(() => expect(typed()).toHaveLength(1), { timeout: 3000 });
    const fresh = paneOf("a1").ptyId!;
    expect(fresh).not.toBe(a1);
    // In the session's folder, with --resume and Enter, into the new shell.
    expect(created()).toEqual([{ pty: fresh, cwd: "/code/api" }]);
    expect(typed()).toEqual([{ pty: fresh, text: `claude --resume ${UUID}\r` }]);
    // The sessions were read before the kill; it was typed once the line editor was up.
    expect(at("agent_pane_sessions", (a) => a.ptyId === a1)).toBeLessThan(at("kill_pty", (a) => a.id === a1));
    expect(at("pty_line_editor_ready", (a) => a.id === fresh)).toBeLessThan(at("write_pty", () => true));
    await pause(300);
    expect(typed()).toHaveLength(1);
  });

  it("claude_continue_fallback", async () => {
    const [a1, a2] = await setup([makeTab("a", split("a1", "a2"))], [["a1", "/code/api"], ["a2", "/code/web"]]);
    // a1: claude ran, no session known. a2: a session id that is no UUID.
    h.state.fg.set(a1, busy("claude", ["2.1.301", "claude"]));
    h.state.fg.set(a2, busy("claude", ["2.1.301", "claude"]));
    h.state.sessions.set(a2, [{ id: "x; rm -rf ~", cwd: "/code/web" }]);
    renderBar();

    openMenu("a");
    fireEvent.click(menuItem("Restart Terminal")!);
    await waitFor(() => expect(screen.getByText("Restart 2 terminals?")).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));

    await waitFor(() => expect(typed()).toHaveLength(2), { timeout: 3000 });
    const fresh = [paneOf("a1").ptyId, paneOf("a2").ptyId];
    expect(typed().sort((x, y) => x.pty - y.pty)).toEqual(
      fresh.map((pty) => ({ pty, text: "claude --continue\r" })).sort((x, y) => x.pty! - y.pty!),
    );
  });

  it("claude_continue_fallback: what is typed, from the sessions read", () => {
    expect(relaunchLine([{ id: UUID, cwd: null }], false)).toBe(`claude --resume ${UUID}`);
    expect(relaunchLine([{ id: UUID.toUpperCase(), cwd: null }], true)).toBe(`claude --resume ${UUID.toUpperCase()}`);
    expect(relaunchLine([], true)).toBe("claude --continue");
    for (const id of ["s", "", `${UUID} --dangerously-skip-permissions`, `${UUID}\n`, `-${UUID}`, "../x", "$(id)"]) {
      expect(relaunchLine([{ id, cwd: null }], false), id).toBe("claude --continue");
    }
    expect(relaunchLine([], false)).toBeNull();
  });

  it("others_not_relaunched", async () => {
    const [a1, a2] = await setup([makeTab("a", split("a1", "a2"))], [["a1", "/code/api"], ["a2", "/code/web"]]);
    h.state.fg.set(a1, busy("npm", ["node", "npm"]));
    h.state.fg.set(a2, busy("codex"));
    renderBar();

    openMenu("a");
    fireEvent.click(menuItem("Restart Terminal")!);
    await waitFor(() => expect(screen.getByText("Restart 2 terminals?")).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));

    await waitFor(() => expect(created()).toHaveLength(2));
    await waitFor(() => expect(paneOf("a2").ptyId).not.toBe(a2));
    expect(paneOf("a1").ptyId).not.toBe(a1);
    await pause(300);
    expect(typed()).toEqual([]);
  });

  it("close_all", async () => {
    const editor = makeTab("e", leaf("e1"), { type: "editor", editorFilePath: "/code/api/a.ts" });
    const [a1, b1] = await setup(
      [makeTab("a", leaf("a1")), editor, makeTab("b", leaf("b1"))],
      [["a1", "/code/api"], ["b1", "/code/web"]],
    );
    usePaneCwd.setState({ cwds: { a1: "/code/api", b1: "/code/web/app" }, projects: {}, attention: {} });
    h.state.fg.set(a1, busy("claude", ["2.1.301", "claude"]));
    renderBar();

    // Through the guarded close: one confirm, and Cancel keeps every tab.
    openMenu("b");
    fireEvent.click(menuItem("Close All")!);
    await waitFor(() => expect(screen.getByText("Active process running")).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByText(/Of these 3 tabs, 1 has a live session that will be terminated\. Close 3 tabs\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await pause(50);
    expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(["a", "e", "b"]);
    expect(killed()).toEqual([]);

    openMenu("b");
    fireEvent.click(menuItem("Close All")!);
    await waitFor(() => expect(screen.getByText("Active process running")).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Close Anyway" }));

    // One fresh terminal tab, in the folder of the tab the menu was opened on.
    const { tabs, activeTabId } = useTabStore.getState();
    expect(tabs).toHaveLength(1);
    expect(["a", "e", "b"]).not.toContain(tabs[0].id);
    expect(tabs[0].type ?? "terminal").toBe("terminal");
    expect(activeTabId).toBe(tabs[0].id);
    expect(allTabPanes(tabs[0]).map((p) => p.initialCwd)).toEqual(["/code/web/app"]);
    await waitFor(() => expect(killed().sort()).toEqual([a1, b1]));
  });

  it("close_all: with nothing running, no confirm", async () => {
    await setup([makeTab("a", leaf("a1")), makeTab("b", leaf("b1"))], [["a1", "/code/api"], ["b1", "/code/web"]]);
    usePaneCwd.setState({ cwds: { a1: "/code/api", b1: "/code/web" }, projects: {}, attention: {} });
    renderBar();
    openMenu("a");
    fireEvent.click(menuItem("Close All")!);
    await waitFor(() => expect(useTabStore.getState().tabs).toHaveLength(1));
    const [fresh] = useTabStore.getState().tabs;
    expect(["a", "b"]).not.toContain(fresh.id);
    expect(allTabPanes(fresh).map((p) => p.initialCwd)).toEqual(["/code/api"]);
    expect(screen.queryByRole("button", { name: "Close Anyway" })).toBeNull();
  });

  it("palette_commands", async () => {
    const [a1] = await setup([makeTab("a", leaf("a1")), makeTab("b", leaf("b1"))], [["a1", "/code/api"], ["b1", "/code/web"]]);
    const names = ["request-restart-tabs", "request-close-all"];
    const fromMenu: Array<[string, unknown]> = [];
    const fromPalette: Array<[string, unknown]> = [];
    const recorder = (into: Array<[string, unknown]>) => (e: Event) => { into.push([e.type, (e as CustomEvent).detail]); };
    const palette = () => <CommandPalette onClose={vi.fn()} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />;

    // Each palette command asks for exactly what its menu item, opened on the
    // active tab, asks for. Nothing runs them here (no guarded close mounted).
    for (const label of ["Restart Terminal", "Restart All Terminals", "Close All"]) {
      for (const [into, show] of [[fromMenu, () => { render(<TabBar />); openMenu("a"); fireEvent.click(menuItem(label)!); }], [fromPalette, () => { render(palette()); fireEvent.click(screen.getByText(label)); }]] as const) {
        const record = recorder(into);
        for (const n of names) window.addEventListener(n, record);
        try { show(); } finally { for (const n of names) window.removeEventListener(n, record); cleanup(); }
      }
    }
    expect(fromMenu).toEqual([
      ["request-restart-tabs", { tabIds: ["a"] }],
      ["request-restart-tabs", { tabIds: ["a", "b"] }],
      ["request-close-all", { tabId: "a" }],
    ]);
    expect(fromPalette).toEqual(fromMenu);
    expect(killed()).toEqual([]);

    // And the palette's Restart Terminal restarts the active tab's panes.
    render(<>{palette()}<Host /></>);
    fireEvent.click(screen.getByText("Restart Terminal"));
    await waitFor(() => expect(killed()).toEqual([a1]));
    await waitFor(() => expect(paneOf("a1").ptyId).not.toBe(a1));
  });
});
