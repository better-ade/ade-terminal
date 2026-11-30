# The Changes panel

Story CV1 (`_bmad-output/initiative-light-db-source/CV1-live-code-changes-panel.md`). The panel only reads:
nothing in it writes to the repository, the index or the working tree.

## IPC (`src-tauri/src/changes.rs`)

- `changes_status({ dir })` gives `Changes | null`. It is null when `dir` is not inside a git repository, and an error
  when `dir` is not a directory.
  - `Changes`: `{ root, name, branch, files: ChangedFile[] }`.
  - `ChangedFile`: `{ path, oldPath, status, added, removed, binary, mtimeMs }`.
    - Paths are relative to the repository.
    - `status` is `M`, `A` (added or untracked), `D` or `R`.
    - `mtimeMs` is null for a deleted file.
  - It compares the working tree with HEAD (`status --porcelain=v2` and `diff --numstat -M HEAD`). Untracked files
    are counted from disk.
- `changes_ignored({ root })` gives `string[]`: what git ignores, at most 2000 entries, relative to the repository.
  Folders end in `/`.
- `changes_diff({ root, path, oldPath, status })` gives `{ original, modified, binary, truncated, lines }`.
  - `original` is HEAD's side (empty for `A`). `modified` is the working tree's (empty for `D`).
  - Each side is cut at `DIFF_MAX_LINES` (5000), and `lines` is the longer side's count before the cut.
  - It rejects a path that is absolute or contains `..`.
- Git runs through `git::run`, so `--no-optional-locks` applies. The only subcommands are `status`, `diff`, `show`,
  `rev-parse` and `ls-files`; test `cv_git_read_only` enforces this list.

## Front end (`src/lib/changes.ts`)

- The watch is `watch_directory` on the root, with `withContent: false`. It leaves out `.git`, `node_modules` and the
  ignored list.
- `isWatchedChange` filters events the same way. Refreshes are throttled to one per `REFRESH_MS` (500).
- `CHANGES_VIEW_KEY` (`ade-changes-view`) stores `"inline"` or `"split"`.
- Unseen marks:
  - The first load of a repository is the baseline.
  - A file is marked when its `signature` differs from the one recorded when it was last opened or in sight.
- Opening the panel: the toolbar button, the palette entry, `⌘⇧C` (`SHORTCUTS.changes`), or the window event
  `toggle-changes`.
- `.cv-body` holds the diff, with story CV2's Trace pane under `.cv-diff` (`.ade/context/trace.md`).
