import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story AW1 in the tab store: the tab ADE opens to run ade web is marked
 * (`Tab.adeWeb`), opens behind the active tab, and is left out of the saved
 * session, so each launch opens a fresh one. A tab merely named "ade web" is
 * an ordinary tab.
 */

vi.mock("../../hooks/useTerminal", () => ({
  serializeTerminalBuffer: () => null,
  getPtyCwd: async () => null,
  destroyInstance: () => {},
}));

import { useTabStore, saveSession } from "../tabStore";

const KEY = "ade-session";
const savedNames = () => (JSON.parse(localStorage.getItem(KEY)!).tabs as { name: string }[]).map((t) => t.name);

beforeEach(() => {
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  useTabStore.getState().addTab("shell", "/code/shop");
});

describe("aw1_fresh_each_launch", () => {
  it("aw1_fresh_each_launch: the marked ade web tab is left out of the saved session", async () => {
    useTabStore.getState().addTab("ade web", "/Users/me", { focus: false, adeWeb: true });
    await saveSession();
    expect(savedNames()).toEqual(["shell"]);
  });

  it("aw1_fresh_each_launch: a user's own tab named 'ade web' is saved as before", async () => {
    useTabStore.getState().addTab("ade web", "/Users/me");
    expect(useTabStore.getState().tabs[1].adeWeb).toBeUndefined();
    await saveSession();
    expect(savedNames()).toEqual(["shell", "ade web"]);
  });

  it("aw1_fresh_each_launch: with only the marked tab left, no session is kept", async () => {
    useTabStore.getState().addTab("ade web", "/Users/me", { focus: false, adeWeb: true });
    await saveSession();
    useTabStore.getState().closeTab(useTabStore.getState().tabs[0].id);
    await saveSession();
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

describe("aw1_keeps_focus", () => {
  it("aw1_keeps_focus: a tab opened behind is last and the active tab stays", () => {
    useTabStore.getState().addTab("server", "/code/shop");
    const server = useTabStore.getState().activeTabId;
    const id = useTabStore.getState().addTab("ade web", "/Users/me", { focus: false, adeWeb: true });
    const { tabs, activeTabId } = useTabStore.getState();
    expect(activeTabId).toBe(server);
    expect(tabs.map((t) => t.name)).toEqual(["shell", "server", "ade web"]);
    expect(tabs[2]).toMatchObject({ id, adeWeb: true });
  });

  it("aw1_keeps_focus: a tab added with no options is active and unmarked, as before", () => {
    const id = useTabStore.getState().addTab("server", "/code/shop");
    const { tabs, activeTabId } = useTabStore.getState();
    expect(activeTabId).toBe(id);
    expect(tabs[1].adeWeb).toBeUndefined();
  });
});
