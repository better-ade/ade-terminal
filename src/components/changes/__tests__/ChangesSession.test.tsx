import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { render, screen, act, fireEvent, waitFor, cleanup, within } from "@testing-library/react";

/**
 * Story CV7: the Changes panel lists the active tab's agent session's edits
 * (CT9's ledger, `.ade/context/session-ledger.md`), grouped by repository,
 * with a This session / Whole repo switch kept per tab, and marks a file
 * another open session also edited.
 */

type Handler = (args: Record<string, unknown>) => unknown;
type Chan = { onmessage: ((e: unknown) => void) | null };
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  ledgers: {} as Record<string, Chan>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => (h.handlers[cmd] ? h.handlers[cmd](args) : null)),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
  },
}));
vi.mock("@monaco-editor/react", () => ({
  default: () => null,
  DiffEditor: () => <div data-testid="diff-editor" />,
}));
vi.mock("../../editor/monacoSetup", () => ({}));

import { invoke } from "@tauri-apps/api/core";
import ChangesPanel from "../ChangesPanel";
import { ownViewOnly, useTabStore, type Tab } from "../../../stores/tabStore";
import type { SessionLedger } from "../../../lib/codeTrail";
import { __resetChangesScopes } from "../../../lib/changes";

type File = { path: string; oldPath: string | null; status: string; added: number; removed: number; binary: boolean; mtimeMs: number | null };
const f = (path: string, mtimeMs = 1000): File =>
  ({ path, oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs });

let repos: Record<string, { branch: string; files: File[] }>;
const rootOf = (dir: string) => Object.keys(repos).find((r) => dir === r || dir.startsWith(r + "/"));
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, unknown>);

const ledger = (byRoot: Record<string, string[]>, sessions = 1): SessionLedger => ({
  sessions,
  repos: Object.entries(byRoot).map(([root, files]) => ({
    root, name: root.slice(1), branch: repos[root]?.branch ?? "",
    files: files.map((path) => ({ path, first: null, last: null })),
  })),
  outside: 0,
});

/** The ledger each tab's watch answers with at once. */
let ledgerFor: Record<string, SessionLedger>;

const terminal = (id: string, name: string, ptyId: number | null, folder?: string): Tab => ({
  id, name, ...ownViewOnly({ type: "pane", pane: { id: `${id}-p`, ptyId } }, `${id}-p`),
  ...(folder ? { trailFolder: folder } : {}),
});

/** The list's rows, in order: repository headers as `# name`, files as their path. */
function listed(): string[] {
  const list = screen.queryByRole("list", { name: "Changed files" });
  if (!list) return [];
  return Array.from(list.children).map((li) => {
    const head = li.querySelector('[role="heading"]');
    return head ? `# ${head.textContent}` : li.querySelector("button")?.title ?? "";
  });
}

const platform = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");
afterAll(() => { if (platform) Object.defineProperty(navigator, "platform", platform); });

beforeEach(() => {
  // AgentStatusToggle hides on Windows; jsdom's "darwin" user agent reads as one.
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  __resetChangesScopes();
  h.ledgers = {};
  ledgerFor = {};
  repos = {
    "/app": { branch: "main", files: [f("mine.ts", 3000), f("theirs.ts", 2000), f("notes.md", 1000)] },
    "/lib": { branch: "dev", files: [f("util.rs", 1000), f("other.rs", 500)] },
  };
  let nextId = 1;
  h.handlers = {
    changes_status: ({ dir }) => {
      const root = rootOf(String(dir));
      return root ? { root, name: root.slice(1), ...repos[root] } : null;
    },
    changes_ignored: () => [],
    changes_diff: ({ path }) => ({ original: "a\n", modified: `b ${path}\n`, binary: false, truncated: false, lines: 1 }),
    changes_search: ({ root }) => ({
      matches: (repos[String(root)]?.files ?? []).map((x) => ({
        path: x.path, side: "+", line: 1, text: "needle", ranges: [[0, 6]], column: 1, endColumn: 7,
      })),
      truncated: false,
    }),
    watch_directory: () => nextId++,
    unwatch_directory: () => null,
    trail_open: () => ({ own: null, repos: [], skipped: [], overflow: [], added: [], addedMissing: [] }),
    agent_status_get: () => ({ project: "/app", enabled: false, unavailable: null }),
    session_ledger_watch: ({ tabId, onEvent }) => {
      const chan = onEvent as Chan;
      h.ledgers[String(tabId)] = chan;
      const first = ledgerFor[String(tabId)];
      if (first) setTimeout(() => chan.onmessage?.(first), 0);
      return Object.keys(h.ledgers).length;
    },
    session_ledger_unwatch: () => null,
  };
  useTabStore.setState({ tabs: [], activeTabId: "" });
});
afterEach(() => cleanup());

function openOn(cwd: string) {
  return render(<ChangesPanel cwd={cwd} onClose={vi.fn()} />);
}

describe("cv7_session_files", () => {
  it("cv7_session_files: with a ledger, the list is exactly the ledger's files that have a diff", async () => {
    // committed.ts was edited, then committed: no diff, so not listed.
    ledgerFor = { a: ledger({ "/app": ["mine.ts", "committed.ts"] }) };
    useTabStore.setState({ tabs: [terminal("a", "agent", 1, "/app")], activeTabId: "a" });
    openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts"]));
    // The watch follows the tab's panes, once its trail is open.
    expect(calls("trail_open")[0]).toMatchObject({ tabId: "a", dir: "/app" });
    expect(calls("session_ledger_watch")[0]).toMatchObject({ tabId: "a", ptyIds: [1] });
    expect(screen.getByRole("button", { name: "This session" }).getAttribute("aria-pressed")).toBe("true");
    // A click opens the file's diff in its repository.
    fireEvent.click(screen.getByTitle("mine.ts"));
    await screen.findByTestId("diff-editor");
    expect(calls("changes_diff").slice(-1)[0]).toMatchObject({ root: "/app", path: "mine.ts" });
  });

  it("cv7_session_files: the list follows the ledger as the session edits more", async () => {
    ledgerFor = { a: ledger({ "/app": ["mine.ts"] }) };
    useTabStore.setState({ tabs: [terminal("a", "agent", 1, "/app")], activeTabId: "a" });
    openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts"]));
    act(() => { h.ledgers.a.onmessage?.(ledger({ "/app": ["mine.ts", "notes.md"] })); });
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts", "notes.md"]));
  });

  it("cv7_session_files: search looks only in the listed files", async () => {
    ledgerFor = { a: ledger({ "/app": ["mine.ts"] }) };
    useTabStore.setState({ tabs: [terminal("a", "agent", 1, "/app")], activeTabId: "a" });
    openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts"]));
    fireEvent.change(screen.getByLabelText("Search the changes"), { target: { value: "needle" } });
    // The status line counts the listed file's match only.
    await waitFor(() => expect(document.querySelector(".cv-search-status")?.textContent).toBe("1 match"), { timeout: 2000 });
    expect(screen.queryByLabelText("Matches in theirs.ts")).toBeNull();
    expect(screen.getByLabelText("Matches in mine.ts")).toBeTruthy();
  });
});

describe("cv7_multi_repo", () => {
  it("cv7_multi_repo: a repository that can't be read says so under its header; the others still list", async () => {
    ledgerFor = { a: ledger({ "/app": ["mine.ts"], "/gone": ["x.ts"] }) };
    useTabStore.setState({ tabs: [terminal("a", "agent", 1, "/app")], activeTabId: "a" });
    openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts", "# gone"]));
    expect(screen.getByText(/Couldn't read it: Not a git repository/)).toBeTruthy();
  });

  it("cv7_multi_repo: a session that hasn't edited a file yet says so", async () => {
    ledgerFor = { a: ledger({}) };
    useTabStore.setState({ tabs: [terminal("a", "agent", 1, "/app")], activeTabId: "a" });
    openOn("/app");
    await screen.findByText("This session hasn't edited a file yet.");
    expect(listed()).toEqual([]);
  });

  it("cv7_multi_repo: ledger files in two repositories show under two repository headers", async () => {
    ledgerFor = { a: ledger({ "/app": ["mine.ts"], "/lib": ["util.rs"] }) };
    useTabStore.setState({ tabs: [terminal("a", "agent", 1, "/app")], activeTabId: "a" });
    openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts", "# lib", "util.rs"]));
    // Each repository is read and watched on its own.
    expect(calls("watch_directory").map((c) => c.dir)).toEqual(expect.arrayContaining(["/app", "/lib"]));
    fireEvent.click(screen.getByTitle("util.rs"));
    await screen.findByTestId("diff-editor");
    expect(calls("changes_diff").slice(-1)[0]).toMatchObject({ root: "/lib", path: "util.rs" });
  });
});

describe("cv7_switch", () => {
  it("cv7_switch: Whole repo shows today's list; the choice is kept when switching tabs and back", async () => {
    ledgerFor = { a: ledger({ "/app": ["mine.ts"] }), b: ledger({ "/lib": ["util.rs"] }) };
    useTabStore.setState({
      tabs: [terminal("a", "agent", 1, "/app"), terminal("b", "other", 2, "/lib")],
      activeTabId: "a",
    });
    const view = openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts"]));

    fireEvent.click(screen.getByRole("button", { name: "Whole repo" }));
    await waitFor(() => expect(listed()).toEqual(["mine.ts", "theirs.ts", "notes.md"]));
    expect(screen.getByRole("button", { name: "Whole repo" }).getAttribute("aria-pressed")).toBe("true");

    // Tab b: its own choice, the default.
    act(() => { useTabStore.setState({ activeTabId: "b" }); });
    view.rerender(<ChangesPanel cwd="/lib" onClose={vi.fn()} />);
    await waitFor(() => expect(listed()).toEqual(["# lib", "util.rs"]));

    // Back on a: still Whole repo.
    act(() => { useTabStore.setState({ activeTabId: "a" }); });
    view.rerender(<ChangesPanel cwd="/app" onClose={vi.fn()} />);
    await waitFor(() => expect(listed()).toEqual(["mine.ts", "theirs.ts", "notes.md"]));
    expect(screen.getByRole("button", { name: "Whole repo" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "This session" }));
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts"]));
  });
});

describe("cv7_no_session", () => {
  it("cv7_no_session: a plain shell pane shows today's list and no switch, with the Agent status line", async () => {
    ledgerFor = { a: ledger({}, 0) };
    useTabStore.setState({ tabs: [terminal("a", "shell", 1, "/app")], activeTabId: "a" });
    openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["mine.ts", "theirs.ts", "notes.md"]));
    await screen.findByText("Turn on Agent status to see only this session's edits");
    expect(screen.queryByRole("button", { name: "This session" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Whole repo" })).toBeNull();
  });

  it("cv7_no_session: a tab with no trail folder or no terminal is today's panel, with no ledger asked for", async () => {
    useTabStore.setState({ tabs: [terminal("a", "shell", 1)], activeTabId: "a" });
    openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["mine.ts", "theirs.ts", "notes.md"]));
    expect(calls("session_ledger_watch")).toEqual([]);
    expect(screen.queryByRole("button", { name: "This session" })).toBeNull();
    expect(screen.queryByText(/Agent status/)).toBeNull();
  });

  it("cv7_no_session: a failed ledger watch says so and shows today's list", async () => {
    h.handlers.session_ledger_watch = () => { throw new Error("This Code trail is not open"); };
    useTabStore.setState({ tabs: [terminal("a", "agent", 1, "/app")], activeTabId: "a" });
    openOn("/app");
    await screen.findByText(/Can't list this session's edits: .*not open/);
    await waitFor(() => expect(listed()).toEqual(["mine.ts", "theirs.ts", "notes.md"]));
    expect(screen.queryByRole("button", { name: "This session" })).toBeNull();
  });
});

describe("cv7_other_session", () => {
  it("cv7_other_session: a file another open session also edited is marked with that tab's name", async () => {
    ledgerFor = {
      a: ledger({ "/app": ["mine.ts", "theirs.ts"] }),
      b: ledger({ "/app": ["theirs.ts"] }),
      c: ledger({}, 0),
    };
    useTabStore.setState({
      tabs: [terminal("a", "agent", 1, "/app"), terminal("b", "reviewer", 2, "/app"), terminal("c", "shell", 3, "/app")],
      activeTabId: "a",
    });
    openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts", "theirs.ts"]));
    // Every open tab's session is followed, the active one first.
    await waitFor(() => expect(calls("session_ledger_watch").map((c) => c.tabId)).toEqual(["a", "b", "c"]));
    await waitFor(() => expect(within(screen.getByTitle("theirs.ts")).getByText("also edited by reviewer")).toBeTruthy());
    expect(within(screen.getByTitle("mine.ts")).queryByText(/also edited/)).toBeNull();

    // The other session lets go of the file: the mark goes.
    act(() => { h.ledgers.b.onmessage?.(ledger({ "/app": ["notes.md"] })); });
    await waitFor(() => expect(within(screen.getByTitle("theirs.ts")).queryByText(/also edited/)).toBeNull());
  });

  it("cv7_other_session: the watches stop when the panel closes", async () => {
    ledgerFor = { a: ledger({ "/app": ["mine.ts"] }), b: ledger({ "/app": ["mine.ts"] }) };
    useTabStore.setState({
      tabs: [terminal("a", "agent", 1, "/app"), terminal("b", "reviewer", 2, "/app")],
      activeTabId: "a",
    });
    const view = openOn("/app");
    await waitFor(() => expect(calls("session_ledger_watch").length).toBe(2));
    await screen.findByText("also edited by reviewer");
    view.unmount();
    await waitFor(() => expect(calls("session_ledger_unwatch").map((c) => c.id).sort()).toEqual([1, 2]));
  });
});

describe("ct5a_superseded", () => {
  it("ct5a_superseded: a trail_open superseded by a newer one still starts the ledger watch, with no error", async () => {
    ledgerFor = { a: ledger({ "/app": ["mine.ts"] }) };
    h.handlers.trail_open = () => { throw "Superseded by a newer trail_open"; };
    useTabStore.setState({ tabs: [terminal("a", "agent", 1, "/app")], activeTabId: "a" });
    openOn("/app");
    await waitFor(() => expect(listed()).toEqual(["# app", "mine.ts"]));
    expect(calls("session_ledger_watch")[0]).toMatchObject({ tabId: "a", ptyIds: [1] });
    expect(screen.queryByText(/Superseded/)).toBeNull();
  });
});
