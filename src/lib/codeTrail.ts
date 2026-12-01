/**
 * Code trail (story CT1, `.ade/context/code-trail.md`): a tab of a folder's
 * repositories, each file read whole with its changes against HEAD marked.
 * Loaded lazily, with the tab: the palette and the Changes panel only ask,
 * with OPEN_CODE_TRAIL_EVENT (`codeTrailOpen.ts`).
 */
import { invoke } from "@tauri-apps/api/core";
import { useTabStore } from "../stores/tabStore";
import type { LineArea } from "./monacoHidden";
import type { RelatedRepos, Repo } from "./relatedRepos";

/**
 * `trail_open` (story CT2): CT1's repositories, plus the added roots that
 * passed re-validation and the ones that didn't (shown as "not found").
 */
export interface TrailRepos extends RelatedRepos {
  added: Repo[];
  addedMissing: string[];
}

/** `trail_files`: a root's tracked and untracked files, at most 50 000. */
export interface TrailFiles {
  files: string[];
  capped: boolean;
}

/** What the Open path box was given: a path and, maybe, where in it. */
export interface OpenPathQuery {
  path: string;
  line: number | null;
  col: number | null;
}

/**
 * Parses `path`, `path:line`, `path:line:col` and the stack-trace shapes
 * `at path:line:col` and `(path:line)`. A Windows drive's colon stays in the
 * path; a line of 0 is no line. Null when there is no path.
 */
export function parseOpenPath(text: string): OpenPathQuery | null {
  let t = text.trimStart().replace(/^at\s+/, "").trim();
  if (t.startsWith("(") && t.endsWith(")")) t = t.slice(1, -1).trim();
  const m = /^(.+?)(?::(\d+)(?::(\d+))?)?$/.exec(t);
  if (!m) return null;
  const line = m[2] ? Number(m[2]) : 0;
  return {
    path: m[1],
    line: line > 0 ? line : null,
    col: line > 0 && m[3] ? Number(m[3]) || null : null,
  };
}

const segments = (p: string) => p.replace(/\\/g, "/").split("/").filter((s) => s && s !== ".");

/** How many trailing path segments `file` shares with the typed path's segments. */
function tailScore(typed: string[], file: string): number {
  const f = file.split("/");
  let n = 0;
  while (n < typed.length && n < f.length && typed[typed.length - 1 - n] === f[f.length - 1 - n]) n++;
  return n;
}

/**
 * The suffix match over several roots' file lists, in root order: the files
 * sharing the longest tail of whole path segments with `path` (at least the
 * file name). Several are a choice.
 */
export function bestTail(path: string, lists: readonly { root: string; files: readonly string[] }[]): { root: string; path: string }[] {
  const typed = segments(path);
  let best = 1;
  let out: { root: string; path: string }[] = [];
  for (const { root, files } of lists) {
    for (const f of files) {
      const n = tailScore(typed, f);
      if (n > best) { best = n; out = [{ root, path: f }]; } else if (n === best) out.push({ root, path: f });
    }
  }
  return out;
}

/** `bestTail` within one file list. */
export function tailMatches(path: string, files: readonly string[]): string[] {
  return bestTail(path, [{ root: "", files }]).map((m) => m.path);
}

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
