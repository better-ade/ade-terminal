import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
  Channel: class { onmessage: unknown = null; },
}));

// The terminal hook loads xterm, which probes a canvas jsdom does not have.
vi.mock("../../hooks/useTerminal", () => ({ getPtyCwd: vi.fn(async () => null) }));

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
  // Story PO1: Preview pops out over the window (a portal on document.body),
  // so it takes none of the row; only the file browser shares it.
  it("Preview takes no width in the row", () => {
    const { container: pv } = render(<PreviewPanel onClose={vi.fn()} />);
    expect(pv.childElementCount).toBe(0);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(document.querySelector('[role="complementary"][aria-label="Preview"]')).toBeNull();
  });

  it("lets every side panel shrink, to a stated minimum", () => {
    const { container: fb } = render(<FileBrowser />);
    const el = outer(fb);
    expect(el.style.flexShrink).toBe("1");
    expect(parseFloat(el.style.minWidth)).toBeGreaterThan(0);
  });

  it("fits the minimums and the terminal area in the default window", () => {
    const { container: fb } = render(<FileBrowser />);
    const total = terminalMinWidth() + parseFloat(outer(fb).style.minWidth);
    expect(total).toBeLessThanOrEqual(DEFAULT_WINDOW);
  });
});

/**
 * Story CT7 (ADR 0033): the Code trail frame takes the right side when no
 * other panel is open. Preview pops out over the window (story PO1), so the
 * file browser, the frame's minimum and the terminal area fit the default
 * window with Preview open too.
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
    expect(pv.childElementCount).toBe(0);
    expect(terminalMinWidth() + parseFloat(outer(fb).style.minWidth) + parseFloat(frame.style.minWidth)).toBeLessThanOrEqual(DEFAULT_WINDOW);
  });
});
