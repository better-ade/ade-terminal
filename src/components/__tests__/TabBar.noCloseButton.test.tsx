import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class { onmessage: unknown = null; } }));
vi.mock("../../hooks/useTerminal", () => ({
  isPaneActive: () => false,
  focusActiveTerminal: vi.fn(() => true),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  refreshAllTerminals: vi.fn(),
  getPtyCwd: vi.fn(async () => null),
}));
Element.prototype.scrollIntoView = vi.fn();

import TabBar from "../TabBar";
import { useKeybindings } from "../../hooks/useKeybindings";
import { IS_MAC } from "../../lib/shortcuts";
import { useTabStore, ownViewOnly, type Tab, type PaneNode } from "../../stores/tabStore";

const leaf = (id: string): PaneNode => ({ type: "pane", pane: { id, ptyId: 1 } });
const makeTab = (id: string, paneId: string): Tab => ({ id, name: id, ...ownViewOnly(leaf(paneId), paneId) });
const openMenu = (tabId: string) => fireEvent.contextMenu(document.querySelector(`[data-tab-id="${tabId}"]`)!);
const item = (label: string) => screen.getByRole("button", { name: label });

const seen: { single: unknown[]; many: unknown[] } = { single: [], many: [] };
const onOne = (e: Event) => seen.single.push((e as CustomEvent).detail);
const onMany = (e: Event) => seen.many.push((e as CustomEvent).detail);

beforeEach(() => {
  seen.single = [];
  seen.many = [];
  window.addEventListener("request-close-tab", onOne);
  window.addEventListener("request-close-tabs", onMany);
  useTabStore.setState({ tabs: [makeTab("a", "a1"), makeTab("b", "b1"), makeTab("c", "c1")], activeTabId: "b", closedTabs: [] });
});
afterEach(() => {
  cleanup();
  window.removeEventListener("request-close-tab", onOne);
  window.removeEventListener("request-close-tabs", onMany);
});

describe("TB1 no close button on tabs", () => {
  it("tb_no_close_button: no tab renders a close button, with one tab or many", () => {
    const { unmount } = render(<TabBar />);
    for (const t of ["a", "b", "c"]) {
      const el = document.querySelector(`[data-tab-id="${t}"]`)!;
      fireEvent.mouseEnter(el);
      expect(el.querySelector("button")).toBeNull();
      expect(el.textContent).not.toContain("×");
    }
    unmount();
    useTabStore.setState({ tabs: [makeTab("a", "a1")], activeTabId: "a" });
    render(<TabBar />);
    const only = document.querySelector(`[data-tab-id="a"]`)!;
    expect(only.querySelector("button")).toBeNull();
    expect(only.textContent).not.toContain("×");
  });

  it("tb_shortcut_closes: the close shortcut dispatches the guarded close for the active tab", () => {
    const requestCloseTab = vi.fn();
    const noop = () => {};
    const actions = {
      toggleScratchpad: noop, closeScratchpad: noop, sendScratchpad: noop, copyScratchpad: noop,
      saveNoteScratchpad: noop, sendEnterToTerminal: noop, toggleCommandPalette: noop, toggleAgentPicker: noop,
      togglePreview: noop, toggleChanges: noop, toggleCodeTrail: noop, toggleFleet: noop, toggleFileBrowser: noop,
      toggleContracts: noop, toggleTokens: noop, toggleIntegrations: noop, toggleShortcuts: noop, toggleTabSwitcher: noop,
      requestCloseTab, requestClosePane: vi.fn(), requestCloseView: vi.fn(), isScratchpadOpen: false,
    };
    function Host() {
      useKeybindings(actions);
      return null;
    }
    render(<Host />);
    if (IS_MAC) fireEvent.keyDown(window, { code: "KeyW", key: "w", metaKey: true });
    else fireEvent.keyDown(window, { code: "KeyW", key: "W", ctrlKey: true, shiftKey: true });
    expect(requestCloseTab).toHaveBeenCalledWith("b");
  });

  it("tb_menu_closes: Close, Close Others and Close Tabs to the Right dispatch the guarded close", () => {
    render(<TabBar />);
    openMenu("b");
    fireEvent.click(item("Close"));
    expect(seen.single).toEqual([{ tabId: "b" }]);

    openMenu("b");
    fireEvent.click(item("Close Others"));
    expect(seen.many).toEqual([{ tabIds: ["a", "c"] }]);

    openMenu("b");
    fireEvent.click(item("Close Tabs to the Right"));
    expect(seen.many[1]).toEqual({ tabIds: ["c"] });
  });
});
