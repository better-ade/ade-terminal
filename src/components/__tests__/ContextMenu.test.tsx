import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import ContextMenu from "../ContextMenu";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("ContextMenu", () => {
  const open = (x: number, y: number) =>
    render(<ContextMenu x={x} y={y} items={[{ label: "Close tests", action: () => {} }]} onClose={() => {}} />);

  // Story FS2: an entry can sit at the window's right edge (on top since FS4, the strip's last tab with no panel docked).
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

  // The app's own Escape (useKeybindings) runs first and moves the focus, so
  // the strip redraws, with a new onClose, before the menu sees the same press.
  it("fs2_escape_closes_while_the_owner_redraws: one press closes it", () => {
    let redraws = 0;
    function Owner() {
      const [shown, setShown] = useState(false);
      const [, redraw] = useState(0);
      useEffect(() => {
        const onKey = () => { redraws++; flushSync(() => redraw((n) => n + 1)); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, []);
      return (
        <>
          <button onClick={() => setShown(true)}>open</button>
          {shown && <ContextMenu x={0} y={0} items={[{ label: "Close tests", action: () => {} }]} onClose={() => setShown(false)} />}
        </>
      );
    }
    render(<Owner />);
    fireEvent.click(screen.getByText("open"));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(redraws).toBe(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
