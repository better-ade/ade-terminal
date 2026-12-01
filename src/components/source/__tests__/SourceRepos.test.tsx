import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, act, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story SV3: the source tab covers every repository in the hub's ACCESS.md.
 * Each describe is one acceptance criterion, named as the story names it; the
 * Rust halves (sr_access_parse, sr_hub_root, sr_dedupe_and_cap, sr_search_all,
 * sv_read_only) are in `src-tauri/src/related_repos.rs` and `source.rs`.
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
import { useTabStore } from "../../../stores/tabStore";

const head = (text: string) => ({ text, size: text.length, truncated: false, binary: false, lossy: false });
const dir = (path: string) => ({ name: path.split("/").pop()!, path, isDir: true });
const file = (path: string) => ({ name: path.split("/").pop()!, path, isDir: false });
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);
const repo = (root: string, branch = "main") => ({ root, name: root.split("/").pop()!, branch });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const TREE: Record<string, unknown[]> = {
  "/hub": [dir("/hub/projects"), file("/hub/ACCESS.md")],
  "/hub/projects": [file("/hub/projects/notes.md")],
  "/code/shop": [dir("/code/shop/src"), file("/code/shop/package.json")],
  "/code/shop/src": [file("/code/shop/src/app.ts"), file("/code/shop/src/lib.rs")],
  "/code/api": [file("/code/api/main.go")],
  "/code/web": [file("/code/web/index.html")],
};
const RELATED = {
  own: repo("/hub"),
  repos: [repo("/code/shop", "dev"), repo("/code/api")],
  skipped: ["/code/gone"],
  overflow: ["/code/x1", "/code/x2"],
};
const NONE = { own: repo("/hub"), repos: [], skipped: [], overflow: [] };
let related: unknown;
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
  related = RELATED;
  disk = { "/code/shop/src/app.ts": head(Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n")) };
  h.handlers = {
    related_repos: async () => related,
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
const listed = (path: string) => calls("source_list_dir").map((c) => (c[1] as { path: string }).path).filter((p) => p === path);
const hit = (root: string, rel: string, line: number, text: string) => ({ path: `${root}/${rel}`, rel, line, text, root });
const search = (q: string) => {
  const box = screen.getByRole("searchbox", { name: "Search in files" });
  fireEvent.change(box, { target: { value: q } });
  fireEvent.keyDown(box, { key: "Enter" });
};
const ALL = ["/hub", "/code/shop", "/code/api"];

describe("sr_tree_nodes", () => {
  it("sr_tree_nodes: one top-level node per repository, own first, each expanding lazily", async () => {
    render(<SourceTab root="/hub" />);
    await treeItem("shop · dev");
    expect(calls("related_repos")[0]).toEqual(["related_repos", { dir: "/hub" }]);
    const tree = screen.getByRole("tree", { name: "Files in hub" });
    const top = within(tree).getAllByRole("treeitem").filter((e) => e.getAttribute("aria-level") === "1");
    expect(top.map((e) => e.getAttribute("aria-label"))).toEqual(["hub · main", "shop · dev", "api · main"]);
    expect(top.map((e) => e.getAttribute("title"))).toEqual(ALL);

    // The own repository is open, as SV1's root was; the others are read on first open.
    expect(top[0].getAttribute("aria-expanded")).toBe("true");
    expect((await treeItem("ACCESS.md")).getAttribute("aria-level")).toBe("2");
    expect(top[1].getAttribute("aria-expanded")).toBe("false");
    expect(listed("/code/shop")).toEqual([]);
    fireEvent.click(top[1]);
    const src = await treeItem("src");
    expect(src.getAttribute("aria-level")).toBe("2");
    expect(listed("/code/shop")).toHaveLength(1);
    fireEvent.click(src);
    expect((await treeItem("app.ts")).getAttribute("aria-level")).toBe("3");
    fireEvent.click(top[1]);
    expect(screen.queryByRole("treeitem", { name: "src" })).toBeNull();
    expect(listed("/code/api")).toEqual([]);

    // A checkout that isn't there, and the ones past the cap.
    expect(screen.getByText("not found: /code/gone")).toBeTruthy();
    const more = screen.getByText("+2 more");
    expect(more.getAttribute("title")).toContain("/code/x1");
  });

  it("sr_tree_nodes: with no related repositories the tree is SV1's", async () => {
    related = NONE;
    render(<SourceTab root="/hub" />);
    await treeItem("ACCESS.md");
    await waitFor(() => expect(calls("related_repos").length).toBeGreaterThan(0));
    const tree = screen.getByRole("tree", { name: "Files in hub" });
    expect(within(tree).getAllByRole("treeitem").map((e) => [e.getAttribute("aria-label"), e.getAttribute("aria-level")]))
      .toEqual([["projects", "1"], ["ACCESS.md", "1"]]);
    expect(screen.queryByRole("treeitem", { name: /·/ })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Search scope" })).toBeNull();
  });

  it("sr_tree_nodes: when the list can't be read the tab is SV1's", async () => {
    delete h.handlers.related_repos;
    render(<SourceTab root="/hub" />);
    await treeItem("ACCESS.md");
    expect(screen.queryByRole("treeitem", { name: /·/ })).toBeNull();
  });
});

describe("sr_search_all", () => {
  it("sr_search_all: one search over every repository, hits grouped by repository", async () => {
    h.handlers.source_search_roots = async () => ({
      hits: [hit("/hub", "ACCESS.md", 4, "fn hub"), hit("/code/shop", "src/app.ts", 3, "fn shop"), hit("/code/shop", "package.json", 1, "fn pkg")],
      truncated: false,
      cancelled: false,
    });
    render(<SourceTab root="/hub" />);
    await treeItem("shop · dev");
    search("fn");
    await screen.findByRole("list", { name: "Results in shop" });
    expect(calls("source_search_roots")).toEqual([["source_search_roots", { roots: ALL, query: "fn" }]]);
    expect(calls("source_search")).toEqual([]);
    const groups = within(screen.getByRole("list", { name: "Search results" })).getAllByRole("list");
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["Results in hub", "Results in shop"]);
    expect(within(groups[1]).getAllByRole("button").map((b) => b.textContent)).toEqual(["src/app.ts:3: fn shop", "package.json:1: fn pkg"]);
    expect(screen.getByText("3 matches")).toBeTruthy();
  });

  it("sr_search_all: the cap is for the whole search", async () => {
    h.handlers.source_search_roots = async () => ({
      hits: [
        ...Array.from({ length: 600 }, (_, i) => hit("/hub", "a.txt", i + 1, "x")),
        ...Array.from({ length: 400 }, (_, i) => hit("/code/api", "b.txt", i + 1, "x")),
      ],
      truncated: true,
      cancelled: false,
    });
    render(<SourceTab root="/hub" />);
    await treeItem("shop · dev");
    search("x");
    await screen.findByRole("list", { name: "Results in api" });
    expect(screen.getByText("First 1,000 matches shown")).toBeTruthy();
  });

  it("sr_search_all: a new search replaces the running one; its late answer is dropped", async () => {
    const first = deferred<unknown>();
    h.handlers.source_search_roots = ({ query }) => (query === "old"
      ? first.promise
      : Promise.resolve({ hits: [hit("/code/api", "main.go", 1, "new hit")], truncated: false, cancelled: false }));
    render(<SourceTab root="/hub" />);
    await treeItem("shop · dev");
    search("old");
    search("new");
    await screen.findByRole("button", { name: "main.go:1: new hit" });
    await act(async () => { first.resolve({ hits: [hit("/hub", "ACCESS.md", 1, "old hit")], truncated: false, cancelled: true }); });
    expect(screen.queryByRole("button", { name: /old hit/ })).toBeNull();
    expect(screen.getByRole("button", { name: "main.go:1: new hit" })).toBeTruthy();
  });
});

describe("sr_scope", () => {
  it("sr_scope: the scope menu narrows the search to one repository and back to All", async () => {
    h.handlers.source_search_roots = async ({ roots }) => ({
      hits: (roots as string[]).map((r) => hit(r, "f.txt", 1, "q")),
      truncated: false,
      cancelled: false,
    });
    render(<SourceTab root="/hub" />);
    await treeItem("shop · dev");
    const scope = screen.getByRole("combobox", { name: "Search scope" }) as HTMLSelectElement;
    expect(scope.value).toBe("");
    expect(Array.from(scope.options).map((o) => o.textContent)).toEqual(["All", "hub", "shop", "api"]);
    search("q");
    await screen.findByRole("list", { name: "Results in api" });

    // Narrowing searches again, in that repository only.
    fireEvent.change(scope, { target: { value: "/code/shop" } });
    await waitFor(() => expect(calls("source_search_roots")).toHaveLength(2));
    expect(calls("source_search_roots")[1][1]).toEqual({ roots: ["/code/shop"], query: "q" });
    await waitFor(() => expect(screen.queryByRole("list", { name: "Results in api" })).toBeNull());
    expect(screen.getByRole("list", { name: "Results in shop" })).toBeTruthy();

    // A new query keeps the scope; All goes back to every repository.
    search("q2");
    await waitFor(() => expect(calls("source_search_roots")).toHaveLength(3));
    expect(calls("source_search_roots")[2][1]).toEqual({ roots: ["/code/shop"], query: "q2" });
    fireEvent.change(scope, { target: { value: "" } });
    await waitFor(() => expect(calls("source_search_roots")).toHaveLength(4));
    expect(calls("source_search_roots")[3][1]).toEqual({ roots: ALL, query: "q2" });
  });
});

describe("sr_open_hit", () => {
  it("sr_open_hit: a hit in a related repository opens at its line, follows edits, and opens in a tab", async () => {
    h.handlers.source_search_roots = async () => ({ hits: [hit("/code/shop", "src/app.ts", 3, "line 3")], truncated: false, cancelled: false });
    render(<SourceTab root="/hub" />);
    await treeItem("shop · dev");
    search("line");
    fireEvent.click(await screen.findByRole("button", { name: "src/app.ts:3: line 3" }));
    await findMountedEditor();
    await waitFor(() => expect(lastEditor().revealed).toEqual([3]));
    expect(calls("read_text_head").map((c) => (c[1] as { path: string }).path)).toContain("/code/shop/src/app.ts");
    // The footer names it within its own repository.
    expect(screen.getByText("shop/src/app.ts", { selector: ".source-tab__name" }).getAttribute("title")).toBe("/code/shop/src/app.ts");

    // Live: the file's own watch, and a change re-reads it.
    await waitFor(() => expect(calls("watch_file").map((c) => (c[1] as { path: string }).path)).toContain("/code/shop/src/app.ts"));
    const at = calls("watch_file").findIndex((c) => (c[1] as { path: string }).path === "/code/shop/src/app.ts");
    disk["/code/shop/src/app.ts"] = head("edited\n");
    await act(async () => { h.channels[at].onmessage?.({ type: "changed", path: "/code/shop/src/app.ts" }); });
    await waitFor(() => expect(lastEditor().getValue()).toBe("edited\n"));

    fireEvent.click(screen.getByRole("button", { name: "Open in tab" }));
    expect(useTabStore.getState().tabs.some((t) => t.type === "editor" && t.editorFilePath === "/code/shop/src/app.ts")).toBe(true);
  });

  it("sr_open_hit: Trace in a related repository's file runs in that repository", async () => {
    disk["/code/shop/src/lib.rs"] = head("pub fn app() {}\n");
    h.handlers.trace_grep = async () => ({ hits: [], truncated: false });
    h.handlers.changes_status = async () => null;
    render(<SourceTab root="/hub" />);
    fireEvent.click(await treeItem("shop · dev"));
    fireEvent.click(await treeItem("src"));
    fireEvent.click(await treeItem("lib.rs"));
    await findMountedEditor();
    const ed = lastEditor() as unknown as {
      actions: { label: string; run(): void }[];
      getSelection(): unknown; getModel(): unknown; getPosition(): unknown;
    };
    ed.getSelection = () => ({ startLineNumber: 1, startColumn: 9, endLineNumber: 1, endColumn: 9, isEmpty: () => true });
    ed.getPosition = () => ({ lineNumber: 1, column: 9 });
    ed.getModel = () => ({ getValueInRange: () => "", getWordAtPosition: () => ({ word: "app", startColumn: 8, endColumn: 11 }) });
    act(() => ed.actions.find((a) => a.label === "Trace")!.run());
    await screen.findByRole("region", { name: "Trace" });
    await waitFor(() => expect(calls("trace_grep").length).toBeGreaterThan(0));
    expect(calls("trace_grep").map((c) => (c[1] as { root: string }).root)).toEqual(calls("trace_grep").map(() => "/code/shop"));
  });
});

describe("sr_reload", () => {
  it("sr_reload: editing ACCESS.md while the tab is open reloads the list", async () => {
    render(<SourceTab root="/hub" />);
    await treeItem("shop · dev");
    await waitFor(() => expect(calls("watch_file").map((c) => (c[1] as { path: string }).path)).toContain("/hub/ACCESS.md"));
    const at = calls("watch_file").findIndex((c) => (c[1] as { path: string }).path === "/hub/ACCESS.md");
    const before = calls("related_repos").length;
    expect(screen.queryByRole("treeitem", { name: "web · main" })).toBeNull();

    related = { ...RELATED, repos: [...RELATED.repos, repo("/code/web")] };
    await act(async () => { h.channels[at].onmessage?.({ type: "changed", path: "/hub/ACCESS.md" }); });
    await treeItem("web · main");
    expect(calls("related_repos").length).toBeGreaterThan(before);
    expect(calls("related_repos").every((c) => (c[1] as { dir: string }).dir === "/hub")).toBe(true);
  });
});
