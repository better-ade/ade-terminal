import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import CommitDialog from "./CommitDialog";
import type { RecentRepo } from "./RecentFiles";
import type { TrailPick } from "./RepoSections";
import { relativeTime } from "../../lib/changes";
import {
  COMMITS_MAX, groupTasks, listTasks, shortSha, TASK_DAYS, TASKS_REFRESH_MS,
  type RepoCommits, type Task, type TaskCommitIn, type TaskList,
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
const commitKey = (c: TaskCommitIn) => `${c.root}\0${c.sha}`;

/**
 * Story IT1 (`.ade/context/code-trail.md`, "Task trail"): the Code trail
 * panel's Task trail view (story TT1 named it), the code changes per task. It asks
 * `trail_tasks` for each repository the trail reports, and again when the
 * trail reports a new status for it, at most once every `TASKS_REFRESH_MS`.
 * The uncommitted files come first ("Not committed yet") and open through the
 * trail (`onOpen`), as Recent's do. A click on a task opens `TaskReview` on
 * all its files (story TT1); its "Show commits" control expands it to its
 * commits, a commit to its files, and a file opens `CommitDialog` on that
 * commit. Reads only.
 */
export default function TaskTrail({
  tabId, repos, onOpen,
}: { tabId: string; repos: readonly RecentRepo[]; onOpen: (pick: TrailPick) => void }) {
  const [results, setResults] = useState<Record<string, Result>>({});
  const [openTasks, setOpenTasks] = useState<ReadonlySet<string>>(new Set());
  const [openCommits, setOpenCommits] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<{ commit: TaskCommitIn; path: string } | null>(null);
  const [review, setReview] = useState<Task | null>(null);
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

  // Once a dialog is gone, focus goes back to the row that opened it.
  const shown = dialog !== null || review !== null;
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

  const many = repos.length > 1;
  const uncommitted = repos.flatMap((r) => r.files.map((file) => ({ root: r.root, repo: r.name, file })));
  const failed = repos.flatMap((r) => {
    const got = results[r.root];
    return got && "error" in got ? [{ root: r.root, name: r.name, error: got.error }] : [];
  });
  const capped = repos.filter((r) => {
    const got = results[r.root];
    return got && "list" in got && got.list.capped;
  });
  const answered = repos.every((r) => results[r.root]);
  const toggle = (set: (f: (s: ReadonlySet<string>) => ReadonlySet<string>) => void, key: string) =>
    set((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div className="it-trail">
      {uncommitted.length > 0 && (
        <section className="it-section" aria-label="Not committed yet">
          <h3 className="pr-group__name">Not committed yet</h3>
          <ul className="it-list">
            {uncommitted.map((u) => (
              <li key={`${u.root}\0${u.file.path}`}>
                <button type="button" className="it-file" title={u.file.path} onClick={() => onOpen({ root: u.root, path: u.file.path })}>
                  <span className={`it-file__path ct-st-${u.file.status}`}>{u.file.path}</span>
                  {many && <span className="it-repo">{u.repo}</span>}
                  <span className="it-counts">{u.file.binary ? "binary" : counts(u.file.added, u.file.removed)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {failed.map((f) => (
        <p key={f.root} className="ct-panel__note it-note" role="alert">{`Can't list ${f.name}'s commits: ${f.error}`}</p>
      ))}
      {capped.map((r) => (
        <p key={r.root} className="ct-panel__note it-note">{`Showing the last ${COMMITS_MAX} commits of ${r.name}`}</p>
      ))}
      <ul className="it-list" aria-label="Tasks">
        {tasks.map((t) => {
          const open = openTasks.has(t.key);
          return (
            <li key={t.key}>
              <div className="it-task-row">
                <button
                  type="button"
                  className="it-task__more"
                  aria-label="Show commits"
                  title="Show commits"
                  aria-expanded={open}
                  onClick={() => toggle(setOpenTasks, t.key)}
                >
                  {open ? "▾" : "▸"}
                </button>
                <button
                  type="button"
                  className="it-task"
                  title="Review the task's files"
                  onClick={(e) => {
                    opener.current = e.currentTarget;
                    setReview(t);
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
              </div>
              {open && (
                <ul className="it-list it-list--nested" aria-label={`Commits of ${t.story ?? t.title}`}>
                  {t.commits.map((c) => {
                    const ck = commitKey(c);
                    const short = shortSha(c.sha);
                    const shown = openCommits.has(ck);
                    return (
                      <li key={ck}>
                        <button type="button" className="it-commit" title={`${c.repo} ${c.sha}`} aria-expanded={shown} onClick={() => toggle(setOpenCommits, ck)}>
                          <span className="it-sha">{short}</span>
                          <span className="it-commit__subject">{c.subject}</span>
                          {many && <span className="it-repo">{c.repo}</span>}
                          <span className="it-time">{relativeTime(c.when, now)}</span>
                        </button>
                        {shown && (
                          <ul className="it-list it-list--nested" aria-label={`Files of ${short}`}>
                            {c.files.map((f) => (
                              <li key={f.path}>
                                <button
                                  type="button"
                                  className="it-file"
                                  title={f.path}
                                  onClick={(e) => {
                                    opener.current = e.currentTarget;
                                    setDialog({ commit: c, path: f.path });
                                  }}
                                >
                                  <span className="it-file__path">{f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}</span>
                                  <span className="it-counts">{f.binary ? "binary" : counts(f.added, f.removed)}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {answered && failed.length === 0 && tasks.length === 0 && uncommitted.length === 0 && (
        <p className="ct-panel__note">{`No commits in the last ${TASK_DAYS} days`}</p>
      )}
      {dialog && (
        <CommitDialog
          key={`${commitKey(dialog.commit)}\0${dialog.path}`}
          tabId={tabId}
          commit={dialog.commit}
          path={dialog.path}
          onClose={() => setDialog(null)}
        />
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
