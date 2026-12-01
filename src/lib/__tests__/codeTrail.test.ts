import { describe, it, expect, vi } from "vitest";
import { marksToDecorations, keepRanges, hiddenAreas, NO_MARKS, type Marks } from "../codeTrail";
import { setHiddenAreas } from "../monacoHidden";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const marks = (m: Partial<Marks>): Marks => ({ ...NO_MARKS, ...m });

describe("ct_marks_to_decorations", () => {
  it("marks become green added, yellow changed and red removed gutter marks", () => {
    const decs = marksToDecorations(marks({ added: [[3, 4]], changed: [[7, 7]], removedAfter: [9] }), 10);
    expect(decs).toEqual([
      { range: { startLineNumber: 3, startColumn: 1, endLineNumber: 4, endColumn: 1 }, options: { isWholeLine: true, linesDecorationsClassName: "ct-mark ct-mark-added" } },
      { range: { startLineNumber: 7, startColumn: 1, endLineNumber: 7, endColumn: 1 }, options: { isWholeLine: true, linesDecorationsClassName: "ct-mark ct-mark-changed" } },
      { range: { startLineNumber: 9, startColumn: 1, endLineNumber: 9, endColumn: 1 }, options: { isWholeLine: true, linesDecorationsClassName: "ct-mark ct-mark-removed" } },
    ]);
  });

  it("a removal before the first line ticks the top of line 1", () => {
    const [d] = marksToDecorations(marks({ removedAfter: [0] }), 5);
    expect(d.range.startLineNumber).toBe(1);
    expect(d.options.linesDecorationsClassName).toBe("ct-mark ct-mark-removed-above");
  });

  it("ranges past the end are clamped to the file", () => {
    const [d] = marksToDecorations(marks({ added: [[4, 9]] }), 5);
    expect([d.range.startLineNumber, d.range.endLineNumber]).toEqual([4, 5]);
  });

  it("a deleted file is all removed", () => {
    const decs = marksToDecorations(marks({ deleted: true, added: [[1, 2]] }), 6);
    expect(decs).toEqual([
      { range: { startLineNumber: 1, startColumn: 1, endLineNumber: 6, endColumn: 1 }, options: { isWholeLine: true, linesDecorationsClassName: "ct-mark ct-mark-removed-line", className: "ct-line-removed" } },
    ]);
  });

  it("no marks, no decorations", () => {
    expect(marksToDecorations(NO_MARKS, 10)).toEqual([]);
  });
});

describe("ct_fold_ranges", () => {
  it("Changes only keeps changed lines ± 1 and hides the rest", () => {
    const keep = keepRanges(marks({ added: [[3, 4]], changed: [[7, 7]], removedAfter: [12] }), 20);
    // 2-5 and 6-8 touch, so they merge; the removal after 12 keeps 12 and 13.
    expect(keep).toEqual([[2, 8], [12, 13]]);
    expect(hiddenAreas(keep, 20)).toEqual([
      { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
      { startLineNumber: 9, startColumn: 1, endLineNumber: 11, endColumn: 1 },
      { startLineNumber: 14, startColumn: 1, endLineNumber: 20, endColumn: 1 },
    ]);
  });

  it("context is clamped to the file", () => {
    expect(keepRanges(marks({ changed: [[1, 1]], added: [[10, 10]] }), 10)).toEqual([[1, 2], [9, 10]]);
    expect(keepRanges(marks({ removedAfter: [0] }), 10)).toEqual([[1, 1]]);
  });

  it("File hides nothing", () => {
    expect(hiddenAreas(null, 20)).toEqual([]);
  });

  it("nothing changed, or a deleted file: nothing is hidden", () => {
    expect(keepRanges(NO_MARKS, 20)).toBeNull();
    expect(keepRanges(marks({ deleted: true }), 20)).toBeNull();
    expect(hiddenAreas(keepRanges(NO_MARKS, 20), 20)).toEqual([]);
  });

  it("the wrapper calls setHiddenAreas, and is a no-op when it is missing", () => {
    const set = vi.fn();
    const areas = hiddenAreas([[2, 3]], 5);
    expect(setHiddenAreas({ setHiddenAreas: set }, areas)).toBe(true);
    expect(set).toHaveBeenCalledWith(areas);
    expect(setHiddenAreas({}, areas)).toBe(false);
    expect(setHiddenAreas(null, areas)).toBe(false);
    expect(() => setHiddenAreas({ setHiddenAreas: () => { throw new Error("gone"); } }, areas)).not.toThrow();
  });
});

// Story CT2: Open path's parser (op_resolve_order is in
// src/components/codetrail/__tests__/CodeTrailOpenPath.test.tsx).
import { parseOpenPath, tailMatches } from "../codeTrail";

describe("op_parse", () => {
  it("op_parse: path, path:line, path:line:col and stack-trace shapes", () => {
    expect(parseOpenPath("git.rs:15")).toEqual({ path: "git.rs", line: 15, col: null });
    expect(parseOpenPath("at src/lib/git.ts:4:9")).toEqual({ path: "src/lib/git.ts", line: 4, col: 9 });
    expect(parseOpenPath("(apps/api/src/x.ts:10)")).toEqual({ path: "apps/api/src/x.ts", line: 10, col: null });
    expect(parseOpenPath("C:\\x\\y.ts:3")).toEqual({ path: "C:\\x\\y.ts", line: 3, col: null });
    expect(parseOpenPath("  src/main.rs  ")).toEqual({ path: "src/main.rs", line: null, col: null });
    expect(parseOpenPath("/abs/a.ts:7:1")).toEqual({ path: "/abs/a.ts", line: 7, col: 1 });
  });

  it("op_parse: nothing to open is null; a line of 0 is no line", () => {
    expect(parseOpenPath("")).toBeNull();
    expect(parseOpenPath("   ")).toBeNull();
    expect(parseOpenPath("at ")).toBeNull();
    expect(parseOpenPath("()")).toBeNull();
    expect(parseOpenPath("a.ts:0")).toEqual({ path: "a.ts", line: null, col: null });
  });

  it("op_parse: the suffix match keeps the files sharing the longest tail of folders with the path", () => {
    const files = ["src/lib/git.rs", "tools/git.rs", "apps/api/src/x.ts", "src/x.ts", "README.md"];
    expect(tailMatches("git.rs", files)).toEqual(["src/lib/git.rs", "tools/git.rs"]);
    expect(tailMatches("lib/git.rs", files)).toEqual(["src/lib/git.rs"]);
    // A path from another checkout: the longest file it ends with wins.
    expect(tailMatches("/ci/build/apps/api/src/x.ts", files)).toEqual(["apps/api/src/x.ts"]);
    // Only whole names match: "it.rs" is not "git.rs".
    expect(tailMatches("it.rs", files)).toEqual([]);
    expect(tailMatches("C:\\w\\src\\lib\\git.rs", files)).toEqual(["src/lib/git.rs"]);
  });
});
