import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface ContextMenuItem {
  label: string;
  action: () => void;
}

/** The least space kept between the menu and the window's edge, in px. */
const EDGE = 4;

/**
 * A right-click menu at (x, y), in the tab menu's look (`.ctx-menu` in
 * index.css), moved in when it would leave the window. A click outside, a
 * second right-click or Escape closes it. `focusFirst` is for a menu opened
 * from the keyboard: its first item takes the focus.
 */
export default function ContextMenu({ x, y, items, onClose, focusFirst = false }: { x: number; y: number; items: ContextMenuItem[]; onClose: () => void; focusFirst?: boolean }) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });
  useLayoutEffect(() => {
    const { width, height } = menuRef.current!.getBoundingClientRect();
    setAt({
      x: Math.max(EDGE, Math.min(x, window.innerWidth - width - EDGE)),
      y: Math.max(EDGE, Math.min(y, window.innerHeight - height - EDGE)),
    });
  }, [x, y]);
  useEffect(() => {
    if (focusFirst) menuRef.current?.querySelector("button")?.focus();
  }, [focusFirst]);

  // One listener for the menu's life: the app's own Escape can redraw the owner
  // during the press, and a listener swapped for the new onClose would miss it.
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <div className="ctx-menu__backdrop" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div ref={menuRef} role="menu" className="ctx-menu" style={{ left: at.x, top: at.y }}>
        {items.map((item) => (
          <button key={item.label} role="menuitem" className="ctx-menu__item" onClick={() => { item.action(); onClose(); }}>
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}
