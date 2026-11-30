import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import type { FleetLane } from "../../../stores/fleetStore";
import { FLEET_PANEL_KEY } from "../../../lib/fleetPanelSize";

const data: { lanes: FleetLane[] } = { lanes: [] };

vi.mock("../../../hooks/useFleetData", () => ({
  useFleetData: () => ({ lanes: data.lanes, groups: [], totalCostCents: 0, runningCount: 0 }),
}));

import FleetPanel from "../FleetPanel";

const MIN = 60_000;

function setWindow(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

function lane(over: Partial<FleetLane> = {}): FleetLane {
  return {
    id: "sub:x", kind: "subagent", parentId: null, tabId: null, tabName: null, paneId: null,
    cwd: "/proj", label: "qa", detail: "", provider: null, model: null, roleId: "qa",
    startTime: Date.now() - 40 * MIN, endTime: Date.now() - 30 * MIN, status: "completed",
    costCents: null, tokens: null, step: null, ...over,
  };
}

function open(onClose = vi.fn()) {
  const r = render(<FleetPanel activeCwd="/proj" onClose={onClose} onExpand={vi.fn()} />);
  return { ...r, onClose, dialog: screen.getByRole("dialog") };
}

function size(dialog: HTMLElement) {
  return { width: parseFloat(dialog.style.width), height: parseFloat(dialog.style.height) };
}

function drag(handle: HTMLElement, dx: number, dy: number) {
  fireEvent.mouseDown(handle, { clientX: 500, clientY: 500 });
  fireEvent.mouseMove(document, { clientX: 500 + dx, clientY: 500 + dy });
  fireEvent.mouseUp(document, { clientX: 500 + dx, clientY: 500 + dy });
}

beforeEach(() => {
  localStorage.clear();
  data.lanes = [];
  setWindow(1440, 1000);
});

afterEach(() => vi.useRealTimers());

describe("fv_larger_default", () => {
  it("opens at 80% of the window, within the caps", () => {
    const { dialog } = open();
    expect(size(dialog)).toEqual({ width: 1152, height: 800 });
  });

  it("is capped at 1200 x 900 on a big window", () => {
    setWindow(2560, 1440);
    expect(size(open().dialog)).toEqual({ width: 1200, height: 900 });
  });
});

describe("fv_resizable", () => {
  it("drags its right edge, its bottom edge and its corner", () => {
    const { dialog } = open();
    // The panel is centred: an edge follows the pointer, so the size changes twice as much.
    drag(screen.getByTestId("fleet-resize-e"), -50, 0);
    expect(size(dialog)).toEqual({ width: 1052, height: 800 });
    drag(screen.getByTestId("fleet-resize-s"), 0, -40);
    expect(size(dialog)).toEqual({ width: 1052, height: 720 });
    drag(screen.getByTestId("fleet-resize-se"), 20, 30);
    expect(size(dialog)).toEqual({ width: 1092, height: 780 });
  });

  it("stays within the minimum and the window", () => {
    const { dialog } = open();
    drag(screen.getByTestId("fleet-resize-se"), -2000, -2000);
    expect(size(dialog)).toEqual({ width: 560, height: 240 });
    drag(screen.getByTestId("fleet-resize-se"), 4000, 4000);
    expect(size(dialog)).toEqual({ width: 1440, height: 1000 });
  });

  it("remembers the size across a close and reopen, from the saved settings", () => {
    const first = open();
    drag(screen.getByTestId("fleet-resize-se"), -100, -100);
    first.unmount();
    expect(JSON.parse(localStorage.getItem(FLEET_PANEL_KEY)!)).toEqual({ main: { width: 952, height: 600 } });
    // An app restart restores the key into localStorage before the panel reads it.
    expect(size(open().dialog)).toEqual({ width: 952, height: 600 });
  });

  it("fits a saved size into a smaller window", () => {
    localStorage.setItem(FLEET_PANEL_KEY, JSON.stringify({ main: { width: 1300, height: 950 } }));
    setWindow(1000, 700);
    expect(size(open().dialog)).toEqual({ width: 1000, height: 700 });
  });
});

describe("fv_full_screen", () => {
  it("the button toggles full screen", () => {
    const { dialog } = open();
    const btn = screen.getByRole("button", { name: "Full screen" });
    fireEvent.click(btn);
    expect(dialog.classList.contains("subagent-panel--full")).toBe(true);
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(btn);
    expect(dialog.classList.contains("subagent-panel--full")).toBe(false);
    expect(size(dialog)).toEqual({ width: 1152, height: 800 });
  });

  it("F toggles full screen, but not while typing in a text field", () => {
    const { dialog } = open();
    fireEvent.keyDown(dialog, { key: "f" });
    expect(dialog.classList.contains("subagent-panel--full")).toBe(true);
    fireEvent.keyDown(dialog, { key: "F", shiftKey: true });
    expect(dialog.classList.contains("subagent-panel--full")).toBe(false);
    const input = document.createElement("input");
    dialog.appendChild(input);
    fireEvent.keyDown(input, { key: "f" });
    expect(dialog.classList.contains("subagent-panel--full")).toBe(false);
    // With a modifier it is someone else's shortcut.
    fireEvent.keyDown(dialog, { key: "f", metaKey: true });
    expect(dialog.classList.contains("subagent-panel--full")).toBe(false);
  });

  it("Esc leaves full screen first, then closes the panel", () => {
    const { dialog, onClose } = open();
    fireEvent.keyDown(dialog, { key: "f" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(dialog.classList.contains("subagent-panel--full")).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps focus trapped in the dialog", () => {
    const { dialog } = open();
    expect(dialog.contains(document.activeElement)).toBe(true);
    const buttons = Array.from(dialog.querySelectorAll("button"));
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    first.focus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("gives focus back to where it was when it closes", () => {
    const before = document.createElement("button");
    document.body.appendChild(before);
    before.focus();
    const { unmount } = open();
    unmount();
    expect(document.activeElement).toBe(before);
    before.remove();
  });
});

describe("fv_range_follows_width", () => {
  it("shows 15 minutes at the old size and more as the panel widens", () => {
    localStorage.setItem(FLEET_PANEL_KEY, JSON.stringify({ main: { width: 560, height: 500 } }));
    data.lanes = [lane()];
    const { dialog } = open();
    expect(dialog.getAttribute("data-range-minutes")).toBe("15");
    // Ended 30 minutes ago: outside a 15 minute range.
    expect(screen.queryByTestId("lane-row")).toBeNull();

    drag(screen.getByTestId("fleet-resize-e"), 200, 0);
    expect(dialog.getAttribute("data-range-minutes")).toBe("43");
    expect(screen.getByTestId("lane-row")).toBeTruthy();
  });

  it("is 60 minutes in full screen", () => {
    localStorage.setItem(FLEET_PANEL_KEY, JSON.stringify({ main: { width: 560, height: 500 } }));
    setWindow(900, 700);
    const { dialog } = open();
    act(() => { fireEvent.click(screen.getByRole("button", { name: "Full screen" })); });
    expect(dialog.getAttribute("data-range-minutes")).toBe("60");
  });

  it("the lanes show their detail in the panel", () => {
    data.lanes = [lane({ endTime: null, status: "running", step: { tool: "Read", summary: "src/App.tsx" } })];
    open();
    expect(screen.getByTestId("lane-step").textContent).toBe("Read src/App.tsx");
  });
});
