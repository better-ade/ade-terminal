import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/**
 * Story PO1: the Preview pops out. A previewed file shows in the PopupDialog
 * Code trail's pop-out uses, over the window, instead of a column beside the
 * terminal. App-level tests mount App (as rightPanelApp.test.tsx does); the
 * viewer tests render PreviewPanel alone. The store rule's unit tests are in
 * src/lib/__tests__/rightPanel.test.ts.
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
import { usePreviewPanel } from "../../lib/previewFocus";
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
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  // The terminal's input, as xterm renders it (PaneContainer is stubbed out).
  term = document.createElement("textarea");
  term.className = "xterm-helper-textarea";
  document.body.append(term);
});

describe("po1_file_pops_out", () => {
  it("po1_file_pops_out: an open-preview event shows the file in a dialog named by its file name, with no side column", async () => {
    const { container } = await mountApp();
    openPreviewEvent({ path: "/p/app/src/main.rs" });
    const dialog = await screen.findByRole("dialog", { name: "main.rs" });
    // The full path is the title's tooltip.
    expect(dialog.querySelector('[title="/p/app/src/main.rs"]')?.textContent).toBe("main.rs");
    await findMountedEditor();
    expect(dialog.contains(screen.getByTestId("monaco-stub"))).toBe(true);
    // Over the window, not in App's row.
    expect(container.contains(dialog)).toBe(false);
    expect(document.querySelector(SIDE_COLUMN)).toBeNull();
  });

  it("po1_file_pops_out: with no file the dialog is named Preview", () => {
    render(<PreviewPanel onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Preview" })).toBeTruthy();
    expect(document.querySelector(SIDE_COLUMN)).toBeNull();
  });
});

describe("po1_terminal_keeps_width", () => {
  it("po1_terminal_keeps_width: the right side keeps its view under the pop-out, and an open Changes stays open", async () => {
    await mountApp();
    const frame = () => screen.queryByRole("complementary", { name: "Code trail" });
    // A fresh terminal tab shows the empty message on the right.
    expect(frame()).toBeTruthy();
    openPreviewEvent({ path: "/p/app/a.ts" });
    await screen.findByRole("dialog", { name: "a.ts" });
    expect(panels().preview).toBe(true);
    expect(rightSideView(active(), panels())).toBe("empty");
    expect(frame()).toBeTruthy();

    act(() => openExclusive("changes"));
    openPreviewEvent({ path: "/p/app/b.ts" });
    await screen.findByRole("dialog", { name: "b.ts" });
    expect(panels().changes).toBe(true);
    expect(panels().preview).toBe(true);
    expect(rightSideView(active(), panels())).toBe("changes");
  });
});

describe("po1_viewers", () => {
  it("po1_viewers: in the dialog, PDF gets BinaryView, Markdown MarkdownView, HTML the sandboxed iframe, code CodeView", async () => {
    h.handlers.read_file = async ({ path }) => (String(path).endsWith(".md") ? "# Hello" : "<p>page</p>");
    useTabStore.getState().addTab();
    render(<PreviewPanel onClose={vi.fn()} />);
    const dialog = () => screen.getByRole("dialog");

    setPreview("/r/doc.pdf");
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
  });
});

describe("po1_live_follows", () => {
  it("po1_live_follows: with LIVE on a change on disk reloads the dialog's view; STATIC does not", async () => {
    let version = 1;
    h.handlers.read_file = async () => `# v${version}`;
    h.handlers.watch_file = async () => 7;
    useTabStore.getState().addTab();
    setPreview("/r/docs/plan.md");
    render(<PreviewPanel onClose={vi.fn()} />);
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
  it("po1_close_returns_focus: Esc closes it, focus goes back to the terminal, and the tab keeps previewPath", async () => {
    await mountApp();
    term.focus();
    openPreviewEvent({ path: "/p/app/a.ts" });
    const dialog = await screen.findByRole("dialog", { name: "a.ts" });
    await findMountedEditor();
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(panels().preview).toBe(false);
    expect(document.activeElement).toBe(term);
    expect(active().previewPath).toBe("/p/app/a.ts");
  });

  it("po1_close_returns_focus: ✕ closes it too, and ⌘⇧B shows the tab's file again", async () => {
    await mountApp();
    term.focus();
    openPreviewEvent({ path: "/p/app/a.ts" });
    const dialog = await screen.findByRole("dialog", { name: "a.ts" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(term);
    expect(active().previewPath).toBe("/p/app/a.ts");

    pressPreview(term);
    expect(await screen.findByRole("dialog", { name: "a.ts" })).toBeTruthy();
  });
});

describe("po1_shortcut", () => {
  it("po1_shortcut: ⌘⇧B with no file opens the pop-out with the path field focused, and closes it when open", async () => {
    await mountApp();
    term.focus();
    pressPreview(term);
    const dialog = await screen.findByRole("dialog", { name: "Preview" });
    const field = within(dialog).getByPlaceholderText(/path\/to\/any\/file/);
    await waitFor(() => expect(document.activeElement).toBe(field));

    pressPreview(field);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(panels().preview).toBe(false);
    expect(document.activeElement).toBe(term);
  });

  it("po1_shortcut: ⌘⇧B on the tab's code file opens it with the editor focused", async () => {
    await mountApp();
    setPreview("/p/app/src/main.rs");
    term.focus();
    pressPreview(term);
    const dialog = await screen.findByRole("dialog", { name: "main.rs" });
    await findMountedEditor();
    await waitFor(() => expect(stub.editors[0].focusCount).toBe(1));
    expect(dialog.contains(screen.getByTestId("monaco-stub"))).toBe(true);

    pressPreview(document.activeElement ?? term);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(term);
  });
});

describe("po1_open_in_tab", () => {
  /** What App does with the hook: the pop-out is mounted only while open. */
  let api: ReturnType<typeof usePreviewPanel>;
  function Host() {
    api = usePreviewPanel();
    return api.open ? <PreviewPanel onClose={api.close} focusRequest={api.focusRequest} /> : null;
  }

  it("po1_open_in_tab: \"Open in a tab\" opens the file in an editor tab and closes the pop-out", async () => {
    useTabStore.getState().addTab();
    render(<Host />);
    setPreview("/r/src/main.rs");
    act(() => api.openForFile());
    const dialog = await screen.findByRole("dialog", { name: "main.rs" });
    await findMountedEditor();
    fireEvent.click(within(dialog).getByRole("button", { name: "Open in a tab" }));
    const editor = useTabStore.getState().tabs.find((t) => t.type === "editor");
    expect(editor?.editorFilePath).toBe("/r/src/main.rs");
    expect(useTabStore.getState().activeTabId).toBe(editor?.id);
    expect(api.open).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("po1_open_in_tab: not offered for a text file a tab can't edit (truncated)", async () => {
    h.handlers.read_text_head = async () => head("x".repeat(100), { size: 48 * 1024 * 1024, truncated: true });
    useTabStore.getState().addTab();
    setPreview("/r/big.log");
    render(<PreviewPanel onClose={vi.fn()} />);
    await findMountedEditor();
    expect(screen.queryByRole("button", { name: "Open in a tab" })).toBeNull();
  });
});
