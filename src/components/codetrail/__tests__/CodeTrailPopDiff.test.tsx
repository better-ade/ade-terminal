import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story CT16: the pop-out reads the file in its language, and a changed
 * file's changes side by side (HEAD left, the working copy right). Each
 * describe is one acceptance criterion, named as the story names it.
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
import CodeTrailTab from "../CodeTrailTab";
import { useTabStore } from "../../../stores/tabStore";
import type { RelatedRepos } from "../../../lib/relatedRepos";
import { repoItem, clickRow, escapeDialog } from "./tree";
import { TRAIL_POP_SPLIT_KEY } from "../../../lib/codeTrail";
import { CHANGES_VIEW_KEY } from "../../../lib/changes";
import { isPersistedKey } from "../../../lib/persistence";

beforeAll(async () => {
  await import("../../viewer/CodeView");
  await import("../../changes/ChangesDiff");
});

const HUB: RelatedRepos = {
  own: { root: "/hub", name: "hub", branch: "main" },
  repos: [{ root: "/code/api", name: "api", branch: "dev" }],
  skipped: [],
  overflow: [],
};
const change = (path: string, status = "M", oldPath: string | null = null) =>
  ({ path, oldPath, status, added: 1, removed: 0, binary: false, mtimeMs: 1 });
const TEXT: Record<string, string> = { "bin/doctor": "#!/bin/bash\necho doctor\n" };
/** What changes_diff answers: the working copy's text starts with this. */
let work: string;
let diffOver: Record<string, unknown>;

beforeEach(() => {
  stub.reset();
  h.watches = {};
  work = "work";
  diffOver = {};
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  h.handlers = {
    trail_open: async () => HUB,
    trail_close: async () => null,
    trail_files_drop: async () => null,
    trail_files: async () => ({ files: ["bin/doctor", "src/a.rs", "src/b.rs", "src/c.rs"], capped: false }),
    agent_status_get: async () => ({ project: "/hub", enabled: false, unavailable: null }),
    session_ledger_watch: async () => 1,
    session_ledger_unwatch: async () => null,
    changes_status: async ({ dir }) => dir === "/code/api"
      ? { root: "/code/api", name: "api", branch: "dev", files: [change("src/a.rs", "R", "src/old.rs"), change("src/b.rs"), change("bin/doctor")] }
      : { root: "/hub", name: "hub", branch: "main", files: [] },
    changes_ignored: async () => [],
    watch_directory: async ({ dir, onEvent }) => {
      h.watches[String(dir)] = onEvent as Chan;
      return Object.keys(h.watches).length;
    },
    unwatch_directory: async () => null,
    trail_read: async ({ path }) => ({
      text: TEXT[String(path)] ?? `// ${path}\nL2\n`,
      marks: { added: [[2, 2]], changed: [], removedAfter: [], deleted: false },
      truncated: false,
    }),
    changes_diff: async ({ path }) => ({
      original: path === "bin/doctor" ? "#!/bin/bash\n" : `HEAD ${path}\n`,
      modified: path === "bin/doctor" ? "#!/bin/bash\necho doctor\n" : `${work} ${path}\n`,
      binary: false,
      truncated: false,
      lines: 1,
      ...diffOver,
    }),
  };
});

function calls(cmd: string) {
  return vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, unknown>);
}
const rowOf = async (name: RegExp) => {
  const api = await repoItem("api");
  return within(api).findByRole("treeitem", { name });
};
const A = /a\.rs/;
const B = /b\.rs/;
const toggleIn = (dialog: HTMLElement) => within(dialog).findByRole("button", { name: "Side by side" });
const lastDiff = () => stub.diffEditors[stub.diffEditors.length - 1];
const lastEditor = () => stub.editors[stub.editors.length - 1];

/** The diff in the dialog, once its editor has mounted. */
async function diffIn(dialog: HTMLElement): Promise<HTMLElement> {
  const el = await within(dialog).findByTestId("monaco-diff-stub", {}, { timeout: 5000 });
  await waitFor(() => expect(el.dataset.mounted).toBe("true"), { timeout: 5000 });
  return el;
}

/** Pops out the file `name` matches and presses Side by side. */
async function popSideBySide(name: RegExp): Promise<HTMLElement> {
  await clickRow(() => rowOf(name));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await toggleIn(dialog));
  await diffIn(dialog);
  return dialog;
}

describe("ct16_pop_lang", () => {
  it("ct16_pop_lang: the pop-out of bin/doctor, whose first line is #!/bin/bash, gives its editor the shell language", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await clickRow(() => rowOf(/bin\/doctor/));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByTestId("monaco-stub").dataset.language).toBe("shell"));
    // Side by side, the diff's editor too.
    fireEvent.click(await toggleIn(dialog));
    expect((await diffIn(dialog)).dataset.language).toBe("shell");
  });
});

describe("ct16_diff_toggle", () => {
  it("ct16_diff_toggle: a changed file's pop-out has Side by side, not pressed; pressed, changes_diff is asked and the dialog shows HEAD left, the working copy right", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await clickRow(() => rowOf(A));
    const dialog = await screen.findByRole("dialog");
    const toggle = await toggleIn(dialog);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(calls("changes_diff")).toEqual([]);

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
    const diff = await diffIn(dialog);
    expect(calls("changes_diff").length).toBeGreaterThan(0);
    for (const args of calls("changes_diff")) {
      expect(args).toEqual({ root: "/code/api", path: "src/a.rs", oldPath: "src/old.rs", status: "R" });
    }
    expect(diff.dataset.sideBySide).toBe("true");
    expect(lastDiff().original.getValue()).toBe("HEAD src/a.rs\n");
    expect(lastDiff().modified.getValue()).toBe("work src/a.rs\n");
    expect(within(dialog).queryByTestId("monaco-stub")).toBeNull();
  });
});

describe("ct16_diff_off", () => {
  it("ct16_diff_off: pressed again, the dialog shows the file whole with its marks", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const dialog = await popSideBySide(A);
    const toggle = await toggleIn(dialog);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => expect(within(dialog).queryByTestId("monaco-diff-stub")).toBeNull());
    const code = await within(dialog).findByTestId("monaco-stub", {}, { timeout: 5000 });
    await waitFor(() => expect(code.dataset.mounted).toBe("true"));
    await waitFor(() => expect(lastEditor().getValue()).toBe("// src/a.rs\nL2\n"));
    await waitFor(() => expect(lastEditor().decorationSets.some((set) => set.length > 0)).toBe(true));
  });
});

describe("ct16_diff_remembered", () => {
  it("ct16_diff_remembered: the next pop-out of a changed file opens side by side, also after a new mount of the tab", async () => {
    const first = render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await popSideBySide(A);
    await escapeDialog();

    await clickRow(() => rowOf(B));
    let dialog = await screen.findByRole("dialog");
    expect((await toggleIn(dialog)).getAttribute("aria-pressed")).toBe("true");
    await diffIn(dialog);
    expect(lastDiff().modified.getValue()).toBe("work src/b.rs\n");
    await escapeDialog();

    first.unmount();
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await clickRow(() => rowOf(B));
    dialog = await screen.findByRole("dialog");
    expect((await toggleIn(dialog)).getAttribute("aria-pressed")).toBe("true");
    await diffIn(dialog);
    expect(within(dialog).queryByTestId("monaco-stub")).toBeNull();
    // Across restarts: the key is saved to disk, apart from the Changes view's.
    expect(localStorage.getItem(TRAIL_POP_SPLIT_KEY)).toBe("true");
    expect(isPersistedKey(TRAIL_POP_SPLIT_KEY)).toBe(true);
    expect(TRAIL_POP_SPLIT_KEY).not.toBe(CHANGES_VIEW_KEY);
  });
});

describe("ct16_diff_unchanged", () => {
  it("ct16_diff_unchanged: an unchanged file's pop-out has no toggle and shows the file whole", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    // Side by side is on: still none for a file with no changes.
    await popSideBySide(A);
    await escapeDialog();
    const asked = calls("changes_diff").length;

    const files = () => repoItem("api").then((api) => within(api).findByRole("treeitem", { name: "Files" }));
    await clickRow(files);
    await clickRow(() => files().then((f) => within(f).findByRole("treeitem", { name: "src" })));
    await clickRow(() => files().then((f) => within(f).findByRole("treeitem", { name: "src/c.rs" })));
    const dialog = await screen.findByRole("dialog");
    const code = await within(dialog).findByTestId("monaco-stub", {}, { timeout: 5000 });
    await waitFor(() => expect(code.dataset.mounted).toBe("true"));
    await waitFor(() => expect(lastEditor().getValue()).toBe("// src/c.rs\nL2\n"));
    expect(within(dialog).queryByRole("button", { name: "Side by side" })).toBeNull();
    expect(within(dialog).queryByTestId("monaco-diff-stub")).toBeNull();
    expect(calls("changes_diff").slice(asked)).toEqual([]);
  });
});

describe("ct16_diff_refresh", () => {
  it("ct16_diff_refresh: a status refresh of its repository asks changes_diff again and the diff shows the new text", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const dialog = await popSideBySide(A);
    await waitFor(() => expect(lastDiff().modified.getValue()).toBe("work src/a.rs\n"));
    await waitFor(() => expect(h.watches["/code/api"]).toBeTruthy());
    const asked = calls("changes_diff").length;

    work = "edited";
    act(() => { h.watches["/code/api"].onmessage?.({ type: "changed", path: "/code/api/src/a.rs" }); });
    await waitFor(() => expect(calls("changes_diff").length).toBeGreaterThan(asked), { timeout: 3000 });
    await waitFor(() => expect(lastDiff().modified.getValue()).toBe("edited src/a.rs\n"), { timeout: 3000 });
    expect(lastDiff().original.getValue()).toBe("HEAD src/a.rs\n");
    expect(within(dialog).getByTestId("monaco-diff-stub")).toBeTruthy();
  });
});

describe("ct16_diff_binary_cut", () => {
  it("ct16_diff_binary_cut: a binary diff is said, not shown; a cut one says how much it shows", async () => {
    diffOver = { binary: true };
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await clickRow(() => rowOf(A));
    let dialog = await screen.findByRole("dialog");
    fireEvent.click(await toggleIn(dialog));
    expect(await within(dialog).findByText("binary file changed")).toBeTruthy();
    expect(within(dialog).queryByTestId("monaco-diff-stub")).toBeNull();
    await escapeDialog();

    diffOver = { truncated: true, lines: 7000 };
    await clickRow(() => rowOf(B));
    dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Showing the first 5,000 lines of 7,000.")).toBeTruthy();
    await diffIn(dialog);
  });
});
