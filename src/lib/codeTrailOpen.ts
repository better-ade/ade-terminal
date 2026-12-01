/**
 * Asking for a Code trail (story CT1). Small and static so the palette and the
 * Changes panel can ask without loading Code trail: App answers the event
 * with `openCodeTrail(activeCwd)` from the lazily loaded `codeTrail.ts`.
 */
export const OPEN_CODE_TRAIL_EVENT = "open-code-trail";

/** Ask App to open the Code trail of the active pane's folder. */
export function requestCodeTrail() {
  window.dispatchEvent(new CustomEvent(OPEN_CODE_TRAIL_EVENT));
}
