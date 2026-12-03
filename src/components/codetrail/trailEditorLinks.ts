/**
 * Story CT3: names and paths in the Code trail's editor are links
 * (`.ade/context/code-trail.md`, "Links and history"). ⌘-click (Ctrl-click
 * off macOS) jumps; a plain click keeps Monaco's cursor and selection. Under
 * the key, a name is underlined on hover, and a path once it resolves. The
 * paths are found on the visible lines only, again after each scroll.
 * Monaco's own go-to-definition is turned off in this editor, so only this
 * handler answers ⌘-click.
 */
import type { editor as monacoEditor, IKeyboardEvent } from "monaco-editor";
import { findPathLinks, linkAt, type PathLink } from "../../lib/trailLinks";

type Editor = monacoEditor.IStandaloneCodeEditor;

/** Monaco 0.55's go-to-definition contribution; disposing it unhooks its ⌘-click and hover. */
export const GOTO_DEFINITION_CONTRIBUTION = "editor.contrib.gotodefinitionatposition";

/** Turns Monaco's own go-to-definition off; a no-op when the contribution isn't there. */
export function disableGotoDefinition(editor: Editor): void {
  try {
    editor.getContribution(GOTO_DEFINITION_CONTRIBUTION)?.dispose();
  } catch {
    // A Monaco without it: nothing to turn off.
  }
}

export interface TrailLinkHandlers {
  isMac: boolean;
  /** ⌘-click on a name, at the name's first column. */
  onName(name: string, line: number, column: number): void;
  /** ⌘-click on a path link. */
  onPath(link: PathLink): void;
  /** Whether a path link goes somewhere, for the hover underline. */
  resolves(link: PathLink): Promise<boolean>;
}

type Hit = { link: PathLink } | { name: string; line: number; column: number; endColumn: number };

/** Hooks the links up to `editor`; the returned function unhooks them. */
export function attachTrailLinks(editor: Editor, h: TrailLinkHandlers): () => void {
  disableGotoDefinition(editor);
  let links: PathLink[] | null = null;
  const visibleLinks = () =>
    (links ??= findPathLinks((n) => editor.getModel()?.getLineContent(n) ?? "", editor.getVisibleRanges()));
  const deco = editor.createDecorationsCollection();
  // Bumped by every hover change: a path resolved for an older hover is ignored.
  let hover = 0;
  const held = (e: { metaKey: boolean; ctrlKey: boolean }) => (h.isMac ? e.metaKey : e.ctrlKey);
  const clear = () => {
    hover++;
    deco.clear();
  };
  const underline = (line: number, startColumn: number, endColumn: number) =>
    deco.set([{ range: { startLineNumber: line, startColumn, endLineNumber: line, endColumn }, options: { inlineClassName: "ct-link" } }]);
  const hitAt = (e: monacoEditor.IEditorMouseEvent): Hit | null => {
    const p = e.target.position;
    if (!p) return null;
    const link = linkAt(visibleLinks(), p.lineNumber, p.column);
    if (link) return { link };
    const w = editor.getModel()?.getWordAtPosition(p);
    return w ? { name: w.word, line: p.lineNumber, column: w.startColumn, endColumn: w.endColumn } : null;
  };

  const subs = [
    editor.onDidScrollChange(() => {
      links = null;
      clear();
    }),
    editor.onMouseMove((e) => {
      const hit = held(e.event) ? hitAt(e) : null;
      if (!hit) return clear();
      const id = ++hover;
      if ("link" in hit) {
        const l = hit.link;
        h.resolves(l).then((ok) => {
          if (id !== hover) return;
          if (ok) underline(l.line, l.startColumn, l.endColumn);
          else deco.clear();
        }, () => {});
      } else {
        underline(hit.line, hit.column, hit.endColumn);
      }
    }),
    editor.onMouseLeave(clear),
    editor.onKeyUp((e: IKeyboardEvent) => {
      if (!held(e)) clear();
    }),
    editor.onMouseDown((e) => {
      if (!e.event.leftButton || !held(e.event)) return;
      const hit = hitAt(e);
      if (!hit) return;
      e.event.preventDefault();
      clear();
      if ("link" in hit) h.onPath(hit.link);
      else h.onName(hit.name, hit.line, hit.column);
    }),
  ];
  // A reload replaces the text: find the links again.
  if (typeof editor.onDidChangeModelContent === "function") subs.push(editor.onDidChangeModelContent(() => { links = null; }));

  return () => {
    for (const s of subs) s.dispose();
    deco.clear();
  };
}
