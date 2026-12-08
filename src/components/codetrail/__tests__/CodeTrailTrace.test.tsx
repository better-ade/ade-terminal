import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, fireEvent, waitFor, within, act, cleanup } from "@testing-library/react";

/**
 * Story CT4: the Trace column, across repositories
 * (`.ade/context/code-trail.md`, "The Trace column"). Each describe is one
 * acceptance criterion, named as the story names it; ct_budget's gate is
 * `npm run perf:check`, its static half is here.
 *
 * The TypeScript project is Monaco's own TypeScriptWorker over CV2's fixture
 * repository (`lib/__tests__/traceFixture`), at /w/app; only the worker's
 * transport in `lib/traceWorker` is replaced. Every wait is on a condition,
 * never a fixed sleep.
 */

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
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
vi.mock("../../../lib/traceWorker", async () => {
  const { tsProject, FIXTURE } = await import("../../../lib/__tests__/traceFixture");
  return {
    acquireTsProject: vi.fn((root: string) => ({
      project: Promise.resolve(tsProject(FIXTURE, root)),
      release: vi.fn(),
    })),
  };
});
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
import { stub, mouseAt, type FakeEditor } from "../../editor/__tests__/monacoStub";
import { IS_MAC } from "../../../lib/shortcuts";
import CodeTrailTab from "../CodeTrailTab";
import { useTabStore } from "../../../stores/tabStore";
import type { TrailRepos } from "../../../lib/codeTrail";
import { acquireTsProject } from "../../../lib/traceWorker";
import { FIXTURE } from "../../../lib/__tests__/traceFixture";

const REPO = resolve(__dirname, "../../../..");
const HUB = "/w";
const APP = "/w/app";
const API = "/w/api";
const WEB = "/w/web";
const UNCHANGED = { added: [], changed: [], removedAfter: [], deleted: false };
const WIDTH_KEY = "ade-codetrail-trace-width";

/** Files on "disk", by root, with their text. The hub holds api's checkout too. */
const DISK: Record<string, Record<string, string>> = {
  [APP]: { ...FIXTURE },
  [API]: {
    "src-tauri/src/main.rs": "fn main() {\n    read_changes();\n}\n",
    "src-tauri/src/git.rs": "use std::fs;\npub fn read_changes() {\n}\n",
  },
  [WEB]: { "src/view.ts": "export const kind = viewerKind;\n" },
  [HUB]: { "api/src-tauri/src/main.rs": "fn main() {\n    read_changes();\n}\n" },
};
const OPENED: TrailRepos = {
  own: { root: APP, name: "app", branch: "main", via: null },
  repos: [{ root: API, name: "api", branch: "dev", via: "ACCESS.md" }, { root: WEB, name: "web", branch: "main", via: "ACCESS.md" }],
  skipped: [],
  overflow: [],
  added: [],
  addedMissing: [],
  hub: false,
  accessFiles: ["ACCESS.md"],
};

/** Text matches per root for `viewerKind`; web's were cut at the limit. */
const GREP: Record<string, { hits: unknown[]; truncated: boolean }> = {
  [API]: {
    hits: [
      { path: "src-tauri/src/main.rs", line: 2, text: "    // viewerKind lives in the app", enclosing: { name: "main", line: 1 }, definition: false },
      { path: "src-tauri/src/git.rs", line: 1, text: "use std::fs; // viewerKind", enclosing: null, definition: false },
    ],
    truncated: false,
  },
  [WEB]: {
    hits: [{ path: "src/view.ts", line: 1, text: "export const kind = viewerKind;", enclosing: null, definition: false }],
    truncated: true,
  },
};

beforeAll(async () => {
  // The first TypeScript project in a process loads the worker's lib files,
  // and the tab loads CodeView and TracePane lazily: done here so each test
  // has only its own work under a loaded full run (as CT3's tests do).
  await import("../../viewer/CodeView");
  await import("../../trace/TracePane");
  const { createTsSource } = await import("../../../lib/trace");
  await createTsSource(await acquireTsProject(APP).project, APP).definition({ name: "viewerKind", path: "src/App.tsx", line: 1, column: 10 });
});

let changedIn: Record<string, string[]> = {};

beforeEach(() => {
  stub.reset();
  vi.mocked(invoke).mockClear();
  vi.mocked(acquireTsProject).mockClear();
  localStorage.clear();
  changedIn = {};
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  h.handlers = {
    trail_open: async () => OPENED,
    trail_close: async () => null,
    changes_status: async ({ dir }) => ({
      root: dir, name: "x", branch: "main",
      files: (changedIn[String(dir)] ?? []).map((path) => ({
        path, oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 1,
      })),
    }),
    changes_ignored: async () => [],
    watch_directory: async () => 1,
    unwatch_directory: async () => null,
    trail_read: async ({ root, path }) => {
      const text = DISK[String(root)]?.[String(path)];
      if (text === undefined) throw new Error(`No such file: ${path}`);
      return { text, marks: UNCHANGED, truncated: false };
    },
    trail_files: async ({ root }) => ({ files: Object.keys(DISK[String(root)] ?? {}), capped: false }),
    trail_files_drop: async () => null,
    trace_grep: async ({ root, name }) => {
      if (name === "viewerKind") return GREP[String(root)] ?? { hits: [], truncated: false };
      if (name === "read_changes") {
        return {
          hits: [
            { path: "src-tauri/src/main.rs", line: 2, text: "    read_changes();", enclosing: { name: "main", line: 1 }, definition: false },
            { path: "src-tauri/src/git.rs", line: 2, text: "pub fn read_changes() {", enclosing: null, definition: true },
          ],
          truncated: false,
        };
      }
      return { hits: [], truncated: false };
    },
    trace_calls_text: async () => ({ calls: [], truncated: false }),
  };
});

const box = () => screen.getByRole("combobox", { name: "Open path" });
const last = () => stub.editors[stub.editors.length - 1] as FakeEditor;
/** The file the dialog shows (story CT19: every open pops out). */
const shownPath = () => document.querySelector(".ct-popup__name")?.getAttribute("title");
const column = () => screen.getByRole("complementary", { name: "Trace column" });
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);
const trail = () => screen.getByRole("region", { name: "Trail" });
const steps = () => within(trail()).queryAllByRole("button").filter((b) => !b.classList.contains("ct-trail__copy"));

/** Renders the tab and opens `root/path` with Open path; resolves with its editor. */
async function openFile(root: string, path: string, tabId = "t1"): Promise<FakeEditor> {
  render(<CodeTrailTab tabId={tabId} folder={APP} />);
  await screen.findByRole("treeitem", { name: "api" });
  fireEvent.change(box(), { target: { value: `${root}/${path}` } });
  fireEvent.keyDown(box(), { key: "Enter" });
  await waitFor(() => expect(last()?.getValue()).toBe(DISK[root][path]));
  await waitFor(() => expect(last().actions.length).toBeGreaterThan(0));
  return last();
}

/** The position of the `nth` `needle` in a disk file. */
function where(root: string, path: string, needle: string, nth = 0) {
  const text = DISK[root][path];
  let i = -1;
  for (let n = 0; n <= nth; n++) i = text.indexOf(needle, i + 1);
  const before = text.slice(0, i).split("\n");
  return { lineNumber: before.length, column: before[before.length - 1].length + 1 };
}

/** ⌥⇧H (the editor's "Trace" action) with the cursor at `p`. */
function traceAt(ed: FakeEditor, p: { lineNumber: number; column: number }) {
  (ed as unknown as { getSelection: () => null }).getSelection = () => null;
  ed.position = { ...p };
  const action = (ed.actions as { label: string; keybindings: number[]; run: () => void }[]).find((a) => a.label === "Trace");
  expect(action?.keybindings).toEqual([512 | 1024 | 38]); // ⌥⇧H
  act(() => action!.run());
}

describe("tc_in_column", () => {
  it("⌥⇧H fills Definition and Used by in the right column, traced in the file's own root with its changed set", async () => {
    changedIn[APP] = ["src/components/BinaryView.tsx"];
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    expect(within(column()).queryByRole("region", { name: "Trace" })).toBeNull();

    traceAt(ed, where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    const pane = await within(column()).findByRole("region", { name: "Trace" });
    expect(within(pane).getByText("viewerKind", { selector: "code" })).toBeTruthy();
    // Definition.
    await within(pane).findByText("src/lib/viewerKind.ts:3");
    // Used by (CV2's callers), in this repository: BinaryView.tsx is changed here.
    const caller = await within(pane).findByText("BinaryView()");
    expect(within(caller.closest("button")!).getByText("changed")).toBeTruthy();
    expect(within(pane).getByText("openFile()")).toBeTruthy();
    expect(acquireTsProject).toHaveBeenCalledWith(APP);
    // The column's pane is the only trail: TracePane's own is hidden.
    expect(screen.getAllByLabelText("Trail")).toHaveLength(1);
    expect(within(column()).getByRole("region", { name: "Trail" })).toBeTruthy();
  });

  it("a file opened through an outer root is traced in the repository that holds it", async () => {
    h.handlers.trail_open = async () => ({
      ...OPENED, own: { root: HUB, name: "hub", branch: "main" }, repos: [{ root: API, name: "api", branch: "dev" }],
    });
    // Opened from the hub's section: the file is the hub's, its repository api's.
    changedIn[HUB] = ["api/src-tauri/src/main.rs"];
    render(<CodeTrailTab tabId="t1" folder={HUB} />);
    // In Changes: the tab's Opened (kept per tab id) may list it until the status arrives.
    const hub = await within(await screen.findByRole("treeitem", { name: "hub" })).findByRole("treeitem", { name: "Changes" });
    fireEvent.click(await within(hub).findByTitle("api/src-tauri/src/main.rs"));
    // CT14: the click pops the file out; since CT19 the dialog's editor is the only one.
    await screen.findByRole("dialog");
    await waitFor(() => expect(stub.editors).toHaveLength(1));
    await waitFor(() => expect(last()?.getValue()).toBe(DISK[HUB]["api/src-tauri/src/main.rs"]));
    await waitFor(() => expect(last().actions.length).toBeGreaterThan(0));
    expect(shownPath()).toBe(`${HUB}/api/src-tauri/src/main.rs`);
    const ed = last();
    traceAt(ed, where(HUB, "api/src-tauri/src/main.rs", "read_changes"));
    const pane = await within(column()).findByRole("region", { name: "Trace" });
    await within(pane).findByText("src-tauri/src/git.rs:2");
    const greps = calls("trace_grep").map((c) => c[1] as { root: string });
    expect(greps.length).toBeGreaterThan(0);
    expect(greps.every((g) => g.root === API)).toBe(true);
  });
});

describe("tc_other_repos", () => {
  it("opening In other repositories lists text matches per other root, grouped and labelled; a cut root says so; collapsed, it doesn't run", async () => {
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    traceAt(ed, where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    const pane = await within(column()).findByRole("region", { name: "Trace" });
    await within(pane).findByText("BinaryView()");

    const toggle = within(column()).getByRole("button", { name: /In other repositories/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // Collapsed: nothing searched.
    expect(calls("trace_grep")).toHaveLength(0);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const api = await within(column()).findByRole("group", { name: "api" });
    const web = await within(column()).findByRole("group", { name: "web" });
    expect(within(api).getByText("src-tauri/src/main.rs:2")).toBeTruthy();
    expect(within(api).getByText("src-tauri/src/git.rs:1")).toBeTruthy();
    expect(within(api).getAllByText("text match")).toHaveLength(2);
    expect(within(web).getByText("src/view.ts:1")).toBeTruthy();
    expect(within(web).getByRole("status").textContent).toMatch(/first 200/);
    expect(within(api).queryByRole("status")).toBeNull();
    // Every other registered root, never the traced one.
    expect(calls("trace_grep").map((c) => c[1]).sort((a, b) => String((a as { root: string }).root).localeCompare((b as { root: string }).root)))
      .toEqual([{ root: API, name: "viewerKind" }, { root: WEB, name: "viewerKind" }]);

    // Collapsed again, a new trace searches nothing until it is opened. (The
    // first trace closed the dialog, story CT19: the file pops out again.)
    fireEvent.click(toggle);
    fireEvent.change(box(), { target: { value: `${APP}/src/components/BinaryView.tsx` } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await screen.findByRole("dialog");
    await waitFor(() => expect(last().actions.length).toBeGreaterThan(0));
    vi.mocked(invoke).mockClear();
    traceAt(last(), where(APP, "src/components/BinaryView.tsx", "viewerKind", 0));
    await waitFor(() => expect(within(column()).getByRole("region", { name: "Trace" })).toBeTruthy());
    expect(within(column()).queryByRole("group", { name: "api" })).toBeNull();
    expect(calls("trace_grep")).toHaveLength(0);
  });
});

describe("tc_other_repos_nested", () => {
  it("a registered root that holds the traced one (or sits inside it) isn't listed: its matches would repeat the traced repo's", async () => {
    h.handlers.trail_open = async () => ({
      ...OPENED, own: { root: HUB, name: "hub", branch: "main" },
      repos: [{ root: API, name: "api", branch: "dev" }, { root: WEB, name: "web", branch: "main" }],
    });
    changedIn[HUB] = ["api/src-tauri/src/main.rs"];
    render(<CodeTrailTab tabId="t1" folder={HUB} />);
    // In Changes: the tab's Opened (kept per tab id) may list it until the status arrives.
    const hub = await within(await screen.findByRole("treeitem", { name: "hub" })).findByRole("treeitem", { name: "Changes" });
    fireEvent.click(await within(hub).findByTitle("api/src-tauri/src/main.rs"));
    // CT14: the click pops the file out; since CT19 the dialog's editor is the only one.
    await screen.findByRole("dialog");
    await waitFor(() => expect(stub.editors).toHaveLength(1));
    await waitFor(() => expect(last()?.getValue()).toBe(DISK[HUB]["api/src-tauri/src/main.rs"]));
    await waitFor(() => expect(last().actions.length).toBeGreaterThan(0));
    traceAt(last(), where(HUB, "api/src-tauri/src/main.rs", "read_changes"));
    await within(column()).findByRole("region", { name: "Trace" });

    fireEvent.click(within(column()).getByRole("button", { name: /In other repositories/ }));
    await within(column()).findByRole("group", { name: "web" });
    expect(within(column()).queryByRole("group", { name: "hub" })).toBeNull();
    expect(within(column()).queryByRole("group", { name: "api" })).toBeNull();
    const roots = calls("trace_grep").map((c) => (c[1] as { root: string }).root);
    expect(roots).toContain(WEB);
    expect(roots).not.toContain(HUB);
  });
});

describe("tc_other_repo_error", () => {
  it("a root whose search fails says so; the other roots still list their rows", async () => {
    const grep = h.handlers.trace_grep;
    h.handlers.trace_grep = async (args) => {
      if (args.root === WEB) throw new Error("git grep failed");
      return grep(args);
    };
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    traceAt(ed, where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    await within(column()).findByRole("region", { name: "Trace" });
    fireEvent.click(within(column()).getByRole("button", { name: /In other repositories/ }));
    const web = await within(column()).findByRole("group", { name: "web" });
    await waitFor(() => expect(within(web).getByRole("status").textContent).toMatch(/Couldn't search web: .*git grep failed/));
    expect(within(web).queryByRole("button")).toBeNull();
    const api = await within(column()).findByRole("group", { name: "api" });
    await within(api).findByText("src-tauri/src/main.rs:2");
    expect(within(api).getByText("src-tauri/src/git.rs:1")).toBeTruthy();
  });
});

describe("tc_cmd_click_traces", () => {
  const MOD = IS_MAC ? { metaKey: true } : { ctrlKey: true };
  const cmdClick = async (ed: FakeEditor, p: { lineNumber: number; column: number }) => {
    await waitFor(() => expect((ed as unknown as { listeners: Record<string, unknown[]> }).listeners.onMouseDown?.length ?? 0).toBeGreaterThan(0));
    act(() => { ed.fire("onMouseDown", mouseAt(p.lineNumber, p.column + 1, MOD)); });
  };

  it("a ⌘-click on a name with a definition traces that name in the column", async () => {
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    await cmdClick(ed, where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/viewerKind.ts`));
    const pane = await within(column()).findByRole("region", { name: "Trace" });
    expect(within(pane).getByText("viewerKind", { selector: "code" })).toBeTruthy();
    await within(pane).findByText("BinaryView()");
  });

  it("a ⌘-click on a name with no definition traces nothing", async () => {
    const ed = await openFile(API, "src-tauri/src/main.rs");
    await cmdClick(ed, where(API, "src-tauri/src/main.rs", "main"));
    await screen.findByText("No definition of main found");
    expect(within(column()).queryByRole("region", { name: "Trace" })).toBeNull();
  });
});

describe("tc_row_history", () => {
  it("a Used by row and another repository's row open the file and each add a history step", async () => {
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    traceAt(ed, where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    const pane = await within(column()).findByRole("region", { name: "Trace" });
    expect(steps()).toHaveLength(1);

    fireEvent.click(await within(pane).findByText("openFile()"));
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/openFile.js`));
    await waitFor(() => expect(last().revealed).toContain(3));
    expect(steps().map((s) => s.textContent)).toEqual(["BinaryView.tsx:1", "openFile.js:3"]);

    fireEvent.click(within(column()).getByRole("button", { name: /In other repositories/ }));
    const api = await within(column()).findByRole("group", { name: "api" });
    fireEvent.click(within(api).getByText("src-tauri/src/main.rs:2"));
    await waitFor(() => expect(shownPath()).toBe(`${API}/src-tauri/src/main.rs`));
    await waitFor(() => expect(last().revealed).toContain(2));
    expect(steps().map((s) => s.textContent)).toEqual(["BinaryView.tsx:1", "openFile.js:3", "main.rs:2"]);
    expect(steps()[2].getAttribute("aria-current")).toBe("step");
    expect(screen.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(false);
  });
});

describe("tc_collapsed_keeps_trail", () => {
  it("collapsing the column hides the Trace pane only: the Trail stays and its steps still work", async () => {
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    traceAt(ed, where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    const pane = await within(column()).findByRole("region", { name: "Trace" });
    fireEvent.click(await within(pane).findByText("openFile()"));
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/openFile.js`));

    fireEvent.click(within(column()).getByRole("button", { name: "Collapse Trace column" }));
    expect(within(column()).queryByRole("region", { name: "Trace" })).toBeNull();
    expect(within(column()).getByRole("button", { name: "Show Trace column" })).toBeTruthy();
    expect(within(column()).getByRole("region", { name: "Trail" })).toBeTruthy();
    expect(steps().map((s) => s.textContent)).toEqual(["BinaryView.tsx:1", "openFile.js:3"]);

    fireEvent.click(steps()[0]);
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/components/BinaryView.tsx`));
    expect(steps()[0].getAttribute("aria-current")).toBe("step");
  });
});

describe("tc_column_resize", () => {
  const sep = () => within(column()).getByRole("separator", { name: "Resize Trace column" });
  const width = () => column().style.getPropertyValue("--ct-trace-w");
  const drag = (from: number, to: number) => {
    fireEvent.mouseDown(sep(), { clientX: from });
    fireEvent.mouseMove(document, { clientX: to });
    fireEvent.mouseUp(document);
  };

  it("drag resizes within its limits, collapse hides it, and the width is remembered", async () => {
    // Story CT12: the column shows while a name is traced.
    traceAt(await openFile(APP, "src/components/BinaryView.tsx"), where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    expect(width()).toBe("300px");

    // The handle is the column's left edge: dragging left widens it.
    drag(800, 700);
    expect(width()).toBe("400px");
    expect(localStorage.getItem(WIDTH_KEY)).toBe("400");
    drag(800, -2000);
    expect(width()).toBe("600px");
    drag(800, 4000);
    expect(width()).toBe("200px");
    drag(800, 680);
    expect(width()).toBe("320px");
    expect(localStorage.getItem(WIDTH_KEY)).toBe("320");

    // Collapse: the column's contents go; showing it again keeps the width.
    fireEvent.click(within(column()).getByRole("button", { name: "Collapse Trace column" }));
    expect(within(column()).queryByRole("separator")).toBeNull();
    expect(within(column()).queryByRole("button", { name: /In other repositories/ })).toBeNull();
    const show = within(column()).getByRole("button", { name: "Show Trace column" });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(show);
    expect(width()).toBe("320px");

    // Remembered: a new tab starts at the saved width.
    cleanup();
    traceAt(await openFile(APP, "src/components/BinaryView.tsx", "t2"), where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    expect(width()).toBe("320px");
  });

  it("the saved width is restored with the app's other settings", async () => {
    const { isPersistedKey } = await import("../../../lib/persistence");
    expect(isPersistedKey(WIDTH_KEY)).toBe(true);
  });
});

describe("ct_budget (the static half; npm run perf:check is the gate)", () => {
  it("the Trace pane's folder is in mustBeLazy, and the Code trail loads it lazily", () => {
    const budget = JSON.parse(readFileSync(resolve(REPO, "docs/perf-budget.json"), "utf8")) as { mustBeLazy: string[] };
    expect(budget.mustBeLazy).toEqual(expect.arrayContaining(["src/components/trace/"]));
    for (const f of ["CodeTrailTab.tsx", "TraceColumn.tsx"]) {
      const src = readFileSync(resolve(REPO, "src/components/codetrail", f), "utf8");
      expect(src).not.toMatch(/from "\.\.\/trace\//);
    }
    const col = readFileSync(resolve(REPO, "src/components/codetrail/TraceColumn.tsx"), "utf8");
    expect(col).toMatch(/const TracePane = lazy\(\(\) => import\("\.\.\/trace\/TracePane"\)\)/);
  });
});
