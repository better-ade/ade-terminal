import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import ImageView from "../ImageView";

/**
 * Story IZ1: the image view zooms in and out
 * (`_bmad-output/backlog/story-iz1-the-image-view-zooms.md`).
 *
 * jsdom has no layout, so each test gives the scroll box and the image their
 * sizes. The scroll box pads its content by 16 px on each side.
 */

type Size = { w: number; h: number };

const scroller = () => screen.getByTestId("image-scroll");
const img = () => screen.getByRole("img") as HTMLImageElement;
const button = (label: "Zoom in" | "Zoom out" | "Reset zoom") => screen.getByLabelText(label) as HTMLButtonElement;
const click = (label: "Zoom in" | "Zoom out" | "Reset zoom", times = 1) => {
  for (let i = 0; i < times; i++) fireEvent.click(button(label));
};
const drawn = () => ({ w: img().style.width, h: img().style.height });

function fake(el: HTMLElement, props: Record<string, number>) {
  for (const [k, v] of Object.entries(props)) Object.defineProperty(el, k, { value: v, configurable: true });
}

/** The pane gets its size and the image arrives with its natural size. */
function load(natural: Size, box: Size) {
  fake(scroller(), { offsetWidth: box.w, offsetHeight: box.h, clientWidth: box.w, clientHeight: box.h });
  fake(img(), { naturalWidth: natural.w, naturalHeight: natural.h });
  fireEvent.load(img());
}

/** A tall screenshot (800 x 1200) in a 432 x 332 pane: fitted to 200 x 300. */
function open(path = "/r/tall.png", natural: Size = { w: 800, h: 1200 }, box: Size = { w: 432, h: 332 }) {
  const view = render(<ImageView path={path} data="AAAA" />);
  load(natural, box);
  return view;
}

describe("ImageView zoom (story IZ1)", () => {
  it("iz1_opens_fitted", () => {
    const { unmount } = open();
    expect(screen.getByText("100%")).toBeTruthy();
    expect(button("Reset zoom").disabled).toBe(true);
    expect(drawn()).toEqual({ w: "200px", h: "300px" });
    unmount();
    // 100% is today's view: an image smaller than the pane keeps its own size.
    open("/r/small.png", { w: 100, h: 50 });
    expect(screen.getByText("100%")).toBeTruthy();
    expect(drawn()).toEqual({ w: "100px", h: "50px" });
  });

  it("iz1_buttons_zoom", () => {
    open();
    click("Zoom in");
    expect(screen.getByText("125%")).toBeTruthy();
    expect(drawn()).toEqual({ w: "250px", h: "375px" });
    expect(button("Reset zoom").disabled).toBe(false);
    click("Zoom out");
    expect(screen.getByText("100%")).toBeTruthy();
    expect(drawn()).toEqual({ w: "200px", h: "300px" });
    // Reset returns to 100% from above and from below.
    click("Zoom in", 3);
    expect(screen.getByText("175%")).toBeTruthy();
    click("Reset zoom");
    expect(screen.getByText("100%")).toBeTruthy();
    expect(drawn()).toEqual({ w: "200px", h: "300px" });
    expect(button("Reset zoom").disabled).toBe(true);
    click("Zoom out", 2);
    expect(screen.getByText("50%")).toBeTruthy();
    click("Reset zoom");
    expect(screen.getByText("100%")).toBeTruthy();
    expect(drawn()).toEqual({ w: "200px", h: "300px" });
  });

  it("iz1_limits", () => {
    open();
    click("Zoom out", 3);
    expect(screen.getByText("25%")).toBeTruthy();
    expect(button("Zoom out").disabled).toBe(true);
    expect(button("Zoom in").disabled).toBe(false);
    expect(drawn()).toEqual({ w: "50px", h: "75px" });
    click("Zoom out");
    fireEvent.wheel(scroller(), { deltaY: 100, ctrlKey: true });
    expect(screen.getByText("25%")).toBeTruthy();
    expect(drawn()).toEqual({ w: "50px", h: "75px" });

    click("Zoom in", 15);
    expect(screen.getByText("400%")).toBeTruthy();
    expect(button("Zoom in").disabled).toBe(true);
    expect(button("Zoom out").disabled).toBe(false);
    expect(drawn()).toEqual({ w: "800px", h: "1200px" });
    click("Zoom in");
    fireEvent.wheel(scroller(), { deltaY: -100, ctrlKey: true });
    expect(screen.getByText("400%")).toBeTruthy();
    expect(drawn()).toEqual({ w: "800px", h: "1200px" });
  });

  it("iz1_wheel_zooms", () => {
    open();
    // Ctrl (or a trackpad pinch, which sends ctrl+wheel): up zooms in, down zooms out.
    expect(fireEvent.wheel(scroller(), { deltaY: -100, ctrlKey: true })).toBe(false);
    expect(screen.getByText("125%")).toBeTruthy();
    expect(fireEvent.wheel(scroller(), { deltaY: 100, ctrlKey: true })).toBe(false);
    expect(screen.getByText("100%")).toBeTruthy();
    // ⌘ on macOS.
    expect(fireEvent.wheel(scroller(), { deltaY: -100, metaKey: true })).toBe(false);
    expect(screen.getByText("125%")).toBeTruthy();
    expect(fireEvent.wheel(scroller(), { deltaY: 100, metaKey: true })).toBe(false);
    expect(fireEvent.wheel(scroller(), { deltaY: 100, metaKey: true })).toBe(false);
    expect(screen.getByText("75%")).toBeTruthy();
    // Over the picture itself too.
    expect(fireEvent.wheel(img(), { deltaY: -100, ctrlKey: true })).toBe(false);
    expect(screen.getByText("100%")).toBeTruthy();
    // A plain wheel scrolls: no zoom, default not prevented.
    expect(fireEvent.wheel(scroller(), { deltaY: -100 })).toBe(true);
    expect(fireEvent.wheel(scroller(), { deltaY: 100 })).toBe(true);
    expect(screen.getByText("100%")).toBeTruthy();
    expect(drawn()).toEqual({ w: "200px", h: "300px" });
  });

  it("iz1_wheel_needs_a_full_notch", () => {
    // ⌘/Ctrl + wheel, `times` events of `deltaY`; each one prevents the default.
    const wheel = (deltaY: number, times = 1, deltaMode = 0) => {
      for (let i = 0; i < times; i++) {
        expect(fireEvent.wheel(scroller(), { deltaY, deltaMode, ctrlKey: true })).toBe(false);
      }
    };
    const fresh = () => { cleanup(); open(); };

    // A trackpad's small events: 40 px in all is less than one step.
    open();
    wheel(-4, 10);
    expect(screen.getByText("100%")).toBeTruthy();
    // A full notch steps exactly one level, never two.
    wheel(-100);
    expect(screen.getByText("125%")).toBeTruthy();

    // A huge event is still one step, and saves nothing up for the next events.
    fresh();
    wheel(-1000);
    expect(screen.getByText("125%")).toBeTruthy();
    wheel(-4, 10);
    expect(screen.getByText("125%")).toBeTruthy();

    // A run of small events steps once, when it adds up past 50 px.
    fresh();
    wheel(-4, 12);
    expect(screen.getByText("100%")).toBeTruthy();
    wheel(-4);
    expect(screen.getByText("125%")).toBeTruthy();
    wheel(-4, 10);
    expect(screen.getByText("125%")).toBeTruthy();

    // A change of direction starts the sum again.
    fresh();
    wheel(-4, 10);
    wheel(4);
    wheel(-4, 10);
    expect(screen.getByText("100%")).toBeTruthy();

    // Lines count 40 px and pages 800 px.
    fresh();
    wheel(-1, 1, 1);
    expect(screen.getByText("100%")).toBeTruthy();
    wheel(-1, 1, 1);
    expect(screen.getByText("125%")).toBeTruthy();
    wheel(1, 1, 2);
    expect(screen.getByText("100%")).toBeTruthy();
  });

  it("iz1_scrolls_to_edges", () => {
    // A 400 x 400 image in a 232 x 232 pane: fitted to 200 x 200, filling the 200 x 200 content box.
    open("/r/square.png", { w: 400, h: 400 }, { w: 232, h: 232 });
    const box = scroller();
    // Centred with auto margins, never justify-content / align-items: an
    // overflowing image then scrolls to its left and top edges.
    expect(box.style.overflow).toBe("auto");
    expect(box.style.justifyContent).not.toBe("center");
    expect(box.style.alignItems).not.toBe("center");
    expect(img().style.margin).toBe("auto");

    // Zoomed past the pane, the image's centre stays at the view's centre:
    // image left = 16, view centre = scroll + 116.
    click("Zoom in", 4);
    expect(screen.getByText("200%")).toBeTruthy();
    expect(drawn()).toEqual({ w: "400px", h: "400px" });
    expect([box.scrollLeft, box.scrollTop]).toEqual([100, 100]);

    // Scrolled to the top left, the view's centre is a quarter into the image.
    box.scrollLeft = 0;
    box.scrollTop = 0;
    click("Zoom in");
    expect(drawn()).toEqual({ w: "450px", h: "450px" });
    // A quarter of 450 is 112.5: 16 + 112.5 - 116.
    expect([box.scrollLeft, box.scrollTop]).toEqual([12.5, 12.5]);
    click("Zoom out");
    expect([box.scrollLeft, box.scrollTop]).toEqual([0, 0]);
  });

  it("iz1_new_file_fits", () => {
    const { rerender } = open("/r/a.png");
    click("Zoom in", 2);
    expect(screen.getByText("150%")).toBeTruthy();
    rerender(<ImageView path="/r/b.png" data="BBBB" />);
    expect(screen.getByText("100%")).toBeTruthy();
    expect(button("Reset zoom").disabled).toBe(true);
    expect(img().getAttribute("src")).toBe("data:image/png;base64,BBBB");
    // a.png's size (200 x 300 fitted, 300 x 450 at 150%) is never applied to b.png.
    expect(["200px", "300px"]).not.toContain(drawn().w);
    load({ w: 100, h: 100 }, { w: 432, h: 332 });
    expect(drawn()).toEqual({ w: "100px", h: "100px" });
  });
});
