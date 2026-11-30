import { useEffect } from "react";

export interface ContextMenuItem {
  label: string;
  action: () => void;
}

/**
 * A right-click menu at (x, y), in the tab menu's look (`.ctx-menu` in
 * index.css). A click outside, a second right-click or Escape closes it.
 */
export default function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: ContextMenuItem[]; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="ctx-menu__backdrop" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div role="menu" className="ctx-menu" style={{ left: x, top: y }}>
        {items.map((item) => (
          <button key={item.label} role="menuitem" className="ctx-menu__item" onClick={() => { item.action(); onClose(); }}>
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}
