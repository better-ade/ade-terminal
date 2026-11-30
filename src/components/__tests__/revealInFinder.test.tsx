import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Story RF1: show a file or folder in the OS file manager, never open it.
const opener = vi.hoisted(() => ({
  revealItemInDir: vi.fn(async (_path: string | string[]) => {}),
  openPath: vi.fn(async () => {}),
  openUrl: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/plugin-opener", () => opener);

const listings = vi.hoisted(() => ({} as Record<string, { name: string; path: string; isDir: boolean }[]>));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: { path?: string }) => {
    if (command === "source_list_dir") return listings[args?.path ?? ""] ?? [];
    return null;
  }),
  Channel: class { onmessage: unknown = null; },
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock("../../hooks/useTerminal", () => ({
  isPaneActive: () => false,
  focusActiveTerminal: vi.fn(() => false),
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
}));
Element.prototype.scrollIntoView = vi.fn();

import SourceTree from "../source/SourceTree";
import FileBrowser from "../FileBrowser";
import TabBar from "../TabBar";
import CommandPalette from "../CommandPalette";
import { revealLabel, revealLabelFor, revealPath } from "../../lib/reveal";
import { useFileBrowserStore, type TreeNode } from "../../stores/fileBrowserStore";
import { useTabStore, ownViewOnly, type Tab, type PaneNode } from "../../stores/tabStore";
import { usePaneCwd } from "../../stores/paneMetaStore";

const REPO = resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(resolve(REPO, rel), "utf8");

const leaf = (id: string): PaneNode => ({ type: "pane", pane: { id, ptyId: 1 } });
const makeTab = (id: string, paneId: string, extra: Partial<Tab> = {}): Tab => ({ id, name: id, ...ownViewOnly(leaf(paneId), paneId), ...extra });
const item = () => screen.getByRole("menuitem", { name: revealLabel() });

let toasts: { title: string; body: string }[];
const onToast = (e: Event) => toasts.push((e as CustomEvent).detail);

beforeEach(() => {
  toasts = [];
  window.addEventListener("agent-notification", onToast);
  opener.revealItemInDir.mockReset();
  opener.revealItemInDir.mockImplementation(async () => {});
  opener.openPath.mockClear();
  opener.openUrl.mockClear();
});
afterEach(() => {
  window.removeEventListener("agent-notification", onToast);
  cleanup();
});

const neverOpened = () => {
  expect(opener.openPath).not.toHaveBeenCalled();
  expect(opener.openUrl).not.toHaveBeenCalled();
};

describe("rf_source_tree", () => {
  beforeEach(() => {
    listings["/p"] = [
      { name: "src", path: "/p/src", isDir: true },
      { name: "a.ts", path: "/p/a.ts", isDir: false },
    ];
  });

  it.each([["a.ts", "/p/a.ts"], ["src", "/p/src"]])("right-clicking %s reveals %s", async (name, path) => {
    render(<SourceTree root="/p" selected={null} onOpenFile={vi.fn()} />);
    fireEvent.contextMenu(await screen.findByRole("treeitem", { name }));
    fireEvent.click(item());
    await waitFor(() => expect(opener.revealItemInDir).toHaveBeenCalledWith(path));
    expect(screen.queryByRole("menu")).toBeNull();
    neverOpened();
  });
});

describe("rf_file_browser", () => {
  const node = (name: string, isDir: boolean): TreeNode => ({
    entry: { name, path: `/r/${name}`, isDir, size: 0, extension: isDir ? null : "ts", isHidden: false },
    children: null,
    isExpanded: false,
    isLoading: false,
  });

  beforeEach(() => {
    useTabStore.setState({ tabs: [], activeTabId: "" });
    useTabStore.getState().addTab();
    useFileBrowserStore.setState({ rootPath: "/r", tree: [node("lib", true), node("b.ts", false)] });
  });

  it.each([["b.ts", "/r/b.ts"], ["lib", "/r/lib"]])("right-clicking %s reveals %s", async (name, path) => {
    const expandNode = vi.fn(async () => {});
    useFileBrowserStore.setState({ expandNode });
    render(<FileBrowser />);
    fireEvent.contextMenu(screen.getByText(name));
    fireEvent.click(item());
    await waitFor(() => expect(opener.revealItemInDir).toHaveBeenCalledWith(path));
    // The right-click opened nothing and expanded nothing.
    expect(expandNode).not.toHaveBeenCalled();
    neverOpened();
  });
});

describe("rf_tab", () => {
  beforeEach(() => {
    usePaneCwd.setState({ cwds: { a1: "/code/api" }, projects: {}, attention: {} });
    useTabStore.setState({
      tabs: [
        makeTab("a", "a1"),
        makeTab("s", "s1", { type: "source", sourceRoot: "/code/shop" }),
        makeTab("e", "e1", { type: "editor", editorFilePath: "/code/shop/README.md" }),
      ],
      activeTabId: "a",
      closedTabs: [],
    });
  });

  it.each([
    ["a", "/code/api"],
    ["s", "/code/shop"],
    ["e", "/code/shop/README.md"],
  ])("tab %s's menu reveals %s", async (tabId, path) => {
    render(<TabBar />);
    fireEvent.contextMenu(document.querySelector(`[data-tab-id="${tabId}"]`)!);
    fireEvent.click(screen.getByRole("button", { name: revealLabel() }));
    await waitFor(() => expect(opener.revealItemInDir).toHaveBeenCalledWith(path));
    neverOpened();
  });
});

describe("rf_palette", () => {
  const runCommand = async (activeTabId: string) => {
    useTabStore.setState({ activeTabId });
    const onClose = vi.fn();
    render(<CommandPalette onClose={onClose} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />);
    fireEvent.click(screen.getByText(revealLabel()));
    expect(onClose).toHaveBeenCalled();
  };

  beforeEach(() => {
    usePaneCwd.setState({ cwds: { a1: "/code/api" }, projects: {}, attention: {} });
    useTabStore.setState({
      tabs: [makeTab("a", "a1"), makeTab("e", "e1", { type: "editor", editorFilePath: "/code/api/main.rs" })],
      closedTabs: [],
    });
  });

  it("reveals the active tab's file", async () => {
    await runCommand("e");
    await waitFor(() => expect(opener.revealItemInDir).toHaveBeenCalledWith("/code/api/main.rs"));
    neverOpened();
  });

  it("or else its folder", async () => {
    await runCommand("a");
    await waitFor(() => expect(opener.revealItemInDir).toHaveBeenCalledWith("/code/api"));
    neverOpened();
  });
});

describe("rf_label_per_os", () => {
  it.each([
    ["MacIntel", "Reveal in Finder"],
    ["Win32", "Show in Explorer"],
    ["Linux x86_64", "Open Containing Folder"],
  ])("%s reads %s", (platform, label) => {
    expect(revealLabelFor(platform)).toBe(label);
  });
});

describe("rf_never_opens", () => {
  it("only revealItemInDir is taken from the opener", () => {
    // The code, not its comments (which name openPath to say why not).
    const src = read("src/lib/reveal.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(src).toMatch(/const \{ revealItemInDir \} = await import\("@tauri-apps\/plugin-opener"\)/);
    expect(src).not.toMatch(/openPath|openUrl|\bopen\(/);
    // The menus go through reveal.ts, never the opener itself.
    for (const f of ["src/components/source/SourceTree.tsx", "src/components/FileBrowser.tsx", "src/components/TabBar.tsx", "src/components/CommandPalette.tsx", "src/components/ContextMenu.tsx"]) {
      expect(read(f), f).not.toContain("plugin-opener");
    }
  });

  it("a missing path shows a toast and does nothing else", async () => {
    opener.revealItemInDir.mockRejectedValueOnce("No such file or directory (os error 2)");
    expect(await revealPath("/gone/file.txt")).toBe(false);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].body).toContain("/gone/file.txt");
    neverOpened();
  });

  it("no path at all: a toast, and the opener is not asked", async () => {
    expect(await revealPath(null)).toBe(false);
    expect(opener.revealItemInDir).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
    neverOpened();
  });
});
