import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, act, cleanup } from "@testing-library/react";

/**
 * Story CT5b: the Code trail explorer, one tree of the repositories. Each
 * describe is one acceptance criterion, named as the story names it;
 * ct5b_budget is `npm run perf:check`.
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
import { dismissPop } from "./tree";
import { FILTER_MS, FOLDER_MAX } from "../RepoSections";
import { useTabStore, saveSession, loadSession } from "../../../stores/tabStore";
import type { ChangedFile, Changes } from "../../../lib/changes";
import type { TrailRepos } from "../../../lib/codeTrail";

beforeAll(async () => {
  await import("../../viewer/CodeView");
});

const APP = "/w/app";
const API = "/w/api";
const WEB = "/w/web";
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);
const ch = (path: string, status: string, added = 1, removed = 0): ChangedFile =>
  ({ path, oldPath: null, status, added, removed, binary: false, mtimeMs: 1 } as ChangedFile);

let opened: TrailRepos;
let status: Record<string, Changes>;
let disk: Record<string, { files: string[]; capped: boolean }>;

beforeEach(() => {
  stub.reset();
  h.watches = {};
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  opened = {
    own: { root: APP, name: "app", branch: "main", via: null },
    repos: [
      { root: API, name: "api", branch: "dev", via: "ACCESS.md" },
      { root: WEB, name: "web", branch: "feat/x", via: "docs/ACCESS.md" },
    ],
    skipped: [],
    overflow: ["/w/r13", "/w/r14"],
    added: [],
    addedMissing: [],
    hub: true,
    accessFiles: ["ACCESS.md", "docs/ACCESS.md"],
  };
  status = {
    [APP]: { root: APP, name: "app", branch: "main", files: [ch("src/a.ts", "M", 5, 1), ch("src/new.ts", "A", 3, 0), ch("old.ts", "D", 0, 4)] },
    [API]: { root: API, name: "api", branch: "dev", files: [ch("src/main.rs", "M", 2, 2)] },
    [WEB]: { root: WEB, name: "web", branch: "feat/x", files: [] },
  };
  disk = {
    [APP]: { files: ["README.md", "src/a.ts", "src/b.ts", "src/new.ts", "tools/git.rs"], capped: false },
    [API]: { files: ["src/main.rs"], capped: false },
    [WEB]: { files: [], capped: false },
  };
  h.handlers = {
    trail_open: async () => opened,
    trail_close: async () => null,
    changes_status: async ({ dir }) => status[String(dir)] ?? null,
    changes_ignored: async () => [],
    watch_directory: async ({ dir, onEvent }) => {
      h.watches[String(dir)] = onEvent as Chan;
      return Object.keys(h.watches).length;
    },
    unwatch_directory: async () => null,
    trail_read: async ({ root, path }) => ({
      text: `${root}/${path}\n`,
      marks: { added: [], changed: [], removedAfter: [], deleted: false },
      truncated: false,
    }),
    trail_files: async ({ root }) => disk[String(root)] ?? { files: [], capped: false },
    trail_files_drop: async () => null,
  };
});

afterEach(() => {
  vi.useRealTimers();
});

const tree = () => screen.getByRole("tree", { name: "Repositories" });
const item = (name: string | RegExp, scope: HTMLElement = document.body) => within(scope).getByRole("treeitem", { name });
const row = (el: HTMLElement) => el.querySelector(":scope > .ct-row") as HTMLElement;
const sub = (el: HTMLElement) => row(el).querySelector(".ct-repo__sub")!.textContent;
const totals = (el: HTMLElement) => row(el).querySelector(".ct-row__meta")?.textContent;
/** The labels of an item's direct children (treeitems and notes). */
const children = (el: HTMLElement) =>
  Array.from(el.querySelectorAll(":scope > [role=group] > li")).map((li) => li.getAttribute("aria-label") ?? li.textContent);
const expanded = (el: HTMLElement) => el.getAttribute("aria-expanded");

/** Renders the trail of /w/app and waits for app's changes. */
async function renderApp(tabId = "t1") {
  render(<CodeTrailTab tabId={tabId} folder={APP} />);
  const app = await screen.findByRole("treeitem", { name: "app" });
  // In Changes: the tab's Opened (kept per tab id) may list the file until the status arrives.
  const changes = await within(app).findByRole("treeitem", { name: "Changes" });
  await within(changes).findByRole("treeitem", { name: "src/a.ts" });
  return app;
}

describe("ct5b_tree_order", () => {
  it("ct5b_tree_order: own repo first as \"this folder (hub)\", then the heading, the linked repos in order with branch, via and totals, then \"+N more\"", async () => {
    const app = await renderApp();
    const top = Array.from(tree().children).map((li) => li.getAttribute("role") === "treeitem" ? li.getAttribute("aria-label") : li.textContent);
    expect(top).toEqual(["app", "Linked repositories", "api", "web", "+2 more"]);
    expect(sub(app)).toBe("main · this folder (hub)");
    expect(totals(app)).toBe("+8 −5");
    const api = item("api");
    expect(sub(api)).toBe("dev · via ACCESS.md");
    await waitFor(() => expect(totals(api)).toBe("+2 −2"));
    const web = item("web");
    expect(sub(web)).toBe("feat/x · via docs/ACCESS.md");
    await waitFor(() => expect(totals(web)).toBe("+0 −0"));
  });

  it("ct5b_tree_order: not a hub says \"this folder\"; a folder with no own repo starts at the heading", async () => {
    opened = { ...opened, hub: false };
    const app = await renderApp();
    expect(sub(app)).toBe("main · this folder");
    cleanup();
    opened = { ...opened, own: null, overflow: [] };
    render(<CodeTrailTab tabId="t2" folder="/w" />);
    await screen.findByRole("treeitem", { name: "api" });
    const top = Array.from(tree().children).map((li) => li.getAttribute("aria-label") ?? li.textContent);
    expect(top).toEqual(["Linked repositories", "api", "web"]);
  });
});

describe("ct5b_live_state", () => {
  it("ct5b_live_state: a failed watch shows \"not live\"; refresh calls trail_open and re-watches only the failed roots", async () => {
    let failApi = true;
    h.handlers.watch_directory = async ({ dir, onEvent }) => {
      if (dir === API && failApi) throw new Error("too many open files");
      h.watches[String(dir)] = onEvent as Chan;
      return Object.keys(h.watches).length;
    };
    await renderApp();
    const api = item("api");
    await waitFor(() => expect(within(row(api)).getByRole("img", { name: "not live, ↻ to retry" })).toBeTruthy());
    await waitFor(() => expect(within(row(item("app"))).getByRole("img", { name: "live" })).toBeTruthy());
    expect(within(row(item("web"))).queryByRole("img", { name: /not live/ })).toBeNull();
    const watched = calls("watch_directory").length;

    failApi = false;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(calls("trail_open")).toHaveLength(2));
    expect(calls("trail_open")[1][1]).toEqual({ tabId: "t1", dir: APP, added: [] });
    await waitFor(() => expect(within(row(item("api"))).getByRole("img", { name: "live" })).toBeTruthy());
    expect(calls("watch_directory").slice(watched).map((c) => (c[1] as { dir: string }).dir)).toEqual([API]);
  });
});

describe("ct5b_groups", () => {
  it("ct5b_groups: Changes, Opened (hidden when empty) and Files; status classes; the open file is highlighted in each group that lists it", async () => {
    const app = await renderApp();
    expect(children(app)).toEqual(["Changes", "Files"]);
    const changes = item("Changes", app);
    expect(children(changes)).toEqual(["src/a.ts", "src/new.ts", "old.ts"]);
    const name = (path: string) => row(item(path, changes)).querySelector(".ct-file__name")!;
    expect(name("src/a.ts").classList).toContain("ct-st-M");
    expect(name("src/new.ts").classList).toContain("ct-st-A");
    expect(name("old.ts").classList).toContain("ct-st-D");
    expect(expanded(item("Files", app))).toBe("false");

    // An unchanged file opened: Opened appears, listing it.
    const box = screen.getByRole("combobox", { name: "Open path" });
    fireEvent.change(box, { target: { value: `${APP}/src/b.ts` } });
    fireEvent.keyDown(box, { key: "Enter" });
    const openedGroup = await within(app).findByRole("treeitem", { name: "Opened" });
    expect(children(app)).toEqual(["Changes", "Opened", "Files"]);
    expect(item("src/b.ts", openedGroup).getAttribute("aria-current")).toBe("true");

    // The open file is highlighted in Changes and in Files.
    fireEvent.click(item("src/a.ts", changes));
    fireEvent.click(item("Files", app));
    const files = item("Files", app);
    fireEvent.click(await within(files).findByRole("treeitem", { name: "src" }));
    await waitFor(() => expect(screen.getAllByRole("treeitem", { name: "src/a.ts", current: true })).toHaveLength(2));
    expect(within(files).getByRole("treeitem", { name: "src/a.ts" }).getAttribute("aria-current")).toBe("true");
    expect(row(within(files).getByRole("treeitem", { name: "src/new.ts" })).querySelector(".ct-st-A")).toBeTruthy();
  });
});

describe("ct5b_files_lazy", () => {
  it("ct5b_files_lazy: trail_files only on the first expand of Files; folders first", async () => {
    const app = await renderApp();
    await waitFor(() => expect(totals(item("api"))).toBe("+2 −2"));
    expect(calls("trail_files")).toEqual([]);
    const files = item("Files", app);
    fireEvent.click(files);
    await within(files).findByRole("treeitem", { name: "src" });
    expect(calls("trail_files")).toEqual([["trail_files", { tabId: "t1", root: APP }]]);
    expect(children(files)).toEqual(["src", "tools", "README.md"]);
    fireEvent.click(files);
    fireEvent.click(files);
    await within(files).findByRole("treeitem", { name: "src" });
    expect(calls("trail_files")).toHaveLength(1);
  });

  it(`ct5b_files_lazy: a folder over ${FOLDER_MAX.toLocaleString("en-US")} entries shows "+N more"; a capped list shows the cap line`, async () => {
    disk[APP] = { files: [...Array.from({ length: FOLDER_MAX + 3 }, (_, i) => `big/f${String(i).padStart(5, "0")}.txt`), "a.md"], capped: true };
    const app = await renderApp();
    const files = item("Files", app);
    fireEvent.click(files);
    const big = await within(files).findByRole("treeitem", { name: "big" });
    expect(within(files).getByText("list capped at 50,000")).toBeTruthy();
    fireEvent.click(big);
    await within(big).findByText("+3 more");
    expect(within(big).getAllByRole("treeitem")).toHaveLength(FOLDER_MAX);
  });
});

describe("ct5b_filter", () => {
  it("ct5b_filter: narrows the groups, never calls trail_files, expands matching folders, and clearing restores the expansion; debounced 150 ms", async () => {
    const app = await renderApp();
    const files = item("Files", app);
    fireEvent.click(files);
    const src = await within(files).findByRole("treeitem", { name: "src" });
    expect(expanded(src)).toBe("false");
    await waitFor(() => expect(totals(item("api"))).toBe("+2 −2"));
    const listed = calls("trail_files").length;

    vi.useFakeTimers();
    const filter = screen.getByRole("searchbox", { name: "Filter files" });
    // Fast typing: each key restarts the wait; it runs once, 150 ms after the last.
    fireEvent.change(filter, { target: { value: "a" } });
    act(() => { vi.advanceTimersByTime(FILTER_MS - 50); });
    fireEvent.change(filter, { target: { value: "a.t" } });
    act(() => { vi.advanceTimersByTime(FILTER_MS - 50); });
    fireEvent.change(filter, { target: { value: "a.ts" } });
    act(() => { vi.advanceTimersByTime(FILTER_MS - 1); });
    expect(children(item("Changes", app))).toEqual(["src/a.ts", "src/new.ts", "old.ts"]);
    act(() => { vi.advanceTimersByTime(1); });
    expect(children(item("Changes", app))).toEqual(["src/a.ts"]);
    // Files: the matching folder opens, the rest is gone; the saved state is untouched.
    expect(expanded(item("src", files))).toBe("true");
    expect(children(item("src", files))).toEqual(["src/a.ts"]);
    expect(within(files).queryByRole("treeitem", { name: "tools" })).toBeNull();
    // A repository whose Files were never listed is not listed for the filter.
    expect(calls("trail_files")).toHaveLength(listed);

    fireEvent.change(filter, { target: { value: "" } });
    act(() => { vi.advanceTimersByTime(FILTER_MS); });
    vi.useRealTimers();
    expect(expanded(item("src", files))).toBe("false");
    expect(within(files).getByRole("treeitem", { name: "tools" })).toBeTruthy();
    expect(children(item("Changes", app))).toEqual(["src/a.ts", "src/new.ts", "old.ts"]);
    expect(calls("trail_files")).toHaveLength(listed);
  });
});

describe("ct5b_keyboard", () => {
  it("ct5b_keyboard: roles and aria-expanded; the arrow keys, Enter and Space; Collapse all folds every repo", async () => {
    const app = await renderApp();
    expect(tree().getAttribute("role")).toBe("tree");
    expect(expanded(app)).toBe("true");
    expect(expanded(item("api"))).toBe("false");
    const changes = item("Changes", app);
    expect(expanded(changes)).toBe("true");
    expect(item("src/a.ts", changes).hasAttribute("aria-expanded")).toBe(false);
    expect(changes.parentElement!.getAttribute("role")).toBe("group");
    // Roving tabindex: one item takes Tab.
    expect(Array.from(tree().querySelectorAll("[role=treeitem][tabindex='0']"))).toEqual([app]);

    const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });
    app.focus();
    key("ArrowDown");
    expect(document.activeElement).toBe(changes);
    expect(changes.tabIndex).toBe(0);
    // ← on an open item closes it; on a closed one goes to its parent.
    key("ArrowLeft");
    expect(expanded(changes)).toBe("false");
    key("ArrowLeft");
    expect(document.activeElement).toBe(app);
    key("ArrowLeft");
    expect(expanded(app)).toBe("false");
    // → on a closed item opens it; on an open one goes to its first child.
    key("ArrowRight");
    expect(expanded(app)).toBe("true");
    key("ArrowRight");
    expect(document.activeElement).toBe(item("Changes", app));
    key("ArrowRight");
    expect(expanded(item("Changes", app))).toBe("true");
    key("ArrowDown");
    expect(document.activeElement).toBe(item("src/a.ts", app));
    key("Enter");
    await waitFor(() => expect(calls("trail_read").map((c) => c[1])).toEqual([{ tabId: "t1", root: APP, path: "src/a.ts" }]));
    await dismissPop();
    key("ArrowDown");
    key(" ");
    await waitFor(() => expect(calls("trail_read")).toHaveLength(2));
    await dismissPop();
    expect(calls("trail_read")[1][1]).toEqual({ tabId: "t1", root: APP, path: "src/new.ts" });
    // Space toggles a group.
    item("Changes", app).focus();
    key(" ");
    expect(expanded(item("Changes", app))).toBe("false");
    key("Enter");
    expect(expanded(item("Changes", app))).toBe("true");
    key("End");
    expect(document.activeElement).toBe(item("web"));
    key("Home");
    expect(document.activeElement).toBe(app);

    fireEvent.click(item("api"));
    expect(expanded(item("api"))).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    for (const name of ["app", "api", "web"]) expect(expanded(item(name))).toBe("false");
  });
});

describe("ct5b_saved_state", () => {
  it("ct5b_saved_state: on first open the own repo and the open file's repo are expanded", async () => {
    const app = await renderApp();
    expect(expanded(app)).toBe("true");
    expect(expanded(item("api"))).toBe("false");
    expect(expanded(item("web"))).toBe("false");
    const box = screen.getByRole("combobox", { name: "Open path" });
    fireEvent.change(box, { target: { value: `${API}/src/main.rs` } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(expanded(item("api"))).toBe("true"));
    expect(expanded(item("web"))).toBe("false");
    // Opening a file elsewhere keeps a repository that held the open file expanded.
    fireEvent.change(box, { target: { value: `${WEB}/index.html` } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(expanded(item("web"))).toBe("true"));
    expect(expanded(item("api"))).toBe("true");
  });

  it("ct5b_saved_state: a folder with no own repository keeps its linked ones collapsed on first open", async () => {
    opened = { ...opened, own: null, overflow: [] };
    render(<CodeTrailTab tabId="t1" folder="/w" />);
    const api = await screen.findByRole("treeitem", { name: "api" });
    expect(expanded(api)).toBe("false");
    expect(expanded(item("web"))).toBe("false");
  });

  it("ct5b_saved_state: a folder -> ledger view switch keeps what was toggled", async () => {
    const ledgers: Record<string, Chan> = {};
    h.handlers.agent_status_get = async () => ({ project: APP, enabled: false, unavailable: null });
    h.handlers.session_ledger_watch = async ({ tabId, onEvent }) => {
      ledgers[String(tabId)] = onEvent as Chan;
      return 1;
    };
    h.handlers.session_ledger_unwatch = async () => null;
    const tabId = useTabStore.getState().addCodeTrailTab(APP);
    const saved = () => useTabStore.getState().tabs.find((t) => t.id === tabId)?.trailTree;
    render(<CodeTrailTab tabId={tabId} folder={APP} ptyIds={[1]} />);
    await waitFor(() => expect(ledgers[tabId]).toBeTruthy());
    act(() => ledgers[tabId].onmessage?.({ sessions: 0, repos: [], outside: 0 }));
    // Folder view: expand api.
    const api = await screen.findByRole("treeitem", { name: "api" });
    fireEvent.click(api);
    expect(saved()).toEqual({ [`repo\t${API}`]: true });
    // Ledger view (a remount): api's Changes collapsed; api's saved value stays.
    const f = { path: "src/main.rs", first: "2026-12-03T01:00:00Z", last: "2026-12-03T01:00:00Z" };
    act(() => ledgers[tabId].onmessage?.({ sessions: 1, outside: 0, repos: [{ root: API, name: "api", branch: "dev", files: [f] }] }));
    await waitFor(() => expect(screen.queryByRole("treeitem", { name: "app" })).toBeNull());
    // api's section; at this hub its Projects row (story HP1) comes after it.
    fireEvent.click(item("Changes", screen.getAllByRole("treeitem", { name: "api" })[0]));
    expect(saved()).toEqual({ [`repo\t${API}`]: true, [`changes\t${API}`]: false });
    // And back: the folder view seeds from the current map.
    act(() => ledgers[tabId].onmessage?.({ sessions: 0, repos: [], outside: 0 }));
    const app = await screen.findByRole("treeitem", { name: "app" });
    fireEvent.click(app);
    expect(saved()).toEqual({ [`repo\t${API}`]: true, [`changes\t${API}`]: false, [`repo\t${APP}`]: false });
    expect(expanded(item("api"))).toBe("true");
    expect(expanded(item("Changes", item("api")))).toBe("false");
  });

  it("ct5b_saved_state: the expansion survives a session restore", async () => {
    const tabId = useTabStore.getState().addCodeTrailTab(APP);
    const app = await renderApp(tabId);
    fireEvent.click(item("api"));
    fireEvent.click(app);
    fireEvent.click(item("Changes", item("api")));
    expect(useTabStore.getState().tabs.find((t) => t.id === tabId)?.trailTree).toEqual({
      [`repo\t${API}`]: true,
      [`repo\t${APP}`]: false,
      [`changes\t${API}`]: false,
    });
    await saveSession();
    cleanup();
    useTabStore.setState({ tabs: [], activeTabId: "" });
    expect(loadSession()).toBe(true);
    const restored = useTabStore.getState().tabs.find((t) => t.type === "codetrail")!;
    expect(restored.trailTree).toEqual({ [`repo\t${API}`]: true, [`repo\t${APP}`]: false, [`changes\t${API}`]: false });

    render(<CodeTrailTab tabId={restored.id} folder={APP} />);
    const api = await screen.findByRole("treeitem", { name: "api" });
    expect(expanded(api)).toBe("true");
    expect(expanded(item("app"))).toBe("false");
    expect(expanded(item("Changes", api))).toBe("false");
    expect(expanded(item("web"))).toBe("false");
  });
});
