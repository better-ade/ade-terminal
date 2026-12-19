import { invoke } from "@tauri-apps/api/core";

/**
 * Story IT1 (`.ade/context/code-trail.md`, "Implementation"): the Code trail
 * panel's Implementation view, the code changes per task. A task is a story:
 * the commits whose subject names it ("(story FS4)"), across the trail's
 * repositories; a commit that names none is a task of its own.
 */

/** A file a commit changed, from `git log --numstat -M` (a rename keeps its old path; a binary file counts 0). */
export interface TaskFile {
  path: string;
  oldPath: string | null;
  added: number;
  removed: number;
  binary: boolean;
}

/** One commit: `when` is its committer time in ms; `story` the id its subject names, or null. */
export interface TaskCommit {
  sha: string;
  when: number;
  subject: string;
  story: string | null;
  files: TaskFile[];
}

/** `trail_tasks`: a repository's commits of the window, newest first; `capped` when `COMMITS_MAX` came back. */
export interface TaskList {
  commits: TaskCommit[];
  capped: boolean;
}

/** `trail_commit_diff`: the commit's patch, cut at 2 MB (`truncated`). */
export interface CommitDiff {
  diff: string;
  truncated: boolean;
}

/** The window the backend reads, and the commits it lists at most per repository. */
export const TASK_DAYS = 14;
export const COMMITS_MAX = 200;
/** A repository's commits are asked again at most this often, on a new status from the trail. */
export const TASKS_REFRESH_MS = 2000;

export const listTasks = (tabId: string, root: string) => invoke<TaskList>("trail_tasks", { tabId, root });
export const commitDiff = (tabId: string, root: string, sha: string) => invoke<CommitDiff>("trail_commit_diff", { tabId, root, sha });

/** The first 7 characters of a sha. */
export const shortSha = (sha: string) => sha.slice(0, 7);

/** A repository and the commits `trail_tasks` gave for it. */
export interface RepoCommits {
  root: string;
  name: string;
  commits: TaskCommit[];
}

/** A task's commit, with the repository it is in. */
export interface TaskCommitIn extends TaskCommit {
  root: string;
  repo: string;
}

export interface Task {
  /** Unique among the tasks: the story's id, or the commit's repository and sha. */
  key: string;
  story: string | null;
  /** Its newest commit's subject. */
  title: string;
  /** Its newest commit's time. */
  when: number;
  /** Newest first. */
  commits: TaskCommitIn[];
  /** The repositories of its commits, in the order they first come. */
  repos: { root: string; name: string }[];
  /** Its files, each counted once per repository, and its added and removed lines. */
  files: number;
  added: number;
  removed: number;
}

/**
 * Story IT1: every repository's commits folded into tasks. One task per story
 * id, across repositories; one per commit with no story. A task's commits are
 * newest first, and the tasks are ordered by their newest commit (ties keep the
 * order the commits came in).
 */
export function groupTasks(repos: readonly RepoCommits[]): Task[] {
  const all: TaskCommitIn[] = repos.flatMap((r) => r.commits.map((c) => ({ ...c, root: r.root, repo: r.name })));
  // A stable sort: newest first, git's order among equal times.
  all.sort((a, b) => b.when - a.when);
  const tasks = new Map<string, TaskCommitIn[]>();
  for (const c of all) {
    const key = c.story !== null ? `story\0${c.story}` : `commit\0${c.root}\0${c.sha}`;
    const list = tasks.get(key);
    if (list) list.push(c);
    else tasks.set(key, [c]);
  }
  return [...tasks].map(([key, commits]) => {
    const [newest] = commits;
    const repos: Task["repos"] = [];
    const files = new Set<string>();
    let added = 0;
    let removed = 0;
    for (const c of commits) {
      if (!repos.some((r) => r.root === c.root)) repos.push({ root: c.root, name: c.repo });
      for (const f of c.files) {
        files.add(`${c.root}\0${f.path}`);
        added += f.added;
        removed += f.removed;
      }
    }
    return { key, story: newest.story, title: newest.subject, when: newest.when, commits, repos, files: files.size, added, removed };
  });
}

/**
 * Story TT4: whether `task` holds every word of `query` (the Task trail's
 * "Search tasks" box). Words are split on whitespace; case is ignored. A word
 * is found inside the story id, the title, any commit's subject, any
 * repository name, or any file path or old path of its commits; or at the
 * start of any commit's sha. An empty or blank query matches every task.
 */
export function taskMatches(task: Task, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  // One text, one field per line: a word has no whitespace, so it never runs from one field into the next.
  const text = [
    task.story ?? "",
    task.title,
    ...task.repos.map((r) => r.name),
    ...task.commits.flatMap((c) => [c.subject, ...c.files.flatMap((f) => (f.oldPath === null ? [f.path] : [f.path, f.oldPath]))]),
  ].join("\n").toLowerCase();
  const shas = task.commits.map((c) => c.sha.toLowerCase());
  return words.every((w) => text.includes(w) || shas.some((s) => s.startsWith(w)));
}

/** Story TT1: one commit's part of a task's file: the commit, the path the file had in it, and whether git saw it as binary. */
export interface TaskFilePart {
  commit: TaskCommitIn;
  path: string;
  binary: boolean;
}

/** Story TT1: a file a task touched, once per repository and path. */
export interface TaskFileIn {
  root: string;
  repo: string;
  /** Its newest path. */
  path: string;
  /** The path it had before the task first renamed it, or null. */
  oldPath: string | null;
  added: number;
  removed: number;
  /** Any of its commits saw it as binary. */
  binary: boolean;
  /** The task's commits that touched it, oldest first. */
  commits: TaskFilePart[];
}

/** Story TT1: the review's ticks, app-wide (`PERSISTED_KEYS`): a JSON list of `reviewKey`s. */
export const TASK_REVIEWED_KEY = "ade-task-reviewed";

/** Story TT1: a tick's key: the repository, the path, and the newest sha that touched the file in the task. */
export const reviewKey = (f: TaskFileIn) => `${f.root}\0${f.path}\0${f.commits[f.commits.length - 1]?.commit.sha ?? ""}`;

const byBytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Story TT1: every file `task` touched, once per repository and path, with
 * its summed lines and the commits that touched it, oldest first. A file
 * renamed within the task is listed under its newest path. Ordered by
 * repository (the task's order), then by path.
 */
export function taskFiles(task: Task): TaskFileIn[] {
  const files = new Map<string, TaskFileIn>();
  // The task's commits are newest first; a file's story is told oldest first.
  for (let i = task.commits.length - 1; i >= 0; i--) {
    const c = task.commits[i];
    for (const f of c.files) {
      const key = `${c.root}\0${f.path}`;
      let file = files.get(key);
      if (!file && f.oldPath !== null) {
        // Renamed here: the file this task already has under its old path moves to the new one.
        const from = `${c.root}\0${f.oldPath}`;
        const before = files.get(from);
        if (before) {
          files.delete(from);
          before.oldPath ??= before.path;
          before.path = f.path;
          if (before.oldPath === before.path) before.oldPath = null;
          files.set(key, before);
          file = before;
        }
      }
      if (!file) {
        file = { root: c.root, repo: c.repo, path: f.path, oldPath: f.oldPath, added: 0, removed: 0, binary: false, commits: [] };
        files.set(key, file);
      }
      file.added += f.added;
      file.removed += f.removed;
      file.binary ||= f.binary;
      file.commits.push({ commit: c, path: f.path, binary: f.binary });
    }
  }
  const order = new Map(task.repos.map((r, i) => [r.root, i]));
  return [...files.values()].sort((a, b) => (order.get(a.root) ?? 0) - (order.get(b.root) ?? 0) || byBytes(a.path, b.path));
}
