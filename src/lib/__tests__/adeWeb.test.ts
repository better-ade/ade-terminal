import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story AW1: at launch, after the tabs are restored, ADE opens one tab named
 * "ade web" in the home folder and runs ade web there, when the setting is on
 * and ade is installed. The tab's first lines say how to use and stop it.
 */

const h = vi.hoisted(() => ({
  home: "/Users/me" as string | null,
  /** What check_command_exists("ade") does: a path, or null to reject. */
  ade: "/Users/me/.local/bin/ade" as string | null,
  checks: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    if (command !== "check_command_exists") throw new Error(`unexpected command: ${command}`);
    h.checks.push(String(args.command));
    if (args.command === "ade" && h.ade !== null) return h.ade;
    throw new Error(`${String(args.command)} not found`);
  }),
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => h.home) }));
vi.mock("../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => null),
  serializeTerminalBuffer: vi.fn(() => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
}));
// runInNewTab adds its tab before it first waits (then it waits for the shell).
vi.mock("../terminalCommands", async (importOriginal) => {
  const { useTabStore } = await import("../../stores/tabStore");
  return {
    ...(await importOriginal<typeof import("../terminalCommands")>()),
    runInNewTab: vi.fn((name: string, cwd: string | undefined) => {
      useTabStore.getState().addTab(name, cwd);
      return Promise.resolve(true);
    }),
  };
});

import { ADE_WEB_COMMAND, ADE_WEB_INTRO, ADE_WEB_LINES, ADE_WEB_TAB, startAdeWebOnLaunch } from "../adeWeb";
import { runInNewTab } from "../terminalCommands";
import { useTabStore, loadSession } from "../../stores/tabStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { tokenizeFish, tokenizePosix, REAL_SHELLS, shellAvailable, runShell } from "./shellTokenize";

const SESSION_KEY = "ade-session";
const savedTab = (id: string, name: string) => ({
  id, name, type: "terminal", activePaneId: `p-${id}`, root: { type: "pane", pane: { id: `p-${id}`, savedCwd: "/code/shop" } },
});
/** A session saved by an earlier run, restored as App does at launch. */
function restore(...names: string[]) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tabs: names.map((n, i) => savedTab(`t${i}`, n)), activeTabId: "t0" }));
  expect(loadSession()).toBe(true);
}
const named = (name: string) => useTabStore.getState().tabs.filter((t) => t.name === name);

beforeEach(() => {
  localStorage.clear();
  h.home = "/Users/me";
  h.ade = "/Users/me/.local/bin/ade";
  h.checks = [];
  vi.mocked(runInNewTab).mockClear();
  useSettingsStore.setState({ startAdeWeb: true });
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
});

describe("aw1_starts_tab", () => {
  it("aw1_starts_tab: with ade installed and the setting on, opens one 'ade web' tab in home, running the command", async () => {
    restore("shell", "server");
    await startAdeWebOnLaunch();
    expect(h.checks).toEqual(["ade"]);
    expect(vi.mocked(runInNewTab).mock.calls).toEqual([["ade web", "/Users/me", ADE_WEB_COMMAND]]);
    expect(ADE_WEB_TAB).toBe("ade web");
    // The restored tabs stay; the new one is added after them.
    expect(useTabStore.getState().tabs.map((t) => t.name)).toEqual(["shell", "server", "ade web"]);
  });

  it("aw1_starts_tab: the command shows the running page's address, or starts one with no browser", () => {
    expect(ADE_WEB_COMMAND).toBe(`${ADE_WEB_INTRO}; ade web --print-link || ade web --no-open`);
  });

  it("aw1_starts_tab: two launches at once (a remounted App) still open one tab", async () => {
    restore("shell");
    await Promise.all([startAdeWebOnLaunch(), startAdeWebOnLaunch()]);
    expect(runInNewTab).toHaveBeenCalledTimes(1);
    expect(named("ade web")).toHaveLength(1);
  });

  it("aw1_starts_tab: with no saved session, the tab opens next to the first terminal", async () => {
    await startAdeWebOnLaunch();
    expect(vi.mocked(runInNewTab).mock.calls).toEqual([["ade web", "/Users/me", ADE_WEB_COMMAND]]);
    expect(useTabStore.getState().tabs.map((t) => t.name)).toEqual(["Terminal", "ade web"]);
  });
});

describe("aw1_no_second_tab", () => {
  it("aw1_no_second_tab: a restored 'ade web' tab means no second one is opened", async () => {
    restore("shell", "ade web");
    await startAdeWebOnLaunch();
    expect(runInNewTab).not.toHaveBeenCalled();
    expect(named("ade web")).toHaveLength(1);
  });

  it("aw1_no_second_tab: an 'ade web' tab opened while ade was being looked up is not doubled", async () => {
    restore("shell");
    const started = startAdeWebOnLaunch();
    useTabStore.getState().addTab("ade web", "/Users/me");
    await started;
    expect(runInNewTab).not.toHaveBeenCalled();
    expect(named("ade web")).toHaveLength(1);
  });
});

describe("aw1_off_or_missing", () => {
  it("aw1_off_or_missing: with the setting off, no tab is opened and ade is not looked up", async () => {
    useSettingsStore.setState({ startAdeWeb: false });
    restore("shell");
    await startAdeWebOnLaunch();
    expect(runInNewTab).not.toHaveBeenCalled();
    expect(h.checks).toEqual([]);
    expect(named("ade web")).toHaveLength(0);
  });

  it("aw1_off_or_missing: with check_command_exists('ade') rejecting, no tab is opened", async () => {
    h.ade = null;
    restore("shell");
    await expect(startAdeWebOnLaunch()).resolves.toBeUndefined();
    expect(h.checks).toEqual(["ade"]);
    expect(runInNewTab).not.toHaveBeenCalled();
    expect(named("ade web")).toHaveLength(0);
  });

  it("aw1_off_or_missing: an answer with no path counts as missing", async () => {
    h.ade = "";
    restore("shell");
    await startAdeWebOnLaunch();
    expect(runInNewTab).not.toHaveBeenCalled();
  });
});

describe("aw1_instructions", () => {
  it("aw1_instructions: the command starts with printf of the lines, before ade web runs", () => {
    expect(ADE_WEB_COMMAND.startsWith(`${ADE_WEB_INTRO};`)).toBe(true);
    expect(ADE_WEB_INTRO.startsWith("printf ")).toBe(true);
    expect(ADE_WEB_COMMAND.indexOf("ade web --print-link")).toBeGreaterThan(ADE_WEB_INTRO.length);
  });

  it("aw1_instructions: the lines name the link, the code, Ctrl-C or ade web --stop, and Settings", () => {
    const text = ADE_WEB_LINES.join("\n");
    expect(text).toMatch(/\blink\b/);
    expect(text).toMatch(/\bcode\b/);
    expect(text).toContain("Ctrl-C");
    expect(text).toContain("ade web --stop");
    expect(text).toContain("Settings");
    expect(text).toContain("Start ade web when Better Terminal opens");
  });

  it("aw1_instructions: sh, bash, zsh and fish read the printf words alike (ADR 0008)", () => {
    const words = ["printf", "%s\\n", ...ADE_WEB_LINES];
    expect(tokenizePosix(ADE_WEB_INTRO)).toEqual(words);
    expect(tokenizeFish(ADE_WEB_INTRO)).toEqual(words);
  });

  it("aw1_instructions: real shells print exactly the lines, one per line", () => {
    for (const shell of REAL_SHELLS.filter(shellAvailable)) {
      const got = runShell(shell, ADE_WEB_INTRO, process.cwd());
      expect(got.status, shell.name).toBe(0);
      expect(got.stdout, shell.name).toBe(ADE_WEB_LINES.map((l) => `${l}\n`).join(""));
    }
  });
});
