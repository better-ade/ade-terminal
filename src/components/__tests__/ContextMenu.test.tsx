import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ContextMenu from "../ContextMenu";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("ContextMenu", () => {
  const open = (x: number, y: number) =>
    render(<ContextMenu x={x} y={y} items={[{ label: "Close tests", action: () => {} }]} onClose={() => {}} />);

  // Story FS2: with no panel docked the strip is at the window's right edge.
  it("fs2_menu_stays_in_the_window: near the right and bottom edges it moves in to fit", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 160, height: 40 } as DOMRect);
    open(window.innerWidth - 10, window.innerHeight - 5);
    const { style } = screen.getByRole("menu");
    expect(parseFloat(style.left) + 160).toBeLessThanOrEqual(window.innerWidth);
    expect(parseFloat(style.top) + 40).toBeLessThanOrEqual(window.innerHeight);
  });

  it("opens at the pointer when it fits, and leaves the focus alone unless asked", () => {
    open(40, 60);
    const { style } = screen.getByRole("menu");
    expect([style.left, style.top]).toEqual(["40px", "60px"]);
    expect(document.activeElement).toBe(document.body);
  });
});
