---
type: story
title: "DT3: Redis connections open redis-cli"
parent: ""
covers: []
after: ["DT2"]
assignee: ""
risk: high
hitl: false
---

# DT3: Redis connections open redis-cli

Status: **Approved**. The owner picked option A on the dev tools page on 2026-12-08 ("pick A"). The owner approved it
on 2026-12-08 ("yes build each story"), with every default below. It builds after DT2.

Risk: **high**. It hands a stored password to a program. Review: the build's thorough review plus one adversarial
pass, on the stronger model, with at most one fix round. Verification: the command in `docs/architecture.md`,
unchanged.

Defaults the coordinator applied:
- **The password.** It goes to `redis-cli` in `REDISCLI_AUTH` (read since redis-cli 6), never `-a`, which `ps` would
  show and redis-cli warns about. It lives in the keychain like DT2's passwords.
- **The user.** With a user, `--user <name>` is added and redis-cli sends `AUTH <user> <password>`. Without one, the
  password alone is sent.
- **TLS.** There are two choices: off, or `--tls`, which redis-cli verifies against the system's certificates. An
  unverified mode (`--insecure`) is not offered.
- **The database.** Its number goes in `-n`: a whole number from 0 to 9999. Empty means redis-cli's default, 0.
- **Not covered.** Unix sockets, cluster mode (`-c`), `redis://` URLs and Sentinel.
- **By hand after it merges.** The tests use a fake `redis-cli`. The owner checks once with a real Redis that
  `--user` plus `REDISCLI_AUTH` signs in.

## Today
After DT2, `Kind` is Ssh, Postgres, Mysql or Sqlite. `launch_with` sets a password variable only for Postgres
(`PGPASSWORD`) and MySQL (`MYSQL_PWD`). `src-tauri/src/devtools.rs` (DT2's `launch_with`)
```rust
        let var = match c.kind { Kind::Postgres => "PGPASSWORD", Kind::Mysql => "MYSQL_PWD", _ => "" };
```

## Change
**1. `src-tauri/src/devtools.rs`.** One more kind, its arguments, and its password variable.
```diff
-    pub kind: Kind,              // Ssh, Postgres, Mysql, Sqlite (DT3: Redis)
+    pub kind: Kind,              // Ssh, Postgres, Mysql, Sqlite, Redis
```
```diff
         Kind::Sqlite => {
             if c.readonly { a.push("-readonly".into()); }
             a.push(c.path.clone()); // absolute, so never read as an option
             return Ok(("sqlite3".into(), a));
         }
+        Kind::Redis => {
+            push(&mut a, "-h", &c.host);
+            if let Some(p) = c.port.filter(|p| *p != 6379) { a.extend(["-p".into(), p.to_string()]); }
+            push(&mut a, "--user", &c.user);
+            if c.tls != Tls::Default { a.push("--tls".into()); }
+            push(&mut a, "-n", &c.database); // check: digits only, 0 to 9999
+            return Ok(("redis-cli".into(), a));
+        }
         Kind::Ssh => {}
```
```diff
-        let var = match c.kind { Kind::Postgres => "PGPASSWORD", Kind::Mysql => "MYSQL_PWD", _ => "" };
+        let var = match c.kind {
+            Kind::Postgres => "PGPASSWORD", Kind::Mysql => "MYSQL_PWD", Kind::Redis => "REDISCLI_AUTH", _ => "",
+        };
```
`check`: for Redis, `database` is digits only, from 0 to 9999. Host and user follow DT1's rules.

**2. `src/components/ConnectDialog.tsx`.** Redis joins the kind choice.
- **Fields.** Host, port (6379 shown as a hint), user (optional), password (as in DT2), a TLS switch, and the database
  number.
- **The list.** It shows `app@cache.local:6380/2`.

## Acceptance criteria
Rust tests are in `src-tauri/src/devtools.rs`. Vitest tests are under `src/components/__tests__/`. Every test uses
`Memory` and a temp folder.

1. **`dt3_redis_argv`**
   - A full connection gives `redis-cli -h cache.local -p 6380 --user app --tls -n 2`.
   - Port 6379, an empty user and an empty database add nothing: `redis-cli -h cache.local`.
2. **`dt3_nothing_is_an_option`**
   - Save and `launch` refuse each of the following, naming the field:
     - a host of `-x`;
     - a user of `--eval`;
     - a database of `-1`, `abc`, `10000` or `2 --pipe`.
3. **`dt3_password_by_env_only`**
   - With a saved password, `launch_with` gives `REDISCLI_AUTH`, and no argument is `-a` or holds the password.
   - Run for real with `/bin/sh` and a fake `redis-cli` that prints its arguments and environment: the password is in
     the environment only.
4. **`dt3_same_store_rules`**
   - For a Redis connection:
     - `Set`, `Keep` and `Forget` act on the store as in DT2;
     - delete removes the entry;
     - an empty store with `hasPassword` gives the keychain message.
5. **`dt3_form`** (vitest)
   - The Redis kind shows only its fields.
   - The database box refuses a non-number before save.
   - The list shows `app@cache.local:6380/2`.

## Not in this story
- Unix sockets, cluster mode, Sentinel, `redis://` URLs and client certificates.
- A key browser or a monitor view (option B or C on the dev tools page, not picked).

## Verification
Run by the reviewer on 772e660 (2026-12-09). Each line ran alone from the worktree root, cargo with
`CARGO_NET_OFFLINE=true`, under `env -i` (PATH, HOME, TMPDIR, LANG, USER, LOGNAME, SHELL, TERM=dumb), one run each:

| Line | Exit | Output |
|---|---|---|
| `npx tsc --noEmit` | 0 | clean |
| `npm test` | 0 | Test Files 189 passed (189), Tests 1662 passed (1662), 45.00 s; ConnectDialog.test.tsx 22 tests, the 5 `dt3_form` tests included |
| `cd src-tauri && cargo test` | 0 | 586 passed, 0 failed, 3 ignored; the 4 `devtools::tests::dt3_` tests and `pty::dt1c_tests::dt3_outer_redis_password_reaches_no_connection` ok |
| `cd relay && cargo test` | 0 | 266 passed |
| `cd mobile && npx tsc --noEmit && npx jest` | 0 | 1 suite, 6 passed |
| `cd src-tauri && cargo check -p ade-hook` | 0 | Finished |
| `cd src-tauri && cargo test -p ade-hook` | 0 | 102 + 9 passed |
| `npm run perf:check` | 0 | startup JS: 880325 bytes (budget 942581) |

No log holds a test password (`pw-DT3-redis-v9`, `conn-pw-dt3`, `outer-redis-dt3`: 0 matches in all eight).

**Test check.** Each criterion maps to its named test. The reviewer's in-place mutations (27, each restored, tree
clean after) fail it:
- AC1 `dt3_redis_argv`: `-p 6379` passed; `--tls` dropped, only for Verify, or inverted; `--user` as `-u`; the
  default name taken from the database.
- AC2 `dt3_nothing_is_an_option`: the digit check dropped (`+1` passes `u32` parsing); the bound raised to 99999; the
  name rule in place of the number rule; the host or user rule off for Redis; the password read before the check.
- AC3 `dt3_password_by_env_only`: the password also given as `-a`, put in another variable, or not kept. Taking
  `REDISCLI_AUTH` out of `CONNECTION_PASSWORD_VARS` fails `dt3_outer_redis_password_reaches_no_connection`.
- AC4 `dt3_same_store_rules`: delete skipping the store; a store error holding the typed value; Keep forgetting; the
  store read with none saved.
- AC5 `dt3_form`: Redis not a database kind; the box on sending Require; the form's number rule removed or its digit
  test dropped; 6379 unknown to the list; the database hint not 0.

One mutation survives (minor): the box ticked only for `Verify`, so a hand-edited `Require` would show off. No form
test pins it.

**Review (high).** The build's thorough review, plus the reviewer's adversarial pass (opus). No material flaw.
- No `REDISCLI_AUTH` from ADE's own environment reaches any connection, and the saved one reaches no plain terminal.
- The password is never in argv, an error or a log.
- Every value follows its flag, and host, user and database refuse option-like input.
- Store rules are as in DT2.

For the owner, by hand with a real Redis:
- (a) `--user` plus `REDISCLI_AUTH` signs in.
- (b) TLS on against a server whose certificate is valid but for another name (its IP address, or a hosts-file
  alias). redis-cli's `--tls` checks the certificate chain against the system's CAs. As far as the reviewer recalls its
  source, it neither checks the host name nor sends SNI without `--sni`. This was not confirmed here (offline). If it
  connects, the box's "TLS, verifying the server" claims too much.
- (c) TLS off sends the password in the clear; redis-cli has no "prefer" mode.
