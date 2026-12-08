import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * Story CT7: the frame on a terminal tab's right (RightPanelFrame) and the
 * docked trail in it (codetrail/TrailPanel). The rule itself, the toggle and
 * auto-open are in src/lib/__tests__/rightPanel.test.ts.
 */

const h = vi.hoisted(() => ({
  home: "/Users/me",
  cwds: {} as Record<string, string | null>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "canonical_dir": return String(args.dir);
      case "trail_open": return { own: { root: String(args.dir), name: "app", branch: "main" }, repos: [], skipped: [], overflow: [] };
      case "changes_status": return { root: String(args.dir), name: "app", branch: "main", files: [] };
      case "changes_ignored": return [];
      case "watch_directory": return 1;
      default: return null;
    }
  }),
  Channel: class { onmessage: ((e: unknown) => void) | null = null; },
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => h.home) }));
vi.mock("@monaco-editor/react", () => import("../editor/__tests__/monacoStub"));
vi.mock("../editor/monacoSetup", () => ({}));
vi.mock("../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async (paneId: string) => h.cwds[paneId] ?? null),
  serializeTerminalBuffer: vi.fn(() => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  detachInstance: vi.fn(),
  focusActiveTerminal: vi.fn(() => false),
}));
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import RightPanelFrame, { EMPTY_TRAIL_MESSAGE, emptyTrailMessage } from "../RightPanelFrame";
import { useTabStore, allTabPanes } from "../../stores/tabStore";
import {
  useRightPanelStore, toggleCodeTrail, openExclusive, closePanel, openPreview, closePreview, noteAgentLaunch, watchTrailAutoOpen, __resetTrailResolves,
} from "../../lib/rightPanel";
import { useAgentStatusStore } from "../../stores/agentStatusStore";
import { keyboardClaimed, __resetKeyboardOwners } from "../../lib/keyboardOwner";
import { SHORTCUT_GROUPS } from "../../lib/shortcutList";
import { SHORTCUTS, shortcutLabel } from "../../lib/shortcuts";

const REPO = resolve(__dirname, "../../..");
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);
const active = () => useTabStore.getState().tabs.find((t) => t.id === useTabStore.getState().activeTabId)!;

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  localStorage.clear();
  h.cwds = {};
  __resetTrailResolves();
  __resetKeyboardOwners();
  useRightPanelStore.setState({ changes: false, preview: false, artifact: false, focusRequest: 0 });
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
  useTabStore.getState().addTab();
  h.cwds[allTabPanes(active())[0].id] = "/p/app";
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1500 });
});

describe("ct7_width_and_keys: the empty message names this platform's key (review 2026-12-03)", () => {
  it("ct7_width_and_keys: off macOS the message shows the Ctrl+Alt+Shift+E label, on macOS ⌘⇧E", () => {
    expect(emptyTrailMessage(false)).toContain(shortcutLabel("toggleCodeTrail", false));
    expect(emptyTrailMessage(false)).not.toContain("⌘");
    expect(emptyTrailMessage(true)).toContain("⌘⇧E");
  });
});

describe("ct7_plain_shell_empty (frame)", () => {
  it("ct7_plain_shell_empty: a new plain tab shows the empty message, and nothing of the trail loads", () => {
    render(<RightPanelFrame zoomed={false} />);
    expect(screen.getByRole("complementary", { name: "Code trail" })).toBeTruthy();
    expect(screen.getByText(EMPTY_TRAIL_MESSAGE)).toBeTruthy();
    expect(EMPTY_TRAIL_MESSAGE).toBe(
      `No agent session in this tab, so there's no trail. ${shortcutLabel("toggleCodeTrail")} or "Toggle Code trail" shows the folder's changes.`,
    );
    expect(calls("trail_open")).toHaveLength(0);
  });

  it("ct7_plain_shell_empty: Close on the empty message → \"dismissed\", and the frame goes", () => {
    render(<RightPanelFrame zoomed={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Close Code trail" }));
    expect(active().trailPanel).toBe("dismissed");
    expect(screen.queryByRole("complementary", { name: "Code trail" })).toBeNull();
  });

  it("ct7_plain_shell_empty: the toggle loads the trail for the tab's folder, with one trail_open", async () => {
    render(<RightPanelFrame zoomed={false} />);
    act(() => toggleCodeTrail());
    // The file's first lazy load of the trail chunk: slow when the whole suite runs.
    await waitFor(() => expect(calls("trail_open")).toHaveLength(1), { timeout: 5000 });
    expect(calls("trail_open")[0][1]).toMatchObject({ tabId: active().id, dir: "/p/app" });
    expect(screen.queryByText(EMPTY_TRAIL_MESSAGE)).toBeNull();
  });
});

describe("ct7_auto_open (frame)", () => {
  it("ct7_auto_open: status on + a picker launch with a resolvable folder opens the trail with exactly one trail_open", async () => {
    useAgentStatusStore.setState({ byPty: {} });
    const pane = allTabPanes(active())[0].id;
    useTabStore.getState().setPtyId(pane, 5);
    const stop = watchTrailAutoOpen();
    try {
      render(<RightPanelFrame zoomed={false} />);
      act(() => noteAgentLaunch(pane));
      act(() => useAgentStatusStore.setState({ byPty: { 5: "working" } }));
      await waitFor(() => expect(calls("trail_open")).toHaveLength(1));
      expect(calls("trail_open")[0][1]).toMatchObject({ tabId: active().id, dir: "/p/app" });
      // Settled: no second open from the second signal.
      await act(() => new Promise((r) => setTimeout(r, 20)));
      expect(calls("trail_open")).toHaveLength(1);
    } finally {
      stop();
      useAgentStatusStore.setState({ byPty: {} });
    }
  });
});

describe("ct7_refused_folder (frame)", () => {
  it("ct7_refused_folder: a tab in home shows the off message and calls no trail_open", async () => {
    h.cwds[allTabPanes(active())[0].id] = "/Users/me";
    render(<RightPanelFrame zoomed={false} />);
    act(() => toggleCodeTrail());
    expect(await screen.findByText("Code trail is off for this folder")).toBeTruthy();
    expect(active().trailFolderRefused).toBe(true);
    expect(calls("trail_open")).toHaveLength(0);
  });

  it("ct7_refused_folder: a folder that can't be read says so, and is read again the next time the trail shows", async () => {
    const pane = allTabPanes(active())[0].id;
    h.cwds[pane] = null;
    render(<RightPanelFrame zoomed={false} />);
    act(() => toggleCodeTrail());
    expect(await screen.findByText(/Couldn't read this tab's folder/)).toBeTruthy();
    h.cwds[pane] = "/p/app";
    act(() => openExclusive("changes"));
    act(() => closePanel("changes"));
    await waitFor(() => expect(calls("trail_open")).toHaveLength(1));
    expect(active().trailFolder).toBe("/p/app");
  });
});

describe("ct7_toggle_replaces_tab (frame)", () => {
  it("ct7_toggle_replaces_tab: an open Changes or Artifact hides the frame; Preview's pop-out does not (story PO1); a zoomed pane hides it", () => {
    const { rerender } = render(<RightPanelFrame zoomed={false} />);
    for (const p of ["changes", "artifact"] as const) {
      act(() => openExclusive(p));
      expect(screen.queryByRole("complementary", { name: "Code trail" })).toBeNull();
      act(() => closePanel(p));
      expect(screen.getByRole("complementary", { name: "Code trail" })).toBeTruthy();
    }
    act(() => openPreview());
    expect(screen.getByRole("complementary", { name: "Code trail" })).toBeTruthy();
    act(() => closePreview());
    rerender(<RightPanelFrame zoomed />);
    expect(screen.queryByRole("complementary", { name: "Code trail" })).toBeNull();
  });

  it("ct7_toggle_replaces_tab: a browser tab shows no frame", () => {
    useTabStore.getState().addBrowserTab("https://example.com");
    expect(active().type).toBe("browser");
    render(<RightPanelFrame zoomed={false} />);
    expect(screen.queryByRole("complementary", { name: "Code trail" })).toBeNull();
  });

  it("ct7_toggle_replaces_tab: App listens for the trail event with toggleCodeTrail, and opens no codetrail tab", () => {
    const app = readFileSync(resolve(REPO, "src/App.tsx"), "utf8");
    expect(app).toMatch(/OPEN_CODE_TRAIL_EVENT,\s*onCodeTrail/);
    // Both the event and ⌘⇧E pass App's zoom and its unzoom: zoomed, the toggle unzooms and shows the trail.
    expect(app).toMatch(/const onCodeTrail = \(\) => toggleCodeTrail\(zoomedRef\.current, unzoom\)/);
    expect(app).toMatch(/toggleCodeTrail: toggleTrail/);
    expect(app).not.toMatch(/openCodeTrail/);
    expect(app).toMatch(/<RightPanelFrame zoomed=\{zoomedPane\}/);
    expect(app).toMatch(/useAutoOpenTrail\(\)/);
  });
});

describe("ct7_width_and_keys", () => {
  it("ct7_width_and_keys: 40% of the window on first use; the terminal keeps 320 px", () => {
    render(<RightPanelFrame zoomed={false} />);
    const frame = screen.getByRole("complementary", { name: "Code trail" });
    expect(frame.style.width).toBe("600px");
    expect(frame.style.minWidth).toBe("280px");
  });

  it("ct7_width_and_keys: a saved width comes back, clamped to leave the terminal 320 px", () => {
    localStorage.setItem("ade-trail-panel-width", "1400");
    render(<RightPanelFrame zoomed={false} />);
    expect(screen.getByRole("complementary", { name: "Code trail" }).style.width).toBe("1180px");
  });

  it("ct7_width_and_keys: Close on the trail → \"closed\"", async () => {
    render(<RightPanelFrame zoomed={false} />);
    act(() => toggleCodeTrail());
    await waitFor(() => expect(active().trailFolder).toBe("/p/app"));
    fireEvent.click(screen.getByRole("button", { name: "Close Code trail" }));
    expect(active().trailPanel).toBe("closed");
  });

  it("ct7_width_and_keys: the trail holds the keyboard while focus is inside it, and lets go when focus leaves", async () => {
    render(<><RightPanelFrame zoomed={false} /><button>outside</button></>);
    act(() => toggleCodeTrail());
    await waitFor(() => expect(document.querySelector(".ct-panel")).toBeTruthy());
    const panel = document.querySelector(".ct-panel") as HTMLElement;
    expect(panel.tabIndex).toBe(-1);
    expect(keyboardClaimed()).toBe(false);
    act(() => panel.focus());
    expect(keyboardClaimed()).toBe(true);
    act(() => screen.getByRole("button", { name: "outside" }).focus());
    expect(keyboardClaimed()).toBe(false);
  });

  it("ct7_width_and_keys: ⌘⇧E (Ctrl+Alt+Shift+E on Linux) toggles the trail, and is listed", () => {
    expect(SHORTCUTS.toggleCodeTrail).toEqual({ key: "e", shift: true });
    expect(shortcutLabel("toggleCodeTrail", true)).toBe("⌘⇧E");
    expect(shortcutLabel("toggleCodeTrail", false)).toBe("Ctrl+Alt+Shift+E");
    const row = SHORTCUT_GROUPS.flatMap((g) => g.items).find((r) => r.action === "Code trail");
    expect(row).toMatchObject({ keys: shortcutLabel("toggleCodeTrail"), short: "Trail" });
    const keys = readFileSync(resolve(REPO, "src/hooks/useKeybindings.ts"), "utf8");
    expect(keys).toMatch(/is\("toggleCodeTrail"\)\) return run\(actions\.toggleCodeTrail\)/);
  });
});
