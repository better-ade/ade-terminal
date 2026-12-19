import { describe, expect, it } from "vitest";
import { groupTasks, taskFiles, taskMatches, type TaskCommit, type TaskFile } from "../taskTrail";

/** Story IT1: the pure grouping of the trail's commits into tasks. */

const file = (path: string, added: number, removed: number): TaskFile => ({ path, oldPath: null, added, removed, binary: false });
const commit = (sha: string, when: number, subject: string, story: string | null, files: TaskFile[]): TaskCommit => ({ sha, when, subject, story, files });

describe("it1_group_tasks", () => {
  it("it1_group_tasks: two commits naming FS4, in two repositories, make one task with both repositories", () => {
    const tasks = groupTasks([
      { root: "/code/api", name: "api", commits: [commit("a1", 3000, "feat: api side (story FS4)", "FS4", [file("src/a.rs", 5, 1)])] },
      { root: "/code/web", name: "web", commits: [commit("w1", 2000, "feat: web side (story FS4)", "FS4", [file("src/w.ts", 2, 0)])] },
    ]);
    expect(tasks).toHaveLength(1);
    const [task] = tasks;
    expect(task.story).toBe("FS4");
    expect(task.title).toBe("feat: api side (story FS4)");
    expect(task.repos.map((r) => r.name)).toEqual(["api", "web"]);
    // Its commits, newest first, each keeping its repository.
    expect(task.commits.map((c) => [c.sha, c.root, c.repo])).toEqual([["a1", "/code/api", "api"], ["w1", "/code/web", "web"]]);
    expect(task.when).toBe(3000);
  });

  it("it1_group_tasks: a commit with no story is its own task", () => {
    const tasks = groupTasks([
      { root: "/code/api", name: "api", commits: [
        commit("a2", 5000, "chore: tidy", null, [file("x", 1, 1)]),
        commit("a1", 4000, "fix: typo", null, [file("y", 1, 1)]),
      ] },
    ]);
    expect(tasks.map((t) => [t.story, t.title, t.commits.map((c) => c.sha)])).toEqual([
      [null, "chore: tidy", ["a2"]],
      [null, "fix: typo", ["a1"]],
    ]);
    // The same sha in two repositories is two tasks.
    const twice = groupTasks([
      { root: "/a", name: "a", commits: [commit("s1", 1, "x", null, [])] },
      { root: "/b", name: "b", commits: [commit("s1", 1, "x", null, [])] },
    ]);
    expect(twice).toHaveLength(2);
    expect(new Set(twice.map((t) => t.key)).size).toBe(2);
  });

  it("it1_group_tasks: tasks are ordered by their newest commit, and the totals count each file once per repository", () => {
    const tasks = groupTasks([
      { root: "/code/api", name: "api", commits: [
        commit("a3", 9000, "fix: api again (story PR1)", "PR1", [file("src/a.rs", 2, 2)]),
        commit("a2", 6000, "loose work", null, [file("README.md", 1, 0)]),
        commit("a1", 1000, "feat: api (story PR1)", "PR1", [file("src/a.rs", 10, 0), file("src/b.rs", 4, 1)]),
      ] },
      { root: "/code/web", name: "web", commits: [
        commit("w2", 8000, "feat: web (story RC1)", "RC1", [file("src/a.rs", 3, 0)]),
        commit("w1", 7000, "feat: web too (story PR1)", "PR1", [file("src/a.rs", 1, 0)]),
      ] },
    ]);
    // PR1's newest is 9000, RC1's 8000, the loose commit's 6000.
    expect(tasks.map((t) => t.story ?? t.title)).toEqual(["PR1", "RC1", "loose work"]);
    const pr1 = tasks[0];
    expect(pr1.title).toBe("fix: api again (story PR1)");
    expect(pr1.commits.map((c) => c.sha)).toEqual(["a3", "w1", "a1"]);
    expect(pr1.repos.map((r) => r.name)).toEqual(["api", "web"]);
    // api's src/a.rs (twice) and src/b.rs, web's src/a.rs: three files; the lines all count.
    expect([pr1.files, pr1.added, pr1.removed]).toEqual([3, 17, 3]);
    expect([tasks[1].files, tasks[1].added, tasks[1].removed]).toEqual([1, 3, 0]);
  });
});

/** Story TT1: a task's files, each once, for its review. */
describe("task_files_once", () => {
  const moved = (oldPath: string, path: string, added: number, removed: number): TaskFile => ({ path, oldPath, added, removed, binary: false });
  const binary = (path: string): TaskFile => ({ path, oldPath: null, added: 0, removed: 0, binary: true });

  it("task_files_once: a file three of the task's commits touched is listed once, its totals summed, its commits oldest first", () => {
    const [task] = groupTasks([
      { root: "/code/api", name: "api", commits: [
        commit("a3", 3000, "fix: again (story T1)", "T1", [file("src/a.ts", 1, 1)]),
        commit("a2", 2000, "fix: more (story T1)", "T1", [file("src/a.ts", 2, 0), file("src/b.ts", 1, 0)]),
        commit("a1", 1000, "feat: start (story T1)", "T1", [file("src/a.ts", 5, 0)]),
      ] },
    ]);
    const files = taskFiles(task);
    expect(files.map((f) => [f.root, f.repo, f.path, f.oldPath, f.added, f.removed, f.binary])).toEqual([
      ["/code/api", "api", "src/a.ts", null, 8, 1, false],
      ["/code/api", "api", "src/b.ts", null, 1, 0, false],
    ]);
    expect(files[0].commits.map((p) => [p.commit.sha, p.path])).toEqual([["a1", "src/a.ts"], ["a2", "src/a.ts"], ["a3", "src/a.ts"]]);
    expect(files[1].commits.map((p) => p.commit.sha)).toEqual(["a2"]);
  });

  it("task_files_once: a file is binary if any commit saw it as binary", () => {
    const [task] = groupTasks([
      { root: "/r", name: "r", commits: [
        commit("s2", 2000, "y (story T1)", "T1", [binary("logo.png")]),
        commit("s1", 1000, "x (story T1)", "T1", [file("logo.png", 3, 0)]),
      ] },
    ]);
    const [logo] = taskFiles(task);
    expect([logo.path, logo.binary, logo.added]).toEqual(["logo.png", true, 3]);
    expect(logo.commits.map((p) => [p.commit.sha, p.binary])).toEqual([["s1", false], ["s2", true]]);
  });

  it("task_files_once: two repositories with the same path give two files, by repository in the task's order, then by path", () => {
    const [task] = groupTasks([
      { root: "/code/api", name: "api", commits: [
        commit("a2", 4000, "api again (story T1)", "T1", [file("src/z.ts", 1, 0), file("src/a.ts", 1, 0)]),
      ] },
      { root: "/code/web", name: "web", commits: [
        commit("w1", 3000, "web (story T1)", "T1", [file("src/a.ts", 2, 2), file("README.md", 1, 0)]),
      ] },
    ]);
    expect(task.repos.map((r) => r.name)).toEqual(["api", "web"]);
    expect(taskFiles(task).map((f) => [f.repo, f.path, f.added, f.removed])).toEqual([
      ["api", "src/a.ts", 1, 0],
      ["api", "src/z.ts", 1, 0],
      ["web", "README.md", 1, 0],
      ["web", "src/a.ts", 2, 2],
    ]);
  });

  it("task_files_once: a rename within the task is listed under the newest path, its old path kept, each part with the path it had", () => {
    const [task] = groupTasks([
      { root: "/r", name: "r", commits: [
        commit("s3", 3000, "edit (story T1)", "T1", [file("src/new.ts", 1, 0)]),
        commit("s2", 2000, "move (story T1)", "T1", [moved("src/old.ts", "src/new.ts", 0, 0)]),
        commit("s1", 1000, "add (story T1)", "T1", [file("src/old.ts", 4, 0)]),
      ] },
    ]);
    const files = taskFiles(task);
    expect(files.map((f) => [f.path, f.oldPath, f.added, f.removed])).toEqual([["src/new.ts", "src/old.ts", 5, 0]]);
    expect(files[0].commits.map((p) => [p.commit.sha, p.path])).toEqual([["s1", "src/old.ts"], ["s2", "src/new.ts"], ["s3", "src/new.ts"]]);
    // Renamed in the task's only commit that touched it: its old path is the commit's.
    const [one] = groupTasks([{ root: "/r", name: "r", commits: [commit("m1", 1, "mv (story T2)", "T2", [moved("a.ts", "b.ts", 1, 1)])] }]);
    expect(taskFiles(one).map((f) => [f.path, f.oldPath])).toEqual([["b.ts", "a.ts"]]);
    // Two renames: the path it had before the first.
    const [twice] = groupTasks([{ root: "/r", name: "r", commits: [
      commit("t2", 2, "mv again (story T3)", "T3", [moved("b.ts", "c.ts", 0, 0)]),
      commit("t1", 1, "mv (story T3)", "T3", [moved("a.ts", "b.ts", 0, 0)]),
    ] }]);
    expect(taskFiles(twice).map((f) => [f.path, f.oldPath, f.commits.length])).toEqual([["c.ts", "a.ts", 2]]);
  });
});

/** Story TT4: what the Task trail's "Search tasks" box finds in a task. */
describe("tt4_task_matches", () => {
  const moved = (oldPath: string, path: string): TaskFile => ({ path, oldPath, added: 0, removed: 0, binary: false });
  // Each word below is in one place only: the story id is not in any subject, the repositories' roots are not searched.
  const [task] = groupTasks([
    { root: "/code/hub", name: "Hubapi", commits: [
      commit("deadbeef00112233445566778899aabbccddeeff", 3000, "feat: Search box", "TT4", [moved("src/lib/Seeker.ts", "src/lib/Finder.ts")]),
    ] },
    { root: "/code/site", name: "Portal", commits: [
      commit("c0ffee9988776655443322110000111122223333", 2000, "fix: escape key", "TT4", [file("docs/Guide.md", 1, 0)]),
    ] },
  ]);
  const [loose] = groupTasks([{ root: "/r", name: "r", commits: [commit("0123456789abcdef0123456789abcdef01234567", 1, "chore: tidy", null, [])] }]);

  it("tt4_task_matches: a word is found in the story id, the title, any commit's subject, any repository name, any file path and old path, ignoring case", () => {
    expect(task.story).toBe("TT4");
    expect(task.title).toBe("feat: Search box");
    for (const word of [
      "tt4", // the story id
      "SEARCH", // the title (the newest commit's subject)
      "Escape", // an older commit's subject
      "hubapi", "PORTAL", // the repository names
      "finder.TS", "guide", // the file paths
      "seeker", // a rename's old path
    ]) {
      expect(taskMatches(task, word), word).toBe(true);
    }
    expect(taskMatches(task, "zebra")).toBe(false);
    // A task with no story: nothing reads "null".
    expect(taskMatches(loose, "null")).toBe(false);
    expect(taskMatches(loose, "tidy")).toBe(true);
  });

  it("tt4_task_matches: a sha matches by prefix only, ignoring case", () => {
    expect(taskMatches(task, "deadbeef")).toBe(true);
    expect(taskMatches(task, "DEADBE")).toBe(true);
    expect(taskMatches(task, "c0ffee99")).toBe(true); // an older commit's sha
    expect(taskMatches(task, "deadbeef00112233445566778899aabbccddeeff")).toBe(true);
    // Inside a sha, not at its start.
    expect(taskMatches(task, "beef0011")).toBe(false);
    expect(taskMatches(task, "ee99887766")).toBe(false);
  });

  it("tt4_task_matches: every word must match, wherever each is; an empty or blank query matches everything", () => {
    expect(taskMatches(task, "search escape portal")).toBe(true);
    expect(taskMatches(task, "  tt4\tdeadbeef\n guide ")).toBe(true);
    expect(taskMatches(task, "search zebra")).toBe(false);
    expect(taskMatches(task, "search beef0011")).toBe(false);
    // Words are not phrases: "box escape" is in no one field, but each word is in one.
    expect(taskMatches(task, "box escape")).toBe(true);
    expect(taskMatches(task, "")).toBe(true);
    expect(taskMatches(task, "   \t ")).toBe(true);
    expect(taskMatches(loose, "")).toBe(true);
  });
});
