import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { render, screen, fireEvent, waitFor, within, act, cleanup } from "@testing-library/react";

/**
 * Story CT9: the trail lists only the files this agent session edited. The
 * ledger itself (ct9_ledger_edit_tools, ct9_ledger_subagents,
 * ct9_ledger_no_content, ct9_transcript_dirs) is tested in
 * `src-tauri/src/session_ledger.rs`; here, what the panel does with it.
 */

type Handler = (args: Record<string, unknown>) => unknown;
type Chan = { onmessage: ((e: unknown) => void) | null };
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  ledgers: {} as Record<string, Chan>,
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
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import CodeTrailTab from "../CodeTrailTab";
import { useTabStore } from "../../../stores/tabStore";
import type { ChangedFile, Changes } from "../../../lib/changes";
import { repoItem } from "./tree";
import type { RelatedRepos } from "../../../lib/relatedRepos";
import type { SessionLedger } from "../../../lib/codeTrail";

const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);
const changed = (path: string, added: number, removed: number): ChangedFile =>
  ({ path, oldPath: null, status: "M", added, removed, binary: false, mtimeMs: 1 });

const HUB: RelatedRepos = {
  own: { root: "/hub", name: "hub", branch: "main" },
  repos: [{ root: "/code/api", name: "api", branch: "dev" }],
  skipped: [],
  overflow: [],
};
const API = { root: "/code/api", name: "api", branch: "dev" };
const ledgerOf = (files: string[], more: Partial<SessionLedger> = {}): SessionLedger => ({
  sessions: 1,
  repos: [{ ...API, files: files.map((path) => ({ path, first: "2026-12-03T01:00:00Z", last: "2026-12-03T01:00:00Z" })) }],
  outside: 0,
  ...more,
});
let status: Record<string, Changes>;
let ledgerFor: Record<string, SessionLedger>;

// AgentStatusToggle hides on Windows; jsdom's "darwin" user agent reads as one.
const platform = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");
afterAll(() => { if (platform) Object.defineProperty(navigator, "platform", platform); });

beforeEach(() => {
  cleanup();
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  h.ledgers = {};
  vi.mocked(invoke).mockClear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  status = {
    "/hub": { root: "/hub", name: "hub", branch: "main", files: [changed("notes.md", 2, 1)] },
    "/code/api": { root: "/code/api", name: "api", branch: "dev", files: [changed("src/a.rs", 5, 0), changed("src/b.rs", 1, 3)] },
  };
  ledgerFor = {};
  h.handlers = {
    trail_open: async () => HUB,
    trail_close: async () => null,
    changes_status: async ({ dir }) => status[String(dir)] ?? null,
    changes_ignored: async () => [],
    watch_directory: async () => 1,
    unwatch_directory: async () => null,
    trail_files_drop: async () => null,
    agent_status_get: async () => ({ project: "/hub", enabled: false, unavailable: null }),
    session_ledger_watch: async ({ tabId, onEvent }) => {
      const chan = onEvent as Chan;
      h.ledgers[String(tabId)] = chan;
      // The backend answers at once.
      const first = ledgerFor[String(tabId)];
      if (first) setTimeout(() => chan.onmessage?.(first), 0);
      return Object.keys(h.ledgers).length;
    },
    session_ledger_unwatch: async () => null,
  };
});

const rows = (region: HTMLElement) => Array.from(region.querySelectorAll(".ct-file")).map((r) => r.getAttribute("title"));

describe("ct9_two_sessions_one_repo", () => {
  it("ct9_two_sessions_one_repo: two tabs whose sessions edited different files in one repo each list only their own", async () => {
    ledgerFor = { a: ledgerOf(["src/a.rs"]), b: ledgerOf(["src/b.rs"]) };
    const one = render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    const two = render(<CodeTrailTab tabId="b" folder="/hub" ptyIds={[2]} />);
    const apiA = await repoItem("api", within(one.container));
    const apiB = await repoItem("api", within(two.container));
    await waitFor(() => expect(rows(apiA)).toEqual(["src/a.rs"]));
    await waitFor(() => expect(rows(apiB)).toEqual(["src/b.rs"]));
    // Each tab asked for its own panes' sessions, after its trail was open.
    expect(calls("session_ledger_watch").map((c) => [(c[1] as { tabId: string }).tabId, (c[1] as { ptyIds: number[] }).ptyIds])).toEqual([["a", [1]], ["b", [2]]]);
    // The hub repository, edited by neither, isn't listed.
    expect(within(one.container).queryByRole("treeitem", { name: "hub" })).toBeNull();
  });

  it("ct9_two_sessions_one_repo: the watch stops when the panel goes", async () => {
    ledgerFor = { a: ledgerOf(["src/a.rs"]) };
    const view = render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    await repoItem("api");
    view.unmount();
    await waitFor(() => expect(calls("session_ledger_unwatch")).toEqual([["session_ledger_unwatch", { id: 1 }]]));
  });
});

describe("ct9_status_off_fallback", () => {
  it("ct9_status_off_fallback: a pane with no session_id shows the folder view and the Agent status line with its toggle", async () => {
    ledgerFor = { a: { sessions: 0, repos: [], outside: 0 } };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    expect(await screen.findByText("Turn on Agent status to see only this session's edits")).toBeTruthy();
    expect(await screen.findByRole("checkbox", { name: "Agent status" })).toBeTruthy();
    expect(calls("agent_status_get")).toEqual([["agent_status_get", { cwd: "/hub" }]]);
    // The folder view: every repository, every change.
    const api = await repoItem("api");
    await waitFor(() => expect(rows(api)).toEqual(["src/a.rs", "src/b.rs"]));
    expect(await repoItem("hub")).toBeTruthy();
  });

  it("ct9_status_off_fallback: with a session the line is gone; a trail with no panes (an old trail tab) never asks for a ledger", async () => {
    ledgerFor = { a: ledgerOf(["src/a.rs"]) };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    await waitFor(() => expect(rows(screen.getByRole("treeitem", { name: "api" }))).toEqual(["src/a.rs"]));
    expect(screen.queryByText("Turn on Agent status to see only this session's edits")).toBeNull();
    cleanup();
    vi.mocked(invoke).mockClear();
    render(<CodeTrailTab tabId="old" folder="/hub" />);
    const api = await repoItem("api");
    await waitFor(() => expect(rows(api)).toEqual(["src/a.rs", "src/b.rs"]));
    expect(calls("session_ledger_watch")).toEqual([]);
  });
});

describe("ct9_other_changes", () => {
  it("ct9_other_changes: an uncommitted file not in the ledger appears only under \"Other changes\"", async () => {
    ledgerFor = { a: ledgerOf(["src/a.rs", "src/done.rs"]) };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    const api = await repoItem("api");
    await waitFor(() => expect(rows(api)).toEqual(["src/a.rs", "src/done.rs"]));
    // A ledger file with no diff left says so.
    expect(await within(api).findByText("edited, no uncommitted change")).toBeTruthy();
    const other = await screen.findByRole("button", { name: "Other changes in these repos (1)" });
    expect(screen.queryByTitle("src/b.rs")).toBeNull();
    fireEvent.click(other);
    const list = screen.getByRole("region", { name: "Other changes" });
    expect(rows(list)).toEqual(["src/b.rs"]);
    expect(rows(api)).not.toContain("src/b.rs");
  });

  it("ct9_other_changes: edits outside any readable repository are counted, not listed", async () => {
    ledgerFor = { a: ledgerOf(["src/a.rs"], { outside: 2 }) };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    expect(await screen.findByText("2 edited files outside the repositories the trail can read")).toBeTruthy();
  });

  it("ct9_other_changes: a session that has edited nothing says so", async () => {
    ledgerFor = { a: { sessions: 1, repos: [], outside: 0 } };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    expect(await screen.findByText("This session hasn't edited a file yet.")).toBeTruthy();
    expect(screen.queryByRole("treeitem", { name: "api" })).toBeNull();
  });
});

describe("ct9_live", () => {
  it("ct9_live: a ledger update event adds the file to the open panel", async () => {
    ledgerFor = { a: ledgerOf(["src/a.rs"]) };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    const api = await repoItem("api");
    await waitFor(() => expect(rows(api)).toEqual(["src/a.rs"]));
    act(() => h.ledgers.a.onmessage?.(ledgerOf(["src/a.rs", "src/b.rs"])));
    await waitFor(() => expect(rows(screen.getByRole("treeitem", { name: "api" }))).toEqual(["src/a.rs", "src/b.rs"]));
    expect(screen.queryByRole("button", { name: /Other changes in these repos/ })).toBeNull();
  });
});

describe("ct9_live (review fixes)", () => {
  it("ct9_live: a pane change keeps the listed edits until the new watch answers", async () => {
    ledgerFor = { a: ledgerOf(["src/a.rs"]) };
    const { rerender } = render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    await waitFor(() => expect(rows(screen.getByRole("treeitem", { name: "api" }))).toEqual(["src/a.rs"]));
    ledgerFor = {};
    rerender(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1, 2]} />);
    await waitFor(() => expect(calls("session_ledger_watch").map((c) => (c[1] as { ptyIds: number[] }).ptyIds)).toEqual([[1], [1, 2]]));
    expect(rows(screen.getByRole("treeitem", { name: "api" }))).toEqual(["src/a.rs"]);
    act(() => h.ledgers.a.onmessage?.(ledgerOf(["src/b.rs"])));
    await waitFor(() => expect(rows(screen.getByRole("treeitem", { name: "api" }))).toEqual(["src/b.rs"]));
  });

  it("ct9_status_off_fallback: a failed ledger command shows the folder view and the error, not the Agent status line", async () => {
    h.handlers.session_ledger_watch = async () => { throw new Error("ledger state missing"); };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    expect(await screen.findByText(/Can't list this session's edits: .*ledger state missing/)).toBeTruthy();
    expect(screen.queryByText("Turn on Agent status to see only this session's edits")).toBeNull();
    const api = await repoItem("api");
    await waitFor(() => expect(rows(api)).toEqual(["src/a.rs", "src/b.rs"]));
  });

  it("ct9_other_changes: a repository only the ledger brings in lists no other changes (the trail may read only the ledger's files there)", async () => {
    const OTHER = { root: "/code/other", name: "other", branch: "main" };
    status["/code/other"] = { ...OTHER, files: [changed("src/x.rs", 1, 0), changed("src/y.rs", 2, 0)] };
    const f = (path: string) => ({ path, first: "2026-12-03T01:00:00Z", last: "2026-12-03T01:00:00Z" });
    ledgerFor = { a: { sessions: 1, outside: 0, repos: [{ ...API, files: [f("src/a.rs")] }, { ...OTHER, files: [f("src/x.rs")] }] } };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    await waitFor(() => expect(rows(screen.getByRole("treeitem", { name: "other" }))).toEqual(["src/x.rs"]));
    await waitFor(() => expect(calls("changes_status").map((c) => (c[1] as { dir: string }).dir)).toContain("/code/other"));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    fireEvent.click(screen.getByRole("button", { name: "Other changes in these repos (1)" }));
    expect(rows(screen.getByRole("region", { name: "Other changes" }))).toEqual(["src/b.rs"]);
    expect(screen.queryByTitle("src/y.rs")).toBeNull();
  });

  it("ct9_two_sessions_one_repo: Open path reaches a ledger repository outside the folder's repositories", async () => {
    const OTHER = { root: "/code/other", name: "other", branch: "main" };
    status["/code/other"] = { ...OTHER, files: [changed("src/x.rs", 1, 0)] };
    h.handlers.trail_read = async ({ root, path }) =>
      ({ text: `${root}/${path}\n`, marks: { added: [], changed: [], removedAfter: [], deleted: false }, truncated: false });
    ledgerFor = { a: { sessions: 1, outside: 0, repos: [{ ...OTHER, files: [{ path: "src/x.rs", first: "2026-12-03T01:00:00Z", last: "2026-12-03T01:00:00Z" }] }] } };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    await waitFor(() => expect(rows(screen.getByRole("treeitem", { name: "other" }))).toEqual(["src/x.rs"]));
    const box = screen.getByRole("combobox", { name: "Open path" });
    fireEvent.change(box, { target: { value: "/code/other/src/x.rs" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(calls("trail_read").map((c) => c[1])).toEqual([{ tabId: "a", root: "/code/other", path: "src/x.rs" }]));
  });
});

describe("ct5b_groups (ledger list)", () => {
  it("ct5b_groups: a file opened in a repository the ledger list has no node for sits in a top-level Opened group", async () => {
    h.handlers.trail_read = async ({ root, path }) =>
      ({ text: `${root}/${path}\n`, marks: { added: [], changed: [], removedAfter: [], deleted: false }, truncated: false });
    ledgerFor = { a: ledgerOf(["src/a.rs"]) };
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    await waitFor(() => expect(rows(screen.getByRole("treeitem", { name: "api" }))).toEqual(["src/a.rs"]));
    expect(screen.queryByRole("treeitem", { name: "hub" })).toBeNull();
    const box = screen.getByRole("combobox", { name: "Open path" });
    fireEvent.change(box, { target: { value: "/hub/README.md" } });
    fireEvent.keyDown(box, { key: "Enter" });
    const group = await screen.findByRole("treeitem", { name: "Opened" });
    expect(group.parentElement?.getAttribute("role")).toBe("tree");
    const file = within(group).getByRole("treeitem", { name: "hub/README.md" });
    expect(file.getAttribute("aria-current")).toBe("true");
  });
});

describe("pr1_list_session_repos: the trail reports the session's repositories (story PR1)", () => {
  it("pr1_list_session_repos: with a session, the ledger's repositories only; with none, the folder's", async () => {
    ledgerFor = { a: ledgerOf(["src/a.rs"]) };
    const seen: string[][] = [];
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} onRepos={(r) => seen.push(r.map((x) => x.root))} />);
    await waitFor(() => expect(seen[seen.length - 1]).toEqual(["/code/api"]));
    cleanup();
    seen.length = 0;
    render(<CodeTrailTab tabId="old" folder="/hub" onRepos={(r) => seen.push(r.map((x) => x.root))} />);
    await waitFor(() => expect(seen[seen.length - 1]).toEqual(["/hub"]));
  });
});
