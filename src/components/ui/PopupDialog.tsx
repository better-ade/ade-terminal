import { useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Overlay from "./Overlay";
import { useEscapeToClose } from "../useEscapeToClose";
import { matches, shortcutLabel, SHORTCUTS } from "../../lib/shortcuts";

export interface PopupDialogProps {
  /** The header's title, also the dialog's accessible name. */
  title: ReactNode;
  /** Close button, a click on the backdrop, or Esc. */
  onClose: () => void;
  /** Extra controls in the header, before Maximize and Close. */
  actions?: ReactNode;
  /** Start maximized (a caller that remembers the choice passes it here). */
  defaultMaximized?: boolean;
  /** Called on each Maximize / restore, with the new state. */
  onMaximizedChange?: (maximized: boolean) => void;
  children: ReactNode;
}

/**
 * A modal popup over the window (story CT8, shared with CV5): about 90% of
 * the window, centred; Maximize, or ⌘⇧↵ (`SHORTCUTS.zoomPane`) while it has
 * focus, fills the window and restores. Esc goes through useEscapeToClose, so
 * only the topmost panel closes.
 *
 * Portalled to `document.body`: a container query (the docked trail's
 * `.ct-panel`) would otherwise be the containing block of its fixed backdrop.
 * Focus moves in on open; returning it to where the popup came from is the
 * caller's (Overlay gives it back to what had focus before).
 */
export default function PopupDialog({
  title,
  onClose,
  actions,
  defaultMaximized = false,
  onMaximizedChange,
  children,
}: PopupDialogProps) {
  const titleId = useId();
  const [maximized, setMaximized] = useState(defaultMaximized);
  useEscapeToClose(onClose);

  const toggle = () => {
    const next = !maximized;
    setMaximized(next);
    onMaximizedChange?.(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!matches(e, SHORTCUTS.zoomPane)) return;
    // The app's own ⌘⇧↵ zooms the pane behind; here it means this popup.
    e.preventDefault();
    e.stopPropagation();
    toggle();
  };

  return createPortal(
    <Overlay
      onClose={onClose}
      closeOnEscape={false}
      labelledBy={titleId}
      className={`ui-popup${maximized ? " ui-popup--max" : ""}`}
      onKeyDown={onKeyDown}
    >
      <div className="ui-popup__head">
        <div className="ui-popup__title" id={titleId}>{title}</div>
        {actions}
        <button
          type="button"
          className="ui-popup__btn"
          aria-label="Maximize"
          aria-pressed={maximized}
          title={`${maximized ? "Restore" : "Maximize"} (${shortcutLabel("zoomPane")})`}
          onClick={toggle}
        >
          {maximized ? "⤡" : "⤢"}
        </button>
        <button type="button" className="ui-popup__btn" aria-label="Close" title="Close (Esc)" onClick={onClose}>✕</button>
      </div>
      <div className="ui-popup__body">{children}</div>
    </Overlay>,
    document.body,
  );
}
