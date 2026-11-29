---
title: 'ST1 slice 2: no method layer'
type: 'refactor'
ticket: 'ST1-standalone-terminal'
created: '2026-11-30'
status: 'in-review'
baseline_revision: '41a0d6c'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
context: ['{project-root}/_bmad-output/initiative-standalone-terminal/ST1-standalone-terminal.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** ADE Terminal still carries the method layer (agent profiles and roles, the orchestrator, project setup), which ade now brings. Opening a project writes files into it.

**Approach:** Remove the method layer. The picker launches plain CLIs. Opening a folder writes nothing. Old saved settings still load, and their dropped keys are ignored. The owner approved story ST1 on 2026-11-28, and it is the plan.

## Boundaries & Constraints

**Always:**
- Test first.
- Where a file serves both sides, remove only the method part.
- Ignore dropped settings keys on load.
- Keep everything under "What stays": fleet view, costs, tokens, recording, scratchpad, anti-slop, contracts, vault, MCP, phone remote, relay, blockchain.

**Never:**
- No words or docs (that is slice 3), and no LW1.
- No drive-by changes.
- No commit, push or PR.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected |
|---|---|---|
| Pick an agent | picker open | CLIs only; no profile, role or orchestrator |
| Open a git folder | temp folder with .git | its file list is unchanged |
| v0.24.0 state | profile, orchestrator and project-setup keys, an orchestrator tab | loads; keys ignored; the tab is dropped |

</frozen-after-approval>

## Code Map

- **Removed:**
  - data: curatedAgents, roles, domains, pickerItems, taskRouter
  - lib: agentComposition, agentSpec, agentLaunch, projectSetup, projectMethodology, pluginContent, anthropic
  - hooks/useProjectSetup
  - components: OrchestratorTab, AgentsTab
  - stores/orchestratorStore
  - src-tauri/src/projectsetup.rs (`project_git_init` moves to git.rs)
  - vendor/ade-setup and scripts/syncAgents.mjs
  - claude-plugin agents/* and skills/arch-*
  - and the tests that tested only these
- **Adapted:**
  - AgentPicker (CLIs only) and agentCommand (plain launch, rules and guard kept)
  - fleetStore and FleetTimeline: role titles from a local list over agentColors' ROLE_COLORS
  - App, CommandPalette, tabStore, FileBrowser, useTerminal, useKeybindings, shortcuts and shortcutList
  - IntegrationsPanel, SettingsPanel, settingsStore (strip dropped keys in migrate) and newTab
  - persistence.ts, sync.rs and lib.rs
  - package.json: the gen:plugin and sync:agents scripts
- **Tests:**
  - src/__tests__/standaloneNoMethod.test.tsx: st_no_profiles, st_untouched_project, st_old_settings (method part)
  - scripts/standaloneBundle.test.ts, extended
  - lib.rs: no_method_command_is_registered

## Tasks

1. Write the failing tests.
2. Remove project setup.
3. Remove the orchestrator.
4. Remove profiles and roles: the picker and launch.
5. Remove the plugin profile content, vendor and syncAgents.
6. Drop the settings keys.
7. Run the gate.
