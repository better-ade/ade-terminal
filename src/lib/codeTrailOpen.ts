/**
 * Asking for the Code trail (story CT1). Small and static so the palette and
 * the Changes panel can ask without loading Code trail: App answers the event
 * with `toggleCodeTrail()` (story CT7, `rightPanel.ts`), which shows or hides
 * the trail docked on the active terminal tab's right.
 */
export const OPEN_CODE_TRAIL_EVENT = "open-code-trail";

/** Ask App to toggle the active terminal tab's Code trail. */
export function requestCodeTrail() {
  window.dispatchEvent(new CustomEvent(OPEN_CODE_TRAIL_EVENT));
}
