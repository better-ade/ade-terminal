import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
  Channel: class { onmessage: unknown = null; },
}));

// The terminal hook loads xterm, which probes a canvas jsdom does not have:
// no terminal is drawn here (PaneContainer and TerminalPane are stubbed for
// App, story FS1), and the hook's calls answer nothing.
vi.mock("../../hooks/useTerminal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPtyCwd: vi.fn(async () => null),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
  stopIdlePolling: vi.fn(),
  focusActiveTerminal: vi.fn(() => true),
}));
// App, for story FS1's layout: only its frame, no terminal, scratchpad or tour.
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/Users/me") }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../PaneContainer", () => ({ default: () => null }));
vi.mock("../TerminalPane", () => ({ default: () => null }));
vi.mock("../Scratchpad", () => ({ default: () => null }));
vi.mock("../Tour", () => ({ default: () => null }));
vi.mock("../../lib/terminalOpen", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalOpen: () => () => {},
}));
vi.mock("../../stores/agentStatusStore", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  watchAgentStatus: () => () => {},
}));

import PreviewPanel from "../PreviewPanel";
import FileBrowser from "../FileBrowser";

/**
 * jsdom lays nothing out, so the window-fit guarantee is checked as a budget:
 * every side panel may shrink (flex-shrink 1) down to a stated minimum, and
 * those minimums plus the terminal area's fit the default 1200 px window. The
 * real layout with both panels open at 1200 px still needs a look in the
 * running app.
 */
const DEFAULT_WINDOW = 1200;

const outer = (el: HTMLElement) => el.firstElementChild as HTMLElement;

function terminalMinWidth(): number {
  const app = readFileSync(resolve(__dirname, "../../App.tsx"), "utf8");
  const m = /<div className="overflow-hidden" style=\{\{ minWidth: (\d+), flex: 1 \}\}>/.exec(app);
  if (!m) throw new Error("terminal area not found in App.tsx");
  return Number(m[1]);
}

describe("side panels with file browser and Preview both open", () => {
  const panels = () => {
    const { container: fb } = render(<FileBrowser />);
    const { container: pv } = render(<PreviewPanel onClose={vi.fn()} />);
    return { fileBrowser: outer(fb), preview: outer(pv) };
  };

  it("lets every side panel shrink, to a stated minimum", () => {
    for (const [name, el] of Object.entries(panels())) {
      expect(el.style.flexShrink, name).toBe("1");
      expect(parseFloat(el.style.minWidth), name).toBeGreaterThan(0);
    }
  });

  it("fits the minimums and the terminal area in the default window", () => {
    const p = panels();
    const total = terminalMinWidth() + [p.fileBrowser, p.preview].reduce((n, el) => n + parseFloat(el.style.minWidth), 0);
    expect(total).toBeLessThanOrEqual(DEFAULT_WINDOW);
  });
});

/**
 * Story CT7 (ADR 0033): the Code trail frame takes the right side when no
 * other panel is open, so the right side holds one panel at a time: the
 * frame or Preview, never both. The file browser, the larger of the two
 * minimums and the terminal area fit the default window.
 */
describe("side panels with file browser and the Code trail frame open", () => {
  it("lets the frame shrink to a stated minimum, and fits the default window", async () => {
    const { useTabStore } = await import("../../stores/tabStore");
    const { default: RightPanelFrame } = await import("../RightPanelFrame");
    useTabStore.setState({ tabs: [], activeTabId: "" });
    useTabStore.getState().addTab();
    const { container: fb } = render(<FileBrowser />);
    const { container: fr } = render(<RightPanelFrame zoomed={false} />);
    const { container: pv } = render(<PreviewPanel onClose={vi.fn()} />);
    const frame = outer(fr);
    expect(frame.getAttribute("aria-label")).toBe("Code trail");
    expect(frame.style.flexShrink).toBe("1");
    expect(parseFloat(frame.style.minWidth)).toBeGreaterThan(0);
    const right = Math.max(parseFloat(frame.style.minWidth), parseFloat(outer(pv).style.minWidth));
    expect(terminalMinWidth() + parseFloat(outer(fb).style.minWidth) + right).toBeLessThanOrEqual(DEFAULT_WINDOW);
  });
});

/**
 * Story FS4: a tab's views sit as tabs across the top of the terminal area,
 * so the strip takes no width from the window's row: the Code trail keeps its
 * width rules, and the row's minimums fit the default window without it.
 */
describe("fs4_docked_panel_layout", () => {
  it("fs4_docked_panel_layout: with the Code trail docked, the strip is on top of the terminal, the panel keeps its width rules and the row fits without the strip", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const { useTabStore } = await import("../../stores/tabStore");
    const { default: App } = await import("../../App");
    const strips = await import("../SubTerminalStrip");
    const { TRAIL_FRAME_MIN_WIDTH } = await import("../RightPanelFrame");
    localStorage.clear();
    useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
    useTabStore.getState().addTab();
    const tabId = useTabStore.getState().activeTabId;
    render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    act(() => { window.dispatchEvent(new CustomEvent("open-code-trail")); });
    const frame = await screen.findByRole("complementary", { name: "Code trail" });
    const rules = () => ({ width: frame.style.width, minWidth: frame.style.minWidth, flexShrink: frame.style.flexShrink });
    const before = rules();
    act(() => { useTabStore.getState().addView(tabId, { name: "tests", cwd: null }); });
    const strip = screen.getByRole("tablist", { name: /^Terminals in / });

    // The terminal area sits right before the frame and holds the strip, above its content.
    const area = frame.previousElementSibling as HTMLElement;
    const content = document.getElementById("tab-content")!;
    expect(area.style.minWidth).toBe(`${terminalMinWidth()}px`);
    expect(area.contains(content)).toBe(true);
    expect(area.contains(strip)).toBe(true);
    expect(strip.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The panel keeps its width rules.
    expect(rules()).toEqual(before);
    expect(frame.style.flexShrink).toBe("1");
    expect(parseFloat(frame.style.minWidth)).toBe(TRAIL_FRAME_MIN_WIDTH);
    // The strip takes no width from the row, and its fixed width is gone.
    expect(strip.style.width).toBe("");
    expect("SUB_TERMINAL_STRIP_WIDTH" in strips).toBe(false);
    // The terminal area, the file browser and the frame fit the default window.
    const { container: fb } = render(<FileBrowser />);
    expect(terminalMinWidth() + parseFloat(outer(fb).style.minWidth) + TRAIL_FRAME_MIN_WIDTH).toBeLessThanOrEqual(DEFAULT_WINDOW);
  });
});
