import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";

/**
 * Story HP1: at a hub, the ledger view lists the hub's projects (its linked
 * repositories) in a Projects group under the session's sections. Each
 * describe is one acceptance criterion, named as the story names it; AC8
 * (hp1_no_new_roots) is in `src-tauri/src/code_trail.rs`.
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
import TrailPanel from "../TrailPanel";
import { useTabStore, type Pane, type PaneNode, type Tab } from "../../../stores/tabStore";
import type { ChangedFile, Changes } from "../../../lib/changes";
import type { SessionLedger, TrailRepos } from "../../../lib/codeTrail";
import { clickRow } from "./tree";

const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd).map((c) => c[1] as Record<string, unknown>);
const changed = (path: string): ChangedFile => ({ path, oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 1 });

const REPOS = {
  "/hub": { root: "/hub", name: "hub", branch: "main" },
  "/code/api": { root: "/code/api", name: "api", branch: "dev" },
  "/code/web": { root: "/code/web", name: "web", branch: "main" },
} as const;
type Root = keyof typeof REPOS;

const hubOf = (more: Partial<TrailRepos> = {}): TrailRepos => ({
  own: { ...REPOS["/hub"], via: null },
  repos: [
    { ...REPOS["/code/api"], via: "projects/api/ACCESS.md" },
    { ...REPOS["/code/web"], via: "projects/web/ACCESS.md" },
  ],
  skipped: [],
  overflow: [],
  added: [],
  addedMissing: [],
  hub: true,
  accessFiles: ["ACCESS.md", "projects/api/ACCESS.md", "projects/web/ACCESS.md"],
  ...more,
});

/** A session that edited `edits` (root -> repo-relative paths). */
const ledgerOf = (edits: Partial<Record<Root, string[]>>): SessionLedger => ({
  sessions: 1,
  repos: (Object.entries(edits) as [Root, string[]][]).map(([root, files]) => ({
    ...REPOS[root],
    files: files.map((path) => ({ path, first: null, last: null })),
  })),
  outside: 0,
});

let opened: TrailRepos;
let status: Record<string, Changes | Error | "pending">;
let ledgerFor: (tabId: string, ptyIds: number[]) => SessionLedger | undefined;

// AgentStatusToggle hides on Windows; jsdom's "darwin" user agent reads as one.
const platform = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");
afterAll(() => { if (platform) Object.defineProperty(navigator, "platform", platform); });

beforeEach(() => {
  cleanup();
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  h.ledgers = {};
  vi.mocked(invoke).mockClear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  opened = hubOf();
  status = {
    "/hub": { ...REPOS["/hub"], files: [changed("notes.md"), changed("todo.md")] },
    "/code/api": { ...REPOS["/code/api"], files: [changed("src/a.rs"), changed("src/b.rs")] },
    "/code/web": { ...REPOS["/code/web"], files: [changed("app.tsx")] },
  };
  ledgerFor = () => ledgerOf({ "/hub": ["notes.md"] });
  h.handlers = {
    trail_open: async () => opened,
    trail_close: async () => null,
    changes_status: async ({ dir }) => {
      const s = status[String(dir)];
      if (s === "pending") return new Promise(() => {});
      if (s instanceof Error) throw s;
      return s ?? null;
    },
    changes_ignored: async () => [],
    watch_directory: async () => 1,
    unwatch_directory: async () => null,
    trail_files_drop: async () => null,
    trail_read: async ({ path }) => ({
      text: `// ${path}\n`,
      marks: { added: [[1, 1]], changed: [], removedAfter: [], deleted: false },
      truncated: false,
    }),
    agent_status_get: async () => ({ project: "/hub", enabled: false, unavailable: null }),
    session_ledger_watch: async ({ tabId, ptyIds, onEvent }) => {
      const chan = onEvent as Chan;
      h.ledgers[String(tabId)] = chan;
      const first = ledgerFor(String(tabId), ptyIds as number[]);
      if (first) setTimeout(() => chan.onmessage?.(first), 0);
      return Object.keys(h.ledgers).length;
    },
    session_ledger_unwatch: async () => null,
  };
});

const projects = () => screen.findByRole("treeitem", { name: "Projects" });
/** The group's own rows (not their files), in order. */
const projectRows = (group: HTMLElement) =>
  Array.from(group.querySelectorAll<HTMLElement>(':scope > [role="group"] > [role="treeitem"]'));
const names = (group: HTMLElement) => projectRows(group).map((r) => r.getAttribute("aria-label"));
const rowOf = async (name: string) => within(await projects()).findByRole("treeitem", { name });
const rowText = (row: HTMLElement) => row.querySelector(":scope > .ct-row")?.textContent ?? "";
const files = (el: HTMLElement) => Array.from(el.querySelectorAll(".ct-file")).map((r) => r.getAttribute("title"));

describe("hp1_projects_group_at_hub", () => {
  it("hp1_projects_group_at_hub: a hub in ledger mode shows a Projects group with one collapsed row per linked repo", async () => {
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    const group = await projects();
    expect(group.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(names(group)).toEqual(["api", "web"]));
    const [api, web] = projectRows(group);
    for (const row of [api, web]) expect(row.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(rowText(api)).toContain("2 changes"));
    expect(rowText(api)).toContain("api");
    expect(rowText(api)).toContain("dev · via projects/api/ACCESS.md");
    await waitFor(() => expect(rowText(web)).toContain("1 change"));
    expect(rowText(web)).toContain("main · via projects/web/ACCESS.md");
    // Under the session's own section, which is unchanged.
    const hub = await screen.findByRole("treeitem", { name: "hub" });
    expect(hub.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(files(hub)).toEqual(["notes.md"]));
  });
});

describe("hp1_no_group_off_hub", () => {
  it("hp1_no_group_off_hub: a folder that is not a hub, in ledger mode, has no Projects group", async () => {
    opened = hubOf({ hub: false });
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    await waitFor(() => expect(files(screen.getByRole("treeitem", { name: "hub" }))).toEqual(["notes.md"]));
    expect(screen.queryByRole("treeitem", { name: "Projects" })).toBeNull();
    expect(calls("changes_status").map((a) => a.dir)).not.toContain("/code/web");
  });

  it("hp1_no_group_off_hub: the folder view (no session, or no panes) has no Projects group", async () => {
    ledgerFor = () => ({ sessions: 0, repos: [], outside: 0 });
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    expect(await screen.findByText("Turn on Agent status to see only this session's edits")).toBeTruthy();
    expect(await screen.findByRole("treeitem", { name: "web" })).toBeTruthy();
    expect(screen.queryByRole("treeitem", { name: "Projects" })).toBeNull();
    cleanup();
    render(<CodeTrailTab tabId="old" folder="/hub" />);
    expect(await screen.findByRole("treeitem", { name: "web" })).toBeTruthy();
    expect(screen.queryByRole("treeitem", { name: "Projects" })).toBeNull();
  });
});

describe("hp1_expand_lists_changes", () => {
  it("hp1_expand_lists_changes: expanding a row lists its changed files; a click opens one as in the folder view", async () => {
    status["/code/web"] = { ...REPOS["/code/web"], files: [changed("app.tsx"), changed("src/lib.ts")] };
    // Its own tab: a tab's opened files outlive a remount.
    render(<CodeTrailTab tabId="open" folder="/hub" ptyIds={[1]} />);
    const web = await rowOf("web");
    await waitFor(() => expect(rowText(web)).toContain("2 changes"));
    expect(files(web)).toEqual([]);
    fireEvent.click(web);
    expect(web.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(files(web)).toEqual(["app.tsx", "src/lib.ts"]));
    await clickRow(() => within(web).findByRole("treeitem", { name: "src/lib.ts" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(calls("trail_read")).toContainEqual({ tabId: "open", root: "/code/web", path: "src/lib.ts" }));
    // Its repository's status is known, so the pop-out offers its diff.
    expect(await within(dialog).findByRole("button", { name: "Side by side" })).toBeTruthy();
    // Collapse all closes it again.
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect((await rowOf("web")).getAttribute("aria-expanded")).toBe("false");
  });
});

describe("hp1_touched_first", () => {
  it("hp1_touched_first: a repo with a ledger file is marked touched and listed before the untouched ones", async () => {
    ledgerFor = () => ledgerOf({ "/hub": ["notes.md"], "/code/web": ["app.tsx"] });
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    const group = await projects();
    await waitFor(() => expect(names(group)).toEqual(["web", "api"]));
    const [web, api] = projectRows(group);
    expect(rowText(web)).toContain("touched");
    expect(rowText(api)).not.toContain("touched");
    // Its session's file is in its section, not listed again here.
    const section = screen.getAllByRole("treeitem", { name: "web" }).find((r) => !group.contains(r))!;
    await waitFor(() => expect(files(section)).toEqual(["app.tsx"]));
    fireEvent.click(web);
    await waitFor(() => expect(rowText(web)).toContain("no other changes"));
    expect(files(web)).toEqual([]);
    // The row reuses its section's status: web is read and watched once.
    await waitFor(() => expect(calls("watch_directory").map((a) => a.dir)).toContain("/code/api"));
    expect(calls("watch_directory").filter((a) => a.dir === "/code/web")).toHaveLength(1);
    expect(calls("changes_status").filter((a) => a.dir === "/code/web")).toHaveLength(1);
  });
});

describe("hp1_sub_terminal_edit_counts", () => {
  const leaf = (id: string, ptyId: number | null): PaneNode => ({ type: "pane", pane: { id, ptyId } as Pane });

  it("hp1_sub_terminal_edit_counts: a ledger from a sub-terminal's PTY marks its repo touched", async () => {
    useTabStore.setState({
      tabs: [{
        id: "a", name: "hub", viewOrder: ["own", "sub"],
        views: {
          own: { id: "own", name: null, spawnedBy: null, root: leaf("p1", 1), activePaneId: "p1", restored: false },
          sub: { id: "sub", name: "web agent", spawnedBy: "own", root: leaf("p2", 7), activePaneId: "p2", restored: false },
        },
      } as unknown as Tab],
    });
    // Only the sub-terminal's session (PTY 7) edited web.
    ledgerFor = (_tab, ptys) => ledgerOf(ptys.includes(7) ? { "/hub": ["notes.md"], "/code/web": ["app.tsx"] } : { "/hub": ["notes.md"] });
    render(<TrailPanel tabId="a" folder="/hub" />);
    const group = await projects();
    await waitFor(() => expect(names(group)).toEqual(["web", "api"]));
    expect(rowText(projectRows(group)[0])).toContain("touched");
    expect(calls("session_ledger_watch").map((a) => a.ptyIds)).toEqual([[1, 7]]);
  });
});

describe("hp1_overflow_not_listed", () => {
  it("hp1_overflow_not_listed: overflow repos are no rows; the group says how many are not shown", async () => {
    opened = hubOf({ overflow: ["/code/x", "/code/y"] });
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    const group = await projects();
    expect(await within(group).findByText("2 more not shown")).toBeTruthy();
    await waitFor(() => expect(names(group)).toEqual(["api", "web"]));
    expect(screen.queryByRole("treeitem", { name: "x" })).toBeNull();
    expect(screen.queryByRole("treeitem", { name: "y" })).toBeNull();
    await waitFor(() => expect(calls("changes_status").map((a) => a.dir)).toContain("/code/web"));
    const asked = [...calls("changes_status"), ...calls("trail_files"), ...calls("trail_read")].map((a) => a.dir ?? a.root);
    expect(asked).not.toContain("/code/x");
    expect(asked).not.toContain("/code/y");
  });
});

describe("hp1_others_not_repeated", () => {
  it("hp1_others_not_repeated: \"Other changes in these repos\" omits a repo the group lists", async () => {
    ledgerFor = () => ledgerOf({ "/hub": ["notes.md"], "/code/api": ["src/a.rs"] });
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    const other = await screen.findByRole("button", { name: "Other changes in these repos (1)" });
    fireEvent.click(other);
    expect(files(screen.getByRole("region", { name: "Other changes" }))).toEqual(["todo.md"]);
    // api's other change is in its Projects row, once.
    const api = await rowOf("api");
    expect(rowText(api)).toContain("touched");
    expect(rowText(api)).toContain("1 other change");
    fireEvent.click(api);
    await waitFor(() => expect(files(api)).toEqual(["src/b.rs"]));
    expect(screen.getAllByTitle("src/b.rs")).toHaveLength(1);
    expect(screen.getAllByTitle("src/a.rs")).toHaveLength(1);
  });
});

describe("hp1 row states", () => {
  it("hp1 row states: a clean repo says no changes; a failed status says so; one still loading says Listing…", async () => {
    opened = hubOf({
      repos: [
        { ...REPOS["/code/api"], via: "projects/api/ACCESS.md" },
        { ...REPOS["/code/web"], via: "projects/web/ACCESS.md" },
        { root: "/code/docs", name: "docs", branch: "main", via: "projects/docs/ACCESS.md" },
      ],
    });
    status["/code/api"] = { ...REPOS["/code/api"], files: [] };
    status["/code/web"] = new Error("boom");
    status["/code/docs"] = "pending";
    render(<CodeTrailTab tabId="a" folder="/hub" ptyIds={[1]} />);
    const api = await rowOf("api");
    await waitFor(() => expect(rowText(api)).toContain("no changes"));
    fireEvent.click(api);
    expect(await within(api).findByText("no changes", { selector: "li" })).toBeTruthy();
    const web = await rowOf("web");
    fireEvent.click(web);
    expect(await within(web).findByText("Can't list changes: Error: boom")).toBeTruthy();
    const docs = await rowOf("docs");
    fireEvent.click(docs);
    expect(await within(docs).findByText("Listing…")).toBeTruthy();
    expect(rowText(docs)).not.toMatch(/change/);
  });
});
