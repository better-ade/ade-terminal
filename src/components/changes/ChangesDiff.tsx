import { useEffect, useRef } from "react";
import { DiffEditor, type DiffOnMount } from "@monaco-editor/react";
import type { editor as monacoEditor } from "monaco-editor";
import "../editor/monacoSetup";
import { detectLanguage } from "../editor/MonacoWrapper";
import { addTraceAction, type PickedSymbol } from "../../lib/traceAction";
import { revealTarget, type DiffReveal } from "../../lib/changes";

/**
 * One file's diff against HEAD in Monaco's read-only diff editor (story CV1).
 * Loaded with React.lazy from ChangesPanel, so Monaco stays out of the startup
 * graph. Mount it with `key={path}`: a new file is a new editor.
 *
 * Uncontrolled, like MonacoWrapper's read-only mode: the editor starts from
 * the first `original`/`modified`, and a later pair is applied here with the
 * view state kept around it, because the library's own update is a
 * `setValue` that jumps to the top.
 */
interface ChangesDiffProps {
  path: string;
  original: string;
  modified: string;
  sideBySide: boolean;
  /** Story CV2: ⌥⇧H or the context menu's Trace on the modified side. */
  onTrace?: (symbol: PickedSymbol) => void;
  /** Story CV3: a search match to scroll to and select. */
  reveal?: DiffReveal | null;
}

type Sides = { original: string; modified: string };

function apply(ed: monacoEditor.IStandaloneDiffEditor, next: Sides) {
  const left = ed.getOriginalEditor();
  const right = ed.getModifiedEditor();
  if (left.getValue() === next.original && right.getValue() === next.modified) return;
  const view = right.saveViewState();
  if (left.getValue() !== next.original) left.setValue(next.original);
  if (right.getValue() !== next.modified) right.setValue(next.modified);
  if (view) right.restoreViewState(view);
}

/**
 * Scrolls to a search match and selects it. Inline, a removed line has no
 * editor of its own (it sits in a zone under a modified line), so that line
 * is scrolled to instead; it waits for the first diff to know where.
 */
function showMatch(ed: monacoEditor.IStandaloneDiffEditor, r: DiffReveal, sideBySide: boolean) {
  const changes = ed.getLineChanges();
  if (r.side === "-" && !sideBySide && !changes) {
    const once = ed.onDidUpdateDiff(() => { once.dispose(); showMatch(ed, r, sideBySide); });
    return;
  }
  const at = revealTarget(changes, r.side, r.line, sideBySide);
  const target = at.editor === "original" ? ed.getOriginalEditor() : ed.getModifiedEditor();
  target.revealLineInCenter(at.line);
  // The match's own line is on screen: select it. (Not for an inline removed line.)
  if (at.editor === (r.side === "+" ? "modified" : "original")) {
    target.setSelection({ startLineNumber: r.line, startColumn: r.column, endLineNumber: r.line, endColumn: r.endColumn });
  }
}

export default function ChangesDiff({ path, original, modified, sideBySide, onTrace, reveal }: ChangesDiffProps) {
  const editorRef = useRef<monacoEditor.IStandaloneDiffEditor | null>(null);
  const initial = useRef<Sides>({ original, modified }).current;
  const latest = useRef<Sides>({ original, modified });
  latest.current = { original, modified };
  const traceRef = useRef(onTrace);
  traceRef.current = onTrace;
  const revealRef = useRef({ reveal, sideBySide });
  revealRef.current = { reveal, sideBySide };

  const onMount: DiffOnMount = (ed, monaco) => {
    editorRef.current = ed;
    addTraceAction(ed.getModifiedEditor(), monaco, (s) => traceRef.current?.(s));
    // Monaco mounts late: a refresh that landed meanwhile is applied now.
    apply(ed, latest.current);
    const r = revealRef.current;
    if (r.reveal) showMatch(ed, r.reveal, r.sideBySide);
  };

  useEffect(() => {
    if (editorRef.current) apply(editorRef.current, { original, modified });
  }, [original, modified]);

  useEffect(() => {
    if (editorRef.current && reveal) showMatch(editorRef.current, reveal, sideBySide);
    // A new match (or the same one asked again) only: not every layout change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.seq]);

  return (
    <DiffEditor
      height="100%"
      // Story CT16: the working copy's `#!` line; a deleted file's is HEAD's.
      language={detectLanguage(path, modified || original)}
      original={initial.original}
      modified={initial.modified}
      theme="vs-dark"
      onMount={onMount}
      options={{
        readOnly: true,
        domReadOnly: true,
        originalEditable: false,
        renderSideBySide: sideBySide,
        automaticLayout: true,
        scrollBeyondLastLine: false,
        minimap: { enabled: false },
        renderValidationDecorations: "off",
        fontFamily: '"JetBrains Mono", "Fira Code", monospace',
        ariaLabel: `Changes to ${path}`,
      }}
    />
  );
}
