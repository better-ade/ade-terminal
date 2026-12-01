/**
 * Code trail (story CT1, `.ade/context/code-trail.md`): a tab of a folder's
 * repositories, each file read whole with its changes against HEAD marked.
 * Loaded lazily, with the tab: the palette and the Changes panel only ask,
 * with OPEN_CODE_TRAIL_EVENT (`codeTrailOpen.ts`).
 */
import { invoke } from "@tauri-apps/api/core";
import { useTabStore } from "../stores/tabStore";
import type { LineArea } from "./monacoHidden";

/** `trail_diff_marks`: working-tree lines, 1-based inclusive ranges. */
export interface Marks {
  added: [number, number][];
  changed: [number, number][];
  /** The line a removal follows; 0 is before the first line. */
  removedAfter: number[];
  /** The file is gone: its text is HEAD's, every line removed. */
  deleted: boolean;
}

/** `trail_read`: the file and its marks, from one call. */
export interface TrailFile {
  text: string;
  marks: Marks;
  /** Cut at READ_MAX_BYTES (8 MiB). */
  truncated: boolean;
}

export const NO_MARKS: Marks = { added: [], changed: [], removedAfter: [], deleted: false };

/** Lines of context kept around a change in "Changes only". */
export const CONTEXT_LINES = 1;

function notify(body: string) {
  window.dispatchEvent(new CustomEvent("agent-notification", { detail: { title: "Code trail", body } }));
}

/** Opens (or focuses) the Code trail of `cwd`, the active pane's folder. */
export async function openCodeTrail(cwd: string | null): Promise<void> {
  if (!cwd) {
    notify("No folder to trace: open a terminal in a folder first.");
    return;
  }
  try {
    const folder = await invoke<string>("canonical_dir", { dir: cwd });
    useTabStore.getState().addCodeTrailTab(folder || cwd);
  } catch (err) {
    notify(`Could not open this folder: ${err}`);
  }
}

/** Drops the tab's registered roots. */
export function closeTrail(tabId: string): void {
  invoke("trail_close", { tabId }).catch(() => {});
}

type Decoration = {
  range: LineArea;
  options: { isWholeLine: true; linesDecorationsClassName: string; className?: string };
};

const lines = (from: number, to: number): LineArea => ({ startLineNumber: from, startColumn: 1, endLineNumber: to, endColumn: 1 });

/** The gutter marks of a file `lineCount` lines long: green added, yellow changed, red removed. */
export function marksToDecorations(marks: Marks, lineCount: number): Decoration[] {
  const last = Math.max(1, lineCount);
  if (marks.deleted) {
    return [{ range: lines(1, last), options: { isWholeLine: true, linesDecorationsClassName: "ct-mark ct-mark-removed-line", className: "ct-line-removed" } }];
  }
  const out: Decoration[] = [];
  const block = ([from, to]: [number, number], kind: string) => {
    const a = Math.min(Math.max(1, from), last);
    out.push({ range: lines(a, Math.min(Math.max(a, to), last)), options: { isWholeLine: true, linesDecorationsClassName: `ct-mark ct-mark-${kind}` } });
  };
  for (const r of marks.added) block(r, "added");
  for (const r of marks.changed) block(r, "changed");
  for (const n of marks.removedAfter) {
    const kind = n < 1 ? "removed-above" : "removed";
    const at = Math.min(Math.max(1, n), last);
    out.push({ range: lines(at, at), options: { isWholeLine: true, linesDecorationsClassName: `ct-mark ct-mark-${kind}` } });
  }
  return out;
}

/**
 * "Changes only": the line ranges to keep, each change with CONTEXT_LINES
 * around it, merged. Null when there is nothing to fold to (no change, or a
 * deleted file, all of which is the change): the whole file shows.
 */
export function keepRanges(marks: Marks, lineCount: number): [number, number][] | null {
  if (marks.deleted) return null;
  const last = Math.max(1, lineCount);
  const spans: [number, number][] = [
    ...[...marks.added, ...marks.changed].map(([a, b]): [number, number] => [a - CONTEXT_LINES, b + CONTEXT_LINES]),
    // A removal sits between line n and n+1: keep both.
    ...marks.removedAfter.map((n): [number, number] => [n, n + 1]),
  ];
  if (spans.length === 0) return null;
  const clamped = spans
    .map(([a, b]): [number, number] => [Math.min(Math.max(1, a), last), Math.min(Math.max(1, b), last)])
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of clamped) {
    const prev = merged[merged.length - 1];
    if (prev && a <= prev[1] + 1) prev[1] = Math.max(prev[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

/** The lines `keep` leaves out, for `setHiddenAreas`. Null `keep` (File): none. */
export function hiddenAreas(keep: [number, number][] | null, lineCount: number): LineArea[] {
  if (!keep || keep.length === 0) return [];
  const out: LineArea[] = [];
  let next = 1;
  for (const [a, b] of keep) {
    if (a > next) out.push(lines(next, a - 1));
    next = Math.max(next, b + 1);
  }
  if (next <= lineCount) out.push(lines(next, lineCount));
  return out;
}
