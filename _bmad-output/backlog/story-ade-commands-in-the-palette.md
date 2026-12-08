---
type: story
title: "AP1: every ade command is in the command palette"
parent: ""
covers: []
after: []
assignee: ""
risk: medium
hitl: false
---

# AP1: every ade command is in the command palette

Status: **Approved** (owner, 2026-12-08: "on the ade-terminal, add all the ade-cli command palette"). ade (the
ade-cli program) has about 40 commands (`ade help`); the palette has none of them. Risk: **medium**: a new palette
category that types or runs commands in a terminal; no secret, sign-in or install is done by the app itself.
Review: the build's quick review. Verification: the command in `docs/architecture.md`, unchanged.

## Today
`src/components/CommandPalette.tsx:23-30`: the categories, none for ade:

```
const CATEGORY_COLORS: Record<string, string> = {
  Tabs: "#58a6ff",
  Panes: "#3fb950",
  Panels: "#bc8cff",
  Themes: "#d29922",
  Recording: "#ff7b72",
  Contracts: "#f0883e",
};
```

`src/lib/terminalCommands.ts:64` `sendToActiveTerminal(command, run)` (run=false leaves it on the prompt) and `:138`
`runInNewTab(name, cwd, command)` already exist. `check_command_exists` (used by `Welcome.tsx:44`) tells whether a
program is installed.

## Change
- `src/lib/adeCommands.ts`: one static list, one entry per command in `ade help` (ade 0.2.22, the version installed
  here; the file says so), sub-commands included (`ade hub new`, `ade skills add`, `ade orchestrator start`, ...).
  Each entry: the command, a label ("ADE: Doctor"), and how it starts:
  - **run**: takes no argument and changes nothing but what it shows (`ade`, `ade status`, `ade doctor`,
    `ade dash`, `ade web`, `ade ui`, `ade files`, `ade docs`, `ade version`, `ade help`, the `... list` commands).
    Opens a new tab named after the command, in the active pane's folder, via `runInNewTab`.
  - **type**: needs an argument, or changes, installs, signs in, updates or deletes (`ade setup`, `ade update`,
    `ade clean`, `ade reset`, `ade uninstall`, `ade restore`, `ade init`, `ade work <folder>`, `ade hub new`,
    `ade skills add`, ...). Types `ade <command> ` on the active terminal's prompt, without Enter, via
    `sendToActiveTerminal(cmd, false)`: the person finishes it and presses Enter.
- `CommandPalette.tsx`: a new category "ADE" (its own color) with these entries, shown only when
  `check_command_exists("ade")` resolves.

```diff
 const CATEGORY_COLORS: Record<string, string> = {
   ...
   Contracts: "#f0883e",
+  ADE: "#39c5cf",
 };
```

## Acceptance criteria
1. `ap1_every_command`: every command name in the pinned `ade help` list of 0.2.22 has exactly one entry, and no entry
   names a command that list lacks.
2. `ap1_runs_a_view`: picking "ADE: Doctor" calls `runInNewTab("ade doctor", <active pane's folder>, "ade doctor")` and
   closes the palette.
3. `ap1_types_a_change`: picking "ADE: Update" types `ade update ` on the active terminal without Enter
   (`sendToActiveTerminal("ade update ", false)`), and runs nothing.
4. `ap1_types_what_needs_an_argument`: picking "ADE: Work in a folder" types `ade work ` without Enter.
5. `ap1_no_destructive_run`: no entry whose command is setup, update, clean, reset, uninstall, restore, init, or a
   `new`/`add`/`remove`/`use`/`start`/`stop`/`enable`/`disable` sub-command is of kind run.
6. `ap1_hidden_without_ade`: when `check_command_exists("ade")` rejects, the palette shows no "ADE:" entry.
7. `ap1_search`: typing "ade doc" lists "ADE: Doctor".
8. The palette's existing tests pass unchanged.
