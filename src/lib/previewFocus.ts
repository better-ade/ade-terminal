import { useCallback } from "react";
import { useRightPanelStore, togglePanel, closePanel, openExclusive } from "./rightPanel";

/**
 * Focus rules for the side panel (Preview panel). Opening a file into the
 * panel never moves focus; ⌘⇧B does, and closing it with focus inside gives
 * focus back to the terminal, as Esc does.
 */

// The panel's root selector and `closePreviewFocus` live in rightPanel.ts
// (which closes Preview when another panel opens); re-exported here.
export { PREVIEW_PANEL_SELECTOR, closePreviewFocus } from "./rightPanel";

/**
 * Whether the panel is open, and its focus request (story CT7: held in
 * `useRightPanelStore`, so opening Preview closes Changes and Artifact and
 * hides the trail, ADR 0033).
 * - `toggle` (⌘⇧B, the palette): opening bumps `focusRequest`, so focus goes
 *   into the panel; closing is `close`.
 * - `openForFile` (a clicked file): opens without a request.
 * - `close`: focus inside goes to the terminal first, and the request goes
 *   back to 0. The panel unmounts when closed, so it can't remember what it
 *   served; without the reset, a panel later opened by a click would mount
 *   with the old request and take focus.
 */
export function usePreviewPanel() {
  const open = useRightPanelStore((s) => s.preview);
  const focusRequest = useRightPanelStore((s) => s.focusRequest);
  const toggle = useCallback(() => togglePanel("preview", { focus: true }), []);
  const close = useCallback(() => closePanel("preview"), []);
  const openForFile = useCallback(() => openExclusive("preview"), []);
  return { open, focusRequest, toggle, close, openForFile };
}
