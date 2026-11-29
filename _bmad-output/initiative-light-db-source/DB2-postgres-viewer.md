# DB2: Postgres in the DB viewer, read-only, its URL from the vault

Status: **Approved** (owner, 2026-11-29: chose "SQLite+Postgres, read-only").
Risk: **high** (it uses a secret from the vault and connects to a database that may be production): the build's
thorough review plus one adversarial pass, on the stronger model; at most one fix round. Depends on DB1.
Verification: the command in `docs/architecture.md`, "In force".

## The idea
"Connect to Postgres" in the DB tab picks a vault entry that holds a `postgres://` URL. The app reads it in Rust, so
the URL and password never reach the webview, the logs or the tab's saved state. Every session is read-only on the
server's side, so a query cannot change data even if the check in the app were wrong.

## Acceptance criteria (each named by its test)
1. **pg_from_vault**: the connect list shows vault entry names only; the chosen entry's value is read in Rust and
   never returned to the webview, logged, or saved in tab state (Rust test + vitest over the IPC payloads).
2. **pg_read_only_server**: each session runs `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY` and
   `SET statement_timeout = '10s'`, and every query runs in a `READ ONLY` transaction; an `INSERT` against a test
   server fails with Postgres's read-only error (Rust test against a disposable Postgres; skipped when none is
   reachable, and CI provides one).
3. **pg_tables**: schemas, tables and views listed, with columns (Rust test).
4. **pg_rows_query**: rows paged 200 at a time; a query returns at most 1,000 rows (Rust test).
5. **pg_tls**: `sslmode` from the URL is honoured, `require` by default when the host is not local (Rust test).
6. **pg_errors_clean**: a failed connection's message names the host and database but never the password or the
   whole URL (Rust test).
7. **pg_budget**: the installer growth for the Postgres client is recorded and the startup JS stays within LW1's
   budget (`npm run perf:check`).
