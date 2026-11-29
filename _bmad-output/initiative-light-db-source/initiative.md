# Initiative: a light terminal, with a DB viewer and a source tab

Owner's words (2026-11-29): "ade-terminal - make it light weight. Also add DB and Source Code Viewer." Asked how far,
the owner chose: **finish ST1 + a measured speed pass**; **SQLite and Postgres, read-only**; **a full source tab**.

## Order (one PR each)
1. **ST1 slice 2**: no method layer (already approved, `initiative-standalone-terminal/ST1-standalone-terminal.md`).
2. **ST1 slice 3**: the words (already approved, same file).
3. **LW1**: the speed pass, with a budget the later stories must stay inside.
4. **SV1**: the source tab (tree, file, search across files).
5. **SV2**: the source tab's outline, git blame and diff.
6. **DB1**: the SQLite viewer, read-only.
7. **DB2**: Postgres in the DB viewer, read-only, its URL from the vault (high risk).

LW1 comes before the new features so they are measured against the lighter app, not the heavy one; its budget
(`docs/perf-budget.json`) is the shared contract the later stories keep (`.ade/context/perf-budget.md`).

## Out of scope
Writing to a database; MySQL; editing in the source tab (a file tab still edits); removing any panel not named in ST1.
