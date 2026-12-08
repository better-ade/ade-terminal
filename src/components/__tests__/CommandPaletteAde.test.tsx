import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

// Story AP1: every ade command in the palette. `ade.installed` decides
// what check_command_exists("ade") does; any other command is unexpected.
const ade = vi.hoisted(() => ({ installed: true }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: { command?: string }) => {
    if (command === "check_command_exists" && args?.command === "ade") {
      if (ade.installed) return "/usr/local/bin/ade";
      throw new Error("ade not found");
    }
    throw new Error(`unexpected command: ${command}`);
  }),
}));

// The palette asks the active pane for its folder; there is no terminal here.
vi.mock("../../hooks/useTerminal", () => ({
  getPtyCwd: vi.fn(async () => "/code/shop/src"),
  paneBusy: vi.fn(async () => null),
  getTerminalDimensions: () => ({ cols: 80, rows: 24 }),
  destroyInstance: vi.fn(),
}));

// What an entry does to a terminal: spied, never a real PTY.
vi.mock("../../lib/terminalCommands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/terminalCommands")>()),
  runInNewTab: vi.fn(async () => true),
  sendToActiveTerminal: vi.fn(async () => true),
}));

// jsdom has no layout engine, so it doesn't implement scrollIntoView.
Element.prototype.scrollIntoView = vi.fn();

import { invoke } from "@tauri-apps/api/core";
import CommandPalette from "../CommandPalette";
import { runInNewTab, sendToActiveTerminal } from "../../lib/terminalCommands";
import { ADE_COMMANDS, ADE_HELP_VERSION } from "../../lib/adeCommands";

/** Every command and sub-command in `ade help` of ade 0.2.22, copied by hand. */
const PINNED_ADE_HELP_0_2_22 = [
  "ade",
  "ade home",
  "ade work",
  "ade status",
  "ade dispatch",
  "ade notify",
  "ade chat",
  "ade method",
  "ade keys",
  "ade keys set",
  "ade keys share",
  "ade keys receive",
  "ade models",
  "ade roles",
  "ade doctor",
  "ade sync",
  "ade context",
  "ade agent-run",
  "ade orchestrator",
  "ade orchestrator new",
  "ade orchestrator start",
  "ade orchestrator stop",
  "ade orchestrator list",
  "ade orchestrator logs",
  "ade orchestrator remove",
  "ade ui",
  "ade dash",
  "ade web",
  "ade setup",
  "ade claude",
  "ade hub",
  "ade hub new",
  "ade hub import",
  "ade hub list",
  "ade hub use",
  "ade project",
  "ade project add",
  "ade project list",
  "ade files",
  "ade view",
  "ade docs",
  "ade shot",
  "ade shot url",
  "ade shot screen",
  "ade shot agent",
  "ade clean",
  "ade reset",
  "ade uninstall",
  "ade update",
  "ade restore",
  "ade init",
  "ade agent",
  "ade agent list",
  "ade agent add",
  "ade skills",
  "ade skills list",
  "ade skills add",
  "ade skills enable",
  "ade skills disable",
  "ade skills search",
  "ade connect",
  "ade connect status",
  "ade connect disconnect",
  "ade open",
  "ade version",
  "ade help",
];

const onClose = vi.fn();
const renderPalette = () =>
  render(<CommandPalette onClose={onClose} onToggleScratchpad={vi.fn()} onOpenAgentPicker={vi.fn()} />);

/** The palette, once its check for ade has answered and an "ADE:" entry shows. */
const renderWithAde = async () => {
  renderPalette();
  await screen.findByText("ADE: Doctor");
};

beforeEach(() => {
  localStorage.clear();
  ade.installed = true;
  onClose.mockClear();
  vi.mocked(invoke).mockClear();
  vi.mocked(runInNewTab).mockClear();
  vi.mocked(sendToActiveTerminal).mockClear();
});

describe("AP1 every ade command is in the command palette", () => {
  it("ap1_every_command: one entry per command in the pinned ade help list, and no other", async () => {
    expect(ADE_HELP_VERSION).toBe("0.2.22");
    const commands = ADE_COMMANDS.map((c) => c.command);
    expect(new Set(commands).size).toBe(commands.length);
    expect([...commands].sort()).toEqual([...PINNED_ADE_HELP_0_2_22].sort());
    expect(new Set(ADE_COMMANDS.map((c) => c.label)).size).toBe(ADE_COMMANDS.length);

    // And the palette shows each of them once, in the ADE category.
    await renderWithAde();
    expect(screen.getAllByText(/^ADE: /)).toHaveLength(PINNED_ADE_HELP_0_2_22.length);
    expect(screen.getAllByText("ADE", { exact: true })).toHaveLength(PINNED_ADE_HELP_0_2_22.length);
  });

  it("ap1_runs_a_view: ADE: Doctor runs ade doctor in a new tab in the active pane's folder and closes the palette", async () => {
    await renderWithAde();
    fireEvent.click(screen.getByText("ADE: Doctor"));

    await waitFor(() => expect(runInNewTab).toHaveBeenCalledWith("ade doctor", "/code/shop/src", "ade doctor"));
    expect(runInNewTab).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
    expect(sendToActiveTerminal).not.toHaveBeenCalled();
  });

  it("ap1_types_a_change: ADE: Update types `ade update ` without Enter and runs nothing", async () => {
    await renderWithAde();
    fireEvent.click(screen.getByText("ADE: Update"));

    await waitFor(() => expect(sendToActiveTerminal).toHaveBeenCalledWith("ade update ", false));
    expect(sendToActiveTerminal).toHaveBeenCalledTimes(1);
    expect(runInNewTab).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("ap1_types_what_needs_an_argument: ADE: Work in a folder types `ade work ` without Enter", async () => {
    await renderWithAde();
    fireEvent.click(screen.getByText("ADE: Work in a folder"));

    await waitFor(() => expect(sendToActiveTerminal).toHaveBeenCalledWith("ade work ", false));
    expect(sendToActiveTerminal).toHaveBeenCalledTimes(1);
    expect(runInNewTab).not.toHaveBeenCalled();
  });

  it("ap1_no_destructive_run: no command that changes, installs or needs a sub-command's argument is of kind run", () => {
    const changing = ["setup", "update", "clean", "reset", "uninstall", "restore", "init"];
    const changingSub = ["new", "add", "remove", "use", "start", "stop", "enable", "disable"];
    const guarded = ADE_COMMANDS.filter((c) => {
      const [, top, sub] = c.command.split(" ");
      return changing.includes(top) || (sub !== undefined && changingSub.includes(sub));
    });
    // Not vacuous: all seven commands and every such sub-command are checked.
    expect(guarded.length).toBeGreaterThanOrEqual(changing.length + 10);
    for (const c of guarded) expect({ command: c.command, kind: c.kind }).toEqual({ command: c.command, kind: "type" });
  });

  it("ap1_hidden_without_ade: when check_command_exists(\"ade\") rejects, no ADE: entry shows", async () => {
    ade.installed = false;
    renderPalette();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("check_command_exists", { command: "ade" }));
    await act(async () => {});

    expect(screen.queryAllByText(/^ADE: /)).toHaveLength(0);
    fireEvent.change(screen.getByPlaceholderText("Type a command..."), { target: { value: "ade" } });
    expect(screen.queryAllByText(/^ADE: /)).toHaveLength(0);
  });

  it("ap1_search: typing \"ade doc\" lists ADE: Doctor", async () => {
    await renderWithAde();
    fireEvent.change(screen.getByPlaceholderText("Type a command..."), { target: { value: "ade doc" } });

    expect(screen.getByText("ADE: Doctor")).toBeTruthy();
  });
});
