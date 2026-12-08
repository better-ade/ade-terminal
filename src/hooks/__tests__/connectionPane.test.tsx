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
  const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === "create_pty") return Promise.resolve(next++);
    return Promise.resolve(null as unknown);
  });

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

  return { calls, invoke, FakeTerminal, Addon };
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

import { useTerminal, destroyInstance, restartInstance, stopIdlePolling } from "../useTerminal";
import { useSettingsStore } from "../../stores/settingsStore";
import { useTabStore, allTabPanes } from "../../stores/tabStore";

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
