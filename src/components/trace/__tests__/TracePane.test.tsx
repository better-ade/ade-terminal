import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup, act } from "@testing-library/react";

/**
 * Story CV2: the Trace pane. Each describe is one acceptance criterion, named
 * as the story names it. The TypeScript project is Monaco's own
 * TypeScriptWorker over a fixture repository (`lib/__tests__/traceFixture`);
 * only the web-worker transport in `lib/traceWorker` is replaced. The Rust
 * half of tr_text_match_fallback, tr_read_only and tr_limits is in
 * `src-tauri/src/trace.rs`.
 */

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  diffMounts: [] as ((ed: unknown, monaco: unknown) => void)[],
  released: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (h.handlers[cmd]) return h.handlers[cmd](args);
    throw new Error(`unexpected command: ${cmd}`);
  }),
  Channel: class { onmessage: ((e: unknown) => void) | null = null; },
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
vi.mock("@monaco-editor/react", () => ({
  default: () => null,
  DiffEditor: (props: { onMount?: (ed: unknown, monaco: unknown) => void }) => {
    if (props.onMount) h.diffMounts.push(props.onMount);
    return <div data-testid="diff-editor" />;
  },
}));
vi.mock("../../editor/monacoSetup", () => ({}));
vi.mock("../../../lib/openFile", () => ({ openFileFromTerminal: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import TracePane from "../TracePane";
import ChangesPanel from "../../changes/ChangesPanel";
import { openFileFromTerminal } from "../../../lib/openFile";
import { acquireTsProject } from "../../../lib/traceWorker";
import { at, ROOT } from "../../../lib/__tests__/traceFixture";

const target = (path: string, needle: string, nth = 0) => ({ name: needle, path, ...at(path, needle, nth) });
const VIEWER_KIND = () => target("src/lib/viewerKind.ts", "viewerKind");
const rows = () => screen.queryAllByRole("button").filter((b) => b.classList.contains("tr-open")).map((b) => b.textContent);
const trail = () => within(screen.getByLabelText("Trail")).getAllByRole("button").filter((b) => !b.classList.contains("tr-copy")).map((b) => b.textContent);

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  vi.mocked(openFileFromTerminal).mockClear();
  h.diffMounts = [];
  h.released = [];
  h.handlers = { changes_status: () => null };
});
afterEach(() => cleanup());

describe("tr_follow_up", () => {
  // The first TypeScript project in a test process loads Monaco's
  // TypeScriptWorker and its lib files: about 0.25 s alone, past findBy's
  // 1 s wait for the first callers in a loaded full `npm test`. Answering
  // one query here leaves each test the work it is about.
  beforeAll(async () => {
    const { acquireTsProject } = await import("../../../lib/traceWorker");
    const { createTsSource } = await import("../../../lib/trace");
    await createTsSource(await acquireTsProject(ROOT).project, ROOT).callers(VIEWER_KIND());
  });

  it("expanding a caller lists that caller's callers; the trail shows the path and a step goes back to it", async () => {
    render(<TracePane root={ROOT} target={VIEWER_KIND()} changed={new Set()} onOpen={vi.fn()} onClose={vi.fn()} />);
    await screen.findByText("BinaryView()");
    expect(screen.getByText("TypeScript · exact")).toBeTruthy();
    expect(screen.getByText("Callers · 2")).toBeTruthy();
    expect(trail()).toEqual(["viewerKind"]);

    fireEvent.click(screen.getByLabelText("Expand BinaryView()"));
    await screen.findByText("EditorTab()");
    expect(trail()).toEqual(["viewerKind", "BinaryView"]);

    fireEvent.click(screen.getByLabelText("Expand EditorTab()"));
    await screen.findByText("App()");
    expect(trail()).toEqual(["viewerKind", "BinaryView", "EditorTab"]);
    expect(screen.getByLabelText("Trail").textContent).toContain("viewerKind←BinaryView←EditorTab");

    // Back to BinaryView: what's below it closes, BinaryView stays open.
    fireEvent.click(within(screen.getByLabelText("Trail")).getByText("BinaryView"));
    expect(screen.queryByText("App()")).toBeNull();
    expect(screen.getByText("EditorTab()")).toBeTruthy();
    expect(trail()).toEqual(["viewerKind", "BinaryView"]);

    // Back to the start: everything closes.
    fireEvent.click(within(screen.getByLabelText("Trail")).getByText("viewerKind"));
    expect(screen.queryByText("EditorTab()")).toBeNull();
    expect(trail()).toEqual(["viewerKind"]);
  });

  it("copies the trail as text, opens a clicked row at its line, and releases its project on close", async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    const onOpen = vi.fn();
    const { unmount } = render(<TracePane root={ROOT} target={VIEWER_KIND()} changed={new Set()} onOpen={onOpen} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText("Expand BinaryView()"));
    await screen.findByText("EditorTab()");
    fireEvent.click(screen.getByText("Copy trail"));
    expect(writeText).toHaveBeenCalledWith("viewerKind ← BinaryView");

    fireEvent.click(screen.getByText("openFile()"));
    expect(onOpen).toHaveBeenLastCalledWith("src/lib/openFile.js", 3);
    fireEvent.click(screen.getByText("src/lib/viewerKind.ts:3"));
    expect(onOpen).toHaveBeenLastCalledWith("src/lib/viewerKind.ts", 3);

    unmount();
    await waitFor(() => expect(h.released).toEqual([ROOT]));
  });
});

describe("ln_worker_refcount (the pane's part)", () => {
  it("each pane holds its own reference and closing it releases only that one", async () => {
    vi.mocked(acquireTsProject).mockClear();
    const a = render(<TracePane root={ROOT} target={VIEWER_KIND()} changed={new Set()} onOpen={vi.fn()} onClose={vi.fn()} />);
    await waitFor(() => expect(acquireTsProject).toHaveBeenCalledTimes(1));
    const b = render(<TracePane root={ROOT} target={VIEWER_KIND()} changed={new Set()} onOpen={vi.fn()} onClose={vi.fn()} />);
    await waitFor(() => expect(acquireTsProject).toHaveBeenCalledTimes(2));
    a.unmount();
    await waitFor(() => expect(h.released).toEqual([ROOT]));
    const [, second] = vi.mocked(acquireTsProject).mock.results.map((r) => r.value as { release: ReturnType<typeof vi.fn> });
    expect(second.release).not.toHaveBeenCalled();
    b.unmount();
    await waitFor(() => expect(h.released).toEqual([ROOT, ROOT]));
  });
});

describe("ln_trail (the pane's part)", () => {
  it("showTrail={false} hides the pane's own trail; the default shows it", async () => {
    const { unmount } = render(<TracePane root={ROOT} target={VIEWER_KIND()} changed={new Set()} showTrail={false} onOpen={vi.fn()} onClose={vi.fn()} />);
    await screen.findByText("BinaryView()");
    expect(screen.queryByLabelText("Trail")).toBeNull();
    expect(screen.queryByText("Copy trail")).toBeNull();
    unmount();
    render(<TracePane root={ROOT} target={VIEWER_KIND()} changed={new Set()} onOpen={vi.fn()} onClose={vi.fn()} />);
    await screen.findByText("BinaryView()");
    expect(screen.getByLabelText("Trail")).toBeTruthy();
  });
});

describe("tr_calls_tab", () => {
  it("the Calls tab lists what the highlighted function calls, each with its own ▸", async () => {
    render(<TracePane root={ROOT} target={VIEWER_KIND()} changed={new Set()} onOpen={vi.fn()} onClose={vi.fn()} />);
    await screen.findByText("BinaryView()");
    fireEvent.click(screen.getByRole("button", { name: "Calls" }));
    await screen.findByText("isPdf()");
    expect(screen.getByText("Calls · 2")).toBeTruthy();
    expect(rows().map((r) => r?.split("src/")[0])).toEqual(["isPdf()", "plain()"]);
    expect(screen.getByLabelText("Expand plain()")).toBeTruthy();
    expect(screen.getByLabelText("Trail").textContent).not.toContain("←");
  });
});

/** git grep's answer for a Rust symbol, as `trace_grep` returns it. */
const rustHits = (n = 2) => ({
  hits: [
    { path: "src/reader.rs", line: 1, text: "pub fn parse_line(s: &str) -> usize {", enclosing: null, definition: true },
    ...Array.from({ length: n }, (_, i) => ({
      path: i % 2 ? "src/main.rs" : "src/reader.rs",
      line: 10 + i,
      text: `    let n = parse_line("${i}");`,
      enclosing: { name: i % 2 ? "main" : "read_all", line: 6 },
      definition: false,
    })),
  ],
  truncated: n > 200,
});

describe("tr_text_match_fallback", () => {
  it("a Rust symbol gives git grep rows with the enclosing fn, labelled text match", async () => {
    h.handlers.trace_grep = () => rustHits();
    render(
      <TracePane root="/r" target={{ name: "parse_line", path: "src/reader.rs", line: 1, column: 8 }}
        changed={new Set()} onOpen={vi.fn()} onClose={vi.fn()} />,
    );
    await screen.findByText("read_all()");
    expect(screen.getByText("main()")).toBeTruthy();
    expect(screen.getAllByText("text match")).toHaveLength(1 + 2); // the precision label, and each row
    expect(screen.getByText("src/reader.rs:1")).toBeTruthy(); // the definition
    expect(vi.mocked(invoke).mock.calls.filter(([c]) => c === "trace_grep")[0][1]).toEqual({ root: "/r", name: "parse_line" });
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "trace_sources")).toBe(false);
  });

  it("a Python symbol's Calls come from trace_calls_text, also labelled text match", async () => {
    h.handlers.trace_grep = () => ({
      hits: [{ path: "tools/load.py", line: 4, text: "def load(path):", enclosing: null, definition: true }],
      truncated: false,
    });
    h.handlers.trace_calls_text = ({ path, line }) => {
      expect([path, line]).toEqual(["tools/load.py", 4]);
      return { calls: [{ name: "read_rows", line: 5, text: "    rows = read_rows(path)" }], truncated: false };
    };
    render(
      <TracePane root="/r" target={{ name: "load", path: "tools/load.py", line: 4, column: 5 }}
        changed={new Set()} onOpen={vi.fn()} onClose={vi.fn()} />,
    );
    await screen.findByText("No callers found.");
    fireEvent.click(screen.getByRole("button", { name: "Calls" }));
    await screen.findByText("read_rows()");
    expect(screen.getAllByText("text match")).toHaveLength(2);
  });
});

describe("tr_limits", () => {
  it("over 200 results in a level shows the first 200 and a notice", async () => {
    h.handlers.trace_grep = () => rustHits(250);
    render(
      <TracePane root="/r" target={{ name: "parse_line", path: "src/reader.rs", line: 1, column: 8 }}
        changed={new Set()} onOpen={vi.fn()} onClose={vi.fn()} />,
    );
    await screen.findByText("Showing the first 200 results.");
    expect(rows()).toHaveLength(200);
    expect(screen.getByText("Callers · 200")).toBeTruthy();
  });
});

describe("tr_changed_marker", () => {
  it("a caller in a file the Changes panel lists carries the marker", async () => {
    render(<TracePane root={ROOT} target={VIEWER_KIND()} changed={new Set(["src/lib/openFile.js"])} onOpen={vi.fn()} onClose={vi.fn()} />);
    await screen.findByText("openFile()");
    const marked = rows().filter((r) => r?.includes("changed"));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toContain("src/lib/openFile.js:3");
  });

  it("in the source tab, the pane asks changes_status and maps the repository's paths to its root", async () => {
    h.handlers.changes_status = ({ dir }) => {
      expect(dir).toBe("/mono/repo");
      return { root: "/mono", name: "mono", branch: "main", files: [{ path: "repo/src/components/BinaryView.tsx" }, { path: "other/x.ts" }] };
    };
    render(<TracePane root="/mono/repo" target={VIEWER_KIND()} onOpen={vi.fn()} onClose={vi.fn()} />);
    await screen.findByText("BinaryView()");
    await waitFor(() => expect(rows().filter((r) => r?.includes("changed"))).toHaveLength(1));
    expect(rows().find((r) => r?.includes("changed"))).toContain("src/components/BinaryView.tsx:3");
  });
});

/** The modified side of a diff editor, as far as the Trace action uses one. */
function fakeCodeEditor(line: string, column: number) {
  const actions: { id: string; label: string; keybindings?: number[]; contextMenuGroupId?: string; run: () => void }[] = [];
  return {
    actions,
    getSelection: () => ({ startLineNumber: 3, startColumn: column, endLineNumber: 3, endColumn: column, isEmpty: () => true }),
    getPosition: () => ({ lineNumber: 3, column }),
    getModel: () => ({
      getValueInRange: () => "",
      getWordAtPosition: () => {
        const m = /[A-Za-z_$][\w$]*/g;
        for (let x = m.exec(line); x; x = m.exec(line)) {
          if (column >= x.index + 1 && column <= x.index + x[0].length + 1) return { word: x[0], startColumn: x.index + 1, endColumn: x.index + x[0].length + 1 };
        }
        return null;
      },
    }),
    addAction(a: (typeof actions)[number]) { actions.push(a); },
  };
}

describe("tr_entry_points (the Changes panel)", () => {
  it("Trace on a word in the diff opens the pane under the diff for that symbol; a row opens its line", async () => {
    h.handlers = {
      changes_status: () => ({ root: ROOT, name: "repo", branch: "main", files: [
        { path: "src/components/BinaryView.tsx", oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 1000 },
      ] }),
      changes_ignored: () => [],
      changes_diff: () => ({ original: "", modified: "x", binary: false, truncated: false, lines: 1 }),
      watch_directory: () => 1,
      unwatch_directory: () => null,
    };
    const { container } = render(<ChangesPanel cwd={ROOT} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByTitle("src/components/BinaryView.tsx"));
    await screen.findByTestId("diff-editor");
    await waitFor(() => expect(h.diffMounts.length).toBeGreaterThan(0));

    const modified = fakeCodeEditor("  const kind = viewerKind(path);", 20);
    const diffEditor = { getOriginalEditor: () => ({ getValue: () => "" }), getModifiedEditor: () => ({ ...modified, getValue: () => "x" }) };
    const monaco = { KeyMod: { Alt: 512, Shift: 1024, CtrlCmd: 2048 }, KeyCode: { KeyH: 38 } };
    act(() => h.diffMounts[h.diffMounts.length - 1](diffEditor, monaco));
    const action = modified.actions[0];
    expect(action.label).toBe("Trace");
    expect(action.keybindings).toEqual([512 | 1024 | 38]);
    expect(action.contextMenuGroupId).toBe("navigation");

    act(() => action.run());
    const pane = await screen.findByRole("region", { name: "Trace" });
    // Under the diff, in .cv-body.
    expect(pane.parentElement?.classList.contains("cv-body")).toBe(true);
    expect(container.querySelector(".cv-diff")?.compareDocumentPosition(pane)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(pane).getByText("viewerKind", { selector: "code" })).toBeTruthy();
    await within(pane).findByText("BinaryView()");
    // BinaryView.tsx is in the Changes list: marked.
    expect(within(pane).getByText("changed")).toBeTruthy();

    fireEvent.click(within(pane).getByText("openFile()"));
    expect(openFileFromTerminal).toHaveBeenCalledWith(`${ROOT}/src/lib/openFile.js`, { line: 3 });

    fireEvent.click(within(pane).getByLabelText("Close Trace"));
    expect(screen.queryByRole("region", { name: "Trace" })).toBeNull();
  });
});
