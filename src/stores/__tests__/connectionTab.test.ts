import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story DT1 in the tab store: a tab opened on a saved connection carries it on
 * its first pane only, and is left out of the saved session (it reopens from
 * Connect). A split inside it is a plain terminal.
 */

vi.mock("../../hooks/useTerminal", () => ({
  serializeTerminalBuffer: () => null,
  getPtyCwd: async () => null,
  destroyInstance: () => {},
}));

import { useTabStore, saveSession, allTabPanes } from "../tabStore";

const KEY = "ade-session";
const savedNames = () => (JSON.parse(localStorage.getItem(KEY)!).tabs as { name: string }[]).map((t) => t.name);

beforeEach(() => {
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  useTabStore.getState().addTab("shell", "/code/shop");
});

describe("dt1_tab_not_saved", () => {
  it("dt1_tab_not_saved: a connection's tab is left out of the saved session; the others are saved", async () => {
    const id = useTabStore.getState().addTab("web1", undefined, { connection: "c-0123456789abcdef" });
    useTabStore.getState().addTab("logs", "/var/log");
    const tab = useTabStore.getState().tabs.find((t) => t.id === id)!;
    expect(allTabPanes(tab).map((p) => p.connection)).toEqual(["c-0123456789abcdef"]);
    await saveSession();
    expect(savedNames()).toEqual(["shell", "logs"]);
    expect(localStorage.getItem(KEY)).not.toContain("c-0123456789abcdef");
  });

  it("dt1_tab_not_saved: a split inside it is a plain pane with no connection", async () => {
    const id = useTabStore.getState().addTab("web1", undefined, { connection: "ssh-config:web1" });
    const first = useTabStore.getState().tabs.find((t) => t.id === id)!;
    useTabStore.getState().splitPane(id, allTabPanes(first)[0].id, "vertical");
    const panes = allTabPanes(useTabStore.getState().tabs.find((t) => t.id === id)!);
    expect(panes).toHaveLength(2);
    expect(panes.filter((p) => p.connection).map((p) => p.connection)).toEqual(["ssh-config:web1"]);
    // Still a connection's tab: not saved, split or not.
    await saveSession();
    expect(savedNames()).toEqual(["shell"]);
  });

  it("dt1_tab_not_saved: a tab added without a connection carries none, as before", () => {
    const id = useTabStore.getState().addTab("server", "/code/shop");
    const tab = useTabStore.getState().tabs.find((t) => t.id === id)!;
    expect(allTabPanes(tab)[0]).not.toHaveProperty("connection");
  });
});
