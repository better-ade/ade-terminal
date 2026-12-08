import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

/**
 * Story AW1 through App itself: at launch, after the saved tabs are restored,
 * App opens the marked "ade web" tab behind the active one and ade web is
 * typed into its shell. The rule's own cases are in
 * src/lib/__tests__/adeWeb.test.ts.
 */

const h = vi.hoisted(() => ({
  /** What was typed into each PTY. */
  writes: [] as { id: number; text: string }[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    if (command.startsWith("state_list_")) return [];
    if (command === "check_command_exists") {
      if (args.command === "ade") return "/Users/me/.local/bin/ade";
      throw new Error("not installed");
    }
    if (command === "write_pty") {
      h.writes.push({ id: Number(args.id), text: new TextDecoder().decode(new Uint8Array(args.data as number[])) });
    }
    return null;
  }),
  Channel: class { onmessage: unknown = null; },
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/Users/me") }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../hooks/useTerminal", async (importOriginal) => ({
  // Loaded before the real module loads it: a module first loaded through
  // importOriginal gets the real useTerminal from its own later import().
  ...(await import("../lib/terminalCommands").then(() => ({}))),
  ...(await importOriginal<object>()),
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  stopIdlePolling: vi.fn(),
  // The tab opened behind is never mounted here: its shell gets PTY 77.
  createBehindInstance: vi.fn(async (paneId: string, setPtyId: (paneId: string, ptyId: number) => void) => {
    setPtyId(paneId, 77);
    return {};
  }),
}));
vi.mock("../components/PaneContainer", () => ({ default: () => null }));
vi.mock("../components/TerminalPane", () => ({ default: () => null }));
vi.mock("../components/Scratchpad", () => ({ default: () => null }));
vi.mock("../components/Tour", () => ({ default: () => null }));
vi.mock("../lib/terminalOpen", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalOpen: () => () => {},
}));
vi.mock("../stores/agentStatusStore", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  watchAgentStatus: () => () => {},
}));
Element.prototype.scrollIntoView = vi.fn();

import App from "../App";
import { ADE_WEB_COMMAND } from "../lib/adeWeb";
import { useTabStore, saveSession, ownView } from "../stores/tabStore";
import { useSettingsStore } from "../stores/settingsStore";

const flush = () => new Promise((r) => setTimeout(r, 0));
const savedTab = (id: string, name: string) => ({
  id, name, type: "terminal", activePaneId: `p-${id}`, root: { type: "pane", pane: { id: `p-${id}` } },
});
function savedSession(names: string[], active = "t0") {
  localStorage.setItem("ade-session", JSON.stringify({ tabs: names.map((n, i) => savedTab(`t${i}`, n)), activeTabId: active }));
}
const TYPED = [{ id: 77, text: `${ADE_WEB_COMMAND}\r` }];

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  h.writes = [];
  useSettingsStore.setState({ startAdeWeb: true });
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  useTabStore.getState().addTab();
});

describe("aw1_starts_tab (App)", () => {
  it("aw1_starts_tab: App's launch opens one 'ade web' tab in home, after the saved tabs are restored", async () => {
    savedSession(["shell", "server"]);
    render(<App />);
    await waitFor(() => expect(h.writes).toEqual(TYPED));
    // After the restored tabs, marked, in home; the exact call is in adeWeb.test.ts.
    const { tabs } = useTabStore.getState();
    expect(tabs.map((t) => [t.name, !!t.adeWeb])).toEqual([["shell", false], ["server", false], ["ade web", true]]);
    expect(ownView(tabs[2]).root).toMatchObject({ type: "pane", pane: { initialCwd: "/Users/me" } });
  });
});

describe("aw1_fresh_each_launch (App)", () => {
  it("aw1_fresh_each_launch: a restored tab named 'ade web' is the user's own; App opens its own and saves only the user's", async () => {
    savedSession(["shell", "ade web"]);
    render(<App />);
    await waitFor(() => expect(h.writes).toEqual(TYPED));
    expect(useTabStore.getState().tabs.map((t) => [t.name, !!t.adeWeb])).toEqual([["shell", false], ["ade web", false], ["ade web", true]]);
    await act(async () => { await saveSession(); });
    expect(JSON.parse(localStorage.getItem("ade-session")!).tabs.map((t: { name: string }) => t.name)).toEqual(["shell", "ade web"]);
  });
});

describe("aw1_keeps_focus (App)", () => {
  it("aw1_keeps_focus: the tab active after the restore stays active; the ade web tab is last", async () => {
    savedSession(["shell", "server", "logs"], "t1");
    render(<App />);
    const restored = useTabStore.getState().activeTabId;
    expect(useTabStore.getState().tabs.find((t) => t.id === restored)?.name).toBe("server");
    await waitFor(() => expect(h.writes).toEqual(TYPED));
    const { tabs, activeTabId } = useTabStore.getState();
    expect(activeTabId).toBe(restored);
    expect(tabs.map((t) => t.name)).toEqual(["shell", "server", "logs", "ade web"]);
    expect(tabs[3].adeWeb).toBe(true);
  });
});

describe("aw1_off_or_missing (App)", () => {
  it("aw1_off_or_missing: with the setting off, App's launch opens none", async () => {
    useSettingsStore.setState({ startAdeWeb: false });
    savedSession(["shell"]);
    render(<App />);
    await act(async () => { for (let i = 0; i < 10; i++) await flush(); });
    expect(useTabStore.getState().tabs.map((t) => t.name)).toEqual(["shell"]);
    expect(h.writes).toEqual([]);
  });
});
