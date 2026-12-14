import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { imageMime } from "../../lib/viewerKind";
import { toolbarButton, toolbarStyle } from "./shared";

// Story IZ1: 1 (100%) is the image fitted to the pane.
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;
/** The scroll box's padding on each side, in px. */
const PAD = 16;
/** Wheel px per zoom step, so a trackpad's many small events don't race to a limit. */
const WHEEL_NOTCH = 50;
/** px per WheelEvent.deltaMode unit: pixels, lines, pages. */
const DELTA_PX = [1, 40, 800];

type Size = { w: number; h: number };

/** Where an image `size` px long starts in the scroll box: centred while it fits, else at the edge. */
const imageStart = (client: number, size: number) => PAD + Math.max(0, (client - 2 * PAD - size) / 2);

/**
 * Renders an image from base64 file bytes, fitted to the pane at 100%, with a
 * zoom from 25% to 400% (the buttons, or ⌘/Ctrl + wheel).
 */
export default function ImageView({ path, data }: { path: string; data: string }) {
  const [zoom, setZoom] = useState(1);
  const [natural, setNatural] = useState<Size | null>(null);
  const [box, setBox] = useState<Size | null>(null);
  // Another file starts fitted, and is never drawn at the last one's size.
  const [shownPath, setShownPath] = useState(path);
  if (shownPath !== path) {
    setShownPath(path);
    setZoom(1);
    setNatural(null);
  }
  const scrollRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // The point at the view's centre, as a fraction of the image, kept across a zoom.
  const anchor = useRef<{ x: number; y: number } | null>(null);
  // ⌘/Ctrl + wheel px not yet turned into a step; negative is up (zoom in).
  const wheelSum = useRef(0);

  // The pane's size including any scrollbars, so a zoom that adds them doesn't change the fit.
  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    setBox((b) => (b && b.w === w && b.h === h ? b : { w, h }));
  }, []);

  // Keep the fit current when the pane resizes.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  // Today's view: shrunk to fit the pane, never enlarged.
  const fit = useMemo(() => {
    if (!natural || !box || natural.w <= 0 || natural.h <= 0) return null;
    const s = Math.min(1, (box.w - 2 * PAD) / natural.w, (box.h - 2 * PAD) / natural.h);
    return s > 0 ? { w: natural.w * s, h: natural.h * s } : null;
  }, [natural, box]);

  const zoomBy = (step: number) => {
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, +(zoom + step).toFixed(2)));
    if (z === zoom) return;
    const el = scrollRef.current;
    if (el && fit) {
      const w = fit.w * zoom, h = fit.h * zoom;
      anchor.current = {
        x: (el.scrollLeft + el.clientWidth / 2 - imageStart(el.clientWidth, w)) / w,
        y: (el.scrollTop + el.clientHeight / 2 - imageStart(el.clientHeight, h)) / h,
      };
    }
    setZoom(z);
  };
  const zoomByRef = useRef(zoomBy);
  zoomByRef.current = zoomBy;

  // Put the anchored point back at the view's centre once the image has its new size.
  useLayoutEffect(() => {
    const el = scrollRef.current, a = anchor.current;
    anchor.current = null;
    if (!el || !a || !fit) return;
    const w = fit.w * zoom, h = fit.h * zoom;
    el.scrollLeft = imageStart(el.clientWidth, w) + a.x * w - el.clientWidth / 2;
    el.scrollTop = imageStart(el.clientHeight, h) + a.y * h - el.clientHeight / 2;
  }, [zoom, fit]);

  // ⌘/Ctrl + wheel, and a trackpad pinch sent as ctrl + wheel, zooms. React's
  // onWheel is passive and can't prevent the default, so listen directly.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const dy = e.deltaY * (DELTA_PX[e.deltaMode] ?? 1);
      if (dy === 0) return;
      // The scroll adds up in one direction; a change of direction starts again.
      if (Math.sign(dy) !== Math.sign(wheelSum.current)) wheelSum.current = 0;
      wheelSum.current += dy;
      if (Math.abs(wheelSum.current) < WHEEL_NOTCH) return;
      // One step per event at most: whole notches past it are dropped, not saved up.
      wheelSum.current %= WHEEL_NOTCH;
      zoomByRef.current(dy < 0 ? ZOOM_STEP : -ZOOM_STEP);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onLoad = () => {
    const im = imgRef.current;
    if (!im) return;
    setNatural({ w: im.naturalWidth, h: im.naturalHeight });
    measure();
  };

  const label = { fontSize: "11px", color: "var(--text-secondary)", fontFamily: "monospace" };

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", backgroundColor: "var(--bg-primary)" }}>
      <div style={toolbarStyle}>
        <div style={{ flex: 1 }} />
        <button style={toolbarButton} onClick={() => zoomBy(-ZOOM_STEP)}
          disabled={zoom <= MIN_ZOOM} aria-label="Zoom out">−</button>
        <span style={{ ...label, minWidth: "40px", textAlign: "center" }}>{Math.round(zoom * 100)}%</span>
        <button style={toolbarButton} onClick={() => zoomBy(ZOOM_STEP)}
          disabled={zoom >= MAX_ZOOM} aria-label="Zoom in">+</button>
        <button style={toolbarButton} onClick={() => zoomBy(1 - zoom)}
          disabled={zoom === 1} aria-label="Reset zoom">↺</button>
      </div>
      <div
        ref={scrollRef}
        data-testid="image-scroll"
        // Auto margins centre the image yet keep a zoomed one scrollable to its left and top edges.
        style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", padding: `${PAD}px` }}
      >
        <img
          ref={imgRef}
          src={`data:${imageMime(path)};base64,${data}`}
          alt={path.split("/").pop() ?? "image"}
          onLoad={onLoad}
          style={fit
            ? { display: "block", flexShrink: 0, margin: "auto", width: `${fit.w * zoom}px`, height: `${fit.h * zoom}px` }
            : { display: "block", margin: "auto", maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
        />
      </div>
    </div>
  );
}
