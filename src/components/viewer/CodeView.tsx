import { useEffect, useState, type ReactNode } from "react";
import type { editor as monacoEditor } from "monaco-editor";
import MonacoWrapper from "../editor/MonacoWrapper";
import { formatSize, PANEL_TEXT_MAX_BYTES, type TextHead } from "../../lib/textHead";
import type { PreviewReveal } from "../../stores/tabStore";
import { Status } from "./shared";
import type { PickedSymbol } from "../../lib/traceAction";
import { hiddenAreas, marksToDecorations, type Marks } from "../../lib/codeTrail";
import { setHiddenAreas } from "../../lib/monacoHidden";

/** Lines in `text`, counted without building an array of a 2 MiB string. */
function lineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

/**
 * A text file in the side panel: read-only Monaco, with what the panel
 * couldn't show said in place. Loaded with React.lazy from PreviewPanel, so
 * Monaco stays out of the panel's own chunk.
 *
 * *Open in tab* is offered only when the tab can show the same file: it reads
 * the whole file as UTF-8, so not for truncated, lossy or binary heads.
 *
 * A `reveal` (a `path:line` click) goes to the editor only when it is for
 * this file; the editor applies it once and reports back with `onRevealed`.
 */
export default function CodeView({
  path,
  head,
  reveal,
  onRevealed,
  focusOnMount,
  onFocused,
  onOpenInTab,
  openLabel = "Open in tab",
  onTrace,
  marks,
  foldTo,
  links,
  overlay,
  onEditor,
  language,
}: {
  path: string;
  head: TextHead;
  /** The tab's pending reveal, for whatever file it names. */
  reveal?: PreviewReveal | null;
  /** The editor has applied the reveal with this nonce. */
  onRevealed?: (nonce: number) => void;
  /** Focus the editor once it has mounted (⌘⇧B), never on a plain open. */
  focusOnMount: boolean;
  /** The editor has taken that focus: the request is spent. */
  onFocused?: () => void;
  /** The header's open action; absent, the header offers none (CT8's dialog has its own). */
  onOpenInTab?: () => void;
  /** Story CT8: the trail's open action is a dialog, so it reads "Pop out". */
  openLabel?: string;
  /** Story CV2: the source tab's Trace action. The side panel leaves it out. */
  onTrace?: (symbol: PickedSymbol) => void;
  /** Story CT1: the file's changes against HEAD, as gutter marks. */
  marks?: Marks;
  /** Story CT1: the line ranges to keep; the rest is folded away. Absent: the whole file. */
  foldTo?: [number, number][] | null;
  /** Story CT3: hooks the Code trail's links up to the editor; returns the unhook. */
  links?: (editor: monacoEditor.IStandaloneCodeEditor) => () => void;
  /** Story CT10: drawn over the editor (beside its DOM, not in it), once it has mounted. */
  overlay?: (editor: monacoEditor.IStandaloneCodeEditor) => ReactNode;
  /** Story PO1: the editor once mounted, so the Preview can carry its line to Dock or Pop out. */
  onEditor?: (editor: monacoEditor.IStandaloneCodeEditor) => void;
  /** Story DH1: the editor's language, in place of the one `path` and the text give. */
  language?: string;
}) {
  const name = path.split("/").pop() || path;
  const mine = reveal && reveal.path === path ? reveal : undefined;
  // A line past the part a truncated file shows, from the latest reveal for
  // this file. Kept after the tab's reveal is cleared, until the next one.
  const [pastShown, setPastShown] = useState<{ nonce: number; line: number | null } | null>(null);
  if (mine && pastShown?.nonce !== mine.nonce) {
    const past = head.truncated && mine.line > lineCount(head.text) ? mine.line : null;
    setPastShown({ nonce: mine.nonce, line: past });
  }

  // Story CT1: marks and folding, applied to the editor once it has mounted.
  const [editor, setEditor] = useState<monacoEditor.IStandaloneCodeEditor | null>(null);
  const needsEditor = !!(marks || foldTo !== undefined || links || overlay);
  const text = head.text;
  useEffect(() => {
    if (!editor || !marks || typeof editor.createDecorationsCollection !== "function") return;
    const lines = editor.getModel()?.getLineCount() ?? lineCount(text);
    const collection = editor.createDecorationsCollection(marksToDecorations(marks, lines));
    return () => collection.clear();
  }, [editor, marks, text]);
  useEffect(() => {
    if (!editor || foldTo === undefined) return;
    const lines = editor.getModel()?.getLineCount() ?? lineCount(text);
    setHiddenAreas(editor, hiddenAreas(foldTo, lines));
  }, [editor, foldTo, text]);
  useEffect(() => {
    if (!editor || !links) return;
    return links(editor);
  }, [editor, links]);

  if (head.binary) {
    return <Status>Binary file ({formatSize(head.size)}), not shown.</Status>;
  }

  const notes: string[] = [];
  if (head.truncated) {
    notes.push(`Showing the first ${formatSize(PANEL_TEXT_MAX_BYTES)} of ${formatSize(head.size)}.`);
    notes.push("Too large to open in a tab");
  }
  if (head.lossy) notes.push("Not UTF-8 text, can't be edited in a tab");
  if (head.truncated && pastShown?.line != null) {
    notes.push(`Line ${pastShown.line} is past the part shown (first ${formatSize(PANEL_TEXT_MAX_BYTES)})`);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{
        display: "flex",
        alignItems: "center",
        gap: "8px",
        padding: "4px 12px",
        borderBottom: "1px solid var(--border)",
        fontSize: "11px",
        color: "var(--text-muted)",
        flexShrink: 0,
      }}>
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" }}>
          {notes.length === 0
            ? <span>Read-only</span>
            : notes.map((n) => <Status key={n} inline>{n}</Status>)}
        </div>
        {notes.length === 0 && onOpenInTab && (
          <button
            onClick={onOpenInTab}
            title={openLabel === "Open in tab" ? "Open in a tab, where it can be edited" : openLabel}
            style={{
              background: "none",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              padding: "2px 8px",
              fontSize: "11px",
              cursor: "pointer",
              color: "var(--text-secondary)",
              flexShrink: 0,
            }}
          >
            {openLabel}
          </button>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        <MonacoWrapper
          key={path}
          filePath={path}
          content={head.text}
          readOnly
          autoFocus={focusOnMount}
          onFocused={onFocused}
          reveal={mine}
          onRevealed={onRevealed}
          ariaLabel={`${name}, read-only`}
          onTrace={onTrace}
          language={language}
          onEditor={needsEditor || onEditor ? (e) => { if (needsEditor) setEditor(e); onEditor?.(e); } : undefined}
        />
        {editor && overlay?.(editor)}
      </div>
    </div>
  );
}
