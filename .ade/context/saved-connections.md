# Saved connections: the store, the record, the commands, the start, the guards

Status: **approved by the owner on 2026-12-08** with stories DT1, DT1b, DT2 and DT3 (ADR 0048). Replaces
`saved-servers.md` and `server-panes.md`. Each part lands with its story: DT1's and DT1b's parts are built; parts
marked (DT2) or (DT3) land with those stories. DT2's and DT3's parts are built (2026-12-09). Stories: `_bmad-output/backlog/story-saved-ssh-sessions-open-ssh-in-a-tab.md` (DT1),
`_bmad-output/backlog/story-a-connection-tab-is-the-users-alone.md` (DT1b), `_bmad-output/backlog/story-dt1s-loose-ends.md`
(DT1c), `_bmad-output/backlog/story-dt2-database-connections.md` (DT2), `_bmad-output/backlog/story-dt3-redis-connections.md`
(DT3).

## The store (`src-tauri/src/devtools.rs`)

- `devtools.json` in the app-data folder (`app_dir`), not under `state/`: a JSON array of `Conn`. Written whole to a
  temp file and renamed; mode 0600 on unix. Only Rust reads and writes it, one save or delete at a time.
- It never holds a secret. (DT2) A saved password shows there only as `hasPassword: true`.
- A file that does not parse lists nothing, and a save refuses to overwrite it, naming the file.
- `~/.ssh/config` is read, never written. Its `Host` names are listed; patterns (`*`, `?`, `!`) and `Match` blocks are
  skipped, `Include` is not followed. A word that starts with `#` ends the line (DT1c). Each has the id `ssh-config:<name>` and opens as `ssh -- <name>`. `launch` reads
  the config again and refuses a name that is gone or breaks the host rule.

## The record (`devtools::Conn`, camelCase in JSON)

| Field | Kinds | Meaning |
|---|---|---|
| `id` | all | `c-<16 hex>`, made by save |
| `name` | all | the tab's name |
| `kind` | all | `Ssh`; (DT2) `Postgres`, `Mysql`, `Sqlite`; (DT3) `Redis` |
| `host`, `port`, `user` | all but Sqlite | `port` is optional |
| `jump`, `forwards`, `identity` | Ssh | `-J`, one `-L` each, `-i` (an absolute path) |
| `database` | (DT2) Postgres, Mysql; (DT3) Redis | `-d`, `-D`, `-n` |
| `tls` | (DT2) Postgres, Mysql; (DT3) Redis | `Default`, `Require`, `Verify`; for Redis, `Default` is off and the form's on is `Verify` |
| `path`, `readonly` | (DT2) Sqlite | an absolute path to a file that exists; `-readonly` |
| `hasPassword` | (DT2) Postgres, Mysql; (DT3) Redis | a flag only; the value is in the keychain |

## `check` (one Rust function, at save and again at `launch`)

- Nothing is option-like. A value that starts with `-`, or holds whitespace, a quote or a control character, is
  refused. The error names the field; the file is not changed.
- Hosts and users: `[A-Za-z0-9._:%@\[\]-]`. (DT1c) The jump host's host part (after its last `@`, less a leading
  `[`) can't start with `-` either: OpenSSH puts it last in its ProxyCommand. Forwards: `[A-Za-z0-9._:\[\]]`. Identity: absolute; only control
  characters are refused.
- (DT2) Database names: `[A-Za-z0-9._$-]`, not starting with `-` (so `host=…` and `postgresql://…` are refused).
  SQLite path (field "Database file"): required, no control character, absolute, an existing file, checked in that
  order; the last error names the path. A database's host is optional, Redis's too (Ssh's is required).
- (DT2) A blank name is the host for Ssh; the database, else the host, else `PostgreSQL`/`MySQL` for those kinds; the
  file's name for Sqlite; (DT3) the host, else `Redis`, for Redis.
- (DT3, as built) Redis database, in place of the name rule: empty (redis-cli's 0), or ASCII digits only with a value
  from 0 to 9999 (`0015` is 15). Anything else: `Database: must be a whole number from 0 to 9999.`

## The commands

| Command | Args (JS) | Returns |
|---|---|---|
| `devtools_list` | `{}` | `Conn[]`: saved, then `~/.ssh/config` hosts |
| `devtools_save` | `{ conn }`; (DT2) `{ conn, password }` | the saved `Conn` |
| `devtools_delete` | `{ id }` | nothing |
| `create_pty` | today's args plus `connection: string \| null` | the PTY id |

- (DT2) `password` is `{ op: "keep" }`, `{ op: "set", value }` or `{ op: "forget" }`; a blank field is `keep`. Save
  sets or forgets the keychain entry first, then writes `hasPassword`; if the keychain fails, the file is not
  changed. Delete removes the keychain entry first; if that fails, the connection stays and the error says so.
- (DT2, as built) Save runs `check` first, then the password rules: `set` only for Postgres, Mysql and (DT3) Redis, not empty, no
  NUL. `hasPassword` is the backend's, never the form's: `set` makes it true, `keep` keeps the saved record's (false for
  a new one), `forget` (or a kind with no password) deletes a saved entry and makes it false. If the file write fails
  after a new entry was set, the entry is deleted again. Delete touches the keychain only when the record has
  `hasPassword`, so an SSH connection deletes on a machine with no keychain.
- (DT2, as built) `save_in(dir, store, conn, password)`, `delete_in(dir, store, id)` and `launch_in(places, store, id)`
  take a `&dyn SecretStore`; `devtools::with_store` gives the app's `Keychain`. A test build never reaches the
  keychain: it uses the `devtools::Memory` the test's mock app manages, else a store that refuses every call.
- No command returns a password.

## How a connection tab starts

- `create_pty` with `connection: null` is today's terminal: the user's shell with the vault. With an id,
  `devtools::launch(app, id)` gives `((program, args), env)` and the vault is not applied. The choice is
  `pty::program_and_env(app, connection)`, called by `pty::pty_request` (DT1c), which builds `create_pty`'s
  `NewPty`. (DT1c) For a connection, `NewPty.unset` is every name in the vault index (`vault::names`, never the
  keychain): `create_pty_core` removes each from what the PTY inherits of ADE's own environment, before the vault
  loop. A plain terminal's `unset` is empty. The tab keeps every other
  variable a plain terminal gets; this narrows `terminal-open.md`'s "Environment of a new terminal" for that tab.
- `launch` loads the connection, runs `check`, builds `argv` and wraps it with `through_login_shell`. (DT2) Then
  `env`: `PGSSLMODE` for Postgres with TLS Require or Verify, and the password variable when `hasPassword` is set
  ((DT3) Redis: the password variable only).
  The check comes first, so a record edited by hand into a bad one reads no password. Ssh and Sqlite get no `env`.
- (DT2) The order in `create_pty_core`: the `unset` names are removed first, then `PGPASSWORD`, `MYSQL_PWD` and
  (DT3) `REDISCLI_AUTH` (every connection, named in the vault or not; `pty::CONNECTION_PASSWORD_VARS`), then
  `launch`'s `env` is set. So none of them from ADE's own environment reaches a connection (one with no saved password
  gets none), and a vault name that matches never removes or replaces the connection's own password. A plain terminal
  still inherits them (tests `pty::dt1c_tests::dt2_password_survives_the_vault_unset` and
  `dt3_outer_redis_password_reaches_no_connection`).
- `argv`, per kind (an empty field adds no flag):
  - Ssh: `ssh [-p P, not 22] [-J jump] [-L f]... [-i identity] -- [user@]host`
  - (DT2) Postgres: `psql [-h host] [-p port] [-U user] [-d database]` (any port, 5432 too); TLS through
    `PGSSLMODE=require|verify-full`
  - (DT2) Mysql: `mysql [-h host] [-P port] [-u user] [--ssl-mode=REQUIRED|VERIFY_IDENTITY] [-D database]`
  - (DT2) Sqlite: `sqlite3 [-readonly] <path>`
  - (DT3) Redis: `redis-cli [-h host] [-p port, not 6379] [--user user] [--tls] [-n database]`; `--tls` for
    `Require` or `Verify` (no `--insecure`, no `--sni`). It checks the certificate chain against the system's
    certificates and is believed not to check the host name (unconfirmed offline; DT3's by-hand check settles it),
    so the form's box says "checks the certificate chain, not the host name". Not covered: unix sockets, cluster,
    `redis://` URLs, Sentinel.
- macOS and Linux: `[$SHELL, -l, -c, EXEC, <program>, <args>...]`. (DT1c) `$SHELL` is used only when its file name
  is `sh`, `bash`, `zsh`, `dash`, `ksh`, `mksh` or `ash`; any other (fish, csh, tcsh, nu) gives `/bin/sh`. The user's `PATH` applies and the arguments arrive
  as `"$@"`, never parsed by a shell. `EXEC` is:
  ```sh
  command -v "$0" >/dev/null 2>&1 || { printf '%s is not installed on this computer.\n' "$0"; exit 127; }; exec "$0" "$@"
  ```
- Windows: the program runs directly (`ssh.exe`).
- Only the app's own window opens one. `/open`, the phone remote, MCP and agents cannot.

## Passwords (DT2, DT3)

- OS keychain, service `com.betterterminal.devtools`, account = the connection id. Never the vault, a file or a
  command-line argument. Behind the `SecretStore` trait; tests use `Memory`, never the real keychain.
- Delivered only to the connection's own process, in its environment: `PGPASSWORD` (psql), `MYSQL_PWD` (mysql),
  (DT3) `REDISCLI_AUTH` (redis-cli). None for ssh or sqlite3.
- With `hasPassword` and an entry that can't be read, the tab does not start:
  `The saved password for "<name>" could not be read from the keychain.` With no saved password it starts; psql asks
  for one (mysql, redis-cli: see the next lines).
- MySQL with no saved password: mysql reads ~/.my.cnf as it would in any terminal; it never prompts without -p, so
  with no option file it fails with Access denied and the user saves a password.
- (DT3) Redis with no saved password: redis-cli connects without AUTH; commands then fail with NOAUTH if the server
  needs one; it never prompts.
- **Per profile and per build, like the vault (ADR 0049).** The default profile in a normal build uses
  `com.betterterminal.devtools` (DT2, as built). F1's vault story (PE-7) derives the rest from the same place that
  gives the vault's service and `devtools.json`'s folder:
  - an engagement: `com.betterterminal.devtools.p.<profile id>` (on Windows, target `<service>/<connection id>`);
  - an `isotest-driver` build: the base `com.betterterminal.isotest.devtools`, with every derived name moving too.
  Deleting an engagement (PE-12 AC3) removes its service's entries. Until PE-7 is Done, an engagement keeps no
  connection password: its store refuses every call.

## In the webview

- `Pane.connection?: string`: the saved connection the pane runs. Only a new tab's first pane carries it
  (`addTab(name, undefined, { connection })`); a split is a plain pane.
- A tab with any pane holding `connection` is left out of the saved session. It reopens from Connect.
- (DT1c) Reopen closed tab and Duplicate keep it: `ClosedTab.connection?: string` is the closed tab's connection
  (from any of its panes), and the reopened tab's first pane gets it; Duplicate passes `{ connection }` to `addTab`.
- The terminal instance keeps `connection`, so Restart terminals reconnects that pane rather than giving it a shell.
- (DT1c) In Connect's New or Edit form, Escape is Cancel (back to the list, the error cleared); in the list it closes.
- (DT2) The form has a Kind choice (SSH, PostgreSQL, MySQL, SQLite, (DT3) Redis) and shows only that kind's fields; it sends only
  those, the others blank. The Password field (`type="password"`, `autoComplete="off"`) is never filled in; with a
  saved one it says "Saved; type to replace", next to a "Forget password" box, which empties and disables it. It is
  emptied once save returns. SQLite has "Database file" with Browse (the dialog plugin) and "Read-only". The list
  shows an icon per kind and `user@host[:port]/db` (the port only when not 5432 or 3306) or the file's name.
- (DT3) Redis: Host, Port (hint 6379), User, Password (as DT2), a "TLS" box (on sends `Verify`, off `Default`) and
  Database (hint 0), refused before save unless a number from 0 to 9999. The list shows `app@cache.local:6380/2`
  (the port only when not 6379).
- Connect opens from New tab ("Connect…", key D) and the palette; `requestConnect()` (`src/lib/connect.ts`) sends
  the window event `request-connect`.

## A connection tab is the user's alone (DT1b)

- `src/lib/terminalCommands.ts`: `markConnectionPty(id)` when `useTerminal` starts a pane with a `connection`;
  `clearConnectionPty(id)` when that PTY ends (destroy, restart, exit); `isConnectionPty(id)`.
- `writePty(id, text, opts?: { userSend?: boolean })`. To a marked PTY without `userSend: true` it writes nothing,
  shows the "Not sent" toast with `CONNECTION_MESSAGE` ("This tab is signed in to another machine. Only what you type
  or send goes there.") and rejects with `ConnectionPaneError`. `sendToActiveTerminal` resolves `false`.
- Who may write: the terminal's own input (`writePtyInput`, from `wireInput`), and the user's own sends, which pass
  `{ userSend: true }` (App's Send Enter; the scratchpad's send, chain steps and Send Enter). Nothing else.
- `src/lib/ptyWriters.sites.json` lists every PTY writer under `src/` (outside tests) with `file`, `function` and
  `class`: `terminal input`, `user send` or `refused in a connection`. A static test fails on an unlisted writer, a
  stale entry, a user send without `userSend: true`, or any other site with it.
- No local folder: `getPtyCwd` gives null for a connection pane and never calls `get_pty_cwd`.
- No local file links: `registerFileLinks(term, getCwd, open, enabled)`, with `enabled()` false for a connection
  pane. URL links are unchanged.
- Closing types nothing: `PtyInstance.connection: bool` is set where `create_pty` takes a `connection`. For such a
  PTY, `pty.rs` `remove` ends the client by signal (SIGHUP to its process group, up to 1 s, then SIGKILL; on Windows,
  kill) and reaps it before the writer drops, so the writer's newline and end-of-file reach no one. A local terminal
  keeps today's close.
- As built: `NewPty.connection: bool` carries the flag to `create_pty_core`. Destroy and restart clear the mark once
  `kill_pty` has answered, so app writes stay refused until the PTY is gone. A client that exits before `create_pty`
  answers is never marked. The mark lives in the window's webview.
- (DT1c) A tab moved to its own window keeps `Pane.connection` (the detached URL carries the pane whole), and
  `createReattachedInstance(paneId, ptyId, setPtyId, connection?)` gives the reattached instance its `connection`
  and marks the PTY in that window before `reattach_pty` answers. All three guards hold there; its exit clears the
  mark; a failed reattach keeps it. The new window's store holds the pane before its Pane mounts, and its PTY is
  unmarked until then.

## Done with DT1

DT1's build updated two contracts in the same change:
- `terminal-open.md`, "Environment of a new terminal": a connection tab gets no vault variables.
- `restart-terminals.md`: Restart of a connection pane reconnects rather than giving a fresh shell.
