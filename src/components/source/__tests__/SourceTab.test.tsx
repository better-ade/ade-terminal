import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, act, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story SV1: the source tab. Each describe is one acceptance criterion, named
 * as the story names it; the Rust half of sv_tree, sv_search and sv_read_only
 * is in `src-tauri/src/source.rs`, and sv_budget is `npm run perf:check`.
 */

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  channels: [] as { onmessage: ((e: unknown) => void) | null }[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (h.handlers[cmd]) return h.handlers[cmd](args);
    throw new Error(`unexpected command: ${cmd}`);
  }),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
    constructor() { h.channels.push(this); }
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("@monaco-editor/react", () => import("../../editor/__tests__/monacoStub"));
vi.mock("../../editor/monacoSetup", () => ({}));
vi.mock("../../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => null),
  serializeTerminalBuffer: vi.fn(() => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
}));
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import { stub, findMountedEditor } from "../../editor/__tests__/monacoStub";
import SourceTab from "../SourceTab";
import CommandPalette from "../../CommandPalette";
import NewTabDialog from "../../NewTabDialog";
import { openSourceView, OPEN_SOURCE_VIEW_EVENT } from "../../../lib/sourceTab";
import { useTabStore, saveSession, loadSession } from "../../../stores/tabStore";

const REPO = resolve(__dirname, "../../../..");
const MiB = 1024 * 1024;
const head = (text: string, over: Partial<{ size: number; truncated: boolean; binary: boolean; lossy: boolean }> = {}) =>
  ({ text, size: text.length, truncated: false, binary: false, lossy: false, ...over });
const dir = (path: string) => ({ name: path.split("/").pop()!, path, isDir: true });
const file = (path: string) => ({ name: path.split("/").pop()!, path, isDir: false });
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function statusWith(text: string) {
  const el = screen.getByText(text, { exact: false });
  const status = el.closest('[role="status"]');
  expect(status, `"${text}" is not in a role="status" element`).not.toBeNull();
  expect(status?.getAttribute("aria-live")).toBe("polite");
}

const TREE: Record<string, unknown[]> = {
  "/r": [dir("/r/src"), file("/r/README.md"), file("/r/main.rs")],
  "/r/src": [file("/r/src/lib.rs")],
};
let disk: Record<string, ReturnType<typeof head>>;

// The tab loads CodeView and TracePane lazily (sv_budget). The first load in
// a test process pulls in their modules: about 1 s alone, more in a loaded
// full `npm test`, past findBy's 1 s wait for the editor or the pane. Loading
// them here leaves each test the work it is about.
beforeAll(async () => {
  await import("../../viewer/CodeView");
  await import("../../trace/TracePane");
});

beforeEach(() => {
  stub.reset();
  h.channels = [];
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  disk = { "/r/main.rs": head("fn main() {}\n"), "/r/src/lib.rs": head("pub fn lib() {}\n"), "/r/README.md": head("# r\n") };
  h.handlers = {
    source_list_dir: async ({ path }) => {
      const entries = TREE[String(path)];
      if (!entries) throw new Error(`Failed to read directory ${path}: gone`);
      return entries;
    },
    read_text_head: async ({ path }) => {
      const d = disk[String(path)];
      if (!d) throw new Error(`Failed to read ${path}: No such file or directory (os error 2)`);
      return d;
    },
    watch_file: async () => h.channels.length,
    unwatch_directory: async () => null,
  };
});

const treeItem = (name: string) => screen.findByRole("treeitem", { name });
const lastEditor = () => stub.editors[stub.editors.length - 1];

describe("sv_open_tab", () => {
  it("sv_open_tab: the palette's \"Open source view\" asks for a source tab", () => {
    const asked = vi.fn();
    window.addEventListener(OPEN_SOURCE_VIEW_EVENT, asked);
    const onClose = vi.fn();
    render(<CommandPalette onClose={onClose} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />);
    fireEvent.click(screen.getByText("Open source view"));
    expect(asked).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalled();
    window.removeEventListener(OPEN_SOURCE_VIEW_EVENT, asked);
  });

  it("sv_open_tab: the new-tab dialog's Source view row (and S) asks for one", () => {
    const asked = vi.fn();
    window.addEventListener(OPEN_SOURCE_VIEW_EVENT, asked);
    const onClose = vi.fn();
    const { unmount } = render(<NewTabDialog onClose={onClose} />);
    fireEvent.click(screen.getByRole("option", { name: /Source view/ }));
    expect(asked).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    render(<NewTabDialog onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "New tab" }), { key: "s" });
    expect(asked).toHaveBeenCalledTimes(2);
    window.removeEventListener(OPEN_SOURCE_VIEW_EVENT, asked);
  });

  it("sv_open_tab: opens at the active folder's project root, once per root", async () => {
    h.handlers.project_root = async ({ path }) => (String(path).startsWith("/code/shop") ? "/code/shop" : path);
    const before = useTabStore.getState().tabs.length;
    await openSourceView("/code/shop/src/lib");
    expect(calls("project_root")).toEqual([["project_root", { path: "/code/shop/src/lib" }]]);
    const s = useTabStore.getState();
    const tab = s.tabs.find((t) => t.id === s.activeTabId)!;
    expect(s.tabs.length).toBe(before + 1);
    expect(tab.type).toBe("source");
    expect(tab.sourceRoot).toBe("/code/shop");
    expect(tab.name).toContain("shop");

    // The same project again focuses that tab.
    useTabStore.getState().setActiveTab(s.tabs[0].id);
    await openSourceView("/code/shop");
    expect(useTabStore.getState().tabs.length).toBe(before + 1);
    expect(useTabStore.getState().activeTabId).toBe(tab.id);
  });

  it("sv_open_tab: with no folder it says so and opens nothing", async () => {
    const notes: unknown[] = [];
    const onNote = (e: Event) => notes.push((e as CustomEvent).detail);
    window.addEventListener("agent-notification", onNote);
    const before = useTabStore.getState().tabs.length;
    await openSourceView(null);
    expect(useTabStore.getState().tabs.length).toBe(before);
    expect(notes).toHaveLength(1);
    window.removeEventListener("agent-notification", onNote);
  });

  it("sv_open_tab: App listens for the request and shows the tab; a session keeps it", async () => {
    const app = readFileSync(resolve(REPO, "src/App.tsx"), "utf8");
    expect(app).toMatch(/addEventListener\(OPEN_SOURCE_VIEW_EVENT/);
    expect(app).toMatch(/openSourceView\(activeCwdRef\.current\)/);
    expect(app).toMatch(/activeTab\.type === "source" && activeTab\.sourceRoot/);

    useTabStore.getState().addSourceTab("/code/shop");
    await saveSession();
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    const restored = useTabStore.getState().tabs.find((t) => t.type === "source");
    expect(restored?.sourceRoot).toBe("/code/shop");
  });
});

describe("sv_tree", () => {
  it("sv_tree: lists the root, one level at a time, folders first as Rust sorts them", async () => {
    render(<SourceTab root="/r" />);
    const tree = await screen.findByRole("tree", { name: "Files in r" });
    await treeItem("main.rs");
    expect(within(tree).getAllByRole("treeitem").map((e) => e.getAttribute("aria-label"))).toEqual(["src", "README.md", "main.rs"]);
    expect(calls("source_list_dir")).toEqual([["source_list_dir", { path: "/r" }]]);
    expect(screen.queryByRole("treeitem", { name: "lib.rs" })).toBeNull();

    // A folder is read when it is first opened, and only then.
    const src = await treeItem("src");
    expect(src.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(src);
    await treeItem("lib.rs");
    expect(src.getAttribute("aria-expanded")).toBe("true");
    expect(calls("source_list_dir").map((c) => (c[1] as { path: string }).path)).toEqual(["/r", "/r/src"]);
    fireEvent.click(src);
    expect(screen.queryByRole("treeitem", { name: "lib.rs" })).toBeNull();
    fireEvent.click(src);
    await treeItem("lib.rs");
    expect(calls("source_list_dir")).toHaveLength(2);
  });

  it("sv_tree: a folder that can't be read says so", async () => {
    h.handlers.source_list_dir = async ({ path }) => {
      if (path === "/r") return [dir("/r/gone")];
      throw new Error(`Failed to read directory ${path}: Permission denied`);
    };
    render(<SourceTab root="/r" />);
    fireEvent.click(await treeItem("gone"));
    await screen.findByText(/Can't list gone: .*Permission denied/);
  });
});

describe("sv_open_file", () => {
  it("sv_open_file: a click shows the file read-only, highlighted by its language", async () => {
    render(<SourceTab root="/r" />);
    fireEvent.click(await treeItem("main.rs"));
    await findMountedEditor();
    expect(calls("read_text_head")[0]).toEqual(["read_text_head", { path: "/r/main.rs", maxBytes: 2097152 }]);
    const last = stub.renders[stub.renders.length - 1];
    expect(last.language).toBe("rust");
    expect((last.options as Record<string, unknown>).readOnly).toBe(true);
    expect((last.options as Record<string, unknown>).ariaLabel).toBe("main.rs, read-only");
    expect(lastEditor().getValue()).toBe("fn main() {}\n");
    expect((await treeItem("main.rs")).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(await treeItem("README.md"));
    await waitFor(() => expect(lastEditor().getValue()).toBe("# r\n"));
    expect(stub.renders[stub.renders.length - 1].language).toBe("markdown");
  });

  it("sv_open_file: a large file is truncated and a binary refused, with the side panel's messages", async () => {
    disk["/r/main.rs"] = head("x".repeat(100), { size: Math.round(48.3 * MiB), truncated: true });
    disk["/r/README.md"] = head("", { size: Math.round(3.2 * MiB), binary: true });
    render(<SourceTab root="/r" />);
    fireEvent.click(await treeItem("main.rs"));
    await findMountedEditor();
    statusWith("Showing the first 2.0 MB of 48.3 MB.");

    fireEvent.click(await treeItem("README.md"));
    await screen.findByText("Binary file (3.2 MB), not shown.");
    statusWith("Binary file (3.2 MB), not shown.");
    expect(screen.queryByTestId("monaco-stub")).toBeNull();
  });

  it("sv_open_file: a file that can't be read says so", async () => {
    h.handlers.read_text_head = async () => { throw "Failed to read /r/main.rs: Permission denied (os error 13)"; };
    render(<SourceTab root="/r" />);
    fireEvent.click(await treeItem("main.rs"));
    await screen.findByText(/Can't open main\.rs: .*Permission denied/);
  });
});

describe("sv_search", () => {
  const hit = (rel: string, line: number, text: string) => ({ path: `/r/${rel}`, rel, line, text });
  const search = (q: string) => {
    const box = screen.getByRole("searchbox", { name: "Search in files" });
    fireEvent.change(box, { target: { value: q } });
    fireEvent.keyDown(box, { key: "Enter" });
  };

  it("sv_search: shows path:line: text hits; a hit opens the file at that line", async () => {
    disk["/r/src/lib.rs"] = head(Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n"));
    h.handlers.source_search = async () => ({ hits: [hit("main.rs", 1, "fn main() {}"), hit("src/lib.rs", 30, "line 30")], truncated: false, cancelled: false });
    render(<SourceTab root="/r" />);
    await treeItem("main.rs");
    search("fn");
    const results = await screen.findByRole("list", { name: "Search results" });
    expect(calls("source_search")).toEqual([["source_search", { root: "/r", query: "fn" }]]);
    expect(within(results).getAllByRole("button").map((b) => b.textContent)).toEqual(["main.rs:1: fn main() {}", "src/lib.rs:30: line 30"]);
    statusWith("2 matches");

    fireEvent.click(screen.getByRole("button", { name: "src/lib.rs:30: line 30" }));
    await findMountedEditor();
    await waitFor(() => expect(lastEditor().revealed).toEqual([30]));
    expect(lastEditor().positions).toEqual([{ lineNumber: 30, column: 1 }]);
    expect(calls("read_text_head").map((c) => (c[1] as { path: string }).path)).toContain("/r/src/lib.rs");
  });

  it("sv_search: at most 1,000 hits, and it says so", async () => {
    h.handlers.source_search = async () => ({
      hits: Array.from({ length: 1000 }, (_, i) => hit("big.txt", i + 1, "x")),
      truncated: true,
      cancelled: false,
    });
    render(<SourceTab root="/r" />);
    search("x");
    await screen.findByRole("list", { name: "Search results" });
    statusWith("First 1,000 matches shown");
  });

  it("sv_search: a new search replaces the one before; its late answer is dropped", async () => {
    const first = deferred<unknown>();
    h.handlers.source_search = ({ query }) => (query === "old"
      ? first.promise
      : Promise.resolve({ hits: [hit("main.rs", 1, "new hit")], truncated: false, cancelled: false }));
    render(<SourceTab root="/r" />);
    search("old");
    search("new");
    await screen.findByRole("button", { name: "main.rs:1: new hit" });
    await act(async () => { first.resolve({ hits: [hit("README.md", 1, "old hit")], truncated: false, cancelled: true }); });
    expect(screen.queryByRole("button", { name: /old hit/ })).toBeNull();
    expect(screen.getByRole("button", { name: "main.rs:1: new hit" })).toBeTruthy();
  });

  it("sv_search: typing searches after a pause; clearing goes back to the tree", async () => {
    h.handlers.source_search = async () => ({ hits: [], truncated: false, cancelled: false });
    render(<SourceTab root="/r" />);
    await treeItem("main.rs");
    const box = screen.getByRole("searchbox", { name: "Search in files" });
    fireEvent.change(box, { target: { value: "zzz" } });
    await waitFor(() => expect(calls("source_search")).toHaveLength(1));
    statusWith("No matches");
    expect(screen.queryByRole("tree")).toBeNull();
    fireEvent.keyDown(box, { key: "Escape" });
    await treeItem("main.rs");
  });
});

describe("sv_follow", () => {
  it("sv_follow: the open file follows live edits and keeps the reader's place", async () => {
    render(<SourceTab root="/r" />);
    fireEvent.click(await treeItem("main.rs"));
    await findMountedEditor();
    await waitFor(() => expect(calls("watch_file")).toHaveLength(1));
    expect((calls("watch_file")[0][1] as { path: string }).path).toBe("/r/main.rs");
    expect(calls("watch_directory")).toEqual([]);
    await screen.findByText("● LIVE");

    const ed = lastEditor();
    ed.scrollTop = 480;
    ed.position = { lineNumber: 30, column: 4 };
    disk["/r/main.rs"] = head("fn main() { println!(\"hi\"); }\n");
    await act(async () => { h.channels[0].onmessage?.({ type: "changed", path: "/r/main.rs" }); });
    await waitFor(() => expect(ed.getValue()).toBe("fn main() { println!(\"hi\"); }\n"));
    expect(stub.editors).toHaveLength(1);
    expect(ed.scrollTop).toBe(480);
    expect(ed.position).toEqual({ lineNumber: 30, column: 4 });
  });

  it("sv_follow: a deleted file says so over its last content; another file drops the watch", async () => {
    render(<SourceTab root="/r" />);
    fireEvent.click(await treeItem("main.rs"));
    await findMountedEditor();
    await waitFor(() => expect(calls("watch_file")).toHaveLength(1));
    delete disk["/r/main.rs"];
    await act(async () => { h.channels[0].onmessage?.({ type: "removed", path: "/r/main.rs" }); });
    await screen.findByText("Deleted on disk");
    statusWith("Deleted on disk");
    expect(lastEditor().getValue()).toBe("fn main() {}\n");

    fireEvent.click(await treeItem("README.md"));
    await waitFor(() => expect(calls("watch_file").map((c) => (c[1] as { path: string }).path)).toContain("/r/README.md"));
    expect(screen.queryByText("Deleted on disk")).toBeNull();
  });
});

describe("tr_entry_points (the source tab, story CV2)", () => {
  it("Trace on the cursor's word opens the pane for that symbol, relative to the root; a row opens its line", async () => {
    disk["/r/src/lib.rs"] = head("pub fn lib() {}\n\nfn other() {\n    lib();\n}\n");
    h.handlers.trace_grep = async ({ root, name }) => {
      expect([root, name]).toEqual(["/r", "lib"]);
      return { hits: [
        { path: "src/lib.rs", line: 1, text: "pub fn lib() {}", enclosing: null, definition: true },
        { path: "main.rs", line: 2, text: "    lib();", enclosing: { name: "main", line: 1 }, definition: false },
      ], truncated: false };
    };
    h.handlers.changes_status = async () => ({ root: "/r", name: "r", branch: "main", files: [{ path: "main.rs" }] });
    render(<SourceTab root="/r" />);
    fireEvent.click(await treeItem("src"));
    fireEvent.click(await treeItem("lib.rs"));
    await findMountedEditor();
    const ed = lastEditor() as unknown as {
      actions: { id: string; label: string; keybindings: number[]; contextMenuGroupId: string; run(): void }[];
      getSelection(): unknown; getModel(): unknown; getPosition(): unknown;
    };
    const trace = ed.actions.find((a) => a.label === "Trace")!;
    expect(trace.keybindings).toEqual([512 | 1024 | 38]);
    expect(trace.contextMenuGroupId).toBe("navigation");
    // The cursor on "lib" in line 4, nothing selected.
    ed.getSelection = () => ({ startLineNumber: 4, startColumn: 6, endLineNumber: 4, endColumn: 6, isEmpty: () => true });
    ed.getPosition = () => ({ lineNumber: 4, column: 6 });
    ed.getModel = () => ({ getValueInRange: () => "", getWordAtPosition: () => ({ word: "lib", startColumn: 5, endColumn: 8 }) });
    act(() => trace.run());

    const pane = await screen.findByRole("region", { name: "Trace" });
    expect(within(pane).getByText("lib", { selector: "code" })).toBeTruthy();
    await within(pane).findByText("main()");
    await within(pane).findByText("changed");
    fireEvent.click(within(pane).getByText("main()"));
    await waitFor(() => expect(lastEditor().getValue()).toBe("fn main() {}\n"));
    expect(lastEditor().revealed).toContain(2);
  });
});

describe("sv_budget", () => {
  it("sv_budget: App loads the source tab lazily, and the tab loads Monaco lazily", () => {
    const app = readFileSync(resolve(REPO, "src/App.tsx"), "utf8");
    expect(app).toMatch(/const SourceTab = lazy\(\(\) => import\("\.\/components\/source\/SourceTab"\)\)/);
    expect(app).not.toMatch(/^import .*components\/source\//m);
    const tab = readFileSync(resolve(REPO, "src/components/source/SourceTab.tsx"), "utf8");
    expect(tab).toMatch(/lazy\(\(\) => import\("\.\.\/viewer\/CodeView"\)\)/);
    expect(tab).not.toMatch(/^import .*(CodeView|MonacoWrapper|monaco-editor|@monaco-editor)/m);
  });
});
