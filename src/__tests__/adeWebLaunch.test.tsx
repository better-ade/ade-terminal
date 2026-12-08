import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

/**
 * Story AW1 through App itself: at launch, after the saved tabs are restored,
 * App opens the "ade web" tab, unless one was restored. The rule's own cases
 * are in src/lib/__tests__/adeWeb.test.ts.
 */

const h = vi.hoisted(() => ({
  /** The tab names in the store when runInNewTab was called. */
  tabsAtCall: [] as string[][],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    if (command.startsWith("state_list_")) return [];
    if (command === "check_command_exists") {
      if (args.command === "ade") return "/Users/me/.local/bin/ade";
      throw new Error("not installed");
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
  ...(await importOriginal<object>()),
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  stopIdlePolling: vi.fn(),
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
vi.mock("../lib/terminalCommands", async (importOriginal) => {
  const { useTabStore } = await import("../stores/tabStore");
  return {
    ...(await importOriginal<typeof import("../lib/terminalCommands")>()),
    runInNewTab: vi.fn((name: string, cwd: string | undefined) => {
      h.tabsAtCall.push(useTabStore.getState().tabs.map((t) => t.name));
      useTabStore.getState().addTab(name, cwd);
      return Promise.resolve(true);
    }),
  };
});

Element.prototype.scrollIntoView = vi.fn();

import App from "../App";
import { runInNewTab } from "../lib/terminalCommands";
import { ADE_WEB_COMMAND } from "../lib/adeWeb";
import { useTabStore } from "../stores/tabStore";
import { useSettingsStore } from "../stores/settingsStore";

const flush = () => new Promise((r) => setTimeout(r, 0));
const savedTab = (id: string, name: string) => ({
  id, name, type: "terminal", activePaneId: `p-${id}`, root: { type: "pane", pane: { id: `p-${id}` } },
});
function savedSession(...names: string[]) {
  localStorage.setItem("ade-session", JSON.stringify({ tabs: names.map((n, i) => savedTab(`t${i}`, n)), activeTabId: "t0" }));
}

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  h.tabsAtCall = [];
  vi.mocked(runInNewTab).mockClear();
  useSettingsStore.setState({ startAdeWeb: true });
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  useTabStore.getState().addTab();
});

describe("aw1_starts_tab (App)", () => {
  it("aw1_starts_tab: App's launch opens one 'ade web' tab in home, after the saved tabs are restored", async () => {
    savedSession("shell", "server");
    render(<App />);
    await waitFor(() => expect(runInNewTab).toHaveBeenCalled());
    await act(async () => { for (let i = 0; i < 5; i++) await flush(); });
    expect(vi.mocked(runInNewTab).mock.calls).toEqual([["ade web", "/Users/me", ADE_WEB_COMMAND]]);
    expect(h.tabsAtCall).toEqual([["shell", "server"]]);
    expect(useTabStore.getState().tabs.filter((t) => t.name === "ade web")).toHaveLength(1);
  });
});

describe("aw1_no_second_tab (App)", () => {
  it("aw1_no_second_tab: a restored 'ade web' tab means App opens none", async () => {
    savedSession("shell", "ade web");
    render(<App />);
    await act(async () => { for (let i = 0; i < 10; i++) await flush(); });
    expect(useTabStore.getState().tabs.map((t) => t.name)).toEqual(["shell", "ade web"]);
    expect(runInNewTab).not.toHaveBeenCalled();
  });
});

describe("aw1_off_or_missing (App)", () => {
  it("aw1_off_or_missing: with the setting off, App's launch opens none", async () => {
    useSettingsStore.setState({ startAdeWeb: false });
    savedSession("shell");
    render(<App />);
    await act(async () => { for (let i = 0; i < 10; i++) await flush(); });
    expect(runInNewTab).not.toHaveBeenCalled();
  });
});
