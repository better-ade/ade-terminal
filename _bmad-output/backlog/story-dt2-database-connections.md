---
type: story
title: "DT2: database connections open psql, mysql or sqlite3"
parent: ""
covers: []
after: ["DT1"]
assignee: ""
risk: high
hitl: false
---

# DT2: database connections open psql, mysql or sqlite3

Status: **Approved**. The owner picked option A on the dev tools page on 2026-12-08 ("pick A"). The owner approved it on 2026-12-08 ("yes build each story"), with every default below. It builds after DT1.

Risk: **high**. It stores database passwords and hands them to a program. Review: the build's thorough review plus
one adversarial pass, on the stronger model, with at most one fix round. Verification: the command in
`docs/architecture.md`, unchanged.

Defaults the coordinator applied:
- **Where a password lives.** In the OS keychain, under its own service, `com.betterterminal.devtools`, with the
  connection's id as the account. It never goes in the vault: the vault's secrets reach every terminal, and these must
  reach only their own program.
- **Who gets the password.** Only the connection's own process, through the variable that program reads:
  - `PGPASSWORD` for psql;
  - `MYSQL_PWD` for mysql. MySQL 8 calls this deprecated but still reads it. A client that no longer reads it asks
    for the password in the tab.

  Never on the command line, where `ps` would show it, and never written to a file. Anything that program starts
  itself (psql's `\!`, for one) inherits it, as it would from a shell.
- **No path back to the UI.** No command returns a password. The list says only `hasPassword`. To change one, type a
  new one; a blank field keeps the saved one; "Forget password" removes it.
- **When the keychain can't be read** (locked, or the entry gone), the tab doesn't start. It says why:
  `The saved password for "<name>" could not be read from the keychain.` A connection with no saved password starts,
  and the program asks for one.
- **TLS.** There are three choices: the program's own default, require, and require-and-verify.
  - For psql, `PGSSLMODE` is `require` or `verify-full`.
  - For mysql, `--ssl-mode=REQUIRED` or `VERIFY_IDENTITY`. MariaDB's `mysql` has no `--ssl-mode` and will say so;
    with "default" it works as it is.
- **SQLite.** The path must be absolute and the file must exist. A typo should not quietly make a new, empty database.
  There is a "Read-only" switch.
- **Through an SSH tunnel.** Save an SSH session with a forward (DT1), then a database at `127.0.0.1`. A built-in
  tunnel is not in this story.

## Today
After DT1, a saved connection is SSH only: `Conn` has `host`, `port`, `user`, `jump`, `forwards` and `identity`, and
`launch` returns no variables. Nothing stores a password.

The keychain is used only by the vault, whose every secret goes to every terminal. `src-tauri/src/vault.rs:1-5` and
`:13`
```rust
//! Secrets vault: values live in the OS keychain (macOS Keychain, Windows
//! Credential Manager, Linux Secret Service). Only the names are kept on disk,
//! in app data outside the synced state, so a value is never written to a file
//! or synced. New terminals get every secret as an environment variable, which
//! is how MCP servers configured with `${NAME}` receive them.
...
const SERVICE: &str = "com.betterterminal.vault";
```
`src-tauri/src/vault.rs:179-185`
```rust
/// Every stored secret, for a new terminal's environment. Secrets that can't
/// be read (keychain locked or missing) are skipped, and read again for the
/// next terminal: only a complete read is cached.
pub fn env_for_terminals(app: &AppHandle) -> HashMap<String, String> {
    let mut guard = cache().lock().unwrap();
    if let Some(map) = guard.as_ref() {
        return map.clone();
```
The `keyring` crate is already a dependency (`src-tauri/Cargo.toml:51`). No new crate is needed.

## Change
**1. `src-tauri/src/devtools.rs` (from DT1).** New kinds and fields; no secret in the struct.
```diff
 pub struct Conn {
     pub id: String,
     pub name: String,
-    pub kind: Kind,              // Ssh (DT2: Postgres, Mysql, Sqlite; DT3: Redis)
+    pub kind: Kind,              // Ssh, Postgres, Mysql, Sqlite (DT3: Redis)
     pub host: String,
     #[serde(default)] pub port: Option<u16>,
     #[serde(default)] pub user: String,
     #[serde(default)] pub jump: String,
     #[serde(default)] pub forwards: Vec<String>,
     #[serde(default)] pub identity: String,
+    #[serde(default)] pub database: String,     // psql -d, mysql -D
+    #[serde(default)] pub tls: Tls,             // Default, Require, Verify
+    #[serde(default)] pub path: String,         // sqlite3: an absolute path to a file that exists
+    #[serde(default)] pub readonly: bool,       // sqlite3 -readonly
+    #[serde(default)] pub has_password: bool,   // a flag only; the value is in the keychain
 }
```
```diff
 pub fn argv(c: &Conn) -> Result<(String, Vec<String>), String> {
     check(c)?;
-    let mut a = vec![];
+    let mut a: Vec<String> = vec![];
+    match c.kind {
+        Kind::Postgres => {
+            push(&mut a, "-h", &c.host); push_port(&mut a, "-p", c.port);
+            push(&mut a, "-U", &c.user); push(&mut a, "-d", &c.database);
+            return Ok(("psql".into(), a));
+        }
+        Kind::Mysql => {
+            push(&mut a, "-h", &c.host); push_port(&mut a, "-P", c.port);
+            push(&mut a, "-u", &c.user);
+            match c.tls { Tls::Require => a.push("--ssl-mode=REQUIRED".into()),
+                          Tls::Verify => a.push("--ssl-mode=VERIFY_IDENTITY".into()), Tls::Default => {} }
+            push(&mut a, "-D", &c.database);
+            return Ok(("mysql".into(), a));
+        }
+        Kind::Sqlite => {
+            if c.readonly { a.push("-readonly".into()); }
+            a.push(c.path.clone()); // absolute, so never read as an option
+            return Ok(("sqlite3".into(), a));
+        }
+        Kind::Ssh => {}
+    }
     if let Some(p) = c.port.filter(|p| *p != 22) { a.extend(["-p".into(), p.to_string()]); }
```
`check` gains the new fields:
- **Database names** keep to `[A-Za-z0-9._$-]` and must not start with `-`. So `host=…` and `postgresql://…`, which
  psql would read as a whole connection string, are refused.
- **The SQLite path** must be absolute, hold no control character, and be an existing file.

`push` adds a flag only when its value isn't empty.

**2. `src-tauri/src/devtools.rs`.** The password store, behind a trait so tests never reach the keychain.
```rust
const SERVICE: &str = "com.betterterminal.devtools";

/// Where connection passwords live. The app uses `Keychain`; tests use
/// `Memory`, never the real keychain.
pub trait SecretStore: Send + Sync {
    fn get(&self, id: &str) -> Result<Option<String>, String>; // Ok(None): no entry
    fn set(&self, id: &str, value: &str) -> Result<(), String>;
    fn delete(&self, id: &str) -> Result<(), String>;          // no entry is Ok
}
pub struct Keychain; // keyring::Entry::new(SERVICE, id)
#[cfg(test)] #[derive(Default)] pub struct Memory(pub Mutex<HashMap<String, String>>);

/// What a password change asks for. A blank field is Keep.
#[derive(Deserialize)] #[serde(tag = "op", rename_all = "camelCase")]
pub enum Password { Keep, Set { value: String }, Forget }
```
```diff
-#[tauri::command(async)] pub fn devtools_save(app: AppHandle, conn: Conn) -> Result<Conn, String> { /* check, then write */ }
+#[tauri::command(async)]
+pub fn devtools_save(app: AppHandle, conn: Conn, password: Password) -> Result<Conn, String> {
+    save_with(&app_dir(&app)?, &Keychain, conn, password)
+}
+/// Set or forget the keychain entry first, then write `has_password` to the
+/// file. If the keychain fails, the file is not changed and the error says so.
+pub(crate) fn save_with(dir: &Path, store: &dyn SecretStore, conn: Conn, password: Password) -> Result<Conn, String> { /* … */ }
```
```diff
-#[tauri::command(async)] pub fn devtools_delete(app: AppHandle, id: String) -> Result<(), String> { /* … */ }
+/// Remove the keychain entry, then the connection. If the keychain refuses, the
+/// connection stays and the error says so, so no password is left behind unseen.
+#[tauri::command(async)] pub fn devtools_delete(app: AppHandle, id: String) -> Result<(), String> { /* … */ }
```

**3. `src-tauri/src/devtools.rs`, `launch`.** Only the connection's own program gets the password.
```diff
 pub fn launch(app: &AppHandle, id: &str) -> Result<((String, Vec<String>), Vec<(String, String)>), String> {
-    /* DT1: the program, and no variables */
+    launch_with(&app_dir(app)?, &Keychain, &user_shell(), id)
+}
+pub(crate) fn launch_with(dir: &Path, store: &dyn SecretStore, shell: &str, id: &str)
+    -> Result<((String, Vec<String>), Vec<(String, String)>), String> {
+    let c = find(dir, id)?;
+    let mut env = vec![];
+    if c.kind == Kind::Postgres {
+        match c.tls { Tls::Require => env.push(("PGSSLMODE".into(), "require".into())),
+                      Tls::Verify => env.push(("PGSSLMODE".into(), "verify-full".into())), Tls::Default => {} }
+    }
+    if c.has_password {
+        let var = match c.kind { Kind::Postgres => "PGPASSWORD", Kind::Mysql => "MYSQL_PWD", _ => "" };
+        if !var.is_empty() {
+            let pw = store.get(&c.id).ok().flatten().ok_or_else(|| format!(
+                "The saved password for \"{}\" could not be read from the keychain.", c.name))?;
+            env.push((var.into(), pw));
+        }
+    }
+    Ok((through_login_shell(shell, argv(&c)?), env))
 }
```
`create_pty` from DT1 already puts `launch`'s variables where the vault's would go, for that one process only.

**4. `src/components/ConnectDialog.tsx` (from DT1).**
- **Kind.** The form opens with a choice of SSH, PostgreSQL, MySQL or SQLite, and shows only that kind's fields.
- **Password.** PostgreSQL and MySQL get a password field: `type="password"`, `autoComplete="off"`, never filled in.
  - With a saved password, it says "Saved; type to replace", next to a "Forget password" box.
  - Save sends `{ op: "set", value }`, `{ op: "forget" }` or `{ op: "keep" }`. The field is cleared once save
    returns.
- **SQLite.** It gets a file path, with a Browse button (the dialog plugin, already a dependency), and Read-only.
- **The list.** It shows each kind's icon and `user@host/db`, or the file name.

## Acceptance criteria
Rust tests are in `src-tauri/src/devtools.rs`. Vitest tests are under `src/components/__tests__/`. Every test uses
`Memory` and a temp folder; none reaches the real keychain or app data.

1. **`dt2_postgres_argv`**
   - A full connection gives `psql -h db.local -p 5433 -U app -d orders`.
   - Empty fields add no flag.
   - TLS Require and Verify give `PGSSLMODE=require` and `verify-full`.
2. **`dt2_mysql_argv`**
   - A full connection gives `mysql -h db.local -P 3307 -u app --ssl-mode=REQUIRED -D orders`.
   - Verify gives `VERIFY_IDENTITY`.
   - Default adds no TLS flag.
3. **`dt2_sqlite_argv`**
   - `/data/app.db` read-only gives `sqlite3 -readonly /data/app.db`.
   - A relative path is refused.
   - A path to a missing file is refused, and the message names the path.
4. **`dt2_nothing_is_an_option`**
   - Save refuses each of the following, naming the field:
     - a database of `-c`, `host=evil`, `postgresql://x` or `a b`;
     - a user of `-o`;
     - a SQLite path holding a newline.
   - `launch` refuses each of them too when the file was edited by hand.
5. **`dt2_password_in_keychain_only`**
   - Saving with `Set` puts the value in the store under the connection's id. `devtools.json` holds
     `hasPassword: true` and no byte of the value.
   - `Keep` leaves the store as it was; `Forget` empties it and sets `hasPassword: false`.
   - A failing store leaves the file unchanged and returns its error.
6. **`dt2_password_only_to_its_program`**
   - `launch_with` gives `PGPASSWORD` for Postgres and `MYSQL_PWD` for MySQL, and no password variable for SSH or
     SQLite.
   - Run for real with `/bin/sh` and a fake `psql` that prints its arguments and environment: the password is in the
     environment and in no argument.
   - A plain terminal started next to it, through `create_pty_core` with the test's vault, has no `PGPASSWORD`.
7. **`dt2_unreadable_password_says_so`**
   - With `hasPassword` set and an empty store, `launch_with` fails with `The saved password for "orders" could not
     be read from the keychain.`
   - With `hasPassword` false, it starts with no password variable.
8. **`dt2_password_never_returned`**
   - `devtools_list`'s JSON has no password field and no stored value.
   - The app's command list (lib.rs's handler test) has no command that reads a connection password.
9. **`dt2_delete_and_vault_apart`**
   - Delete removes the store entry, then the connection. A store that refuses keeps the connection and returns the
     error.
   - Saving a password changes neither `vault-index.json` nor `vault::env_for_terminals`'s result.
   - The service is `com.betterterminal.devtools`, not the vault's.
10. **`dt2_form_password`** (vitest)
    - Each kind shows only its own fields.
    - The password input is `type="password"`, starts empty even with `hasPassword`, and is empty again after save.
    - Save sends `keep` for a blank field, `set` with the typed value, and `forget` when the box is ticked.
    - The list shows `app@db.local/orders` for Postgres.

## Not in this story
- Redis (DT3).
- A built-in SSH tunnel for a database (use a DT1 session with a forward).
- Connection strings and URLs, client certificates, `.pgpass` or `~/.my.cnf` editing.
- A query editor or result grid (option C on the dev tools page, not picked).
- Moving passwords between machines; the keychain entry stays on this computer.

## Verification
Run by the reviewer on 1604080 (2026-12-09), each line alone from the worktree root, cargo with
`CARGO_NET_OFFLINE=true`, under `env -i` with only PATH, HOME, TMPDIR, LANG, USER, LOGNAME, SHELL and TERM=dumb. One
run each; nothing needed a rerun.

| # | Line | Exit | Output |
|---|---|---|---|
| 1 | `npx tsc --noEmit` | 0 | no output |
| 2 | `npm test` | 0 | `Test Files  188 passed (188)`, `Tests  1653 passed (1653)`, 41.95 s; `ConnectDialog.test.tsx (17 tests)` |
| 3 | `cd src-tauri && cargo test` | 0 | `test result: ok. 581 passed; 0 failed; 3 ignored`, the 11 `dt2_` tests included |
| 4 | `cd relay && cargo test` | 0 | 266 passed, 0 failed, over 15 test binaries |
| 5 | `cd mobile && npx tsc --noEmit && npx jest` | 0 | `Tests: 6 passed, 6 total` |
| 6 | `cd src-tauri && cargo check -p ade-hook` | 0 | `Finished dev profile` |
| 7 | `cd src-tauri && cargo test -p ade-hook` | 0 | `102 passed` and `9 passed`, 0 failed |
| 8 | `npm run perf:check` | 0 | `startup JS: 880325 bytes (budget 942581)` |

Review for high risk: the build's thorough review, one adversarial pass (opus, with `security-reviewer`), and one fix
round.
- First pass, on 12875c3. The gate was green and there was no material flaw. Of 18 mutations, 13 failed a `dt2_`
  test. Four were not caught: an error holding the typed password, no rollback after a failed write, a NUL password
  accepted, and the form sending a typed password after a switch to SSH. A fifth (Forget losing to a typed value)
  can't happen in the form. Findings: a `PGPASSWORD` or `MYSQL_PWD` in ADE's own environment reached a connection with
  no saved password; AC6's plain-terminal check went red when the developer's shell had a `PGPASSWORD`.
- Fix round, 520a3ed and 1604080:
  - `create_pty_core` removes `PGPASSWORD` and `MYSQL_PWD` for every connection (`pty::CONNECTION_PASSWORD_VARS`),
    then sets the connection's own variables.
  - AC6's plain-terminal check now asserts only that the connection's password is absent.
  - New tests: no error holds the typed password; a NUL password is refused;
    `dt2_failed_write_takes_a_new_password_out`; and the form sends `keep` after a switch to SSH or SQLite.
  - ADR 0049 (Proposed) settles the keychain name for later and changes no DT2 code. The owner's MySQL decision
    (no `-p`) is in `saved-connections.md`.
- Fix round, re-checked by the reviewer with in-place mutations, each restored. Each of these fails a `dt2_` test:
  the fix taken out; the fix moved after the connection's variables; the fix applied to plain terminals; only
  `PGPASSWORD` removed; the password leaked into ADE's own environment; and the four gaps above. All 11 `dt2_` tests
  pass with a fake outer `PGPASSWORD` and `MYSQL_PWD`. The failed-write test leaves its temp folder at 0o700, even
  when its assert fails.
- Follow-ups, not blocking:
  - The login profile (`-l`) sees the password variables and can change them (by design, ADR 0048).
  - Someone who edits `devtools.json` by hand can point a connection at another host, and it keeps its password.
  - Replacing a saved password, then failing to write the file, leaves the new password in the keychain.
  - A keychain prompt holds the save lock, which blocks only other saves and deletes.
  - The failed-write test passes without checking anything when run as root.
