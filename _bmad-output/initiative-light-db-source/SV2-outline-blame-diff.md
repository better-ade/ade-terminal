# SV2: the source tab's outline, git blame and diff

Status: **Approved** (owner, 2026-11-29, with SV1). Risk: **medium** (runs git read-only). Depends on SV1.
Verification: the command in `docs/architecture.md`, "In force".

## Acceptance criteria (each named by its test)
1. **sv_outline**: an outline of the open file's symbols, from Monaco's symbol providers where the language has one
   (TypeScript, JavaScript, JSON, CSS, HTML), and a line saying "no outline for <language>" otherwise; a click goes
   to the symbol (vitest).
2. **sv_blame**: a blame toggle shows each line's commit, author and date beside it (`git blame --porcelain` through
   `git.rs`'s bounded `run`) and is off for a file outside git (Rust test on a temp repo + vitest).
3. **sv_diff**: a diff toggle shows the file against `HEAD` in Monaco's diff view, read-only (vitest).
4. **sv_git_read_only**: the only git subcommands the source tab runs are `blame`, `show`, `diff`, `ls-files` and
   `rev-parse` (a Rust test over the argument lists).
5. **sv_budget**: the startup JS stays within LW1's budget (`npm run perf:check`).
