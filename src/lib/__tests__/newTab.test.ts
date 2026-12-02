import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story CT6: Code trail opens with each folder. Each describe is one
 * acceptance criterion, named as the story names it; ct6_budget is
 * `npm run perf:check`.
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
import { openProjectTab } from "../newTab";
import { useTabStore, saveSession, loadSession } from "../../stores/tabStore";

const trails = () => useTabStore.getState().tabs.filter((t) => t.type === "codetrail");
const terminals = () => useTabStore.getState().tabs.filter((t) => !t.type || t.type === "terminal");

beforeEach(() => {
  h.home = "/Users/me";
  vi.mocked(invoke).mockReset().mockImplementation(h.invoke as typeof invoke);
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
});

describe("ct6_opens_with_folder", () => {
  it("ct6_opens_with_folder: a terminal tab, then a codetrail tab for the folder right after it; the terminal is active", async () => {
    await openProjectTab("/p/app");
    const { tabs, activeTabId } = useTabStore.getState();
    expect(tabs).toHaveLength(3);
    const [, terminal, trail] = tabs;
    expect(terminal.type ?? "terminal").toBe("terminal");
    expect(trail.type).toBe("codetrail");
    expect(trail.trailFolder).toBe("/p/app");
    expect(trail.name).toBe("Trail: app");
    expect(activeTabId).toBe(terminal.id);
  });

  it("ct6_opens_with_folder: the trail's folder is the canonical one, as the palette's is", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === "canonical_dir" ? "/real/app" : null));
    await openProjectTab("/link/app");
    expect(trails().map((t) => t.trailFolder)).toEqual(["/real/app"]);
  });

  it("ct6_opens_with_folder: a folder that can't be resolved opens the terminal only, with no error tab", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "canonical_dir") throw new Error("Not a directory");
      return null;
    });
    await openProjectTab("/p/gone");
    expect(terminals()).toHaveLength(2);
    expect(trails()).toHaveLength(0);
  });
});

describe("ct6_no_duplicate", () => {
  it("ct6_no_duplicate: opening the same folder twice leaves one codetrail tab, and the new terminal stays active", async () => {
    await openProjectTab("/p/app");
    await openProjectTab("/p/app");
    expect(trails()).toHaveLength(1);
    expect(terminals()).toHaveLength(3);
    const last = terminals()[2];
    expect(useTabStore.getState().activeTabId).toBe(last.id);
  });

  it("ct6_no_duplicate: a trail the palette already opened for the folder is reused", async () => {
    useTabStore.getState().addCodeTrailTab("/p/app");
    await openProjectTab("/p/app");
    expect(trails()).toHaveLength(1);
  });
});

describe("ct6_not_for_home", () => {
  it.each([
    ["home", "/Users/me"],
    ["home with a trailing slash", "/Users/me/"],
    ["/", "/"],
    ["home's parent", "/Users"],
    ["~/.claude", "/Users/me/.claude"],
    ["a folder under ~/.claude", "/Users/me/.claude/projects/x"],
    ["~/.claude-<profile>", "/Users/me/.claude-caiden"],
    ["~/.Claude in another case", "/Users/me/.Claude/x"],
  ])("ct6_not_for_home: %s opens the terminal only", async (_label, path) => {
    await openProjectTab(path);
    expect(terminals()).toHaveLength(2);
    expect(trails()).toHaveLength(0);
  });

  it("ct6_not_for_home: a path that resolves to home opens the terminal only", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === "canonical_dir" ? "/Users/me" : null));
    await openProjectTab("/link/to/home");
    expect(trails()).toHaveLength(0);
  });

  it("ct6_not_for_home: home unknown opens the terminal only (the backend would refuse)", async () => {
    h.home = null;
    await openProjectTab("/p/app");
    expect(terminals()).toHaveLength(2);
    expect(trails()).toHaveLength(0);
  });

  it("ct6_not_for_home: a folder that merely starts with home's name gets a trail", async () => {
    await openProjectTab("/Users/me2/app");
    expect(trails().map((t) => t.trailFolder)).toEqual(["/Users/me2/app"]);
  });
});

describe("ct6_others_unchanged", () => {
  it("ct6_others_unchanged: ⌘T's addTab() with no folder adds no codetrail tab", () => {
    useTabStore.getState().addTab();
    expect(trails()).toHaveLength(0);
  });

  it("ct6_others_unchanged: a session restore adds no codetrail tab", async () => {
    useTabStore.getState().addTab(undefined, "/p/app");
    await saveSession();
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    expect(terminals().length).toBeGreaterThan(0);
    expect(trails()).toHaveLength(0);
  });
});
