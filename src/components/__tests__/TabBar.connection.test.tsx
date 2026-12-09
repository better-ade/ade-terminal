import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class { onmessage: unknown = null; } }));
vi.mock("../../hooks/useTerminal", () => ({
  isPaneActive: () => false,
  focusActiveTerminal: vi.fn(() => false),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
}));

Element.prototype.scrollIntoView = vi.fn();

import TabBar from "../TabBar";
import { useTabStore, ownViewOnly, allTabPanes, type Tab, type PaneNode, type Pane } from "../../stores/tabStore";
import { usePaneCwd } from "../../stores/paneMetaStore";

/**
 * Story DT1c: a tab named for a connection keeps running it. Duplicating a
 * connection tab opens the same connection, never a local shell under the
 * connection's name.
 */

const leaf = (pane: Pane): PaneNode => ({ type: "pane", pane });
const makeTab = (id: string, root: PaneNode, activePaneId: string): Tab => ({ id, name: id, ...ownViewOnly(root, activePaneId) });
const newest = () => useTabStore.getState().tabs[useTabStore.getState().tabs.length - 1];
const duplicate = (tabId: string) => {
  fireEvent.contextMenu(document.querySelector(`[data-tab-id="${tabId}"]`)!);
  fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
};

beforeEach(() => {
  usePaneCwd.setState({ cwds: { a1: "/code/api" }, projects: {}, attention: {} });
  const split: PaneNode = {
    type: "split",
    direction: "vertical",
    children: [leaf({ id: "d1", ptyId: 3, connection: "c-0123456789abcdef" }), leaf({ id: "d2", ptyId: 4 })],
  };
  useTabStore.setState({
    tabs: [
      makeTab("a", leaf({ id: "a1", ptyId: 1 }), "a1"),
      makeTab("web1", leaf({ id: "w1", ptyId: 2, connection: "ssh-config:web1" }), "w1"),
      makeTab("db1", split, "d2"),
    ],
    activeTabId: "a",
    closedTabs: [],
  });
});
afterEach(cleanup);

describe("dt1c_duplicate_keeps_connection", () => {
  it("dt1c_duplicate_keeps_connection: Duplicate on a connection tab opens the same connection", () => {
    render(<TabBar />);
    duplicate("web1");
    const tab = newest();
    expect(tab.name).toBe("web1 (copy)");
    expect(allTabPanes(tab).map((p) => p.connection)).toEqual(["ssh-config:web1"]);
    expect(allTabPanes(tab)[0].ptyId).toBeNull();
  });

  it("dt1c_duplicate_keeps_connection: split, with the plain pane active, it still duplicates the connection", () => {
    render(<TabBar />);
    duplicate("db1");
    const tab = newest();
    expect(tab.name).toBe("db1 (copy)");
    expect(allTabPanes(tab).map((p) => p.connection)).toEqual(["c-0123456789abcdef"]);
  });

  it("dt1c_duplicate_keeps_connection: a plain tab duplicates with no connection, as before", () => {
    render(<TabBar />);
    duplicate("a");
    const tab = newest();
    expect(tab.name).toBe("a (copy)");
    expect(allTabPanes(tab)[0]).not.toHaveProperty("connection");
    expect(allTabPanes(tab)[0].initialCwd).toBe("/code/api");
  });
});
