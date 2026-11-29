# DB1: a read-only SQLite viewer

Status: **Approved** (owner, 2026-11-29: "add DB ... viewer"; chose "SQLite+Postgres, read-only").
Risk: **medium** (reads a local file the user opens; it can hold personal data but nothing leaves the machine and
nothing is written). Verification: the command in `docs/architecture.md`, "In force".

## The idea
A `.db`, `.sqlite` or `.sqlite3` file clicked in the file browser or the source tab opens in a DB tab: its tables
and views on the left, a table's rows (paged) or its schema on the right, and a query box for `SELECT`. The file is
opened read-only by SQLite itself, so nothing typed can change it.

## Acceptance criteria (each named by its test)
1. **db_open**: a SQLite file opens in a DB tab from the file browser and the source tab; a file that is not SQLite
   gets a clear message (vitest + Rust test).
2. **db_tables**: tables and views are listed with their row counts and columns (Rust test on a fixture DB).
3. **db_rows**: a table's rows show 200 at a time, with next and previous pages, `NULL` and blobs shown as such
   (vitest).
4. **db_schema**: a table's `CREATE` statement and indexes are shown (Rust test).
5. **db_query**: a `SELECT` (or `WITH ... SELECT`, `EXPLAIN`) returns at most 1,000 rows and stops after 10 s
   (Rust test).
6. **db_read_only**: the file is opened with `SQLITE_OPEN_READ_ONLY` and `PRAGMA query_only`; `INSERT`, `UPDATE`,
   `DELETE`, `DROP`, `ATTACH` and `PRAGMA` writes are refused before running (only statements SQLite reports as
   read-only run), and the file's bytes and mtime are unchanged after every test (Rust test).
7. **db_budget**: the DB tab is lazy-loaded and the startup JS stays within LW1's budget; the installer grows by at
   most the amount recorded in the PR for `rusqlite` (`npm run perf:check`).
