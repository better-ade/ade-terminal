import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Story FS1: a tab's views sit in a vertical strip beside the terminal, left
 * of the docked panel (story FS2), and each entry carries the agent mascot,
 * which animates while the view's agent is working. The strip's older behaviour
 * (flash, announcer, notice, closing) is in SubTerminalStrip.test.tsx.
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

describe("fs2_strip_left_of_docked_panel", () => {
  beforeEach(() => {
    __resetTrailResolves();
    useRightPanelStore.setState({ changes: false, preview: false, artifact: false, focusRequest: 0 });
    usePreviewPopOut.setState({ open: false, carriedLive: null });
    useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  });

  it("fs2_strip_left_of_docked_panel: with a sub-terminal the strip is a vertical tablist between the terminal and the docked panel, and no strip sits above the terminal", async () => {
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
    expect(strip.getAttribute("aria-orientation")).toBe("vertical");
    // In the window's row, right after the terminal area and before the docked panel.
    const row = strip.parentElement!;
    const content = document.getElementById(SUB_TERMINAL_CONTENT_ID)!;
    const besideTerminal = (docked: HTMLElement) => {
      expect(row.contains(docked)).toBe(true);
      expect(strip.previousElementSibling!.contains(content)).toBe(true);
      expect(strip.compareDocumentPosition(docked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    };
    besideTerminal(panel);
    // The same with Preview docked in its place.
    act(() => openExclusive("preview"));
    besideTerminal(await screen.findByRole("complementary", { name: "Preview" }));
    // No horizontal strip: the terminal's column holds no tab list, and there is one strip.
    expect(content.parentElement!.querySelector('[role="tablist"]')).toBeNull();
    expect(content.contains(strip)).toBe(false);
    expect(document.querySelectorAll(".subterm-strip")).toHaveLength(1);
  });

  it("fs2_strip_left_of_docked_panel: the not-typed notice stays above the shown terminal, outside the strip", async () => {
    useTabStore.getState().addTab();
    render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const tabId = useTabStore.getState().activeTabId;
    let id = "";
    act(() => { id = useTabStore.getState().addView(tabId, { name: "npm", cwd: null, focus: true })!; });
    act(() => useOpenStatus.setState({ byView: { [`${tabId}/${id}`]: { status: "not-typed", firstWord: "npm", line: "npm run dev", why: "x", paneId: "p" } } }));

    const notice = screen.getByRole("status");
    const content = document.getElementById(SUB_TERMINAL_CONTENT_ID)!;
    expect(notice.parentElement).toBe(content.parentElement);
    expect(notice.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("tablist", { name: /^Terminals in / }).contains(notice)).toBe(false);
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
    // The icon sits over the name.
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

describe("story FS3: more above and below", () => {
  /** The scroller is 200 px tall and each entry 50 px, so four fit. */
  const size = { client: 200, entry: 50 };
  let resized: (() => void)[] = [];
  beforeEach(() => {
    size.client = 200;
    resized = [];
    const scroller = (el: Element) => el.hasAttribute("data-sub-scroller");
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true, get() { return scroller(this) ? size.client : 0; },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true, get() { return scroller(this) ? this.children.length * size.entry : 0; },
    });
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) { resized.push(cb); }
      observe() {}
      disconnect() {}
    });
  });
  afterEach(() => {
    for (const key of ["clientHeight", "scrollHeight"]) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
    vi.unstubAllGlobals();
  });
  const scroller = () => document.querySelector<HTMLElement>("[data-sub-scroller]")!;
  /** [more above, more below] */
  const flags = () => [scroller().hasAttribute("data-more-above"), scroller().hasAttribute("data-more-below")];
  const scrollTo = (top: number) => { scroller().scrollTop = top; fireEvent.scroll(scroller()); };
  const css = () => readFileSync(resolve(__dirname, "../SubTerminalStrip.css"), "utf8");
  const rule = (selector: string) => {
    const line = css().split("\n").find((l) => l.startsWith(`${selector} {`));
    if (!line) throw new Error(`no rule for ${selector}`);
    return line;
  };

  it("fs3_more_below_and_above: at the top more below, in the middle both, at the bottom more above; a scroll updates them", () => {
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
  });

  it("fs3_nothing_fades_when_it_fits: no flag while the entries fit; adding, closing and resizing update them without a scroll", () => {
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
    // A shorter window hides one.
    size.client = 150;
    act(() => resized.forEach((cb) => cb()));
    expect(flags()).toEqual([false, true]);
  });

  it("fs3_fade_rules: the stylesheet fades the bottom edge for more below, the top for more above, and both for both", () => {
    const fade = (flags: string) => /--subterm-fade: ([^;]+);/.exec(rule(`.subterm-scroller${flags}`))![1];
    expect(fade("[data-more-below]")).toBe("linear-gradient(to bottom, #000 calc(100% - 24px), transparent)");
    expect(fade("[data-more-above]")).toBe("linear-gradient(to top, #000 calc(100% - 24px), transparent)");
    expect(fade("[data-more-above][data-more-below]")).toBe("linear-gradient(transparent, #000 24px, #000 calc(100% - 24px), transparent)");
    // The scroller masks with it, the WebKit spelling too, and masks nothing with no flag.
    const base = rule(".subterm-scroller");
    expect(base).toContain("-webkit-mask-image: var(--subterm-fade, none);");
    expect(base).toMatch(/[^-]mask-image: var\(--subterm-fade, none\);/);
  });
});
