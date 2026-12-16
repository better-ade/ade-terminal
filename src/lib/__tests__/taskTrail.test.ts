import { describe, expect, it } from "vitest";
import { groupTasks, type TaskCommit, type TaskFile } from "../taskTrail";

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
