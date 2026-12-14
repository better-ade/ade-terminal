/**
 * The Changes panel's rules (story CV1, `.ade/context/changes-panel.md`): the
 * shapes `changes_status` and `changes_diff` answer with, which watcher events
 * refresh the list, and how often.
 */

/** A changed file, as `changes_status` reports it. Paths are repository-relative. */
export interface ChangedFile {
  path: string;
  oldPath: string | null;
  /** M modified, A added or untracked, D deleted, R renamed. */
  status: "M" | "A" | "D" | "R" | string;
  added: number;
  removed: number;
  binary: boolean;
  /** The working-tree file's mtime; null for a deleted file. */
  mtimeMs: number | null;
  /**
   * Story RC1: the working-tree file's birth time; null for a deleted file and
   * where the filesystem gives none. `changes_status` always sends it.
   */
  createdMs?: number | null;
}

/** `changes_status`: null outside a git repository. */
export interface Changes {
  root: string;
  name: string;
  branch: string;
  files: ChangedFile[];
}

/** `changes_diff`: HEAD's side (empty for an added file) and the working tree's. */
export interface FileDiff {
  original: string;
  modified: string;
  binary: boolean;
  /** Either side was over DIFF_MAX_LINES and was cut to it. */
  truncated: boolean;
  /** The longer side's line count, before the cut. */
  lines: number;
}

/** At most one git run per this long, however many events arrive. */
export const REFRESH_MS = 500;
/** Matches `DIFF_MAX_LINES` in `src-tauri/src/changes.rs`. */
export const DIFF_MAX_LINES = 5000;
/** "inline" or "split", remembered. */
export const CHANGES_VIEW_KEY = "ade-changes-view";
/** Story CV6: the file list's share of the space it splits with the diff, remembered. */
export const CHANGES_SPLIT_KEY = "ade-changes-list-split";
/** The list's share the first time, and after a double-click on the divider. */
export const LIST_SPLIT_DEFAULT = 0.4;
/** About three rows. */
export const LIST_MIN_PX = 96;
export const DIFF_MIN_PX = 160;
/** What one arrow key moves the divider. */
export const SPLIT_STEP_PX = 16;

/** The list's height for `px` in a `space` it shares with the diff; the diff's minimum wins over the list's. */
export function clampListPx(px: number, space: number): number {
  return Math.max(0, Math.min(Math.max(px, LIST_MIN_PX), space - DIFF_MIN_PX));
}

/** A stored split, or the default when it is missing or not a fraction. */
export function readSplit(raw: unknown): number {
  return typeof raw === "number" && raw > 0 && raw < 1 ? raw : LIST_SPLIT_DEFAULT;
}

/** Left out of the watch, whatever .gitignore says. */
export const ALWAYS_EXCLUDED = [".git", "node_modules"];

/**
 * Whether a watcher event's path should refresh the list: inside `root`, not
 * in `.git/` or any `node_modules/`, and not under an ignored entry
 * (`changes_ignored`: repository-relative, folders ending in `/`).
 */
export function isWatchedChange(root: string, path: string | undefined, ignored: string[]): boolean {
  if (!path) return false;
  const base = root.endsWith("/") ? root : root + "/";
  if (!path.startsWith(base)) return false;
  const rel = path.slice(base.length);
  const parts = rel.split("/");
  if (parts[0] === ".git" || parts.includes("node_modules")) return false;
  return !ignored.some((entry) => {
    const e = entry.replace(/\/+$/, "");
    return e !== "" && (rel === e || rel.startsWith(e + "/"));
  });
}

/**
 * Runs `fn` at most once per `ms`: the first poke starts the wait, pokes
 * during it are absorbed, and the run comes when it ends.
 */
export function createThrottle(fn: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    poke() {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        fn();
      }, ms);
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

/** What a file looks like now: a change to any of it is a new change. */
export function signature(f: ChangedFile): string {
  return `${f.status}:${f.added}:${f.removed}:${f.mtimeMs ?? "-"}:${f.oldPath ?? ""}`;
}

/** ["src/lib/", "a.ts"] */
export function splitPath(path: string): [string, string] {
  const i = path.lastIndexOf("/");
  return i < 0 ? ["", path] : [path.slice(0, i + 1), path.slice(i + 1)];
}

export function relativeTime(at: number, now: number): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 5) return "now";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// Story CV3: searching the changes (`.ade/context/changes-panel.md`).

/** One matching changed line, as `changes_search` reports it. */
export interface SearchMatch {
  path: string;
  /** "+" an added line (working-tree numbering), "-" a removed one (HEAD's). */
  side: "+" | "-";
  line: number;
  /** The line, cut at 300 chars. */
  text: string;
  /** The matches in `text`, as [start, end) offsets. */
  ranges: [number, number][];
  /** The first match in the whole line, as 1-based columns. */
  column: number;
  endColumn: number;
}

/** `changes_search`: at most SEARCH_MAX_MATCHES matches; `truncated` says there were more. */
export interface SearchAnswer {
  matches: SearchMatch[];
  truncated: boolean;
}

export interface SearchOptions {
  /** Match case (off: case-insensitive). */
  case: boolean;
  /** The query is a regular expression (off: a literal). */
  regex: boolean;
}

/** One search per pause of this long in typing. */
export const SEARCH_DEBOUNCE_MS = 150;
/** Matches `SEARCH_MAX_MATCHES` in `src-tauri/src/changes_search.rs`. */
export const SEARCH_MAX_MATCHES = 500;

/** The query as a JavaScript RegExp, or null when it is not a valid one. */
export function queryPattern(query: string, opts: SearchOptions): RegExp | null {
  const source = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return new RegExp(source, opts.case ? "" : "i");
  } catch {
    return null;
  }
}

/** Whether `path` matches the query (an invalid pattern matches nothing). */
export function pathMatches(path: string, query: string, opts: SearchOptions): boolean {
  if (!opts.regex) return opts.case ? path.includes(query) : path.toLowerCase().includes(query.toLowerCase());
  return queryPattern(query, opts)?.test(path) ?? false;
}

/** Monaco's `ILineChange`, the fields used here. */
export interface LineChange {
  originalStartLineNumber: number;
  originalEndLineNumber: number;
  modifiedStartLineNumber: number;
  modifiedEndLineNumber: number;
}

/**
 * Where a match is shown: an added line on the modified side; a removed line
 * on the original side when side by side. Inline, the original editor is
 * hidden and removed lines sit under a modified line, so a removed line maps
 * to the modified line its change starts at.
 */
export function revealTarget(
  changes: LineChange[] | null,
  side: "+" | "-",
  line: number,
  sideBySide: boolean,
): { editor: "original" | "modified"; line: number } {
  if (side === "+") return { editor: "modified", line };
  if (sideBySide) return { editor: "original", line };
  const c = changes?.find((x) => x.originalStartLineNumber <= line && line <= x.originalEndLineNumber);
  return { editor: "modified", line: c ? Math.max(1, c.modifiedStartLineNumber) : line };
}

/** A match for the diff to scroll to and select; a new `seq` reveals it again. */
export interface DiffReveal {
  side: "+" | "-";
  line: number;
  column: number;
  endColumn: number;
  seq: number;
}

/**
 * Story CV7: what the panel lists for a tab with an agent session: "session"
 * (the session's edited files, CT9's ledger) or "repo" (the folder's whole
 * repository, as before CV7).
 */
export type ChangesScope = "session" | "repo";

/** Story CV7: each tab's choice, kept for the app's life (not saved); unset is "session". */
const scopes = new Map<string, ChangesScope>();

export function changesScope(tabId: string | null | undefined): ChangesScope {
  return (tabId && scopes.get(tabId)) || "session";
}

export function setChangesScope(tabId: string, scope: ChangesScope): void {
  scopes.set(tabId, scope);
}

/** For tests: forget every tab's choice. */
export function __resetChangesScopes(): void {
  scopes.clear();
}

/** Story CV7: at most this many tabs' session ledgers are followed at once (the active tab first). */
export const LEDGER_TABS_MAX = 16;
