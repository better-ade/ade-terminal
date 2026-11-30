import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { base64ToBytes, Centered, toolbarButton, toolbarStyle } from "./shared";

const MIN_SCALE = 0.5;
const MAX_SCALE = 3;
const DEFAULT_SCALE = 1.5;
const SCALE_STEP = 0.25;

type PageSize = { width: number; height: number };

function isCancellation(e: unknown): boolean {
  return e instanceof Error && e.name === "RenderingCancelledException";
}

/**
 * One page: a placeholder of the page's size that draws onto its own canvas
 * only while it is near the screen, and lets the bitmap go when it isn't.
 */
function PdfPage({ doc, num, size, scale, near, divRef, onError }: {
  doc: PDFDocumentProxy;
  num: number;
  size: PageSize;
  scale: number;
  near: boolean;
  divRef: (el: HTMLDivElement | null) => void;
  onError: (doc: PDFDocumentProxy, message: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!near) {
      // Far off screen: free the bitmap; the placeholder keeps the height.
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    let cancelled = false;
    // pdf.js throws if a second render() starts on a canvas before the first
    // is cancelled, so each page cancels its own task on every change.
    let task: RenderTask | null = null;
    (async () => {
      try {
        const pg = await doc.getPage(num);
        if (cancelled) return;
        const viewport = pg.getViewport({ scale });
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        task = pg.render({ canvasContext: ctx, viewport, canvas });
        await task.promise;
      } catch (e) {
        // A cancelled render (scrolled away or zoomed) rejects by design.
        if (!cancelled && !isCancellation(e)) onError(doc, `Could not render page ${num}: ${e}`);
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, num, scale, near, onError]);

  return (
    <div
      ref={divRef}
      data-page={num}
      style={{
        // Auto margins centre a page yet keep a zoomed one scrollable to its left edge.
        width: `${size.width * scale}px`, height: `${size.height * scale}px`, flexShrink: 0, margin: "0 auto",
        backgroundColor: "#fff", boxShadow: "var(--shadow)",
      }}
    >
      <canvas ref={canvasRef} style={{ display: "block", width: "100%", height: "100%" }} />
    </div>
  );
}

/**
 * Renders a PDF with pdf.js as one scrolling column of pages (story MV1).
 * Bundled rather than relying on the webview's built-in viewer because
 * WebKitGTK (Linux) has none, so <embed> leaves PDFs blank there.
 */
export default function PdfView({ data }: { data: string }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  // Each page's size at scale 1, so placeholders hold the right height.
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [page, setPage] = useState(1);
  const [scale, setScale] = useState(DEFAULT_SCALE);
  // Pages on screen and their neighbours: the only ones drawn.
  const [near, setNear] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageEls = useRef<(HTMLDivElement | null)[]>([]);
  // The document on screen: a page of one being torn down can't report an error.
  const liveDoc = useRef<PDFDocumentProxy | null>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  const pageCount = sizes.length;

  // Parse the document once per file.
  useEffect(() => {
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    (async () => {
      try {
        // The legacy build: the modern one calls brand-new builtins such as
        // Map.prototype.getOrInsertComputed, which the macOS/Linux webviews
        // (and current Chromium) don't ship yet, so every page fails to render.
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        // pdf.js needs its worker as a separate file or it falls back to slow
        // main-thread parsing; ?url makes Vite emit it as an asset.
        const workerUrl = (await import("pdfjs-dist/legacy/build/pdf.worker.mjs?url")).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        const d = await pdfjs.getDocument({ data: base64ToBytes(data) }).promise;
        opened = d;
        if (cancelled) { d.loadingTask.destroy(); return; }
        const nums = Array.from({ length: d.numPages }, (_, i) => i + 1);
        const all = await Promise.all(nums.map(async (n) => {
          const vp = (await d.getPage(n)).getViewport({ scale: 1 });
          return { width: vp.width, height: vp.height };
        }));
        if (cancelled) return;
        liveDoc.current = d;
        setDoc(d);
        setSizes(all);
        setPage(1);
        setNear(new Set());
        setScale(DEFAULT_SCALE);
      } catch (e) {
        if (!cancelled) setError(`Could not open PDF: ${e}`);
      }
    })();
    return () => {
      cancelled = true;
      liveDoc.current = null;
      opened?.loadingTask.destroy();
      setDoc(null);
      setSizes([]);
    };
  }, [data]);

  // Which pages are on screen: the indicator follows the most visible one.
  useEffect(() => {
    const root = scrollRef.current;
    if (!doc || !root || pageCount === 0) return;
    const ratios = new Map<number, number>();
    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const n = Number((e.target as HTMLElement).dataset.page);
        if (e.isIntersecting && e.intersectionRatio > 0) ratios.set(n, e.intersectionRatio);
        else ratios.delete(n);
      }
      if (ratios.size === 0) return;
      const next = new Set<number>();
      let best = 0;
      let bestRatio = -1;
      for (const [n, r] of [...ratios].sort((a, b) => a[0] - b[0])) {
        for (const m of [n - 1, n, n + 1]) if (m >= 1 && m <= pageCount) next.add(m);
        if (r > bestRatio) { best = n; bestRatio = r; }
      }
      setNear(next);
      setPage(best);
    }, { root, threshold: [0, 0.25, 0.5, 0.75, 1] });
    for (const el of pageEls.current.slice(0, pageCount)) if (el) observer.observe(el);
    return () => observer.disconnect();
  }, [doc, pageCount]);

  // A zoom keeps you on the page you were reading.
  useLayoutEffect(() => {
    pageEls.current[pageRef.current - 1]?.scrollIntoView({ block: "start" });
  }, [scale]);

  const goTo = (n: number) => {
    const target = Math.min(Math.max(1, n), pageCount);
    pageEls.current[target - 1]?.scrollIntoView({ block: "start" });
    setPage(target);
  };

  const onPageError = useCallback((d: PDFDocumentProxy, message: string) => {
    if (liveDoc.current === d) setError(message);
  }, []);

  if (error) return <Centered color="#f87171">{error}</Centered>;

  const label = { fontSize: "11px", color: "var(--text-secondary)", fontFamily: "monospace" };

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", backgroundColor: "var(--bg-primary)" }}>
      <div style={toolbarStyle}>
        <button style={toolbarButton} onClick={() => goTo(page - 1)}
          disabled={page <= 1} aria-label="Previous page">‹</button>
        <span style={label}>{pageCount === 0 ? "…" : `${page} / ${pageCount}`}</span>
        <button style={toolbarButton} onClick={() => goTo(page + 1)}
          disabled={page >= pageCount} aria-label="Next page">›</button>
        <div style={{ flex: 1 }} />
        <button style={toolbarButton} onClick={() => setScale((s) => Math.max(MIN_SCALE, +(s - SCALE_STEP).toFixed(2)))}
          disabled={scale <= MIN_SCALE} aria-label="Zoom out">−</button>
        <span style={{ ...label, minWidth: "40px", textAlign: "center" }}>
          {Math.round((scale / DEFAULT_SCALE) * 100)}%
        </span>
        <button style={toolbarButton} onClick={() => setScale((s) => Math.min(MAX_SCALE, +(s + SCALE_STEP).toFixed(2)))}
          disabled={scale >= MAX_SCALE} aria-label="Zoom in">+</button>
        <button style={toolbarButton} onClick={() => setScale(DEFAULT_SCALE)}
          disabled={scale === DEFAULT_SCALE} aria-label="Reset zoom">↺</button>
      </div>
      <div
        ref={scrollRef}
        data-testid="pdf-scroll"
        style={{
          flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column",
          alignItems: "flex-start", gap: "16px", padding: "16px",
        }}
      >
        {doc && sizes.map((size, i) => (
          <PdfPage
            key={i}
            doc={doc}
            num={i + 1}
            size={size}
            scale={scale}
            near={near.has(i + 1)}
            divRef={(el) => { pageEls.current[i] = el; }}
            onError={onPageError}
          />
        ))}
      </div>
    </div>
  );
}
