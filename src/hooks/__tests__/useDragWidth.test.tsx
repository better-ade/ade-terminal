import { describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useDragWidth } from "../useDragWidth";

function Panel({ rendered }: { rendered?: number }) {
  const { width, onDragStart } = useDragWidth(280, 720, 600);
  return (
    <aside
      aria-label="panel"
      style={{ width }}
      ref={(el) => {
        // jsdom lays nothing out; stand in for a panel squeezed by flex.
        if (el && rendered !== undefined) el.getBoundingClientRect = () => ({ width: rendered }) as DOMRect;
      }}
    >
      <div role="separator" onMouseDown={onDragStart} />
    </aside>
  );
}

const panel = () => screen.getByRole("complementary", { name: "panel" });

describe("useDragWidth", () => {
  it("starts at the initial width and clamps a drag from the left edge to min..max", () => {
    render(<Panel />);
    expect(panel().style.width).toBe("600px");
    fireEvent.mouseDown(screen.getByRole("separator"), { clientX: 1000 });
    fireEvent.mouseMove(document, { clientX: 950 });
    expect(panel().style.width).toBe("650px");
    fireEvent.mouseMove(document, { clientX: 0 });
    expect(panel().style.width).toBe("720px");
    fireEvent.mouseMove(document, { clientX: 5000 });
    expect(panel().style.width).toBe("280px");
    fireEvent.mouseUp(document);
    fireEvent.mouseMove(document, { clientX: 0 });
    expect(panel().style.width).toBe("280px");
  });

  it("starts the drag from the rendered width when the panel is squeezed", () => {
    // Stored 600, but flex shrank it to 300 on screen: narrowing by 50 must
    // narrow what the user sees, not wait for 600 to fall below the space.
    render(<Panel rendered={300} />);
    fireEvent.mouseDown(screen.getByRole("separator"), { clientX: 1000 });
    fireEvent.mouseMove(document, { clientX: 1050 });
    expect(panel().style.width).toBe("280px");
    fireEvent.mouseMove(document, { clientX: 990 });
    expect(panel().style.width).toBe("310px");
    fireEvent.mouseUp(document);
  });
});

/** Story CT7: the trail panel's width, app-wide and saved. */
function Saved({ keep }: { keep?: number }) {
  const { width, onDragStart } = useDragWidth(280, 2000, 600, { storageKey: "ade-trail-panel-width", initialFraction: 0.4, keep });
  return (
    <aside aria-label="panel" style={{ width }}>
      <div role="separator" onMouseDown={onDragStart} />
    </aside>
  );
}

describe("ct7_width_and_keys: useDragWidth with a storage key", () => {
  const setWindow = (w: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
    window.dispatchEvent(new Event("resize"));
  };

  it("ct7_width_and_keys: first use is 40% of the window; a drag is saved and comes back", () => {
    localStorage.clear();
    setWindow(1500);
    const { unmount } = render(<Saved />);
    expect(panel().style.width).toBe("600px");
    fireEvent.mouseDown(screen.getByRole("separator"), { clientX: 1000 });
    fireEvent.mouseMove(document, { clientX: 900 });
    fireEvent.mouseUp(document);
    expect(panel().style.width).toBe("700px");
    expect(localStorage.getItem("ade-trail-panel-width")).toBe("700");
    unmount();
    render(<Saved />);
    expect(panel().style.width).toBe("700px");
  });

  it("ct7_width_and_keys: a saved width that no longer fits is clamped so the terminal keeps 320 px, and re-clamped on resize", () => {
    localStorage.setItem("ade-trail-panel-width", "1100");
    setWindow(1200);
    render(<Saved keep={320} />);
    expect(panel().style.width).toBe("880px");
    act(() => setWindow(900));
    expect(panel().style.width).toBe("580px");
    // Never below the minimum, whatever the window.
    act(() => setWindow(400));
    expect(panel().style.width).toBe("280px");
  });

  it("ct7_width_and_keys: shrinking then growing the window gives back the saved width", () => {
    localStorage.setItem("ade-trail-panel-width", "1100");
    setWindow(1600);
    render(<Saved keep={320} />);
    expect(panel().style.width).toBe("1100px");
    act(() => setWindow(900));
    expect(panel().style.width).toBe("580px");
    act(() => setWindow(1600));
    expect(panel().style.width).toBe("1100px");
  });

  it("ct7_width_and_keys: after a drag, a shrink then grow returns to the dragged width", () => {
    localStorage.clear();
    setWindow(1500);
    render(<Saved keep={320} />);
    fireEvent.mouseDown(screen.getByRole("separator"), { clientX: 1000 });
    fireEvent.mouseMove(document, { clientX: 900 });
    fireEvent.mouseUp(document);
    expect(panel().style.width).toBe("700px");
    act(() => setWindow(800));
    expect(panel().style.width).toBe("480px");
    act(() => setWindow(1500));
    expect(panel().style.width).toBe("700px");
  });

  it("ct7_width_and_keys: a click on the edge without a drag keeps the saved width (review 2026-12-03)", () => {
    localStorage.setItem("ade-trail-panel-width", "1100");
    setWindow(900);
    const { unmount } = render(<Saved keep={320} />);
    expect(panel().style.width).toBe("580px");
    fireEvent.mouseDown(screen.getByRole("separator"), { clientX: 500 });
    fireEvent.mouseUp(document);
    expect(localStorage.getItem("ade-trail-panel-width")).toBe("1100");
    unmount();
    setWindow(1600);
    render(<Saved keep={320} />);
    expect(panel().style.width).toBe("1100px");
  });

  it("ct7_width_and_keys: a garbage saved width falls back to 40%", () => {
    localStorage.setItem("ade-trail-panel-width", "wide");
    setWindow(1000);
    render(<Saved />);
    expect(panel().style.width).toBe("400px");
  });
});
