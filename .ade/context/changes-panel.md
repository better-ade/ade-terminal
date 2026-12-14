# The Changes panel

Story CV1 (`_bmad-output/initiative-light-db-source/CV1-live-code-changes-panel.md`). The panel only reads:
nothing in it writes to the repository, the index or the working tree.

## IPC (`src-tauri/src/changes.rs`)

- `changes_status({ dir })` gives `Changes | null`. It is null when `dir` is not inside a git repository, and an error
  when `dir` is not a directory.
  - `Changes`: `{ root, name, branch, files: ChangedFile[] }`.
  - `ChangedFile`: `{ path, oldPath, status, added, removed, binary, mtimeMs, createdMs }`.
    - Paths are relative to the repository.
    - `status` is `M`, `A` (added or untracked), `D` or `R`.
    - `mtimeMs` is null for a deleted file.
    - `createdMs` (story RC1) is the working-tree file's birth time (`symlink_metadata().created()`): null for a deleted
      file and where the filesystem gives none. The Code trail's Recent view sorts by it (`code-trail.md`).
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

## Search (story CV3, `src-tauri/src/changes_search.rs`)

- `changes_search({ root, query, case, regex })` gives `{ matches: SearchMatch[], truncated }`.
  - `SearchMatch`: `{ path, side, line, text, ranges, column, endColumn }`.
    - `side` is `+` (an added line, numbered in the working tree) or `-` (a removed line, numbered in HEAD).
    - `text` is the line, cut at 300 chars. `ranges` are the matches in it, as UTF-16 `[start, end)`.
    - `column`/`endColumn` are the first match in the whole line, as 1-based UTF-16 columns (Monaco's).
  - A match is a line, not each hit in it. Empty matches don't count.
  - It searches only changed lines: the `+` and `-` lines of `git diff HEAD -U0 -M --no-color --no-ext-diff
    --no-textconv --submodule=short --src-prefix=a/ --dst-prefix=b/`, and every line of the untracked files
    (`ls-files --others --exclude-standard`, regular files only, read with CV1's 8 MB limit).
    - With no commit yet, every file in the index (`ls-files --cached`) counts as untracked.
  - Binary files, and files whose working-tree or HEAD side is over `DIFF_MAX_LINES`, are searched by path only.
  - At most `SEARCH_MAX_MATCHES` (500) matches; `truncated` means there were more.
  - Diff header paths: git ends a bare path that has a space with a tab, which is dropped. Quoted paths are
    unescaped.
  - `case` false is case-insensitive. `regex` false is a literal.
    - Patterns use the Rust `regex` engine (through `grep::regex`), which is linear time.
    - The compiled pattern is limited to 1 MB, and the query to 1000 chars.
  - An invalid pattern is an error starting with `invalid pattern`, and no git runs for it. An empty query gives
    no matches and runs no git.
  - The query is never a git argument. The subcommands are `diff`, `ls-files` and `rev-parse`, through `git::run`;
    test `cs_read_only_and_limits` enforces this.
- Front end: the panel's search field (⌘F with the panel focused, `SHORTCUTS.find`; Esc clears it).
  - Paths are filtered as you type, with `pathMatches` and the same options.
  - `changes_search` runs once per `SEARCH_DEBOUNCE_MS` (150) pause, and again on every list refresh.
  - A pattern that JavaScript's `RegExp` rejects shows "invalid pattern" without a call.
  - A match opens the diff with a `DiffReveal` (`{ side, line, column, endColumn, seq }`).
    - `revealTarget` maps an inline removed line to the modified line its change starts at.

## Front end (`src/lib/changes.ts`)

- The watch is `watch_directory` on the root, with `withContent: false`. It leaves out `.git`, `node_modules` and the
  ignored list.
- `isWatchedChange` filters events the same way. Refreshes are throttled to one per `REFRESH_MS` (500).
- `CHANGES_VIEW_KEY` (`ade-changes-view`) stores `"inline"` or `"split"`.
- `CHANGES_SPLIT_KEY` (`ade-changes-list-split`, story CV6) stores the file list's share of the space it splits with
  the diff, a number in (0, 1); anything else reads as `LIST_SPLIT_DEFAULT` (0.4). The divider (`.cv-split-divider`,
  `role="separator"`) shows only while a file is selected; the list stays at least `LIST_MIN_PX` (96) and the diff at
  least `DIFF_MIN_PX` (160), the diff's minimum winning (`clampListPx`).
- Unseen marks:
  - The first load of a repository is the baseline.
  - A file is marked when its `signature` differs from the one recorded when it was last opened or in sight.
- Opening the panel: the toolbar button, the palette entry, `⌘⇧C` (`SHORTCUTS.changes`), or the window event
  `toggle-changes`. Its open flag lives in `useRightPanelStore` (`src/lib/rightPanel.ts`, story CT7, ADR 0033):
  opening it closes Preview and Artifact and hides the Code trail panel (its `trailPanel` is not written).
- The header's "Code trail" button (`requestCodeTrail()`) **toggles** the active terminal tab's docked trail
  (`toggleCodeTrail()`); with the trail shown, Changes is closed first, so the trail replaces it.
- `.cv-body` holds the diff, with story CV2's Trace pane under `.cv-diff` (`.ade/context/trace.md`).

## This session (story CV7, `ChangesPanel.tsx`, `useTabLedgers.ts`)

- **Scope**: `ChangesScope = "session" | "repo"` in `src/lib/changes.ts`. `changesScope(tabId)` (default `"session"`)
  and `setChangesScope(tabId, scope)` keep the choice **per tab, in memory only** (not saved across restarts).
- **The switch** (`role="group"`, `aria-label="Scope"`): buttons "This session" / "Whole repo" with `aria-pressed`.
  Shown only when the active tab's ledger has `sessions > 0` and no `error`; otherwise the panel is Whole repo.
- **Whole repo** is the CV1 view, unchanged: the active pane's `cwd` repository and its watch.
- **This session**: the active tab's ledger (`.ade/context/session-ledger.md`) gives repositories and paths. Each
  ledger repository is read with `changes_status({dir: root})` and watched with `watchRepo`; a row is listed only when
  the path is in the ledger **and** has a diff against HEAD. Rows sit under a header `li.cv-group` per repository
  (`role="heading"`, `aria-level=3`: the repository name; then its branch). A repository is first read as the baseline
  for the unseen dot.
- **Keys**: a listed file is `root + "\0" + path`; selection, unseen marks, the open diff and search matches use it,
  so `changes_diff` and Trace are called with the file's own root.
- **Search** (CV3) calls `changes_search` once per listed repository and keeps matches of listed files only.
- **Ledgers**: `useTabLedgers()` keeps one `session_ledger_watch` per terminal tab that has a `trailFolder` and at
  least one pty (active tab first, at most `LEDGER_TABS_MAX` = 16), after `trail_open({tabId, dir, added})`, which the
  watch requires. All stop when the panel unmounts. The docked trail is never mounted at the same time (ADR 0033), so
  the two never hold one tab's watch at once.
- **"also edited by <tab name>"** (`.cv-also`, in the row's button): another tab's ledger (`sessions > 0`, no error)
  holds the same root and path. This session only. Tab names are `tabLabel(tab, trailFolder)`. Sessions within one tab
  are merged by CT9, so two sessions in the same tab never mark each other.
- **No session**: ledger `sessions === 0` shows CT9's line "Turn on Agent status to see only this session's edits" with
  `AgentStatusToggle`; a ledger `error` shows "Can't list this session's edits: <error>". A tab with no `trailFolder`
  or no pty asks for no ledger and shows neither.

## The popup (`src/components/ui/PopupDialog.tsx`, built by story CT8 for CV5 to reuse)

A modal over the window, portalled to `document.body` (a container query, as on the docked trail's `.ct-panel`, would
otherwise contain its fixed backdrop). Built on `Overlay` (`role="dialog"`, `aria-modal="true"`, labelled by the
title, focus moved in and trapped, backdrop click closes); Esc goes through `useEscapeToClose` (capture, topmost only),
not Overlay's own.

```ts
interface PopupDialogProps {
  title: ReactNode;                      // header title and the dialog's accessible name
  onClose: () => void;                   // Close (aria-label "Close"), backdrop click, Esc
  actions?: ReactNode;                   // extra header controls, before Maximize and Close
  defaultMaximized?: boolean;            // start full-window (CV5: read `ade-changes-popup-max` here)
  onMaximizedChange?: (max: boolean) => void; // each toggle (CV5: write `ade-changes-popup-max` here)
  children: ReactNode;                   // the body, a flex column that fills the rest
}
```

- Size: `.ui-popup`, about 90% of the window, centred; `.ui-popup--max` (on the backdrop) fills it.
- **Maximize** (aria-label "Maximize", `aria-pressed`) and `SHORTCUTS.zoomPane` (⌘⇧↵, Ctrl+Alt+Shift+Enter off macOS)
  pressed inside toggle it; the key is stopped there, so the app's pane zoom never sees it. Its title shows
  `shortcutLabel("zoomPane")`.
- Returning focus to what opened it is the caller's: Overlay restores the element focused before, and the caller moves
  it on (CT8 focuses the trail's file row after the popup has closed).
