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
