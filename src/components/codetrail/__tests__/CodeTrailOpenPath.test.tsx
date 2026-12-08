import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story CT2: Open path and Add repository in the Code trail tab. Each
 * describe is one acceptance criterion, named as the story names it; op_parse
 * is in `src/lib/__tests__/codeTrail.test.ts`, op_files_cap_cache,
 * op_files_contained, ar_backend_picks, ar_rejects and the Rust halves of
 * ar_restore_revalidates and ar_remove in `src-tauri/src/code_trail.rs`.
 */

type Handler = (args: Record<string, unknown>) => unknown;
type Chan = { onmessage: ((e: unknown) => void) | null };
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  watches: {} as Record<string, Chan>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (h.handlers[cmd]) return h.handlers[cmd](args);
    throw new Error(`unexpected command: ${cmd}`);
  }),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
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
import { stub } from "../../editor/__tests__/monacoStub";
import CodeTrailTab from "../CodeTrailTab";
import { useTabStore, saveSession, loadSession } from "../../../stores/tabStore";
import type { TrailRepos } from "../../../lib/codeTrail";
import { IS_MAC } from "../../../lib/shortcuts";
import { repoItem, escapeDialog } from "./tree";

const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);

/** Files on "disk", by root. */
let disk: Record<string, string[]>;
let opened: TrailRepos;

const UNCHANGED = { added: [], changed: [], removedAfter: [], deleted: false };

beforeEach(() => {
  stub.reset();
  h.watches = {};
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  disk = {
    "/w/app": ["src/lib/git.ts", "src/main.rs", "tools/git.rs"],
    "/w/api": ["src/main.rs", "apps/api/src/x.ts", "lib/git.rs"],
  };
  opened = {
    own: { root: "/w/app", name: "app", branch: "main", via: null },
    repos: [{ root: "/w/api", name: "api", branch: "dev", via: "ACCESS.md" }],
    skipped: [],
    overflow: [],
    added: [],
    addedMissing: [],
    hub: false,
    accessFiles: ["ACCESS.md"],
  };
  h.handlers = {
    trail_open: async () => opened,
    trail_close: async () => null,
    changes_status: async ({ dir }) => ({ root: dir, name: "x", branch: "main", files: [] }),
    changes_ignored: async () => [],
    watch_directory: async ({ dir, onEvent }) => {
      h.watches[String(dir)] = onEvent as Chan;
      return Object.keys(h.watches).length;
    },
    unwatch_directory: async () => null,
    trail_read: async ({ root, path }) => {
      if (!disk[String(root)]?.includes(String(path))) throw new Error(`No such file: ${path}`);
      return { text: `${root}/${path}\n`, marks: UNCHANGED, truncated: false };
    },
    trail_files: async ({ root }) => ({ files: disk[String(root)] ?? [], capped: false }),
    trail_files_drop: async () => null,
  };
});

const box = () => screen.getByRole("combobox", { name: "Open path" });
/** Story CT5b: the repositories at the explorer's top level. */
const topRepos = () => Array.from(screen.getByRole("tree").querySelectorAll(":scope > [role=treeitem]")).map((r) => r.getAttribute("aria-label"));
async function openPath(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: "Enter" });
}
const last = () => stub.editors[stub.editors.length - 1];
const reads = () => calls("trail_read").map((c) => c[1] as { root: string; path: string });

describe("op_resolve_order", () => {
  it("op_resolve_order: an absolute path under a root opens there, before any relative or suffix match", async () => {
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    await openPath("/w/api/src/main.rs:12");
    await waitFor(() => expect(stub.editors.length).toBe(1));
    expect(stub.editors[0].getValue()).toBe("/w/api/src/main.rs\n");
    expect(reads()[0]).toEqual({ tabId: "t1", root: "/w/api", path: "src/main.rs" });
    expect(calls("trail_files")).toEqual([]);
  });

  it("op_resolve_order: a relative path wins over a suffix match, and in two roots it lists both", async () => {
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    // In one root only: opened, the file index is never asked.
    await openPath("src/lib/git.ts:4:9");
    await waitFor(() => expect(stub.editors.length).toBe(1));
    expect(stub.editors[0].getValue()).toBe("/w/app/src/lib/git.ts\n");
    expect(calls("trail_files")).toEqual([]);
    // In both roots: a choice.
    await openPath("src/main.rs");
    const choices = await screen.findByRole("listbox", { name: "Matches" });
    expect(within(choices).getAllByRole("option").map((o) => o.textContent)).toEqual(["app/src/main.rs", "api/src/main.rs"]);
    fireEvent.click(within(choices).getByText("api/src/main.rs"));
    await waitFor(() => expect(last()?.getValue()).toBe("/w/api/src/main.rs\n"));
    expect(screen.queryByRole("listbox", { name: "Matches" })).toBeNull();
  });

  it("op_resolve_order: then the shortest unique suffix, asking each root's index lazily; ambiguous lists choices", async () => {
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    // A root's status drops its cached index. Both first statuses land before the
    // count below, or one landing mid-test (a slow runner) asks the index again.
    await waitFor(() => expect(new Set(calls("changes_status").map((c) => (c[1] as { dir: string }).dir))).toEqual(new Set(["/w/app", "/w/api"])));
    // A path from another checkout: one file ends it.
    await openPath("(/ci/build/apps/api/src/x.ts:10)");
    await waitFor(() => expect(stub.editors.length).toBe(1));
    expect(stub.editors[0].getValue()).toBe("/w/api/apps/api/src/x.ts\n");
    expect(calls("trail_files").map((c) => c[1])).toEqual([{ tabId: "t1", root: "/w/app" }, { tabId: "t1", root: "/w/api" }]);
    // git.rs: tools/git.rs in app, lib/git.rs in api.
    await openPath("git.rs:15");
    const choices = await screen.findByRole("listbox", { name: "Matches" });
    expect(within(choices).getAllByRole("option").map((o) => o.textContent)).toEqual(["app/tools/git.rs", "api/lib/git.rs"]);
    // The index is cached in the tab too: not asked again.
    expect(calls("trail_files")).toHaveLength(2);
  });

  it("op_resolve_order: no match says so", async () => {
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    await openPath("nowhere.ts:3");
    await screen.findByText("No file matches nowhere.ts");
    expect(stub.editors.length).toBe(0);
  });

  it("op_resolve_order: an unchanged file opened twice joins Opened once", async () => {
    render(<CodeTrailTab tabId="t-op" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    await openPath("src/lib/git.ts");
    await waitFor(() => expect(stub.editors.length).toBe(1));
    await openPath("src/lib/git.ts:2");
    const regionOpened = await within(await repoItem("app")).findByRole("treeitem", { name: "Opened" });
    await waitFor(() => expect(within(regionOpened).getAllByText("git.ts")).toHaveLength(1));
  });

  it("op_resolve_order: ⌘P in the tab focuses the box, and stays out of the palette", async () => {
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    const side = screen.getByRole("treeitem", { name: "app" });
    // ⌘P on macOS, Ctrl+Shift+P elsewhere: the app's palette key.
    fireEvent.keyDown(side, { key: "p", code: "KeyP", ...(IS_MAC ? { metaKey: true } : { ctrlKey: true, shiftKey: true }) });
    expect(document.activeElement).toBe(box());
    expect(outside).not.toHaveBeenCalled();
    window.removeEventListener("keydown", outside);
  });

  it("op_resolve_order: a watcher event drops the root's index, so the next suffix match asks again", async () => {
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    await openPath("x.ts");
    await waitFor(() => expect(calls("trail_files")).toHaveLength(2));
    await waitFor(() => expect(h.watches["/w/api"]).toBeTruthy());
    disk["/w/api"].push("src/later.ts");
    const before = calls("trail_files_drop").length;
    h.watches["/w/api"].onmessage?.({ type: "changed", path: "/w/api/src/later.ts" });
    await waitFor(() => expect(calls("trail_files_drop").slice(before).map((c) => c[1])).toContainEqual({ tabId: "t1", root: "/w/api" }), { timeout: 2000 });
    await openPath("later.ts");
    await waitFor(() => expect(last()?.getValue()).toBe("/w/api/src/later.ts\n"));
    expect(calls("trail_files").filter((c) => (c[1] as { root: string }).root === "/w/api")).toHaveLength(2);
  });
});

describe("op_files_cap_cache (the webview half)", () => {
  const apiFiles = () => calls("trail_files").filter((c) => (c[1] as { root: string }).root === "/w/api");

  it("a watcher event sends the drop even when the tab holds no list of that root", async () => {
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    await waitFor(() => expect(h.watches["/w/api"]).toBeTruthy());
    const before = calls("trail_files_drop").length;
    h.watches["/w/api"].onmessage?.({ type: "changed", path: "/w/api/src/x.ts" });
    await waitFor(() => expect(calls("trail_files_drop").slice(before).map((c) => c[1])).toContainEqual({ tabId: "t1", root: "/w/api" }), { timeout: 2000 });
    expect(calls("trail_files")).toEqual([]);
  });

  it("a list that was in flight when the watcher fired is not kept", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => { release = r; });
    const serve = h.handlers.trail_files;
    h.handlers.trail_files = async (args) => {
      const list = serve(args);
      if (args.root === "/w/api" && apiFiles().length === 1) await held;
      return list;
    };
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    await waitFor(() => expect(h.watches["/w/api"]).toBeTruthy());
    await openPath("nowhere.ts");
    await waitFor(() => expect(apiFiles()).toHaveLength(1));
    const before = calls("trail_files_drop").length;
    h.watches["/w/api"].onmessage?.({ type: "changed", path: "/w/api/src/later.ts" });
    await waitFor(() => expect(calls("trail_files_drop").length).toBeGreaterThan(before), { timeout: 2000 });
    release();
    await screen.findByText("No file matches nowhere.ts");
    await openPath("nowhere.ts");
    await waitFor(() => expect(apiFiles()).toHaveLength(2));
  });

  it("a failed listing shows its error, and is asked again next time", async () => {
    const serve = h.handlers.trail_files;
    h.handlers.trail_files = async (args) => {
      if (args.root === "/w/api" && apiFiles().length === 1) throw "Can't list the files of /w/api";
      return serve(args);
    };
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    await openPath("x.ts");
    await screen.findByText(/Can't list the files of \/w\/api/);
    expect(stub.editors.length).toBe(0);
    await openPath("x.ts");
    await waitFor(() => expect(last()?.getValue()).toBe("/w/api/apps/api/src/x.ts\n"));
    expect(apiFiles()).toHaveLength(2);
  });
});

describe("ar_backend_picks (the webview half)", () => {
  it("Add repository asks the backend with the tab id alone, and the new section is saved with the tab", async () => {
    const tabId = useTabStore.getState().addCodeTrailTab("/w/app");
    h.handlers.trail_add_repo = async () => ({ root: "/w/lib", name: "lib", branch: "main" });
    render(<CodeTrailTab tabId={tabId} folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    fireEvent.click(screen.getByRole("button", { name: "Add repository…" }));
    await screen.findByRole("treeitem", { name: "lib" });
    expect(calls("trail_add_repo")).toEqual([["trail_add_repo", { tabId }]]);
    expect(useTabStore.getState().tabs.find((t) => t.id === tabId)?.trailAdded).toEqual(["/w/lib"]);
    expect(topRepos()).toEqual(["app", "api", "lib"]);
  });

  it("a cancelled dialog adds nothing; a refused folder says why", async () => {
    let answer: () => unknown = () => null;
    h.handlers.trail_add_repo = async () => answer();
    render(<CodeTrailTab tabId="t1" folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "api" });
    fireEvent.click(screen.getByRole("button", { name: "Add repository…" }));
    await waitFor(() => expect(calls("trail_add_repo")).toHaveLength(1));
    expect(topRepos()).toHaveLength(2);
    answer = () => { throw "Not a git repository: /w/notes"; };
    fireEvent.click(screen.getByRole("button", { name: "Add repository…" }));
    await screen.findByText("Not a git repository: /w/notes");
    expect(topRepos()).toHaveLength(2);
  });

  it("the empty state offers Add repository too", async () => {
    opened = { own: null, repos: [], skipped: [], overflow: [], added: [], addedMissing: [], hub: false, accessFiles: [] };
    h.handlers.trail_add_repo = async () => ({ root: "/w/lib", name: "lib", branch: "main" });
    render(<CodeTrailTab tabId="t1" folder="/tmp/plain" />);
    await screen.findByText("Not a git repository and no ACCESS.md");
    fireEvent.click(screen.getByRole("button", { name: "Add repository…" }));
    await screen.findByRole("treeitem", { name: "lib" });
  });
});

describe("ar_restore_revalidates", () => {
  it("ar_restore_revalidates: the saved roots go to trail_open; one that failed is dimmed \"not found\", one that passed is a section", async () => {
    const tabId = useTabStore.getState().addCodeTrailTab("/w/app");
    useTabStore.getState().setTrailAdded(tabId, ["/w/lib", "/w/gone"]);
    await saveSession();
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    const restored = useTabStore.getState().tabs.find((t) => t.type === "codetrail")!;
    expect(restored.trailAdded).toEqual(["/w/lib", "/w/gone"]);

    opened = { ...opened, added: [{ root: "/w/lib", name: "lib", branch: "main" }], addedMissing: ["/w/gone"] };
    render(<CodeTrailTab tabId={restored.id} folder="/w/app" />);
    await screen.findByRole("treeitem", { name: "lib" });
    expect(calls("trail_open")).toEqual([["trail_open", { tabId: restored.id, dir: "/w/app", added: ["/w/lib", "/w/gone"] }]]);
    const missing = screen.getByText("not found: /w/gone");
    expect(missing.closest(".ct-sec--missing")).toBeTruthy();
    // Not a section: its status is never asked.
    expect(calls("changes_status").map((c) => (c[1] as { dir: string }).dir)).not.toContain("/w/gone");
  });
});

describe("ar_remove", () => {
  it("ar_remove: ✕ on an added section unregisters it, drops it from the tab, and closes its file", async () => {
    const tabId = useTabStore.getState().addCodeTrailTab("/w/app");
    useTabStore.getState().setTrailAdded(tabId, ["/w/lib"]);
    disk["/w/lib"] = ["a.ts"];
    opened = { ...opened, added: [{ root: "/w/lib", name: "lib", branch: "main" }] };
    h.handlers.trail_remove_repo = async () => null;
    render(<CodeTrailTab tabId={tabId} folder="/w/app" />);
    const lib = await screen.findByRole("treeitem", { name: "lib" });
    // Only an added repository has the ✕.
    expect(within(screen.getByRole("treeitem", { name: "api" })).queryByRole("button", { name: /Remove/ })).toBeNull();
    await openPath("/w/lib/a.ts");
    await waitFor(() => expect(stub.editors.length).toBe(1));
    await escapeDialog();
    fireEvent.click(within(lib).getByRole("button", { name: "Remove lib" }));
    await waitFor(() => expect(screen.queryByRole("treeitem", { name: "lib" })).toBeNull());
    expect(calls("trail_remove_repo")).toEqual([["trail_remove_repo", { tabId, root: "/w/lib" }]]);
    expect(useTabStore.getState().tabs.find((t) => t.id === tabId)?.trailAdded).toEqual([]);
    // Story CT19: no file view to empty; its file is closed and nothing pops out.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("treeitem", { name: "a.ts" })).toBeNull();
  });

  it("ar_remove: ✕ on a \"not found\" root forgets it without asking the backend", async () => {
    const tabId = useTabStore.getState().addCodeTrailTab("/w/app");
    useTabStore.getState().setTrailAdded(tabId, ["/w/gone"]);
    opened = { ...opened, addedMissing: ["/w/gone"] };
    render(<CodeTrailTab tabId={tabId} folder="/w/app" />);
    await screen.findByText("not found: /w/gone");
    fireEvent.click(screen.getByRole("button", { name: "Remove /w/gone" }));
    await waitFor(() => expect(screen.queryByText("not found: /w/gone")).toBeNull());
    expect(calls("trail_remove_repo")).toEqual([]);
    expect(useTabStore.getState().tabs.find((t) => t.id === tabId)?.trailAdded).toEqual([]);
  });
});
