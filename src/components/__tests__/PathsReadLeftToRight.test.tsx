import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within, cleanup } from "@testing-library/react";

/**
 * Story TT2: four lists cut a long path at its start with `direction: rtl`,
 * which moves a path's leading `.`, `_` or `~` to its other end. Each puts
 * the path in a `<bdi dir="ltr">` inside its span, so it reads as written.
 * Each test is one acceptance criterion, named as the story names it.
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
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));
vi.mock("@monaco-editor/react", () => import("../editor/__tests__/monacoStub"));
vi.mock("../editor/monacoSetup", () => ({}));
vi.mock("../../hooks/useTerminal", () => ({ isPaneActive: () => false }));
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import { stub } from "../editor/__tests__/monacoStub";
import TaskReview from "../codetrail/TaskReview";
import CommitDialog from "../codetrail/CommitDialog";
import PullRequestDialog from "../codetrail/PullRequestDialog";
import TabSwitcher from "../TabSwitcher";
import { groupTasks, type TaskCommit } from "../../lib/taskTrail";
import type { Pr, PrView } from "../../lib/pullRequests";
import { ownViewOnly, useTabStore } from "../../stores/tabStore";
import { usePaneCwd } from "../../stores/paneMetaStore";

beforeAll(async () => {
  await import("../viewer/CodeView");
});

const PATH = ".ade/context/code-trail.md";
const SHA = "a".repeat(40);
const DIFF = [`diff --git a/${PATH} b/${PATH}`, `--- a/${PATH}`, `+++ b/${PATH}`, "@@ -0,0 +1,1 @@", "+line", ""].join("\n");
const COMMIT: TaskCommit = {
  sha: SHA, when: Date.now() - 60_000, subject: "docs: the trail (story T2)", story: "T2",
  files: [{ path: PATH, oldPath: null, added: 1, removed: 0, binary: false }],
};
const PR: Pr = {
  number: 7, title: "Trail notes", author: "ann", branch: "feat/7", base: "main", draft: false,
  review: "REVIEW_REQUIRED", checks: "passing", createdAt: "2026-12-01T00:00:00Z", url: "https://github.com/o/r/pull/7", mine: false,
};
const VIEW: PrView = { ...PR, files: [{ path: PATH, additions: 1, deletions: 0 }], reviews: [] };

/** The span holds one `<bdi dir="ltr">` with the whole path, and no other text. */
function readsLeftToRight(span: Element | null, path: string) {
  expect(span).not.toBeNull();
  const bdis = span!.querySelectorAll("bdi");
  expect(bdis).toHaveLength(1);
  expect(bdis[0].getAttribute("dir")).toBe("ltr");
  expect(bdis[0].textContent).toBe(path);
  expect([...span!.childNodes]).toEqual([bdis[0]]);
  expect(span!.textContent).toBe(path);
}

beforeEach(() => {
  cleanup();
  stub.reset();
  localStorage.clear();
  vi.mocked(invoke).mockClear();
  h.handlers = {
    trail_commit_diff: async () => ({ diff: DIFF, truncated: false }),
    pr_view: async () => VIEW,
    pr_diff: async () => DIFF,
  };
});
afterEach(() => cleanup());

describe("task_review_path", () => {
  it("task_review_path: the Task review's file list shows a path that starts with a dot left to right", async () => {
    const [task] = groupTasks([{ root: "/code/api", name: "api", commits: [COMMIT] }]);
    render(<TaskReview tabId="t1" task={task} onClose={() => {}} />);
    const list = await screen.findByRole("listbox", { name: "Task files" });
    await waitFor(() => expect(stub.editors.length).toBeGreaterThan(0));
    const [option] = within(list).getAllByRole("option");
    readsLeftToRight(option.querySelector(".tr-file__path"), PATH);
  });
});

describe("commit_dialog_path", () => {
  it("commit_dialog_path: the commit dialog's file list shows a path that starts with a dot left to right", async () => {
    render(<CommitDialog tabId="t1" commit={{ ...COMMIT, root: "/code/api", repo: "api" }} path={PATH} onClose={() => {}} />);
    const list = await screen.findByRole("list", { name: "Changed files" });
    await waitFor(() => expect(stub.editors.length).toBeGreaterThan(0));
    readsLeftToRight(list.querySelector(".pr-dialog__path"), PATH);
  });
});

describe("pr_dialog_path", () => {
  it("pr_dialog_path: the pull request dialog's file list shows a path that starts with a dot left to right", async () => {
    render(<PullRequestDialog tabId="t1" root="/code/api" repo="o/r" pr={PR} onClose={() => {}} />);
    const list = await screen.findByRole("list", { name: "Changed files" });
    await waitFor(() => expect(list.querySelector(".pr-dialog__path")).not.toBeNull());
    await waitFor(() => expect(stub.editors.length).toBeGreaterThan(0));
    readsLeftToRight(list.querySelector(".pr-dialog__path"), PATH);
  });
});

describe("tab_switcher_path", () => {
  it("tab_switcher_path: the tab switcher shows a folder under home, as ~/…, left to right", () => {
    useTabStore.setState({
      tabs: [{ id: "a", name: "agent", ...ownViewOnly({ type: "pane", pane: { id: "a-p", ptyId: 1 } }, "a-p") }],
      activeTabId: "a",
    });
    usePaneCwd.setState({ cwds: { "a-p": "/Users/ann/.ade/hub" }, projects: {}, attention: {} });
    render(<TabSwitcher onClose={() => {}} />);
    const [option] = within(screen.getByRole("listbox", { name: "Open tabs" })).getAllByRole("option");
    const span = option.querySelector(".tab-switcher__path");
    expect(span?.getAttribute("title")).toBe("/Users/ann/.ade/hub");
    readsLeftToRight(span, "~/.ade/hub");
  });
});
