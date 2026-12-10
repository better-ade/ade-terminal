import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story RC1: the Code trail panel's Recent view, one flat list of the trail's
 * changed files by date. Each describe is one acceptance criterion, named as
 * the story names it. The panel runs with the real trail: the list is built
 * from what its repositories' `changes_status` report, and a file opens in
 * the trail's own pop-out.
 */

type Handler = (args: Record<string, unknown>) => unknown;
type Chan = { onmessage: ((e: unknown) => void) | null };
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  watches: {} as Record<string, Chan>,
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
vi.mock("@monaco-editor/react", () => import("../../editor/__tests__/monacoStub"));
vi.mock("../../editor/monacoSetup", () => ({}));
vi.mock("../../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => null),
  serializeTerminalBuffer: vi.fn(() => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
}));
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import { stub } from "../../editor/__tests__/monacoStub";
import TrailPanel from "../TrailPanel";
import { RECENT_MAX, RECENT_SORT_KEY } from "../RecentFiles";
import { useTabStore } from "../../../stores/tabStore";
import type { RelatedRepos } from "../../../lib/relatedRepos";
import type { ChangedFile } from "../../../lib/changes";
import { isPersistedKey } from "../../../lib/persistence";
import { escapeDialog } from "./tree";

beforeAll(async () => {
  await import("../../viewer/CodeView");
});

const HUB: RelatedRepos = {
  own: { root: "/hub", name: "hub", branch: "main" },
  repos: [{ root: "/code/api", name: "api", branch: "dev" }],
  skipped: [],
  overflow: [],
};
const ch = (path: string, status: string, mtimeMs: number | null, createdMs: number | null, oldPath: string | null = null): ChangedFile =>
  ({ path, oldPath, status, added: 1, removed: 0, binary: false, mtimeMs, createdMs });
/** Each repository's files, as `changes_status` answers now. */
let status: Record<string, ChangedFile[]>;

beforeEach(() => {
  stub.reset();
  h.watches = {};
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  status = {
    "/hub": [
      ch("docs/plan.md", "M", 3000, 1000),
      ch("notes.txt", "M", 3500, null),
      ch("old.txt", "D", null, null),
    ],
    "/code/api": [
      ch("src/new.rs", "A", 5000, 5000),
      ch("src/a.rs", "M", 4000, null),
      ch("src/moved.rs", "R", 2000, 6000, "src/was.rs"),
    ],
  };
  h.handlers = {
    trail_open: async () => HUB,
    trail_close: async () => null,
    trail_files_drop: async () => null,
    trail_files: async () => ({ files: [], capped: false }),
    agent_status_get: async () => ({ project: "/hub", enabled: false, unavailable: null }),
    // No agent session: the folder view, whose sections run changes_status.
    session_ledger_watch: async ({ onEvent }) => {
      setTimeout(() => (onEvent as Chan).onmessage?.({ sessions: 0, repos: [], outside: 0 }), 0);
      return 1;
    },
    session_ledger_unwatch: async () => null,
    changes_status: async ({ dir }) => {
      const root = String(dir);
      return { root, name: root === "/hub" ? "hub" : "api", branch: "main", files: status[root] ?? [] };
    },
    changes_ignored: async () => [],
    watch_directory: async ({ dir, onEvent }) => {
      h.watches[String(dir)] = onEvent as Chan;
      return Object.keys(h.watches).length;
    },
    unwatch_directory: async () => null,
    trail_read: async ({ path }) => ({
      text: `// ${path}\nL2\n`,
      marks: { added: [[2, 2]], changed: [], removedAfter: [], deleted: false },
      truncated: false,
    }),
    changes_diff: async ({ path }) => ({ original: `HEAD ${path}\n`, modified: `work ${path}\n`, binary: false, truncated: false, lines: 1 }),
  };
});

function calls(cmd: string) {
  return vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, unknown>);
}
const titleOf = (d: HTMLElement) => document.getElementById(d.getAttribute("aria-labelledby")!)?.textContent;
const list = () => screen.getByRole("listbox", { name: "Recent files" });
const rows = () => within(list()).queryAllByRole("option");
const paths = () => rows().map((o) => o.getAttribute("title"));
const row = (path: string) => rows().find((o) => o.getAttribute("title") === path)!;
const timeOf = (path: string) => row(path).querySelector(".ct-recent__time")?.getAttribute("title");

/** The panel on the Recent view, once both repositories' files are listed. */
async function recent() {
  const view = render(<TrailPanel tabId="t1" folder="/hub" />);
  fireEvent.click(screen.getByRole("tab", { name: "Recent" }));
  await waitFor(() => expect(rows()).toHaveLength(5));
  return view;
}

describe("rc1_lists_changed_files", () => {
  it("rc1_lists_changed_files: every repository's changed files, deleted ones left out, tagged new or modified, newest modified first", async () => {
    await recent();
    expect(paths()).toEqual(["src/new.rs", "src/a.rs", "notes.txt", "docs/plan.md", "src/moved.rs"]);
    expect(paths()).not.toContain("old.txt");
    const tag = (path: string) => row(path).querySelector(".ct-recent__tag")?.textContent;
    expect(["src/new.rs", "src/a.rs", "docs/plan.md", "src/moved.rs"].map(tag)).toEqual(["new", "modified", "modified", "modified"]);
    // The name, its folder, and (two repositories here) the repository's name.
    const first = row("src/new.rs");
    expect(first.querySelector(".ct-recent__name")?.textContent).toBe("new.rs");
    expect(first.querySelector(".ct-recent__dir")?.textContent).toBe("src/");
    expect(first.querySelector(".ct-recent__repo")?.textContent).toBe("api");
    expect(row("notes.txt").querySelector(".ct-recent__repo")?.textContent).toBe("hub");
    // The sort key as a relative time, the full date in its tooltip.
    expect(timeOf("src/new.rs")).toContain(new Date(5000).toLocaleString());
    expect(screen.getByRole("radio", { name: "Modified" }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("rc1_sort_created", () => {
  it("rc1_sort_created: under Created, newest created first, files with none last by modified time; kept across a remount", async () => {
    const view = await recent();
    fireEvent.click(screen.getByRole("radio", { name: "Created" }));
    expect(screen.getByRole("radio", { name: "Created" }).getAttribute("aria-checked")).toBe("true");
    const created = ["src/moved.rs", "src/new.rs", "docs/plan.md", "src/a.rs", "notes.txt"];
    expect(paths()).toEqual(created);
    expect(timeOf("src/moved.rs")).toContain(new Date(6000).toLocaleString());
    // No created time: the modified time is the one shown.
    expect(timeOf("src/a.rs")).toContain(new Date(4000).toLocaleString());
    expect(isPersistedKey(RECENT_SORT_KEY)).toBe(true);

    view.unmount();
    await recent();
    expect(screen.getByRole("radio", { name: "Created" }).getAttribute("aria-checked")).toBe("true");
    expect(paths()).toEqual(created);
    fireEvent.click(screen.getByRole("radio", { name: "Modified" }));
    expect(paths()[0]).toBe("src/new.rs");
  });
});

describe("rc1_double_click_pops_out", () => {
  it("rc1_double_click_pops_out: a single click selects; a double click, or Enter, opens the file in the trail's pop-out", async () => {
    await recent();
    const reads = calls("trail_read").length;
    fireEvent.click(row("src/a.rs"));
    expect(row("src/a.rs").getAttribute("aria-selected")).toBe("true");
    expect(row("src/new.rs").getAttribute("aria-selected")).toBe("false");
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("trail_read").length).toBe(reads);

    fireEvent.doubleClick(row("src/a.rs"));
    const dialog = await screen.findByRole("dialog");
    expect(titleOf(dialog)).toContain("src/a.rs");
    await waitFor(() => expect(stub.editors.some((e) => e.getValue() === "// src/a.rs\nL2\n")).toBe(true));
    // The trail's own open: a changed file has CT16's Side by side.
    expect(within(dialog).getByRole("button", { name: "Side by side" })).toBeTruthy();
    expect(calls("trail_read").slice(reads)).toContainEqual({ tabId: "t1", root: "/code/api", path: "src/a.rs" });
    await escapeDialog();

    const notes = row("notes.txt");
    notes.focus();
    fireEvent.keyDown(notes, { key: "Enter" });
    expect(titleOf(await screen.findByRole("dialog"))).toContain("notes.txt");
    expect(calls("trail_read")).toContainEqual({ tabId: "t1", root: "/hub", path: "notes.txt" });
    await escapeDialog();

    // It is a step of the trail's history, as a trail click is.
    fireEvent.click(screen.getByRole("tab", { name: "Code trail" }));
    const trail = screen.getByRole("region", { name: "Trail" });
    expect(within(trail).getAllByRole("button").map((b) => b.textContent)).toEqual(expect.arrayContaining(["a.rs:1", "notes.txt:1"]));
  });
});

describe("rc1_updates_live", () => {
  it("rc1_updates_live: a repository's new status changes the list with no refresh; none says so; past 500 a note counts the rest", async () => {
    await recent();
    await waitFor(() => expect(h.watches["/code/api"] && h.watches["/hub"]).toBeTruthy());

    status["/code/api"] = [ch("src/fresh.rs", "A", 9000, 9000), ...status["/code/api"]];
    act(() => { h.watches["/code/api"].onmessage?.({ type: "changed", path: "/code/api/src/fresh.rs" }); });
    await waitFor(() => expect(paths()[0]).toBe("src/fresh.rs"), { timeout: 3000 });
    expect(rows()).toHaveLength(6);

    status = { "/hub": [ch("old.txt", "D", null, null)], "/code/api": [] };
    act(() => {
      h.watches["/code/api"].onmessage?.({ type: "changed", path: "/code/api/src/a.rs" });
      h.watches["/hub"].onmessage?.({ type: "changed", path: "/hub/old.txt" });
    });
    await waitFor(() => expect(screen.getByText("No changed files")).toBeTruthy(), { timeout: 3000 });
    expect(rows()).toHaveLength(0);

    status["/code/api"] = Array.from({ length: RECENT_MAX + 2 }, (_, i) => ch(`gen/f${i}.txt`, "A", 10_000 + i, 10_000 + i));
    act(() => { h.watches["/code/api"].onmessage?.({ type: "changed", path: "/code/api/gen/f0.txt" }); });
    await waitFor(() => expect(rows()).toHaveLength(RECENT_MAX), { timeout: 3000 });
    expect(paths()[0]).toBe(`gen/f${RECENT_MAX + 1}.txt`);
    expect(screen.getByText("+2 more")).toBeTruthy();
  });
});
