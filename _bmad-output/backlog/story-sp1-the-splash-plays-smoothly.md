---
type: story
title: "SP1: the opening animation plays smoothly"
parent: ""
covers: []
after: []
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# SP1: the opening animation plays smoothly

Status: **Approved** (owner, 2026-12-13: "the intro animation of ade when you open it is not as smooth, we need to
improve that"). Risk: **medium**, front end only. Review: the build's quick review on the smaller model. Verification:
the command in `docs/architecture.md`.

## Today
The splash plays while the app loads, so the main thread is busy. It animated shapes inside one `<svg>`
(`stroke-dashoffset`, a scale on each dot) under a `drop-shadow` filter. WebKit, which draws the app on macOS, paints
those on the main thread, so frames are dropped. `hideSplash` also waited until 900 ms after the page started, while the
last dot ended at 1,160 ms, so the fade cut the animation off.

## Change
- `index.html`, `public/splash.css`: each moving part is its own HTML layer, and only `opacity` and `transform` move.
  The compositor runs those while the main thread is busy. The outline turns in instead of being drawn.
- `src/lib/splash.ts`: the splash leaves when its own animations have ended, read from the page, then two frames later
  fades, so the app's first render does not swallow the start of the fade.
- The whole animation is shorter: 0.8 s, where it was 1.16 s.

## Acceptance criteria (vitest)
1. Only `opacity` and `transform` are animated, and nothing inside an `<svg>` is (`splash.test.ts`).
2. The fade starts when the last part has ended, whatever the timings in the CSS, and the blinking cursor does not hold
   it; asked to leave at once, it does (`splash.test.ts`).
3. Reduced motion shows the finished mark with nothing moving (`splash.test.ts`).
4. The stylesheet stays a file, with no inline style (`noInlineStyles.test.ts`).

## Not in this story
The time the app takes to load.
