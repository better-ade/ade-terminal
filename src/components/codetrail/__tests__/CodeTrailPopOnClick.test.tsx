import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story CT14: a click on a file in the tree pops it out in the CT8 dialog at
 * once. Each describe is one acceptance criterion, named as the story names
 * it. Since story CT19 every open pops out: trail steps, back and forward and
 * Open path too (ct14_others_stay).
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
import TrailPanel from "../TrailPanel";
import { useTabStore } from "../../../stores/tabStore";
import type { RelatedRepos } from "../../../lib/relatedRepos";
import { repoItem, clickRow, pressRow, escapeDialog } from "./tree";
import type { SessionLedger } from "../../../lib/codeTrail";

beforeAll(async () => {
  await import("../../viewer/CodeView");
});

const API = { root: "/code/api", name: "api", branch: "dev" };
let ledger: SessionLedger | null;
const HUB: RelatedRepos = {
  own: { root: "/hub", name: "hub", branch: "main" },
  repos: [{ root: "/code/api", name: "api", branch: "dev" }],
  skipped: [],
  overflow: [],
};

beforeEach(() => {
  stub.reset();
  h.watches = {};
  ledger = null;
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  h.handlers = {
    trail_open: async () => HUB,
    trail_close: async () => null,
    trail_files_drop: async () => null,
    trail_files: async () => ({ files: ["src/a.rs", "src/b.rs"], capped: false }),
    agent_status_get: async () => ({ project: "/hub", enabled: false, unavailable: null }),
    session_ledger_watch: async ({ onEvent }) => {
      const chan = onEvent as Chan;
      if (ledger) setTimeout(() => chan.onmessage?.(ledger), 0);
      return 1;
    },
    session_ledger_unwatch: async () => null,
    changes_status: async ({ dir }) => dir === "/code/api"
      ? { root: "/code/api", name: "api", branch: "dev", files: ["src/a.rs", "src/b.rs"].map((path) => ({ path, oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 1 })) }
      : { root: "/hub", name: "hub", branch: "main", files: [] },
    changes_ignored: async () => [],
    watch_directory: async ({ dir, onEvent }) => {
      h.watches[String(dir)] = onEvent as Chan;
      return Object.keys(h.watches).length;
    },
    unwatch_directory: async () => null,
    trail_read: async ({ path }) => ({
      text: `// ${path}\nL2\n`,
      marks: { added: [[3, 3]], changed: [], removedAfter: [], deleted: false },
      truncated: false,
    }),
  };
});

const rowOf = async (name: RegExp, scope?: HTMLElement) => {
  const api = await repoItem("api", scope ? within(scope) : undefined);
  return within(api).findByRole("treeitem", { name });
};
const A = /a\.rs/;
const B = /b\.rs/;
const titleOf = (d: HTMLElement) => document.getElementById(d.getAttribute("aria-labelledby")!)?.textContent;
const viewPath = () => document.querySelector(".ct-file[aria-current='true']")?.getAttribute("title");

describe("ct14_click_pops", () => {
  it("ct14_click_pops: a click on a file row in the folder view shows the dialog with that file's name and code", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await clickRow(() => rowOf(A));
    const dialog = await screen.findByRole("dialog");
    expect(titleOf(dialog)).toContain("src/a.rs");
    await waitFor(() => expect(stub.editors.some((e) => e.getValue() === "// src/a.rs\nL2\n")).toBe(true));
    // Since CT19 the dialog is the only view of the file.
    expect(stub.editors).toHaveLength(1);
  });
});

describe("ct18_double_click_stays_open", () => {
  it("ct18_double_click_stays_open: the second click of a double click, on the backdrop, leaves the pop-out open", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await clickRow(() => rowOf(A));
    const dialog = await screen.findByRole("dialog");
    expect(titleOf(dialog)).toContain("src/a.rs");
    const backdrop = screen.getByTestId("overlay-backdrop");
    fireEvent.mouseDown(backdrop, { detail: 2 });
    fireEvent.click(backdrop, { detail: 2 });
    fireEvent.doubleClick(backdrop);
    expect(screen.queryByRole("dialog")).not.toBeNull();
    fireEvent.mouseDown(backdrop, { detail: 1 });
    fireEvent.click(backdrop, { detail: 1 });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("ct14_ledger_click_pops", () => {
  it("ct14_ledger_click_pops: a click on a row in the session's edits shows the dialog", async () => {
    ledger = { sessions: 1, repos: [{ ...API, files: [{ path: "src/b.rs", first: "2026-12-03T01:00:00Z", last: "2026-12-03T01:00:00Z" }] }], outside: 0 };
    render(<CodeTrailTab tabId="t1" folder="/hub" ptyIds={[1]} />);
    await clickRow(() => rowOf(B));
    const dialog = await screen.findByRole("dialog");
    expect(titleOf(dialog)).toContain("src/b.rs");
    await waitFor(() => expect(stub.editors.some((e) => e.getValue() === "// src/b.rs\nL2\n")).toBe(true));
  });
});

describe("ct14_enter_pops", () => {
  it("ct14_enter_pops: Enter on a focused file row does the same", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await pressRow(() => rowOf(A), "Enter");
    expect(titleOf(await screen.findByRole("dialog", {}, { timeout: 3000 }))).toContain("src/a.rs");
  });
});

describe("ct14_docked_pops", () => {
  it("ct14_docked_pops: in the docked panel, a click on a file row shows the dialog", async () => {
    ledger = { sessions: 0, repos: [], outside: 0 };
    render(<TrailPanel tabId="t1" folder="/hub" />);
    await clickRow(() => rowOf(A));
    expect(titleOf(await screen.findByRole("dialog"))).toContain("src/a.rs");
  });
});

describe("ct14_close_keeps", () => {
  it("ct14_close_keeps: Esc closes the dialog; the file stays selected, focus is on its row, back goes to the file before it (in the dialog, CT19)", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await clickRow(() => rowOf(A));
    await escapeDialog();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: A, current: true })));
    expect(viewPath()).toBe("src/a.rs");

    await clickRow(() => rowOf(B));
    await escapeDialog();
    expect(viewPath()).toBe("src/b.rs");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(viewPath()).toBe("src/a.rs"));
    expect(titleOf(await screen.findByRole("dialog"))).toContain("src/a.rs");
  });
});

describe("ct14_others_stay", () => {
  it("ct14_others_stay: a trail step, back and forward, and Open path each show the file in the dialog (story CT19)", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    await clickRow(() => rowOf(A));
    await escapeDialog();
    await clickRow(() => rowOf(B));
    await escapeDialog();
    /** The dialog shows `path`, the selected row is its file; then it closes. */
    const popped = async (path: string) => {
      await waitFor(() => expect(viewPath()).toBe(path));
      expect(titleOf(await screen.findByRole("dialog"))).toContain(path);
      await escapeDialog();
    };

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await popped("src/a.rs");
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await popped("src/b.rs");
    // A trail step.
    const trail = screen.getByRole("region", { name: "Trail" });
    const step = within(trail).getAllByRole("button").find((b) => /a\.rs/.test(b.textContent ?? ""))!;
    fireEvent.click(step);
    await popped("src/a.rs");
    // Open path.
    const box = screen.getByRole("combobox", { name: "Open path" });
    fireEvent.change(box, { target: { value: "/code/api/src/b.rs" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await popped("src/b.rs");
  });
});
