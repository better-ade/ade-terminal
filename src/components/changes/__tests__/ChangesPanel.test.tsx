import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, act, fireEvent, waitFor, cleanup, within } from "@testing-library/react";

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  channels: [] as { onmessage: ((e: unknown) => void) | null }[],
  diffRenders: [] as Record<string, unknown>[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => (h.handlers[cmd] ? h.handlers[cmd](args) : null)),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
    constructor() { h.channels.push(this); }
  },
}));
vi.mock("@monaco-editor/react", () => ({
  default: () => null,
  DiffEditor: (props: Record<string, unknown>) => {
    h.diffRenders.push(props);
    return <div data-testid="diff-editor" />;
  },
}));
vi.mock("../../editor/monacoSetup", () => ({}));

import { invoke } from "@tauri-apps/api/core";
import ChangesPanel from "../ChangesPanel";
import { CHANGES_VIEW_KEY } from "../../../lib/changes";

type File = { path: string; oldPath: string | null; status: string; added: number; removed: number; binary: boolean; mtimeMs: number | null };
const f = (path: string, over: Partial<File> = {}): File =>
  ({ path, oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 1000, ...over });

/** What changes_status answers per repository root; a folder maps to its root. */
let repos: Record<string, { branch: string; files: File[] } | null>;
const rootOf = (dir: string) => Object.keys(repos).find((r) => dir === r || dir.startsWith(r + "/"));

function calls(cmd: string) {
  return vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, unknown>);
}

const last = <T,>(xs: T[]): T => xs[xs.length - 1];
const row = (path: string) => screen.getByTitle(path);
const unseen = (path: string) => within(row(path)).queryByLabelText("Changed since you last looked");

/** A watcher event on the latest watch. */
function event(path: string) {
  act(() => { h.channels[h.channels.length - 1].onmessage?.({ type: "changed", path, content: "" }); });
}

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  h.channels = [];
  h.diffRenders = [];
  localStorage.clear();
  repos = {
    "/a": { branch: "main", files: [f("keep.txt", { added: 2, removed: 1, mtimeMs: 3000 }), f("src/new.ts", { status: "A", added: 5, mtimeMs: 2000 })] },
    "/b": { branch: "dev", files: [f("other.rs", { mtimeMs: 1000 })] },
  };
  let nextId = 1;
  h.handlers = {
    changes_status: ({ dir }) => {
      const root = rootOf(String(dir));
      if (!root || !repos[root]) return null;
      return { root, name: root.slice(1), ...repos[root] };
    },
    changes_ignored: () => ["target/"],
    changes_diff: ({ path, status }) => ({
      original: status === "A" ? "" : `old ${path}\n`,
      modified: `new ${path}\n`,
      binary: path === "pic.png",
      truncated: path === "big.txt",
      lines: path === "big.txt" ? 7000 : 1,
    }),
    watch_directory: () => nextId++,
    unwatch_directory: () => null,
  };
});
afterEach(() => cleanup());

async function openOn(cwd: string | null) {
  const utils = render(<ChangesPanel cwd={cwd} onClose={vi.fn()} />);
  if (cwd && rootOf(cwd) && repos[rootOf(cwd)!]) await waitFor(() => expect(calls("watch_directory").length).toBeGreaterThan(0));
  return utils;
}

describe("the Changes panel", () => {
  it("lists the files newest first, with the header's totals", async () => {
    await openOn("/a");
    await screen.findByTitle("keep.txt");
    const titles = screen.getAllByRole("listitem").map((li) => li.querySelector("button")?.title);
    expect(titles).toEqual(["keep.txt", "src/new.ts"]);
    expect(screen.getByText(/2 files/)).toBeTruthy();
    expect(screen.getByText("+7")).toBeTruthy();
    expect(screen.getByText("vs HEAD")).toBeTruthy();
    expect(within(row("keep.txt")).getByText("M")).toBeTruthy();
    expect(within(row("src/new.ts")).getByText("A")).toBeTruthy();
    // The watch: the repository's root, no content read, .git, node_modules and the ignored left out.
    const w = calls("watch_directory")[0];
    expect(w.dir).toBe("/a");
    expect(w.withContent).toBe(false);
    expect(w.exclude).toEqual(expect.arrayContaining([".git", "node_modules", "target/"]));
  });

  it("cv_live_refresh: a watcher event refreshes the list, once per burst; .git and ignored paths don't", async () => {
    await openOn("/a");
    await screen.findByTitle("keep.txt");
    const before = calls("changes_status").length;
    repos["/a"]!.files.push(f("added-later.md", { status: "A", mtimeMs: 9000 }));
    for (let i = 0; i < 6; i++) event("/a/added-later.md");
    await screen.findByTitle("added-later.md", undefined, { timeout: 2000 });
    expect(calls("changes_status").length).toBe(before + 1);

    const after = calls("changes_status").length;
    event("/a/.git/index");
    event("/a/target/debug/x");
    event("/a/node_modules/z/index.js");
    await new Promise((r) => setTimeout(r, 700));
    expect(calls("changes_status").length).toBe(after);
  });

  it("cv_click_shows_diff: a click opens the read-only diff against HEAD; untracked has an empty left side; the view is remembered", async () => {
    await openOn("/a");
    fireEvent.click(await screen.findByTitle("src/new.ts"));
    await screen.findByTestId("diff-editor");
    expect(last(calls("changes_diff"))).toEqual({ root: "/a", path: "src/new.ts", oldPath: null, status: "A" });
    let props = last(h.diffRenders);
    expect(props.original).toBe("");
    expect(props.modified).toBe("new src/new.ts\n");
    const opts = props.options as Record<string, unknown>;
    expect(opts.readOnly).toBe(true);
    expect(opts.originalEditable).toBe(false);
    expect(screen.getByText("read-only")).toBeTruthy();

    fireEvent.click(row("keep.txt"));
    await waitFor(() => expect(last(h.diffRenders).original).toBe("old keep.txt\n"));

    // Inline by default; side by side is remembered across a reopen.
    expect((last(h.diffRenders).options as Record<string, unknown>).renderSideBySide).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Side by side" }));
    await waitFor(() => expect((last(h.diffRenders).options as Record<string, unknown>).renderSideBySide).toBe(true));
    expect(localStorage.getItem(CHANGES_VIEW_KEY)).toBe(JSON.stringify("split"));
    cleanup();
    h.diffRenders = [];
    await openOn("/a");
    expect(screen.getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(await screen.findByTitle("keep.txt"));
    await screen.findByTestId("diff-editor");
    props = last(h.diffRenders);
    expect((props.options as Record<string, unknown>).renderSideBySide).toBe(true);
  });

  it("cv_unseen_marker: a file changed again after it was opened is marked; opening it clears the mark", async () => {
    await openOn("/a");
    await screen.findByTitle("keep.txt");
    expect(unseen("keep.txt")).toBeNull();
    fireEvent.click(row("keep.txt"));
    fireEvent.click(row("src/new.ts"));
    await screen.findByTestId("diff-editor");

    repos["/a"]!.files[0] = f("keep.txt", { added: 3, removed: 1, mtimeMs: 5000 });
    event("/a/keep.txt");
    await waitFor(() => expect(unseen("keep.txt")).not.toBeNull(), { timeout: 2000 });
    // The open file is in sight: no mark.
    expect(unseen("src/new.ts")).toBeNull();

    fireEvent.click(row("keep.txt"));
    expect(unseen("keep.txt")).toBeNull();
  });

  it("cv_follows_active_pane: another repository's folder switches the list and the watch", async () => {
    const { rerender } = await openOn("/a");
    await screen.findByTitle("keep.txt");
    const firstId = 1;
    rerender(<ChangesPanel cwd="/b/sub" onClose={vi.fn()} />);
    await screen.findByTitle("other.rs");
    expect(screen.queryByTitle("keep.txt")).toBeNull();
    await waitFor(() => expect(calls("watch_directory").map((a) => a.dir)).toEqual(["/a", "/b"]));
    expect(calls("unwatch_directory")).toContainEqual({ id: firstId });
    expect(screen.getByText(/dev/)).toBeTruthy();

    // A folder in the same repository keeps the watch.
    rerender(<ChangesPanel cwd="/b" onClose={vi.fn()} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls("watch_directory").length).toBe(2);
  });

  it("cv_not_a_repo: a folder outside git says so and starts no watch", async () => {
    await openOn("/loose");
    await screen.findByText("Not a git repository");
    await new Promise((r) => setTimeout(r, 50));
    expect(calls("watch_directory")).toEqual([]);
    expect(calls("changes_ignored")).toEqual([]);
  });

  it("cv_large_and_binary: a binary change says so; a long diff says it was cut", async () => {
    repos["/a"]!.files = [f("pic.png", { binary: true }), f("big.txt", { mtimeMs: 500 })];
    await openOn("/a");
    fireEvent.click(await screen.findByTitle("pic.png"));
    await screen.findByText("binary file changed");
    expect(screen.queryByTestId("diff-editor")).toBeNull();
    fireEvent.click(row("big.txt"));
    await screen.findByText(/first 5,000 lines of 7,000/);
    await screen.findByTestId("diff-editor");
  });

  it("closing unwatches", async () => {
    const { unmount } = await openOn("/a");
    unmount();
    expect(calls("unwatch_directory")).toContainEqual({ id: 1 });
  });
});

describe("cv_budget (the static half; npm run perf:check is the gate)", () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, "../../..", rel), "utf8");
  it("App loads the panel lazily, and the panel loads the diff editor lazily", () => {
    expect(read("App.tsx")).toMatch(/const ChangesPanel = lazy\(\(\) => import\("\.\/components\/changes\/ChangesPanel"\)\)/);
    const panel = read("components/changes/ChangesPanel.tsx");
    expect(panel).toMatch(/lazy\(\(\) => import\("\.\/ChangesDiff"\)\)/);
    expect(panel).not.toMatch(/from "monaco-editor"|from "@monaco-editor\/react"|editor\/monacoSetup/);
  });

  it("the panel invokes only the CV1 commands, CV3's search and the watch", () => {
    // The watch lives in lib/watchRepo.ts, shared with CT1's Code trail.
    const panel = read("components/changes/ChangesPanel.tsx") + read("lib/watchRepo.ts");
    const invoked = [...panel.matchAll(/invoke(?:<[^>]*>)?\("([a-z_]+)"/g)].map((m) => m[1]);
    expect(new Set(invoked)).toEqual(new Set(["changes_status", "changes_ignored", "changes_diff", "changes_search", "watch_directory", "unwatch_directory"]));
  });
});
