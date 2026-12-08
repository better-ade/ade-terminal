import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/**
 * Story PO1: the Preview pops out. With the docked Preview panel closed, a
 * clicked path shows in the PopupDialog Code trail's pop-out uses, over the
 * window; with it open, the click shows there, as before. Dock and Pop out
 * move the file between the two. App-level tests mount App (as
 * rightPanelApp.test.tsx does); the viewer tests render the pop-out alone.
 */

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  channels: [] as { onmessage: ((e: unknown) => void) | null }[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    if (h.handlers[command]) return h.handlers[command](args);
    if (command.startsWith("state_list_")) return [];
    switch (command) {
      case "check_command_exists": throw new Error("not installed");
      case "canonical_dir": return String(args.dir);
      case "project_root": return String(args.path);
      case "changes_status": return { root: "/p/app", name: "app", branch: "main", files: [] };
      case "changes_ignored": return [];
      case "watch_directory": return 1;
      default: return null;
    }
  }),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
    constructor() { h.channels.push(this); }
  },
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/Users/me") }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("@monaco-editor/react", () => import("../editor/__tests__/monacoStub"));
vi.mock("../editor/monacoSetup", () => ({}));
vi.mock("../viewer/BinaryView", () => ({
  default: ({ path }: { path: string }) => <div data-testid="binary-view" data-path={path} />,
}));
vi.mock("../../hooks/useTerminal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  stopIdlePolling: vi.fn(),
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

import { invoke } from "@tauri-apps/api/core";
import App from "../../App";
import PreviewPanel from "../PreviewPanel";
import { stub, findMountedEditor } from "../editor/__tests__/monacoStub";
import { useTabStore } from "../../stores/tabStore";
import { useRightPanelStore, rightSideView, openExclusive, __resetTrailResolves } from "../../lib/rightPanel";
import { usePreviewPopOut, closePopOut } from "../../lib/previewPopOut";
import { WELCOME_DONE_KEY } from "../../lib/welcome";

const head = (text: string, over: Partial<{ size: number; truncated: boolean; binary: boolean; lossy: boolean }> = {}) =>
  ({ text, size: text.length, truncated: false, binary: false, lossy: false, ...over });
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
const flush = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);
const active = () => useTabStore.getState().tabs.find((t) => t.id === useTabStore.getState().activeTabId)!;
const panels = () => useRightPanelStore.getState();
const SIDE_COLUMN = '[role="complementary"][aria-label="Preview"]';
const side = () => document.querySelector<HTMLElement>(SIDE_COLUMN);

function openPreviewEvent(detail: { path: string; line?: number; col?: number }) {
  act(() => { window.dispatchEvent(new CustomEvent("open-preview", { detail })); });
}

function setPreview(path: string) {
  act(() => {
    const { activeTabId, setPreviewPath } = useTabStore.getState();
    setPreviewPath(activeTabId, path);
  });
}

/** ⌘⇧B on macOS, Ctrl+Alt+Shift+B elsewhere: the platform rule shortcuts.ts uses. */
function pressPreview(target: Element | Window = document.activeElement ?? window) {
  const mac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  fireEvent.keyDown(target, mac
    ? { key: "B", code: "KeyB", metaKey: true, shiftKey: true }
    : { key: "B", code: "KeyB", ctrlKey: true, altKey: true, shiftKey: true });
}

async function mountApp() {
  useTabStore.getState().addTab();
  const r = render(<App />);
  await act(flush);
  return r;
}

let term: HTMLTextAreaElement;

afterEach(() => {
  cleanup();
  term.remove();
});
beforeEach(() => {
  localStorage.clear();
  // A returning user: the first-run Welcome card (a dialog that takes focus) stays shut.
  localStorage.setItem(WELCOME_DONE_KEY, "true");
  stub.reset();
  h.handlers = {
    read_text_head: async () => head("fn main() {}\n"),
  };
  h.channels = [];
  vi.mocked(invoke).mockClear();
  __resetTrailResolves();
  useRightPanelStore.setState({ changes: false, preview: false, artifact: false, focusRequest: 0 });
  usePreviewPopOut.setState({ open: false, carriedLive: null });
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  // The terminal's input, as xterm renders it (PaneContainer is stubbed out).
  term = document.createElement("textarea");
  term.className = "xterm-helper-textarea";
  document.body.append(term);
});

describe("po1_file_pops_out", () => {
  it("po1_file_pops_out: with the side panel closed, an open-preview event shows the file in a dialog named by its file name", async () => {
    const { container } = await mountApp();
    openPreviewEvent({ path: "/p/app/src/main.rs" });
    const dialog = await screen.findByRole("dialog", { name: "main.rs" });
    // The full path is the title's tooltip.
    expect(dialog.querySelector('[title="/p/app/src/main.rs"]')?.textContent).toBe("main.rs");
    await findMountedEditor();
    expect(dialog.contains(screen.getByTestId("monaco-stub"))).toBe(true);
    // Over the window, not in App's row; the side panel stays closed.
    expect(container.contains(dialog)).toBe(false);
    expect(side()).toBeNull();
    expect(panels().preview).toBe(false);
    expect(usePreviewPopOut.getState().open).toBe(true);
  });
});

describe("po1_dock_stays", () => {
  it("po1_dock_stays: ⌘⇧B still opens the docked side panel, which closes Changes (CT7), and closes it again", async () => {
    await mountApp();
    act(() => openExclusive("changes"));
    setPreview("/p/app/a.ts");
    term.focus();
    pressPreview(term);
    await waitFor(() => expect(side()).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(panels()).toMatchObject({ changes: false, preview: true });
    expect(rightSideView(active(), panels())).toBe("preview");
    await findMountedEditor();
    await waitFor(() => expect(stub.editors[0].focusCount).toBe(1));

    pressPreview(document.activeElement ?? term);
    await waitFor(() => expect(side()).toBeNull());
    expect(document.activeElement).toBe(term);
  });
});

describe("po1_dock_and_pop", () => {
  it("po1_dock_and_pop: Dock puts the same file in the side panel and closes the pop-out; Pop out does the reverse; STATIC carries both ways", async () => {
    h.handlers.read_file = async () => "# Plan";
    await mountApp();
    openPreviewEvent({ path: "/p/app/docs/plan.md" });
    let dialog = await screen.findByRole("dialog", { name: "plan.md" });
    fireEvent.click(within(dialog).getByTitle("Auto-refresh ON"));

    fireEvent.click(within(dialog).getByRole("button", { name: "Dock" }));
    await waitFor(() => expect(side()).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(usePreviewPopOut.getState().open).toBe(false);
    expect(panels().preview).toBe(true);
    expect(within(side()!).getByTitle("Auto-refresh OFF").textContent).toBe("STATIC");
    await waitFor(() => expect(side()!.querySelector("h1")?.textContent).toBe("Plan"));

    fireEvent.click(within(side()!).getByRole("button", { name: "Pop out" }));
    dialog = await screen.findByRole("dialog", { name: "plan.md" });
    expect(side()).toBeNull();
    expect(panels().preview).toBe(false);
    expect(within(dialog).getByTitle("Auto-refresh OFF").textContent).toBe("STATIC");
    await waitFor(() => expect(dialog.querySelector("h1")?.textContent).toBe("Plan"));

    // LIVE carries too; and a pop-out opened afresh is LIVE again.
    fireEvent.click(within(dialog).getByTitle("Auto-refresh OFF"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Dock" }));
    await waitFor(() => expect(side()).toBeTruthy());
    expect(within(side()!).getByTitle("Auto-refresh ON").textContent).toBe("LIVE");
    fireEvent.click(within(side()!).getByTitle("Auto-refresh ON"));
    fireEvent.click(within(side()!).getByRole("button", { name: "Close preview" }));
    openPreviewEvent({ path: "/p/app/docs/plan.md" });
    dialog = await screen.findByRole("dialog", { name: "plan.md" });
    expect(within(dialog).getByTitle("Auto-refresh ON").textContent).toBe("LIVE");
  });

  it("po1_dock_and_pop: the line carries both ways", async () => {
    h.handlers.read_text_head = async () => head(lines(100));
    await mountApp();
    openPreviewEvent({ path: "/p/app/src/b.ts", line: 42, col: 3 });
    const dialog = await screen.findByRole("dialog", { name: "b.ts" });
    await waitFor(() => expect(stub.editors[0]?.revealed).toEqual([42]));

    fireEvent.click(within(dialog).getByRole("button", { name: "Dock" }));
    await waitFor(() => expect(stub.editors[1]?.revealed).toEqual([42]));
    expect(stub.editors[1].getPosition()).toEqual({ lineNumber: 42, column: 3 });
    expect(side()!.contains(screen.getByTestId("monaco-stub"))).toBe(true);

    // Moved in the side panel: the new line goes back out.
    act(() => stub.editors[1].setPosition({ lineNumber: 77, column: 1 }));
    fireEvent.click(within(side()!).getByRole("button", { name: "Pop out" }));
    await waitFor(() => expect(stub.editors[2]?.revealed).toEqual([77]));
    expect(screen.getByRole("dialog", { name: "b.ts" }).contains(screen.getByTestId("monaco-stub"))).toBe(true);
  });

  it("po1_dock_and_pop: ⌘⇧B with the pop-out open docks it, with focus in the side panel's editor", async () => {
    await mountApp();
    openPreviewEvent({ path: "/p/app/src/main.rs" });
    const dialog = await screen.findByRole("dialog", { name: "main.rs" });
    await findMountedEditor();
    pressPreview(document.activeElement ?? dialog);
    await waitFor(() => expect(side()).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(stub.editors[1]?.focusCount).toBe(1));
    expect(side()!.contains(screen.getByTestId("monaco-stub"))).toBe(true);
    expect(stub.editors[0].focusCount).toBe(0);
  });
});

describe("po1_click_while_docked", () => {
  it("po1_click_while_docked: with the side panel open, a clicked path shows there and no dialog opens", async () => {
    await mountApp();
    term.focus();
    pressPreview(term);
    await waitFor(() => expect(side()).toBeTruthy());
    openPreviewEvent({ path: "/p/app/src/b.ts" });
    await findMountedEditor();
    expect(side()!.contains(screen.getByTestId("monaco-stub"))).toBe(true);
    expect(within(side()!).getByDisplayValue("/p/app/src/b.ts")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(usePreviewPopOut.getState().open).toBe(false);
  });
});

describe("po1_viewers", () => {
  it("po1_viewers: in the dialog, PDF gets BinaryView, Markdown MarkdownView, HTML the sandboxed iframe, code CodeView", async () => {
    h.handlers.read_file = async ({ path }) => (String(path).endsWith(".md") ? "# Hello" : "<p>page</p>");
    useTabStore.getState().addTab();
    setPreview("/r/doc.pdf");
    render(<PreviewPanel popOut onClose={vi.fn()} />);
    const dialog = () => screen.getByRole("dialog");

    const binary = await screen.findByTestId("binary-view");
    expect(binary.getAttribute("data-path")).toBe("/r/doc.pdf");
    expect(dialog().contains(binary)).toBe(true);

    setPreview("/r/plan.md");
    await waitFor(() => expect(dialog().querySelector("h1")?.textContent).toBe("Hello"));

    setPreview("/r/page.html");
    await waitFor(() => expect(dialog().querySelector("iframe")?.getAttribute("srcdoc")).toBe("<p>page</p>"));
    const sandbox = dialog().querySelector("iframe")?.getAttribute("sandbox");
    expect(sandbox).toBe("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");

    setPreview("/r/src/main.rs");
    await findMountedEditor();
    expect(dialog().contains(screen.getByTestId("monaco-stub"))).toBe(true);
    expect(stub.editors[0].getValue()).toBe("fn main() {}\n");
    expect(side()).toBeNull();
  });
});

describe("po1_live_follows", () => {
  it("po1_live_follows: with LIVE on a change on disk reloads the dialog's view; STATIC does not", async () => {
    let version = 1;
    h.handlers.read_file = async () => `# v${version}`;
    h.handlers.watch_file = async () => 7;
    useTabStore.getState().addTab();
    setPreview("/r/docs/plan.md");
    render(<PreviewPanel popOut onClose={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "plan.md" });
    const heading = () => dialog.querySelector("h1")?.textContent;
    await waitFor(() => expect(heading()).toBe("v1"));
    expect(calls("watch_file")).toHaveLength(1);

    version = 2;
    await act(async () => { h.channels[0].onmessage?.({ type: "changed", path: "/r/docs/plan.md" }); });
    await waitFor(() => expect(heading()).toBe("v2"));

    // STATIC: the toggle is in the dialog's header.
    fireEvent.click(within(dialog).getByTitle("Auto-refresh ON"));
    expect(within(dialog).getByTitle("Auto-refresh OFF").textContent).toBe("STATIC");
    const reads = calls("read_file").length;
    version = 3;
    await act(async () => { h.channels[0].onmessage?.({ type: "changed", path: "/r/docs/plan.md" }); });
    await wait(300);
    expect(calls("read_file")).toHaveLength(reads);
    expect(heading()).toBe("v2");
  });
});

describe("po1_line_reveal", () => {
  it("po1_line_reveal: a path:line link lands on that line in the dialog's CodeView", async () => {
    h.handlers.read_text_head = async () => head(lines(100));
    await mountApp();
    openPreviewEvent({ path: "/p/app/src/b.ts", line: 42, col: 3 });
    const dialog = await screen.findByRole("dialog", { name: "b.ts" });
    await waitFor(() => expect(stub.editors[0]?.revealed).toEqual([42]));
    expect(stub.editors[0].positions).toEqual([{ lineNumber: 42, column: 3 }]);
    expect(dialog.contains(screen.getByTestId("monaco-stub"))).toBe(true);
    // A clicked path never takes focus into the editor.
    expect(stub.editors[0].focusCount).toBe(0);
  });
});

describe("po1_close_returns_focus", () => {
  it("po1_close_returns_focus: Esc closes it, focus goes back to the terminal it came from, and the tab keeps previewPath", async () => {
    await mountApp();
    term.focus();
    openPreviewEvent({ path: "/p/app/a.ts" });
    const dialog = await screen.findByRole("dialog", { name: "a.ts" });
    await findMountedEditor();
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(usePreviewPopOut.getState().open).toBe(false);
    expect(document.activeElement).toBe(term);
    expect(active().previewPath).toBe("/p/app/a.ts");
  });

  it("po1_close_returns_focus: ✕ closes it too, and focus goes back to where it was", async () => {
    await mountApp();
    // A file browser row, say: what had focus when the path was clicked.
    const row = document.createElement("button");
    row.textContent = "a.ts";
    document.body.append(row);
    row.focus();
    openPreviewEvent({ path: "/p/app/a.ts" });
    const dialog = await screen.findByRole("dialog", { name: "a.ts" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(row);
    expect(active().previewPath).toBe("/p/app/a.ts");
    row.remove();
  });
});

describe("po1_open_in_tab", () => {
  /** What App does: the pop-out is mounted only while open. */
  function Host() {
    const open = usePreviewPopOut((s) => s.open);
    return open ? <PreviewPanel popOut onClose={closePopOut} /> : null;
  }

  it("po1_open_in_tab: \"Open in a tab\" opens the file in an editor tab and closes the pop-out", async () => {
    useTabStore.getState().addTab();
    setPreview("/r/src/main.rs");
    act(() => usePreviewPopOut.setState({ open: true }));
    render(<Host />);
    const dialog = await screen.findByRole("dialog", { name: "main.rs" });
    await findMountedEditor();
    // One open action: the header's (CodeView's own is the side panel's).
    expect(within(dialog).queryByRole("button", { name: "Open in tab" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Open in a tab" }));
    const editor = useTabStore.getState().tabs.find((t) => t.type === "editor");
    expect(editor?.editorFilePath).toBe("/r/src/main.rs");
    expect(useTabStore.getState().activeTabId).toBe(editor?.id);
    expect(usePreviewPopOut.getState().open).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("po1_open_in_tab: not offered for a text file a tab can't edit (truncated)", async () => {
    h.handlers.read_text_head = async () => head("x".repeat(100), { size: 48 * 1024 * 1024, truncated: true });
    useTabStore.getState().addTab();
    setPreview("/r/big.log");
    render(<PreviewPanel popOut onClose={vi.fn()} />);
    await findMountedEditor();
    expect(screen.queryByRole("button", { name: "Open in a tab" })).toBeNull();
  });
});
