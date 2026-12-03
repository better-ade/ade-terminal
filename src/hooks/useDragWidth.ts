import { useCallback, useEffect, useRef, useState } from "react";

export interface DragWidthOptions {
  /** localStorage key the width is saved under (app-wide); unset: not persisted. */
  storageKey?: string;
  /** First-use width as a fraction of the window, instead of `initial`. */
  initialFraction?: number;
  /** Pixels of the window the rest of the layout keeps (the terminal's minimum). */
  keep?: number;
}

function readSaved(key: string | undefined): number | null {
  if (!key) return null;
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * The width of a right-hand side panel resized by dragging its left edge.
 * Not persisted unless `opts.storageKey` is given (story CT7's trail panel):
 * then the width is read from and saved to localStorage, first use is
 * `initialFraction` of the window, and the width is clamped to what leaves
 * `keep` px of the window, again on every resize.
 *
 * The drag starts from the panel's rendered width (the handle's parent), not
 * the stored one: when flex has squeezed the panel, the stored width is wider
 * than what is on screen, and a drag from it would do nothing until it fell
 * below the space available.
 */
export function useDragWidth(min: number, max: number, initial: number, opts: DragWidthOptions = {}) {
  const { storageKey, initialFraction, keep } = opts;
  const clamp = useCallback((w: number) => {
    const room = keep !== undefined && typeof window !== "undefined" ? window.innerWidth - keep : max;
    return Math.round(Math.max(min, Math.min(max, room, w)));
  }, [min, max, keep]);
  // The width the user wants (saved, first-use or last dragged), before the
  // window's clamp: a resize re-clamps from it, so shrinking then growing the
  // window gives the panel its width back.
  const preferredRef = useRef<number | null>(null);
  const [width, setWidth] = useState(() => {
    if (!storageKey && initialFraction === undefined) return initial;
    const saved = readSaved(storageKey);
    const first = initialFraction !== undefined && typeof window !== "undefined" ? window.innerWidth * initialFraction : initial;
    preferredRef.current = saved ?? first;
    return clamp(preferredRef.current);
  });
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);

  // Re-clamp when the window changes size (only for a panel that asked to keep room).
  useEffect(() => {
    if (keep === undefined) return;
    const onResize = () => setWidth((w) => clamp(preferredRef.current ?? w));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [keep, clamp]);

  const onDragStart = useCallback((e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const rendered = e.currentTarget.parentElement?.getBoundingClientRect().width ?? 0;
    const startWidth = rendered > 0 ? rendered : width;
    let last = width;
    // A press with no move saves nothing: the shown width may be a window clamp
    // of the saved one, and saving it would lose the saved width (review 2026-12-03).
    let moved = false;
    const onMove = (ev: MouseEvent) => {
      moved = true;
      last = clamp(startWidth + startX - ev.clientX);
      preferredRef.current = last;
      setWidth(last);
    };
    const cleanup = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", cleanup);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      cleanupRef.current = null;
      if (storageKey && moved) {
        try {
          localStorage.setItem(storageKey, String(last));
        } catch {
          // Storage full or blocked: the width is a convenience.
        }
      }
    };
    cleanupRef.current?.();
    cleanupRef.current = cleanup;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", cleanup);
  }, [width, clamp, storageKey]);

  return { width, onDragStart };
}
