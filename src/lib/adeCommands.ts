/**
 * Every ade command for the command palette's "ADE" category (story AP1),
 * copied from `ade help` of ade 0.2.22, sub-commands included.
 *
 * - run: takes no argument and changes nothing but what it shows. The palette
 *   runs it in a new tab named after it, in the active pane's folder.
 * - type: needs an argument, or changes, installs, signs in, updates or
 *   deletes something. The palette types `<command> ` on the active
 *   terminal's prompt, without Enter; the person finishes it.
 */
export const ADE_HELP_VERSION = "0.2.22";

export type AdeCommandKind = "run" | "type";

export interface AdeCommand {
  /** As typed: "ade hub new". */
  command: string;
  /** In the palette: "ADE: Hub: New". */
  label: string;
  kind: AdeCommandKind;
}

const run = (command: string, label: string): AdeCommand => ({ command, label: `ADE: ${label}`, kind: "run" });
const typed = (command: string, label: string): AdeCommand => ({ command, label: `ADE: ${label}`, kind: "type" });

export const ADE_COMMANDS: readonly AdeCommand[] = [
  // Start here
  run("ade", "Workspace"),
  run("ade home", "Home"),
  typed("ade work", "Work in a folder"),
  typed("ade setup", "Setup"),
  // Hub commands
  run("ade status", "Status"),
  typed("ade dispatch", "Dispatch a task"),
  typed("ade notify", "Notify"),
  typed("ade chat", "Chat with the hub"),
  typed("ade method", "Method tools"),
  typed("ade keys", "Keys"),
  typed("ade keys set", "Keys: Set"),
  typed("ade keys share", "Keys: Share"),
  typed("ade keys receive", "Keys: Receive"),
  typed("ade models", "Models"),
  typed("ade roles", "Roles"),
  run("ade doctor", "Doctor"),
  typed("ade sync", "Sync"),
  typed("ade context", "Context store"),
  typed("ade agent-run", "Run an agent"),
  // Orchestrators
  typed("ade orchestrator", "Orchestrator"),
  typed("ade orchestrator new", "Orchestrator: New"),
  typed("ade orchestrator start", "Orchestrator: Start"),
  typed("ade orchestrator stop", "Orchestrator: Stop"),
  run("ade orchestrator list", "Orchestrator: List"),
  typed("ade orchestrator logs", "Orchestrator: Logs"),
  typed("ade orchestrator remove", "Orchestrator: Remove"),
  // Hubs
  run("ade ui", "UI"),
  run("ade dash", "Dash"),
  run("ade web", "Web dashboard"),
  typed("ade claude", "Claude orchestrator"),
  typed("ade hub", "Hub"),
  typed("ade hub new", "Hub: New"),
  typed("ade hub import", "Hub: Import"),
  run("ade hub list", "Hub: List"),
  typed("ade hub use", "Hub: Use"),
  typed("ade project", "Project"),
  typed("ade project add", "Project: Add"),
  run("ade project list", "Project: List"),
  // Files
  run("ade files", "Files"),
  typed("ade view", "View a file"),
  run("ade docs", "Docs"),
  // Proof
  typed("ade shot", "Shot"),
  typed("ade shot url", "Shot: URL"),
  typed("ade shot screen", "Shot: Screen"),
  typed("ade shot agent", "Shot: Agent"),
  // Housekeeping
  typed("ade clean", "Clean"),
  typed("ade reset", "Reset"),
  typed("ade uninstall", "Uninstall"),
  typed("ade update", "Update"),
  typed("ade restore", "Restore"),
  // Project commands
  typed("ade init", "Init"),
  typed("ade agent", "Agent"),
  run("ade agent list", "Agent: List"),
  typed("ade agent add", "Agent: Add"),
  typed("ade skills", "Skills"),
  run("ade skills list", "Skills: List"),
  typed("ade skills add", "Skills: Add"),
  typed("ade skills enable", "Skills: Enable"),
  typed("ade skills disable", "Skills: Disable"),
  typed("ade skills search", "Skills: Search"),
  typed("ade connect", "Connect"),
  run("ade connect status", "Connect: Status"),
  typed("ade connect disconnect", "Connect: Disconnect"),
  typed("ade open", "Open"),
  run("ade version", "Version"),
  run("ade help", "Help"),
];
