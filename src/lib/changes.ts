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
