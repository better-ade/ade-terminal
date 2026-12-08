/**
 * Code trail (story CT1, `.ade/context/code-trail.md`): a folder's
 * repositories, each file read whole with its changes against HEAD marked.
 * Loaded lazily, with the trail (story CT7 docks it on a terminal tab's
 * right): the palette and the Changes panel only ask, with
 * OPEN_CODE_TRAIL_EVENT (`codeTrailOpen.ts`), and `lib/rightPanel.ts` answers.
 */
import { invoke, Channel } from "@tauri-apps/api/core";
import type { LineArea } from "./monacoHidden";
import type { RelatedRepos, Repo } from "./relatedRepos";

/** Story CT9: one file a session edited, repository-relative, with its first and last edit time. */
export interface LedgerFile {
  path: string;
  first: string | null;
  last: string | null;
}

/** A repository holding files the session edited. */
export interface LedgerRepo extends Repo {
  files: LedgerFile[];
}

/**
 * `session_ledger_watch` (story CT9, `.ade/context/session-ledger.md`): the
 * files the tab's agent sessions and their sub-agents edited. `sessions` 0:
 * no session known for the tab's panes, so the trail shows the folder view.
 */
export interface SessionLedger {
  sessions: number;
  repos: LedgerRepo[];
  outside: number;
  /** Frontend only: the watch command failed, so there is no ledger. */
  error?: string;
}

/**
 * Streams the tab's session ledger: at once, then on each change. The trail
 * must be open (`trail_open`) first. Returns the stop function.
 */
export function watchSessionLedger(tabId: string, ptyIds: number[], onLedger: (ledger: SessionLedger) => void): () => void {
  let closed = false;
  let id: number | null = null;
  const channel = new Channel<SessionLedger>();
  channel.onmessage = (ledger) => { if (!closed) onLedger(ledger); };
  invoke<number>("session_ledger_watch", { tabId, ptyIds, onEvent: channel }).then(
    (watchId) => {
      if (closed) invoke("session_ledger_unwatch", { id: watchId }).catch(() => {});
      else id = watchId;
    },
    (e) => { if (!closed) onLedger({ sessions: 0, repos: [], outside: 0, error: String(e) }); },
  );
  return () => {
    closed = true;
    if (id !== null) invoke("session_ledger_unwatch", { id }).catch(() => {});
  };
}

/**
 * `trail_open` (story CT2): CT1's repositories, plus the added roots that
 * passed re-validation and the ones that didn't (shown as "not found").
 */
export interface TrailRepos extends RelatedRepos {
  own: TrailRepo | null;
  repos: TrailRepo[];
  added: Repo[];
  addedMissing: string[];
  /** Story CT5a: the folder's own ACCESS.md made it a hub and its links were read. */
  hub: boolean;
  /** Story CT5a: every ACCESS.md read, spelled as `via` is (to watch for a refresh). */
  accessFiles: string[];
}

/**
 * Story CT5a: a repository of the trail and the ACCESS.md that named it, relative
 * to the folder (`ACCESS.md` for its own; absolute for the git top level's).
 * `null` on `own` ("this folder").
 */
export interface TrailRepo extends Repo {
  via: string | null;
}

/**
 * Story CT5a: `trail_open`'s error when a newer `trail_open` for the same tab
 * registered first. Not a failure: the newer list is in force.
 */
export const TRAIL_SUPERSEDED = "Superseded by a newer trail_open";

export function isTrailSuperseded(err: unknown): boolean {
  return String(err) === TRAIL_SUPERSEDED;
}

/**
 * Story CT11: the divider between the file tree and the file view, one
 * setting for every trail. Stacked: the tree's share of the tab's height
 * (CV6's `readSplit`, 40% the first time). Side by side: its width in px.
 */
export const TRAIL_SPLIT_KEY = "ade-trail-side-split";
export const TRAIL_WIDTH_KEY = "ade-trail-side-width";
/** The tree's width side by side the first time, and after a double-click. */
export const SIDE_WIDTH_DEFAULT = 300;

/**
 * Story CT16: whether the pop-out shows a changed file's diff side by side
 * (`true`) or the file whole (`false`, the default). One setting for every
 * trail, apart from the Changes view's `CHANGES_VIEW_KEY`.
 */
export const TRAIL_POP_SPLIT_KEY = "ade-trail-pop-side-by-side";

/** A stored width, or the default when it is missing or not a positive number. */
export function readSideWidth(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : SIDE_WIDTH_DEFAULT;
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
