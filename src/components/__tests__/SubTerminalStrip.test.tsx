import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The real useTerminal, with xterm and the backend faked: a terminal's
// focus() focuses its own textarea, so document.activeElement says which
// pane has the keyboard.
const h = vi.hoisted(() => {
  let nextPty = 1;
  const invoke = vi.fn(async (cmd: string) => (cmd === "create_pty" ? nextPty++ : (null as unknown)));
  class FakeTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    element: HTMLElement | undefined = undefined;
    textarea: HTMLTextAreaElement | undefined = undefined;
    buffer = { active: { length: 0, getLine: () => undefined } };
    constructor(options: Record<string, unknown>) { this.options = { scrollSensitivity: 1, ...options }; }
    open(parent: HTMLElement) {
      this.element = document.createElement("div");
      this.textarea = document.createElement("textarea");
      this.textarea.className = "xterm-helper-textarea";
      this.element.appendChild(this.textarea);
      parent.appendChild(this.element);
    }
    loadAddon(addon: { activate: (t: unknown) => void }) { addon.activate(this); }
    write() {}
    writeln() {}
    focus() { this.textarea?.focus(); }
    refresh() {}
    dispose() {}
    onData() { return { dispose() {} }; }
    onResize() { return { dispose() {} }; }
    attachCustomKeyEventHandler() {}
  }
  class Addon {
    activate() {}
    dispose() {}
    onContextLoss() { return { dispose() {} }; }
    fit() {}
    proposeDimensions() { return { cols: 80, rows: 24 }; }
  }
  return { invoke, FakeTerminal, Addon };
});
vi.mock("@xterm/xterm", () => ({ Terminal: h.FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: h.Addon }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: h.Addon }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: h.Addon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: h.Addon }));
vi.mock("@xterm/addon-image", () => ({ ImageAddon: h.Addon }));
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: h.Addon }));
vi.mock("../../lib/terminalFileLinks", () => ({ registerFileLinks: () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke, Channel: class { onmessage: unknown = null; } }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.0.0" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));

import SubTerminalStrip, { SubTerminalAnnouncer, SubTerminalTypedNotice, SUB_TERMINAL_CONTENT_ID } from "../SubTerminalStrip";
import { useTerminal, destroyInstance, stopIdlePolling } from "../../hooks/useTerminal";
import { useGuardedClose } from "../../hooks/useGuardedClose";
import ConfirmDialog from "../ConfirmDialog";
import { useAgentTrackerStore } from "../../stores/agentTrackerStore";
import { useAgentStatusStore, type AgentState } from "../../stores/agentStatusStore";
import { useTabStore, ownViewOnly, findAllPanes, shownView, type Tab, type PaneNode } from "../../stores/tabStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { usePaneCwd } from "../../stores/paneMetaStore";
import { useOpenStatus } from "../../lib/terminalOpen";

const leaf = (id: string): PaneNode => ({ type: "pane", pane: { id, ptyId: null } });
// "Terminal" tabs show their folder's name: the own view's pane a1 is in /code/api.
const terminalTab = (id: string, paneId: string): Tab => ({ id, name: "Terminal", ...ownViewOnly(leaf(paneId), paneId) });
const tab = (id: string) => useTabStore.getState().tabs.find((t) => t.id === id)!;
const addView = (tabId: string, name: string, cwd: string | null = null, focus = false) => {
  let id = "";
  act(() => { id = useTabStore.getState().addView(tabId, { name, cwd, focus })!; });
  return id;
};
const entries = () => screen.getAllByRole("tab");
const live = () => document.querySelector('[aria-live="polite"]')!;

/** One pane's terminal, mounted through the real hook. */
function Pane({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useTerminal(id, ref);
  return <div ref={ref} data-pane={id} />;
}
/** The strip over the shown view's panes, keyed by position as PaneContainer keys them. */
function TabScreen({ tabId }: { tabId: string }) {
  const t = useTabStore((s) => s.tabs.find((x) => x.id === tabId))!;
  const panes = findAllPanes(shownView(t).root);
  return (
    <>
      <SubTerminalStrip tabId={tabId} />
      <div id={SUB_TERMINAL_CONTENT_ID}>{panes.map((p, i) => <Pane key={i} id={p.id} />)}</div>
    </>
  );
}
/** The pane whose terminal has the keyboard, if any. */
const focusedPane = () => (document.activeElement as HTMLElement | null)?.closest("[data-pane]")?.getAttribute("data-pane") ?? null;

let frames: FrameRequestCallback[] = [];
/** Let every pending attach finish: microtasks, then queued frames, repeatedly. */
async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => { for (const cb of frames.splice(0)) cb(0); });
  }
}
/** Real terminals mount only in these tests: a layout, frames and no banner. */
function withTerminals() {
  frames = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
  for (const key of ["offsetWidth", "offsetHeight"]) {
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => 600 });
  }
  useSettingsStore.setState({ gpuRendering: false, showBanner: false });
}

let reducedMotion = false;

beforeEach(() => {
  reducedMotion = false;
  window.matchMedia = vi.fn((query: string) => ({
    matches: query.includes("prefers-reduced-motion") && reducedMotion,
    media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  usePaneCwd.setState({ cwds: { a1: "/code/api", b1: "/code/web" } });
  useTabStore.setState({ tabs: [terminalTab("a", "a1"), terminalTab("b", "b1")], activeTabId: "a", closedTabs: [] });
});
afterEach(async () => {
  useAgentTrackerStore.setState({ sessions: [] });
  const panes = useTabStore.getState().tabs.flatMap((t) => t.viewOrder.flatMap((v) => findAllPanes(t.views[v].root)));
  cleanup();
  vi.useRealTimers();
  for (const p of panes) destroyInstance(p.id);
  stopIdlePolling();
  vi.unstubAllGlobals();
  for (const key of ["offsetWidth", "offsetHeight"]) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
});

describe("when the strip shows", () => {
  it("the strip shows only while the tab has a sub-terminal", () => {
    render(<SubTerminalStrip tabId="a" />);
    expect(screen.queryByRole("tablist")).toBeNull();

    addView("a", "tests");
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(entries()).toHaveLength(2);
  });
});

describe("entries", () => {
  it("the own entry is pinned, shows the tab label and has no close button", () => {
    addView("a", "tests");
    addView("a", "dev server");
    render(<SubTerminalStrip tabId="a" />);

    const [own] = entries();
    expect(own.textContent).toBe("api");
    expect(own.getAttribute("title")).toBe("api — /code/api");
    expect(within(own).queryByRole("button")).toBeNull();
    // Pinned: outside the part of the strip that scrolls.
    const scroller = document.querySelector("[data-sub-scroller]")!;
    expect(scroller.contains(own)).toBe(false);
    expect(entries().slice(1).every((e) => scroller.contains(e))).toBe(true);

    // Renaming the tab renames the entry.
    act(() => useTabStore.getState().renameTab("a", "backend"));
    expect(entries()[0].textContent).toBe("backend");
  });

  it("a sub-terminal entry shows its name and tooltip, never a command", () => {
    const id = addView("a", "dev server", "/work/api");
    render(<SubTerminalStrip tabId="a" />);

    const entry = entries()[1];
    expect(entry.textContent).toBe("dev server");
    expect(entry.getAttribute("title")).toBe("dev server — /work/api");
    // Once its shell reports a folder, the tooltip follows it.
    const paneId = tab("a").views[id].activePaneId;
    act(() => usePaneCwd.getState().setCwd(paneId, "/work/api/src"));
    expect(entries()[1].getAttribute("title")).toBe("dev server — /work/api/src");
    // Nothing on the strip but names and folders.
    const strip = screen.getByRole("tablist");
    expect(strip.textContent).toBe("apidev server");
  });

  it("a tooltip says Opened from the spawner, and the tab's label for an own spawn", () => {
    let fromOwn = "";
    let fromSub = "";
    act(() => { fromOwn = useTabStore.getState().addView("a", { name: "dev server", cwd: "/work/api", spawnedBy: "own" })!; });
    act(() => { fromSub = useTabStore.getState().addView("a", { name: "tests", cwd: "/work/api", spawnedBy: fromOwn })!; });
    render(<SubTerminalStrip tabId="a" />);
    expect(fromSub).not.toBe("");
    // The first line is the entry's own tooltip, unchanged.
    expect(entries()[1].getAttribute("title")).toBe("dev server — /work/api\nOpened from api");
    expect(entries()[2].getAttribute("title")).toBe("tests — /work/api\nOpened from dev server");
  });

  it("a sub-terminal with no spawner has no Opened from line", () => {
    addView("a", "dev server", "/work/api");
    render(<SubTerminalStrip tabId="a" />);
    expect(entries()[1].getAttribute("title")).toBe("dev server — /work/api");
    expect(entries()[0].getAttribute("title")).toBe("api — /code/api");
  });
});

describe("showing", () => {
  it("showing a view focuses its active pane", async () => {
    withTerminals();
    // A sub-terminal split in two whose FIRST pane is active: seating both
    // panes must not hand the keyboard to the last one seated.
    const id = addView("a", "tests");
    const [first] = findAllPanes(tab("a").views[id].root);
    act(() => useTabStore.getState().splitPane("a", first.id, "horizontal"));
    const second = findAllPanes(tab("a").views[id].root)[1];
    act(() => useTabStore.getState().setActivePaneInTab("a", first.id));
    render(<TabScreen tabId="a" />);
    await settle();
    expect(focusedPane()).toBe("a1");

    // First show: the view's terminals don't exist yet.
    fireEvent.click(entries()[1]);
    await settle();
    expect(tab("a").shownView).toBe(id);
    expect(focusedPane()).toBe(first.id);
    expect(focusedPane()).not.toBe(second.id);

    fireEvent.click(entries()[0]);
    await settle();
    expect(focusedPane()).toBe("a1");

    // Shown again: its terminals exist, detached, and are seated again.
    fireEvent.click(entries()[1]);
    await settle();
    expect(focusedPane()).toBe(first.id);

    // The same on a split tab's own view: its active pane, not the last seated.
    fireEvent.click(entries()[0]);
    await settle();
    act(() => useTabStore.getState().splitPane("a", "a1", "vertical"));
    act(() => useTabStore.getState().setActivePaneInTab("a", "a1"));
    fireEvent.click(entries()[1]);
    await settle();
    fireEvent.click(entries()[0]);
    await settle();
    expect(focusedPane()).toBe("a1");
  });
});

describe("accessibility", () => {
  it("the strip is a tablist with a roving tabindex", () => {
    const v1 = addView("a", "tests");
    addView("a", "dev server");
    act(() => useTabStore.getState().showView("a", v1));
    render(<SubTerminalStrip tabId="a" />);

    const list = screen.getByRole("tablist");
    expect(list.getAttribute("aria-label")).toBe("Terminals in api");
    const all = entries();
    expect(all.map((e) => e.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(all.map((e) => e.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(all.every((e) => e.getAttribute("aria-controls") === SUB_TERMINAL_CONTENT_ID)).toBe(true);
  });

  it("arrow, Home and End keys move focus without wrapping", async () => {
    withTerminals();
    addView("a", "one");
    addView("a", "two");
    render(<TabScreen tabId="a" />);
    await settle();
    const all = () => entries();

    act(() => all()[0].focus());
    fireEvent.keyDown(all()[0], { key: "ArrowLeft" });
    expect(document.activeElement).toBe(all()[0]);
    fireEvent.keyDown(all()[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(all()[1]);
    expect(all()[1].getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(all()[1], { key: "End" });
    expect(document.activeElement).toBe(all()[2]);
    fireEvent.keyDown(all()[2], { key: "ArrowRight" });
    expect(document.activeElement).toBe(all()[2]);
    fireEvent.keyDown(all()[2], { key: "Home" });
    expect(document.activeElement).toBe(all()[0]);
    // Moving focus shows nothing, and focus stays on the strip.
    await settle();
    expect(tab("a").shownView).toBe("own");
    expect(document.activeElement).toBe(all()[0]);
    expect(focusedPane()).toBeNull();

    // When focus leaves the strip, the selected entry is the way back in.
    fireEvent.keyDown(all()[0], { key: "ArrowRight" });
    expect(all().map((e) => e.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    act(() => (document.activeElement as HTMLElement).blur());
    expect(all().map((e) => e.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
  });

  it("Enter on the selected entry moves focus into its terminal", async () => {
    withTerminals();
    addView("a", "one");
    render(<TabScreen tabId="a" />);
    await settle();

    // Nothing changes view, so no terminal is seated: only the strip can hand focus over.
    act(() => entries()[0].focus());
    expect(focusedPane()).toBeNull();
    fireEvent.keyDown(entries()[0], { key: "Enter" });
    await settle();
    expect(tab("a").shownView).toBe("own");
    expect(focusedPane()).toBe("a1");
  });

  it("Enter and Space show the focused entry", async () => {
    withTerminals();
    const v1 = addView("a", "one");
    const v2 = addView("a", "two");
    render(<TabScreen tabId="a" />);
    await settle();

    act(() => entries()[1].focus());
    fireEvent.keyDown(entries()[1], { key: "Enter" });
    await settle();
    expect(tab("a").shownView).toBe(v1);
    expect(focusedPane()).toBe(tab("a").views[v1].activePaneId);

    act(() => entries()[2].focus());
    fireEvent.keyDown(entries()[2], { key: " " });
    await settle();
    expect(tab("a").shownView).toBe(v2);
    expect(focusedPane()).toBe(tab("a").views[v2].activePaneId);
  });
});

describe("closing from the strip", () => {
  /** The request-close-view events sent while `fn` runs. */
  const closeRequests = (fn: () => void) => {
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener("request-close-view", on);
    try { fn(); } finally { window.removeEventListener("request-close-view", on); }
    return seen;
  };

  /** Delete opens the entry's menu with Close focused; Enter on a focused button clicks it. */
  const closeByKeys = (entry: HTMLElement) => {
    fireEvent.keyDown(entry, { key: "Delete" });
    const item = screen.getByRole("menuitem", { name: /^Close / });
    expect(document.activeElement).toBe(item);
    fireEvent.click(item);
  };

  it("fs2_no_close_button: no entry has a close button, so a click or a middle click only ever shows it", () => {
    const tests = addView("a", "tests");
    const { container } = render(<SubTerminalStrip tabId="a" />);

    expect(within(container).queryAllByRole("button")).toEqual([]);
    expect(container.querySelector(".subterm-close")).toBeNull();
    expect(closeRequests(() => {
      fireEvent.click(entries()[1]);
      fireEvent(entries()[1], new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    })).toEqual([]);
    expect(tab("a").shownView).toBe(tests);
  });

  it("fs2_right_click_closes: the menu names the sub-terminal, and only its Close asks to close it", () => {
    const tests = addView("a", "tests");
    addView("a", "dev server");
    render(<SubTerminalStrip tabId="a" />);

    // Opening the menu closes nothing and shows nothing; nor does leaving it.
    expect(closeRequests(() => {
      expect(fireEvent.contextMenu(entries()[1], { clientX: 40, clientY: 60 })).toBe(false); // the webview's own menu is off
      expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Close tests"]);
      fireEvent.keyDown(window, { key: "Escape" });
    })).toEqual([]);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(tab("a").shownView).toBe("own");

    fireEvent.contextMenu(entries()[1], { clientX: 40, clientY: 60 });
    expect(closeRequests(() => fireEvent.click(screen.getByRole("menuitem", { name: "Close tests" }))))
      .toEqual([{ tabId: "a", viewId: tests }]);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(tab("a").shownView).toBe("own");

    // The tab's own terminal closes with its tab, not from the strip.
    fireEvent.contextMenu(entries()[0], { clientX: 40, clientY: 20 });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("after Delete closes an entry not in sight, focus moves to the entry on its left", async () => {
    addView("a", "one");
    addView("a", "two");
    function Closer() {
      useGuardedClose();
      return null;
    }
    render(<><Closer /><SubTerminalStrip tabId="a" /></>);

    // Shells not started yet: nothing runs, so Delete closes at once.
    act(() => entries()[2].focus());
    closeByKeys(entries()[2]);
    await settle();

    expect(entries().map((e) => e.textContent)).toEqual(["api", "one"]);
    expect(tab("a").shownView).toBe("own");
    expect(document.activeElement).toBe(entries()[1]);
  });

  /** App's guarded close with its dialog. */
  function CloserWithDialog() {
    const { confirmDialog, setConfirmDialog } = useGuardedClose();
    return confirmDialog ? (
      <ConfirmDialog title={confirmDialog.title} message={confirmDialog.message} confirmLabel={confirmDialog.confirmLabel}
        onConfirm={confirmDialog.onConfirm} onCancel={() => setConfirmDialog(null)} />
    ) : null;
  }
  /** Sub-terminal `name` with a shell running an agent, so closing it asks first. */
  const addRunning = (name: string) => {
    const id = addView("a", name);
    const paneId = tab("a").views[id].activePaneId;
    act(() => useTabStore.getState().setPtyId(paneId, 900));
    useAgentTrackerStore.setState({
      sessions: [{ paneId, agentName: "Claude", agentIcon: "", provider: "claude", status: "running" }] as never,
    });
    return id;
  };

  it("a cancelled Delete does not move focus when the view closes later", async () => {
    addView("a", "one");
    const two = addRunning("two");
    render(<><CloserWithDialog /><SubTerminalStrip tabId="a" /></>);

    act(() => entries()[2].focus());
    closeByKeys(entries()[2]);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await settle();
    expect(tab("a").views[two]).toBeDefined();

    // Later, by another route, with nothing focused: the strip doesn't take focus.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    act(() => useTabStore.getState().closeView("a", two));
    await settle();
    expect(entries().map((e) => e.textContent)).toEqual(["api", "one"]);
    expect(document.activeElement).toBe(document.body);
  });

  it("after a confirmed Delete, focus that moved elsewhere stays there", async () => {
    addView("a", "one");
    const two = addRunning("two");
    const input = document.createElement("input");
    document.body.appendChild(input);
    try {
      render(<><CloserWithDialog /><SubTerminalStrip tabId="a" /></>);

      act(() => entries()[2].focus());
      closeByKeys(entries()[2]);
      await settle();
      act(() => input.focus());
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await settle();

      expect(tab("a").views[two]).toBeUndefined();
      expect(document.activeElement).toBe(input);
    } finally {
      input.remove();
    }
  });

  it("after a confirmed Delete, focus lost with the dialog goes to the entry on its left", async () => {
    addView("a", "one");
    addRunning("two");
    render(<><CloserWithDialog /><SubTerminalStrip tabId="a" /></>);

    act(() => entries()[2].focus());
    closeByKeys(entries()[2]);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();

    expect(entries().map((e) => e.textContent)).toEqual(["api", "one"]);
    expect(document.activeElement).toBe(entries()[1]);
  });

  it("fs2_delete_opens_the_menu: one key never closes; Escape gives the entry its focus back", () => {
    const tests = addView("a", "tests");
    render(<SubTerminalStrip tabId="a" />);

    act(() => entries()[1].focus());
    expect(closeRequests(() => fireEvent.keyDown(entries()[1], { key: "Delete" }))).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Close tests" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(entries()[1]);

    expect(closeRequests(() => closeByKeys(entries()[1]))).toEqual([{ tabId: "a", viewId: tests }]);
    // The own entry closes with its tab, not from the strip.
    fireEvent.keyDown(entries()[0], { key: "Delete" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("the live announcement", () => {
  it("a background add is announced", () => {
    vi.useFakeTimers();
    render(<SubTerminalAnnouncer />);
    expect(document.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
    expect(live().textContent).toBe("");

    addView("b", "tests"); // a tab not in sight
    act(() => { vi.advanceTimersByTime(1000); });
    expect(live().textContent).toBe("Sub-terminal tests opened in web");

    addView("a", "dev server"); // the tab in sight, in the background
    act(() => { vi.advanceTimersByTime(1000); });
    expect(live().textContent).toBe("Sub-terminal dev server opened in api");
  });

  it("adds within one second are merged", () => {
    vi.useFakeTimers();
    render(<SubTerminalAnnouncer />);

    addView("a", "one");
    act(() => { vi.advanceTimersByTime(400); });
    addView("a", "two");
    act(() => { vi.advanceTimersByTime(400); });
    addView("a", "three");
    act(() => { vi.advanceTimersByTime(200); });
    expect(live().textContent).toBe("3 sub-terminals opened in api");

    // A later add starts a new announcement.
    act(() => { vi.advanceTimersByTime(1500); });
    addView("a", "four");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(live().textContent).toBe("Sub-terminal four opened in api");
  });

  it("the same announcement twice is made twice", () => {
    vi.useFakeTimers();
    render(<SubTerminalAnnouncer />);

    addView("a", "npm");
    act(() => { vi.advanceTimersByTime(1000); });
    const first = live().firstChild;
    expect(live().textContent).toBe("Sub-terminal npm opened in api");

    act(() => { vi.advanceTimersByTime(4000); });
    addView("a", "npm");
    act(() => { vi.advanceTimersByTime(1000); });
    // Same words, new content: a live region reads only what changes.
    expect(live().textContent).toBe("Sub-terminal npm opened in api");
    expect(live().firstChild).not.toBe(first);
  });

  it("an add with focus is not announced", () => {
    vi.useFakeTimers();
    render(<SubTerminalAnnouncer />);

    addView("b", "tests", null, true);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(live().textContent).toBe("");
  });
});

describe("the new flash", () => {
  it("a background add flashes once, and not under reduced motion", () => {
    render(<SubTerminalStrip tabId="a" />);

    const bg = addView("a", "tests");
    const flashing = () => entries().filter((e) => e.hasAttribute("data-flash")).map((e) => e.textContent);
    expect(flashing()).toEqual(["tests"]);
    expect(entries()[1].style.animation).toMatch(/1\.2s/);
    // Once: the flash ends with its animation and does not come back.
    fireEvent.animationEnd(entries()[1]);
    expect(flashing()).toEqual([]);
    act(() => useTabStore.getState().showView("a", bg));
    act(() => useTabStore.getState().showView("a", "own"));
    expect(flashing()).toEqual([]);

    // An add with focus does not flash.
    addView("a", "shown", null, true);
    expect(flashing()).toEqual([]);

    // Under reduced motion nothing flashes.
    reducedMotion = true;
    addView("a", "quiet");
    expect(flashing()).toEqual([]);
    expect(entries().every((e) => !e.style.animation)).toBe(true);
  });
});

describe("story 9: the starting spinner and the not-typed mark (T9)", () => {
  const status = (tabId: string, viewId: string, over: Partial<{ status: "starting" | "not-typed"; why: string | null }> = {}) =>
    act(() => useOpenStatus.setState({ byView: { [`${tabId}/${viewId}`]: { status: "starting", firstWord: "npm", line: "npm run dev", why: null, paneId: "p", ...over } } }));
  afterEach(() => useOpenStatus.setState({ byView: {} }));

  it("no_spinner_without_a_command", () => {
    addView("a", "web");
    render(<SubTerminalStrip tabId="a" />);
    expect(screen.queryByLabelText("starting")).toBeNull();
    expect(screen.queryByLabelText("command not typed")).toBeNull();
  });

  it("a command's sub-terminal shows the spinner until typed, then the mark if not typed", () => {
    const id = addView("a", "npm");
    status("a", id);
    render(<SubTerminalStrip tabId="a" />);
    const spinner = screen.getByLabelText("starting");
    expect(spinner.getAttribute("title")).toBe("Starting: typing the command");
    expect(within(entries()[1]).getByLabelText("starting")).toBe(spinner);
    status("a", id, { status: "not-typed", why: "x" });
    expect(screen.queryByLabelText("starting")).toBeNull();
    expect(screen.getByLabelText("command not typed").getAttribute("title")).toBe("Command not typed");
    act(() => useOpenStatus.setState({ byView: {} }));
    expect(screen.queryByLabelText("command not typed")).toBeNull();
    // Never the command in the strip.
    expect(document.body.textContent).not.toContain("npm run dev");
  });

  it("the shown sub-terminal's not-typed notice sits above its terminal, outside the tablist", () => {
    const id = addView("a", "npm", null, true);
    status("a", id, { status: "not-typed", why: "the shell exited before the command was typed" });
    // Story FS1: the strip moved to the right edge; App mounts the notice above the terminal.
    render(<><SubTerminalTypedNotice tabId="a" /><SubTerminalStrip tabId="a" /></>);
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("The command (npm …) wasn't typed: the shell exited before the command was typed.");
    expect(screen.getByRole("tablist").contains(notice)).toBe(false);
    // Dismiss clears the notice and the mark.
    fireEvent.click(within(notice).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByLabelText("command not typed")).toBeNull();
  });

  it("a notice shows only for the view in sight", () => {
    const id = addView("a", "npm");
    status("a", id, { status: "not-typed", why: "x" });
    render(<><SubTerminalTypedNotice tabId="a" /><SubTerminalStrip tabId="a" /></>);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByLabelText("command not typed")).toBeTruthy();
  });

  it("a not-typed result is announced by name, never the command", () => {
    vi.useFakeTimers();
    const id = addView("a", "npm", null, true);
    status("a", id);
    render(<SubTerminalAnnouncer />);
    status("a", id, { status: "not-typed", why: "x" });
    expect(live().textContent).toBe("npm: command not typed");
  });
});

describe("story FS3: the lead agent", () => {
  const css = () => readFileSync(resolve(__dirname, "../SubTerminalStrip.css"), "utf8");
  /** The declarations of the rule with exactly this selector, outside any media query. */
  const rule = (selector: string) => {
    const line = css().split("\n").find((l) => l.startsWith(`${selector} {`));
    if (!line) throw new Error(`no rule for ${selector}`);
    return line;
  };
  const givePty = (viewId: string, ptyId: number) =>
    act(() => useTabStore.getState().setPtyId(tab("a").views[viewId].activePaneId, ptyId));
  const agents = (byPty: Record<number, AgentState>) => act(() => useAgentStatusStore.setState({ byPty }));
  const crown = (entry: HTMLElement) => entry.querySelector<HTMLElement>('[aria-label="lead agent"]');
  afterEach(() => useAgentStatusStore.setState({ byPty: {} }));

  it("fs3_lead_marked_when_own_has_agent: the own entry with an agent is the lead: a crown, and its label and tooltip say so", () => {
    addView("a", "tests");
    givePty("own", 7);
    agents({ 7: "ready" });
    render(<SubTerminalStrip tabId="a" />);

    const own = entries()[0];
    expect(own.hasAttribute("data-lead")).toBe(true);
    const mark = crown(own)!;
    expect(mark.getAttribute("role")).toBe("img");
    expect(mark.parentElement).toBe(own);
    // In the entry's top-left corner, where a sub-terminal's typed marks sit.
    expect(css()).toMatch(/\.subterm-entry > \.subterm-lead[^{]*\{ position: absolute; top: 4px; left: 5px; \}/);
    expect(own.getAttribute("aria-label")).toBe("api, lead agent, idle");
    expect(own.getAttribute("title")).toBe("api — /code/api\nLead agent");
    // Working, it is still the lead, and the label says both.
    agents({ 7: "working" });
    expect(entries()[0].getAttribute("aria-label")).toBe("api, lead agent, working");
    expect(within(entries()[0]).getByRole("img", { name: "lead agent" })).toBeTruthy();
  });

  it("fs3_no_lead_without_agent: a plain shell on top is no lead, and a sub-terminal never is, agent or not", () => {
    const working = addView("a", "working");
    addView("a", "plain");
    givePty("own", 7);
    givePty(working, 8);
    agents({ 8: "working" });
    render(<SubTerminalStrip tabId="a" />);

    /** Whether the entry carries the lead mark, its crown, and "lead agent" in its label and tooltip. */
    const lead = (e: HTMLElement) =>
      [e.hasAttribute("data-lead"), crown(e) !== null, /lead agent/i.test(e.getAttribute("aria-label")!), /lead agent/i.test(e.getAttribute("title")!)];
    const NO = [false, false, false, false];
    const YES = [true, true, true, true];
    expect(entries().map(lead)).toEqual([NO, NO, NO]);
    // An agent starts on top: only the own entry becomes the lead.
    agents({ 7: "working", 8: "working" });
    expect(entries().map(lead)).toEqual([YES, NO, NO]);
    // It ends: the mark goes.
    agents({ 8: "working" });
    expect(entries().map(lead)).toEqual([NO, NO, NO]);
  });

  it("fs3_lead_glow_is_steady: an amber glow that never moves, behind a working ring that still turns", () => {
    addView("a", "tests");
    givePty("own", 7);
    agents({ 7: "working" });
    render(<SubTerminalStrip tabId="a" />);

    // A working lead shows both: the glowing icon holds the ring, which still turns.
    const icon = entries()[0].querySelector<HTMLElement>(".subterm-agent")!;
    expect(icon.classList.contains("subterm-agent--animate")).toBe(true);
    expect(icon.querySelector('.subterm-agent-mark[data-state="working"]')).not.toBeNull();
    const glow = rule(".subterm-entry[data-lead] .subterm-agent");
    expect(glow).toMatch(/box-shadow: [^;]*var\(--yellow\)/);
    expect(glow).not.toMatch(/--accent/);
    // Steady, with or without reduced motion: no rule for the lead moves anything or touches the ring.
    const leadRules = css().split("\n").filter((l) => l.includes("[data-lead]") || l.includes(".subterm-lead"));
    expect(leadRules.length).toBeGreaterThan(0);
    for (const l of leadRules) {
      expect(l).not.toMatch(/animation|transition/);
      expect(l).not.toMatch(/subterm-agent-mark/);
    }
    expect(rule('.subterm-agent-mark[data-state="working"]')).toMatch(/border: 2px solid var\(--accent\)/);
    expect(rule(".subterm-agent--animate .subterm-agent-mark[data-state=\"working\"]")).toMatch(/animation: subterm-spin/);
    // The crown is amber too, never the accent.
    expect(rule(".subterm-lead")).toMatch(/background: var\(--yellow\)/);
  });
});
