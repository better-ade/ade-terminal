import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

/**
 * Story MT1: a tab an agent was started in shows the ADE mascot in the
 * chevron's place. The marking itself is tested in
 * lib/__tests__/rightPanel.test.ts.
 */

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class { onmessage: unknown = null; } }));
vi.mock("../../hooks/useTerminal", () => ({
  isPaneActive: () => false,
  focusActiveTerminal: vi.fn(() => true),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  refreshAllTerminals: vi.fn(),
  getPtyCwd: vi.fn(async () => null),
  serializeTerminalBuffer: vi.fn(() => null),
}));
Element.prototype.scrollIntoView = vi.fn();

import TabBar from "../TabBar";
import { useTabStore, ownViewOnly, saveSession, loadSession, type Tab, type PaneNode } from "../../stores/tabStore";
import { usePaneCwd } from "../../stores/paneMetaStore";

const CHEVRON = "M5.5 4L9.5 8L5.5 12";
const FILE_ICON = "M10 1.5V5H13.5";
const HEXAGON = "M60 18 L98.1 40 V84 L60 106 L21.9 84 V40 Z";

const leaf = (id: string): PaneNode => ({ type: "pane", pane: { id, ptyId: 1 } });
const makeTab = (id: string, paneId: string, extra: Partial<Tab> = {}): Tab => ({ id, name: id, ...ownViewOnly(leaf(paneId), paneId), ...extra });
const tabEl = (id: string) => document.querySelector(`[data-tab-id="${id}"]`)!;
const hasPath = (el: Element, d: string) => !!el.querySelector(`path[d="${d}"]`);

beforeEach(() => {
  localStorage.clear();
  usePaneCwd.setState(usePaneCwd.getInitialState());
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
});
afterEach(cleanup);

describe("mt1_agent_tab_shows_mascot", () => {
  it("mt1_agent_tab_shows_mascot: a marked terminal tab shows the mascot and no chevron; others keep their icons", () => {
    useTabStore.setState({
      tabs: [makeTab("a", "a1"), makeTab("b", "b1"), makeTab("e", "e1", { type: "editor", editorFilePath: "/x.ts" })],
      activeTabId: "b",
    });
    usePaneCwd.getState().markAgentTab("a");
    render(<TabBar />);

    const mascot = tabEl("a").querySelector("svg.tab-mascot")!;
    expect(mascot).not.toBeNull();
    expect(mascot.getAttribute("width")).toBe("14");
    expect(mascot.getAttribute("height")).toBe("14");
    expect(mascot.getAttribute("aria-label")).toBe("Agent");
    expect(hasPath(mascot, HEXAGON)).toBe(true);
    expect(hasPath(tabEl("a"), CHEVRON)).toBe(false);

    expect(tabEl("b").querySelector(".tab-mascot")).toBeNull();
    expect(hasPath(tabEl("b"), CHEVRON)).toBe(true);

    expect(tabEl("e").querySelector(".tab-mascot")).toBeNull();
    expect(hasPath(tabEl("e"), FILE_ICON)).toBe(true);
    expect(hasPath(tabEl("e"), CHEVRON)).toBe(false);
  });
});

describe("mt1_not_saved", () => {
  it("mt1_not_saved: the saved session carries no agent marker, so a restored tab shows the chevron", async () => {
    useTabStore.setState({ tabs: [makeTab("a", "a1")], activeTabId: "a" });
    usePaneCwd.getState().markAgentTab("a");
    await saveSession();

    const json = localStorage.getItem("ade-session")!;
    expect(json).not.toBeNull();
    const saved = JSON.parse(json);
    expect(Object.keys(saved).filter((k) => /agent|mascot/i.test(k))).toEqual([]);
    expect(Object.keys(saved.tabs[0]).filter((k) => /agent|mascot/i.test(k))).toEqual([]);

    // A restart: the live stores start empty, then the session restores.
    usePaneCwd.setState(usePaneCwd.getInitialState());
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    render(<TabBar />);

    const [restored] = useTabStore.getState().tabs;
    expect(tabEl(restored.id).querySelector(".tab-mascot")).toBeNull();
    expect(hasPath(tabEl(restored.id), CHEVRON)).toBe(true);
  });
});
