import { createRef } from "react";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story CT10: comment on selected lines in Code trail's file view, and send
 * the comments as one prompt to the terminal (never pressing Enter) or to the
 * scratchpad. Each describe is one acceptance criterion, named as the story
 * names it.
 */

type Handler = (args: Record<string, unknown>) => unknown;
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  writes: [] as { id: number; text: string }[],
  paste: true as boolean | null,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "write_pty") {
      h.writes.push({ id: Number(args.id), text: new TextDecoder().decode(new Uint8Array(args.data as number[])) });
      return null;
    }
    if (h.handlers[cmd]) return h.handlers[cmd](args);
    throw new Error(`unexpected command: ${cmd}`);
  }),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
  },
}));
vi.mock("@monaco-editor/react", () => import("../../editor/__tests__/monacoStub"));
vi.mock("../../editor/monacoSetup", () => ({}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readImage: vi.fn() }));
vi.mock("../../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => null),
  serializeTerminalBuffer: vi.fn(() => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
  isPaneActive: () => false,
  bracketedPasteOn: vi.fn(() => h.paste),
}));
Element.prototype.scrollIntoView = vi.fn();

import { stub, findMountedEditor, selectionOf, type FakeEditor } from "../../editor/__tests__/monacoStub";
import CodeTrailTab from "../CodeTrailTab";
import Scratchpad, { type ScratchpadHandle } from "../../Scratchpad";
import { useTabStore, ownViewOnly, type Tab } from "../../../stores/tabStore";
import { formatPrompt, type LineComment } from "../../../lib/linePrompt";
import type { RelatedRepos } from "../../../lib/relatedRepos";
import { repoItem, dismissPop } from "./tree";

beforeAll(async () => {
  await import("../../viewer/CodeView");
});

const numbered = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n";
const TEXT: Record<string, string> = {
  "src/lib/newTab.ts": numbered("line", 60),
  "src/b.ts": numbered("b", 10),
};
const ONE: RelatedRepos = { own: { root: "/repo", name: "ade", branch: "main" }, repos: [], skipped: [], overflow: [] };
const TWO: RelatedRepos = { ...ONE, repos: [{ root: "/code/api", name: "api", branch: "dev" }] };
const file = (path: string) => ({ path, oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 1 });

function serve(related: RelatedRepos) {
  h.handlers = {
    trail_open: async () => related,
    trail_close: async () => null,
    changes_status: async ({ dir }) => dir === "/repo"
      ? { root: "/repo", name: "ade", branch: "main", files: [file("src/lib/newTab.ts"), file("src/b.ts")] }
      : { root: String(dir), name: "api", branch: "dev", files: [file("src/a.rs")] },
    changes_ignored: async () => [],
    watch_directory: async () => 1,
    unwatch_directory: async () => null,
    trail_files_drop: async () => null,
    trail_read: async ({ path }) => ({
      text: TEXT[String(path)] ?? numbered("a", 5),
      marks: { added: [], changed: [], removedAfter: [], deleted: false },
      truncated: false,
    }),
  };
}

beforeEach(() => {
  stub.reset();
  h.writes.length = 0;
  h.paste = true;
  localStorage.clear();
  const a: Tab = { id: "t1", name: "Terminal", ...ownViewOnly({ type: "pane", pane: { id: "p1", ptyId: 41 } }, "p1") };
  useTabStore.setState({ tabs: [a], activeTabId: "t1", closedTabs: [] });
  serve(ONE);
});

afterEach(() => {
  localStorage.clear();
});

const lastEditor = (): FakeEditor => stub.editors[stub.editors.length - 1];

/** Opens `path` (in the repository section named `repo`) and waits for its editor. */
async function openFile(path: string, repo = "ade") {
  // In Changes: the tab's Opened (kept per tab id) may list it until the status arrives.
  const sec = await within(await repoItem(repo)).findByRole("treeitem", { name: "Changes" });
  const before = stub.editors.length;
  const el = await within(sec).findByRole("treeitem", { name: new RegExp(`(^|/)${path.split("/").pop()!.replace(/\./g, "\\.")}$`) });
  fireEvent.click(el);
  // CT14: the click pops the file out too. Close the dialog and forget its (second) editor:
  // these tests are about the view behind it.
  await waitFor(() => expect(stub.editors.length).toBeGreaterThanOrEqual(before + 2));
  await dismissPop();
  stub.editors.length = before + 1;
  await findMountedEditor();
  await waitFor(() => expect(stub.editors.length).toBeGreaterThan(before));
  await waitFor(() => expect(lastEditor().getValue()).toBe(TEXT[path] ?? numbered("a", 5)));
}

function select(from: number, to?: number) {
  act(() => lastEditor().fire("onDidChangeCursorSelection", selectionOf(from, to)));
}

/** Selects `from`-`to` in the open file and adds `text` as a comment on it. */
function comment(from: number, to: number, text: string) {
  select(from, to);
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Your comment" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
}

const tray = () => screen.queryByRole("region", { name: "Prompt" });
const promptText = () => tray()!.querySelector("pre")!.textContent;
const commentMarks = (ed: FakeEditor) => ed.decorationSets.flat().filter((d) =>
  String((d as { options?: { linesDecorationsClassName?: string } }).options?.linesDecorationsClassName ?? "").includes("ct-comment-mark"));

const quoted = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `> line ${from + i}`).join("\n");
const AC2_PROMPT = [
  "src/lib/newTab.ts:41-48",
  quoted(41, 48),
  "Comment: this should skip ~/.claude folders too",
  "",
  "src/b.ts:2",
  "> b 2",
  "Comment: why here?",
].join("\n");

describe("ct10_select_shows_comment", () => {
  it("ct10_select_shows_comment: selecting lines 41-48 shows the Comment button; no selection, no button", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    expect(screen.queryByRole("button", { name: "Comment" })).toBeNull();

    select(41, 48);
    const button = screen.getByRole("button", { name: "Comment" });
    expect(button.getAttribute("title")).toBe("Comment on lines 41-48");

    select(12);
    expect(screen.queryByRole("button", { name: "Comment" })).toBeNull();
  });

  it("ct10_select_shows_comment: a whole-line selection ending at column 1 of the next line is that line only", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    act(() => lastEditor().fire("onDidChangeCursorSelection", {
      selection: { startLineNumber: 7, startColumn: 1, endLineNumber: 8, endColumn: 1 },
    }));
    expect(screen.getByRole("button", { name: "Comment" }).getAttribute("title")).toBe("Comment on line 7");
  });

  it("ct10_select_shows_comment: the box opens under the last selected line, with room made for it; Cancel drops it", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    select(41, 48);
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(screen.getByRole("textbox", { name: "Your comment" })).toBeTruthy();
    expect([...lastEditor().zones.values()]).toEqual([expect.objectContaining({ afterLineNumber: 48 })]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: "Your comment" })).toBeNull();
    expect(lastEditor().zones.size).toBe(0);
    expect(tray()).toBeNull();
  });

  it("ct10_select_shows_comment: ⌘↵ in the box adds the comment; an empty one is not added", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    select(3, 4);
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    const box = screen.getByRole("textbox", { name: "Your comment" });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true, ctrlKey: true });
    expect(tray()).toBeNull();
    fireEvent.change(box, { target: { value: "  check this  " } });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true, ctrlKey: true });
    expect(screen.queryByRole("textbox", { name: "Your comment" })).toBeNull();
    expect(promptText()).toBe("src/lib/newTab.ts:3-4\n> line 3\n> line 4\nComment: check this");
  });

  it("ct10_select_shows_comment: works in the CT8 dialog too", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    fireEvent.click(await screen.findByRole("button", { name: "Pop out" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(stub.editors).toHaveLength(2));
    select(41, 48);
    fireEvent.click(within(dialog).getByRole("button", { name: "Comment" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Your comment" }), { target: { value: "in the dialog" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(within(dialog).getByRole("region", { name: "Prompt" }).querySelector("pre")!.textContent)
      .toBe(`src/lib/newTab.ts:41-48\n${quoted(41, 48)}\nComment: in the dialog`);
  });
  it("ct10_select_shows_comment: Esc in the dialog's box cancels the box, not the dialog", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    fireEvent.click(await screen.findByRole("button", { name: "Pop out" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(stub.editors).toHaveLength(2));
    select(41, 48);
    fireEvent.click(within(dialog).getByRole("button", { name: "Comment" }));
    fireEvent.keyDown(within(dialog).getByRole("textbox", { name: "Your comment" }), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Your comment" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("ct10_prompt_format", () => {
  it("ct10_prompt_format: two comments in two files build the prompt exactly, in the order added", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    comment(41, 48, "this should skip ~/.claude folders too");
    await openFile("src/b.ts");
    comment(2, 2, "why here?");
    expect(promptText()).toBe(AC2_PROMPT);
    expect(within(tray()!).getByText("2 comments")).toBeTruthy();
  });

  it("ct10_prompt_format: the pure formatter gives the same text", () => {
    const comments: LineComment[] = [
      { root: "/repo", path: "src/lib/newTab.ts", repo: "ade", start: 41, end: 48, lines: TEXT["src/lib/newTab.ts"].split("\n").slice(40, 48), text: "this should skip ~/.claude folders too" },
      { root: "/repo", path: "src/b.ts", repo: "ade", start: 2, end: 2, lines: ["b 2"], text: "why here?" },
    ];
    expect(formatPrompt(comments, false)).toBe(AC2_PROMPT);
  });

  it("ct10_prompt_format: a trail of several repositories names each comment's repository", async () => {
    serve(TWO);
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/b.ts");
    comment(2, 2, "why here?");
    await openFile("src/a.rs", "api");
    comment(1, 1, "and here");
    expect(promptText()).toBe("ade: src/b.ts:2\n> b 2\nComment: why here?\n\napi: src/a.rs:1\n> a 1\nComment: and here");
  });
});

describe("ct10_long_selection", () => {
  it("ct10_long_selection: a 30-line selection gives the range and no quoted lines", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    comment(11, 40, "too long to quote");
    expect(promptText()).toBe("src/lib/newTab.ts:11-40\nComment: too long to quote");
  });

  it("ct10_long_selection: 20 lines are still quoted, 21 are not", () => {
    const at = (start: number, end: number): LineComment => ({
      root: "/r", path: "f.ts", repo: "r", start, end,
      lines: Array.from({ length: end - start + 1 }, (_, i) => `x${start + i}`), text: "c",
    });
    expect(formatPrompt([at(1, 20)], false).split("\n").filter((l) => l.startsWith("> "))).toHaveLength(20);
    expect(formatPrompt([at(1, 21)], false)).toBe("f.ts:1-21\nComment: c");
  });
});

describe("ct10_send_terminal_no_enter", () => {
  it("ct10_send_terminal_no_enter: Send to terminal writes the prompt to the pane's PTY with no trailing \\r, then clears", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    comment(41, 48, "this should skip ~/.claude folders too");
    const prompt = promptText()!;
    fireEvent.click(screen.getByRole("button", { name: "Send to terminal" }));
    await waitFor(() => expect(h.writes).toHaveLength(1));
    expect(h.writes[0].id).toBe(41);
    // A bracketed paste: the agent's input takes the lines as text; nothing submits them.
    expect(h.writes[0].text).toBe(`\x1b[200~${prompt}\x1b[201~`);
    expect(h.writes[0].text).not.toContain("\r");
    expect(h.writes[0].text.endsWith("\r")).toBe(false);
    await waitFor(() => expect(tray()).toBeNull());
    expect(commentMarks(lastEditor())).toHaveLength(0);
  });

  it("ct10_send_terminal_no_enter: control characters in a quoted line can't end the paste or press Enter", async () => {
    TEXT["src/b.ts"] = "ok\nevil\x1b[201~rm -rf ~\r\n";
    try {
      render(<CodeTrailTab tabId="t1" folder="/repo" />);
      await openFile("src/b.ts");
      comment(2, 2, "look");
      fireEvent.click(screen.getByRole("button", { name: "Send to terminal" }));
      await waitFor(() => expect(h.writes).toHaveLength(1));
      expect(h.writes[0].text).toBe("\x1b[200~src/b.ts:2\n> evil[201~rm -rf ~\nComment: look\x1b[201~");
    } finally {
      TEXT["src/b.ts"] = numbered("b", 10);
    }
  });

  it("ct10_send_terminal_no_enter: a terminal without bracketed paste gets nothing, and the comments stay", async () => {
    h.paste = false;
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    comment(41, 48, "keep me");
    fireEvent.click(screen.getByRole("button", { name: "Send to terminal" }));
    expect(await within(tray()!).findByRole("status")).toBeTruthy();
    expect(h.writes).toEqual([]);
    expect(promptText()).toContain("Comment: keep me");
  });

  it("ct10_send_terminal_no_enter: no terminal in the tab: nothing written, the comments stay", async () => {
    const a: Tab = { id: "t1", name: "Terminal", ...ownViewOnly({ type: "pane", pane: { id: "p1", ptyId: null } }, "p1") };
    useTabStore.setState({ tabs: [a], activeTabId: "t1" });
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    comment(41, 48, "keep me");
    fireEvent.click(screen.getByRole("button", { name: "Send to terminal" }));
    expect(await within(tray()!).findByRole("status")).toBeTruthy();
    expect(h.writes).toEqual([]);
  });
});

describe("ct10_send_scratchpad", () => {
  it("ct10_send_scratchpad: Send to scratchpad appends to the draft and opens it", async () => {
    localStorage.setItem("ade-scratchpad-draft", "earlier draft");
    const pad = createRef<ScratchpadHandle>();
    render(<><Scratchpad ref={pad} /><CodeTrailTab tabId="t1" folder="/repo" /></>);
    act(() => pad.current!.close());
    expect(pad.current!.isOpen).toBe(false);
    await openFile("src/lib/newTab.ts");
    comment(41, 48, "this should skip ~/.claude folders too");
    const prompt = promptText()!;
    fireEvent.click(screen.getByRole("button", { name: "Send to scratchpad" }));
    await waitFor(() => expect(pad.current!.isOpen).toBe(true));
    const draft = document.querySelector<HTMLTextAreaElement>('textarea[placeholder^="Type your thoughts"]')!;
    expect(draft.value).toBe(`earlier draft\n\n${prompt}`);
    expect(h.writes).toEqual([]);
    expect(tray()).toBeNull();
  });

  it("ct10_send_scratchpad: an empty draft takes the prompt alone", async () => {
    const pad = createRef<ScratchpadHandle>();
    render(<Scratchpad ref={pad} />);
    act(() => pad.current!.append("hello"));
    const draft = document.querySelector<HTMLTextAreaElement>('textarea[placeholder^="Type your thoughts"]')!;
    expect(draft.value).toBe("hello");
  });
});

describe("ct10_clear", () => {
  it("ct10_clear: Clear removes the markers and the tray empties", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    comment(41, 48, "one");
    comment(3, 3, "two");
    const ed = lastEditor();
    expect(commentMarks(ed)).toHaveLength(2);
    expect(commentMarks(ed)[0]).toMatchObject({ range: { startLineNumber: 41, endLineNumber: 48 } });
    fireEvent.click(within(tray()!).getByRole("button", { name: "Clear" }));
    expect(tray()).toBeNull();
    expect(commentMarks(ed)).toHaveLength(0);
    expect(h.writes).toEqual([]);
  });

  it("ct10_clear: markers show only on the file they were made in", async () => {
    render(<CodeTrailTab tabId="t1" folder="/repo" />);
    await openFile("src/lib/newTab.ts");
    comment(41, 48, "one");
    await openFile("src/b.ts");
    expect(commentMarks(lastEditor())).toHaveLength(0);
  });
});
