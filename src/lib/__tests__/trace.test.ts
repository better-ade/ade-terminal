import { describe, it, expect, vi } from "vitest";
import { createTsSource, formatTrail, type TraceRow } from "../trace";
import { addTraceAction, symbolAt, TRACE_ACTION_ID } from "../traceAction";
import { FIXTURE, ROOT, at, tsProject } from "./traceFixture";

/**
 * Story CV2: tracing in Monaco's TypeScript worker. Each describe is one
 * acceptance criterion, named as the story names it; the pane's half is in
 * `components/trace/__tests__/TracePane.test.tsx`, the Rust half in
 * `src-tauri/src/trace.rs`.
 */

const source = () => createTsSource(tsProject(FIXTURE), ROOT);
const target = (path: string, needle: string, nth = 0) => {
  const { line, column } = at(path, needle, nth);
  return { name: needle, path, line, column };
};
const brief = (rows: TraceRow[]) => rows.map((r) => `${r.label} ${r.path}:${r.line}`);

describe("tr_ts_callers", () => {
  it("a function called from two files gives two caller rows, each naming its enclosing function and line", async () => {
    const level = await source().callers(target("src/lib/viewerKind.ts", "viewerKind", 0));
    expect(brief(level.rows)).toEqual([
      "BinaryView() src/components/BinaryView.tsx:3",
      "openFile() src/lib/openFile.js:3",
    ]);
    expect(level.truncated).toBe(false);
    expect(level.rows[0].text).toBe("const kind = viewerKind(path);");
    expect(level.rows.every((r) => !r.textMatch)).toBe(true);
    // ▸ follows the enclosing function: its name, where it is defined.
    expect(level.rows[0].next).toEqual({ name: "BinaryView", path: "src/components/BinaryView.tsx", line: 2, column: 17 });
  });

  it("works from a call site too, and a method or a top-level use names its own place", async () => {
    const fromCall = await source().callers(target("src/components/BinaryView.tsx", "viewerKind", 2));
    expect(brief(fromCall.rows)).toEqual(["BinaryView() src/components/BinaryView.tsx:3", "openFile() src/lib/openFile.js:3"]);
    const plain = await source().callers(target("src/lib/viewerKind.ts", "plain", 1));
    expect(brief(plain.rows)).toEqual(["viewerKind() src/lib/viewerKind.ts:4", "add() src/lib/viewerKind.ts:15"]);
    const registry = await source().callers(target("src/lib/viewerKind.ts", "Registry"));
    expect(brief(registry.rows)).toEqual(["registry src/App.tsx:3"]);
  });
});

describe("tr_ts_definition", () => {
  it("a variable, an object property and a class each resolve to their definition line", async () => {
    const s = source();
    const variable = await s.definition(target("src/components/BinaryView.tsx", "kind", 1));
    expect(variable && `${variable.path}:${variable.line}`).toBe("src/components/BinaryView.tsx:3");
    const property = await s.definition(target("src/components/BinaryView.tsx", "limit"));
    expect(property && `${property.path}:${property.line}`).toBe("src/lib/viewerKind.ts:2");
    expect(property?.text).toBe("export const defaults = { strict: false, limit: 3 };");
    const cls = await s.definition(target("src/App.tsx", "Registry", 1));
    expect(cls && `${cls.path}:${cls.line}`).toBe("src/lib/viewerKind.ts:12");
    expect(cls?.label).toBe("Registry");
  });
});

describe("tr_calls_tab", () => {
  it("lists the functions the highlighted function calls, each one followable", async () => {
    const s = source();
    const calls = await s.calls(target("src/lib/viewerKind.ts", "viewerKind"));
    // endsWith is the standard library's, not the repository's: left out.
    expect(brief(calls.rows)).toEqual(["isPdf() src/lib/viewerKind.ts:6", "plain() src/lib/viewerKind.ts:9"]);
    expect(calls.rows[0].next).toEqual({ name: "isPdf", path: "src/lib/viewerKind.ts", line: 6, column: 10 });
    // From a call site, and through JSX and a method.
    const app = await s.calls(target("src/App.tsx", "EditorTab", 2));
    expect(brief(app.rows)).toEqual(["BinaryView() src/components/BinaryView.tsx:2"]);
    const root = await s.calls(target("src/App.tsx", "App"));
    expect(brief(root.rows)).toEqual(["add() src/lib/viewerKind.ts:14", "EditorTab() src/components/EditorTab.tsx:2"]);
  });
});

describe("tr_limits (the TypeScript source)", () => {
  it("over 200 callers gives the first 200 and truncated; generated folders are never rows", async () => {
    const many = Array.from({ length: 250 }, (_, i) => `  helper(${i});`).join("\n");
    const files = {
      "src/helper.ts": "export function helper(n: number) {\n  return n;\n}\n",
      "src/many.ts": `import { helper } from "./helper";\nexport function many() {\n${many}\n}\n`,
      "node_modules/pkg/index.ts": 'import { helper } from "../../src/helper";\nexport const x = helper(1);\n',
      "web/dist/out.js": 'import { helper } from "../../src/helper";\nhelper(2);\n',
    };
    const s = createTsSource(tsProject(files), ROOT);
    const level = await s.callers({ name: "helper", path: "src/helper.ts", line: 1, column: 17 });
    expect(level.rows).toHaveLength(200);
    expect(level.truncated).toBe(true);
    expect(level.rows.every((r) => r.path === "src/many.ts")).toBe(true);
    // Nothing is traced from inside a generated folder either.
    expect((await s.callers({ name: "x", path: "node_modules/pkg/index.ts", line: 2, column: 14 })).rows).toEqual([]);
  });
});

describe("tr_follow_up (the trail's text)", () => {
  it("reads as the path followed", () => {
    expect(formatTrail(["viewerKind", "BinaryView", "EditorTab"], "callers")).toBe("viewerKind ← BinaryView ← EditorTab");
    expect(formatTrail(["App", "EditorTab"], "calls")).toBe("App → EditorTab");
  });
});

/** A Monaco editor, as far as the Trace action uses one. */
function fakeEditor(text: string, sel: { start: [number, number]; end: [number, number] }) {
  const lines = text.split("\n");
  const actions: { id: string; label: string; keybindings?: number[]; contextMenuGroupId?: string; run: () => void }[] = [];
  const word = (line: number, column: number) => {
    const s = lines[line - 1];
    const re = /[A-Za-z_$][\w$]*/g;
    for (let m = re.exec(s); m; m = re.exec(s)) {
      if (column >= m.index + 1 && column <= m.index + m[0].length + 1) return { word: m[0], startColumn: m.index + 1, endColumn: m.index + m[0].length + 1 };
    }
    return null;
  };
  const selection = {
    startLineNumber: sel.start[0], startColumn: sel.start[1], endLineNumber: sel.end[0], endColumn: sel.end[1],
    isEmpty: () => sel.start[0] === sel.end[0] && sel.start[1] === sel.end[1],
  };
  return {
    actions,
    getSelection: () => selection,
    getPosition: () => ({ lineNumber: sel.end[0], column: sel.end[1] }),
    getModel: () => ({
      getValueInRange: (r: typeof selection) =>
        r.startLineNumber === r.endLineNumber ? lines[r.startLineNumber - 1].slice(r.startColumn - 1, r.endColumn - 1) : "multi\nline",
      getWordAtPosition: (p: { lineNumber: number; column: number }) => word(p.lineNumber, p.column),
    }),
    addAction(a: (typeof actions)[number]) { actions.push(a); return { dispose: () => {} }; },
  };
}
const MONACO = { KeyMod: { Alt: 512, Shift: 1024, CtrlCmd: 2048 }, KeyCode: { KeyH: 38 } };

describe("tr_entry_points (the editor action)", () => {
  it("a selection plus ⌥⇧H, the context menu's Trace, and the cursor on a word all trace that symbol", () => {
    const text = "const kind = viewerKind(path);";
    const onTrace = vi.fn();

    // A selection, run by its keybinding: ⌥⇧H.
    const selected = fakeEditor(text, { start: [1, 14], end: [1, 24] });
    addTraceAction(selected, MONACO, onTrace);
    const action = selected.actions[0];
    expect(action.id).toBe(TRACE_ACTION_ID);
    expect(action.keybindings).toEqual([512 | 1024 | 38]);
    action.run();
    expect(onTrace).toHaveBeenLastCalledWith({ name: "viewerKind", line: 1, column: 14 });

    // The context menu: the same action, labelled Trace, in the menu.
    expect(action.label).toBe("Trace");
    expect(action.contextMenuGroupId).toBe("navigation");

    // The cursor on a word, nothing selected.
    const cursor = fakeEditor(text, { start: [1, 28], end: [1, 28] });
    addTraceAction(cursor, MONACO, onTrace);
    cursor.actions[0].run();
    expect(onTrace).toHaveBeenLastCalledWith({ name: "path", line: 1, column: 25 });

    // A selection that isn't a name is traced by the word it starts on; a blank spot traces nothing.
    expect(symbolAt(fakeEditor(text, { start: [1, 14], end: [1, 30] }))).toEqual({ name: "viewerKind", line: 1, column: 14 });
    expect(symbolAt(fakeEditor(text + "   ;", { start: [1, 32], end: [1, 32] }))).toBeNull();
  });
});
