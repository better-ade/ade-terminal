import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

// Story MV1: a fake pdf.js. Each page is 100 x 140 at scale 1; render() is recorded.
const pdf = vi.hoisted(() => ({
  pages: 3,
  renders: [] as { page: number; scale: number }[],
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: pdf.pages,
      loadingTask: { destroy: () => {} },
      getPage: async (n: number) => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 140 * scale, scale }),
        render: ({ viewport }: { viewport: { scale: number } }) => {
          pdf.renders.push({ page: n, scale: viewport.scale });
          return { promise: Promise.resolve(), cancel: () => {} };
        },
      }),
    }),
  }),
}));
vi.mock("pdfjs-dist/legacy/build/pdf.worker.mjs?url", () => ({ default: "worker.js" }));

import PdfView from "../PdfView";

// A hand-driven IntersectionObserver: the test says which pages are on screen.
let observers: { cb: IntersectionObserverCallback; els: Set<Element> }[] = [];
class FakeObserver {
  entry: { cb: IntersectionObserverCallback; els: Set<Element> };
  constructor(cb: IntersectionObserverCallback) {
    this.entry = { cb, els: new Set() };
    observers.push(this.entry);
  }
  observe(el: Element) { this.entry.els.add(el); }
  unobserve(el: Element) { this.entry.els.delete(el); }
  disconnect() { this.entry.els.clear(); observers = observers.filter((o) => o !== this.entry); }
  takeRecords() { return []; }
}

function showPages(visible: number[]) {
  for (const o of observers) {
    const entries = [...o.els].map((el) => {
      const n = Number((el as HTMLElement).dataset.page);
      const on = visible.includes(n);
      return { target: el, isIntersecting: on, intersectionRatio: on ? 1 : 0 } as unknown as IntersectionObserverEntry;
    });
    act(() => { o.cb(entries, o as unknown as IntersectionObserver); });
  }
}

let scrolledTo: Element[] = [];

beforeEach(() => {
  pdf.pages = 3;
  pdf.renders = [];
  observers = [];
  scrolledTo = [];
  globalThis.IntersectionObserver = FakeObserver as never;
  Element.prototype.scrollIntoView = function (this: Element) { scrolledTo.push(this); };
  HTMLCanvasElement.prototype.getContext = (() => ({})) as never;
});

async function open() {
  const view = render(<PdfView data="AAAA" />);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return view;
}

const pageEls = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-page]")];
const rendered = () => pdf.renders.map((r) => r.page).sort();
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("PdfView (story MV1)", () => {
  it("pdf_scrolls_all_pages", async () => {
    const { container } = await open();
    const pages = pageEls(container);
    expect(pages).toHaveLength(3);
    // One scrolling container holds every page, each with its own canvas.
    const scroller = container.querySelector<HTMLElement>('[data-testid="pdf-scroll"]')!;
    expect(scroller.style.overflow).toBe("auto");
    for (const p of pages) {
      expect(scroller.contains(p)).toBe(true);
      expect(p.querySelectorAll("canvas")).toHaveLength(1);
      // The placeholder holds the page's height before it is drawn.
      expect(p.style.height).toBe("210px");
    }
    const canvases = [...container.querySelectorAll("canvas")];
    expect(canvases).toHaveLength(3);
    // Moving on scrolls; it never swaps one canvas's page.
    showPages([1]);
    fireEvent.click(screen.getByLabelText("Next page"));
    expect([...container.querySelectorAll("canvas")]).toEqual(canvases);
  });

  it("pdf_lazy_render", async () => {
    pdf.pages = 6;
    await open();
    expect(pdf.renders).toHaveLength(0);
    showPages([3]);
    await settle();
    // The visible page and its neighbours, nothing else.
    expect(rendered()).toEqual([2, 3, 4]);
  });

  it("pdf_page_indicator_follows_scroll", async () => {
    const { container } = await open();
    showPages([1]);
    expect(screen.getByText("1 / 3")).toBeTruthy();
    showPages([2]);
    expect(screen.getByText("2 / 3")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Next page"));
    expect(scrolledTo[scrolledTo.length - 1]).toBe(pageEls(container)[2]);
    expect(screen.getByText("3 / 3")).toBeTruthy();
  });

  it("pdf_zoom_keeps_page", async () => {
    const { container } = await open();
    showPages([2]);
    await settle();
    expect(pdf.renders.every((r) => r.scale === 1.5)).toBe(true);
    pdf.renders = [];
    scrolledTo = [];
    fireEvent.click(screen.getByLabelText("Zoom in"));
    await settle();
    expect(pdf.renders.find((r) => r.page === 2)?.scale).toBe(1.75);
    expect(screen.getByText("2 / 3")).toBeTruthy();
    expect(scrolledTo[scrolledTo.length - 1]).toBe(pageEls(container)[1]);
    expect(pageEls(container)[1].style.height).toBe("245px");
  });
});
