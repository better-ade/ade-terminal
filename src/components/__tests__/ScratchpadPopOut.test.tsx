import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story TH1: the Thoughts pad pops out. Pop out moves the pad into the
 * PopupDialog the Preview uses (PO1); Dock moves it back. One pad: the same
 * text, cursor, tab and attachments either way, and no new copy of the text.
 * The component tests render the Scratchpad alone; th1_opens_where_it_was
 * mounts App and DetachedApp, which own the shortcut and the palette.
 */

const io = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: Record<string, unknown> }[],
  writes: [] as { id: unknown; text: string }[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    io.calls.push({ cmd, args });
    if (cmd === "write_pty") {
      io.writes.push({ id: args.id, text: new TextDecoder().decode(new Uint8Array(args.data as number[])) });
      return null;
    }
    if (cmd === "save_temp_image") return `/home/u/.ade/images/paste-1.${args.extension}`;
    if (cmd.startsWith("state_list_")) return [];
    switch (cmd) {
      case "check_command_exists": throw new Error("not installed");
      case "canonical_dir": return String(args.dir);
      case "project_root": return String(args.path);
      case "changes_status": return { root: "/p/app", name: "app", branch: "main", files: [] };
      case "changes_ignored": return [];
      case "watch_directory": return 1;
      default: return null;
    }
  }),
  Channel: class { onmessage: unknown = null; },
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn(async () => () => {}) }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readImage: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/Users/me") }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../../hooks/useTerminal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isPaneActive: () => false,
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  // The active pane's terminal is the test's `term`.
  focusActiveTerminal: () => {
    const t = document.getElementById("active-term");
    t?.focus();
    return !!t;
  },
  destroyInstance: vi.fn(),
  stopIdlePolling: vi.fn(),
}));
vi.mock("../PaneContainer", () => ({ default: () => null }));
vi.mock("../TerminalPane", () => ({ default: () => null }));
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

import Scratchpad, { type ScratchpadHandle } from "../Scratchpad";
import App from "../../App";
import DetachedApp from "../../DetachedApp";
import { useTabStore, ownViewOnly, type Tab } from "../../stores/tabStore";
import type { SerializedTab } from "../../lib/detachWindow";
import { WELCOME_DONE_KEY } from "../../lib/welcome";

/** The pad's own storage keys (Scratchpad.tsx): the only places its text may be. */
const DRAFT_KEY = "ade-scratchpad-draft";
const HISTORY_KEY = "better-terminal-prompt-history";
const NOTES_KEY = "better-terminal-saved-notes";

const MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const flush = () => new Promise((r) => setTimeout(r, 0));
const dialog = () => screen.queryByRole("dialog", { name: "Thoughts" });
const pads = () => Array.from(document.querySelectorAll<HTMLElement>("[data-scratchpad]"));
const boxIn = (root: HTMLElement) => within(root).getByRole("textbox") as HTMLTextAreaElement;
const chips = (root: HTMLElement) => root.querySelectorAll("[data-attachment]");
const popOut = () => fireEvent.click(screen.getByRole("button", { name: "Pop out" }));

/** ⌘J on macOS, Ctrl+Shift+J elsewhere (shortcuts.ts). */
function pressPad(target: Element) {
  fireEvent.keyDown(target, MAC
    ? { key: "j", code: "KeyJ", metaKey: true }
    : { key: "J", code: "KeyJ", ctrlKey: true, shiftKey: true });
}

/** ⌘P on macOS, Ctrl+Shift+P elsewhere. */
function pressPalette(target: Element) {
  fireEvent.keyDown(target, MAC
    ? { key: "p", code: "KeyP", metaKey: true }
    : { key: "P", code: "KeyP", ctrlKey: true, shiftKey: true });
}

function type(box: HTMLTextAreaElement, value: string) {
  fireEvent.change(box, { target: { value } });
}

const pasteImage = (target: HTMLElement) =>
  act(async () => {
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" });
    fireEvent.paste(target, { clipboardData: { files: [png], items: [], types: ["Files"], getData: () => "" } });
  });

let term: HTMLTextAreaElement;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  io.calls.length = 0;
  io.writes.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  const a: Tab = { id: "a", name: "Terminal", ...ownViewOnly({ type: "pane", pane: { id: "a1", ptyId: 41 } }, "a1") };
  const b: Tab = { id: "b", name: "Agent", ...ownViewOnly({ type: "pane", pane: { id: "b1", ptyId: 52 } }, "b1") };
  useTabStore.setState({ tabs: [a, b], activeTabId: "b", closedTabs: [] });
  writeText = vi.fn(async () => {});
  Object.assign(navigator, { clipboard: { writeText } });
  // The terminal's input, as xterm renders it.
  term = document.createElement("textarea");
  term.className = "xterm-helper-textarea";
  term.id = "active-term";
  document.body.append(term);
  term.focus();
});

afterEach(() => {
  cleanup();
  document.querySelectorAll(".xterm-helper-textarea").forEach((t) => t.remove());
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("th1_pop_out_moves_pad", () => {
  it("th1_pop_out_moves_pad: Pop out shows the pad in a dialog named \"Thoughts\" and removes the docked pad", async () => {
    const { container } = render(<Scratchpad />);
    expect(container.querySelector("[data-scratchpad]")).toBeTruthy();
    expect(dialog()).toBeNull();

    popOut();
    const d = await screen.findByRole("dialog", { name: "Thoughts" });
    // The docked pad is gone; the one pad is in the dialog, over the window.
    expect(container.querySelector("[data-scratchpad]")).toBeNull();
    expect(pads()).toHaveLength(1);
    expect(d.contains(pads()[0])).toBe(true);
    expect(container.contains(d)).toBe(false);
    expect(boxIn(d)).toBeTruthy();
    for (const name of ["Send to Terminal", "Copy", /^Save/, /^History/, /^Notes/, "Templates", "Dock"]) {
      expect(within(d).getByRole("button", { name })).toBeTruthy();
    }
    // Pop out is the docked pad's; the dialog has Dock instead.
    expect(within(d).queryByRole("button", { name: "Pop out" })).toBeNull();
  });
});

describe("th1_text_carries_over", () => {
  it("th1_text_carries_over: the text, cursor, tab and attachments survive Pop out and Dock", async () => {
    const { container } = render(<Scratchpad />);
    let box = boxIn(container);
    type(box, "first line\nsecond line");
    await pasteImage(box);
    await waitFor(() => expect(chips(container)).toHaveLength(1));
    box.setSelectionRange(6, 10);
    fireEvent.click(screen.getByRole("button", { name: /^Notes/ }));
    expect(screen.getByText(/No notes saved yet/)).toBeTruthy();

    popOut();
    const d = await screen.findByRole("dialog", { name: "Thoughts" });
    box = boxIn(d);
    expect(box.value).toBe("first line\nsecond line");
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect([box.selectionStart, box.selectionEnd]).toEqual([6, 10]);
    expect(within(d).getByText(/No notes saved yet/)).toBeTruthy();
    expect(chips(d)).toHaveLength(1);

    // Changed in the dialog: the tab, the text and the cursor go back with Dock.
    fireEvent.click(within(d).getByRole("button", { name: /^History/ }));
    type(box, "first line\nsecond line\nthird");
    box.setSelectionRange(2, 2);
    fireEvent.click(within(d).getByRole("button", { name: "Dock" }));
    await waitFor(() => expect(dialog()).toBeNull());

    const docked = container.querySelector<HTMLElement>("[data-scratchpad]")!;
    expect(docked).toBeTruthy();
    box = boxIn(docked);
    expect(box.value).toBe("first line\nsecond line\nthird");
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect([box.selectionStart, box.selectionEnd]).toEqual([2, 2]);
    expect(within(docked).getByText(/No prompts saved yet/)).toBeTruthy();
    expect(within(docked).queryByText(/No notes saved yet/)).toBeNull();
    expect(chips(docked)).toHaveLength(1);
  });
});

describe("th1_actions_work_in_dialog", () => {
  it("th1_actions_work_in_dialog: Copy, Save, Send ↵ and Send to Terminal act on the dialog's text, at the active terminal", async () => {
    render(<Scratchpad />);
    type(boxIn(pads()[0]), "deploy the fix");
    popOut();
    const d = await screen.findByRole("dialog", { name: "Thoughts" });

    await act(async () => { fireEvent.click(within(d).getByRole("button", { name: "Copy" })); });
    expect(writeText).toHaveBeenCalledWith("deploy the fix");
    expect(within(d).getByRole("button", { name: "Copied!" })).toBeTruthy();

    fireEvent.click(within(d).getByRole("button", { name: /^Save/ }));
    expect(JSON.parse(localStorage.getItem(NOTES_KEY)!).map((n: { text: string }) => n.text)).toEqual(["deploy the fix"]);
    expect(within(d).getByRole("button", { name: /^Notes \(1\)/ })).toBeTruthy();

    await act(async () => { fireEvent.click(within(d).getByRole("button", { name: /^Send ↵/ })); });
    expect(io.writes).toEqual([{ id: 52, text: "\r" }]);

    await act(async () => { fireEvent.click(within(d).getByRole("button", { name: "Send to Terminal" })); });
    expect(io.writes).toEqual([{ id: 52, text: "\r" }, { id: 52, text: "deploy the fix\r" }]);
    expect(boxIn(d).value).toBe("");
    expect(JSON.parse(localStorage.getItem(HISTORY_KEY)!)).toEqual(["deploy the fix"]);
    // Still popped out after a send.
    expect(dialog()).toBe(d);
  });
});

describe("th1_close_keeps_text", () => {
  it("th1_close_keeps_text: Esc and ✕ close the dialog, focus goes back to the terminal, and reopening shows the same text", async () => {
    // Another tab's terminal, earlier in the page: focus must go back to the
    // active one, not the first one found.
    const other = document.createElement("textarea");
    other.className = "xterm-helper-textarea";
    document.body.prepend(other);
    const ref = createRef<ScratchpadHandle>();
    render(<Scratchpad ref={ref} />);
    type(boxIn(pads()[0]), "half a thought");
    // Typing in the docked pad, then Pop out (a click on a button in WebKit
    // leaves focus where it was).
    boxIn(pads()[0]).focus();
    popOut();
    let d = await screen.findByRole("dialog", { name: "Thoughts" });
    await waitFor(() => expect(document.activeElement).toBe(boxIn(d)));

    // Esc, from the text box.
    fireEvent.keyDown(boxIn(d), { key: "Escape" });
    await waitFor(() => expect(dialog()).toBeNull());
    expect(pads()).toHaveLength(0);
    expect(ref.current!.isOpen).toBe(false);
    expect(document.activeElement).toBe(term);

    act(() => ref.current!.toggle());
    d = await screen.findByRole("dialog", { name: "Thoughts" });
    expect(boxIn(d).value).toBe("half a thought");

    // ✕.
    fireEvent.click(within(d).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(pads()).toHaveLength(0);
    expect(document.activeElement).toBe(term);

    act(() => ref.current!.toggle());
    d = await screen.findByRole("dialog", { name: "Thoughts" });
    expect(boxIn(d).value).toBe("half a thought");
  });
});

describe("th1_opens_where_it_was", () => {
  it("th1_opens_where_it_was: in the main window, the shortcut and the palette open the pad where it was last", async () => {
    localStorage.setItem(WELCOME_DONE_KEY, "true");
    useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
    useTabStore.getState().addTab();
    render(<App />);
    await act(flush);
    const docked = await waitFor(() => {
      expect(pads()).toHaveLength(1);
      return pads()[0];
    });
    type(boxIn(docked), "plan the release");
    fireEvent.click(within(docked).getByRole("button", { name: "Pop out" }));
    let d = await screen.findByRole("dialog", { name: "Thoughts" });
    fireEvent.click(within(d).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(pads()).toHaveLength(0);

    // The shortcut: popped out, as it was last, with the text.
    pressPad(term);
    d = await screen.findByRole("dialog", { name: "Thoughts" });
    expect(pads()).toHaveLength(1);
    expect(d.contains(pads()[0])).toBe(true);
    expect(boxIn(d).value).toBe("plan the release");
    await waitFor(() => expect(document.activeElement).toBe(boxIn(d)));

    // Pressed while typing in it: the terminal is behind the dialog, so the
    // dialog closes (the text stays) and the terminal has the keys.
    pressPad(boxIn(d));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(pads()).toHaveLength(0);
    expect(document.activeElement).toBe(term);

    // The palette's command: popped out too.
    pressPalette(term);
    fireEvent.click(await screen.findByText("Toggle Scratchpad"));
    d = await screen.findByRole("dialog", { name: "Thoughts" });
    expect(boxIn(d).value).toBe("plan the release");

    // Docked last: the shortcut opens it docked.
    fireEvent.click(within(d).getByRole("button", { name: "Dock" }));
    await waitFor(() => expect(dialog()).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Close scratchpad" }));
    expect(pads()).toHaveLength(0);
    pressPad(term);
    await waitFor(() => expect(pads()).toHaveLength(1));
    expect(dialog()).toBeNull();
    expect(boxIn(pads()[0]).value).toBe("plan the release");
  });

  it("th1_opens_where_it_was: in a detached window, the shortcut does the same", async () => {
    const tab: SerializedTab = { id: "t1", name: "Terminal", root: { type: "pane", pane: { id: "p1", ptyId: 7 } }, activePaneId: "p1" };
    render(<DetachedApp tab={tab} />);
    const docked = await waitFor(() => {
      expect(pads()).toHaveLength(1);
      return pads()[0];
    });
    type(boxIn(docked), "check the logs");
    fireEvent.click(within(docked).getByRole("button", { name: "Pop out" }));
    let d = await screen.findByRole("dialog", { name: "Thoughts" });
    fireEvent.click(within(d).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(dialog()).toBeNull());

    pressPad(term);
    d = await screen.findByRole("dialog", { name: "Thoughts" });
    expect(boxIn(d).value).toBe("check the logs");
    await waitFor(() => expect(document.activeElement).toBe(boxIn(d)));

    pressPad(boxIn(d));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(document.activeElement).toBe(term);
  });
});

describe("th1_no_new_copy_of_text", () => {
  it("th1_no_new_copy_of_text: popping out, docking and closing write the text to no new key, log, title or IPC call", async () => {
    const SECRET = "ghp_th1NotARealToken0123456789";
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const titleBefore = document.title;
    const ref = createRef<ScratchpadHandle>();
    render(<Scratchpad ref={ref} />);
    type(boxIn(pads()[0]), `token: ${SECRET}`);

    popOut();
    let d = await screen.findByRole("dialog", { name: "Thoughts" });
    fireEvent.click(within(d).getByRole("button", { name: "Dock" }));
    await waitFor(() => expect(dialog()).toBeNull());
    popOut();
    d = await screen.findByRole("dialog", { name: "Thoughts" });
    fireEvent.click(within(d).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(dialog()).toBeNull());
    act(() => ref.current!.toggle());
    d = await screen.findByRole("dialog", { name: "Thoughts" });
    expect(boxIn(d).value).toBe(`token: ${SECRET}`);
    // Past the draft's 400 ms debounce, so every write has happened.
    await act(() => new Promise<void>((r) => setTimeout(r, 450)));

    const holders = Object.keys(localStorage).filter((k) => localStorage.getItem(k)!.includes(SECRET));
    expect(holders).toEqual([DRAFT_KEY]);
    // Not even a cut or changed copy: nothing writes any key but the pad's.
    const writtenTo = new Set(setItem.mock.calls.map(([k]) => k));
    expect([...writtenTo].every((k) => [DRAFT_KEY, HISTORY_KEY, NOTES_KEY].includes(k))).toBe(true);
    expect(Object.keys(sessionStorage)).toEqual([]);
    for (const spy of logs) {
      for (const args of spy.mock.calls) expect(args.map(String).join(" ")).not.toContain(SECRET);
    }
    expect(io.calls.filter((c) => JSON.stringify(c.args).includes(SECRET))).toEqual([]);
    expect(document.title).toBe(titleBefore);
    expect(d.querySelector(".ui-popup__title")!.textContent).toBe("Thoughts");
  });
});
