import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

/**
 * Story IT1: the Code trail panel's Task trail view (named so by story TT1),
 * the code changes per task (a story, from its commits). The backend's `trail_tasks` and
 * `trail_commit_diff` (`src-tauri/src/task_trail.rs`) are mocked here; each
 * describe is one acceptance criterion, named as the story names it. Story TT3
 * made the view list only tasks: IT1's "Not committed yet" and commit dialog
 * cases went with them, and its `tt3_*` cases are here.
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
import { stub } from "../../editor/__tests__/monacoStub";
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
/** The task rows (story TT1: a click opens the review). */
const taskRows = async () => [...(await screen.findByRole("list", { name: "Tasks" })).querySelectorAll<HTMLButtonElement>(".it-task")];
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

describe("tt3_tasks_only", () => {
  it("tt3_tasks_only: with uncommitted files and tasks, the view shows only the task rows: no \"Not committed yet\", no file path, no .it-file", async () => {
    h.changes = [
      { ...API, files: [changed("src/new.ts", "A", 3, 0), changed("src/a.ts", "M", 1, 2)] },
      { ...WEB, files: [changed("src/gone.ts", "D", 0, 4)] },
    ];
    render(<TrailPanel tabId="a" folder="/code/api" />);
    fireEvent.click(screen.getByRole("tab", { name: "Task trail" }));
    await waitFor(async () => expect(await taskRows()).toHaveLength(2));
    const rows = await taskRows();
    const view = rows[0].closest(".it-trail") as HTMLElement;
    expect(screen.queryByRole("region", { name: "Not committed yet" })).toBeNull();
    expect(view.textContent).not.toContain("Not committed yet");
    expect(view.querySelector(".it-file")).toBeNull();
    // No file path: not the uncommitted ones, nor the tasks' own (those are in the review).
    for (const path of ["src/new.ts", "src/a.ts", "src/gone.ts", "src/b.ts", "src/w.ts", "README.md"]) {
      expect(view.textContent).not.toContain(path);
      expect(view.querySelector(`[title="${path}"]`)).toBeNull();
    }
    // The task rows are the view's only controls.
    expect(within(view).getAllByRole("button")).toEqual(rows);
  });

  it("tt3_tasks_only: no row has a \"Show commits\" control or anything aria-expanded; a click on a row opens TaskReview on that task, and Enter does too", async () => {
    render(<TaskTrail tabId="t1" repos={[API, WEB]} />);
    await waitFor(async () => expect(await taskRows()).toHaveLength(2));
    const [fs4, tidy] = await taskRows();
    const view = fs4.closest(".it-trail") as HTMLElement;
    expect(within(view).queryByRole("button", { name: "Show commits" })).toBeNull();
    expect(within(view).queryByTitle("Show commits")).toBeNull();
    expect(view.querySelector("[aria-expanded]")).toBeNull();
    const reviewFiles = () =>
      within(screen.getByRole("listbox", { name: "Task files" })).getAllByRole("option").map((o) => o.querySelector(".tr-file__path")?.textContent);

    // A click: the review of that task, all its files.
    fireEvent.click(fs4);
    const review = await screen.findByRole("dialog", { name: /feat: the api side \(story FS4\)/ });
    expect(reviewFiles()).toEqual(["src/a.ts", "src/b.ts", "src/w.ts"]);
    fireEvent.keyDown(review, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(fs4);

    // Enter on a focused row: the review of that task.
    tidy.focus();
    fireEvent.keyDown(tidy, { key: "Enter" });
    await screen.findByRole("dialog", { name: /chore: tidy/ });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(reviewFiles()).toEqual(["README.md"]);
  });
});

describe("tt3_empty_note", () => {
  it("tt3_empty_note: with uncommitted files and no commits, the view says \"No commits in the last 14 days\"", async () => {
    h.handlers.trail_tasks = async () => ({ commits: [], capped: false });
    render(<TaskTrail tabId="t1" repos={[
      { ...API, files: [changed("src/new.ts", "A", 3, 0), changed("src/a.ts", "M", 1, 2)] },
      { ...WEB, files: [changed("src/gone.ts", "D", 0, 4)] },
    ]} />);
    expect(await screen.findByText("No commits in the last 14 days")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});

describe("tt3_no_commit_dialog", () => {
  it("tt3_no_commit_dialog: there is no CommitDialog module, and no source imports one", () => {
    expect(Object.keys(import.meta.glob("/src/**/CommitDialog*"))).toEqual([]);
    const sources = import.meta.glob<string>(
      ["/src/**/*.{ts,tsx}", "!**/__tests__/**", "!**/*.test.{ts,tsx}"],
      { query: "?raw", import: "default", eager: true },
    );
    expect(Object.keys(sources)).toContain("/src/components/codetrail/TaskTrail.tsx");
    const importers = Object.entries(sources)
      .filter(([, text]) => /(?:from\s*|import\s*\(\s*)["'][^"']*\bCommitDialog(?:\.tsx?)?["']/.test(text))
      .map(([path]) => path);
    expect(importers).toEqual([]);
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

/** Story TT4: the "Search tasks" box at the top of the Task trail. */
describe("tt4_search_filters", () => {
  // A third task, in web only, between FS4 (2 h) and the loose "chore: tidy" (5 h).
  const TT4_COMMIT: TaskCommit = {
    sha: "5566778899aabbccddeeff001122334455667788", when: ago(4 * HOUR), subject: "docs: search notes (story TT4)", story: "TT4",
    files: [{ path: "docs/search.md", oldPath: null, added: 9, removed: 0, binary: false }],
  };
  const withTt4 = () => {
    h.handlers.trail_tasks = async ({ root }) => ({
      commits: root === "/code/web" ? [...commits["/code/web"], TT4_COMMIT] : commits[String(root)] ?? [],
      capped: false,
    });
  };
  const box = () => screen.getByRole("searchbox", { name: "Search tasks" }) as HTMLInputElement;
  const titles = async () => (await taskRows()).map((r) => r.querySelector(".it-task__title")?.textContent);
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  const ALL = ["feat: the api side (story FS4)", "docs: search notes (story TT4)", "chore: tidy"];

  it("tt4_search_filters: typing in \"Search tasks\" leaves only the matching rows, newest first; clearing the box shows them all again", async () => {
    withTt4();
    render(<TaskTrail tabId="t1" repos={[API, WEB]} />);
    await waitFor(async () => expect(await titles()).toEqual(ALL));
    // The Explorer's filter look, above the list.
    const input = box();
    expect(input.className).toBe("ct-filter");
    expect(input.type).toBe("search");
    expect(input.placeholder).toBe("Search tasks");
    expect(input.getAttribute("spellcheck")).toBe("false");
    expect(input.compareDocumentPosition(screen.getByRole("list", { name: "Tasks" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // "api": FS4 (its title and repository) and the loose commit (its repository), newest first; not TT4 (web only).
    type("api");
    expect(await titles()).toEqual(["feat: the api side (story FS4)", "chore: tidy"]);
    // A file path.
    type("README");
    expect(await titles()).toEqual(["chore: tidy"]);
    // Two words: each must match.
    type("fs4 web");
    expect(await titles()).toEqual(["feat: the api side (story FS4)"]);
    // A sha prefix.
    type("5566778");
    expect(await titles()).toEqual(["docs: search notes (story TT4)"]);
    type("");
    expect(await titles()).toEqual(ALL);
  });

  it("tt4_search_filters: the notes stay while searching", async () => {
    h.handlers.trail_tasks = async ({ root }) => {
      if (root === "/code/api") throw "git log failed in /code/api";
      return { commits: commits[String(root)], capped: true };
    };
    render(<TaskTrail tabId="t1" repos={[API, WEB]} />);
    await waitFor(async () => expect(await taskRows()).toHaveLength(1));
    type("zebra");
    expect(screen.getByText("Can't list api's commits: git log failed in /code/api")).toBeTruthy();
    expect(screen.getByText("Showing the last 200 commits of web")).toBeTruthy();
  });
});

describe("tt4_search_no_match", () => {
  const box = () => screen.getByRole("searchbox", { name: "Search tasks" }) as HTMLInputElement;

  it("tt4_search_no_match: with a query and no matching task, the view says No tasks match \"<query>\", not \"No commits in the last 14 days\"", async () => {
    render(<TaskTrail tabId="t1" repos={[API, WEB]} />);
    await waitFor(async () => expect(await taskRows()).toHaveLength(2));
    fireEvent.change(box(), { target: { value: "zebra" } });
    expect(await screen.findByText('No tasks match "zebra"')).toBeTruthy();
    expect(await taskRows()).toEqual([]);
    expect(screen.queryByText("No commits in the last 14 days")).toBeNull();
    // A match again: the note goes.
    fireEvent.change(box(), { target: { value: "tidy" } });
    await waitFor(async () => expect(await taskRows()).toHaveLength(1));
    expect(screen.queryByText(/No tasks match/)).toBeNull();
  });

  it("tt4_search_no_match: with no tasks at all, a query still says \"No commits in the last 14 days\"", async () => {
    h.handlers.trail_tasks = async () => ({ commits: [], capped: false });
    render(<TaskTrail tabId="t1" repos={[API, WEB]} />);
    expect(await screen.findByText("No commits in the last 14 days")).toBeTruthy();
    fireEvent.change(box(), { target: { value: "zebra" } });
    expect(screen.getByText("No commits in the last 14 days")).toBeTruthy();
    expect(screen.queryByText(/No tasks match/)).toBeNull();
  });
});

describe("tt4_search_escape", () => {
  it("tt4_search_escape: Esc in the box clears it, shows every task again, and focus stays in the box", async () => {
    render(<TaskTrail tabId="t1" repos={[API, WEB]} />);
    await waitFor(async () => expect(await taskRows()).toHaveLength(2));
    const input = screen.getByRole("searchbox", { name: "Search tasks" }) as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: "readme" } });
    await waitFor(async () => expect(await taskRows()).toHaveLength(1));
    // The app's own Esc (useKeybindings, on window) would move focus to the terminal: it must not see this one.
    const app = vi.fn();
    window.addEventListener("keydown", app);
    try {
      fireEvent.keyDown(input, { key: "Escape" });
    } finally {
      window.removeEventListener("keydown", app);
    }
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(app).not.toHaveBeenCalled();
    await waitFor(async () => expect(await taskRows()).toHaveLength(2));
  });
});

describe("tt4_search_opens_review", () => {
  it("tt4_search_opens_review: a click on a found task opens TaskReview on that task; closing it returns focus to the row", async () => {
    render(<TaskTrail tabId="t1" repos={[API, WEB]} />);
    await waitFor(async () => expect(await taskRows()).toHaveLength(2));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search tasks" }), { target: { value: "readme" } });
    await waitFor(async () => expect(await taskRows()).toHaveLength(1));
    const [tidy] = await taskRows();
    expect(tidy.querySelector(".it-task__title")?.textContent).toBe("chore: tidy");

    fireEvent.click(tidy);
    const review = await screen.findByRole("dialog", { name: /chore: tidy/ });
    expect(within(screen.getByRole("listbox", { name: "Task files" })).getAllByRole("option").map((o) => o.querySelector(".tr-file__path")?.textContent))
      .toEqual(["README.md"]);
    fireEvent.keyDown(review, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(tidy);
    // The search is still in place.
    expect((screen.getByRole("searchbox", { name: "Search tasks" }) as HTMLInputElement).value).toBe("readme");
    expect(await taskRows()).toEqual([tidy]);
  });
});
