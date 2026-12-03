import { useEffect, useReducer, useRef, useState } from "react";
import type { editor as monacoEditor } from "monaco-editor";
import { IS_MAC } from "../../lib/shortcuts";
import { useEscapeToClose } from "../useEscapeToClose";
import { rangeLabel, selectedLines, type LineComment } from "../../lib/linePrompt";

/** The room the comment box takes under the last selected line. */
const BOX_HEIGHT = 112;

/**
 * Story CT10: over a Code trail file view, a "Comment" button by the selected
 * lines, the inline box it opens under the last of them (a view zone makes
 * the room), and a gutter marker on each pending comment of this file.
 * Drawn beside the editor's DOM, positioned from its line offsets.
 */
export default function LineComments({
  editor,
  path,
  comments,
  onAdd,
}: {
  editor: monacoEditor.IStandaloneCodeEditor;
  /** The file's repo-relative path, shown on the box. */
  path: string;
  /** This file's pending comments. */
  comments: LineComment[];
  onAdd: (start: number, end: number, text: string) => void;
}) {
  const [sel, setSel] = useState<[number, number] | null>(null);
  const [box, setBox] = useState<[number, number] | null>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const a = editor.onDidChangeCursorSelection((e) => setSel(selectedLines(e.selection)));
    const b = editor.onDidScrollChange(() => rerender());
    return () => { a.dispose(); b.dispose(); };
  }, [editor]);

  // The box's room: a view zone after its last line, gone with the box.
  useEffect(() => {
    if (!box) return;
    let id = "";
    editor.changeViewZones((acc) => {
      id = acc.addZone({ afterLineNumber: box[1], heightInPx: BOX_HEIGHT, domNode: document.createElement("div") });
    });
    rerender();
    return () => {
      try { editor.changeViewZones((acc) => acc.removeZone(id)); } catch { /* the editor is gone */ }
    };
  }, [editor, box]);

  // The markers: the commented lines, whole, with a mark in the gutter.
  const marks = useRef<monacoEditor.IEditorDecorationsCollection | null>(null);
  useEffect(() => {
    const collection = editor.createDecorationsCollection();
    marks.current = collection;
    return () => { collection.clear(); marks.current = null; };
  }, [editor]);
  useEffect(() => {
    marks.current?.set(comments.map((c) => ({
      range: { startLineNumber: c.start, startColumn: 1, endLineNumber: c.end, endColumn: 1 },
      options: { isWholeLine: true, className: "ct-comment-line", linesDecorationsClassName: "ct-comment-mark", hoverMessage: { value: c.text } },
    })));
  }, [editor, comments]);

  const close = () => {
    setBox(null);
    setSel(null);
  };

  const scroll = editor.getScrollTop();
  const left = editor.getLayoutInfo().contentLeft;
  return (
    <div className="ct-comments">
      {sel && !box && (
        <button
          type="button"
          className="ct-comment-btn"
          title={`Comment on ${sel[0] === sel[1] ? "line" : "lines"} ${rangeLabel(sel[0], sel[1])}`}
          style={{ top: editor.getTopForLineNumber(sel[1]) - scroll }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setBox(sel)}
        >
          Comment
        </button>
      )}
      {box && (
        <CommentBox
          label={`${path}:${rangeLabel(box[0], box[1])}`}
          style={{ top: editor.getBottomForLineNumber(box[1]) - scroll, left, height: BOX_HEIGHT }}
          onAdd={(text) => { onAdd(box[0], box[1], text); close(); }}
          onCancel={close}
        />
      )}
    </div>
  );
}

/** The inline box: its text, Add (⌘↵) and Cancel (Esc, before any dialog around it). */
function CommentBox({ label, style, onAdd, onCancel }: {
  label: string;
  style: React.CSSProperties;
  onAdd: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { area.current?.focus(); }, []);
  useEscapeToClose(onCancel);
  const add = () => {
    const value = text.trim();
    if (value) onAdd(value);
  };
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (IS_MAC ? e.metaKey : e.ctrlKey)) {
      e.preventDefault();
      add();
    }
  };
  return (
    <div className="ct-comment-box" style={style}>
      <div className="ct-comment-box__head">{label}</div>
      <textarea
        ref={area}
        aria-label="Your comment"
        placeholder="Your comment for the agent"
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
      />
      <div className="ct-comment-box__actions">
        <span className="ct-comment-box__hint">{IS_MAC ? "⌘↵" : "Ctrl+Enter"} adds</span>
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="button" className="ct-comment-box__add" onClick={add}>Add</button>
      </div>
    </div>
  );
}
