---
type: story
title: "DT1: saved SSH sessions open ssh in a tab"
parent: ""
covers: []
after: []
assignee: ""
risk: high
hitl: false
---

# DT1: saved SSH sessions open ssh in a tab

Status: **Approved**. The owner picked option A on the dev tools page on 2026-12-08 ("pick A"):
saved connections that open the real tools. The owner approved it on 2026-12-08 ("yes build each story"), with every default below.

Risk: **high**. It starts a program that signs in to other machines, from details the user typed. Review: the build's
thorough review plus one adversarial pass, on the stronger model, with at most one fix round. Verification: the command
in `docs/architecture.md`, unchanged.

Defaults the coordinator applied:
- **Where it lives.** Connections live in a new **Connect** dialog. New tab gets one row for it ("Connect…", key D),
  and so does the command palette. The New tab list does not grow per connection.
- **No passwords.** SSH never stores a password. Keys and ssh-agent work as they do today. A password prompt, when
  there is one, is ssh's own, in the tab.
- **Host keys.** The host-key check is ssh's own, unchanged.
- **`~/.ssh/config`.** Its `Host` entries are listed, read-only. Patterns and `Match` blocks are skipped. ADE never
  writes that file.
- **Not saved with the session.** A connection tab is left out, like an `ssh` you typed by hand. Reopening it is one
  click. Splitting a connection tab gives a plain shell.
- **Only the app's own window can connect.** The connection is chosen in the `create_pty` command, so `/open`, the
  phone remote, MCP and agents can't open one. Letting an agent connect would be its own story.
- **How the program starts.**
  - On macOS and Linux it runs through the login shell as `$SHELL -l -c '<script>' ssh <args>`. So the user's PATH
    (Homebrew, for one) applies, and the arguments arrive as `"$@"`, never parsed by a shell.
  - On Windows, `ssh.exe` (in Windows since 10) runs directly.
- **What the tab inherits.** It gets the variables a plain terminal gets, except the vault's secrets.

## Today
A terminal is always the user's shell, with every vault secret. `src-tauri/src/pty.rs:268-276`
```rust
    request_id: Option<u64>,
    on_event: Channel<PtyEvent>,
) -> Result<u32, String> {
    let shell = crate::platform::shell_from(crate::platform::IS_WINDOWS, |k| std::env::var(k).ok());
    // Vault secrets, so agents and MCP servers started here can use them.
    let vault = crate::vault::env_for_terminals(&app).into_iter().collect();
    let new = NewPty { rows, cols, cwd, request_id, owner: window.label(), shell, vault };
    create_pty_core(&state, &agent, new, channel_out(on_event))
}
```
New tab has four fixed rows: Terminal, New project, Open project and Source view. `src/components/NewTabDialog.tsx:38-40`
```tsx
  // Rows: plain terminal, new project, open project, source view, then recent projects.
  const FIXED = 4;
  const rows = FIXED + projects.length;
```
Nothing about SSH exists in the app (no module, command or component).

## Change
**1. `src-tauri/src/devtools.rs` (new).** The saved connections and how each one starts.
```rust
//! Saved connections (story DT1: SSH). Only details are on disk, in app data
//! (`devtools.json`, written whole to a temp file and renamed, mode 0600), never
//! a secret. `~/.ssh/config` hosts are read, never written.

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Conn {
    pub id: String,              // "c-<16 hex>", made by save
    pub name: String,            // the tab's name
    pub kind: Kind,              // Ssh (DT2: Postgres, Mysql, Sqlite; DT3: Redis)
    pub host: String,
    #[serde(default)] pub port: Option<u16>,
    #[serde(default)] pub user: String,
    #[serde(default)] pub jump: String,          // -J user@host[:port]
    #[serde(default)] pub forwards: Vec<String>, // -L local:host:remote
    #[serde(default)] pub identity: String,      // -i, an absolute path
}

/// Refuses what could be read as an option or break a line: a value that starts
/// with '-', or holds whitespace, a quote or a control character. Hosts and users
/// keep to [A-Za-z0-9._:%@\[\]-]; a forward to [A-Za-z0-9._:\[\]]; the identity file
/// must be absolute and only control characters are refused there.
pub fn check(c: &Conn) -> Result<(), String> { /* names the field that failed */ }

/// The program and its arguments, run with no shell parsing them.
pub fn argv(c: &Conn) -> Result<(String, Vec<String>), String> {
    check(c)?;
    let mut a = vec![];
    if let Some(p) = c.port.filter(|p| *p != 22) { a.extend(["-p".into(), p.to_string()]); }
    if !c.jump.is_empty() { a.extend(["-J".into(), c.jump.clone()]); }
    for f in &c.forwards { a.extend(["-L".into(), f.clone()]); }
    if !c.identity.is_empty() { a.extend(["-i".into(), c.identity.clone()]); }
    a.push("--".into());
    a.push(if c.user.is_empty() { c.host.clone() } else { format!("{}@{}", c.user, c.host) });
    Ok(("ssh".into(), a))
}

/// On macOS and Linux: the login shell, so the user's PATH applies; `$0` and
/// `"$@"` are the program and its arguments, never parsed. On Windows: direct.
const EXEC: &str = r#"command -v "$0" >/dev/null 2>&1 || { printf '%s is not installed on this computer.\n' "$0"; exit 127; }; exec "$0" "$@""#;
pub fn through_login_shell(shell: &str, (prog, args): (String, Vec<String>)) -> (String, Vec<String>) {
    if crate::platform::IS_WINDOWS { return (prog, args); }
    let mut a = vec!["-l".into(), "-c".into(), EXEC.into(), prog];
    a.extend(args);
    (shell.into(), a)
}

/// `~/.ssh/config`'s `Host` names, without patterns (`*`, `?`, `!`); `Match`
/// blocks skipped, `Include` not followed. Each opens as `ssh -- <name>`; its id
/// is `ssh-config:<name>`, and `launch` reads the config again and refuses a
/// name that is no longer there or breaks `check`'s host rule.
pub fn ssh_config_hosts(home: &Path) -> Vec<Conn> { /* … */ }

/// What a connection tab runs: its program, and no vault secrets.
pub fn launch(app: &AppHandle, id: &str) -> Result<((String, Vec<String>), Vec<(String, String)>), String> { /* … */ }

#[tauri::command(async)] pub fn devtools_list(app: AppHandle) -> Result<Vec<Conn>, String> { /* saved, then ~/.ssh/config */ }
#[tauri::command(async)] pub fn devtools_save(app: AppHandle, conn: Conn) -> Result<Conn, String> { /* check, then write */ }
#[tauri::command(async)] pub fn devtools_delete(app: AppHandle, id: String) -> Result<(), String> { /* … */ }
```

**2. `src-tauri/src/pty.rs:268-276`.** A connection runs its own program without the vault.
```diff
     request_id: Option<u64>,
+    connection: Option<String>,
     on_event: Channel<PtyEvent>,
 ) -> Result<u32, String> {
-    let shell = crate::platform::shell_from(crate::platform::IS_WINDOWS, |k| std::env::var(k).ok());
-    // Vault secrets, so agents and MCP servers started here can use them.
-    let vault = crate::vault::env_for_terminals(&app).into_iter().collect();
+    let user_shell = crate::platform::shell_from(crate::platform::IS_WINDOWS, |k| std::env::var(k).ok());
+    // Story DT1: a saved connection runs its own program, with none of the
+    // vault's secrets. A plain terminal is the user's shell with the vault, so
+    // agents and MCP servers started there can use them.
+    let (shell, vault) = match connection {
+        Some(id) => crate::devtools::launch(&app, &id)?,
+        None => (user_shell, crate::vault::env_for_terminals(&app).into_iter().collect()),
+    };
     let new = NewPty { rows, cols, cwd, request_id, owner: window.label(), shell, vault };
     create_pty_core(&state, &agent, new, channel_out(on_event))
 }
```

**3. `src-tauri/src/lib.rs:618-621`.** `mod devtools;` beside `mod vault;` (line 33), and the three commands
registered.
```diff
             vault::vault_list,
             vault::vault_get,
             vault::vault_set,
             vault::vault_delete,
+            devtools::devtools_list,
+            devtools::devtools_save,
+            devtools::devtools_delete,
```

**4. `src/stores/tabStore.ts:7-19`, `:116-121`, `:312-314`, `:467-468` and `:835-836`.** A pane can carry its
connection. Only a new tab's first pane does, and such a tab is never saved.
```diff
 export interface Pane {
   id: string;
   ptyId: number | null;
   initialCwd?: string | null;
+  /** The saved connection this pane runs (story DT1). Never saved. */
+  connection?: string;
   serializedBuffer?: string;
```
```diff
   /** Mark it as the ade web tab (`Tab.adeWeb`, story AW1). */
   adeWeb?: boolean;
+  /** Run a saved connection in the first pane (story DT1). */
+  connection?: string;
 }
```
```diff
-function createNewTabPane(initialCwd?: string | null): Pane {
-  return { ...createDefaultPane(initialCwd), isNewTab: true };
+function createNewTabPane(initialCwd?: string | null, connection?: string): Pane {
+  return { ...createDefaultPane(initialCwd), isNewTab: true, ...(connection ? { connection } : {}) };
 }
```
```diff
     addTab: (name, initialCwd, opts) =>
-      openTab({ name: name || "Terminal", ...(opts?.adeWeb ? { adeWeb: true } : {}) }, createNewTabPane(initialCwd), opts?.focus ?? true),
+      openTab({ name: name || "Terminal", ...(opts?.adeWeb ? { adeWeb: true } : {}) }, createNewTabPane(initialCwd, opts?.connection), opts?.focus ?? true),
```
```diff
     // Story AW1: the ade web tab is never saved; each launch opens a fresh one.
     if (tab.adeWeb) continue;
+    // Story DT1: nor is a connection's tab; it reopens from Connect.
+    if (allTabPanes(tab).some((p) => p.connection)) continue;
```

**5. `src/hooks/useTerminal.ts:567-571`, `:589`, `:618-622`, `:668-673` and `:759-763`.** The pane's connection
reaches `create_pty`. The instance keeps it (`inst.connection = connection`), so Restart terminals reconnects rather
than opening a plain shell.
```diff
 interface NewInstanceOptions {
   initialCwd?: string | null;
+  connection?: string;
   serializedBuffer?: string;
```
```diff
-  const { initialCwd, serializedBuffer, isNewTab = false, container, size, requestId, inputHeld, behind = false } = opts;
+  const { initialCwd, connection, serializedBuffer, isNewTab = false, container, size, requestId, inputHeld, behind = false } = opts;
```
```diff
     const ptyId = await invoke<number>("create_pty", {
       rows: made.rows,
       cols: made.cols,
       cwd: initialCwd || null,
       requestId: requestId ?? null,
+      connection: connection ?? null,
       onEvent: inst.channel,
```
```diff
     const ptyId = await invoke<number>("create_pty", {
       rows: inst.term.rows || 24,
       cols: inst.term.cols || 80,
       cwd: cwd || null,
       requestId: null,
+      connection: inst.connection ?? null,
       onEvent: inst.channel,
```
```diff
           inst = await createInstance(paneId, setPtyId, {
             initialCwd: pane?.initialCwd || pane?.savedCwd,
+            connection: pane?.connection,
             serializedBuffer: pane?.serializedBuffer,
```

**6. `src/components/NewTabDialog.tsx:38-40`, `:84-86`, `:103` and `:127-132`.** One new row, Connect, with key D.
```diff
-  // Rows: plain terminal, new project, open project, source view, then recent projects.
-  const FIXED = 4;
+  // Rows: plain terminal, new project, open project, source view, connect, then recent projects.
+  const FIXED = 5;
   const rows = FIXED + projects.length;
```
```diff
   const choose = (i: number) => {
-    i === 0 ? plain() : i === 1 ? create() : i === 2 ? browse() : i === 3 ? source() : project(projects[i - FIXED]);
+    i === 0 ? plain() : i === 1 ? create() : i === 2 ? browse() : i === 3 ? source() : i === 4 ? connect() : project(projects[i - FIXED]);
   };
```
```diff
           else if (e.key.toLowerCase() === "s" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); source(); }
+          else if (e.key.toLowerCase() === "d" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); connect(); }
```
```diff
             <kbd>S</kbd>
           </li>
+          <li role="option" aria-selected={cursor === 4} onMouseEnter={() => setCursor(4)} onClick={connect}>
+            <span className="new-tab-icon" aria-hidden="true">⇄</span>
+            <span className="new-tab-main"><b>Connect…</b><small>A saved SSH session, or a host from ~/.ssh/config</small></span>
+            <kbd>D</kbd>
+          </li>
           {projects.length > 0 && <li className="new-tab-heading" aria-hidden="true">Recent projects</li>}
```
`const connect = () => { onClose(); requestConnect(); };` sits beside `source` (line 44). `requestConnect` is in the
new `src/lib/connect.ts`; it dispatches `request-connect`, and `App.tsx` mounts the dialog as it does New tab (line
469).

**7. `src/components/ConnectDialog.tsx` (new).**
- **The list.** Saved sessions, then `~/.ssh/config` hosts (marked "from ~/.ssh/config", no Edit). Arrow keys, Enter
  and a filter box.
- **The form.** New and Edit open it, with fields for name, host, port, user, jump host, port forwards (one per line)
  and identity file.
- **Checks.** The form checks as `check` does, so the user sees the reason before saving. When the save still fails,
  it shows the backend's message.
- **Delete.** It asks once.
- **Open.** `addTab(conn.name, undefined, { connection: conn.id })`.

**8. `src/components/CommandPalette.tsx:86`.** A Connect item next to New Tab.
```diff
       { id: "new-tab", label: "New Tab", shortcut: L("newTab"), category: "Tabs", action: () => { onClose(); requestNewTab(); } },
+      { id: "connect", label: "Connect…", category: "Tabs", action: () => { onClose(); requestConnect(); } },
```

## Acceptance criteria
Rust tests are in `src-tauri/src/devtools.rs` and `src-tauri/src/pty.rs`. Vitest tests are under `src/**/__tests__/`.
No test reads or writes the real `~/.ssh` or app data: each one gets a temp folder.

1. **`dt1_ssh_argv`**
   - A full session gives `ssh -p 2222 -J ops@bastion -L 5432:db:5432 -L 6379:cache:6379 -i /k/id_ed25519 --
     deploy@web1`.
   - Port 22, and empty jump, forwards, identity and user, add nothing: `ssh -- web1`.
2. **`dt1_nothing_is_an_option`**
   - Save refuses each of the following, and so does `launch` when the file was edited by hand. The error names the
     field.
     - a host of `-oProxyCommand=touch x`;
     - a user of `-l`;
     - a jump of `-oProxyJump=x`;
     - a forward of `-R0:x:1`;
     - a host holding a space, a quote, `$`, `;` or a newline;
     - an identity file that is not absolute.
   - The file is not changed.
3. **`dt1_args_reach_ssh_unparsed`**
   - `through_login_shell` gives `[$SHELL, -l, -c, EXEC, ssh, …]`.
   - On unix, run for real with `/bin/sh` and a fake `ssh` first on PATH, which prints its arguments one per line. They come
     back exactly, including an identity path of `/tmp/a b/$HOME/key`.
4. **`dt1_missing_program_says_so`**
   - With no `ssh` on PATH, the tab's output is `ssh is not installed on this computer.` and the process exits 127.
5. **`dt1_connection_gets_no_vault`**
   - With a vault secret set in the test's cache, `launch` returns no variables.
   - A plain terminal still gets the secret.
   - Through `create_pty_core`, a fake `ssh` that prints its environment shows no vault variable.
6. **`dt1_store_roundtrip`**
   - Save, list and delete round-trip through `devtools.json` in the given app-data folder.
   - The file is mode 0600 on unix and is replaced by rename.
   - A corrupt file lists nothing, and save refuses to overwrite it, naming the file.
7. **`dt1_ssh_config_hosts`**
   - A fixture config holds `Host web1 web2`, `Host *.prod`, `Host *`, a `Match` block and an `Include`. Only web1 and
     web2 are listed.
   - Opening web1 runs `ssh -- web1`.
   - The config's bytes and mtime are unchanged.
8. **`dt1_tab_not_saved`** (vitest)
   - A tab opened with `{ connection }` is left out of the saved session; the others are saved as before.
   - A split inside it is a plain pane with no connection.
9. **`dt1_connect_reachable`** (vitest)
   - New tab shows Connect… with key D. Recent projects still open with 1 to 9 and with Enter on their row.
   - The palette has Connect….
   - Opening a session calls `addTab(name, undefined, { connection: id })`.
   - The pane's `create_pty` call carries `connection: id`, and a plain tab's carries `connection: null`.
   - Restarting that pane calls `create_pty` with the same `connection`.
10. **`dt1_form_checks`** (vitest)
    - The form refuses a host starting with `-`, and a port of 0 or 65536, before calling save.
    - When save fails, it shows the backend's message.

## Not in this story
- Database and Redis connections (DT2, DT3) and any stored password (DT2).
- Agents, MCP, `/open` or the phone remote opening a connection.
- Remote port forwards (`-R`), dynamic forwards (`-D`), X11 or agent forwarding, and editing `~/.ssh/config`.
- A file browser (SFTP) and serial or telnet sessions (PuTTY has them; ask if wanted).
