import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { relativeTime, splitPath, type ChangedFile } from "../../lib/changes";
import { readJson } from "../../lib/storage";
import type { TrailPick } from "./RepoSections";

/** Story RC1: rows listed at most; past it a note counts the rest. */
export const RECENT_MAX = 500;
/** Story RC1: the list's sort, `"modified"` (the default) or `"created"`, remembered (`PERSISTED_KEYS`). */
export const RECENT_SORT_KEY = "ade-trail-recent-sort";
export type RecentSort = "modified" | "created";

/** A repository of the trail and its files, as its latest `changes_status` gave them (`onStatus`). */
export interface RecentRepo {
  root: string;
  name: string;
  files: ChangedFile[];
}

/** What the trail hands its panel for the Recent view (`CodeTrailTab`'s `onChanges`). */
export interface TrailChanges {
  repos: RecentRepo[];
  /** Opens a file as a click on it in the trail does: its pop-out, a step of its history. */
  open: (pick: TrailPick) => void;
}

interface Row {
  root: string;
  repo: string;
  file: ChangedFile;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const keyOf = (r: Row) => `${r.root}\0${r.file.path}`;
const byBytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Newest first; a missing time goes after any time. */
const newest = (a: number | null | undefined, b: number | null | undefined) =>
  a == null ? (b == null ? 0 : 1) : b == null ? -1 : b - a;

/**
 * Story RC1: the changed files of every repository, deleted ones left out,
 * newest first by `sort`. Under `"created"` a file with no created time goes
 * after those with one, by its modified time.
 */
export function recentRows(repos: readonly RecentRepo[], sort: RecentSort): Row[] {
  const rows = repos.flatMap((r) => r.files.filter((f) => f.status !== "D").map((file) => ({ root: r.root, repo: r.name, file })));
  return rows.sort((a, b) =>
    (sort === "created" ? newest(a.file.createdMs, b.file.createdMs) : 0)
    || newest(a.file.mtimeMs, b.file.mtimeMs)
    || byBytes(a.file.path, b.file.path)
    || byBytes(a.root, b.root));
}

/** The time a row is sorted by, and what it is. */
function shownTime(f: ChangedFile, sort: RecentSort): { at: number; what: string } | null {
  if (sort === "created" && f.createdMs != null) return { at: f.createdMs, what: "Created" };
  return f.mtimeMs != null ? { at: f.mtimeMs, what: "Modified" } : null;
}

/**
 * Story RC1 (`.ade/context/code-trail.md`): the Code trail panel's Recent
 * view. One flat list of the trail's changed files (new: added or untracked;
 * modified: changed or renamed), from the statuses its repositories already
 * report, so it follows them live. A click selects a row; a double click or
 * Enter opens the file through the trail (`onOpen`).
 */
export default function RecentFiles({ repos, onOpen }: { repos: readonly RecentRepo[]; onOpen: (pick: TrailPick) => void }) {
  const [sort, setSort] = useState<RecentSort>(() => (readJson<unknown>(RECENT_SORT_KEY, "modified") === "created" ? "created" : "modified"));
  const [selected, setSelected] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  const all = useMemo(() => recentRows(repos, sort), [repos, sort]);
  const rows = all.slice(0, RECENT_MAX);
  const many = repos.length > 1;
  const focusKey = rows.some((r) => keyOf(r) === selected) ? selected : rows[0] ? keyOf(rows[0]) : null;

  const pick = (s: RecentSort) => {
    setSort(s);
    try { localStorage.setItem(RECENT_SORT_KEY, JSON.stringify(s)); } catch { /* not remembered */ }
  };
  const open = (r: Row) => onOpen({ root: r.root, path: r.file.path });

  // ↑ ↓ Home End move the selection; Enter opens.
  const onKey = (e: KeyboardEvent<HTMLLIElement>, i: number) => {
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : null;
    if (e.key === "Enter") {
      open(rows[i]);
    } else if (to !== null && rows[to]) {
      setSelected(keyOf(rows[to]));
      (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="ct-recent">
      <div className="pr-list__bar" role="radiogroup" aria-label="Sort by">
        {([["modified", "Modified"], ["created", "Created"]] as const).map(([value, label]) => (
          <button key={value} type="button" role="radio" aria-checked={sort === value} className="pr-list__switch" onClick={() => pick(value)}>
            {label}
          </button>
        ))}
      </div>
      <ul className="ct-recent__list" role="listbox" aria-label="Recent files">
        {rows.map((r, i) => {
          const key = keyOf(r);
          const [dir, name] = splitPath(r.file.path);
          const time = shownTime(r.file, sort);
          const isNew = r.file.status === "A";
          return (
            <li
              key={key}
              role="option"
              aria-selected={key === selected}
              tabIndex={key === focusKey ? 0 : -1}
              className="ct-recent__row"
              title={r.file.path}
              onClick={() => setSelected(key)}
              onDoubleClick={() => open(r)}
              onKeyDown={(e) => onKey(e, i)}
            >
              <span className={`ct-recent__name ct-st-${r.file.status}`}>{name}</span>
              <span className="ct-recent__dir">{dir}</span>
              {many && <span className="ct-recent__repo">{r.repo}</span>}
              <span className={`ct-recent__tag ct-recent__tag--${isNew ? "new" : "modified"}`}>{isNew ? "new" : "modified"}</span>
              {time && <span className="ct-recent__time" title={`${time.what} ${new Date(time.at).toLocaleString()}`}>{relativeTime(time.at, now)}</span>}
            </li>
          );
        })}
      </ul>
      {all.length === 0 && <p className="ct-panel__note">No changed files</p>}
      {all.length > RECENT_MAX && <p className="ct-panel__note">+{fmt(all.length - RECENT_MAX)} more</p>}
    </div>
  );
}
