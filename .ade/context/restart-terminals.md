# Restart terminals and Close All (story RT1)

Story: `_bmad-output/backlog/story-restart-terminals-after-an-account-change.md`. Frontend
`src/lib/restartTerminals.ts`, `restartInstance` in `src/hooks/useTerminal.ts`, the handlers in
`src/hooks/useGuardedClose.ts`; backend `agent_pane_sessions` in `src-tauri/src/agent_status.rs`.

## Command

| Command | Args (JS) | Returns |
|---|---|---|
| `agent_pane_sessions` | `{ ptyId }` | `{ id: string; cwd: string \| null }[]`: the pane's live Claude Code sessions (`AgentStatus::pane_sessions`), sorted by id; `[]` for an unknown pane. Read-only. |

Read it before `kill_pty`: a kill forgets the pane's sessions (`forget_pty`).

## Window events (handled by `useGuardedClose` in App)

- `request-restart-tabs`, `{ tabIds }`: every terminal pane of the terminal tabs among `tabIds`, every view,
  gets a fresh shell in place. Other tab types are skipped. Sent by `requestRestartTabs` (tab menu and palette).
- `request-close-all`, `{ tabId }`: every tab through the guarded close (the Close Others confirm), then one
  fresh terminal tab in `tabCwd` of `tabId` (added just before the others close: the last tab never closes).
  Sent by `requestCloseAll`.

## Rules

- A pane restarts when it has a terminal instance and a `ptyId` (`restartable`), an exited shell included.
- One confirm, before anything ends, when `paneBusy` says any of them runs a program: title
  `Restart N terminal(s)?`, message `K is/are running a program (<labels, each once>). Restarting ends it/them.`,
  button `Restart`. Cancel ends nothing.
- Per pane, read before the kill: `agent_pane_sessions`, one `pty_foreground_job` sample, `getPtyCwd`.
  Typed after the new shell's line editor is up (`typeWhenReady`): `claude --resume <id>` for the first session
  when its id is a UUID; `claude --continue` for a non-UUID id, or with no session when the sample's `names`
  include `claude`; nothing otherwise. No flag of the old process is carried over.
- The new shell's folder: the session's `cwd`, else the old shell's, else the pane store's, `savedCwd`,
  `initialCwd`.
- `restartInstance` mutes the old PTY channel, kills it, resets the terminal, and starts the new PTY; the
  instance, its input wiring and the pane id stay. A running tracker session in the pane is ended.
- A saved connection's pane (story DT1) reconnects: the instance keeps its `connection`, and the new
  `create_pty` gets the same `connection`, not a shell.
