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

/**
 * A skill picked in the command palette: the scratchpad puts `/name ` at the
 * start of its draft and opens. It only waits there; the person sends.
 * `.ade/context/scratchpad-events.md`.
 */
export const SCRATCHPAD_SKILL_EVENT = "ade-scratchpad-skill";

export function setSkillCommand(name: string) {
  window.dispatchEvent(new CustomEvent(SCRATCHPAD_SKILL_EVENT, { detail: { name } }));
}

/** The draft as `/name`'s arguments, in place of an earlier skill command. A
 *  path such as `/tmp/x.log` isn't one, and is kept. */
export function withSkillCommand(draft: string, name: string): string {
  return `/${name} ${draft.replace(/^\/[A-Za-z0-9_:-]+(\s+|$)/, "")}`;
}
