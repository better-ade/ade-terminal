import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, act, fireEvent, waitFor, cleanup, within } from "@testing-library/react";

// Story CV3: the Changes panel's search. Each test is named by its AC id.

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  channels: [] as { onmessage: ((e: unknown) => void) | null }[],
  diffProps: [] as Record<string, unknown>[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => (h.handlers[cmd] ? h.handlers[cmd](args) : null)),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
    constructor() { h.channels.push(this); }
  },
}));
// The diff editor itself is Monaco's: here only what the panel hands it matters.
vi.mock("../ChangesDiff", () => ({
  default: (props: Record<string, unknown>) => {
    h.diffProps.push(props);
    return <div data-testid="diff-editor" />;
  },
}));

import { invoke } from "@tauri-apps/api/core";
import ChangesPanel from "../ChangesPanel";
import { IS_MAC } from "../../../lib/shortcuts";
import { SEARCH_DEBOUNCE_MS, pathMatches, revealTarget, type SearchMatch } from "../../../lib/changes";

type File = { path: string; oldPath: string | null; status: string; added: number; removed: number; binary: boolean; mtimeMs: number | null };
const f = (path: string, mtimeMs: number, over: Partial<File> = {}): File =>
  ({ path, oldPath: null, status: "M", added: 1, removed: 1, binary: false, mtimeMs, ...over });

const m = (path: string, side: "+" | "-", line: number, text: string, q = "needle"): SearchMatch => {
  const s = text.toLowerCase().indexOf(q.toLowerCase());
  return { path, side, line, text, ranges: s < 0 ? [] : [[s, s + q.length]], column: s + 1, endColumn: s + 1 + q.length };
};

let files: File[];
let answer: (args: Record<string, unknown>) => { matches: SearchMatch[]; truncated: boolean };

function calls(cmd: string) {
  return vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, unknown>);
}
const last = <T,>(xs: T[]): T => xs[xs.length - 1];
/** The files the list shows, in order (match rows are not files). */
const listed = () => [...document.querySelectorAll<HTMLButtonElement>('ul[aria-label="Changed files"] > li > button.cv-row')].map((b) => b.title);
const box = () => screen.getByRole("searchbox", { name: "Search the changes" });
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  h.channels = [];
  h.diffProps = [];
  localStorage.clear();
  files = [f("src/App.tsx", 3000), f("docs/Notes.md", 2000), f("lib/util.rs", 1000)];
  answer = () => ({
    matches: [
      m("lib/util.rs", "-", 4, "old needle"),
      m("lib/util.rs", "+", 4, "new needle"),
      m("lib/util.rs", "+", 9, "needle again"),
      m("src/App.tsx", "+", 12, "const needle = 1;"),
    ],
    truncated: false,
  });
  h.handlers = {
    changes_status: () => ({ root: "/r", name: "r", branch: "main", files }),
    changes_ignored: () => [],
    changes_diff: ({ path }) => ({ original: `old ${path}\n`, modified: `new ${path}\n`, binary: false, truncated: false, lines: 1 }),
    changes_search: (args) => answer(args),
    watch_directory: () => 1,
    unwatch_directory: () => null,
  };
});
afterEach(() => cleanup());

async function openPanel() {
  render(<ChangesPanel cwd="/r" onClose={vi.fn()} />);
  await screen.findByTitle("src/App.tsx");
  await waitFor(() => expect(calls("watch_directory").length).toBe(1));
  // The watch's first refresh (it catches a change made while it started).
  await waitFor(() => expect(calls("changes_status").length).toBe(2), { timeout: 2000 });
}

describe("CV3: search the Changes panel", () => {
  it("cs_filter_paths: typing filters the list by path, case-insensitively; clearing or Esc restores it", async () => {
    answer = () => ({ matches: [], truncated: false });
    await openPanel();
    type("NOTES");
    expect(listed()).toEqual(["docs/Notes.md"]);
    type("c");
    expect(listed()).toEqual(["src/App.tsx", "docs/Notes.md"]);
    type("");
    expect(listed()).toEqual(["src/App.tsx", "docs/Notes.md", "lib/util.rs"]);

    type("util");
    expect(listed()).toEqual(["lib/util.rs"]);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect((box() as HTMLInputElement).value).toBe("");
    expect(listed()).toEqual(["src/App.tsx", "docs/Notes.md", "lib/util.rs"]);

    // ⌘F (Ctrl+Shift+F off a Mac) with the panel focused focuses the field.
    const panel = screen.getByRole("complementary", { name: "Changes" });
    const ev = IS_MAC ? { key: "f", code: "KeyF", metaKey: true } : { key: "F", code: "KeyF", ctrlKey: true, shiftKey: true };
    (screen.getByTitle("src/App.tsx") as HTMLElement).focus();
    fireEvent.keyDown(panel, ev);
    expect(document.activeElement).toBe(box());
  });

  it("cs_match_rows: match rows show under their file with the count; clicking one opens the diff at that line", async () => {
    await openPanel();
    type("needle");
    await screen.findByText("3 matches");
    // Files that match only by content stay, with their count; the others go.
    expect(listed()).toEqual(["src/App.tsx", "lib/util.rs"]);
    expect(screen.getByText("1 match")).toBeTruthy();
    const util = screen.getByRole("list", { name: "Matches in lib/util.rs" });
    const rows = within(util).getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual(["−4old needle", "+4new needle", "+9needle again"]);
    // The match is highlighted.
    expect(within(rows[1]).getByText("needle").tagName).toBe("MARK");

    fireEvent.click(rows[2]);
    await screen.findByTestId("diff-editor");
    expect(last(calls("changes_diff"))).toMatchObject({ path: "lib/util.rs" });
    expect(last(h.diffProps).path).toBe("lib/util.rs");
    expect(last(h.diffProps).reveal).toMatchObject({ side: "+", line: 9, column: 1, endColumn: 7 });
    fireEvent.click(rows[0]);
    await waitFor(() => expect(last(h.diffProps).reveal).toMatchObject({ side: "-", line: 4 }));
  });

  it("cs_match_rows: a removed line maps to where the inline diff shows it", () => {
    const changes = [
      { originalStartLineNumber: 4, originalEndLineNumber: 5, modifiedStartLineNumber: 3, modifiedEndLineNumber: 0 },
      { originalStartLineNumber: 9, originalEndLineNumber: 9, modifiedStartLineNumber: 8, modifiedEndLineNumber: 8 },
    ];
    expect(revealTarget(changes, "-", 5, true)).toEqual({ editor: "original", line: 5 });
    expect(revealTarget(changes, "-", 5, false)).toEqual({ editor: "modified", line: 3 });
    expect(revealTarget(changes, "-", 9, false)).toEqual({ editor: "modified", line: 8 });
    expect(revealTarget(changes, "+", 8, false)).toEqual({ editor: "modified", line: 8 });
    expect(revealTarget(null, "-", 2, false)).toEqual({ editor: "modified", line: 2 });
  });

  it("cs_step_matches: Enter and Shift+Enter step through the matches in order, wrapping", async () => {
    await openPanel();
    type("needle");
    await screen.findByText("3 matches");
    const at = () => {
      const r = last(h.diffProps)?.reveal as { path: string; side: string; line: number } | undefined;
      return r ? `${last(h.diffProps).path}:${r.side}${r.line}` : null;
    };
    // The list's order: src/App.tsx is newest, then lib/util.rs in diff order.
    const order = ["src/App.tsx:+12", "lib/util.rs:-4", "lib/util.rs:+4", "lib/util.rs:+9"];
    for (const want of order) {
      fireEvent.keyDown(box(), { key: "Enter" });
      await waitFor(() => expect(at()).toBe(want));
    }
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(at()).toBe(order[0]));
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    await waitFor(() => expect(at()).toBe(order[3]));
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    await waitFor(() => expect(at()).toBe(order[2]));
    expect(screen.getByText("3 of 4")).toBeTruthy();
  });

  it("cs_options: match case and regular expression go to the search; an invalid pattern says so and asks nothing", async () => {
    await openPanel();
    type("needle");
    await waitFor(() => expect(calls("changes_search").length).toBe(1));
    expect(last(calls("changes_search"))).toEqual({ root: "/r", query: "needle", case: false, regex: false });

    fireEvent.click(screen.getByRole("button", { name: "Match case" }));
    await waitFor(() => expect(last(calls("changes_search"))).toEqual({ root: "/r", query: "needle", case: true, regex: false }));
    // Match case narrows the path filter too.
    answer = () => ({ matches: [], truncated: false });
    type("app");
    await waitFor(() => expect(last(calls("changes_search")).query).toBe("app"));
    await waitFor(() => expect(listed()).toEqual([]));
    fireEvent.click(screen.getByRole("button", { name: "Match case" }));
    await waitFor(() => expect(listed()).toEqual(["src/App.tsx"]));

    fireEvent.click(screen.getByRole("button", { name: "Regular expression" }));
    type("u.il\\.rs$");
    await waitFor(() => expect(last(calls("changes_search"))).toEqual({ root: "/r", query: "u.il\\.rs$", case: false, regex: true }));
    expect(listed()).toEqual(["lib/util.rs"]);

    const before = calls("changes_search").length;
    type("needle(");
    await screen.findByText("invalid pattern");
    await wait(SEARCH_DEBOUNCE_MS + 100);
    expect(calls("changes_search").length).toBe(before);
    expect(listed()).toEqual([]);

    // A pattern JavaScript accepts but the search refuses also reads as invalid.
    h.handlers.changes_search = () => Promise.reject("invalid pattern: look-around is not supported");
    type("(?=x)");
    await screen.findByText("invalid pattern");
  });

  it("cs_options: the path filter follows the options", () => {
    expect(pathMatches("src/App.tsx", "app", { case: false, regex: false })).toBe(true);
    expect(pathMatches("src/App.tsx", "app", { case: true, regex: false })).toBe(false);
    expect(pathMatches("src/App.tsx", "a.p", { case: false, regex: false })).toBe(false);
    expect(pathMatches("src/App.tsx", "a.p", { case: false, regex: true })).toBe(true);
    expect(pathMatches("src/App.tsx", "(", { case: false, regex: true })).toBe(false);
  });

  it("cs_live: a watcher refresh reruns the search; typing is debounced to one call per pause", async () => {
    await openPanel();
    for (const t of ["n", "ne", "nee", "need"]) {
      type(t);
      await wait(40);
    }
    expect(calls("changes_search").length).toBe(0);
    await wait(SEARCH_DEBOUNCE_MS + 50);
    expect(calls("changes_search").map((a) => a.query)).toEqual(["need"]);

    // The watcher sees a change: the list refreshes and the search runs again.
    answer = () => ({ matches: [m("docs/Notes.md", "+", 2, "need more", "need")], truncated: false });
    act(() => { h.channels[0].onmessage?.({ type: "changed", path: "/r/docs/Notes.md" }); });
    await waitFor(() => expect(calls("changes_search").length).toBe(2), { timeout: 2000 });
    expect(last(calls("changes_search")).query).toBe("need");
    await screen.findByText("more");
    expect(screen.getByRole("list", { name: "Matches in docs/Notes.md" })).toBeTruthy();

    // A truncated answer says so.
    answer = () => ({ matches: [m("docs/Notes.md", "+", 2, "need more", "need")], truncated: true });
    type("needs");
    await screen.findByText(/first 500 matches/);
  });
});

describe("cs_budget (the static half; npm run perf:check is the gate)", () => {
  it("the search lives in the lazy panel: App imports nothing new", () => {
    const read = (rel: string) => readFileSync(resolve(__dirname, "../../..", rel), "utf8");
    const app = read("App.tsx");
    expect(app).toMatch(/const ChangesPanel = lazy\(\(\) => import\("\.\/components\/changes\/ChangesPanel"\)\)/);
    expect(app).not.toMatch(/changes_search|lib\/changes"/);
  });
});
