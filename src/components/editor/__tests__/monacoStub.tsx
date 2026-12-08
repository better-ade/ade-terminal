/**
 * A stand-in for `@monaco-editor/react` that behaves like 4.7.0 where it
 * matters: a changed `value` prop is applied by the Editor itself, in its own
 * effect (which runs before the parent's), with `setValue`, and `setValue`
 * puts the cursor on line 1 and the scroll at the top. A test that passes
 * against this stub therefore cannot rely on the parent's effect winning.
 *
 * Use it from a test file with:
 *   vi.mock("@monaco-editor/react", () => import("<path>/monacoStub"));
 * and set `stub.asyncMount = true` to call onMount on a later tick, as the
 * real editor does after Monaco loads.
 *
 * The editor mounts in an effect, after its element is in the page, so
 * `findByTestId("monaco-stub")` can return before `stub.editors` has it
 * (React flushes the effect on a later task, and in a loaded run the test
 * goes first). A test that uses the editor next awaits `findMountedEditor()`.
 */
import { useEffect, useRef } from "react";
import { expect } from "vitest";
import { screen, waitFor } from "@testing-library/react";

type Position = { lineNumber: number; column: number };
type LineRange = { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
type Listener = (e: unknown) => void;
type ViewState = { scrollTop: number; position: Position };

export interface FakeEditor {
  value: string;
  scrollTop: number;
  position: Position;
  /** Every method call in order, by name. */
  calls: string[];
  getValue(): string;
  setValue(v: string): void;
  saveViewState(): ViewState;
  restoreViewState(vs: ViewState): void;
  getPosition(): Position;
  setPosition(p: Position): void;
  revealLineInCenter(line: number): void;
  layout(): void;
  getModel(): {
    getLineCount(): number;
    getLineContent(n: number): string;
    getWordAtPosition(p: Position): { word: string; startColumn: number; endColumn: number } | null;
  };
  setScrollTop(n: number): void;
  getScrollTop(): number;
  focus(): void;
  addAction(a: unknown): void;
  /** Counts, for assertions that read better than filtering `calls`. */
  focusCount: number;
  actions: unknown[];
  /** Arguments of every setPosition and revealLineInCenter call. */
  positions: Position[];
  revealed: number[];
  /**
   * Story CT3: what the Code trail's links use. None of these is logged in
   * `calls`. `visible` is what getVisibleRanges reports (default: every
   * line); `fire` calls the listeners of an `on…` event; `decorationSets`
   * holds each collection's current decorations; `disposedContributions` the
   * ids whose contribution was disposed.
   */
  visible: LineRange[] | null;
  listeners: Record<string, Listener[]>;
  fire(event: string, e?: unknown): void;
  getVisibleRanges(): LineRange[];
  onMouseDown(l: Listener): { dispose(): void };
  onMouseMove(l: Listener): { dispose(): void };
  onMouseLeave(l: Listener): { dispose(): void };
  onKeyUp(l: Listener): { dispose(): void };
  onDidScrollChange(l: Listener): { dispose(): void };
  createDecorationsCollection(d?: unknown[]): { set(d: unknown[]): void; clear(): void };
  decorationSets: unknown[][];
  getContribution(id: string): { dispose(): void } | null;
  disposedContributions: string[];
  /**
   * Story CT10: what the line comments use. Lines are `LINE_HEIGHT` (19 px)
   * tall; `zones` holds the view zones added and not removed, by id.
   */
  onDidChangeCursorSelection(l: Listener): { dispose(): void };
  getTopForLineNumber(n: number): number;
  getBottomForLineNumber(n: number): number;
  getLayoutInfo(): { contentLeft: number };
  changeViewZones(cb: (acc: {
    addZone(z: { afterLineNumber: number; heightInPx?: number; domNode: HTMLElement }): string;
    removeZone(id: string): void;
  }) => void): void;
  zones: Map<string, { afterLineNumber: number; heightInPx?: number }>;
}

export const LINE_HEIGHT = 19;

/** Story CT10: a Monaco cursor-selection event over lines `from` to `to` (an empty one when no `to`). */
export function selectionOf(from: number, to?: number) {
  const empty = to === undefined;
  return {
    selection: {
      startLineNumber: from, startColumn: 1,
      endLineNumber: empty ? from : to, endColumn: empty ? 1 : 5,
    },
  };
}

/** A Monaco editor mouse event at a line and column, as the links read it. */
export function mouseAt(lineNumber: number, column: number, keys: { metaKey?: boolean; ctrlKey?: boolean } = {}) {
  return {
    target: { position: { lineNumber, column } },
    event: { metaKey: !!keys.metaKey, ctrlKey: !!keys.ctrlKey, leftButton: true, preventDefault() {}, stopPropagation() {} },
  };
}

export function makeFakeEditor(initial: string): FakeEditor {
  let zoneIds = 0;
  const ed: FakeEditor = {
    value: initial,
    scrollTop: 0,
    position: { lineNumber: 1, column: 1 },
    calls: [],
    focusCount: 0,
    actions: [],
    positions: [],
    revealed: [],
    getValue() { return ed.value; },
    setValue(v) {
      ed.calls.push("setValue");
      ed.value = v;
      // What the real setValue does to the view.
      ed.scrollTop = 0;
      ed.position = { lineNumber: 1, column: 1 };
    },
    saveViewState() {
      ed.calls.push("saveViewState");
      return { scrollTop: ed.scrollTop, position: { ...ed.position } };
    },
    restoreViewState(vs) {
      ed.calls.push("restoreViewState");
      ed.scrollTop = vs.scrollTop;
      ed.position = { ...vs.position };
    },
    getPosition() { return { ...ed.position }; },
    setPosition(p) { ed.calls.push("setPosition"); ed.positions.push({ ...p }); ed.position = { ...p }; },
    revealLineInCenter(line) { ed.calls.push("revealLineInCenter"); ed.revealed.push(line); },
    layout() { ed.calls.push("layout"); },
    getModel() {
      const line = (n: number) => ed.value.split("\n")[n - 1] ?? "";
      return {
        getLineCount: () => ed.value.split("\n").length,
        getLineContent: line,
        getWordAtPosition: ({ lineNumber, column }) => {
          for (const m of line(lineNumber).matchAll(/[A-Za-z_$][\w$]*/g)) {
            const start = m.index + 1;
            if (column >= start && column <= start + m[0].length) return { word: m[0], startColumn: start, endColumn: start + m[0].length };
          }
          return null;
        },
      };
    },
    setScrollTop(n) { ed.scrollTop = n; },
    getScrollTop() { return ed.scrollTop; },
    focus() { ed.calls.push("focus"); ed.focusCount += 1; },
    addAction(a) { ed.calls.push("addAction"); ed.actions.push(a); },
    visible: null,
    listeners: {},
    fire(event, e) { for (const l of [...(ed.listeners[event] ?? [])]) l(e); },
    getVisibleRanges() {
      return ed.visible ?? [{ startLineNumber: 1, startColumn: 1, endLineNumber: ed.value.split("\n").length, endColumn: 1 }];
    },
    onMouseDown: (l) => listen("onMouseDown", l),
    onMouseMove: (l) => listen("onMouseMove", l),
    onMouseLeave: (l) => listen("onMouseLeave", l),
    onKeyUp: (l) => listen("onKeyUp", l),
    onDidScrollChange: (l) => listen("onDidScrollChange", l),
    decorationSets: [],
    createDecorationsCollection(d = []) {
      const i = ed.decorationSets.push([...d]) - 1;
      return { set: (n: unknown[]) => { ed.decorationSets[i] = [...n]; }, clear: () => { ed.decorationSets[i] = []; } };
    },
    disposedContributions: [],
    getContribution(id) { return { dispose: () => { ed.disposedContributions.push(id); } }; },
    onDidChangeCursorSelection: (l) => listen("onDidChangeCursorSelection", l),
    getTopForLineNumber: (n) => (n - 1) * LINE_HEIGHT,
    getBottomForLineNumber: (n) => n * LINE_HEIGHT,
    getLayoutInfo: () => ({ contentLeft: 40 }),
    zones: new Map(),
    changeViewZones(cb) {
      cb({
        addZone: (z) => { const id = `z${++zoneIds}`; ed.zones.set(id, { afterLineNumber: z.afterLineNumber, heightInPx: z.heightInPx }); return id; },
        removeZone: (id) => { ed.zones.delete(id); },
      });
    },
  };
  function listen(event: string, l: Listener) {
    (ed.listeners[event] ??= []).push(l);
    return { dispose: () => { ed.listeners[event] = (ed.listeners[event] ?? []).filter((x) => x !== l); } };
  }
  return ed;
}

/**
 * Story CT16: a diff editor, its two sides fake editors. HEAD's side is
 * `original` (the left, side by side), the working copy's `modified`.
 */
export interface FakeDiffEditor {
  original: FakeEditor;
  modified: FakeEditor;
  getOriginalEditor(): FakeEditor;
  getModifiedEditor(): FakeEditor;
  getLineChanges(): null;
  onDidUpdateDiff(l: Listener): { dispose(): void };
}

function makeFakeDiffEditor(original: string, modified: string): FakeDiffEditor {
  const d: FakeDiffEditor = {
    original: makeFakeEditor(original),
    modified: makeFakeEditor(modified),
    getOriginalEditor: () => d.original,
    getModifiedEditor: () => d.modified,
    getLineChanges: () => null,
    onDidUpdateDiff: () => ({ dispose() {} }),
  };
  return d;
}

export const stub: {
  /** Props of every render, in order. */
  renders: Record<string, unknown>[];
  /** Fake editors, one per mounted Editor, in mount order. */
  editors: FakeEditor[];
  /** Story CT16: the same for DiffEditor. */
  diffRenders: Record<string, unknown>[];
  diffEditors: FakeDiffEditor[];
  asyncMount: boolean;
  reset(): void;
} = {
  renders: [],
  editors: [],
  diffRenders: [],
  diffEditors: [],
  asyncMount: false,
  reset() {
    stub.renders = [];
    stub.editors = [];
    stub.diffRenders = [];
    stub.diffEditors = [];
    stub.asyncMount = false;
  },
};

const fakeMonaco = { KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 }, KeyCode: { KeyS: 49, KeyH: 38 } };

export default function Editor(props: Record<string, unknown>) {
  stub.renders.push({ ...props });
  const editorRef = useRef<FakeEditor | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const elRef = useRef<HTMLDivElement | null>(null);

  // Mount: the model starts from `value`, else `defaultValue`.
  useEffect(() => {
    let cancelled = false;
    const mount = () => {
      if (cancelled) return;
      const p = propsRef.current;
      const start = (p.value as string | undefined) ?? (p.defaultValue as string | undefined) ?? "";
      const ed = makeFakeEditor(start);
      editorRef.current = ed;
      stub.editors.push(ed);
      if (elRef.current) elRef.current.dataset.mounted = "true";
      (p.onMount as ((e: FakeEditor, m: typeof fakeMonaco) => void) | undefined)?.(ed, fakeMonaco);
    };
    if (stub.asyncMount) setTimeout(mount, 0);
    else mount();
    return () => { cancelled = true; };
  }, []);

  // The library's own value effect: setValue when read-only, which resets
  // the view, before any parent effect gets a say.
  const value = props.value as string | undefined;
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || value === undefined) return;
    if (value !== ed.getValue()) ed.setValue(value);
  }, [value]);

  return <div ref={elRef} data-testid="monaco-stub" data-language={String(props.language ?? "")} />;
}

/**
 * Story CT16: the diff editor. Uncontrolled here: its sides start from the
 * first `original` and `modified` (ChangesDiff applies later ones itself).
 * The element says the language and whether it renders side by side.
 */
export function DiffEditor(props: Record<string, unknown>) {
  stub.diffRenders.push({ ...props });
  const propsRef = useRef(props);
  propsRef.current = props;
  const elRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const mount = () => {
      if (cancelled) return;
      const p = propsRef.current;
      const ed = makeFakeDiffEditor(String(p.original ?? ""), String(p.modified ?? ""));
      stub.diffEditors.push(ed);
      if (elRef.current) elRef.current.dataset.mounted = "true";
      (p.onMount as ((e: FakeDiffEditor, m: typeof fakeMonaco) => void) | undefined)?.(ed, fakeMonaco);
    };
    if (stub.asyncMount) setTimeout(mount, 0);
    else mount();
    return () => { cancelled = true; };
  }, []);

  const options = (props.options ?? {}) as { renderSideBySide?: boolean };
  return (
    <div
      ref={elRef}
      data-testid="monaco-diff-stub"
      data-language={String(props.language ?? "")}
      data-side-by-side={String(options.renderSideBySide !== false)}
    />
  );
}

/** The editor element, once every editor in the page has mounted. */
export async function findMountedEditor(): Promise<HTMLElement> {
  // CI runners can take over a second to mount the lazy editor; the default 1 s wait flaked (ct8_maximize).
  const el = await screen.findByTestId("monaco-stub", {}, { timeout: 5000 });
  await waitFor(() => {
    for (const e of screen.getAllByTestId("monaco-stub")) expect(e.dataset.mounted).toBe("true");
  }, { timeout: 5000 });
  return el;
}
