import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, act, cleanup } from "@testing-library/react";

/**
 * Story CT3: names and paths are links, back/forward, one trail
 * (`.ade/context/code-trail.md`, "Links and history"). Each describe is one
 * acceptance criterion, named as the story names it. The pure halves are in
 * `src/lib/__tests__/trailHistory.test.ts`, `trailLinks.test.ts` and
 * `traceWorker.test.ts`; TracePane's `showTrail` in its own test.
 *
 * The TypeScript project is Monaco's own TypeScriptWorker over CV2's fixture
 * repository (`lib/__tests__/traceFixture`), at /w/app; only the worker's
 * transport in `lib/traceWorker` is replaced.
 */

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  released: [] as string[],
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
      release: vi.fn(() => { h.released.push(root); }),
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
import CodeTrailTab from "../CodeTrailTab";
import { useTabStore } from "../../../stores/tabStore";
import type { TrailRepos } from "../../../lib/codeTrail";
import { IS_MAC } from "../../../lib/shortcuts";
import { acquireTsProject } from "../../../lib/traceWorker";
import { FIXTURE } from "../../../lib/__tests__/traceFixture";
import { hasRenderedView, viewerKind } from "../../../lib/viewerKind";

const APP = "/w/app";
const API = "/w/api";
const MOD = IS_MAC ? { metaKey: true } : { ctrlKey: true };
const UNCHANGED = { added: [], changed: [], removedAfter: [], deleted: false };

/** Files on "disk", by root, with their text. */
const DISK: Record<string, Record<string, string>> = {
  [APP]: {
    ...FIXTURE,
    "src/notes.md": "See src-tauri/src/git.rs:2 for the reader.\n",
  },
  [API]: {
    "src-tauri/src/main.rs": "fn main() {\n    read_changes();\n}\n",
    "src-tauri/src/git.rs": "use std::fs;\npub fn read_changes() {\n}\n",
  },
};
const OPENED: TrailRepos = {
  own: { root: APP, name: "app", branch: "main", via: null },
  repos: [{ root: API, name: "api", branch: "dev", via: "ACCESS.md" }],
  skipped: [],
  overflow: [],
  added: [],
  addedMissing: [],
  hub: false,
  accessFiles: ["ACCESS.md"],
};

beforeAll(async () => {
  // The first TypeScript project in a process loads the worker's lib files:
  // done here so each test has only its own work (see TracePane.test.tsx).
  const { createTsSource } = await import("../../../lib/trace");
  await createTsSource(await acquireTsProject(APP).project, APP).definition({ name: "viewerKind", path: "src/App.tsx", line: 1, column: 10 });
});

beforeEach(() => {
  stub.reset();
  h.released = [];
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
    trace_grep: async ({ name }) => ({
      hits: name === "read_changes"
        ? [
          { path: "src-tauri/src/main.rs", line: 2, text: "    read_changes();", enclosing: { name: "main", line: 1 }, definition: false },
          { path: "src-tauri/src/git.rs", line: 2, text: "pub fn read_changes() {", enclosing: null, definition: true },
        ]
        : [],
      truncated: false,
    }),
  };
});

const box = () => screen.getByRole("combobox", { name: "Open path" });
const last = () => stub.editors[stub.editors.length - 1] as FakeEditor;
/** The file the dialog shows (story CT19: every open pops out). */
const shownPath = () => document.querySelector(".ct-popup__name")?.getAttribute("title");

/** Renders the tab and opens `root/path` with Open path; resolves with its editor. */
async function openFile(root: string, path: string): Promise<FakeEditor> {
  render(<CodeTrailTab tabId="t1" folder={APP} />);
  await screen.findByRole("treeitem", { name: "api" });
  return openPath(root, path);
}

/** Opens `root/path` with Open path in the rendered tab; resolves with its editor, in the dialog. */
async function openPath(root: string, path: string): Promise<FakeEditor> {
  fireEvent.change(box(), { target: { value: `${root}/${path}` } });
  fireEvent.keyDown(box(), { key: "Enter" });
  // Story CT20: Markdown and HTML pop out rendered; the code, with its links, is in Source.
  if (hasRenderedView(viewerKind(path))) fireEvent.click(await screen.findByRole("button", { name: "Source" }));
  await waitFor(() => expect(last()?.getValue()).toBe(DISK[root][path]));
  // The links attach once the editor has mounted.
  await waitFor(() => expect(last().listeners.onMouseDown?.length ?? 0).toBeGreaterThan(0));
  return last();
}

/** The position of the `nth` `needle` in a disk file. */
function where(root: string, path: string, needle: string, nth = 0) {
  const text = DISK[root][path];
  let i = -1;
  for (let n = 0; n <= nth; n++) i = text.indexOf(needle, i + 1);
  const before = text.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1].length + 1 };
}

const click = (ed: FakeEditor, p: { line: number; column: number }, keys: { metaKey?: boolean; ctrlKey?: boolean } = MOD) =>
  act(() => { ed.fire("onMouseDown", mouseAt(p.line, p.column + 1, keys)); });
const underlined = (ed: FakeEditor) =>
  ed.decorationSets.flat().filter((d) => (d as { options?: { inlineClassName?: string } }).options?.inlineClassName === "ct-link");

describe("ln_name_ts", () => {
  it("⌘-click on a TS call opens its definition; a plain click doesn't jump", async () => {
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    expect(ed.disposedContributions).toContain("editor.contrib.gotodefinitionatposition");
    const call = where(APP, "src/components/BinaryView.tsx", "viewerKind(path)");

    // A plain click keeps Monaco's cursor: no jump.
    await click(ed, call, {});
    await new Promise((r) => setTimeout(r, 50));
    expect(shownPath()).toBe(`${APP}/src/components/BinaryView.tsx`);

    // Under ⌘ the name is underlined on hover.
    act(() => { ed.fire("onMouseMove", mouseAt(call.line, call.column + 1, MOD)); });
    expect(underlined(ed)).toHaveLength(1);
    act(() => { ed.fire("onMouseLeave", {}); });
    expect(underlined(ed)).toHaveLength(0);

    await click(ed, call);
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/viewerKind.ts`));
    await waitFor(() => expect(last().revealed).toContain(where(APP, "src/lib/viewerKind.ts", "export function viewerKind").line));
    expect(screen.queryByText("text match")).toBeNull();
    expect(acquireTsProject).toHaveBeenCalledWith(APP);
  });
});

describe("ln_name_text", () => {
  it("a Rust name opens its fn line, marked text match", async () => {
    const ed = await openFile(API, "src-tauri/src/main.rs");
    await click(ed, where(API, "src-tauri/src/main.rs", "read_changes"));
    await waitFor(() => expect(shownPath()).toBe(`${API}/src-tauri/src/git.rs`));
    await waitFor(() => expect(last().revealed).toContain(2));
    // The dialog's mark, the file bar's before CT19 (story CT4's Trace column shows its own).
    expect(within(screen.getByRole("dialog")).getByText("text match")).toBeTruthy();
    expect(calls("trace_grep")[0][1]).toEqual({ root: API, name: "read_changes" });
  });
});

describe("ln_paths_visible_only", () => {
  it("⌘-click on an import opens its file; a line off screen is not scanned; path:line text opens in another root", async () => {
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    const spec = where(APP, "src/components/BinaryView.tsx", "../lib/viewerKind");

    // Line 1 is scrolled away: nothing on it is a path link.
    ed.visible = [{ startLineNumber: 2, startColumn: 1, endLineNumber: 5, endColumn: 1 }];
    act(() => { ed.fire("onDidScrollChange", {}); });
    act(() => { ed.fire("onMouseMove", mouseAt(spec.line, spec.column + 4, MOD)); });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls("trail_read").some((c) => (c[1] as { path: string }).path.startsWith("src/lib/viewerKind"))).toBe(false);

    // Back on screen: hovering resolves it and underlines the whole specifier.
    ed.visible = null;
    act(() => { ed.fire("onDidScrollChange", {}); });
    act(() => { ed.fire("onMouseMove", mouseAt(spec.line, spec.column + 4, MOD)); });
    await waitFor(() => expect(underlined(ed)).toHaveLength(1));
    expect((underlined(ed)[0] as { range: { startColumn: number; endColumn: number } }).range).toMatchObject({
      startColumn: spec.column, endColumn: spec.column + "../lib/viewerKind".length,
    });

    await click(ed, { line: spec.line, column: spec.column + 3 });
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/viewerKind.ts`));
  });

  it("path:line text in a file opens that line in another root", async () => {
    const ed = await openFile(APP, "src/notes.md");
    await click(ed, where(APP, "src/notes.md", "git.rs"));
    await waitFor(() => expect(shownPath()).toBe(`${API}/src-tauri/src/git.rs`));
    await waitFor(() => expect(last().revealed).toContain(2));
  });
});

describe("ln_history", () => {
  it("← → and ⌥← ⌥→ walk the jumps; a new jump after going back drops the forward entries", async () => {
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    const back = screen.getByRole("button", { name: "Back" }) as HTMLButtonElement;
    const fwd = screen.getByRole("button", { name: "Forward" }) as HTMLButtonElement;
    expect(back.disabled).toBe(true);

    await click(ed, where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/viewerKind.ts`));
    expect(back.disabled).toBe(false);
    expect(fwd.disabled).toBe(true);

    fireEvent.click(back);
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/components/BinaryView.tsx`));
    expect(fwd.disabled).toBe(false);

    const tab = document.querySelector(".ct-tab") as HTMLElement;
    fireEvent.keyDown(tab, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/viewerKind.ts`));
    fireEvent.keyDown(tab, { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/components/BinaryView.tsx`));
    // In the Open path box, ⌥← moves by word as usual.
    fireEvent.keyDown(box(), { key: "ArrowRight", altKey: true });
    expect(shownPath()).toBe(`${APP}/src/components/BinaryView.tsx`);

    // A new jump from here drops viewerKind.ts ahead.
    await waitFor(() => expect(last().listeners.onMouseDown?.length ?? 0).toBeGreaterThan(0));
    await click(last(), where(APP, "src/components/BinaryView.tsx", "../lib/viewerKind"));
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/viewerKind.ts`));
    expect(fwd.disabled).toBe(true);
    expect(steps().map((b) => b.textContent)).toEqual(["BinaryView.tsx:1", "viewerKind.ts:1"]);
  });
});

const trail = () => screen.getByRole("region", { name: "Trail" });
const steps = () => within(trail()).queryAllByRole("button").filter((b) => !b.classList.contains("ct-trail__copy"));
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);

describe("ln_trail", () => {
  it("the history shows as steps; a step goes back to its place; Copy trail gives repo/path:line  symbol", async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    await click(ed, where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/viewerKind.ts`));

    expect(steps().map((s) => s.textContent)).toEqual(["BinaryView.tsx:1", "viewerKind"]);
    expect(steps()[1].getAttribute("aria-current")).toBe("step");

    fireEvent.click(within(trail()).getByRole("button", { name: "Copy trail" }));
    expect(writeText).toHaveBeenCalledWith("app/src/components/BinaryView.tsx:1\napp/src/lib/viewerKind.ts:3  viewerKind");

    fireEvent.click(steps()[0]);
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/components/BinaryView.tsx`));
    expect(steps()).toHaveLength(2);
    expect(steps()[0].getAttribute("aria-current")).toBe("step");
    // There is one trail in the tab.
    expect(screen.getAllByLabelText("Trail")).toHaveLength(1);
  });

  it("the tab holds one TS project and releases it when it closes", async () => {
    const ed = await openFile(APP, "src/components/BinaryView.tsx");
    // Story CT12: the column's collapse shows while a name is traced (⌥⇧H, the editor's Trace action).
    const at = where(APP, "src/components/BinaryView.tsx", "viewerKind(path)");
    (ed as unknown as { getSelection: () => null }).getSelection = () => null;
    ed.position = { lineNumber: at.line, column: at.column };
    act(() => (ed.actions as { label: string; run: () => void }[]).find((a) => a.label === "Trace")!.run());
    await screen.findByRole("region", { name: "Trace" });
    // The Trace column's pane holds its own reference (story CT4): collapsed, it isn't mounted.
    fireEvent.click(screen.getByRole("button", { name: "Collapse Trace column" }));
    // The pane's own reference, released by the collapse: not the tab's.
    await waitFor(() => expect(h.released).toEqual([APP]));
    h.released = [];
    // Trace closed the dialog (story CT19): the file pops out again.
    expect(screen.queryByRole("dialog")).toBeNull();
    const again = await openPath(APP, "src/components/BinaryView.tsx");
    await click(again, where(APP, "src/components/BinaryView.tsx", "viewerKind(path)"));
    await waitFor(() => expect(shownPath()).toBe(`${APP}/src/lib/viewerKind.ts`));
    const before = vi.mocked(acquireTsProject).mock.calls.length;
    await waitFor(() => expect(last().listeners.onMouseDown?.length ?? 0).toBeGreaterThan(0));
    await click(last(), where(APP, "src/lib/viewerKind.ts", "isPdf(path)"));
    await waitFor(() => expect(last().revealed).toContain(where(APP, "src/lib/viewerKind.ts", "function isPdf").line));
    expect(vi.mocked(acquireTsProject).mock.calls.length).toBe(before);
    expect(h.released).toEqual([]);
    cleanup();
    expect(h.released).toEqual([APP]);
  });
});
