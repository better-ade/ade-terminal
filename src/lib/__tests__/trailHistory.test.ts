import { describe, it, expect } from "vitest";
import {
  EMPTY_HISTORY, HISTORY_MAX, canGoBack, canGoForward, current, formatTrailSteps, goBack, goForward, goTo, pushStep,
  type TrailStep,
} from "../trailHistory";

/**
 * Story CT3: the Code trail's history (`.ade/context/code-trail.md`, "Links
 * and history"). ln_history's component half (the toolbar and ⌥← ⌥→) is in
 * `src/components/codetrail/__tests__/CodeTrailLinks.test.tsx`.
 */

const step = (path: string, line = 1, symbol?: string): TrailStep => ({ root: "/w/app", path, line, column: 1, ...(symbol ? { symbol } : {}) });

describe("ln_history", () => {
  it("back and forward walk the steps; neither moves past an end", () => {
    let h = pushStep(EMPTY_HISTORY, step("a.ts"));
    h = pushStep(h, step("b.ts", 4));
    h = pushStep(h, step("c.ts", 9));
    expect(current(h)?.path).toBe("c.ts");
    expect(canGoForward(h)).toBe(false);

    h = goBack(h);
    expect(current(h)?.path).toBe("b.ts");
    h = goBack(h);
    expect(current(h)?.path).toBe("a.ts");
    expect(canGoBack(h)).toBe(false);
    expect(goBack(h)).toBe(h);

    h = goForward(h);
    expect(current(h)).toEqual(step("b.ts", 4));
    h = goForward(goForward(h));
    expect(current(h)?.path).toBe("c.ts");
    expect(h.steps).toHaveLength(3);
  });

  it("a new jump after going back drops the forward entries", () => {
    let h = pushStep(pushStep(pushStep(EMPTY_HISTORY, step("a.ts")), step("b.ts")), step("c.ts"));
    h = goBack(goBack(h));
    h = pushStep(h, step("d.ts", 2, "run"));
    expect(h.steps.map((s) => s.path)).toEqual(["a.ts", "d.ts"]);
    expect(canGoForward(h)).toBe(false);
    expect(current(h)?.symbol).toBe("run");
  });

  it("the same place twice in a row is one step", () => {
    const h = pushStep(pushStep(EMPTY_HISTORY, step("a.ts", 3)), step("a.ts", 3));
    expect(h.steps).toHaveLength(1);
  });

  it("keeps at most 200 steps, dropping the oldest", () => {
    expect(HISTORY_MAX).toBe(200);
    let h = EMPTY_HISTORY;
    for (let i = 1; i <= 205; i++) h = pushStep(h, step("f.ts", i));
    expect(h.steps).toHaveLength(200);
    expect(h.steps[0].line).toBe(6);
    expect(current(h)?.line).toBe(205);
    expect(h.at).toBe(199);
  });

  it("goTo lands on a step without changing the list; out of range is ignored", () => {
    const h = pushStep(pushStep(EMPTY_HISTORY, step("a.ts")), step("b.ts"));
    expect(current(goTo(h, 0))?.path).toBe("a.ts");
    expect(goTo(h, 0).steps).toBe(h.steps);
    expect(goTo(h, 5)).toBe(h);
    expect(goTo(h, -1)).toBe(h);
  });

  it("an empty history has no current step and nowhere to go", () => {
    expect(current(EMPTY_HISTORY)).toBeNull();
    expect(canGoBack(EMPTY_HISTORY)).toBe(false);
    expect(canGoForward(EMPTY_HISTORY)).toBe(false);
  });
});

describe("ln_trail", () => {
  it("Copy trail text is `repo/path:line  symbol`, one step per line", () => {
    const steps = [step("src/lib/git.ts", 12, "readChanges"), { ...step("src/main.rs", 3), root: "/w/api" }];
    const names: Record<string, string> = { "/w/app": "app", "/w/api": "api" };
    expect(formatTrailSteps(steps, (r) => names[r] ?? r)).toBe("app/src/lib/git.ts:12  readChanges\napi/src/main.rs:3");
  });
});
