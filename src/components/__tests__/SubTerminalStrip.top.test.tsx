import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Story FS4: a tab's views sit as tabs across the top of the terminal area,
 * as before FS1. Each entry carries the agent mascot (story FS1), which
 * animates while the view's agent is working, its ring (FS2) and the lead's
 * mark (FS3). The strip's older behaviour (flash, announcer, notice, closing,
 * the lead) is in SubTerminalStrip.test.tsx.
 */

const h = vi.hoisted(() => ({ cwd: "/p/app" as string | null }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    if (command.startsWith("state_list_")) return [];
    switch (command) {
      case "check_command_exists": throw new Error("not installed");
      case "canonical_dir": return String(args.dir);
      case "project_root": return String(args.path);
      case "changes_status": return { root: String(args.dir ?? args.cwd ?? "/p/app"), name: "app", branch: "main", files: [] };
      case "changes_ignored": return [];
      case "watch_directory": return 1;
      default: return null;
    }
  }),
  Channel: class { onmessage: unknown = null; },
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/Users/me") }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("@monaco-editor/react", () => import("../editor/__tests__/monacoStub"));
vi.mock("../editor/monacoSetup", () => ({}));
vi.mock("../../hooks/useTerminal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPtyCwd: vi.fn(async () => h.cwd),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  stopIdlePolling: vi.fn(),
  focusActiveTerminal: vi.fn(() => true),
}));
vi.mock("../PaneContainer", () => ({ default: () => null }));
vi.mock("../TerminalPane", () => ({ default: () => null }));
vi.mock("../Scratchpad", () => ({ default: () => null }));
vi.mock("../Tour", () => ({ default: () => null }));
vi.mock("../../lib/terminalOpen", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalOpen: () => () => {},
}));
vi.mock("../../stores/agentStatusStore", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  watchAgentStatus: () => () => {},
}));

Element.prototype.scrollIntoView = vi.fn();

import App from "../../App";
import SubTerminalStrip, { SUB_TERMINAL_CONTENT_ID } from "../SubTerminalStrip";
import { focusActiveTerminal } from "../../hooks/useTerminal";
import { useTabStore, ownViewOnly, findAllPanes, type Tab, type PaneNode } from "../../stores/tabStore";
import { useAgentStatusStore, type AgentState } from "../../stores/agentStatusStore";
import { usePaneCwd } from "../../stores/paneMetaStore";
import { useOpenStatus } from "../../lib/terminalOpen";
import { useRightPanelStore, openExclusive, __resetTrailResolves } from "../../lib/rightPanel";
import { usePreviewPopOut } from "../../lib/previewPopOut";

const ANIMATING = "subterm-agent--animate";
const leaf = (id: string): PaneNode => ({ type: "pane", pane: { id, ptyId: null } });
const terminalTab = (id: string, paneId: string): Tab => ({ id, name: "Terminal", ...ownViewOnly(leaf(paneId), paneId) });
const tab = (id: string) => useTabStore.getState().tabs.find((t) => t.id === id)!;
const addView = (tabId: string, name: string, cwd: string | null = null) => {
  let id = "";
  act(() => { id = useTabStore.getState().addView(tabId, { name, cwd })!; });
  return id;
};
/** Gives a view's active pane a PTY, so the agent status can name it. */
const givePty = (tabId: string, viewId: string, ptyId: number) => {
  const paneId = tab(tabId).views[viewId].activePaneId;
  act(() => useTabStore.getState().setPtyId(paneId, ptyId));
};
const agents = (byPty: Record<number, AgentState>) => act(() => useAgentStatusStore.setState({ byPty }));
const entries = () => within(screen.getByRole("tablist", { name: /^Terminals in / })).getAllByRole("tab");
const icon = (entry: HTMLElement) => entry.querySelector<HTMLElement>("[data-agent-state]")!;
const mark = (entry: HTMLElement) => entry.querySelector<HTMLElement>(".subterm-agent-mark");

let reducedMotion = false;

beforeEach(() => {
  reducedMotion = false;
  window.matchMedia = vi.fn((query: string) => ({
    matches: query.includes("prefers-reduced-motion") && reducedMotion,
    media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  localStorage.clear();
  h.cwd = "/p/app";
  vi.mocked(focusActiveTerminal).mockClear();
  useAgentStatusStore.setState({ byPty: {}, promptsByPty: {} });
  useOpenStatus.setState({ byView: {} });
  usePaneCwd.setState({ cwds: { a1: "/code/api" } });
  useTabStore.setState({ tabs: [terminalTab("a", "a1")], activeTabId: "a", closedTabs: [] });
});
afterEach(cleanup);

const FOLLOWS = Node.DOCUMENT_POSITION_FOLLOWING;
const stylesheet = () => readFileSync(resolve(__dirname, "../SubTerminalStrip.css"), "utf8");
/** The declarations of the rule with exactly this selector, outside any media query. */
const cssRule = (selector: string) => {
  const line = stylesheet().split("\n").find((l) => l.startsWith(`${selector} {`));
  if (!line) throw new Error(`no rule for ${selector}`);
  return line;
};

describe("fs4_strip_on_top", () => {
  beforeEach(() => {
    __resetTrailResolves();
    useRightPanelStore.setState({ changes: false, preview: false, artifact: false, focusRequest: 0 });
    usePreviewPopOut.setState({ open: false, carriedLive: null });
    useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  });

  it("fs4_strip_on_top: with a sub-terminal the strip is a horizontal tablist at the top of the terminal area, and the docked panel comes right after the terminal area", async () => {
    useTabStore.getState().addTab();
    render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const tabId = useTabStore.getState().activeTabId;
    // One view: no strip, as before.
    expect(screen.queryByRole("tablist", { name: /^Terminals in / })).toBeNull();

    act(() => openExclusive("changes"));
    const panel = await screen.findByRole("complementary", { name: "Changes" });
    addView(tabId, "tests");

    const strip = screen.getByRole("tablist", { name: /^Terminals in / });
    expect(strip.getAttribute("aria-orientation")).toBe("horizontal");
    // In the terminal area's column, first, above the content.
    const content = document.getElementById(SUB_TERMINAL_CONTENT_ID)!;
    const column = content.parentElement!;
    const area = column.parentElement!;
    expect(area.style.minWidth).toBe("320px");
    expect(strip.parentElement).toBe(column);
    expect(column.firstElementChild).toBe(strip);
    expect(strip.compareDocumentPosition(content) & FOLLOWS).toBeTruthy();
    expect(content.contains(strip)).toBe(false);
    expect(document.querySelectorAll(".subterm-strip")).toHaveLength(1);
    // Nothing sits between the terminal area and the docked panel.
    expect(area.nextElementSibling).toBe(panel);
    // The same with Preview docked in its place.
    act(() => openExclusive("preview"));
    const preview = await screen.findByRole("complementary", { name: "Preview" });
    expect(area.nextElementSibling).toBe(preview);
    // No fixed width; a small fixed height, laid out in a row along the terminal's top edge.
    expect(strip.style.width).toBe("");
    const rule = cssRule(".subterm-strip");
    expect(rule).toMatch(/flex-direction: row;/);
    expect(Number(/[^-]height: (\d+)px;/.exec(rule)![1])).toBeLessThanOrEqual(40);
    expect(rule).toMatch(/border-bottom: 1px solid var\(--border\);/);
    expect(rule).not.toMatch(/border-left/);
  });

  it("fs4_strip_on_top: the strip comes first, then the not-typed notice, then the shown terminal", async () => {
    useTabStore.getState().addTab();
    render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const tabId = useTabStore.getState().activeTabId;
    let id = "";
    act(() => { id = useTabStore.getState().addView(tabId, { name: "npm", cwd: null, focus: true })!; });
    act(() => useOpenStatus.setState({ byView: { [`${tabId}/${id}`]: { status: "not-typed", firstWord: "npm", line: "npm run dev", why: "x", paneId: "p" } } }));

    const strip = screen.getByRole("tablist", { name: /^Terminals in / });
    const notice = screen.getByRole("status");
    const content = document.getElementById(SUB_TERMINAL_CONTENT_ID)!;
    expect(notice.parentElement).toBe(content.parentElement);
    expect(strip.parentElement).toBe(content.parentElement);
    expect(strip.compareDocumentPosition(notice) & FOLLOWS).toBeTruthy();
    expect(notice.compareDocumentPosition(content) & FOLLOWS).toBeTruthy();
    expect(strip.contains(notice)).toBe(false);
  });
});

describe("fs4_entry_in_one_row", () => {
  it("fs4_entry_in_one_row: each entry is one row, the mascot then the name; a long name truncates at a maximum width with its full text in the tooltip", () => {
    const long = "a very long sub-terminal name that never fits one tab";
    addView("a", "one", "/work/one");
    addView("a", long, "/work/long");
    render(<SubTerminalStrip tabId="a" />);

    for (const e of entries()) {
      const mascot = e.querySelector(".subterm-agent svg.tab-mascot")!;
      const name = e.querySelector(".subterm-name")!;
      expect(mascot).not.toBeNull();
      expect(mascot.compareDocumentPosition(name) & FOLLOWS).toBeTruthy();
    }
    // The text is whole; the stylesheet truncates it, and the tooltip carries it.
    const entry = entries()[2];
    expect(entry.querySelector(".subterm-name")!.textContent).toBe(long);
    expect(entry.getAttribute("title")).toBe(`${long} — /work/long`);
    // One row: the mascot beside the name, not over it.
    const row = cssRule(".subterm-entry");
    expect(row).toMatch(/display: flex;/);
    expect(row).toMatch(/flex-direction: row;/);
    expect(row).toMatch(/align-items: center;/);
    const name = cssRule(".subterm-name");
    expect(name).toMatch(/max-width: \d+px;/);
    expect(name).toMatch(/overflow: hidden;/);
    expect(name).toMatch(/text-overflow: ellipsis;/);
    expect(name).toMatch(/white-space: nowrap;/);
    // The selected entry's accent bar runs along its bottom edge.
    const bar = cssRule('.subterm-entry[aria-selected="true"]::after');
    expect(bar).toMatch(/left: \d+px; right: \d+px; bottom: 0; height: 2px;/);
    expect(bar).toMatch(/background: var\(--accent\);/);
  });
});

describe("fs1_order_and_names", () => {
  it("fs1_order_and_names: own view first, then viewOrder; a long name truncates and its full text is the title", () => {
    const long = "a very long sub-terminal name that never fits the narrow strip";
    const one = addView("a", "one", "/work/one");
    const two = addView("a", long, "/work/long");
    render(<SubTerminalStrip tabId="a" />);

    expect(tab("a").viewOrder).toEqual(["own", one, two]);
    const names = entries().map((e) => e.querySelector(".subterm-name")!.textContent);
    expect(names).toEqual(["api", "one", long]);
    // The text is whole; the stylesheet truncates it with an ellipsis.
    const entry = entries()[2];
    expect(entry.getAttribute("title")).toBe(`${long} — /work/long`);
    const css = readFileSync(resolve(__dirname, "../SubTerminalStrip.css"), "utf8");
    const rule = /\.subterm-name \{([^}]+)\}/.exec(css)![1];
    expect(rule).toMatch(/overflow: hidden/);
    expect(rule).toMatch(/text-overflow: ellipsis/);
    expect(rule).toMatch(/white-space: nowrap/);
    // The icon comes before the name.
    const iconEl = icon(entry);
    expect(iconEl.compareDocumentPosition(entry.querySelector(".subterm-name")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(iconEl.querySelector("svg.tab-mascot")).not.toBeNull();
  });
});

describe("fs1_icon_animates_when_working", () => {
  it("fs1_icon_animates_when_working: a working view's icon animates; idle and agentless views' icons are still", () => {
    const working = addView("a", "working");
    const idle = addView("a", "idle");
    addView("a", "plain");
    givePty("a", working, 11);
    givePty("a", idle, 12);
    agents({ 11: "working", 12: "ready" });
    render(<SubTerminalStrip tabId="a" />);

    const [own, w, i, p] = entries();
    expect(icon(w).classList.contains(ANIMATING)).toBe(true);
    expect(icon(w).getAttribute("data-agent-state")).toBe("working");
    expect(icon(i).classList.contains(ANIMATING)).toBe(false);
    expect(icon(i).getAttribute("data-agent-state")).toBe("ready");
    // No agent: a still, dim icon.
    for (const e of [own, p]) {
      expect(icon(e).classList.contains(ANIMATING)).toBe(false);
      expect(icon(e).getAttribute("data-agent-state")).toBe("none");
      expect(icon(e).querySelector("svg")!.style.opacity).toBe("0.6");
    }
    expect(icon(w).querySelector("svg")!.style.opacity).toBe("1");

    // It stops when the agent does.
    agents({ 11: "finished", 12: "ready" });
    expect(icon(entries()[1]).classList.contains(ANIMATING)).toBe(false);
  });
});

describe("fs2_running_task", () => {
  const css = () => readFileSync(resolve(__dirname, "../SubTerminalStrip.css"), "utf8");
  /** The declarations of the rule with exactly this selector, outside any media query. */
  const rule = (selector: string) => {
    const line = css().split("\n").find((l) => l.startsWith(`${selector} {`));
    if (!line) throw new Error(`no rule for ${selector}`);
    return line;
  };
  const RING = '.subterm-agent-mark[data-state="working"]';

  it("fs2_ring_turns_while_working: a working view's mascot bobs inside a turning ring; an idle view has no ring", () => {
    const working = addView("a", "working");
    const idle = addView("a", "idle");
    givePty("a", working, 11);
    givePty("a", idle, 12);
    agents({ 11: "working", 12: "ready" });
    render(<SubTerminalStrip tabId="a" />);

    const [, w, i] = entries();
    expect(icon(w).classList.contains(ANIMATING)).toBe(true);
    expect(mark(w)!.matches(RING)).toBe(true);
    expect(mark(i)).toBeNull();
    // The ring turns, the mascot bobs, and the icon holding both stays put.
    expect(rule(`.${ANIMATING} ${RING}`)).toMatch(/animation: subterm-spin [\d.]+s linear infinite/);
    expect(rule(`.${ANIMATING} svg`)).toMatch(/animation: subterm-agent-work/);
    expect(css()).not.toMatch(new RegExp(`\\.${ANIMATING} \\{`));
    // It sits over the mascot: hovering still shows the entry's own tooltip.
    expect(rule(RING)).toMatch(/pointer-events: none/);
    // It goes when the task ends.
    agents({ 11: "finished", 12: "ready" });
    expect(mark(entries()[1])).toBeNull();
  });

  it("fs2_ring_still_under_reduced_motion: the ring shows and nothing moves", () => {
    reducedMotion = true;
    const working = addView("a", "working");
    givePty("a", working, 11);
    agents({ 11: "working" });
    render(<SubTerminalStrip tabId="a" />);

    expect(icon(entries()[1]).classList.contains(ANIMATING)).toBe(false);
    expect(mark(entries()[1])!.matches(RING)).toBe(true);
    expect(rule(RING)).not.toMatch(/animation/);
    expect(css()).toContain(
      `@media (prefers-reduced-motion: reduce) { .${ANIMATING} svg, .${ANIMATING} ${RING} { animation: none; } }`,
    );
  });
});

describe("fs1_waiting_mark", () => {
  it("fs1_waiting_mark: a needsYou pane shows the waiting mark and label, and outranks working in one view", () => {
    const id = addView("a", "tests");
    const [first] = findAllPanes(tab("a").views[id].root);
    act(() => useTabStore.getState().splitPane("a", first.id, "horizontal"));
    const [p1, p2] = findAllPanes(tab("a").views[id].root);
    act(() => useTabStore.getState().setPtyId(p1.id, 21));
    act(() => useTabStore.getState().setPtyId(p2.id, 22));
    agents({ 21: "working", 22: "needsYou" });
    render(<SubTerminalStrip tabId="a" />);

    const entry = entries()[1];
    expect(icon(entry).getAttribute("data-agent-state")).toBe("needsYou");
    expect(icon(entry).classList.contains(ANIMATING)).toBe(false);
    const m = mark(entry)!;
    expect(m.getAttribute("data-state")).toBe("needsYou");
    expect(m.getAttribute("aria-label")).toBe("waiting for you");
    expect(m.getAttribute("title")).toBe("Waiting for you");
    expect(entry.getAttribute("aria-label")).toBe("tests, waiting for you");
    // Answered: back to working, the mark goes.
    agents({ 21: "working", 22: "working" });
    expect(mark(entries()[1])!.getAttribute("data-state")).toBe("working");
    expect(entries()[1].getAttribute("aria-label")).toBe("tests, working");
  });
});

describe("fs1_click_shows_view", () => {
  it("fs1_click_shows_view: a click shows the view and focuses its terminal; Close in its menu requests the close", () => {
    const tests = addView("a", "tests");
    render(<SubTerminalStrip tabId="a" />);

    fireEvent.click(entries()[1]);
    expect(tab("a").shownView).toBe(tests);
    expect(focusActiveTerminal).toHaveBeenCalledTimes(1);

    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener("request-close-view", on);
    try {
      act(() => useTabStore.getState().showView("a", "own"));
      fireEvent.contextMenu(entries()[1]);
      fireEvent.click(screen.getByRole("menuitem", { name: "Close tests" }));
    } finally {
      window.removeEventListener("request-close-view", on);
    }
    expect(seen).toEqual([{ tabId: "a", viewId: tests }]);
    expect(tab("a").shownView).toBe("own");
  });
});

describe("fs1_keys_and_roles", () => {
  it("fs1_keys_and_roles: tabs with aria-selected and a label with their state; up and down move the roving focus", () => {
    const tests = addView("a", "tests");
    const dev = addView("a", "dev");
    givePty("a", "own", 30);
    givePty("a", tests, 31);
    givePty("a", dev, 32);
    agents({ 30: "waiting", 31: "working", 32: "needsYou" });
    render(<SubTerminalStrip tabId="a" />);

    const all = entries();
    expect(all.every((e) => e.getAttribute("role") === "tab")).toBe(true);
    expect(all.map((e) => e.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    // The own view has an agent, so it is the lead (story FS3).
    expect(all.map((e) => e.getAttribute("aria-label"))).toEqual(["api, lead agent, idle", "tests, working", "dev, waiting for you"]);
    expect(all.every((e) => e.getAttribute("aria-controls") === SUB_TERMINAL_CONTENT_ID)).toBe(true);

    act(() => all[0].focus());
    fireEvent.keyDown(all[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(entries()[0]);
    fireEvent.keyDown(entries()[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(entries()[1]);
    expect(entries().map((e) => e.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    fireEvent.keyDown(entries()[1], { key: "ArrowDown" });
    expect(document.activeElement).toBe(entries()[2]);
    fireEvent.keyDown(entries()[2], { key: "ArrowDown" });
    expect(document.activeElement).toBe(entries()[2]);
    fireEvent.keyDown(entries()[2], { key: "ArrowUp" });
    expect(document.activeElement).toBe(entries()[1]);
    // Moving focus shows nothing.
    expect(tab("a").shownView).toBe("own");
  });

  it("fs1_keys_and_roles: a view with no agent is labelled by its name; a typed command's state joins the label", () => {
    const npm = addView("a", "npm");
    act(() => useOpenStatus.setState({ byView: { [`a/${npm}`]: { status: "starting", firstWord: "npm", line: "npm run dev", why: null, paneId: "p" } } }));
    render(<SubTerminalStrip tabId="a" />);
    expect(entries().map((e) => e.getAttribute("aria-label"))).toEqual(["api", "npm, starting"]);
    expect(within(entries()[1]).getByLabelText("starting")).toBeTruthy();
  });

  it("fs1_keys_and_roles: ⌘[ and ⌘] still switch views", async () => {
    useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
    useTabStore.getState().addTab();
    render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const tabId = useTabStore.getState().activeTabId;
    const one = addView(tabId, "one");
    const mac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
    const press = (key: "[" | "]") => act(() => {
      fireEvent.keyDown(window, mac
        ? { key, code: key === "[" ? "BracketLeft" : "BracketRight", metaKey: true }
        : { key: key === "[" ? "{" : "}", code: key === "[" ? "BracketLeft" : "BracketRight", ctrlKey: true, shiftKey: true });
    });

    press("]");
    expect(tab(tabId).shownView).toBe(one);
    expect(entries().map((e) => e.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    press("[");
    expect(tab(tabId).shownView).toBe("own");
    expect(focusActiveTerminal).toHaveBeenCalled();
  });
});

describe("fs1_reduced_motion", () => {
  it("fs1_reduced_motion: under prefers-reduced-motion no icon animates, and the marks remain", () => {
    reducedMotion = true;
    const build = addView("a", "build");
    const asking = addView("a", "asking");
    givePty("a", build, 41);
    givePty("a", asking, 42);
    agents({ 41: "working", 42: "needsYou" });
    render(<SubTerminalStrip tabId="a" />);

    const [, w, n] = entries();
    expect(icon(w).getAttribute("data-agent-state")).toBe("working");
    expect(icon(w).classList.contains(ANIMATING)).toBe(false);
    expect(mark(w)!.getAttribute("data-state")).toBe("working");
    expect(w.getAttribute("aria-label")).toBe("build, working");
    expect(mark(n)!.getAttribute("data-state")).toBe("needsYou");
    expect(n.getAttribute("aria-label")).toBe("asking, waiting for you");
    expect(document.querySelectorAll(`.${ANIMATING}`)).toHaveLength(0);

    // The stylesheet stops the animation too.
    const css = readFileSync(resolve(__dirname, "../SubTerminalStrip.css"), "utf8");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*\.subterm-agent--animate[^}]*\{ animation: none; \}/);
  });
});


describe("fs4_keys", () => {
  it("fs4_keys: in the horizontal strip, arrow right and left move the roving focus, and Home and End go to the ends", () => {
    addView("a", "one");
    addView("a", "two");
    addView("a", "three");
    render(<SubTerminalStrip tabId="a" />);
    expect(screen.getByRole("tablist").getAttribute("aria-orientation")).toBe("horizontal");

    act(() => entries()[0].focus());
    fireEvent.keyDown(entries()[0], { key: "ArrowLeft" });
    expect(document.activeElement).toBe(entries()[0]);
    fireEvent.keyDown(entries()[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(entries()[1]);
    fireEvent.keyDown(entries()[1], { key: "ArrowRight" });
    expect(document.activeElement).toBe(entries()[2]);
    fireEvent.keyDown(entries()[2], { key: "ArrowLeft" });
    expect(document.activeElement).toBe(entries()[1]);
    expect(entries().map((e) => e.getAttribute("tabindex"))).toEqual(["-1", "0", "-1", "-1"]);
    fireEvent.keyDown(entries()[1], { key: "End" });
    expect(document.activeElement).toBe(entries()[3]);
    fireEvent.keyDown(entries()[3], { key: "ArrowRight" });
    expect(document.activeElement).toBe(entries()[3]);
    fireEvent.keyDown(entries()[3], { key: "Home" });
    expect(document.activeElement).toBe(entries()[0]);
    // Up and down still move it.
    fireEvent.keyDown(entries()[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(entries()[1]);
    fireEvent.keyDown(entries()[1], { key: "ArrowUp" });
    expect(document.activeElement).toBe(entries()[0]);
    // Moving the focus shows nothing.
    expect(tab("a").shownView).toBe("own");
  });

  it("fs4_keys: ⌘[ and ⌘] still switch views, and the strip on top follows", async () => {
    useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
    useTabStore.getState().addTab();
    render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const tabId = useTabStore.getState().activeTabId;
    const one = addView(tabId, "one");
    const two = addView(tabId, "two");
    const mac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
    const press = (key: "[" | "]") => act(() => {
      fireEvent.keyDown(window, mac
        ? { key, code: key === "[" ? "BracketLeft" : "BracketRight", metaKey: true }
        : { key: key === "[" ? "{" : "}", code: key === "[" ? "BracketLeft" : "BracketRight", ctrlKey: true, shiftKey: true });
    });
    const strip = () => screen.getByRole("tablist", { name: /^Terminals in / });
    const selected = () => entries().map((e) => e.getAttribute("aria-selected"));

    expect(strip().getAttribute("aria-orientation")).toBe("horizontal");
    press("]");
    expect(tab(tabId).shownView).toBe(one);
    expect(selected()).toEqual(["false", "true", "false"]);
    press("]");
    expect(tab(tabId).shownView).toBe(two);
    press("[");
    press("[");
    expect(tab(tabId).shownView).toBe("own");
    expect(selected()).toEqual(["true", "false", "false"]);
    expect(focusActiveTerminal).toHaveBeenCalled();
  });
});

describe("story FS4: more left and right", () => {
  /** The scroller is 200 px wide and each entry 50 px, so four fit. */
  const size = { client: 200, entry: 50 };
  let resized: (() => void)[] = [];
  beforeEach(() => {
    size.client = 200;
    resized = [];
    const scroller = (el: Element) => el.hasAttribute("data-sub-scroller");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true, get() { return scroller(this) ? size.client : 0; },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
      configurable: true, get() { return scroller(this) ? this.children.length * size.entry : 0; },
    });
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) { resized.push(cb); }
      observe() {}
      disconnect() {}
    });
  });
  afterEach(() => {
    for (const key of ["clientWidth", "scrollWidth"]) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
    vi.unstubAllGlobals();
  });
  const scroller = () => document.querySelector<HTMLElement>("[data-sub-scroller]")!;
  /** [more left, more right] */
  const flags = () => [scroller().hasAttribute("data-more-left"), scroller().hasAttribute("data-more-right")];
  const scrollTo = (left: number) => { scroller().scrollLeft = left; fireEvent.scroll(scroller()); };

  it("fs4_more_left_and_right: at the start more right, in the middle both, at the end more left; a scroll updates them", () => {
    for (const name of ["one", "two", "three", "four", "five", "six"]) addView("a", name);
    render(<SubTerminalStrip tabId="a" />);

    // Six entries, 300 px, in 200.
    expect(flags()).toEqual([false, true]);
    scrollTo(50);
    expect(flags()).toEqual([true, true]);
    scrollTo(100);
    expect(flags()).toEqual([true, false]);
    scrollTo(0);
    expect(flags()).toEqual([false, true]);
    // The vertical flags are gone.
    expect(scroller().hasAttribute("data-more-above") || scroller().hasAttribute("data-more-below")).toBe(false);
  });

  it("fs4_more_left_and_right: no flag while the entries fit; adding, closing and resizing update them without a scroll", () => {
    addView("a", "one");
    addView("a", "two");
    render(<SubTerminalStrip tabId="a" />);
    expect(flags()).toEqual([false, false]);
    addView("a", "three");
    addView("a", "four");
    expect(flags()).toEqual([false, false]);
    // One more than fits.
    const five = addView("a", "five");
    expect(flags()).toEqual([false, true]);
    // Closed, they fit again.
    act(() => useTabStore.getState().closeView("a", five));
    expect(flags()).toEqual([false, false]);
    // A narrower window hides one.
    size.client = 150;
    act(() => resized.forEach((cb) => cb()));
    expect(flags()).toEqual([false, true]);
  });

  it("fs4_fade_rules: the stylesheet fades the right edge for more right, the left for more left, and both for both", () => {
    const fade = (flags: string) => /--subterm-fade: ([^;]+);/.exec(cssRule(`.subterm-scroller${flags}`))![1];
    expect(fade("[data-more-right]")).toBe("linear-gradient(to right, #000 calc(100% - 24px), transparent)");
    expect(fade("[data-more-left]")).toBe("linear-gradient(to left, #000 calc(100% - 24px), transparent)");
    expect(fade("[data-more-left][data-more-right]")).toBe("linear-gradient(to right, transparent, #000 24px, #000 calc(100% - 24px), transparent)");
    // The scroller masks with it, the WebKit spelling too, and masks nothing with no flag.
    const base = cssRule(".subterm-scroller");
    expect(base).toContain("-webkit-mask-image: var(--subterm-fade, none);");
    expect(base).toMatch(/[^-]mask-image: var\(--subterm-fade, none\);/);
    // It scrolls sideways, with no scrollbar.
    expect(base).toMatch(/overflow-x: auto;/);
    expect(base).toMatch(/overflow-y: hidden;/);
    expect(base).toMatch(/scrollbar-width: none;/);
    // The vertical fades are gone.
    expect(stylesheet()).not.toMatch(/data-more-(above|below)/);
  });
});
