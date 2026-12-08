---
type: story
title: "DT1b: a connection tab is the user's alone"
parent: ""
covers: []
after: [DT1]
assignee: ""
risk: high
hitl: false
---

# DT1b: a connection tab is the user's alone

Status: **Approved**. On 2026-12-08 the owner picked "DT replaces F7" when DT1 was found to duplicate the F7
saved-servers design. That option named this story and its three guards. On the same day, the architect
found a fourth way the app types into a connection tab, on close. The coordinator added it here (change 7): it is the
same rule. DT1 to DT3 replace F7. The architect marks
F7's design, `saved-servers.md`, `server-panes.md` and ADRs 0043 to 0046 as superseded, in ADR 0048.

Risk: **high**. It decides what may type into a session signed in to another machine (access). Review: the build's
thorough review plus one adversarial pass, on the stronger model, with at most one fix round. Verification: the command
in `docs/architecture.md`, unchanged.

## Why

A connection tab (DT1: ssh; DT2: psql, mysql, sqlite3; DT3: redis-cli) is signed in somewhere else. Today, three things
treat every tab as a local shell:

1. **Typing.** The agent picker's "This terminal", the palette's ade commands (`sendToActiveTerminal`) and the
   sub-terminal notice's Insert all type into the active tab. In a connection tab that runs a command on a server or
   a database.
2. **File links.** A path printed by the server opens a *local* file with the same name.
3. **The folder.** `getPtyCwd` gives the folder of the local `ssh` process. Splits, new tabs and the file browser then
   follow a folder that has nothing to do with the session.

F7 had these three guards (design 8.8). DT keeps them for every kind.

## Defaults the coordinator applied

- **Who may type.** Only what the user types or sends themselves: the terminal's own keys and the scratchpad's
  Send, chain steps and Send Enter. Everything else is refused, with a toast saying why. Nothing is queued.
- **How a PTY is known as a connection.** `useTerminal` marks the PTY id when it starts a pane with a `connection`
  and clears the mark when that PTY ends. That mirrors `holdPtyInput`. No store lookup is needed in `writePty`.
- **A list of writers.** A checked-in list, `src/lib/ptyWriters.sites.json`, records every site that writes to a
  PTY, with its class. A static test compares the list with the code, so a new writer must pick a side.

## Change

### 1. `writePty` refuses a connection unless the user sent it

`src/lib/terminalCommands.ts:15-49`
```ts
const holds = new Map<number, () => boolean>();

/** Hold the window's writes to PTY `id` while `held()` is true. */
export function holdPtyInput(id: number, held: () => boolean) {
  holds.set(id, held);
}
...
export function writePty(id: number, text: string): Promise<void> {
  if (ptyInputHeld(id)) {
    window.dispatchEvent(new CustomEvent("agent-notification", { detail: { title: "Not sent", body: PTY_STARTING_MESSAGE } }));
    return Promise.reject(new PtyStartingError());
  }
  return writePtyInput(id, text);
}
```
```diff
+/** PTYs that run a saved connection (story DT1b). `useTerminal` marks one as it starts and clears it as it ends. */
+const connectionPtys = new Set<number>();
+export function markConnectionPty(id: number) { connectionPtys.add(id); }
+export function clearConnectionPty(id: number) { connectionPtys.delete(id); }
+export function isConnectionPty(id: number): boolean { return connectionPtys.has(id); }
+
+export const CONNECTION_MESSAGE = "This tab is signed in to another machine. Only what you type or send goes there.";
+export class ConnectionPaneError extends Error {}
+
-export function writePty(id: number, text: string): Promise<void> {
+export function writePty(id: number, text: string, opts?: { userSend?: boolean }): Promise<void> {
+  if (opts?.userSend !== true && isConnectionPty(id)) {
+    window.dispatchEvent(new CustomEvent("agent-notification", { detail: { title: "Not sent", body: CONNECTION_MESSAGE } }));
+    return Promise.reject(new ConnectionPaneError());
+  }
   if (ptyInputHeld(id)) {
```

### 2. The user's own sends say so

`src/App.tsx:327-331`, `src/components/Scratchpad.tsx:484-488`, `:630` and `:674`
```diff
-    writePty(ptyId, "\r").catch(() => {});
+    writePty(ptyId, "\r", { userSend: true }).catch(() => {});
```
```diff
-      await writePty(ptyId, fullText + "\r");
+      await writePty(ptyId, fullText + "\r", { userSend: true });
```
```diff
-        await writePty(ptyId, steps[i].trim() + "\r");
+        await writePty(ptyId, steps[i].trim() + "\r", { userSend: true });
```
`useTerminal.ts:470` `wireInput` uses `writePtyInput`, the terminal's own keys. It is unchanged.

### 3. The refused sites stop quietly

`src/lib/terminalCommands.ts:64-74`
```diff
   } catch (err) {
-    if (err instanceof PtyStartingError) return false;
+    if (err instanceof PtyStartingError || err instanceof ConnectionPaneError) return false;
     throw err;
```
- `typeWhenReady` (`terminalCommands.ts:117-129`) is unchanged. Its write rejects, and its callers already treat a
  reject as "not typed":
  - `AgentPicker.tsx:168-172` shows its error. Its text gains the reason when `err instanceof ConnectionPaneError`:
    "This tab is signed in to another machine. Choose New tab."
  - `terminalCommands.ts:186` and `restartTerminals.ts:91` already handle a reject.
- `SubTerminalNotice.tsx:68` keeps `.catch(() => {})`. The toast says why.

### 4. `useTerminal` marks the PTY, and gives it no folder and no file links

`src/hooks/useTerminal.ts:393`
```diff
-  registerFileLinks(term, () => getPtyCwd(paneId), openFileFromTerminal);
+  registerFileLinks(term, () => getPtyCwd(paneId), openFileFromTerminal, () => !instances.get(paneId)?.connection);
```
`src/hooks/useTerminal.ts:832-834`
```diff
 async function getPtyCwd(paneId: string): Promise<string | null> {
   const inst = instances.get(paneId);
-  if (!inst || inst.ptyId === null) return null;
+  if (!inst || inst.ptyId === null || inst.connection) return null; // DT1b: a connection has no local folder
```
Where DT1 calls `create_pty` with a `connection`, it also calls `markConnectionPty(ptyId)`. Every place that ends that
PTY (destroy, restart, exit) calls `clearConnectionPty(ptyId)`. The instance keeps `connection` (the id), as DT1 set it.

### 5. File links take a switch

`src/lib/terminalFileLinks.ts:179-183`
```diff
 export function registerFileLinks(
   term: Terminal,
   getCwd: () => Promise<string | null>,
   open: (path: string, opts: OpenFileOptions) => void,
+  enabled: () => boolean = () => true,
 ): void {
   const provider: ILinkProvider = {
     provideLinks(lineNumber, callback) {
+      if (!enabled()) { callback(undefined); return; }
```
URL links come from `WebLinksAddon` and are untouched.

### 6. The list of writers

A new file, `src/lib/ptyWriters.sites.json`: one entry per site, giving `file`, enclosing `function` and `class`:
- `terminal input`: `writePtyInput` (the invoke), `writePty`'s call of it, and `wireInput`;
- `user send`: App `sendEnterToTerminal`, and Scratchpad `sendEnter`, send and chain step;
- `refused in a connection`: `sendToActiveTerminal`, `typeWhenReady` and SubTerminalNotice `insert`.

A static test finds every `writePty(`, `writePtyInput(` and `invoke("write_pty"` under `src/` outside tests. It fails
if a site is missing from the list or the list names a site that is gone. It also fails if a `user send` site lacks
`userSend: true`, or any other site has it.

### 7. Closing a connection tab types nothing

The architect found this gap while recording ADR 0048. `kill_pty` drops the instance, and with it the writer.
`portable-pty`'s writer types a newline and end-of-file as it drops, so a line half-typed in `ssh` or a client runs as
the tab closes. F7 ended a remote terminal by signals instead (ADR 0045). DT1b does the same for a connection.

`src-tauri/src/pty.rs:504-516`
```rust
fn remove(instances: &Mutex<HashMap<u32, PtyInstance>>, agent: &crate::agent_status::AgentStatus, id: u32) {
    instances.lock().unwrap().remove(&id);
    agent.forget_pty(id);
}
```
```diff
 fn remove(instances: &Mutex<HashMap<u32, PtyInstance>>, agent: &crate::agent_status::AgentStatus, id: u32) {
-    instances.lock().unwrap().remove(&id);
+    let gone = instances.lock().unwrap().remove(&id);
+    // DT1b: a connection's client is ended by signal and reaped before its writer drops,
+    // so the newline and end-of-file the writer types on drop reach no one.
+    if let Some(instance) = gone.as_ref().filter(|i| i.connection) {
+        end_by_signal(instance); // SIGHUP to its process group, up to 1 s to exit, then SIGKILL; Windows: kill
+    }
+    drop(gone);
     agent.forget_pty(id);
 }
```
`PtyInstance` gains `connection: bool`, set where DT1's `create_pty` takes a `connection`. A local terminal closes as
it does today.

## Acceptance criteria

1. **dt1b_agent_write_refused**: `writePty(id, …)` to a marked PTY invokes nothing, shows the "Not sent" toast with
   `CONNECTION_MESSAGE`, and rejects with `ConnectionPaneError`. The same call to an unmarked PTY writes.
2. **dt1b_user_send_goes_through**: `writePty(id, …, { userSend: true })` to a marked PTY invokes `write_pty` once with
   the bytes. `writePtyInput` to a marked PTY writes, so the terminal's own keys work.
3. **dt1b_send_to_active_terminal_false**: with a connection pane active, `sendToActiveTerminal` resolves false and
   writes nothing. `typeWhenReady` rejects and writes nothing.
4. **dt1b_agent_picker_says_why**: "This terminal" in a connection tab starts no session and shows "This tab is signed
   in to another machine. Choose New tab."
5. **dt1b_every_writer_is_listed**: the static test in change 6 passes on the tree, and fails on each of these
   mutations: a writer added and not listed; a listed site removed; `userSend: true` dropped from a user send; and
   `userSend: true` added to a refused site.
6. **dt1b_no_file_links_in_a_connection**: with `enabled()` false, the provider gives no links for a line holding a
   path that exists. With it true, it gives the link as today.
7. **dt1b_no_folder_in_a_connection**: `getPtyCwd` for a connection pane gives null and never invokes `get_pty_cwd`.
   For a local pane it does as today.
8. **dt1b_mark_follows_the_pty**: starting a connection pane marks its PTY id. Destroying it, restarting it (new id
   marked, old id cleared) and its exit each clear the mark. A local pane is never marked.
9. **dt1b_close_writes_nothing** (unix): a connection PTY runs a stand-in client that records the lines it reads.
   `half` is written with no Enter, then the PTY is closed through `kill_pty`'s path. The record never holds `half`,
   and the client has exited. The same test on a local PTY shows today's behaviour, which stays unchanged.

## Not in this story

- Remote file links (opening a server's file over ssh). Remote folders. Uploads.
- Refusing the user's own scratchpad send. It is theirs to make.
- Closing a *local* terminal. It keeps today's newline and end-of-file.
- The Rust `type_line` path (`terminal_open.rs`). It types only into the sub-terminal `ade open` just made, which is
  always a local shell.
- Close confirmation for a live connection. Whatever `paneBusy` says today stays; a later story if it is wrong.
