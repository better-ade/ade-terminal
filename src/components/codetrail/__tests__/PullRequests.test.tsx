import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Story PR1: a read-only pull request viewer beside the session. `gh` is the
 * backend's (`src-tauri/src/pull_requests.rs`, mocked here); each describe is
 * one acceptance criterion, named as the story names it.
 */

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  opened: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (h.handlers[cmd]) return h.handlers[cmd](args);
    throw new Error(`unexpected command: ${cmd}`);
  }),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async (u: string) => { h.opened.push(u); }) }));
vi.mock("@monaco-editor/react", () => import("../../editor/__tests__/monacoStub"));
vi.mock("../../editor/monacoSetup", () => ({}));
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import { stub, findMountedEditor, selectionOf, type FakeEditor } from "../../editor/__tests__/monacoStub";
import PullRequests from "../PullRequests";
import type { Pr, PrList, PrView } from "../../../lib/pullRequests";
import type { Repo } from "../../../lib/relatedRepos";

beforeAll(async () => {
  await import("../../viewer/CodeView");
});

const pr = (number: number, title: string, mine: boolean, more: Partial<Pr> = {}): Pr => ({
  number, title, author: mine ? "me" : "ann", branch: `feat/${number}`, base: "main", draft: false,
  review: "REVIEW_REQUIRED", checks: "passing", createdAt: "2026-12-01T00:00:00Z", url: `https://github.com/o/r/pull/${number}`, mine, ...more,
});
const ARENA: Repo = { root: "/code/arena", name: "arena", branch: "main" };
const API: Repo = { root: "/code/api", name: "api", branch: "dev" };
const LISTS: Record<string, PrList> = {
  "/code/arena": { repo: "ardata-tech/stats-arena", prs: [pr(97, "Schedule card", true), pr(95, "Zod 4", false, { checks: "failing" })] },
  "/code/api": { repo: "ardata-tech/api", prs: [pr(12, "Rate limit", false, { review: "APPROVED" })] },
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
const VIEW: PrView = {
  ...pr(97, "Schedule card", false),
  files: [{ path: "src/a.ts", additions: 2, deletions: 0 }, { path: "src/b.ts", additions: 1, deletions: 1 }],
  reviews: [{ author: "bo", state: "COMMENTED", body: "Looks close" }],
};

const calls = () => vi.mocked(invoke).mock.calls.map((c) => c[0]);

beforeEach(() => {
  cleanup();
  stub.reset();
  h.opened = [];
  vi.mocked(invoke).mockClear();
  h.handlers = {
    pr_list: async ({ root }) => LISTS[String(root)],
    pr_view: async () => VIEW,
    pr_diff: async () => DIFF,
  };
});

afterEach(() => {
  vi.useRealTimers();
});

const group = (name: string) => screen.findByRole("region", { name });
const titles = (region: HTMLElement) => within(region).queryAllByRole("button").map((b) => b.querySelector(".pr-row__title")?.textContent);
const lastEditor = (): FakeEditor => stub.editors[stub.editors.length - 1];

describe("pr1_list_session_repos", () => {
  it("pr1_list_session_repos: lists the open PRs of the given repos only, grouped by repo", async () => {
    render(<PullRequests tabId="t1" repos={[ARENA, API]} />);
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    const arena = await group("ardata-tech/stats-arena");
    const api = await group("ardata-tech/api");
    expect(titles(arena)).toEqual(["Schedule card", "Zod 4"]);
    expect(titles(api)).toEqual(["Rate limit"]);
    // One list per repo, for this tab, and nothing else.
    expect(vi.mocked(invoke).mock.calls.map((c) => c[1])).toEqual([
      { tabId: "t1", root: "/code/arena" }, { tabId: "t1", root: "/code/api" },
    ]);
    // Each row: title, number, checks, review, author, age.
    const row = within(arena).getAllByRole("button")[1];
    expect(row.textContent).toContain("#95");
    expect(row.querySelector(".pr-row__checks")?.getAttribute("title")).toBe("Checks failing");
    expect(row.textContent).toContain("Review required");
    expect(row.textContent).toContain("ann");
  });

  it("pr1_list_session_repos: refreshed every 60 s while shown, and not after", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const view = render(<PullRequests tabId="t1" repos={[API]} />);
    await waitFor(() => expect(calls()).toEqual(["pr_list"]));
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await waitFor(() => expect(calls()).toEqual(["pr_list", "pr_list"]));
    view.unmount();
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(calls()).toEqual(["pr_list", "pr_list"]);
  });

  it("pr1_list_session_repos: no repository, no list", () => {
    render(<PullRequests tabId="t1" repos={[]} />);
    expect(screen.getByText("No repository to list pull requests for")).toBeTruthy();
    expect(calls()).toEqual([]);
  });
});

describe("pr1_mine_all", () => {
  it("pr1_mine_all: Mine (the default) shows the user's PRs; All shows every open PR", async () => {
    render(<PullRequests tabId="t1" repos={[ARENA, API]} />);
    expect(screen.getByRole("radio", { name: "Mine" }).getAttribute("aria-checked")).toBe("true");
    const arena = await group("ardata-tech/stats-arena");
    expect(titles(arena)).toEqual(["Schedule card"]);
    expect(within(await group("ardata-tech/api")).getByText("None of yours")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(titles(arena)).toEqual(["Schedule card", "Zod 4"]);
    expect(titles(await group("ardata-tech/api"))).toEqual(["Rate limit"]);
  });
});

describe("pr1_opens_dialog", () => {
  it("pr1_opens_dialog: clicking a PR opens the dialog with its header, files and the first file's diff", async () => {
    render(<PullRequests tabId="t1" repos={[ARENA]} />);
    fireEvent.click(within(await group("ardata-tech/stats-arena")).getByRole("button", { name: /Schedule card/ }));
    const dialog = await screen.findByRole("dialog", { name: /Schedule card/ });
    expect(vi.mocked(invoke).mock.calls.slice(1).map((c) => c)).toEqual([
      ["pr_view", { tabId: "t1", root: "/code/arena", number: 97 }],
      ["pr_diff", { tabId: "t1", root: "/code/arena", number: 97 }],
    ]);
    // The body renders when pr_view answers, which can be after the dialog opens.
    expect(await within(dialog).findByText("feat/97 → main")).toBeTruthy();
    expect(await within(dialog).findByText("Looks close")).toBeTruthy();
    const files = within(dialog).getByRole("list", { name: "Changed files" });
    expect(within(files).getAllByRole("button").map((b) => b.getAttribute("title"))).toEqual(["src/a.ts", "src/b.ts"]);
    await findMountedEditor();
    await waitFor(() => expect(lastEditor().getValue()).toBe("@@ -40,3 +40,4 @@\n keep 40\n+new 41\n+new 42\n keep 42"));
    fireEvent.click(within(files).getByRole("button", { name: /src\/b\.ts/ }));
    await waitFor(() => expect(lastEditor().getValue()).toBe("@@ -1,1 +1,1 @@\n-b old\n+b new"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Open on GitHub" }));
    expect(h.opened).toEqual(["https://github.com/o/r/pull/97"]);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("pr1_prompt_format", () => {
  it("pr1_prompt_format: a comment on diff lines builds the PR-prefixed block, with the new file's lines", async () => {
    render(<PullRequests tabId="t1" repos={[ARENA]} />);
    fireEvent.click(within(await group("ardata-tech/stats-arena")).getByRole("button", { name: /Schedule card/ }));
    const dialog = await screen.findByRole("dialog");
    await findMountedEditor();
    await waitFor(() => expect(lastEditor().getValue()).toContain("+new 41"));
    // Display lines 3-4 are the added lines 41-42.
    act(() => lastEditor().fire("onDidChangeCursorSelection", selectionOf(3, 4)));
    fireEvent.click(within(dialog).getByRole("button", { name: "Comment" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Your comment" }), { target: { value: "why two?" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(within(dialog).getByRole("region", { name: "Prompt" }).querySelector("pre")!.textContent)
      .toBe("PR #97 (stats-arena) src/a.ts:41-42\n> +new 41\n> +new 42\nComment: why two?");
  });
});

describe("pr1_gh_missing", () => {
  it("pr1_gh_missing: no gh shows the message and the command to run, not an error", async () => {
    h.handlers.pr_list = async () => { throw { kind: "missing", message: "GitHub CLI (gh) isn't installed" }; };
    render(<PullRequests tabId="t1" repos={[ARENA, API]} />);
    const note = await screen.findByRole("status");
    expect(note.textContent).toContain("GitHub CLI (gh) isn't installed");
    expect(within(note).getByText("brew install gh")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("region", { name: "ardata-tech/api" })).toBeNull();
  });

  it("pr1_gh_missing: signed out shows gh auth login", async () => {
    h.handlers.pr_list = async () => { throw { kind: "signed-out", message: "Not signed in to GitHub CLI" }; };
    render(<PullRequests tabId="t1" repos={[ARENA]} />);
    const note = await screen.findByRole("status");
    expect(note.textContent).toContain("Not signed in to GitHub CLI");
    expect(within(note).getByText("gh auth login")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("pr1_gh_missing: a repo without a GitHub remote says so; others still list", async () => {
    h.handlers.pr_list = async ({ root }) => {
      if (root === "/code/api") throw { kind: "no-remote", message: "No GitHub remote" };
      return LISTS[String(root)];
    };
    render(<PullRequests tabId="t1" repos={[ARENA, API]} />);
    expect(await screen.findByText("api: No GitHub remote")).toBeTruthy();
    expect(titles(await group("ardata-tech/stats-arena"))).toEqual(["Schedule card"]);
  });

  it("pr1_gh_missing: signed out while a PR is open, the dialog shows gh auth login", async () => {
    h.handlers.pr_view = async () => { throw { kind: "signed-out", message: "Not signed in to GitHub CLI" }; };
    render(<PullRequests tabId="t1" repos={[ARENA]} />);
    fireEvent.click(within(await group("ardata-tech/stats-arena")).getByRole("button", { name: /Schedule card/ }));
    const dialog = await screen.findByRole("dialog");
    const note = await within(dialog).findByRole("status");
    expect(note.textContent).toContain("Not signed in to GitHub CLI");
    expect(within(note).getByText("gh auth login")).toBeTruthy();
  });
});

describe("pr1_read_only", () => {
  it("pr1_read_only: listing, opening, switching files and commenting run only pr_list, pr_view and pr_diff", async () => {
    render(<PullRequests tabId="t1" repos={[ARENA, API]} />);
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    fireEvent.click(within(await group("ardata-tech/stats-arena")).getByRole("button", { name: /Zod 4/ }));
    const dialog = await screen.findByRole("dialog");
    await findMountedEditor();
    fireEvent.click(within(dialog).getByRole("button", { name: /src\/b\.ts/ }));
    act(() => lastEditor().fire("onDidChangeCursorSelection", selectionOf(2)));
    expect(new Set(calls())).toEqual(new Set(["pr_list", "pr_view", "pr_diff"]));
    // No control posts: no approve, merge or comment-to-GitHub button anywhere.
    for (const name of [/^approve/i, /^merge/i, /^request changes/i, /^submit/i, /^post/i, /^close pull request/i]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    // The dialog's own actions read or close, nothing else.
    expect(within(dialog).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)
      .filter((n) => !/src\/|^Comment$/.test(n ?? ""))).toEqual(["Open on GitHub", expect.stringMatching(/Maximize/), expect.stringMatching(/Close/)]);
  });
});

// Story DH1: the pull request pop-up colours each file's diff by that file's language.
const DH1_DIFF = [
  ...DIFF.split("\n").slice(0, 8),
  "diff --git a/scripts/build.py b/scripts/build.py",
  "--- a/scripts/build.py",
  "+++ b/scripts/build.py",
  "@@ -1,1 +1,1 @@",
  "-print(0)",
  "+print(1)",
  "diff --git a/notes.txt b/notes.txt",
  "--- a/notes.txt",
  "+++ b/notes.txt",
  "@@ -0,0 +1,1 @@",
  "+#!/usr/bin/env python3",
  "",
].join("\n");
const DH1_VIEW: PrView = {
  ...VIEW,
  files: [
    { path: "src/a.ts", additions: 2, deletions: 0 },
    { path: "scripts/build.py", additions: 1, deletions: 1 },
    { path: "notes.txt", additions: 1, deletions: 0 },
  ],
};
/** PR 97 open in its dialog, with a TypeScript, a Python and a text file. */
const openDh1Pr = async () => {
  h.handlers.pr_view = async () => DH1_VIEW;
  h.handlers.pr_diff = async () => DH1_DIFF;
  render(<PullRequests tabId="t1" repos={[ARENA]} />);
  fireEvent.click(within(await group("ardata-tech/stats-arena")).getByRole("button", { name: /Schedule card/ }));
  const dialog = await screen.findByRole("dialog", { name: /Schedule card/ });
  await findMountedEditor();
  await waitFor(() => expect(lastEditor().getValue()).toBe("@@ -40,3 +40,4 @@\n keep 40\n+new 41\n+new 42\n keep 42"));
  return dialog;
};
const lastRender = () => stub.renders[stub.renders.length - 1];
const lastOptions = () => lastRender().options as Record<string, unknown>;
const pick = async (dialog: HTMLElement, path: RegExp, text: string) => {
  fireEvent.click(within(within(dialog).getByRole("list", { name: "Changed files" })).getByRole("button", { name: path }));
  await waitFor(() => expect(lastEditor().getValue()).toBe(text));
};

describe("dh1_pr_language", () => {
  it("dh1_pr_language: each file's diff takes that file's language; the model stays the pop-up's own .diff", async () => {
    const dialog = await openDh1Pr();
    expect(lastRender().language).toBe("typescript");
    expect(lastOptions().ariaLabel).toBe("a.ts.diff, read-only");
    await pick(dialog, /scripts\/build\.py/, "@@ -1,1 +1,1 @@\n-print(0)\n+print(1)");
    expect(lastRender().language).toBe("python");
    expect(lastOptions().ariaLabel).toBe("build.py.diff, read-only");
  });

  it("dh1_pr_language: detectLanguage comes from a module without Monaco, so the PR list's chunk stays light", () => {
    const src = readFileSync(resolve(__dirname, "../PullRequestDialog.tsx"), "utf8");
    expect(src).toMatch(/import \{ detectLanguage \} from "\.\.\/editor\/detectLanguage";/);
    expect(src).not.toMatch(/from "[^"]*(MonacoWrapper|monaco-editor|@monaco-editor\/react)"/);
  });
});

describe("dh1_no_error_marks", () => {
  it("dh1_no_error_marks: the PR pop-up's editor shows no validation marks on diff text", async () => {
    await openDh1Pr();
    expect(lastRender().language).toBe("typescript");
    expect(lastOptions().renderValidationDecorations).toBe("off");
  });
});

describe("dh1_diff_text_not_read", () => {
  it("dh1_diff_text_not_read: a `#!/usr/bin/env python3` line in notes.txt's diff leaves it plain text", async () => {
    const dialog = await openDh1Pr();
    await pick(dialog, /notes\.txt/, "@@ -0,0 +1,1 @@\n+#!/usr/bin/env python3");
    expect(lastRender().language).toBe("plaintext");
    expect(lastOptions().ariaLabel).toBe("notes.txt.diff, read-only");
  });
});
