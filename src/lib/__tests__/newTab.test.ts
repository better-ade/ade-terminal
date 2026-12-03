import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opening a project folder. Story CT6 opened a Code trail tab with each
 * folder; story CT7 docks the trail on the terminal tab's right instead, so
 * opening a folder adds the terminal tab only, and `trailFolder` says what
 * the trail would show for a folder.
 */

const h = vi.hoisted(() => ({
  home: "/Users/me" as string | null,
  // canonical_dir: the folder as given (these test folders hold no symlinks).
  invoke: async (cmd: string, args: Record<string, unknown>) => (cmd === "canonical_dir" ? String(args.dir) : null),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(h.invoke) }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => h.home) }));
vi.mock("../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => null),
  serializeTerminalBuffer: vi.fn(() => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { openProjectTab, trailFolder, recentProjects } from "../newTab";
import { useTabStore } from "../../stores/tabStore";

const trails = () => useTabStore.getState().tabs.filter((t) => t.type === "codetrail");
const terminals = () => useTabStore.getState().tabs.filter((t) => !t.type || t.type === "terminal");

beforeEach(() => {
  h.home = "/Users/me";
  vi.mocked(invoke).mockReset().mockImplementation(h.invoke as typeof invoke);
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
});

describe("ct7_folder_open_no_tab", () => {
  it("ct7_folder_open_no_tab: openProjectTab adds a terminal tab only, active, in the folder, and remembers it", async () => {
    await openProjectTab("/p/app");
    const { tabs, activeTabId } = useTabStore.getState();
    expect(tabs).toHaveLength(2);
    expect(trails()).toHaveLength(0);
    const terminal = tabs[1];
    expect(terminal.type ?? "terminal").toBe("terminal");
    expect(activeTabId).toBe(terminal.id);
    expect(recentProjects()[0]).toBe("/p/app");
    // Nothing is resolved for a trail at open: that waits for the panel.
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "canonical_dir")).toBe(false);
  });

  it("ct7_folder_open_no_tab: opening the same folder twice adds two terminals and no trail tab", async () => {
    await openProjectTab("/p/app");
    await openProjectTab("/p/app");
    expect(terminals()).toHaveLength(3);
    expect(trails()).toHaveLength(0);
  });
});

describe("trailFolder", () => {
  it("resolves to the canonical folder", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === "canonical_dir" ? "/real/app" : null));
    expect(await trailFolder("/link/app")).toEqual({ folder: "/real/app" });
  });

  it.each([
    ["home", "/Users/me"],
    ["home with a trailing slash", "/Users/me/"],
    ["/", "/"],
    ["home's parent", "/Users"],
    ["~/.claude", "/Users/me/.claude"],
    ["a folder under ~/.claude", "/Users/me/.claude/projects/x"],
    ["~/.claude-<profile>", "/Users/me/.claude-caiden"],
    ["~/.Claude in another case", "/Users/me/.Claude/x"],
  ])("refuses %s", async (_label, path) => {
    expect(await trailFolder(path)).toEqual({ refused: true });
  });

  it("refuses a path that resolves to home", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === "canonical_dir" ? "/Users/me" : null));
    expect(await trailFolder("/link/to/home")).toEqual({ refused: true });
  });

  it("a folder that merely starts with home's name is not refused", async () => {
    expect(await trailFolder("/Users/me2/app")).toEqual({ folder: "/Users/me2/app" });
  });

  it("home unknown is failed", async () => {
    h.home = null;
    expect(await trailFolder("/p/app")).toEqual({ failed: true });
  });

  it("a folder that can't be resolved is failed", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "canonical_dir") throw new Error("Not a directory");
      return null;
    });
    expect(await trailFolder("/p/gone")).toEqual({ failed: true });
  });
});
