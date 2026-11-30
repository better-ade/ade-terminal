import { describe, it, expect, beforeEach } from "vitest";
import {
  FLEET_PANEL_KEY,
  PANEL_MIN_WIDTH,
  clampPanelSize,
  defaultPanelSize,
  loadPanelSize,
  rangeForWidth,
  savePanelSize,
} from "../fleetPanelSize";
import { isPersistedKey } from "../persistence";

const MIN = 60 * 1000;

describe("fv_larger_default: the panel's size with nothing saved", () => {
  it("is 80% of the window", () => {
    expect(defaultPanelSize(1000, 800)).toEqual({ width: 800, height: 640 });
  });

  it("is capped at 1200 x 900", () => {
    expect(defaultPanelSize(3000, 2000)).toEqual({ width: 1200, height: 900 });
  });

  it("is at least 560 wide, but never wider than the window", () => {
    expect(defaultPanelSize(640, 600).width).toBe(PANEL_MIN_WIDTH);
    expect(defaultPanelSize(500, 600).width).toBe(500);
  });
});

describe("fv_resizable: a size is kept within the minimum and the window", () => {
  it("clamps below the minimum and past the window", () => {
    expect(clampPanelSize({ width: 100, height: 50 }, 1400, 900)).toEqual({ width: 560, height: 240 });
    expect(clampPanelSize({ width: 5000, height: 5000 }, 1400, 900)).toEqual({ width: 1400, height: 900 });
  });

  it("rounds to whole pixels", () => {
    expect(clampPanelSize({ width: 700.4, height: 500.6 }, 1400, 900)).toEqual({ width: 700, height: 501 });
  });
});

describe("fv_resizable: the remembered size", () => {
  beforeEach(() => localStorage.clear());

  it("is saved per window, under a key the app saves to disk", () => {
    savePanelSize("main", { width: 900, height: 700 });
    savePanelSize("detached-1", { width: 600, height: 400 });
    expect(loadPanelSize("main")).toEqual({ width: 900, height: 700 });
    expect(loadPanelSize("detached-1")).toEqual({ width: 600, height: 400 });
    expect(loadPanelSize("other")).toBeNull();
    expect(isPersistedKey(FLEET_PANEL_KEY)).toBe(true);
  });

  it("reads a malformed value as nothing saved", () => {
    localStorage.setItem(FLEET_PANEL_KEY, "not json");
    expect(loadPanelSize("main")).toBeNull();
    localStorage.setItem(FLEET_PANEL_KEY, JSON.stringify({ main: { width: "x", height: 3 } }));
    expect(loadPanelSize("main")).toBeNull();
  });
});

describe("fv_range_follows_width: the timeline's range", () => {
  it("is 15 minutes at the old size and below", () => {
    expect(rangeForWidth(400)).toBe(15 * MIN);
    expect(rangeForWidth(560)).toBe(15 * MIN);
  });

  it("grows with the width, up to 60 minutes", () => {
    expect(rangeForWidth(880)).toBe(38 * MIN);
    expect(rangeForWidth(1200)).toBe(60 * MIN);
    expect(rangeForWidth(2400)).toBe(60 * MIN);
    expect(rangeForWidth(700)).toBeLessThan(rangeForWidth(900));
  });
});
