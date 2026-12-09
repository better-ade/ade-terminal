import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";

/**
 * Story DT1 in useTerminal: a pane opened on a saved connection asks
 * create_pty for that connection, a plain pane for none, and Restart terminals
 * reconnects the same connection rather than giving the pane a shell. The real
 * useTerminal, with xterm and the backend faked.
 */

const h = vi.hoisted(() => {
  /** Every invoke, in order. create_pty answers with the next PTY id. */
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  let next = 40;
  /**
   * Story DT1b: create_pty waits for `wait`, when set, before it answers.
   * Story DT1c: reattach_pty waits for `reattach`, when set.
   */
  const gate: { wait: Promise<void> | null; reattach: Promise<void> | null } = { wait: null, reattach: null };
  const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === "create_pty") {
      const id = next++;
      return gate.wait ? gate.wait.then(() => id) : Promise.resolve(id);
    }
    if (cmd === "reattach_pty" && gate.reattach) return gate.reattach.then(() => null);
    if (cmd === "get_pty_cwd") return Promise.resolve("/code/shop");
    return Promise.resolve(null as unknown);
  });
  /** What each terminal registered its file links with, in order (story DT1b). */
  const fileLinks: Array<{ enabled?: () => boolean }> = [];

  class FakeTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    element: HTMLElement | undefined = undefined;
    buffer = { active: { length: 0, getLine: () => undefined } };
    constructor(options: Record<string, unknown>) {
      this.options = { scrollSensitivity: 1, ...options };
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
    write() {}
    writeln() {}
    reset() {}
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
    proposeDimensions() { return { cols: 120, rows: 40 }; }
    fit() {}
  }

  return { calls, gate, invoke, fileLinks, FakeTerminal, Addon };
});

vi.mock("@xterm/xterm", () => ({ Terminal: h.FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: h.Addon }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: h.Addon }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: h.Addon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: h.Addon }));
vi.mock("@xterm/addon-image", () => ({ ImageAddon: h.Addon }));
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: h.Addon }));
vi.mock("../../lib/terminalFileLinks", () => ({
  registerFileLinks: (_term: unknown, _getCwd: unknown, _open: unknown, enabled?: () => boolean) => { h.fileLinks.push({ enabled }); },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke, Channel: class { onmessage: unknown = null; } }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.0.0" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));
/** Story DT1c: the windows detachTabToWindow opens, with the URL each is given. */
const windows = vi.hoisted(() => [] as string[]);
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: class {
    constructor(_label: string, opts: { url: string }) { windows.push(opts.url); }
    once() {}
  },
}));

import { useTerminal, destroyInstance, getPtyCwd, restartInstance, stopIdlePolling } from "../useTerminal";
import { isConnectionPty, writePty, ConnectionPaneError } from "../../lib/terminalCommands";
import { detachTabToWindow, tabFromDetached, type SerializedTab } from "../../lib/detachWindow";
import { useSettingsStore } from "../../stores/settingsStore";
import { useTabStore, allTabPanes, ownViewOnly, type Tab } from "../../stores/tabStore";

function Pane({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useTerminal(id, ref);
  return <div ref={ref} />;
}

let frames: FrameRequestCallback[] = [];

/** Let pending work run: microtasks, then queued frames, repeatedly. */
async function settle() {
  for (let i = 0; i < 10; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => { for (const cb of frames.splice(0)) cb(0); });
  }
}

const sizes: Record<string, PropertyDescriptor | undefined> = {};

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
  for (const key of ["offsetWidth", "offsetHeight"]) {
    sizes[key] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => 600 });
  }
});

afterAll(() => {
  vi.unstubAllGlobals();
  for (const [key, desc] of Object.entries(sizes)) if (desc) Object.defineProperty(HTMLElement.prototype, key, desc);
  stopIdlePolling();
});

beforeEach(() => {
  useSettingsStore.setState({ gpuRendering: false, showBanner: false });
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
});

afterEach(async () => {
  cleanup();
  await settle();
  for (const t of useTabStore.getState().tabs) for (const p of allTabPanes(t)) destroyInstance(p.id);
  h.calls.length = 0;
  h.fileLinks.length = 0;
  h.gate.wait = null;
  h.gate.reattach = null;
  windows.length = 0;
  frames = [];
});

const createPtyCalls = () => h.calls.filter(([c]) => c === "create_pty").map(([, args]) => args);
const firstPane = (tabId: string) => allTabPanes(useTabStore.getState().tabs.find((t) => t.id === tabId)!)[0].id;

describe("dt1_connect_reachable", () => {
  it("dt1_connect_reachable: a connection's pane asks create_pty for it; a plain tab's asks for none", async () => {
    const conn = useTabStore.getState().addTab("web1", undefined, { connection: "c-0123456789abcdef" });
    render(<Pane id={firstPane(conn)} />);
    await settle();
    const plain = useTabStore.getState().addTab("shell", "/code/shop");
    render(<Pane id={firstPane(plain)} />);
    await settle();
    expect(createPtyCalls()).toEqual([
      expect.objectContaining({ connection: "c-0123456789abcdef", cwd: null }),
      expect.objectContaining({ connection: null, cwd: "/code/shop" }),
    ]);
  });

  it("dt1_connect_reachable: restarting a connection's pane reconnects the same connection", async () => {
    const conn = useTabStore.getState().addTab("web1", undefined, { connection: "ssh-config:web1" });
    const paneId = firstPane(conn);
    render(<Pane id={paneId} />);
    await settle();
    const plain = useTabStore.getState().addTab("shell", "/code/shop");
    render(<Pane id={firstPane(plain)} />);
    await settle();
    h.calls.length = 0;

    const setPtyId = useTabStore.getState().setPtyId;
    let restarted: number | null = null;
    await act(async () => { restarted = await restartInstance(paneId, null, setPtyId); });
    expect(restarted).not.toBeNull();
    await act(async () => { await restartInstance(firstPane(plain), "/code/shop", setPtyId); });
    expect(createPtyCalls()).toEqual([
      expect.objectContaining({ connection: "ssh-config:web1" }),
      expect.objectContaining({ connection: null, cwd: "/code/shop" }),
    ]);
  });
});

describe("story DT1b: a connection tab is the user's alone", () => {
  const paneOf = (tabId: string) => allTabPanes(useTabStore.getState().tabs.find((t) => t.id === tabId)!)[0];
  /** Deliver PTY event `event` on the channel create_pty call `n` was given. */
  const send = (n: number, event: { type: string }) =>
    (createPtyCalls()[n]!.onEvent as { onmessage: (e: unknown) => void }).onmessage(event);

  it("dt1b_no_folder_in_a_connection", async () => {
    const conn = useTabStore.getState().addTab("web1", undefined, { connection: "ssh-config:web1" });
    render(<Pane id={firstPane(conn)} />);
    await settle();
    const plain = useTabStore.getState().addTab("shell", "/code/shop");
    render(<Pane id={firstPane(plain)} />);
    await settle();
    h.calls.length = 0;

    expect(await getPtyCwd(firstPane(conn))).toBeNull();
    expect(h.calls.filter(([c]) => c === "get_pty_cwd")).toEqual([]);

    // A local pane, as today.
    expect(await getPtyCwd(firstPane(plain))).toBe("/code/shop");
    expect(h.calls.filter(([c]) => c === "get_pty_cwd")).toEqual([["get_pty_cwd", { id: paneOf(plain).ptyId }]]);
  });

  it("dt1b_no_file_links_in_a_connection: a connection's terminal registers its file links off; a plain one's on", async () => {
    const conn = useTabStore.getState().addTab("web1", undefined, { connection: "ssh-config:web1" });
    render(<Pane id={firstPane(conn)} />);
    await settle();
    const plain = useTabStore.getState().addTab("shell", "/code/shop");
    render(<Pane id={firstPane(plain)} />);
    await settle();
    expect(h.fileLinks).toHaveLength(2);
    expect(h.fileLinks[0].enabled?.()).toBe(false);
    expect(h.fileLinks[1].enabled?.()).toBe(true);
  });

  it("dt1b_mark_follows_the_pty", async () => {
    const setPtyId = useTabStore.getState().setPtyId;

    // Starting a connection's pane marks its PTY; a plain pane's is never marked.
    const conn = useTabStore.getState().addTab("web1", undefined, { connection: "ssh-config:web1" });
    const connPane = firstPane(conn);
    render(<Pane id={connPane} />);
    await settle();
    const plain = useTabStore.getState().addTab("shell", "/code/shop");
    const plainPane = firstPane(plain);
    render(<Pane id={plainPane} />);
    await settle();
    const first = paneOf(conn).ptyId!;
    const local = paneOf(plain).ptyId!;
    expect(first).not.toBeNull();
    expect(isConnectionPty(first)).toBe(true);
    expect(isConnectionPty(local)).toBe(false);

    // Restarting it: the new PTY marked, the old one cleared. A plain pane's
    // restart marks nothing.
    let second: number | null = null;
    await act(async () => { second = await restartInstance(connPane, null, setPtyId); });
    expect(second).not.toBeNull();
    expect(isConnectionPty(second!)).toBe(true);
    expect(isConnectionPty(first)).toBe(false);
    let localAgain: number | null = null;
    await act(async () => { localAgain = await restartInstance(plainPane, "/code/shop", setPtyId); });
    expect(isConnectionPty(localAgain!)).toBe(false);

    // Its exit clears the mark.
    const restartCall = createPtyCalls().length - 2; // the connection's restart, before the plain one's
    act(() => send(restartCall, { type: "exit" }));
    expect(isConnectionPty(second!)).toBe(false);

    // Restarted again, then destroyed: destroying clears the mark.
    let third: number | null = null;
    await act(async () => { third = await restartInstance(connPane, null, setPtyId); });
    expect(isConnectionPty(third!)).toBe(true);
    act(() => destroyInstance(connPane));
    await settle();
    expect(isConnectionPty(third!)).toBe(false);
    expect(h.calls.filter(([c]) => c === "kill_pty").map(([, a]) => a?.id)).toContain(third);
  });

  it("dt1b_mark_follows_the_pty: a client that exits before create_pty answers leaves no mark", async () => {
    let open!: () => void;
    h.gate.wait = new Promise<void>((r) => { open = r; });
    const conn = useTabStore.getState().addTab("web1", undefined, { connection: "ssh-config:web1" });
    render(<Pane id={firstPane(conn)} />);
    await settle();
    expect(createPtyCalls()).toHaveLength(1);
    act(() => send(0, { type: "exit" }));
    await act(async () => { open(); });
    await settle();
    const id = paneOf(conn).ptyId!;
    expect(id).not.toBeNull();
    expect(isConnectionPty(id)).toBe(false);
  });
});

/**
 * Story DT1c: a connection's tab moved to its own window keeps its connection
 * and all three DT1b guards there. The PTY ids are ones this window never
 * started, as for a tab the main window moved here: this window's own marks
 * start empty.
 */
describe("dt1c_reattach_keeps_connection", () => {
  const leafTab = (id: string, paneId: string, ptyId: number, connection?: string): Tab =>
    ({ id, name: id, ...ownViewOnly({ type: "pane", pane: { id: paneId, ptyId, ...(connection ? { connection } : {}) } }, paneId) });
  const reattachCalls = () => h.calls.filter(([c]) => c === "reattach_pty").map(([, args]) => args!);

  /** Moves tab `tabId` from the "main window" as the app does; returns what the new window is given. */
  async function moveToNewWindow(tabId: string): Promise<SerializedTab> {
    await detachTabToWindow(tabId);
    // The main window disposes its terminals for the tab a moment later. It is
    // another window in the app; here it shares the module, so let it finish.
    await settle();
    const url = windows[windows.length - 1];
    return JSON.parse(decodeURIComponent(url.replace("index.html?detached=", ""))) as SerializedTab;
  }

  /** The detached window: its store holds the moved tab (as DetachedApp seeds it) and its pane mounts. */
  async function openInDetachedWindow(serialized: SerializedTab) {
    const tab = tabFromDetached(serialized);
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id, closedTabs: [] });
    render(<Pane id={allTabPanes(tab)[0].id} />);
    await settle();
  }

  it("dt1c_reattach_keeps_connection: the moved pane keeps its connection and every DT1b guard; its exit clears the mark", async () => {
    useTabStore.setState({ tabs: [leafTab("keep", "k1", 69), leafTab("web1", "w1", 70, "ssh-config:web1")], activeTabId: "web1", closedTabs: [] });
    const sent = await moveToNewWindow("web1");
    expect(sent.root).toEqual({ type: "pane", pane: expect.objectContaining({ id: "w1", ptyId: 70, connection: "ssh-config:web1" }) });
    expect(isConnectionPty(70)).toBe(false);

    // Marked while reattach_pty is still on its way: an app write in that gap is refused too.
    let attached!: () => void;
    h.gate.reattach = new Promise<void>((r) => { attached = r; });
    await openInDetachedWindow(sent);
    expect(reattachCalls()).toEqual([expect.objectContaining({ id: 70 })]);
    expect(createPtyCalls()).toEqual([]);
    expect(isConnectionPty(70)).toBe(true);
    await act(async () => { attached(); });
    await settle();
    expect(isConnectionPty(70)).toBe(true);

    // Guard 1: app writes are refused, and nothing is written.
    await expect(writePty(70, "ls\r")).rejects.toBeInstanceOf(ConnectionPaneError);
    expect(h.calls.filter(([c]) => c === "write_pty")).toEqual([]);
    // Guard 2: its file links are off.
    expect(h.fileLinks[h.fileLinks.length - 1].enabled?.()).toBe(false);
    // Guard 3: no local folder, and the backend is not asked.
    expect(await getPtyCwd("w1")).toBeNull();
    expect(h.calls.filter(([c]) => c === "get_pty_cwd")).toEqual([]);

    // Its exit clears the mark.
    act(() => (reattachCalls()[0].onEvent as { onmessage: (e: unknown) => void }).onmessage({ type: "exit" }));
    expect(isConnectionPty(70)).toBe(false);

    // Restart terminals there reconnects the same connection, marked.
    let restarted: number | null = null;
    await act(async () => { restarted = await restartInstance("w1", null, useTabStore.getState().setPtyId); });
    expect(createPtyCalls()).toEqual([expect.objectContaining({ connection: "ssh-config:web1" })]);
    expect(isConnectionPty(restarted!)).toBe(true);
  });

  it("dt1c_reattach_keeps_connection: a moved plain pane gets none of the guards, as before", async () => {
    useTabStore.setState({ tabs: [leafTab("keep", "k1", 69), leafTab("shell", "p1", 71)], activeTabId: "shell", closedTabs: [] });
    const sent = await moveToNewWindow("shell");
    expect(sent.root).toEqual({ type: "pane", pane: { id: "p1", ptyId: 71 } });
    await openInDetachedWindow(sent);
    expect(reattachCalls()).toEqual([expect.objectContaining({ id: 71 })]);
    expect(isConnectionPty(71)).toBe(false);
    await writePty(71, "ls\r");
    expect(h.calls.filter(([c]) => c === "write_pty").map(([, a]) => a?.id)).toEqual([71]);
    expect(h.fileLinks[h.fileLinks.length - 1].enabled?.()).toBe(true);
    expect(await getPtyCwd("p1")).toBe("/code/shop");
    await act(async () => { await restartInstance("p1", "/code/shop", useTabStore.getState().setPtyId); });
    expect(createPtyCalls()).toEqual([expect.objectContaining({ connection: null, cwd: "/code/shop" })]);
  });
});
