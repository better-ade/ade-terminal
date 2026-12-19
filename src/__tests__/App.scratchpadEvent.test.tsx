import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * Story TB1: the tab bar's Scratch pad button dispatches `toggle-scratchpad`;
 * App listens for it and runs its own toggleScratchpad. Mounts App with the
 * real Scratchpad, as th1_opens_where_it_was does (ScratchpadPopOut.test.tsx).
 */

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd.startsWith("state_list_")) return [];
    switch (cmd) {
      case "check_command_exists": throw new Error("not installed");
      case "canonical_dir": return String(args.dir);
      case "project_root": return String(args.path);
      case "changes_status": return { root: "/p/app", name: "app", branch: "main", files: [] };
      case "changes_ignored": return [];
      case "watch_directory": return 1;
      default: return null;
    }
  }),
  Channel: class { onmessage: unknown = null; },
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn(async () => () => {}) }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readImage: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/Users/me") }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../hooks/useTerminal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isPaneActive: () => false,
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  focusActiveTerminal: () => false,
  destroyInstance: vi.fn(),
  stopIdlePolling: vi.fn(),
}));
vi.mock("../components/PaneContainer", () => ({ default: () => null }));
vi.mock("../components/TerminalPane", () => ({ default: () => null }));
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
import { useTabStore } from "../stores/tabStore";
import { WELCOME_DONE_KEY } from "../lib/welcome";

const flush = () => new Promise((r) => setTimeout(r, 0));
const pads = () => document.querySelectorAll("[data-scratchpad]");

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(WELCOME_DONE_KEY, "true");
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  useTabStore.getState().addTab();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("app_listens_for_toggle_scratchpad", () => {
  it("app_listens_for_toggle_scratchpad: the event opens a closed pad; unmount removes the listener", async () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<App />);
    await act(flush);
    await waitFor(() => expect(pads()).toHaveLength(1));

    // Close the pad with its own button, then the event opens it again.
    fireEvent.click(screen.getByRole("button", { name: "Close scratchpad" }));
    expect(pads()).toHaveLength(0);
    act(() => { window.dispatchEvent(new CustomEvent("toggle-scratchpad")); });
    await waitFor(() => expect(pads()).toHaveLength(1));

    // Every toggle-scratchpad listener App added is removed on unmount.
    const added = add.mock.calls.filter(([name]) => name === "toggle-scratchpad").map(([, fn]) => fn);
    expect(added.length).toBeGreaterThan(0);
    unmount();
    const removed = remove.mock.calls.filter(([name]) => name === "toggle-scratchpad").map(([, fn]) => fn);
    for (const fn of added) expect(removed).toContain(fn);
  });
});
