/**
 * Story CV2's editor entry points: one Monaco action, "Trace", run by ⌥⇧H or
 * from the context menu. It traces the selection when that is a name, else
 * the word the cursor (or the selection) starts on.
 */
export const TRACE_ACTION_ID = "ade.trace";

const NAME = /^[A-Za-z_$][\w$]*$/;

export interface PickedSymbol {
  name: string;
  line: number;
  column: number;
}

interface Range { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }
/** The parts of a Monaco editor the action reads. */
export interface TraceEditor {
  getSelection(): (Range & { isEmpty(): boolean }) | null;
  getPosition(): { lineNumber: number; column: number } | null;
  getModel(): {
    getValueInRange(r: Range): string;
    getWordAtPosition(p: { lineNumber: number; column: number }): { word: string; startColumn: number } | null;
  } | null;
  addAction(a: { id: string; label: string; keybindings?: number[]; contextMenuGroupId?: string; contextMenuOrder?: number; run: () => void }): unknown;
}
interface MonacoKeys {
  KeyMod: { Alt: number; Shift: number };
  KeyCode: { KeyH: number };
}

/** The symbol the action would trace, or null on a blank spot. */
export function symbolAt(editor: TraceEditor): PickedSymbol | null {
  const model = editor.getModel();
  if (!model) return null;
  const sel = editor.getSelection();
  if (sel && !sel.isEmpty()) {
    const text = model.getValueInRange(sel).trim();
    if (NAME.test(text)) {
      const lead = model.getValueInRange(sel).length - model.getValueInRange(sel).trimStart().length;
      return { name: text, line: sel.startLineNumber, column: sel.startColumn + lead };
    }
  }
  const at = sel && !sel.isEmpty() ? { lineNumber: sel.startLineNumber, column: sel.startColumn } : editor.getPosition();
  if (!at) return null;
  const word = model.getWordAtPosition(at);
  if (!word || !NAME.test(word.word)) return null;
  return { name: word.word, line: at.lineNumber, column: word.startColumn };
}

/** Adds the Trace action to `editor`: ⌥⇧H and the context menu's "Trace". */
export function addTraceAction(editor: TraceEditor, monaco: MonacoKeys, onTrace: (s: PickedSymbol) => void): unknown {
  return editor.addAction({
    id: TRACE_ACTION_ID,
    label: "Trace",
    keybindings: [monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.KeyH],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 0.5,
    run: () => {
      const s = symbolAt(editor);
      if (s) onTrace(s);
    },
  });
}
