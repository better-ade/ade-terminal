/**
 * Story CT10: text for the scratchpad's draft from code that can't reach its
 * handle (the lazy Code trail). The scratchpad stays mounted while collapsed,
 * so it hears this, appends `detail.text` (a blank line after any draft) and
 * opens. `.ade/context/code-trail.md`, "Comments to a prompt".
 */
export const SCRATCHPAD_APPEND_EVENT = "ade-scratchpad-append";

export function appendToScratchpad(text: string) {
  window.dispatchEvent(new CustomEvent(SCRATCHPAD_APPEND_EVENT, { detail: { text } }));
}
