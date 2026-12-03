/**
 * Story CT3: the Code trail's history, its back/forward stack and the one
 * trail shown from it (`.ade/context/code-trail.md`, "Links and history").
 * Pure: the tab holds a `TrailHistory` in state and replaces it.
 */

/** One place the reader went: a file of a registered root, at a line. */
export interface TrailStep {
  root: string;
  /** Relative to `root`. */
  path: string;
  /** 1-based. */
  line: number;
  column: number;
  /** The name jumped to, when the jump was a name's. */
  symbol?: string;
}

export interface TrailHistory {
  steps: readonly TrailStep[];
  /** The index of the current step; -1 when empty. */
  at: number;
}

/** The most steps kept; the oldest go first. */
export const HISTORY_MAX = 200;

export const EMPTY_HISTORY: TrailHistory = { steps: [], at: -1 };

const samePlace = (a: TrailStep, b: TrailStep) => a.root === b.root && a.path === b.path && a.line === b.line;

export function current(h: TrailHistory): TrailStep | null {
  return h.steps[h.at] ?? null;
}

/** A jump: the steps after the current one are dropped, then `step` is added. */
export function pushStep(h: TrailHistory, step: TrailStep): TrailHistory {
  const here = current(h);
  if (here && samePlace(here, step) && h.at === h.steps.length - 1 && here.symbol === step.symbol) return h;
  const kept = [...h.steps.slice(0, h.at + 1), step];
  const steps = kept.length > HISTORY_MAX ? kept.slice(kept.length - HISTORY_MAX) : kept;
  return { steps, at: steps.length - 1 };
}

export const canGoBack = (h: TrailHistory) => h.at > 0;
export const canGoForward = (h: TrailHistory) => h.at >= 0 && h.at < h.steps.length - 1;

export function goTo(h: TrailHistory, i: number): TrailHistory {
  return i >= 0 && i < h.steps.length && i !== h.at ? { steps: h.steps, at: i } : h;
}

export const goBack = (h: TrailHistory) => (canGoBack(h) ? goTo(h, h.at - 1) : h);
export const goForward = (h: TrailHistory) => (canGoForward(h) ? goTo(h, h.at + 1) : h);

/** Copy trail: `repo/path:line  symbol`, one step per line. */
export function formatTrailSteps(steps: readonly TrailStep[], nameOf: (root: string) => string): string {
  return steps.map((s) => `${nameOf(s.root)}/${s.path}:${s.line}${s.symbol ? `  ${s.symbol}` : ""}`).join("\n");
}
