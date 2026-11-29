# SV1: a source tab: the tree, the file, search across files

Status: **Approved** (owner, 2026-11-29: "add ... Source Code Viewer"; chose "A full source tab").
Risk: **medium** (reads the project's files; writes nothing). Depends on the code viewer (0.22.0). Verification: the
command in `docs/architecture.md`, "In force".

## The idea
A tab of its own for reading a codebase: the project's file tree on the left, the file read-only in Monaco on the
right (the same `MonacoWrapper` and Rust bounded read the side panel uses), and a search across files. It opens from
the command palette ("Open source view") and the new-tab dialog, rooted at the active tab's project. It reuses the
side panel's rules: large files truncated, binary refused, both decided in Rust; `.gitignore` respected.

## Acceptance criteria (each named by its test)
1. **sv_open_tab**: "Open source view" in the palette and the new-tab dialog opens a source tab at the active
   project's root (vitest).
2. **sv_tree**: the tree lists the root lazily (one level at a time), hides what `.gitignore` ignores, and sorts
   folders first (Rust test on a temp repo + vitest).
3. **sv_open_file**: clicking a file shows it read-only, highlighted by its language; a large file is truncated and a
   binary file refused with the side panel's messages (vitest).
4. **sv_search**: a search across files (Rust, the `ignore` and `grep` crates, no bundled ripgrep) returns
   `path:line: text` hits, at most 1,000, cancelled when a new search starts; a hit opens the file at that line
   (Rust test + vitest).
5. **sv_follow**: the open file follows live edits, keeping the reader's place, like the side panel (vitest).
6. **sv_read_only**: no command the source tab calls can write (a Rust test over the commands it registers).
7. **sv_budget**: the source tab is lazy-loaded and the startup JS stays within LW1's budget (`npm run perf:check`).
