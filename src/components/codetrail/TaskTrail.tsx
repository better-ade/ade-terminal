import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { RecentRepo } from "./RecentFiles";
import type { TrailPick } from "./RepoSections";
import { relativeTime } from "../../lib/changes";
import {
  COMMITS_MAX, groupTasks, listTasks, TASK_DAYS, taskMatches, TASKS_REFRESH_MS,
  type RepoCommits, type Task, type TaskList,
} from "../../lib/taskTrail";

const TaskReview = lazy(() => import("./TaskReview"));

/** What `trail_tasks` gave a repository: its list, or why it failed. */
type Result = { list: TaskList } | { error: string };

/** Per repository: the status it was last asked on, when, the trailing ask pending, the latest ask's number. */
interface Asked {
  files: unknown;
  at: number;
  timer: ReturnType<typeof setTimeout> | null;
  seq: number;
}

/** The backend's refusal of a root the tab has only through its ledger (`.ade/context/code-trail.md`). */
const REFUSED = "Not a repository of this Code trail: ";
const NONE: TaskList = { commits: [], capped: false };
const errorText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
const counts = (added: number, removed: number) => `+${added} −${removed}`;

/**
 * Story IT1 (`.ade/context/code-trail.md`, "Task trail"): the Code trail
 * panel's Task trail view (story TT1 named it), the code changes per task. It asks
 * `trail_tasks` for each repository the trail reports, and again when the
 * trail reports a new status for it, at most once every `TASKS_REFRESH_MS`.
 * It lists only the tasks (story TT3): a click or Enter on one opens
 * `TaskReview` on all its files (story TT1). Uncommitted files are in the
 * Code trail and Recent. A "Search tasks" box above the list narrows it
 * (story TT4, `taskMatches`). Reads only.
 */
export default function TaskTrail({
  tabId, repos,
}: {
  tabId: string;
  repos: readonly RecentRepo[];
  /** Unused since story TT3 (the view lists no files); still accepted so existing callers compile. */
  onOpen?: (pick: TrailPick) => void;
}) {
  const [results, setResults] = useState<Record<string, Result>>({});
  const [review, setReview] = useState<Task | null>(null);
  // Story TT4: the "Search tasks" box. Not kept: the view starts empty each time it shows.
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const asked = useRef(new Map<string, Asked>());
  const alive = useRef(true);
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    alive.current = true;
    const all = asked.current;
    return () => {
      alive.current = false;
      for (const s of all.values()) {
        if (s.timer) clearTimeout(s.timer);
        s.timer = null;
      }
    };
  }, []);

  // A new status for a repository (a new files list) asks again: now, or once
  // its last ask is TASKS_REFRESH_MS old.
  useEffect(() => {
    const ask = (root: string, s: Asked) => {
      s.at = Date.now();
      const seq = ++s.seq;
      const answer = (r: Result) => {
        if (alive.current && s.seq === seq) setResults((m) => ({ ...m, [root]: r }));
      };
      listTasks(tabId, root).then(
        (list) => answer({ list }),
        (e) => {
          const error = errorText(e);
          // A root the trail knows only from the session's edits: no commits.
          answer(error === `${REFUSED}${root}` ? { list: NONE } : { error });
        },
      );
    };
    for (const r of repos) {
      let s = asked.current.get(r.root);
      if (s && s.files === r.files) continue;
      if (!s) {
        s = { files: r.files, at: -Infinity, timer: null, seq: 0 };
        asked.current.set(r.root, s);
      }
      s.files = r.files;
      if (s.timer) continue;
      const wait = s.at + TASKS_REFRESH_MS - Date.now();
      if (wait <= 0) {
        ask(r.root, s);
      } else {
        const pending = s;
        const root = r.root;
        s.timer = setTimeout(() => {
          pending.timer = null;
          if (alive.current) ask(root, pending);
        }, wait);
      }
    }
  }, [repos, tabId]);

  // Once the review is gone, focus goes back to the row that opened it.
  const shown = review !== null;
  useEffect(() => {
    if (shown) {
      wasOpen.current = true;
    } else if (wasOpen.current) {
      wasOpen.current = false;
      opener.current?.focus();
    }
  }, [shown]);

  const tasks = useMemo(() => {
    const lists: RepoCommits[] = repos.flatMap((r) => {
      const got = results[r.root];
      return got && "list" in got ? [{ root: r.root, name: r.name, commits: got.list.commits }] : [];
    });
    return groupTasks(lists);
  }, [repos, results]);
  // Story TT4: the tasks the search finds, still newest first; again only on new tasks or a new query.
  const found = useMemo(() => tasks.filter((t) => taskMatches(t, query)), [tasks, query]);
  const sought = query.trim();

  const failed = repos.flatMap((r) => {
    const got = results[r.root];
    return got && "error" in got ? [{ root: r.root, name: r.name, error: got.error }] : [];
  });
  const capped = repos.filter((r) => {
    const got = results[r.root];
    return got && "list" in got && got.list.capped;
  });
  const answered = repos.every((r) => results[r.root]);
  const openReview = (row: HTMLElement, t: Task) => {
    opener.current = row;
    setReview(t);
  };

  return (
    <div className="it-trail">
      <div className="it-search">
        <input className="ct-filter" type="search" aria-label="Search tasks" placeholder="Search tasks" spellCheck={false}
          value={query} onChange={(e) => setQuery(e.target.value)}
          // Esc clears the box and stays in it; the app's own Esc (back to the terminal) only on an empty box.
          onKeyDown={(e) => {
            if (e.key !== "Escape" || !query) return;
            e.preventDefault();
            e.stopPropagation();
            setQuery("");
          }} />
      </div>
      {failed.map((f) => (
        <p key={f.root} className="ct-panel__note it-note" role="alert">{`Can't list ${f.name}'s commits: ${f.error}`}</p>
      ))}
      {capped.map((r) => (
        <p key={r.root} className="ct-panel__note it-note">{`Showing the last ${COMMITS_MAX} commits of ${r.name}`}</p>
      ))}
      <ul className="it-list" aria-label="Tasks">
        {found.map((t) => (
          <li key={t.key}>
            <button
              type="button"
              className="it-task"
              title="Review the task's files"
              onClick={(e) => openReview(e.currentTarget, t)}
              // Enter as a click (a button's own activation), stated so every webview, and the tests, see it.
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                openReview(e.currentTarget, t);
              }}
            >
              <span className="it-task__head">
                {t.story && <span className="it-badge">{t.story}</span>}
                <span className="it-task__title">{t.title}</span>
              </span>
              <span className="it-task__meta">
                <span className="it-task__repos">{t.repos.map((r) => r.name).join(", ")}</span>
                <span>{t.commits.length === 1 ? "1 commit" : `${t.commits.length} commits`}</span>
                <span className="it-counts">{counts(t.added, t.removed)}</span>
                <span className="it-time" title={new Date(t.when).toLocaleString()}>{relativeTime(t.when, now)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {answered && failed.length === 0 && tasks.length === 0 && (
        <p className="ct-panel__note">{`No commits in the last ${TASK_DAYS} days`}</p>
      )}
      {tasks.length > 0 && found.length === 0 && (
        <p className="ct-panel__note" role="status">{`No tasks match "${sought}"`}</p>
      )}
      {review && (
        <Suspense fallback={null}>
          <TaskReview
            key={review.key}
            tabId={tabId}
            // The task as listed now (a new commit shows), or as it was clicked if it has left the list.
            task={tasks.find((t) => t.key === review.key) ?? review}
            onClose={() => setReview(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
