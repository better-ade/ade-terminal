import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

/**
 * Story CT8: a source opened from Code trail shows in a dialog, not a tab.
 * Each describe is one acceptance criterion, named as the story names it.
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
import { stub, findMountedEditor } from "../../editor/__tests__/monacoStub";
import CodeTrailTab from "../CodeTrailTab";
import { useTabStore } from "../../../stores/tabStore";
import { IS_MAC, shortcutLabel } from "../../../lib/shortcuts";
import type { RelatedRepos } from "../../../lib/relatedRepos";
import { repoItem } from "./tree";

beforeAll(async () => {
  await import("../../viewer/CodeView");
});

const HUB: RelatedRepos = {
  own: { root: "/hub", name: "hub", branch: "main" },
  repos: [{ root: "/code/api", name: "api", branch: "dev" }],
  skipped: [],
  overflow: [],
};

beforeEach(() => {
  stub.reset();
  h.watches = {};
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  useTabStore.setState({ tabs: [], activeTabId: "" });
  useTabStore.getState().addTab();
  h.handlers = {
    trail_open: async () => HUB,
    trail_close: async () => null,
    changes_status: async ({ dir }) => dir === "/code/api"
      ? { root: "/code/api", name: "api", branch: "dev", files: [{ path: "src/a.rs", oldPath: null, status: "M", added: 1, removed: 0, binary: false, mtimeMs: 1 }] }
      : { root: "/hub", name: "hub", branch: "main", files: [] },
    changes_ignored: async () => [],
    watch_directory: async ({ dir, onEvent }) => {
      h.watches[String(dir)] = onEvent as Chan;
      return Object.keys(h.watches).length;
    },
    unwatch_directory: async () => null,
    trail_read: async () => ({
      text: "L1\nL2\nN1\nL3\n",
      marks: { added: [[3, 3]], changed: [], removedAfter: [], deleted: false },
      truncated: false,
    }),
  };
});

const row = async () => {
  const api = await repoItem("api");
  return within(api).findByRole("treeitem", { name: /a\.rs/ });
};

/** Picks a.rs in the trail, then uses the trail's open action. */
async function openDialog() {
  render(<CodeTrailTab tabId="t1" folder="/hub" />);
  fireEvent.click(await row());
  await findMountedEditor();
  fireEvent.click(await screen.findByRole("button", { name: "Pop out" }));
  return screen.findByRole("dialog");
}

describe("ct8_opens_dialog", () => {
  it("ct8_opens_dialog: the open action shows the file in a modal dialog and adds no tab", async () => {
    const tabsBefore = useTabStore.getState().tabs.length;
    const dialog = await openDialog();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toContain("src/a.rs");
    // The same view the trail shows: the file whole, read-only.
    await waitFor(() => expect(stub.editors).toHaveLength(2));
    expect(stub.editors[1].getValue()).toBe("L1\nL2\nN1\nL3\n");
    expect(within(dialog).getByText("Read-only")).toBeTruthy();
    expect(useTabStore.getState().tabs).toHaveLength(tabsBefore);
    expect(useTabStore.getState().tabs.some((t) => t.type === "editor")).toBe(false);
  });

  it("ct8_opens_dialog: a single click on a row still only selects it", async () => {
    render(<CodeTrailTab tabId="t1" folder="/hub" />);
    const r = await row();
    fireEvent.click(r);
    await findMountedEditor();
    expect(r.getAttribute("aria-current")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("ct8_close_returns_focus", () => {
  it("ct8_close_returns_focus: Esc closes the dialog and focus is back on the file row", async () => {
    await openDialog();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: /a\.rs/, current: true })));
  });

  it("ct8_close_returns_focus: the close button and a click outside close it too", async () => {
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: /a\.rs/, current: true })));

    fireEvent.click(screen.getByRole("button", { name: "Pop out" }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByTestId("overlay-backdrop"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("ct8_maximize", () => {
  it("ct8_maximize: Maximize and the zoom key toggle the full-window size", async () => {
    const dialog = await openDialog();
    const backdrop = screen.getByTestId("overlay-backdrop");
    const max = within(dialog).getByRole("button", { name: "Maximize" });
    // The key shown comes from shortcuts.ts, as the zoom pane key.
    expect(max.getAttribute("title")).toContain(shortcutLabel("zoomPane"));
    expect(max.getAttribute("aria-pressed")).toBe("false");
    expect(backdrop.classList.contains("ui-popup--max")).toBe(false);

    fireEvent.click(max);
    expect(max.getAttribute("aria-pressed")).toBe("true");
    expect(backdrop.classList.contains("ui-popup--max")).toBe(true);

    // ⌘⇧↵ (Ctrl+Alt+Shift+Enter off macOS) restores it, and the app's zoom never sees it.
    const zoom = vi.fn();
    window.addEventListener("keydown", zoom);
    const combo = IS_MAC ? { metaKey: true, shiftKey: true } : { ctrlKey: true, altKey: true, shiftKey: true };
    fireEvent.keyDown(max, { key: "Enter", code: "Enter", ...combo });
    expect(max.getAttribute("aria-pressed")).toBe("false");
    expect(backdrop.classList.contains("ui-popup--max")).toBe(false);
    fireEvent.keyDown(max, { key: "Enter", code: "Enter", ...combo });
    expect(backdrop.classList.contains("ui-popup--max")).toBe(true);
    expect(zoom).not.toHaveBeenCalled();
    window.removeEventListener("keydown", zoom);
  });
});

describe("ct8_open_in_tab", () => {
  it("ct8_open_in_tab: the dialog's Open in a tab opens the file in an editor tab and closes the dialog", async () => {
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Open in a tab" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const editors = useTabStore.getState().tabs.filter((t) => t.type === "editor");
    expect(editors.map((t) => t.editorFilePath)).toEqual(["/code/api/src/a.rs"]);
    // The dialog's view has no second Open in tab of its own.
    expect(screen.queryByRole("button", { name: "Open in tab" })).toBeNull();
  });
});
