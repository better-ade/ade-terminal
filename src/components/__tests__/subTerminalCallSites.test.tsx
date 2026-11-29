import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

/**
 * With a sub-terminal in another folder in sight, the file browser still
 * follows the tab's own terminal. The test asserts the folder that is shown.
 */
const tauri = vi.hoisted(() => ({
  listed: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class { onmessage: unknown = null; },
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    switch (command) {
      case "list_directory":
        tauri.listed.push(String(args.path));
        return [];
      case "watch_directory":
        return 1;
      case "unwatch_directory":
        return null;
      default:
        throw new Error(`unexpected command: ${command}`);
    }
  }),
}));

// The own view's pane is in /code/shop/src; the sub-terminal in sight is in /elsewhere/src.
const folders = vi.hoisted(() => ({ byPane: {} as Record<string, string> }));
vi.mock("../../hooks/useTerminal", () => ({ getPtyCwd: vi.fn(async (paneId: string) => folders.byPane[paneId] ?? null) }));

import FileBrowser from "../FileBrowser";
import { useFileBrowserStore } from "../../stores/fileBrowserStore";
import { useTabStore, type Tab, type PaneNode } from "../../stores/tabStore";

const leaf = (id: string, ptyId: number): PaneNode => ({ type: "pane", pane: { id, ptyId } });
const tabWithSubInSight: Tab = {
  id: "t",
  name: "Terminal",
  views: {
    own: { id: "own", name: null, spawnedBy: null, root: leaf("own-pane", 1), activePaneId: "own-pane", restored: false },
    "view-1": { id: "view-1", name: "dev server", spawnedBy: null, root: leaf("sub-pane", 2), activePaneId: "sub-pane", restored: false },
  },
  viewOrder: ["own", "view-1"],
  shownView: "view-1",
};

beforeEach(() => {
  cleanup();
  localStorage.clear();
  tauri.listed.length = 0;
  folders.byPane = { "own-pane": "/code/shop/src", "sub-pane": "/elsewhere/src" };
  useTabStore.setState({ tabs: [tabWithSubInSight], activeTabId: "t", closedTabs: [] });
});

describe("call sites follow the own view", () => {
  it("FileBrowser shows the own folder", async () => {
    useFileBrowserStore.setState({ rootPath: null, tree: [] });
    render(<FileBrowser />);

    await waitFor(() => expect(useFileBrowserStore.getState().rootPath).toBe("/code/shop/src"));
    expect(screen.getByTitle("/code/shop/src")).toBeTruthy();
    expect(screen.queryByTitle("/elsewhere/src")).toBeNull();
    expect(tauri.listed).toContain("/code/shop/src");
    expect(tauri.listed).not.toContain("/elsewhere/src");
  });
});
