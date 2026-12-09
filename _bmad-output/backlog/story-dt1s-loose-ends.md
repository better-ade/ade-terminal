---
type: story
title: "DT1c: DT1's loose ends"
parent: ""
covers: []
after: [DT1b]
assignee: ""
risk: high
hitl: false
---

# DT1c: DT1's loose ends

Status: **Approved**. The owner said "yes all" on 2026-12-08. On 2026-12-09 the owner said yes to closing DT1b's
reviewer finding that a moved tab loses its guards; that fix is in change 2 and AC4. The rest are the minor findings
from DT1's review, 2026-12-08, and none of them blocked Done.

Risk: **high**. Two of the changes are about secrets (vault values in a connection's environment) and two are about
access: an ssh option hidden in a jump host, and app writes to a moved connection tab. Review: the build's thorough
review plus one adversarial pass on the stronger model, with at most one fix round. Verification: the command in
`docs/architecture.md`, unchanged.

DT1b is merged (PR #200), so this builds on top of it. Line numbers are from main at df2538f.

## Why

DT1 keeps a saved connection's tab apart: it gets no vault secrets and runs only `ssh` with checked values. The review
found seven places where that holds less well than DT1 says:

1. A jump host can carry an ssh option.
2. Three ways to reopen a connection's tab give a local shell under the connection's name.
3. ADE's own environment can pass vault values into a connection.
4. A `$SHELL` that is not POSIX cannot open a connection.
5. An inline comment in `~/.ssh/config` is listed as hosts.
6. Escape in the edit form throws the draft away.
7. No test covers `create_pty`'s own call.

## Defaults the coordinator applied

- *(default)* Fish, csh, tcsh, nu and every other non-POSIX shell fall back to `/bin/sh -l`. Fish does not get a form of
  its own. Their own PATH set-up is then not read. If a tool is missing, the message says so plainly ("… is not installed
  on this computer").
- *(default)* A reopened or duplicated connection tab runs the connection again, rather than being left out. `closedTabs`
  is kept only in memory, so the connection id is still never saved (as DT1 says).
- *(default)* The nits are out of this story; see "Not in this story".

## Change

### 1. The jump host's host part can't start with `-`

`src-tauri/src/devtools.rs:86-87`
```rust
    host_rule("User", &c.user)?;
    host_rule("Jump host", &c.jump)?;
```
`host_rule` only refuses a `-` at the start of the whole value. `ops@-Fx` passes, and OpenSSH puts the jump host last in
its ProxyCommand, where `-Fx` is read as an option.
```diff
     host_rule("User", &c.user)?;
     host_rule("Jump host", &c.jump)?;
+    if jump_host(&c.jump).starts_with('-') {
+        return Err("Jump host: the host can't start with -.".into());
+    }
```
```diff
+/// The host in `[user@]host[:port]`: after the last `@`, less a leading `[`.
+fn jump_host(jump: &str) -> &str {
+    let h = jump.rsplit('@').next().unwrap_or(jump);
+    h.strip_prefix('[').unwrap_or(h)
+}
```

### 2. A tab named for a connection keeps running it

`src/stores/tabStore.ts:517` (close) and `:566-572` (reopen)
```ts
        const closed = [...state.closedTabs, { name: tab.name, cwd, color: tab.color, ...trailFields(tab) }].slice(-MAX_CLOSED);
```
```ts
    reopenClosedTab: () => {
      const closed = get().closedTabs;
      const last = closed[closed.length - 1];
      if (!last) return;
      set({ closedTabs: closed.slice(0, -1) });
      openTab({ name: last.name, color: last.color, ...trailFields(last) }, createDefaultPane(last.cwd ?? undefined));
    },
```
```diff
-        const closed = [...state.closedTabs, { name: tab.name, cwd, color: tab.color, ...trailFields(tab) }].slice(-MAX_CLOSED);
+        const connection = allTabPanes(tab).find((p) => p.connection)?.connection;
+        const closed = [...state.closedTabs, { name: tab.name, cwd, color: tab.color, ...trailFields(tab), ...(connection ? { connection } : {}) }].slice(-MAX_CLOSED);
```
```diff
-      openTab({ name: last.name, color: last.color, ...trailFields(last) }, createDefaultPane(last.cwd ?? undefined));
+      const pane = createDefaultPane(last.cwd ?? undefined);
+      openTab({ name: last.name, color: last.color, ...trailFields(last) }, last.connection ? { ...pane, connection: last.connection } : pane);
```
(`ClosedTab` at `tabStore.ts:208` gains `connection?: string`.)

`src/components/TabBar.tsx:142` (Duplicate)
```ts
    { label: "Duplicate", action: () => { if (menuTab) addTab(DEFAULT_NAME.test(menuTab.name) ? menuTab.name : menuTab.name + " (copy)", info[menuIdx]?.cwd ?? undefined); } },
```
```diff
-    { label: "Duplicate", action: () => { if (menuTab) addTab(DEFAULT_NAME.test(menuTab.name) ? menuTab.name : menuTab.name + " (copy)", info[menuIdx]?.cwd ?? undefined); } },
+    { label: "Duplicate", action: () => { if (menuTab) addTab(DEFAULT_NAME.test(menuTab.name) ? menuTab.name : menuTab.name + " (copy)", info[menuIdx]?.cwd ?? undefined, { connection: allTabPanes(menuTab).find((p) => p.connection)?.connection }); } },
```

`src/hooks/useTerminal.ts:505-524` and `:793` (a tab moved to a detached window). After DT1b, a reattached terminal
drops all three of DT1b's guards. It carries no `connection`, so the link guard (`useTerminal.ts:400`) and the folder
guard (`getPtyCwd`, `:873`) let it through. The detached window is its own webview, with its own `connectionPtys` set
(`src/lib/terminalCommands.ts:38`), and nothing marks the PTY there, so `writePty` doesn't refuse app writes to it.
```ts
// A terminal for a PTY that already runs (a tab moved to a detached window).
async function createReattachedInstance(
  paneId: string,
  ptyId: number,
  setPtyId: (paneId: string, ptyId: number) => void,
): Promise<TerminalInstance> {
  const inst: TerminalInstance = { ...openTerminal(paneId), ptyId };
  instances.set(paneId, inst);

  try {
    inst.channel = ptyChannel(paneId, inst.term);
    await invoke("reattach_pty", { id: ptyId, onEvent: inst.channel });
    setPtyId(paneId, ptyId);
```
```diff
   setPtyId: (paneId: string, ptyId: number) => void,
+  connection?: string,
 ): Promise<TerminalInstance> {
-  const inst: TerminalInstance = { ...openTerminal(paneId), ptyId };
+  const inst: TerminalInstance = { ...openTerminal(paneId), ptyId, connection };
   instances.set(paneId, inst);

   try {
-    inst.channel = ptyChannel(paneId, inst.term);
+    const mark = connectionMark(paneId, inst.term, connection);
+    inst.channel = mark.channel;
     await invoke("reattach_pty", { id: ptyId, onEvent: inst.channel });
+    mark.started(ptyId);
     setPtyId(paneId, ptyId);
```
```diff
-          inst = await createReattachedInstance(paneId, pane.ptyId, setPtyId);
+          inst = await createReattachedInstance(paneId, pane.ptyId, setPtyId, pane.connection);
```
The builder checks that a tab sent to a detached window keeps the pane's `connection`. If it is dropped on the way, it
is carried there too. The same path runs when a tab comes back to the main window, so the guards hold both ways.

### 3. A connection inherits no vault name from ADE's own environment

`src-tauri/src/pty.rs:334-336` and `:412-414`
```rust
    let (shell, vault) = program_and_env(&app, connection)?;
    let new = NewPty { rows, cols, cwd, request_id, owner: window.label(), shell, vault };
    create_pty_core(&state, &agent, new, channel_out(on_event))
```
```rust
    for (name, value) in vault {
        cmd.env(name, value);
    }
```
`CommandBuilder::new` copies ADE's whole environment. An ADE started from an ADE terminal has the vault in its
environment, so the `ssh` PTY gets it.
```diff
-    let (shell, vault) = program_and_env(&app, connection)?;
-    let new = NewPty { rows, cols, cwd, request_id, owner: window.label(), shell, vault };
+    let new = pty_request(&app, connection, rows, cols, cwd, request_id, window.label())?;
     create_pty_core(&state, &agent, new, channel_out(on_event))
```
```diff
+/// What `create_pty` starts (story DT1c): a connection gets no vault values,
+/// and every vault name is taken out of what it inherits.
+pub(crate) fn pty_request<R: tauri::Runtime>(app: &tauri::AppHandle<R>, connection: Option<String>, …) -> Result<NewPty, String> {
+    let unset = if connection.is_some() { crate::vault::names(app) } else { vec![] };
+    let (shell, vault) = program_and_env(app, connection)?;
+    Ok(NewPty { rows, cols, cwd, request_id, owner, shell, vault, unset })
+}
```
```diff
+    for name in &unset {
+        cmd.env_remove(name);
+    }
     for (name, value) in vault {
         cmd.env(name, value);
     }
```
(`vault::names` reads only the index of names, never the keychain. With `create_pty` now a one-line call to
`pty_request`, a test of `pty_request` covers finding 7.)

### 4. A shell that is not POSIX runs the connection through `/bin/sh`

`src-tauri/src/devtools.rs:132-139`
```rust
pub fn through_login_shell(shell: &str, (prog, args): (String, Vec<String>)) -> (String, Vec<String>) {
    if crate::platform::IS_WINDOWS {
        return (prog, args);
    }
    let mut a = vec!["-l".into(), "-c".into(), EXEC.into(), prog];
    a.extend(args);
    (shell.into(), a)
}
```
```diff
     if crate::platform::IS_WINDOWS {
         return (prog, args);
     }
+    // Story DT1c: EXEC is POSIX sh. fish, csh, tcsh and nu refuse it.
+    let name = Path::new(shell).file_name().and_then(|n| n.to_str()).unwrap_or("");
+    let shell = if matches!(name, "sh" | "bash" | "zsh" | "dash" | "ksh" | "mksh" | "ash") { shell } else { "/bin/sh" };
     let mut a = vec!["-l".into(), "-c".into(), EXEC.into(), prog];
```

### 5. An inline comment ends a `Host` line

`src-tauri/src/devtools.rs:160`
```rust
        for name in rest.split_whitespace() {
```
```diff
-        for name in rest.split_whitespace() {
+        for name in rest.split_whitespace().take_while(|t| !t.starts_with('#')) {
```

### 6. Escape in the edit form goes back to the list

`src/components/ConnectDialog.tsx:100-104`
```ts
  const [draft, setDraft] = useState<Draft | null>(null);
  …
  useEscapeToClose(onClose);
```
```diff
-  useEscapeToClose(onClose);
+  useEscapeToClose(() => (draft ? setDraft(null) : onClose()));
```

## Acceptance criteria

1. **dt1c_jump_host_not_option**: `ops@-Fx`, `ops@[-R0:localhost:22]` and `-Fx` are refused at save and again at
   `launch`, with an error starting "Jump host:". `ops@bastion`, `bastion:2222` and `[::1]` still pass.
2. **dt1c_reopen_keeps_connection**: closing a connection tab and reopening it gives a pane with the same
   `connection`. A plain tab still reopens plain. Nothing saved to disk holds a connection.
3. **dt1c_duplicate_keeps_connection**: Duplicate on a connection tab opens a tab whose pane has the same
   `connection`.
4. **dt1c_reattach_keeps_connection**: a connection pane reattached in another window keeps its `connection` and all
   three DT1b guards there. `writePty` refuses an app write to its PTY, the file-link provider is off, and `getPtyCwd`
   gives null. Its exit clears the mark, and Restart invokes `create_pty` with the connection. A plain pane reattached
   the same way gets none of these guards.
5. **dt1c_create_pty_path_drops_vault**: for a connection, `pty_request` gives no vault values and puts every vault name
   in `unset`. A plain terminal still gets the vault and unsets nothing.
6. **dt1c_inherited_vault_removed** (unix): a variable named in the vault and set in ADE's own environment is absent
   from a connection PTY's environment.
7. **dt1c_non_posix_shell_uses_sh**: with `$SHELL` set to fish, csh, tcsh or nu, `through_login_shell` gives
   `/bin/sh -l -c EXEC …`. zsh, bash and sh keep their own shell.
8. **dt1c_config_comment_not_a_host**: `Host web1 # prod box` lists only `web1`, and `Host a b #c` lists `a` and `b`.
9. **dt1c_escape_leaves_the_form**: Escape in the edit form shows the list, and the dialog stays open. Escape in the
   list closes the dialog.
10. The DT1 and DT1b tests stay green, and the verification command passes.

## Not in this story

These nits from DT1's review are left out:
- **Windows:**
  - a missing ssh shows "spawn failed";
  - PATHEXT can pick an `ssh.cmd`;
  - a UNC identity path can start SMB sign-in.
- **Other:**
  - bidi characters are allowed in a name;
  - the config parser dedupes in O(n²);
  - a corrupt store gives an empty list with no message;
  - the folder is not synced after a rename;
  - `user_shell` is computed but not used on the connection path;
  - `set_cache_for_test` leaves the cache set.
- Fish's own `$argv` form.
