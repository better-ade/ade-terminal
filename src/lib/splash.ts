/** What is left of the splash's own animations in ms; the cursor blinks for ever and does not count. */
function timeLeft(el: HTMLElement): number {
  const left = (el.getAnimations?.({ subtree: true }) ?? []).map(
    (a) => Number(a.effect?.getComputedTiming().endTime ?? 0) - Number(a.currentTime ?? 0),
  );
  return Math.max(0, ...left.filter(Number.isFinite));
}

/**
 * Let the launch splash from index.html play to its end, then fade it out and
 * remove it. Safe to call more than once.
 */
export function hideSplash(immediately = false): void {
  const el = document.getElementById("splash");
  if (!el || el.dataset.hiding) return;
  el.dataset.hiding = "1";
  window.setTimeout(() => {
    // Two frames on, the app's first render is painted: the fade does not start behind it and skip.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.classList.add("splash--out");
      window.setTimeout(() => el.remove(), 350);
    }));
    // A window that is hidden or covered gets no frames: the splash must not stay over the app.
    window.setTimeout(() => el.remove(), 1500);
  }, immediately ? 0 : timeLeft(el));
}
