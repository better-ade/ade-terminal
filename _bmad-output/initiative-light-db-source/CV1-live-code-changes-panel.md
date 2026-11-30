# CV1: a live Changes panel on the right

Status: **Approved** (owner, 2026-11-30: "add a code change view on the right side - I want to know the code changes
and view them in real time so we need a list of code changes that I can click and see them").
Preview: approved by the owner 2026-11-30 ("please go"), the Changes-panel PDF pages 1 and 2.
Risk: **medium** (a new panel; git runs read-only through `git.rs`'s bounded `run`; it writes nothing, no new Tauri
permission). Verification: the command in `docs/architecture.md`, "In force".
Queued after: MV1 (same checkout). Related: SV2 (`sv_diff`). CV1's diff view is the one SV2 reuses, not a second one.

## The idea
A **Changes** panel on the right side, opened from a toolbar button and a shortcut, like the preview panel. It
shows the code changes in the active pane's git repo (found from the pane's working directory) as they happen, while
an agent works:
- A list of changed files, newest change first: path, status (**M** modified, **A** added/untracked, **D** deleted,
  **R** renamed) and `+added −removed` line counts. A header shows the repo name, the branch and the totals.
- The list updates live. The existing `watcher.rs` (notify) watches the repo; a change refreshes the list, debounced
  to at most one git run every 500 ms. `.git/` internals, `node_modules/` and git-ignored files don't trigger it.
- Click a file to see its diff against `HEAD` in Monaco's read-only diff editor, inline or side by side (a toggle,
  remembered). For an untracked file, the left side is empty. The open diff refreshes when that file changes again,
  and keeps its scroll position.
- A file that changed since you last looked is marked (a dot) until you open it.
- Outside a git repo, the panel says "Not a git repository" and runs nothing. Binary files show "binary file
  changed". A diff over 5,000 lines shows its first 5,000 lines and says so.
- It follows the active pane: switch to a tab in another repo and the panel shows that repo.

## Acceptance criteria (each named by its test)
1. **cv_status_list** (Rust, temp repo): a modified, an untracked, a deleted and a renamed file come back with the
   right status and line counts, from `git status --porcelain=v2 -z` and `git diff --numstat -z HEAD`.
2. **cv_git_read_only** (Rust): the only git subcommands CV1 runs are `status`, `diff`, `show`, `rev-parse` and
   `ls-files`, each through `run` with `--no-optional-locks`.
3. **cv_live_refresh** (vitest): a watcher event for the repo refreshes the list; a burst of events gives one refresh
   per 500 ms; `.git/` and ignored paths don't trigger one.
4. **cv_click_shows_diff** (vitest): clicking a row opens the read-only diff of that file against `HEAD`, with an empty
   left side for an untracked file and the side-by-side toggle remembered.
5. **cv_unseen_marker** (vitest): a file changed again after it was opened gets the marker back; opening it clears it.
6. **cv_follows_active_pane** (vitest): changing the active pane to another repo's folder switches the list and the
   watch; the old watch is removed (`unwatch_directory`).
7. **cv_not_a_repo** (vitest + Rust): a folder outside git shows "Not a git repository" and starts no watch.
8. **cv_large_and_binary** (Rust or vitest): a binary change shows "binary file changed"; a diff over 5,000 lines is
   cut at 5,000 with a notice.
9. **cv_budget** (`npm run perf:check`): the panel and Monaco's diff editor are lazy and stay out of the startup graph.

## Out of scope
Staging, committing, reverting or editing from the panel; diffs against anything but `HEAD` (a branch or a commit);
history; repos other than the active pane's.
