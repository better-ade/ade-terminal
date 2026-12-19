import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Story TT1: a click on a Task trail row opens `TaskReview`, a review of every
 * file the task changed. The backend's `trail_tasks` and `trail_commit_diff`
 * (`src-tauri/src/task_trail.rs`) are mocked here; each describe is one
 * acceptance criterion, named as the story names it.
 */

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({ handlers: {} as Record<string, Handler> }));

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
import TaskTrail from "../TaskTrail";
import type { ChangedFile } from "../../../lib/changes";
import { TASK_REVIEWED_KEY, type TaskCommit, type TaskList } from "../../../lib/taskTrail";
import { isPersistedKey } from "../../../lib/persistence";

beforeAll(async () => {
  await import("../../viewer/CodeView");
  await import("../TaskReview");
});

const HOUR = 3_600_000;
const ago = (ms: number) => Date.now() - ms;
const sha = (c: string) => c.repeat(40);
const A1 = sha("1");
const A2 = sha("2");
const A3 = sha("3");
const A4 = sha("4");
const W1 = sha("5");
const X1 = sha("6");
const short = (s: string) => s.slice(0, 7);
const text = (path: string, added: number, removed: number) => ({ path, oldPath: null, added, removed, binary: false });

// Task T1: three commits in api (one also changes a binary file) and one in web; a loose commit beside it.
const baseCommits = (): Record<string, TaskCommit[]> => ({
  "/code/api": [
    { sha: A3, when: ago(1 * HOUR), subject: "fix: end (story T1)", story: "T1", files: [text("src/a.ts", 1, 0)] },
    {
      sha: A2, when: ago(3 * HOUR), subject: "fix: middle (story T1)", story: "T1",
      files: [text("src/a.ts", 1, 1), { path: "img/logo.png", oldPath: null, added: 0, removed: 0, binary: true }],
    },
    { sha: A1, when: ago(4 * HOUR), subject: "feat: start (story T1)", story: "T1", files: [text("src/a.ts", 3, 0), text("src/b.ts", 2, 0)] },
    { sha: X1, when: ago(6 * HOUR), subject: "chore: tidy", story: null, files: [text("README.md", 1, 0)] },
  ],
  "/code/web": [
    { sha: W1, when: ago(2 * HOUR), subject: "feat: web (story T1)", story: "T1", files: [text("src/a.ts", 4, 0)] },
  ],
});
let commits = baseCommits();

const patch = (path: string, body: string[]) => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...body];
const DIFFS: Record<string, string> = {
  [A1]: [
    ...patch("src/a.ts", ["@@ -0,0 +1,3 @@", "+a1", "+a2", "+a3"]),
    ...patch("src/b.ts", ["@@ -0,0 +1,2 @@", "+b1", "+b2"]),
    "",
  ].join("\n"),
  [A2]: [
    ...patch("src/a.ts", ["@@ -1,1 +1,1 @@", "-a1", "+a1 changed"]),
    "diff --git a/img/logo.png b/img/logo.png",
    "new file mode 100644",
    "Binary files /dev/null and b/img/logo.png differ",
    "",
  ].join("\n"),
  [A3]: [...patch("src/a.ts", ["@@ -3,0 +4,1 @@", "+a4"]), ""].join("\n"),
  [A4]: [...patch("src/b.ts", ["@@ -2,0 +3,1 @@", "+b3"]), ""].join("\n"),
  [W1]: [...patch("src/a.ts", ["@@ -0,0 +1,4 @@", "+w1", "+w2", "+w3", "+w4"]), ""].join("\n"),
};

/** api's src/a.ts across the task: each commit's part, oldest first, under its sha and subject. */
const API_A_TS = [
  `${short(A1)} feat: start (story T1)`,
  "@@ -0,0 +1,3 @@", "+a1", "+a2", "+a3",
  "",
  `${short(A2)} fix: middle (story T1)`,
  "@@ -1,1 +1,1 @@", "-a1", "+a1 changed",
  "",
  `${short(A3)} fix: end (story T1)`,
  "@@ -3,0 +4,1 @@", "+a4",
].join("\n");

const API = { root: "/code/api", name: "api", files: [] as ChangedFile[] };
const WEB = { root: "/code/web", name: "web", files: [] as ChangedFile[] };

const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);
const lastEditor = (): FakeEditor => stub.editors[stub.editors.length - 1];
/** The Task trail's rows (the buttons that open the review), once listed. */
const taskRows = async () => {
  const list = await screen.findByRole("list", { name: "Tasks" });
  await waitFor(() => expect(list.querySelectorAll(".it-task").length).toBe(2));
  return [...list.querySelectorAll<HTMLButtonElement>(".it-task")];
};
const openReview = async () => {
  render(<TaskTrail tabId="t1" repos={[API, WEB]} onOpen={() => {}} />);
  const [row] = await taskRows();
  fireEvent.click(row);
  const dialog = await screen.findByRole("dialog", { name: /fix: end \(story T1\)/ });
  return { row, dialog };
};
const options = (dialog: HTMLElement) => within(within(dialog).getByRole("listbox", { name: "Task files" })).getAllByRole("option");
const selectedIndex = (dialog: HTMLElement) => options(dialog).findIndex((o) => o.getAttribute("aria-selected") === "true");
const head = (dialog: HTMLElement) => (dialog.querySelector(".pr-dialog__head") as HTMLElement).textContent ?? "";
const tick = (option: HTMLElement) => within(option).getByRole("checkbox") as HTMLInputElement;

beforeEach(() => {
  cleanup();
  stub.reset();
  localStorage.clear();
  commits = baseCommits();
  vi.mocked(invoke).mockClear();
  h.handlers = {
    trail_tasks: async ({ root }) => ({ commits: commits[String(root)] ?? [], capped: false }) satisfies TaskList,
    trail_commit_diff: async ({ sha: s }) => ({ diff: DIFFS[String(s)], truncated: false }),
  };
});

describe("click_opens_review", () => {
  it("click_opens_review: a click on a task row opens the review with every file and the first selected", async () => {
    render(<TaskTrail tabId="t1" repos={[API, WEB]} onOpen={() => {}} />);
    const [row, loose] = await taskRows();
    expect(loose.textContent).toContain("chore: tidy");
    // Story TT3: the row is the task's only control; nothing expands it.
    expect(row.hasAttribute("aria-expanded")).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();

    // A click on the row opens the review.
    fireEvent.click(row);
    const dialog = await screen.findByRole("dialog", { name: /fix: end \(story T1\)/ });
    expect(dialog.querySelector(".it-badge")?.textContent).toBe("T1");
    expect(head(dialog)).toContain("api, web");
    expect(head(dialog)).toContain("4 files");
    expect(head(dialog)).toContain("0 of 4 reviewed");
    const files = options(dialog);
    // By repository (the task's order), then by path; the repository named, as there are two.
    expect(files.map((o) => [o.querySelector(".tr-file__path")?.textContent, o.querySelector(".it-repo")?.textContent, o.getAttribute("aria-selected")])).toEqual([
      ["img/logo.png", "api", "true"],
      ["src/a.ts", "api", "false"],
      ["src/b.ts", "api", "false"],
      ["src/a.ts", "web", "false"],
    ]);
    expect(files.map((o) => o.querySelector(".pr-dialog__counts")?.textContent)).toEqual(["binary", "+5 −1", "+2 −0", "+4 −0"]);
    expect(files.map((o) => tick(o).checked)).toEqual([false, false, false, false]);
    // The first file: a binary part, under its commit's line; no patch was needed for it.
    await findMountedEditor();
    await waitFor(() => expect(lastEditor().getValue()).toBe(`${short(A2)} fix: middle (story T1)\nBinary file`));
    expect(calls("trail_commit_diff")).toEqual([]);
  });
});

describe("diff_for_the_whole_task", () => {
  it("diff_for_the_whole_task: a file shows its part of each commit, oldest first, under its sha and subject; no patch is fetched twice", async () => {
    const { dialog } = await openReview();
    fireEvent.click(options(dialog)[1]);
    expect(selectedIndex(dialog)).toBe(1);
    await findMountedEditor();
    await waitFor(() => expect(lastEditor().getValue()).toBe(API_A_TS));
    const fetched = () => calls("trail_commit_diff").map((a) => (a as { sha: string }).sha);
    expect(fetched()).toEqual([A1, A2, A3]);
    expect(calls("trail_commit_diff")[0]).toEqual({ tabId: "t1", root: "/code/api", sha: A1 });

    // src/b.ts was in A1, already fetched.
    fireEvent.click(options(dialog)[2]);
    await waitFor(() => expect(lastEditor().getValue()).toBe(`${short(A1)} feat: start (story T1)\n@@ -0,0 +1,2 @@\n+b1\n+b2`));
    // web's src/a.ts: its own repository's commit.
    fireEvent.click(options(dialog)[3]);
    await waitFor(() => expect(lastEditor().getValue()).toBe(`${short(W1)} feat: web (story T1)\n@@ -0,0 +1,4 @@\n+w1\n+w2\n+w3\n+w4`));
    expect(calls("trail_commit_diff")[3]).toEqual({ tabId: "t1", root: "/code/web", sha: W1 });
    // Back to the first: nothing asked again.
    fireEvent.click(options(dialog)[1]);
    await waitFor(() => expect(lastEditor().getValue()).toBe(API_A_TS));
    expect(fetched()).toEqual([A1, A2, A3, W1]);
    // It reads only.
    expect(new Set(vi.mocked(invoke).mock.calls.map((c) => c[0]))).toEqual(new Set(["trail_tasks", "trail_commit_diff"]));
  });

  it("diff_for_the_whole_task: a cut patch says so under its commit's line", async () => {
    h.handlers.trail_commit_diff = async ({ sha: s }) => ({ diff: DIFFS[String(s)], truncated: s === A2 });
    const { dialog } = await openReview();
    fireEvent.click(options(dialog)[1]);
    await findMountedEditor();
    await waitFor(() => expect(lastEditor().getValue()).toBe(API_A_TS.replace(
      `${short(A2)} fix: middle (story T1)\n`,
      `${short(A2)} fix: middle (story T1)\nShowing the first 2 MB of this commit\n`,
    )));
  });
});

describe("next_and_previous", () => {
  it("next_and_previous: the buttons and ↑/↓ move the selection and stop at the ends", async () => {
    const { dialog } = await openReview();
    const prev = within(dialog).getByRole("button", { name: "Previous" }) as HTMLButtonElement;
    const next = within(dialog).getByRole("button", { name: "Next" }) as HTMLButtonElement;
    expect(selectedIndex(dialog)).toBe(0);
    expect(prev.disabled).toBe(true);
    fireEvent.click(prev);
    expect(selectedIndex(dialog)).toBe(0);
    fireEvent.click(next);
    expect(selectedIndex(dialog)).toBe(1);
    expect(prev.disabled).toBe(false);

    const list = within(dialog).getByRole("listbox", { name: "Task files" });
    fireEvent.keyDown(options(dialog)[1], { key: "ArrowDown" });
    expect(selectedIndex(dialog)).toBe(2);
    expect(document.activeElement).toBe(options(dialog)[2]);
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(selectedIndex(dialog)).toBe(3);
    // The end: no wrap.
    fireEvent.keyDown(options(dialog)[3], { key: "ArrowDown" });
    expect(selectedIndex(dialog)).toBe(3);
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    expect(selectedIndex(dialog)).toBe(3);

    fireEvent.click(prev);
    expect(selectedIndex(dialog)).toBe(2);
    fireEvent.keyDown(options(dialog)[2], { key: "ArrowUp" });
    fireEvent.keyDown(options(dialog)[1], { key: "ArrowUp" });
    expect(selectedIndex(dialog)).toBe(0);
    expect(document.activeElement).toBe(options(dialog)[0]);
    fireEvent.keyDown(options(dialog)[0], { key: "ArrowUp" });
    expect(selectedIndex(dialog)).toBe(0);
    // The selected file is the one tabbed to.
    expect(options(dialog).map((o) => o.tabIndex)).toEqual([0, -1, -1, -1]);
  });
});

describe("reviewed_ticks", () => {
  it("reviewed_ticks: a tick marks a file, Reviewed and next ticks and moves on, the header counts, the ticks survive a reopen", async () => {
    const { dialog } = await openReview();
    fireEvent.click(tick(options(dialog)[2]));
    expect(options(dialog).map((o) => tick(o).checked)).toEqual([false, false, true, false]);
    expect(head(dialog)).toContain("1 of 4 reviewed");
    // Ticking does not move the selection.
    expect(selectedIndex(dialog)).toBe(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "Reviewed and next" }));
    expect(options(dialog).map((o) => tick(o).checked)).toEqual([true, false, true, false]);
    expect(selectedIndex(dialog)).toBe(1);
    expect(head(dialog)).toContain("2 of 4 reviewed");
    // A tick clicked again is taken off.
    fireEvent.click(tick(options(dialog)[2]));
    expect(head(dialog)).toContain("1 of 4 reviewed");
    fireEvent.click(tick(options(dialog)[2]));
    // At the last file it ticks and stays.
    fireEvent.click(options(dialog)[3]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Reviewed and next" }));
    expect(selectedIndex(dialog)).toBe(3);
    expect(head(dialog)).toContain("3 of 4 reviewed");

    // App-wide, in a persisted key: the repository, the path and the newest sha that touched the file.
    expect(isPersistedKey(TASK_REVIEWED_KEY)).toBe(true);
    expect(new Set(JSON.parse(localStorage.getItem(TASK_REVIEWED_KEY) ?? "[]"))).toEqual(new Set([
      `/code/api\0img/logo.png\0${A2}`, `/code/api\0src/b.ts\0${A1}`, `/code/web\0src/a.ts\0${W1}`,
    ]));

    // Closed and opened again: still ticked.
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click((await taskRows())[0]);
    const again = await screen.findByRole("dialog", { name: /fix: end \(story T1\)/ });
    expect(options(again).map((o) => tick(o).checked)).toEqual([true, false, true, true]);
    expect(head(again)).toContain("3 of 4 reviewed");
  });

  it("reviewed_ticks: a newer commit to a ticked file in the task clears its tick", async () => {
    const first = await openReview();
    fireEvent.click(tick(options(first.dialog)[0]));
    fireEvent.click(tick(options(first.dialog)[2]));
    expect(head(first.dialog)).toContain("2 of 4 reviewed");
    cleanup();

    // A new commit of the task changes src/b.ts again.
    commits["/code/api"].unshift({ sha: A4, when: ago(HOUR / 2), subject: "fix: b again (story T1)", story: "T1", files: [text("src/b.ts", 1, 0)] });
    render(<TaskTrail tabId="t1" repos={[API, WEB]} onOpen={() => {}} />);
    fireEvent.click((await taskRows())[0]);
    const dialog = await screen.findByRole("dialog", { name: /fix: b again \(story T1\)/ });
    expect(options(dialog).map((o) => [o.querySelector(".tr-file__path")?.textContent, tick(o).checked])).toEqual([
      ["img/logo.png", true], ["src/a.ts", false], ["src/b.ts", false], ["src/a.ts", false],
    ]);
    expect(head(dialog)).toContain("1 of 4 reviewed");
  });
});

describe("a_failed_patch_is_said", () => {
  it("a_failed_patch_is_said: a commit whose patch fails says so in its place, and the other parts still show", async () => {
    h.handlers.trail_commit_diff = async ({ sha: s }) => {
      if (s === A2) throw "git show failed";
      return { diff: DIFFS[String(s)], truncated: false };
    };
    const { dialog } = await openReview();
    fireEvent.click(options(dialog)[1]);
    await findMountedEditor();
    await waitFor(() => expect(lastEditor().getValue()).toBe([
      `${short(A1)} feat: start (story T1)`,
      "@@ -0,0 +1,3 @@", "+a1", "+a2", "+a3",
      "",
      `${short(A2)} fix: middle (story T1)`,
      `Can't load ${short(A2)}: git show failed`,
      "",
      `${short(A3)} fix: end (story T1)`,
      "@@ -3,0 +4,1 @@", "+a4",
    ].join("\n")));
  });
});

describe("esc_closes_and_focus_returns", () => {
  it("esc_closes_and_focus_returns: Esc closes the review, and focus goes back to the task row", async () => {
    const { row, dialog } = await openReview();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(row);
  });

  it("esc_closes_and_focus_returns: Close does too", async () => {
    const { row, dialog } = await openReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(row);
  });
});

// Story DH1: the review colours each file's diff by that file's language.
const D1 = sha("7");
const DH1_PATHS = ["Makefile", "data/blob.qqq", "notes.txt", "src/a.ts", "tool/run.py"];
const DH1_DIFF = [
  ...patch("Makefile", ["@@ -0,0 +1,1 @@", "+all:"]),
  ...patch("data/blob.qqq", ["@@ -0,0 +1,1 @@", "+blob"]),
  ...patch("notes.txt", ["@@ -0,0 +1,2 @@", "+#!/usr/bin/env python3", "+print(1)"]),
  ...patch("src/a.ts", ["@@ -0,0 +1,1 @@", "+const a = 1;"]),
  ...patch("tool/run.py", ["@@ -0,0 +1,1 @@", "+print(1)"]),
  "",
].join("\n");
/** A one-commit task touching a file of each kind; its review open. */
const openDh1Review = async () => {
  commits = {
    "/code/api": [{ sha: D1, when: ago(HOUR), subject: "feat: colours (story T9)", story: "T9", files: DH1_PATHS.map((p) => text(p, 1, 0)) }],
  };
  h.handlers.trail_commit_diff = async () => ({ diff: DH1_DIFF, truncated: false });
  render(<TaskTrail tabId="t1" repos={[API]} onOpen={() => {}} />);
  const list = await screen.findByRole("list", { name: "Tasks" });
  await waitFor(() => expect(list.querySelectorAll(".it-task").length).toBe(1));
  fireEvent.click(list.querySelector<HTMLButtonElement>(".it-task")!);
  const dialog = await screen.findByRole("dialog", { name: /feat: colours \(story T9\)/ });
  expect(options(dialog).map((o) => o.querySelector(".tr-file__path")?.textContent)).toEqual(DH1_PATHS);
  return dialog;
};
const lastRender = () => stub.renders[stub.renders.length - 1];
const lastOptions = () => lastRender().options as Record<string, unknown>;
/** Select the file at `i` and wait for its diff in the editor. */
const showFile = async (dialog: HTMLElement, i: number, content: string) => {
  fireEvent.click(options(dialog)[i]);
  await findMountedEditor();
  await waitFor(() => expect(lastEditor().getValue()).toBe(`${short(D1)} feat: colours (story T9)\n@@ -0,0 +1,${content.split("\n").length} @@\n${content}`));
};

describe("dh1_task_review_language", () => {
  it("dh1_task_review_language: each file's diff takes that file's language; the model stays the pop-up's own .diff", async () => {
    const dialog = await openDh1Review();
    const cases: [number, string, string, string][] = [
      [3, "+const a = 1;", "typescript", "a.ts.diff"],
      [4, "+print(1)", "python", "run.py.diff"],
      [0, "+all:", "shell", "Makefile.diff"],
      [1, "+blob", "plaintext", "blob.qqq.diff"],
    ];
    for (const [i, content, language, name] of cases) {
      await showFile(dialog, i, content);
      expect(lastRender().language).toBe(language);
      // The editor's own model (CodeView keys it by the pop-up's path), named after it.
      expect(lastOptions().ariaLabel).toBe(`${name}, read-only`);
    }
  });

  it("dh1_task_review_language: detectLanguage comes from a module without Monaco, so the pop-up's chunk stays light", () => {
    const src = readFileSync(resolve(__dirname, "../TaskReview.tsx"), "utf8");
    expect(src).toMatch(/import \{ detectLanguage \} from "\.\.\/editor\/detectLanguage";/);
    expect(src).not.toMatch(/from "[^"]*(MonacoWrapper|monaco-editor|@monaco-editor\/react)"/);
    const lang = readFileSync(resolve(__dirname, "../../editor/detectLanguage.ts"), "utf8");
    expect(lang).not.toMatch(/^\s*import\s/m);
  });
});

describe("dh1_no_error_marks", () => {
  it("dh1_no_error_marks: the review's editor shows no validation marks on diff text", async () => {
    const dialog = await openDh1Review();
    await showFile(dialog, 3, "+const a = 1;");
    expect(lastRender().language).toBe("typescript");
    expect(lastOptions().renderValidationDecorations).toBe("off");
  });
});

describe("dh1_diff_text_not_read", () => {
  it("dh1_diff_text_not_read: a `#!/usr/bin/env python3` line in notes.txt's diff leaves it plain text", async () => {
    const dialog = await openDh1Review();
    await showFile(dialog, 2, "+#!/usr/bin/env python3\n+print(1)");
    expect(lastRender().language).toBe("plaintext");
    expect(lastOptions().ariaLabel).toBe("notes.txt.diff, read-only");
  });
});
