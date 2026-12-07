---
type: story
title: "RT1: restart terminals after an account change"
parent: ""
covers: []
after: []
assignee: ""
risk: medium
hitl: false
---

# RT1: restart terminals after an account change

Status: **Approved** (owner, 2026-12-07: "looks good". Asked for: "for ade-terminal, when restarting agents (because of new account), we need
to be able to close and reset terminals"; on the two options: "B", Claude comes back in each pane). Risk: **medium**:
it ends processes, but only after the user confirms, and it changes no vault or sign-in code (a fresh shell gets its
keys through the spawn path every new tab uses). Review: the build's quick review on the smaller model. Verification:
the command in `docs/architecture.md`, unchanged.

## Today
After a switch to another Claude account, every running agent has to be closed and started again by hand, tab by tab.
A new login is read only when `claude` starts, and the vault's keys reach a shell only when it starts:

`src-tauri/src/pty.rs:334-336`
```rust
    for (name, value) in vault {
        cmd.env(name, value);
    }
```

A pane whose program ends stays dead:

`src/hooks/useTerminal.ts:417-418`
```ts
    } else if (event.type === "exit") {
      term.writeln("\r\n\x1b[38;5;241m[Process exited]\x1b[0m");
```

The tab menu can close one tab, the others, or those to the right, but not all of them:

`src/components/TabBar.tsx:153-155`
```tsx
    { label: "Close Others", action: () => closeMany(tabs.filter((t) => t.id !== contextMenu.tabId).map((t) => t.id)), disabled: tabs.length < 2, separated: true },
    { label: "Close Tabs to the Right", action: () => closeMany(tabs.slice(menuIdx + 1).map((t) => t.id)), disabled: menuIdx === tabs.length - 1 },
    { label: "Close", action: () => { if (tabs.length > 1) requestCloseTab(contextMenu.tabId); }, danger: true, disabled: tabs.length < 2 },
```

## The change
```diff
--- src/components/TabBar.tsx:153
+    { label: "Restart Terminal", action: () => restartTabs([contextMenu.tabId]) },
+    { label: "Restart All Terminals", action: () => restartTabs(tabs.map((t) => t.id)), separated: true },
     { label: "Close Others", ... },
     { label: "Close Tabs to the Right", ... },
+    { label: "Close All", action: () => closeAll(contextMenu.tabId) },
```
- **Restart Terminal** gives every terminal pane of the tab, sub-terminals included, a fresh shell in place. The pane,
  its layout and its folder stay. The screen is cleared, the old shell and everything in it is ended (`kill_pty`), and
  the new one comes from `create_pty`, so it reads the shell's start-up files and the vault's keys again.
- **Restart All Terminals** does the same for every terminal tab in this window. Editor, browser and other tabs are
  left as they are.
- **One confirm** when any affected pane runs a program (`paneBusy`), before anything ends: "Restart 3 terminals? 2
  are running a program (claude, npm). Restarting ends them." Cancel ends nothing. With nothing running, no confirm.
- **Claude comes back.** A pane with a live Claude Code session (`AgentStatus::pane_sessions`,
  `src-tauri/src/agent_status.rs:664-666`; no command gives it to the webview today, so a small one,
  `agent_pane_sessions(pty_id)`, is added, and it is read before the old shell is killed) gets `claude --resume <id>` and Enter, typed once its new shell's line
  editor is up (`typeWhenReady`, `src/lib/terminalCommands.ts`). The new shell starts in the session's folder when it
  is known. A pane where `claude` ran with no known session gets `claude --continue`. Only an id shaped like a UUID is
  typed; any other gets `claude --continue`. The old process's flags are not carried over, so nothing that skipped
  permissions comes back without being asked for again.
- **Other programs** (codex, npm, a server) get only the fresh shell; nothing is typed.
- **Close All** closes every tab through the guarded close (one confirm, as Close Others gives today), then opens one
  fresh terminal tab in the folder of the tab the menu was opened on.
- All three are in the command palette too.

## Acceptance criteria (each named by its test)
1. **restart_in_place**: Restart Terminal kills each terminal pane's PTY and gives the same pane a new PTY from
   `create_pty` in the pane's last folder; the pane ids and the layout are unchanged, and a pane showing
   `[Process exited]` restarts too.
2. **restart_sub_terminals**: a tab with sub-terminals restarts the panes of every view.
3. **restart_all_terminals_only**: Restart All Terminals restarts every terminal tab of the window and leaves editor
   and browser tabs untouched.
4. **restart_confirm**: with a busy pane the confirm names the running programs and nothing is killed before the user
   confirms; Cancel kills nothing; with nothing running there is no confirm.
5. **claude_resumed**: a pane with a live Claude session `s` gets `claude --resume s` and Enter, once, after its new
   shell is ready, in the session's folder; `agent_pane_sessions` returns a pane's sessions (a Rust test).
6. **claude_continue_fallback**: a pane where `claude` ran with no known session id, or an id that is not a UUID, gets
   `claude --continue`.
7. **others_not_relaunched**: a pane that ran another program gets the fresh shell and nothing typed.
8. **close_all**: Close All closes every tab through the guarded close and leaves one fresh terminal tab in the menu
   tab's folder.
9. **palette_commands**: the command palette lists Restart Terminal, Restart All Terminals and Close All, and each runs
   the same path as its menu item.

## Out of scope
Detached windows (each window's menu acts on its own tabs); resuming agents other than Claude Code (codex, Hermes);
carrying over the old process's flags (`--model`, `--permission-mode`); switching the account itself (ade-terminal
has no account screen); restarting by itself when the login changes; the phone remote.
