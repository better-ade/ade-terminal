import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story AW1: at launch, after the tabs are restored, ADE opens one tab named
 * "ade web" in the home folder, behind the active tab, and runs ade web there,
 * when the setting is on and ade is installed. The tab is marked and left out
 * of the saved session, so each launch opens a fresh one. Its first lines say
 * how to use and stop it.
 */

const h = vi.hoisted(() => ({
  home: "/Users/me" as string | null,
  /** What check_command_exists("ade") does: a path, or null to reject. */
  ade: "/Users/me/.local/bin/ade" as string | null,
  checks: [] as string[],
  /** What was typed into each PTY. */
  writes: [] as { id: number; text: string }[],
  /** The panes whose shell was started behind; each gets PTY 40, 41, ... */
  behind: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    // The new shell's line editor: unknown, so the line is typed at once.
    if (command === "pty_line_editor_ready") return null;
    if (command === "write_pty") {
      h.writes.push({ id: Number(args.id), text: new TextDecoder().decode(new Uint8Array(args.data as number[])) });
      return null;
    }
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
  createBehindInstance: vi.fn(async (paneId: string, setPtyId: (paneId: string, ptyId: number) => void) => {
    setPtyId(paneId, 40 + h.behind.push(paneId) - 1);
    return {};
  }),
}));
// The real runInNewTab, watched.
vi.mock("../terminalCommands", async (importOriginal) => {
  const real = await importOriginal<typeof import("../terminalCommands")>();
  return { ...real, runInNewTab: vi.fn(real.runInNewTab) };
});

import { ADE_WEB_COMMAND, ADE_WEB_INTRO, ADE_WEB_LINES, ADE_WEB_TAB, startAdeWebOnLaunch } from "../adeWeb";
import { runInNewTab } from "../terminalCommands";
import { useTabStore, loadSession, saveSession } from "../../stores/tabStore";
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
const marked = () => useTabStore.getState().tabs.filter((t) => t.adeWeb);
const names = () => useTabStore.getState().tabs.map((t) => t.name);
/** The call AW1 makes: in home, behind the active tab, marked. */
const CALL = ["ade web", "/Users/me", ADE_WEB_COMMAND, { focus: false, adeWeb: true }];
/** A new run of the app: the store as it starts, before the session is restored. */
function relaunch() {
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  useTabStore.getState().addTab();
}

beforeEach(() => {
  localStorage.clear();
  h.home = "/Users/me";
  h.ade = "/Users/me/.local/bin/ade";
  h.checks = [];
  h.writes = [];
  h.behind = [];
  vi.mocked(runInNewTab).mockClear();
  useSettingsStore.setState({ startAdeWeb: true });
  relaunch();
});

describe("aw1_starts_tab", () => {
  it("aw1_starts_tab: with ade installed and the setting on, opens one 'ade web' tab in home, running the command", async () => {
    restore("shell", "server");
    await startAdeWebOnLaunch();
    expect(h.checks).toEqual(["ade"]);
    expect(vi.mocked(runInNewTab).mock.calls).toEqual([CALL]);
    expect(ADE_WEB_TAB).toBe("ade web");
    // The restored tabs stay; the new one is added after them, and runs the command.
    expect(names()).toEqual(["shell", "server", "ade web"]);
    expect(h.writes).toEqual([{ id: 40, text: `${ADE_WEB_COMMAND}\r` }]);
  });

  it("aw1_starts_tab: the command shows the running page's address, or starts one with no browser", () => {
    expect(ADE_WEB_COMMAND).toBe(`${ADE_WEB_INTRO}; ade web --print-link || ade web --no-open`);
  });

  it("aw1_starts_tab: with no saved session, the tab opens next to the first terminal", async () => {
    await startAdeWebOnLaunch();
    expect(vi.mocked(runInNewTab).mock.calls).toEqual([CALL]);
    expect(names()).toEqual(["Terminal", "ade web"]);
  });
});

describe("aw1_fresh_each_launch", () => {
  it("aw1_fresh_each_launch: the tab is left out of the saved session, and the next launch opens a fresh one that runs ade web", async () => {
    restore("shell");
    await startAdeWebOnLaunch();
    expect(marked()).toHaveLength(1);
    await saveSession();
    expect(JSON.parse(localStorage.getItem(SESSION_KEY)!).tabs.map((t: { name: string }) => t.name)).toEqual(["shell"]);

    relaunch();
    vi.mocked(runInNewTab).mockClear();
    expect(loadSession()).toBe(true);
    expect(names()).toEqual(["shell"]);
    await startAdeWebOnLaunch();
    expect(vi.mocked(runInNewTab).mock.calls).toEqual([CALL]);
    expect(names()).toEqual(["shell", "ade web"]);
    expect(marked()).toHaveLength(1);
    // Typed into each launch's own new shell.
    expect(h.writes).toEqual([{ id: 40, text: `${ADE_WEB_COMMAND}\r` }, { id: 41, text: `${ADE_WEB_COMMAND}\r` }]);
  });

  it("aw1_fresh_each_launch: a user's own tab named 'ade web' is an ordinary tab, saved as before", async () => {
    restore("shell", "ade web");
    await startAdeWebOnLaunch();
    expect(vi.mocked(runInNewTab).mock.calls).toEqual([CALL]);
    expect(names()).toEqual(["shell", "ade web", "ade web"]);
    expect(useTabStore.getState().tabs.map((t) => !!t.adeWeb)).toEqual([false, false, true]);
    await saveSession();
    expect(JSON.parse(localStorage.getItem(SESSION_KEY)!).tabs.map((t: { name: string }) => t.name)).toEqual(["shell", "ade web"]);
  });

  it("aw1_fresh_each_launch: two calls in one run (a remounted App) open one tab", async () => {
    restore("shell");
    await Promise.all([startAdeWebOnLaunch(), startAdeWebOnLaunch()]);
    expect(runInNewTab).toHaveBeenCalledTimes(1);
    expect(named("ade web")).toHaveLength(1);
    // A later call in the same run opens none either.
    await startAdeWebOnLaunch();
    expect(runInNewTab).toHaveBeenCalledTimes(1);
  });

  it("aw1_fresh_each_launch: the ade web tab opened while ade was being looked up is not doubled", async () => {
    restore("shell");
    const started = startAdeWebOnLaunch();
    useTabStore.getState().addTab("ade web", "/Users/me", { focus: false, adeWeb: true });
    await started;
    expect(runInNewTab).not.toHaveBeenCalled();
    expect(marked()).toHaveLength(1);
  });
});

describe("aw1_keeps_focus", () => {
  it("aw1_keeps_focus: the tab active after the restore stays active, and the ade web tab is last", async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tabs: [savedTab("t0", "shell"), savedTab("t1", "server"), savedTab("t2", "logs")], activeTabId: "t1" }));
    expect(loadSession()).toBe(true);
    const active = useTabStore.getState().activeTabId;
    expect(useTabStore.getState().tabs.find((t) => t.id === active)?.name).toBe("server");
    await startAdeWebOnLaunch();
    const { tabs, activeTabId } = useTabStore.getState();
    expect(activeTabId).toBe(active);
    expect(tabs.map((t) => t.name)).toEqual(["shell", "server", "logs", "ade web"]);
    expect(tabs[tabs.length - 1].adeWeb).toBe(true);
    // Behind, its shell was started for it, and ade web was typed there.
    expect(h.behind).toEqual([tabs[3].views[tabs[3].viewOrder[0]].activePaneId]);
    expect(h.writes).toEqual([{ id: 40, text: `${ADE_WEB_COMMAND}\r` }]);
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
