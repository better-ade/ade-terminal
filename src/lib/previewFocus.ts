import { useCallback } from "react";
import { useRightPanelStore, togglePreview, closePreview, openPreview } from "./rightPanel";

/**
 * Focus rules for Preview's pop-out (story PO1). Opening a file into it
 * never moves focus into the editor; ⌘⇧B does, and closing it with focus
 * inside gives focus back to the terminal, as Esc does.
 */

// The pop-out's marker selector and `closePreviewFocus` live in rightPanel.ts
// (which holds Preview's open flag); re-exported here.
export { PREVIEW_PANEL_SELECTOR, closePreviewFocus } from "./rightPanel";

/**
 * Whether the pop-out is open, and its focus request (held in
 * `useRightPanelStore`; since story PO1 Preview is not a side panel, so
 * opening it leaves Changes, Artifact and the trail as they are).
 * - `toggle` (⌘⇧B, the palette): opening bumps `focusRequest`, so focus goes
 *   into the pop-out; closing is `close`.
 * - `openForFile` (a clicked file): opens without a request.
 * - `close`: focus inside goes to the terminal first, and the request goes
 *   back to 0. The pop-out unmounts when closed, so it can't remember what it
 *   served; without the reset, a pop-out later opened by a click would mount
 *   with the old request and take focus.
 */
export function usePreviewPanel() {
  const open = useRightPanelStore((s) => s.preview);
  const focusRequest = useRightPanelStore((s) => s.focusRequest);
  const toggle = useCallback(() => togglePreview({ focus: true }), []);
  const close = useCallback(() => closePreview(), []);
  const openForFile = useCallback(() => openPreview(), []);
  return { open, focusRequest, toggle, close, openForFile };
}
