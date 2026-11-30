# CV3: search the Changes panel

Status: **Approved** (owner, 2026-11-30: "Make sure we have a search on the code changes panel"). The coordinator's
defaults are below; the owner can change any of them.
Risk: **medium** (read-only: one more git read; no writes, no new permission). Verification: the command in
`docs/architecture.md`, "In force".
Depends on: CV1 (the panel), and CV2 when it's on main (same files).

## The idea
A **search field** at the top of the Changes panel, under the header. Focus it with **⌘F** while the panel has focus,
or by clicking it. **Esc** clears it.
- **Files:** as you type, the file list keeps only the files whose path contains the text.
- **Changed lines:** the same text is also searched in the *changed* lines of every changed file: added lines,
  removed lines, and every line of an untracked file. Matches show under each file as rows:
  - the side, `+` or `−`;
  - the line number;
  - the line, with the match highlighted.
  A file that matches only by content stays in the list, with its count ("3 matches").
- **Click a match row** to open that file's diff, scrolled to the line, with the match highlighted. **↵ and ⇧↵** step
  through the matches in order.
- **Options:** **Aa** for match case (off by default) and **.\*** for a regular expression (off by default). A bad
  regular expression shows "invalid pattern" and searches nothing.
- Inside the open diff, Monaco's own find (⌘F with the diff focused) still works as before.
- **Live:** when the list refreshes (CV1's watcher), the search runs again on the new changes.

How it searches:
- One Rust command, `changes_search(root, query, case, regex)`. It runs `git diff HEAD --no-ext-diff -U0` through
  `git::run` (read-only, `--no-optional-locks`, time-limited), and reads untracked files with CV1's limits.
- It matches in Rust.
- It stops at 500 matches in total and says so. Binary files, and files over CV1's 5,000-line cut, are searched only by
  path.

## Acceptance criteria (each named by its test)
1. **cs_filter_paths** (vitest): typing filters the file list by path, case-insensitively. Clearing it, or pressing Esc,
   restores the full list.
2. **cs_search_changed_lines** (Rust, temp repo): a query finds matches in an added line, a removed line and an untracked
   file, each with its side and line number. An unchanged line that contains the text is **not** a match.
3. **cs_match_rows** (vitest): match rows show under their file with the count. Clicking one opens that file's diff at
   that line.
4. **cs_step_matches** (vitest): ↵ and ⇧↵ move through the matches in order and wrap around.
5. **cs_options** (Rust + vitest): match case and regular expression change the results. An invalid pattern shows
   "invalid pattern" and makes no git call.
6. **cs_read_only_and_limits** (Rust): the only git subcommands are `diff` and the existing reads, through `git::run`.
   It stops at 500 matches and marks the answer truncated. Binary files are matched by path only.
7. **cs_live** (vitest): a refresh from the watcher reruns the current search. Typing is debounced, so one search call
   runs per pause of 150 ms.
8. **cs_budget** (`npm run perf:check`): no new startup weight; the search lives in the lazy panel.

## Out of scope
Searching unchanged code (that is the source tab's job); replace; searching history (older commits).
