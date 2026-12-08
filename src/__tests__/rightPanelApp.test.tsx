import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/**
 * Story CT7 through App itself: ⌘⇧E (useKeybindings), the Changes panel's
 * "Code trail" button (requestCodeTrail → App's handler), a file link (the
 * `open-preview` event → openPreviewForFile), and a zoomed pane. The rule's
 * unit tests are in src/lib/__tests__/rightPanel.test.ts.
 */

const h = vi.hoisted(() => ({ cwd: "/p/app" as string | null }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    if (command.startsWith("state_list_")) return [];
    switch (command) {
      case "check_command_exists": throw new Error("not installed");
      case "canonical_dir": return String(args.dir);
      case "project_root": return String(args.path);
      case "trail_open": return { own: { root: String(args.dir), name: "app", branch: "main" }, repos: [], skipped: [], overflow: [] };
      case "changes_status": return { root: String(args.dir ?? args.cwd ?? "/p/app"), name: "app", branch: "main", files: [] };
      case "changes_ignored": return [];
      case "watch_directory": return 1;
      default: return null;
    }
  }),
  Channel: class { onmessage: unknown = null; },
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/Users/me") }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("@monaco-editor/react", () => import("../components/editor/__tests__/monacoStub"));
vi.mock("../components/editor/monacoSetup", () => ({}));
vi.mock("../hooks/useTerminal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPtyCwd: vi.fn(async () => h.cwd),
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

Element.prototype.scrollIntoView = vi.fn();

import App from "../App";
import { useTabStore } from "../stores/tabStore";
import { useRightPanelStore, openExclusive, __resetTrailResolves } from "../lib/rightPanel";
import { usePreviewPopOut } from "../lib/previewPopOut";

const flush = () => new Promise((r) => setTimeout(r, 0));
const active = () => useTabStore.getState().tabs.find((t) => t.id === useTabStore.getState().activeTabId)!;
const panels = () => useRightPanelStore.getState();
const trailFrame = () => screen.queryByRole("complementary", { name: "Code trail" });

/** ⌘⇧E on macOS, Ctrl+Alt+Shift+E elsewhere: the platform rule shortcuts.ts uses. */
function pressToggleTrail() {
  const mac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  fireEvent.keyDown(window, mac
    ? { key: "E", code: "KeyE", metaKey: true, shiftKey: true }
    : { key: "E", code: "KeyE", ctrlKey: true, altKey: true, shiftKey: true });
}

async function mountApp() {
  useTabStore.getState().addTab();
  render(<App />);
  await act(flush);
  expect(active().type ?? "terminal").toBe("terminal");
}

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  h.cwd = "/p/app";
  __resetTrailResolves();
  useRightPanelStore.setState({ changes: false, preview: false, artifact: false, focusRequest: 0 });
  usePreviewPopOut.setState({ open: false, carriedLive: null });
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
});

describe("ct7_toggle_replaces_tab (App)", () => {
  it("ct7_toggle_replaces_tab: ⌘⇧E shows the trail, and ⌘⇧E again closes it", async () => {
    await mountApp();
    act(() => pressToggleTrail());
    expect(active().trailPanel).toBe("open");
    await waitFor(() => expect(active().trailFolder).toBe("/p/app"));
    expect(trailFrame()).toBeTruthy();
    act(() => pressToggleTrail());
    expect(active().trailPanel).toBe("closed");
    expect(trailFrame()).toBeNull();
  });

  it("ct7_toggle_replaces_tab: the Changes panel's \"Code trail\" button replaces Changes with the trail", async () => {
    await mountApp();
    act(() => openExclusive("changes"));
    const button = await screen.findByRole("button", { name: "Code trail" });
    act(() => fireEvent.click(button));
    expect(panels().changes).toBe(false);
    expect(active().trailPanel).toBe("open");
    await waitFor(() => expect(trailFrame()).toBeTruthy());
    expect(within(trailFrame()!).getByRole("button", { name: "Close Code trail" })).toBeTruthy();
  });

  it("ct7_toggle_replaces_tab: with a pane zoomed, ⌘⇧E unzooms and shows the trail (owner 2026-12-03)", async () => {
    await mountApp();
    act(() => { window.dispatchEvent(new CustomEvent("toggle-zoom-pane")); });
    act(() => openExclusive("changes"));
    act(() => pressToggleTrail());
    expect(active().trailPanel).toBe("open");
    expect(panels().changes).toBe(false);
    await waitFor(() => expect(trailFrame()).toBeTruthy());
  });

  it("ct7_toggle_replaces_tab: with a pane zoomed, the palette's toggle unzooms and shows the trail too", async () => {
    await mountApp();
    act(() => { window.dispatchEvent(new CustomEvent("toggle-zoom-pane")); });
    expect(trailFrame()).toBeNull();
    act(() => { window.dispatchEvent(new CustomEvent("open-code-trail")); });
    expect(active().trailPanel).toBe("open");
    await waitFor(() => expect(trailFrame()).toBeTruthy());
    // Unzoomed now: the same key closes it, as on screen.
    act(() => pressToggleTrail());
    expect(active().trailPanel).toBe("closed");
  });
});

describe("ct7_one_panel_at_a_time (App)", () => {
  it("ct7_one_panel_at_a_time: a file link (the open-preview event) with Preview closed pops out over Changes, which stays (story PO1)", async () => {
    await mountApp();
    act(() => openExclusive("changes"));
    expect(panels().changes).toBe(true);
    act(() => { window.dispatchEvent(new CustomEvent("open-preview", { detail: { path: "/p/app/a.ts" } })); });
    expect(panels().changes).toBe(true);
    expect(panels().preview).toBe(false);
    expect(usePreviewPopOut.getState().open).toBe(true);
    expect(panels().focusRequest).toBe(0);
    expect(trailFrame()).toBeNull();
  });
});
