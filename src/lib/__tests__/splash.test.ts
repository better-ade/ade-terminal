import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hideSplash } from "../splash";

const read = (rel: string) => readFileSync(resolve(__dirname, "../../..", rel), "utf8");
const css = read("public/splash.css").replace(/\/\*[\s\S]*?\*\//g, "");

/** An animation as WebKit reports it: what is left of it is endTime - currentTime. */
const animation = (endTime: number, currentTime: number | null) =>
  ({ currentTime, effect: { getComputedTiming: () => ({ endTime }) } }) as unknown as Animation;

describe("the splash's animation runs without the main thread (story SP1)", () => {
  const frames = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)];

  it("animates opacity and transform only, which the compositor plays while the app loads", () => {
    expect(frames.length).toBeGreaterThan(0);
    for (const [, name, body] of frames) {
      for (const [, prop] of body.matchAll(/[{;]\s*([a-z-]+)\s*:/g)) expect(["opacity", "transform"], `${name}: ${prop}`).toContain(prop);
    }
  });

  it("shows the finished mark with nothing moving when the person asks for less motion", () => {
    const [normal, reduced] = css.split("@media (prefers-reduced-motion: reduce)");
    expect(reduced).toContain("#splash * { animation: none !important; }");
    // Without its animation every part rests where it ends; only what rests hidden has to be shown here.
    const rules = [...normal.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)];
    const hidden = rules.filter(([, sel, body]) => !sel.includes("splash--out") && /opacity:\s*0\b|scale\(0\)/.test(body)).map(([, sel]) => sel.trim());
    expect(hidden).toEqual(["#splash .cursor"]);
    for (const sel of hidden) expect(reduced).toContain(`${sel} { opacity: 1; }`);
  });

  it("animates no shape inside an <svg>: WebKit paints those on the main thread", () => {
    const doc = new DOMParser().parseFromString(read("index.html"), "text/html");
    const animated = [...css.matchAll(/([^{}]+)\{[^{}]*\banimation(?:-name)?\s*:\s*splash-[^{}]*\}/g)].map(([, selector]) => selector.trim());
    expect(animated.length).toBeGreaterThan(3);
    for (const selector of animated) {
      const found = [...doc.querySelectorAll(selector)];
      expect(found.length, selector).toBeGreaterThan(0);
      for (const el of found) expect(el.closest("svg"), selector).toBeNull();
    }
  });
});

describe("hideSplash", () => {
  let splash: HTMLElement;
  const out = () => splash.classList.contains("splash--out");
  // As in a browser: every animation is on a part of the splash, so only `subtree` lists them.
  const play = (...animations: Animation[]) => { splash.getAnimations = (options) => (options?.subtree ? animations : []); };
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="splash"></div>';
    splash = document.getElementById("splash")!;
  });
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

  it("lets the longest animation end, counted from when it started and not from the page's load", () => {
    play(animation(700, 100), animation(400, 100));
    hideSplash();
    vi.advanceTimersByTime(599);
    expect(out()).toBe(false);
    vi.advanceTimersByTime(60);
    expect(out()).toBe(true);
    vi.advanceTimersByTime(400);
    expect(document.getElementById("splash")).toBeNull();
  });

  it("does not wait for the cursor, which blinks for ever, nor when all have ended", () => {
    play(animation(Infinity, 900), animation(700, 700));
    hideSplash();
    vi.advanceTimersByTime(50);
    expect(out()).toBe(true);
  });

  it("waits for the whole of an animation that has not started", () => {
    play(animation(700, null));
    hideSplash();
    vi.advanceTimersByTime(650);
    expect(out()).toBe(false);
    vi.advanceTimersByTime(110);
    expect(out()).toBe(true);
  });

  it("hides at once for a detached window", () => {
    play(animation(700, 0));
    hideSplash(true);
    vi.advanceTimersByTime(50);
    expect(out()).toBe(true);
  });

  it("goes away in a window that gets no frames, hidden or covered while the app loads", () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    try {
      hideSplash();
      vi.advanceTimersByTime(1600);
      expect(document.getElementById("splash")).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it("works where animations cannot be listed, and when called twice", () => {
    hideSplash();
    hideSplash();
    vi.advanceTimersByTime(500);
    expect(document.getElementById("splash")).toBeNull();
    expect(() => hideSplash()).not.toThrow();
  });
});
