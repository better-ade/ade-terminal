import { invoke } from "@tauri-apps/api/core";
import { useTabStore, allTabPanes, type Pane } from "../stores/tabStore";
import { usePaneCwd } from "../stores/paneMetaStore";
import { getPtyCwd, getTerminalDimensions, restartInstance } from "../hooks/useTerminal";
import { paneFree, typeWhenReady } from "./terminalCommands";
import type { Fg } from "./paneBusy";

/**
 * Story RT1: restart terminals after an account change, and Close All. The
 * tab menu and the command palette ask by event; useGuardedClose confirms
 * over a busy pane, then restarts (`.ade/context/restart-terminals.md`).
 */

/** Restart Terminal (one tab) and Restart All Terminals (every tab): their terminal panes get a fresh shell. */
export function requestRestartTabs(tabIds: string[]) {
  window.dispatchEvent(new CustomEvent("request-restart-tabs", { detail: { tabIds } }));
}

/** Close All: every tab through the guarded close, then one fresh terminal tab in `tabId`'s folder. */
export function requestCloseAll(tabId: string) {
  window.dispatchEvent(new CustomEvent("request-close-all", { detail: { tabId } }));
}

/** One live Claude Code session of a pane, as `agent_pane_sessions` gives it. */
export interface PaneSession {
  id: string;
  cwd: string | null;
}

/** A Claude Code session id: a UUID. Nothing else is ever typed after `--resume`. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What to type in a restarted pane: its first live session resumed, or
 * `claude --continue` when that id is not a UUID or claude ran with no session
 * known; null for anything else. No flag of the old process is carried over.
 */
export function relaunchLine(sessions: PaneSession[], claudeRan: boolean): string | null {
  const session = sessions[0];
  if (session) return SESSION_ID.test(session.id) ? `claude --resume ${session.id}` : "claude --continue";
  return claudeRan ? "claude --continue" : null;
}

/**
 * Whether a restart gives this pane a fresh shell: it has a terminal here and
 * a PTY, an exited one included. A sub-terminal not shown yet has neither and
 * starts fresh when shown.
 */
export function restartable(pane: Pane): boolean {
  return pane.ptyId != null && getTerminalDimensions(pane.id) !== null;
}

interface Plan {
  pane: Pane;
  cwd: string | null;
  line: string | null;
}

/** What a pane runs and where, read from its old shell before it is killed. */
async function planFor(pane: Pane): Promise<Plan> {
  const ptyId = pane.ptyId;
  const [sessions, fg, live] = await Promise.all([
    invoke<PaneSession[]>("agent_pane_sessions", { ptyId }).catch((): PaneSession[] => []),
    invoke<Fg>("pty_foreground_job", { id: ptyId }).catch((): Fg => ({ kind: "unknown" })),
    getPtyCwd(pane.id),
  ]);
  const claudeRan = fg.kind === "busy" && fg.names.includes("claude");
  const cwd = sessions[0]?.cwd || live || usePaneCwd.getState().cwds[pane.id] || pane.savedCwd || pane.initialCwd || null;
  return { pane, cwd, line: relaunchLine(sessions, claudeRan) };
}

/** Whether pane `paneId` still holds PTY `ptyId`. */
function holds(paneId: string, ptyId: number): boolean {
  return useTabStore.getState().tabs.some((t) => allTabPanes(t).some((p) => p.id === paneId && p.ptyId === ptyId));
}

/**
 * Give each of `panes` a fresh shell in place. Every plan is read first, so
 * no session is lost to a kill; then each pane restarts, and Claude is typed
 * once its new shell's line editor is up.
 */
export async function restartPanes(panes: Pane[]): Promise<void> {
  const plans = await Promise.all(panes.filter(restartable).map(planFor));
  const { useAgentTrackerStore } = await import("../stores/agentTrackerStore");
  const { setPtyId } = useTabStore.getState();
  await Promise.all(plans.map(async ({ pane, cwd, line }) => {
    // Its program is ended: a tracked agent run in this pane is over.
    useAgentTrackerStore.getState().endSession(pane.id);
    const ptyId = await restartInstance(pane.id, cwd, setPtyId);
    if (ptyId === null || !line) return;
    await typeWhenReady(ptyId, line, () => holds(pane.id, ptyId), () => paneFree(pane.id)).catch(() => false);
  }));
}
