import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

/**
 * Story IT1: the Code trail panel's Task trail view (named so by story TT1),
 * the code changes per task (a story, from its commits). The backend's `trail_tasks` and
 * `trail_commit_diff` (`src-tauri/src/task_trail.rs`) are mocked here; each
 * describe is one acceptance criterion, named as the story names it.
 */

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  // What the mocked trail reports for the panel: its repositories' statuses, and the files it was asked to open.
  changes: [] as { root: string; name: string; files: unknown[] }[],
  opened: [] as { root: string; path: string }[],
}));

vi.mock("../CodeTrailTab", async () => {
  const { useEffect } = await import("react");
  return {
    default: ({ tabId, onChanges }: {
      tabId: string;
      onChanges?: (c: { repos: typeof h.changes; open: (p: { root: string; path: string }) => void }) => void;
    }) => {
      useEffect(() => { onChanges?.({ repos: h.changes, open: (p) => h.opened.push(p) }); }, [onChanges, tabId]);
      return <button>{`trail ${tabId}`}</button>;
    },
  };
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (h.handlers[cmd]) return h.handlers[cmd](args);
    throw new Error(`unexpected command: ${cmd}`);
  }),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
  },
}));
vi.mock("@monaco-editor/react", () => import("../../editor/__tests__/monacoStub"));
vi.mock("../../editor/monacoSetup", () => ({}));
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import { stub, findMountedEditor, type FakeEditor } from "../../editor/__tests__/monacoStub";
import TrailPanel from "../TrailPanel";
import TaskTrail from "../TaskTrail";
import type { ChangedFile } from "../../../lib/changes";
import type { TaskCommit, TaskList } from "../../../lib/taskTrail";

beforeAll(async () => {
  await import("../../viewer/CodeView");
});

const HOUR = 3_600_000;
const ago = (ms: number) => Date.now() - ms;
const changed = (path: string, status: string, added: number, removed: number): ChangedFile => ({
  path, oldPath: null, status, added, removed, binary: false, mtimeMs: ago(1000), createdMs: null,
});
const API_SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const commits: Record<string, TaskCommit[]> = {
  "/code/api": [
    {
      sha: API_SHA, when: ago(2 * HOUR), subject: "feat: the api side (story FS4)", story: "FS4",
      files: [
        { path: "src/a.ts", oldPath: null, added: 2, removed: 0, binary: false },
        { path: "src/b.ts", oldPath: null, added: 1, removed: 1, binary: false },
      ],
    },
    { sha: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432", when: ago(5 * HOUR), subject: "chore: tidy", story: null, files: [{ path: "README.md", oldPath: null, added: 1, removed: 0, binary: false }] },
  ],
  "/code/web": [
    { sha: "0011223344556677889900112233445566778899", when: ago(3 * HOUR), subject: "feat: the web side (story FS4)", story: "FS4", files: [{ path: "src/w.ts", oldPath: null, added: 4, removed: 0, binary: false }] },
  ],
};
const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -40,3 +40,4 @@",
  " keep 40",
  "+new 41",
  "+new 42",
  " keep 42",
  "diff --git a/src/b.ts b/src/b.ts",
  "--- a/src/b.ts",
  "+++ b/src/b.ts",
  "@@ -1,1 +1,1 @@",
  "-b old",
  "+b new",
  "",
].join("\n");

const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);
const lastEditor = (): FakeEditor => stub.editors[stub.editors.length - 1];
/** The task rows (story TT1: a click opens the review; "Show commits" beside each expands it). */
const taskRows = async () => [...(await screen.findByRole("list", { name: "Tasks" })).querySelectorAll<HTMLButtonElement>(".it-task")];
const showCommits = (row: HTMLElement) => within(row.closest("li") as HTMLElement).getByRole("button", { name: "Show commits" });
const API = { root: "/code/api", name: "api", files: [] as ChangedFile[] };
const WEB = { root: "/code/web", name: "web", files: [] as ChangedFile[] };

beforeEach(() => {
  cleanup();
  stub.reset();
  h.opened = [];
  h.changes = [];
  vi.mocked(invoke).mockClear();
  h.handlers = {
    trail_tasks: async ({ root }) => ({ commits: commits[String(root)] ?? [], capped: false }) satisfies TaskList,
    trail_commit_diff: async () => ({ diff: DIFF, truncated: false }),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("it1_view_tab", () => {
  it("it1_view_tab: the views are Code trail, Task trail, Pull requests and Recent; Task trail lists the tasks", async () => {
    h.changes = [API, WEB];
    render(<TrailPanel tabId="a" folder="/code/api" />);
    const tabs = screen.getByRole("tablist", { name: "Right panel view" });
    expect(within(tabs).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Code trail", "Task trail", "Pull requests", "Recent"]);
    // Nothing is asked until the view shows.
    expect(calls("trail_tasks")).toEqual([]);

    fireEvent.click(screen.getByRole("tab", { name: "Task trail" }));
    expect(screen.getByRole("tab", { name: "Task trail" }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(calls("trail_tasks")).toEqual([{ tabId: "a", root: "/code/api" }, { tabId: "a", root: "/code/web" }]));
    await waitFor(async () => expect(await taskRows()).toHaveLength(2));
    const [fs4, tidy] = await taskRows();
    // FS4 across both repositories: badge, title (its newest commit's), repositories, commits, +/−, time.
    expect(fs4.querySelector(".it-badge")?.textContent).toBe("FS4");
    expect(fs4.querySelector(".it-task__title")?.textContent).toBe("feat: the api side (story FS4)");
    expect(fs4.querySelector(".it-task__repos")?.textContent).toBe("api, web");
    expect(fs4.textContent).toContain("2 commits");
    expect(fs4.querySelector(".it-counts")?.textContent).toBe("+7 −1");
    expect(fs4.querySelector(".it-time")?.textContent).toBe("2h");
    // A commit with no story: no badge, its own task.
    expect(tidy.querySelector(".it-badge")).toBeNull();
    expect(tidy.querySelector(".it-task__title")?.textContent).toBe("chore: tidy");
    expect(tidy.textContent).toContain("1 commit");
    expect(tidy.querySelector(".it-counts")?.textContent).toBe("+1 −0");
    expect(tidy.querySelector(".it-time")?.textContent).toBe("5h");
    // The trail stays mounted under it.
    expect(screen.getByText("trail a", { selector: "button" }).closest("[hidden]")).not.toBeNull();
  });

  it("it1_view_tab: a new status from a repository asks for its commits again, at most once every 2 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const view = render(<TaskTrail tabId="t1" repos={[API, WEB]} onOpen={() => {}} />);
    await waitFor(() => expect(calls("trail_tasks")).toHaveLength(2));
    // api reports twice within 2 s; web's status is the same list (not a new report).
    view.rerender(<TaskTrail tabId="t1" repos={[{ ...API, files: [] }, WEB]} onOpen={() => {}} />);
    view.rerender(<TaskTrail tabId="t1" repos={[{ ...API, files: [] }, WEB]} onOpen={() => {}} />);
    await act(async () => {});
    expect(calls("trail_tasks")).toHaveLength(2);
    await act(async () => { vi.advanceTimersByTime(2000); });
    await waitFor(() => expect(calls("trail_tasks")).toHaveLength(3));
    expect(calls("trail_tasks")[2]).toEqual({ tabId: "t1", root: "/code/api" });
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(calls("trail_tasks")).toHaveLength(3);
    // Unmounted: a pending ask never runs.
    view.rerender(<TaskTrail tabId="t1" repos={[{ ...API, files: [] }, WEB]} onOpen={() => {}} />);
    view.rerender(<TaskTrail tabId="t1" repos={[{ ...API, files: [] }, WEB]} onOpen={() => {}} />);
    view.unmount();
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(calls("trail_tasks")).toHaveLength(4);
  });
});

describe("it1_uncommitted_on_top", () => {
  it("it1_uncommitted_on_top: \"Not committed yet\" lists the uncommitted files above the tasks; a click opens one as Recent does", async () => {
    h.changes = [
      { ...API, files: [changed("src/new.ts", "A", 3, 0), changed("src/a.ts", "M", 1, 2)] },
      { ...WEB, files: [changed("src/gone.ts", "D", 0, 4)] },
    ];
    render(<TrailPanel tabId="a" folder="/code/api" />);
    fireEvent.click(screen.getByRole("tab", { name: "Task trail" }));
    const top = screen.getByRole("region", { name: "Not committed yet" });
    const files = within(top).getAllByRole("button");
    expect(files.map((b) => b.getAttribute("title"))).toEqual(["src/new.ts", "src/a.ts", "src/gone.ts"]);
    expect(files[0].querySelector(".it-counts")?.textContent).toBe("+3 −0");
    expect(files[2].textContent).toContain("web");
    // Above the tasks.
    const tasks = await screen.findByRole("list", { name: "Tasks" });
    expect(top.compareDocumentPosition(tasks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(files[1]);
    expect(h.opened).toEqual([{ root: "/code/api", path: "src/a.ts" }]);
  });

  it("it1_uncommitted_on_top: with nothing uncommitted there is no such section", async () => {
    render(<TaskTrail tabId="t1" repos={[API]} onOpen={() => {}} />);
    await taskRows();
    expect(screen.queryByRole("region", { name: "Not committed yet" })).toBeNull();
  });
});

describe("it1_commit_dialog", () => {
  it("it1_commit_dialog: a task, then a commit, shows its files; a file opens the dialog on its diff; Esc closes it and focus goes back", async () => {
    render(<TaskTrail tabId="t1" repos={[API]} onOpen={() => {}} />);
    await waitFor(async () => expect(await taskRows()).toHaveLength(2));
    const [fs4] = await taskRows();
    fireEvent.click(showCommits(fs4));
    expect(showCommits(fs4).getAttribute("aria-expanded")).toBe("true");
    const commitRow = within(screen.getByRole("list", { name: "Commits of FS4" })).getByRole("button");
    expect(commitRow.textContent).toContain("a1b2c3d");
    expect(commitRow.textContent).toContain("feat: the api side (story FS4)");
    expect(commitRow.textContent).toContain("2h");
    fireEvent.click(commitRow);
    const fileList = screen.getByRole("list", { name: "Files of a1b2c3d" });
    const fileRows = within(fileList).getAllByRole("button");
    expect(fileRows.map((b) => [b.getAttribute("title"), b.querySelector(".it-counts")?.textContent])).toEqual([
      ["src/a.ts", "+2 −0"], ["src/b.ts", "+1 −1"],
    ]);

    fireEvent.click(fileRows[1]);
    const dialog = await screen.findByRole("dialog", { name: /feat: the api side/ });
    expect(calls("trail_commit_diff")).toEqual([{ tabId: "t1", root: "/code/api", sha: API_SHA }]);
    const head = dialog.querySelector(".pr-dialog__head") as HTMLElement;
    expect(head.textContent).toContain("a1b2c3d");
    expect(head.textContent).toContain("api");
    expect(head.textContent).toContain("2h");
    const files = await within(dialog).findByRole("list", { name: "Changed files" });
    expect(within(files).getAllByRole("button").map((b) => [b.getAttribute("title"), b.getAttribute("aria-current")])).toEqual([
      ["src/a.ts", null], ["src/b.ts", "true"],
    ]);
    await findMountedEditor();
    await waitFor(() => expect(lastEditor().getValue()).toBe("@@ -1,1 +1,1 @@\n-b old\n+b new"));
    expect(within(dialog).queryByText("Showing the first 2 MB of this commit")).toBeNull();
    // Another file of the commit.
    fireEvent.click(within(files).getByRole("button", { name: /src\/a\.ts/ }));
    await waitFor(() => expect(lastEditor().getValue()).toBe("@@ -40,3 +40,4 @@\n keep 40\n+new 41\n+new 42\n keep 42"));

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(fileRows[1]);
    // It reads only.
    expect(new Set(vi.mocked(invoke).mock.calls.map((c) => c[0]))).toEqual(new Set(["trail_tasks", "trail_commit_diff"]));
  });

  it("it1_commit_dialog: Close closes it too; a cut patch says so", async () => {
    h.handlers.trail_commit_diff = async () => ({ diff: DIFF, truncated: true });
    render(<TaskTrail tabId="t1" repos={[API]} onOpen={() => {}} />);
    await waitFor(async () => expect(await taskRows()).toHaveLength(2));
    fireEvent.click(showCommits((await taskRows())[0]));
    fireEvent.click(within(screen.getByRole("list", { name: "Commits of FS4" })).getByRole("button"));
    const file = within(screen.getByRole("list", { name: "Files of a1b2c3d" })).getAllByRole("button")[0];
    fireEvent.click(file);
    const dialog = await screen.findByRole("dialog", { name: /feat: the api side/ });
    expect(await within(dialog).findByText("Showing the first 2 MB of this commit")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(file);
  });
});

describe("it1_errors_and_empty", () => {
  it("it1_errors_and_empty: a failing repository shows its line while another still lists", async () => {
    h.handlers.trail_tasks = async ({ root }) => {
      if (root === "/code/api") throw "git log failed in /code/api";
      return { commits: commits[String(root)], capped: false };
    };
    render(<TaskTrail tabId="t1" repos={[API, WEB]} onOpen={() => {}} />);
    expect(await screen.findByText("Can't list api's commits: git log failed in /code/api")).toBeTruthy();
    await waitFor(async () => expect(await taskRows()).toHaveLength(1));
    expect((await taskRows())[0].querySelector(".it-task__title")?.textContent).toBe("feat: the web side (story FS4)");
    expect(screen.queryByText("No commits in the last 14 days")).toBeNull();
  });

  it("it1_errors_and_empty: a repository the trail knows only from the session's edits shows no commits, and no error", async () => {
    // The backend refuses a root the tab has only through its ledger (`it1_roots`).
    h.handlers.trail_tasks = async ({ root }) => {
      if (root === "/code/api") throw "Not a repository of this Code trail: /code/api";
      return { commits: commits[String(root)], capped: false };
    };
    render(<TaskTrail tabId="t1" repos={[API, WEB]} onOpen={() => {}} />);
    await waitFor(async () => expect(await taskRows()).toHaveLength(1));
    expect(screen.queryByText(/Can't list/)).toBeNull();
  });

  it("it1_errors_and_empty: no commits says so", async () => {
    h.handlers.trail_tasks = async () => ({ commits: [], capped: false });
    render(<TaskTrail tabId="t1" repos={[API, WEB]} onOpen={() => {}} />);
    expect(await screen.findByText("No commits in the last 14 days")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("it1_errors_and_empty: a capped repository adds its note", async () => {
    h.handlers.trail_tasks = async ({ root }) => ({ commits: commits[String(root)], capped: root === "/code/api" });
    render(<TaskTrail tabId="t1" repos={[API, WEB]} onOpen={() => {}} />);
    expect(await screen.findByText("Showing the last 200 commits of api")).toBeTruthy();
    expect(screen.queryByText("Showing the last 200 commits of web")).toBeNull();
  });
});
