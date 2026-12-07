import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { render, screen, fireEvent, waitFor, within, act } from "@testing-library/react";

/**
 * Story CT12: the Trace pane hides while nothing is traced
 * (`_bmad-output/initiative-light-db-source/CT12-hide-the-empty-trace.md`,
 * `.ade/context/code-trail.md`, "The Trace column"). Each describe is one
 * acceptance criterion, named as the story names it. ct12_ct4_kept is also
 * CT4's `CodeTrailTrace.test.tsx` and CT3's `CodeTrailLinks.test.tsx`;
 * ct12_budget's gate is `npm run perf:check`, its static half is here.
 *
 * The TypeScript project is Monaco's own TypeScriptWorker over CV2's fixture
 * repository (`lib/__tests__/traceFixture`), at /w/app, as in CT4's tests.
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
import { stub, type FakeEditor } from "../../editor/__tests__/monacoStub";
import CodeTrailTab from "../CodeTrailTab";
import TrailPanel from "../TrailPanel";
import { useTabStore } from "../../../stores/tabStore";
import type { TrailRepos } from "../../../lib/codeTrail";
import { acquireTsProject } from "../../../lib/traceWorker";
import { FIXTURE } from "../../../lib/__tests__/traceFixture";

const REPO = resolve(__dirname, "../../../..");
const APP = "/w/app";
const API = "/w/api";
const WEB = "/w/web";
const UNCHANGED = { added: [], changed: [], removedAfter: [], deleted: false };
const WIDTH_KEY = "ade-codetrail-trace-width";
const FILE = "src/components/BinaryView.tsx";
/** The hint the empty column showed before CT12. */
const HINT = /right-click Trace/;

const DISK: Record<string, Record<string, string>> = {
  [APP]: { ...FIXTURE },
  [API]: { "src-tauri/src/main.rs": "fn main() {\n    read_changes();\n}\n" },
  [WEB]: { "src/view.ts": "export const kind = viewerKind;\n" },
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

beforeAll(async () => {
  // As CT4's tests: the lazy modules and the worker's lib files load once, here.
  await import("../../viewer/CodeView");
  await import("../../trace/TracePane");
  const { createTsSource } = await import("../../../lib/trace");
  await createTsSource(await acquireTsProject(APP).project, APP).definition({ name: "viewerKind", path: "src/App.tsx", line: 1, column: 10 });
});

beforeEach(() => {
  stub.reset();
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  h.handlers = {
    trail_open: async () => OPENED,
    trail_close: async () => null,
    changes_status: async ({ dir }) => ({ root: dir, name: "x", branch: "main", files: [] }),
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
    trace_grep: async () => ({ hits: [], truncated: false }),
    trace_calls_text: async () => ({ calls: [], truncated: false }),
    // The docked panel watches its tab's agent sessions (story CT9).
    session_ledger_watch: async () => 1,
    session_ledger_unwatch: async () => null,
  };
});

const box = () => screen.getByRole("combobox", { name: "Open path" });
const last = () => stub.editors[stub.editors.length - 1] as FakeEditor;
const column = () => screen.getByRole("complementary", { name: "Trace column" });
const noColumn = () => screen.queryByRole("complementary", { name: "Trace column" });
const width = () => column().style.getPropertyValue("--ct-trace-w");
const steps = () => within(within(column()).getByRole("region", { name: "Trail" })).queryAllByRole("button")
  .filter((b) => !b.classList.contains("ct-trail__copy"));

/** Renders the tab and opens `root/path` with Open path; resolves with its editor. */
async function openFile(root: string, path: string): Promise<FakeEditor> {
  render(<CodeTrailTab tabId="t1" folder={APP} />);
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
  const action = (ed.actions as { label: string; run: () => void }[]).find((a) => a.label === "Trace");
  act(() => action!.run());
}

/** Nothing of the Trace pane in `el`: no title, hint, collapse, pane or "In other repositories". */
function noTracePane(el: HTMLElement) {
  expect(within(el).queryByText("Trace", { exact: true })).toBeNull();
  expect(el.textContent).not.toMatch(HINT);
  expect(within(el).queryByRole("button", { name: "Collapse Trace column" })).toBeNull();
  expect(within(el).queryByRole("button", { name: "Show Trace column" })).toBeNull();
  expect(within(el).queryByRole("region", { name: "Trace" })).toBeNull();
  expect(within(el).queryByRole("button", { name: /In other repositories/ })).toBeNull();
  expect(el.textContent).not.toMatch(/In other repositories/);
}

describe("ct12_empty_hidden", () => {
  it("in the tab: nothing traced and no trail steps renders no Trace column and no hint", async () => {
    render(<CodeTrailTab tabId="t1" folder={APP} />);
    await screen.findByRole("treeitem", { name: "api" });
    expect(noColumn()).toBeNull();
    expect(document.querySelector(".ct-trace")).toBeNull();
    expect(document.body.textContent).not.toMatch(HINT);
  });

  it("in the docked panel, side by side and stacked: no Trace column and no hint", async () => {
    const { container } = render(<TrailPanel tabId="t1" folder={APP} />);
    // The panel lists its tab's agent sessions (story CT9): opened once it watches them.
    await waitFor(() => expect(vi.mocked(invoke).mock.calls.some((c) => c[0] === "session_ledger_watch")).toBe(true));
    expect(noColumn()).toBeNull();
    expect(container.querySelector(".ct-panel .ct-trace")).toBeNull();
    expect(container.textContent).not.toMatch(HINT);
    // Under 700 px the panel's container query stacks the tab (CT11's tests drive it the same way).
    act(() => {
      (container.querySelector(".ct-tab") as HTMLElement).style.flexDirection = "column";
      window.dispatchEvent(new Event("resize"));
    });
    expect(noColumn()).toBeNull();
    expect(container.textContent).not.toMatch(HINT);
  });
});

describe("ct12_trail_only", () => {
  it("nothing traced, one file opened: the column holds the Trail alone", async () => {
    await openFile(APP, FILE);
    const col = column();
    expect(within(col).getByRole("region", { name: "Trail" })).toBeTruthy();
    expect(steps().map((s) => s.textContent)).toEqual(["BinaryView.tsx:1"]);
    noTracePane(col);
  });
});

describe("ct12_trace_shows", () => {
  it("⌥⇧H shows the header, the collapse button and the pane; the pane's × removes them and the Trail stays", async () => {
    const ed = await openFile(APP, FILE);
    traceAt(ed, where(APP, FILE, "viewerKind(path)"));
    const pane = await within(column()).findByRole("region", { name: "Trace" });
    // The column's own header (the pane has a "Trace" title of its own).
    expect(within(column()).getAllByText("Trace", { exact: true }).filter((e) => !pane.contains(e))).toHaveLength(1);
    expect(within(column()).getByRole("button", { name: "Collapse Trace column" })).toBeTruthy();
    expect(within(column()).getByRole("button", { name: /In other repositories/ })).toBeTruthy();
    expect(within(column()).getByRole("region", { name: "Trail" })).toBeTruthy();

    fireEvent.click(within(pane).getByRole("button", { name: "Close Trace" }));
    await waitFor(() => expect(within(column()).queryByRole("region", { name: "Trace" })).toBeNull());
    noTracePane(column());
    expect(steps().map((s) => s.textContent)).toEqual(["BinaryView.tsx:1"]);
  });
});

describe("ct12_ct4_kept", () => {
  it("the width and its key are CT4's, with or without a name traced; a collapsed column stays collapsed for a new name", async () => {
    localStorage.setItem(WIDTH_KEY, "420");
    const ed = await openFile(APP, FILE);
    expect(width()).toBe("420px");
    traceAt(ed, where(APP, FILE, "viewerKind(path)"));
    await within(column()).findByRole("region", { name: "Trace" });
    expect(width()).toBe("420px");

    fireEvent.click(within(column()).getByRole("button", { name: "Collapse Trace column" }));
    expect(within(column()).queryByRole("region", { name: "Trace" })).toBeNull();
    traceAt(last(), where(APP, FILE, "viewerKind", 0));
    expect(within(column()).getByRole("button", { name: "Show Trace column" })).toBeTruthy();
    expect(within(column()).queryByRole("region", { name: "Trace" })).toBeNull();
    expect(within(column()).getByRole("region", { name: "Trail" })).toBeTruthy();
    expect(width()).toBe("420px");

    fireEvent.click(within(column()).getByRole("button", { name: "Show Trace column" }));
    expect(await within(column()).findByRole("region", { name: "Trace" })).toBeTruthy();
    expect(width()).toBe("420px");
  });
});

describe("ct12_budget (the static half; npm run perf:check is the gate)", () => {
  it("the column stays in Code trail's lazy code and loads the Trace pane lazily", () => {
    const budget = JSON.parse(readFileSync(resolve(REPO, "docs/perf-budget.json"), "utf8")) as { mustBeLazy: string[] };
    expect(budget.mustBeLazy).toEqual(expect.arrayContaining(["src/components/codetrail/", "src/components/trace/"]));
    const src = resolve(REPO, "src");
    const importers = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__"))
      .filter((f) => /from "[^"]*\/TraceColumn"/.test(readFileSync(join(src, f), "utf8")));
    expect(importers.map((f) => f.split("\\").join("/"))).toEqual(["components/codetrail/CodeTrailTab.tsx"]);
    const col = readFileSync(resolve(REPO, "src/components/codetrail/TraceColumn.tsx"), "utf8");
    expect(col).not.toMatch(/from "\.\.\/trace\//);
    expect(col).toMatch(/const TracePane = lazy\(\(\) => import\("\.\.\/trace\/TracePane"\)\)/);
  });
});
