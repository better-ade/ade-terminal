import { sendToActiveTerminal } from "./terminalCommands";
import { useTabStore, shownView } from "../stores/tabStore";
import { appendToScratchpad } from "./scratchpadAppend";
import { bracketedPasteOn } from "../hooks/useTerminal";

/**
 * Story CT10 (`.ade/context/code-trail.md`, "Comments to a prompt"): a comment
 * on lines `start`-`end` (1-based, inclusive) of `path`, relative to the
 * repository `root` named `repo`. `lines` are the selected lines as they read
 * when the comment was added (empty past `QUOTE_MAX`).
 */
export type LineComment = {
  root: string; path: string; repo: string; start: number; end: number; lines: string[]; text: string;
  /** Story PR1: the comment is on this pull request's diff (`repo` is its GitHub name's last part). */
  pr?: number;
};

/** At most this many selected lines are quoted; a longer selection gives the range only. */
export const QUOTE_MAX = 20;

type Selection = { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };

/**
 * The lines a Monaco selection covers, or null when it is empty. A selection
 * that ends at column 1 of a later line (a click or drag on the line numbers)
 * stops at the line before.
 */
export function selectedLines(sel: Selection): [number, number] | null {
  const { startLineNumber: a, startColumn: ac, endLineNumber: b, endColumn: bc } = sel;
  if (a === b && ac === bc) return null;
  const from = Math.min(a, b);
  let to = Math.max(a, b);
  const endCol = b >= a ? bc : ac;
  if (to > from && endCol === 1) to -= 1;
  return [from, to];
}

/** `41`, or `41-48`. */
export const rangeLabel = (start: number, end: number) => (start === end ? `${start}` : `${start}-${end}`);

/**
 * The prompt: one block per comment, in the order added, blank-line apart.
 *
 *     [repo: ]path:41-48      (a pull request's diff: PR #97 (repo) path:41-48)
 *     > each selected line (only when there are at most QUOTE_MAX)
 *     Comment: the comment
 *
 * `withRepo` (the trail lists more than one repository) names each block's
 * repository; a comment on a pull request (story PR1) always names its PR and repository.
 */
export function formatPrompt(comments: LineComment[], withRepo: boolean): string {
  return comments.map((c) => {
    const where = c.pr !== undefined ? `PR #${c.pr} (${c.repo}) ` : withRepo ? `${c.repo}: ` : "";
    const head = `${where}${c.path}:${rangeLabel(c.start, c.end)}`;
    const quote = c.end - c.start + 1 <= QUOTE_MAX ? c.lines.map((l) => `> ${l}\n`).join("") : "";
    return `${head}\n${quote}Comment: ${c.text}`;
  }).join("\n\n");
}

/**
 * The prompt as a bracketed paste: the agent's input takes every line as
 * text, so nothing submits it. Control characters (ESC among them, so the
 * text can't end the paste early, and CR) are dropped; newlines and tabs stay.
 */
export function asPaste(prompt: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = prompt.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
  return `\x1b[200~${clean}\x1b[201~`;
}

export type SendResult = "sent" | "no-terminal" | "no-paste";

/**
 * Types the prompt into the active tab's active pane, never pressing Enter.
 * Refused ("no-paste") when that terminal hasn't turned bracketed paste on:
 * there a newline would run the line before it.
 */
export async function sendPromptToTerminal(prompt: string): Promise<SendResult> {
  const { tabs, activeTabId } = useTabStore.getState();
  const tab = tabs.find((t) => t.id === activeTabId);
  const paneId = tab ? shownView(tab).activePaneId : undefined;
  if (!paneId || useTabStore.getState().getActivePtyId() === null) return "no-terminal";
  if (bracketedPasteOn(paneId) !== true) return "no-paste";
  return (await sendToActiveTerminal(asPaste(prompt), false)) ? "sent" : "no-terminal";
}

/** Appends the prompt to the scratchpad's draft and opens it. */
export function sendPromptToScratchpad(prompt: string) {
  appendToScratchpad(prompt);
}
