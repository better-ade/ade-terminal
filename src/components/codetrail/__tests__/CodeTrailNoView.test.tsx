import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, fireEvent, waitFor, within, act } from "@testing-library/react";

/**
 * Story CT19: the explorer fills the panel; every open pops out
 * (`_bmad-output/initiative-light-db-source/CT19-the-explorer-fills-the-panel.md`,
 * `.ade/context/code-trail.md`, "The view"). Each describe is one acceptance
 * criterion, named as the story names it.
 *
 * The TypeScript project is Monaco's own TypeScriptWorker over CV2's fixture
 * repository (`lib/__tests__/traceFixture`), at /w/app, as in CT3's and CT4's
 * tests; the Rust files at /w/api are traced by text (`trace_grep`).
 */

type Handler = (args: Record<string, unknown>) => unknown;
type Chan = { onmessage: ((e: unknown) => void) | null };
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
import { stub, mouseAt, selectionOf, type FakeEditor } from "../../editor/__tests__/monacoStub";
import CodeTrailTab from "../CodeTrailTab";
import TrailPanel from "../TrailPanel";
import { useTabStore } from "../../../stores/tabStore";
import type { TrailRepos } from "../../../lib/codeTrail";
import type { LineArea } from "../../../lib/monacoHidden";
import { IS_MAC } from "../../../lib/shortcuts";
import { acquireTsProject } from "../../../lib/traceWorker";
import { FIXTURE } from "../../../lib/__tests__/traceFixture";
import { repoItem, clickRow, escapeDialog } from "./tree";

const REPO = resolve(__dirname, "../../../..");
const APP = "/w/app";
const API = "/w/api";
const MOD = IS_MAC ? { metaKey: true } : { ctrlKey: true };
const BV = "src/components/BinaryView.tsx";
const LONG = "src/long.ts";
const OTHER = "src/other.ts";
const GONE = "src/gone.ts";
const MAIN_RS = "src-tauri/src/main.rs";
const UNCHANGED = { added: [], changed: [], removedAfter: [], deleted: false };
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `export const l${i + 1} = ${i + 1};`).join("\n") + "\n";

const DISK: Record<string, Record<string, string>> = {
  [APP]: { ...FIXTURE, [LONG]: numbered(30), [OTHER]: numbered(12), [GONE]: "export const gone = 1;\n" },
  [API]: {
    [MAIN_RS]: "fn main() {\n    read_changes();\n    both();\n}\n",
    "src-tauri/src/git.rs": "use std::fs;\npub fn read_changes() {\n}\n",
    "src-tauri/src/a.rs": "pub fn both() {\n}\n",
    "src-tauri/src/b.rs": "use std::fs;\npub fn both() {\n}\n",
  },
};
/** Each file's changes against HEAD: long.ts has line 15 added; gone.ts is deleted. */
const MARKS: Record<string, typeof UNCHANGED | { added: number[][]; changed: never[]; removedAfter: never[]; deleted: boolean }> = {
  [`${APP}/${LONG}`]: { added: [[15, 15]], changed: [], removedAfter: [], deleted: false },
  [`${APP}/${GONE}`]: { added: [], changed: [], removedAfter: [], deleted: true },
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
const changed = (path: string, status: string) => ({ path, oldPath: null, status, added: 1, removed: 0, binary: false, mtimeMs: 1 });
const def = (path: string, line: number, text: string) => ({ path, line, text, enclosing: null, definition: true });

beforeAll(async () => {
  // As CT4's tests: the lazy modules and the worker's lib files load once, here.
  await import("../../viewer/CodeView");
  await import("../../trace/TracePane");
  await import("../../changes/ChangesDiff");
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
    changes_status: async ({ dir }) => dir === APP
      ? { root: APP, name: "app", branch: "main", files: [changed(LONG, "M"), changed(GONE, "D")] }
      : { root: dir, name: "api", branch: "dev", files: [] },
    changes_ignored: async () => [],
    changes_diff: async () => ({ original: "a\n", modified: "b\n", binary: false, truncated: false, lines: 1 }),
    watch_directory: async () => 1,
    unwatch_directory: async () => null,
    trail_read: async ({ root, path }) => {
      const text = DISK[String(root)]?.[String(path)];
      if (text === undefined) throw new Error(`No such file: ${path}`);
      return { text, marks: MARKS[`${root}/${path}`] ?? UNCHANGED, truncated: false };
    },
    trail_files: async ({ root }) => ({ files: Object.keys(DISK[String(root)] ?? {}), capped: false }),
    trail_files_drop: async () => null,
    trace_grep: async ({ name }) => ({
      hits: name === "read_changes" ? [def("src-tauri/src/git.rs", 2, "pub fn read_changes() {")]
        : name === "both" ? [def("src-tauri/src/a.rs", 1, "pub fn both() {"), def("src-tauri/src/b.rs", 2, "pub fn both() {")]
        : [],
      truncated: false,
    }),
    trace_calls_text: async () => ({ calls: [], truncated: false }),
    // The docked panel watches its tab's agent sessions (story CT9): none, so the folder view.
    session_ledger_watch: async ({ onEvent }) => {
      setTimeout(() => (onEvent as Chan).onmessage?.({ sessions: 0, repos: [], outside: 0 }), 0);
      return 1;
    },
    session_ledger_unwatch: async () => null,
    agent_status_get: async () => ({ project: APP, enabled: false, unavailable: null }),
  };
});

const box = () => screen.getByRole("combobox", { name: "Open path" });
const last = () => stub.editors[stub.editors.length - 1] as FakeEditor;
const column = () => screen.getByRole("complementary", { name: "Trace column" });
const steps = () => within(within(column()).getByRole("region", { name: "Trail" })).queryAllByRole("button")
  .filter((b) => !b.classList.contains("ct-trail__copy"));
/** The file the dialog shows (its title's full path), or undefined with no dialog. */
const shownPath = () => {
  const d = screen.queryByRole("dialog");
  return d ? document.getElementById(d.getAttribute("aria-labelledby")!)?.querySelector("[title]")?.getAttribute("title") : undefined;
};

async function renderTab() {
  render(<CodeTrailTab tabId="t1" folder={APP} />);
  await screen.findByRole("treeitem", { name: "api" });
}

function openPath(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: "Enter" });
}

/** The dialog once it shows `root/path` with its code; with the editor, which is in the dialog. */
async function popped(root: string, path: string): Promise<{ dialog: HTMLElement; ed: FakeEditor }> {
  await screen.findByRole("dialog", {}, { timeout: 3000 });
  await waitFor(() => expect(shownPath()).toBe(`${root}/${path}`));
  await waitFor(() => expect(last()?.getValue()).toBe(DISK[root][path]));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getAllByTestId("monaco-stub")).toHaveLength(1);
  return { dialog, ed: last() };
}

/** Closes the dialog if one is open. */
async function closeDialog() {
  if (screen.queryByRole("dialog")) await escapeDialog();
}

/** The position of the `nth` `needle` in a disk file. */
function where(root: string, path: string, needle: string, nth = 0) {
  const text = DISK[root][path];
  let i = -1;
  for (let n = 0; n <= nth; n++) i = text.indexOf(needle, i + 1);
  const before = text.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1].length + 1 };
}

/** ⌘-click (Ctrl-click off the Mac) at `p` in `ed`, once its links are hooked up. */
async function cmdClick(ed: FakeEditor, p: { line: number; column: number }) {
  await waitFor(() => expect(ed.listeners.onMouseDown?.length ?? 0).toBeGreaterThan(0));
  act(() => { ed.fire("onMouseDown", mouseAt(p.line, p.column + 1, MOD)); });
}

/** Nothing of the old file view in `el`: no bar, no Changes only, no code, no divider, no hint. */
function noFileView(el: HTMLElement) {
  expect(el.querySelector(".ct-tab__bar")).toBeNull();
  expect(within(el).queryByRole("button", { name: "Changes only" })).toBeNull();
  expect(within(el).queryByTestId("monaco-stub")).toBeNull();
  expect(within(el).queryByRole("separator", { name: "Resize the file tree" })).toBeNull();
  expect(el.textContent).not.toMatch(/Pick a file to read it whole/);
}

describe("ct19_no_file_view", () => {
  it("ct19_no_file_view: in the tab, a file opened and the dialog closed leaves no file bar, Changes only, code or divider", async () => {
    const { container } = render(<CodeTrailTab tabId="t1" folder={APP} />);
    const changes = await within(await repoItem("app")).findByRole("treeitem", { name: "Changes" });
    await clickRow(() => within(changes).findByRole("treeitem", { name: LONG }));
    await escapeDialog();
    expect(screen.getByRole("treeitem", { name: LONG, current: true })).toBeTruthy();
    noFileView(container);
  });

  it("ct19_no_file_view: in the docked panel too", async () => {
    const { container } = render(<TrailPanel tabId="t1" folder={APP} />);
    const changes = await within(await repoItem("app")).findByRole("treeitem", { name: "Changes" });
    await clickRow(() => within(changes).findByRole("treeitem", { name: LONG }));
    await escapeDialog();
    expect(screen.getByRole("treeitem", { name: LONG, current: true })).toBeTruthy();
    expect(container.querySelector(".ct-panel .ct-tab")).toBeTruthy();
    noFileView(container);
  });
});

describe("ct19_every_open_pops", () => {
  it("ct19_every_open_pops: Open path (file:line), back, forward and a trail step each show the dialog with that file at that line", async () => {
    await renderTab();
    openPath(`${LONG}:20`);
    expect((await popped(APP, LONG)).ed).toBeTruthy();
    await waitFor(() => expect(last().revealed).toContain(20));
    await closeDialog();

    openPath(`${APP}/${OTHER}:7`);
    await popped(APP, OTHER);
    await waitFor(() => expect(last().revealed).toContain(7));
    await closeDialog();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await popped(APP, LONG);
    await waitFor(() => expect(last().revealed).toContain(20));
    await closeDialog();

    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await popped(APP, OTHER);
    await waitFor(() => expect(last().revealed).toContain(7));
    await closeDialog();

    fireEvent.click(steps().find((s) => s.textContent === "long.ts:20")!);
    await popped(APP, LONG);
    await waitFor(() => expect(last().revealed).toContain(20));
    // No code outside the dialog.
    expect(screen.getAllByTestId("monaco-stub")).toHaveLength(1);
  });

  it("ct19_every_open_pops: a file that can't be read pops out with the reason (the view that showed it is gone)", async () => {
    await renderTab();
    openPath(`${APP}/src/missing.ts`);
    const dialog = await screen.findByRole("dialog", {}, { timeout: 3000 });
    expect(await within(dialog).findByText("Can't open missing.ts: Error: No such file: src/missing.ts")).toBeTruthy();
  });
});

describe("ct19_jump_in_popout", () => {
  it("ct19_jump_in_popout: ⌘-click on a name in the dialog shows its definition there, at its line, as a history step", async () => {
    await renderTab();
    openPath(`${APP}/${BV}`);
    const { ed } = await popped(APP, BV);
    await cmdClick(ed, where(APP, BV, "viewerKind(path)"));
    await popped(APP, "src/lib/viewerKind.ts");
    await waitFor(() => expect(last().revealed).toContain(where(APP, "src/lib/viewerKind.ts", "export function viewerKind").line));
    expect(steps().map((s) => s.textContent)).toEqual(["BinaryView.tsx:1", "viewerKind"]);
    expect(steps()[1].getAttribute("aria-current")).toBe("step");
  });

  it("ct19_jump_in_popout: two definitions show both choices in the dialog; none shows its note there", async () => {
    await renderTab();
    openPath(`${API}/${MAIN_RS}`);
    const { ed } = await popped(API, MAIN_RS);
    await cmdClick(ed, where(API, MAIN_RS, "main"));
    expect(await within(screen.getByRole("dialog")).findByText("No definition of main found")).toBeTruthy();

    await cmdClick(ed, where(API, MAIN_RS, "both"));
    const list = await within(screen.getByRole("dialog")).findByRole("listbox", { name: "Matches" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["api/src-tauri/src/a.rs:1", "api/src-tauri/src/b.rs:2"]);
    fireEvent.click(within(list).getByRole("option", { name: "api/src-tauri/src/b.rs:2" }));
    await popped(API, "src-tauri/src/b.rs");
    await waitFor(() => expect(last().revealed).toContain(2));
    expect(screen.queryByRole("listbox", { name: "Matches" })).toBeNull();
  });
});

describe("ct19_trace_from_popout", () => {
  it("ct19_trace_from_popout: Trace in the dialog closes it and fills the Trace column; a result pops its file out", async () => {
    await renderTab();
    openPath(`${APP}/${BV}`);
    const { ed } = await popped(APP, BV);
    await waitFor(() => expect(ed.actions.length).toBeGreaterThan(0));
    const at = where(APP, BV, "viewerKind(path)");
    (ed as unknown as { getSelection: () => null }).getSelection = () => null;
    ed.position = { lineNumber: at.line, column: at.column };
    act(() => (ed.actions as { label: string; run: () => void }[]).find((a) => a.label === "Trace")!.run());

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const pane = await within(column()).findByRole("region", { name: "Trace" });
    expect(within(pane).getByText("viewerKind", { selector: "code" })).toBeTruthy();
    fireEvent.click(await within(pane).findByText("openFile()"));
    await popped(APP, "src/lib/openFile.js");
    await waitFor(() => expect(last().revealed).toContain(3));
  });
});

describe("ct19_changes_only_in_popout", () => {
  it("ct19_changes_only_in_popout: Changes only folds to the changes, File shows it whole; Side by side hides the toggle", async () => {
    await renderTab();
    openPath(`${APP}/${LONG}`);
    const { dialog, ed } = await popped(APP, LONG);
    const hide = vi.fn();
    (ed as unknown as { setHiddenAreas: typeof hide }).setHiddenAreas = hide;
    const show = within(dialog).getByRole("group", { name: "Show" });
    expect(within(show).getByRole("button", { name: "File" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(show).getByRole("button", { name: "Changes only" }));
    await waitFor(() => expect(hide).toHaveBeenCalled());
    // Line 15 added, a line of context around it: the rest of the 30 lines (and the empty 31st) folded.
    const lines = (call: unknown[]) => (call[0] as LineArea[]).map((a) => [a.startLineNumber, a.endLineNumber]);
    expect(lines(hide.mock.lastCall!)).toEqual([[1, 13], [17, 31]]);
    expect(within(show).getByRole("button", { name: "Changes only" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(show).getByRole("button", { name: "File" }));
    await waitFor(() => expect(lines(hide.mock.lastCall!)).toEqual([]));

    const split = await within(dialog).findByRole("button", { name: "Side by side" });
    fireEvent.click(split);
    expect(await within(dialog).findByTestId("monaco-diff-stub")).toBeTruthy();
    expect(within(dialog).queryByRole("group", { name: "Show" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Changes only" })).toBeNull();
    fireEvent.click(split);
    await waitFor(() => expect(within(dialog).getByRole("group", { name: "Show" })).toBeTruthy());
  });
});

describe("ct19_notes_in_popout", () => {
  it("ct19_notes_in_popout: a deleted file says Deleted: HEAD's text in the dialog; a name found by text says text match", async () => {
    await renderTab();
    openPath(`${APP}/${GONE}`);
    const { dialog } = await popped(APP, GONE);
    expect(within(dialog).getByText("Deleted: HEAD's text")).toBeTruthy();
    await closeDialog();

    openPath(`${API}/${MAIN_RS}`);
    const { ed } = await popped(API, MAIN_RS);
    expect(within(screen.getByRole("dialog")).queryByText("text match")).toBeNull();
    await cmdClick(ed, where(API, MAIN_RS, "read_changes"));
    await popped(API, "src-tauri/src/git.rs");
    await waitFor(() => expect(last().revealed).toContain(2));
    expect(within(screen.getByRole("dialog")).getByText("text match")).toBeTruthy();
  });
});

describe("ct19_tray_stays", () => {
  it("ct19_tray_stays: a comment added in the dialog keeps its tray under the explorer, with the tools row, after the dialog closes", async () => {
    await renderTab();
    openPath(`${APP}/${LONG}`);
    const { dialog, ed } = await popped(APP, LONG);
    await waitFor(() => expect(ed.listeners.onDidChangeCursorSelection?.length ?? 0).toBeGreaterThan(0));
    act(() => ed.fire("onDidChangeCursorSelection", selectionOf(3, 4)));
    fireEvent.click(within(dialog).getByRole("button", { name: "Comment" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Your comment" }), { target: { value: "keep me" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(within(dialog).getByRole("region", { name: "Prompt" })).toBeTruthy();

    await escapeDialog();
    const tray = screen.getByRole("region", { name: "Prompt" });
    expect(tray.querySelector("pre")!.textContent).toContain("Comment: keep me");
    // In the explorer's column, after the tree and after the tools row.
    const side = document.querySelector(".ct-tab__side") as HTMLElement;
    const tree = screen.getByRole("tree", { name: "Repositories" });
    const tools = box().closest(".ct-tab__tools") as HTMLElement;
    for (const el of [tree, tools, tray]) expect(side.contains(el)).toBe(true);
    expect(tree.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tools.compareDocumentPosition(tray) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

/** The stylesheet's rules, as CT13's test reads them: those inside the docked panel's query are `stacked`. */
const CSS = readFileSync(resolve(REPO, "src/components/codetrail/CodeTrail.css"), "utf8");
const STACKED = "@container ct-panel (min-width: 0px)";
type Rule = { selectors: string[]; body: string; stacked: boolean };
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
function parse(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => " ".repeat(c.length));
  const out: Rule[] = [];
  const walk = (from: number, to: number, stacked: boolean) => {
    let i = from;
    for (let open = text.indexOf("{", i); open >= 0 && open < to; open = text.indexOf("{", i)) {
      let close = open + 1;
      for (let depth = 1; depth > 0; close++) depth += text[close] === "{" ? 1 : text[close] === "}" ? -1 : 0;
      const prelude = squash(text.slice(i, open));
      if (prelude === STACKED) walk(open + 1, close - 1, true);
      else out.push({ selectors: prelude.split(/,(?![^(]*\))/).map(squash), body: squash(text.slice(open + 1, close - 1)), stacked });
      i = close;
    }
  };
  walk(0, text.length, false);
  return out;
}
const RULES = parse(CSS);
/** One selector's declarations as the cascade leaves them, in the tab (`stacked` false) or the docked panel. */
function cascade(selector: string, stacked: boolean): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of RULES) {
    if ((stacked || !r.stacked) && r.selectors.includes(selector)) {
      for (const d of r.body.split(";")) {
        const colon = d.indexOf(":");
        if (colon > 0) out.set(squash(d.slice(0, colon)), squash(d.slice(colon + 1)));
      }
    }
  }
  return out;
}

describe("ct19_explorer_fills", () => {
  it("ct19_explorer_fills: the explorer column grows and its tree scrolls; the tools row and the tray don't shrink; no divider or code area rule", () => {
    for (const stacked of [false, true]) {
      const side = cascade(".ct-tab__side", stacked);
      expect(side.get("flex"), `.ct-tab__side, stacked ${stacked}`).toBe("1");
      expect(side.get("min-height")).toBe("0");
      expect(side.get("flex-direction")).toBe("column");
      // No fixed size left from the divider (CT11's --ct-side-w and --ct-side-h).
      for (const p of ["width", "height", "max-height"]) expect(side.has(p), `.ct-tab__side ${p}, stacked ${stacked}`).toBe(false);
      const tree = cascade(".ct-tab__tree", stacked);
      expect(tree.get("flex")).toBe("1");
      expect(tree.get("min-height")).toBe("0");
      expect(tree.get("overflow")).toBe("auto");
      expect(cascade(".ct-tab__tools", stacked).get("flex-shrink")).toBe("0");
      expect(cascade(".ct-prompt", stacked).get("flex-shrink")).toBe("0");
    }
    expect(CSS).not.toMatch(/--ct-side-[wh]/);
    const left = RULES.flatMap((r) => r.selectors).filter((s) => /\.ct-tab__(split|body)\b/.test(s));
    expect(left).toEqual([]);
  });
});
