import { getCurrentWindow } from "@tauri-apps/api/window";
import { readJson } from "./storage";

/**
 * The Fleet panel's size (story FV1): its default, its limits, the size each
 * window remembers, and the timeline range that follows its width.
 *
 * Saved under `ade-fleet-panel` as `{ [windowLabel]: { width, height } }`. The
 * key is in PERSISTED_KEYS (restored from disk at start) and is not synced: a
 * size belongs to this machine's screen.
 */
export const FLEET_PANEL_KEY = "ade-fleet-panel";

export const PANEL_MIN_WIDTH = 560;
export const PANEL_MIN_HEIGHT = 240;
const DEFAULT_SHARE = 0.8;
const DEFAULT_MAX_WIDTH = 1200;
const DEFAULT_MAX_HEIGHT = 900;

/** The timeline shows 15 minutes at the old width, growing to 60 when wide. */
const RANGE_MIN_MS = 15 * 60_000;
const RANGE_MAX_MS = 60 * 60_000;
const RANGE_WIDE_AT = 1200;

export interface PanelSize {
  width: number;
  height: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, n)));

/** A size within the minimum and the window. A window smaller than the minimum wins. */
export function clampPanelSize(size: PanelSize, vw: number, vh: number): PanelSize {
  return {
    width: clamp(size.width, Math.min(PANEL_MIN_WIDTH, vw), vw),
    height: clamp(size.height, Math.min(PANEL_MIN_HEIGHT, vh), vh),
  };
}

/** 80% of the window, capped at 1200 x 900 and at least 560 wide. */
export function defaultPanelSize(vw: number, vh: number): PanelSize {
  return clampPanelSize(
    {
      width: Math.min(DEFAULT_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, vw * DEFAULT_SHARE)),
      height: Math.min(DEFAULT_MAX_HEIGHT, vh * DEFAULT_SHARE),
    },
    vw,
    vh,
  );
}

/** The timeline's range for a panel this wide, in whole minutes. */
export function rangeForWidth(width: number): number {
  const t = Math.min(1, Math.max(0, (width - PANEL_MIN_WIDTH) / (RANGE_WIDE_AT - PANEL_MIN_WIDTH)));
  const minutes = Math.round((RANGE_MIN_MS + t * (RANGE_MAX_MS - RANGE_MIN_MS)) / 60_000);
  return minutes * 60_000;
}

/** This window's label; "main" outside Tauri. */
export function currentWindowLabel(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    return "main";
  }
}

type Saved = Record<string, PanelSize>;

function isSize(v: unknown): v is PanelSize {
  const s = v as PanelSize | null;
  return !!s && typeof s === "object" && Number.isFinite(s.width) && Number.isFinite(s.height);
}

function readAll(): Saved {
  const all = readJson<unknown>(FLEET_PANEL_KEY, {});
  return all && typeof all === "object" && !Array.isArray(all) ? (all as Saved) : {};
}

/** The size `label` last saved, or null. */
export function loadPanelSize(label: string): PanelSize | null {
  const s = readAll()[label];
  return isSize(s) ? { width: s.width, height: s.height } : null;
}

/** Save this window's size, keeping the other windows' (read-modify-write). */
export function savePanelSize(label: string, size: PanelSize): void {
  try {
    localStorage.setItem(FLEET_PANEL_KEY, JSON.stringify({ ...readAll(), [label]: size }));
  } catch {
    // Storage full or blocked: the size is simply not remembered.
  }
}
