# Code trail: the `codetrail` tab, `trail_*` commands and the marks shape

Built in story CT1 (`_bmad-output/initiative-light-db-source/CT1-code-trail-tab.md`). A read-only tab: a folder's
repositories (its own and those its ACCESS.md names) with their changed files, and one file of them whole with its
changes against `HEAD` marked. CT2 to CT4 build on it.

## The tab

- `Tab.type === "codetrail"`, with `trailFolder`: the **active pane's cwd**, resolved by `canonical_dir` (not
  `project_root`, so a hub sub-folder's own ACCESS.md is read). Named `Trail: <last folder name>`.
- One tab per canonical folder: `useTabStore.getState().addCodeTrailTab(folder)` focuses an existing one.
- Saved and restored with the session (`SavedTab.trailFolder`; a saved `codetrail` tab without it is dropped).
- Entry points ask with `requestCodeTrail()` (`src/lib/codeTrailOpen.ts`, static and tiny): the palette's "Open Code
  trail" and the Changes panel header's "Code trail" button. App answers `OPEN_CODE_TRAIL_EVENT` by importing
  `src/lib/codeTrail.ts` and calling `openCodeTrail(activeCwd)`.
- Closing the tab calls `trail_close({ tabId })` (tabStore, lazily importing `codeTrail.ts`).
- Lazy: `src/components/codetrail/` and `src/lib/codeTrail.ts` are in `docs/perf-budget.json` `mustBeLazy`.

## The root registry (backend, `src-tauri/src/code_trail.rs`)

`TrailRegistry` (managed state): tab id -> the canonical roots that tab may read. The webview never supplies a list.

| Command | Args (JS) | Returns |
|---|---|---|
| `canonical_dir` | `{ dir }` | the folder resolved (`fs::canonicalize`); `Err` if missing or not a folder |
| `trail_open` | `{ tabId, dir }` | `RelatedRepos` (`src/lib/relatedRepos.ts`, SV3's rules); registers `own` + `repos` roots for `tabId`, replacing any earlier list. `skipped` and `overflow` are not registered. Refused (error "Not opened: ...", nothing registered) when home is unknown (`env_home()` None), or `dir` is `~`, holds `~` (`/`, home's parent), or is in a `~/.claude*` folder; an `own` or linked root that is any of these comes back `null` / unlisted, unregistered (`is_home_or_claude`: folders by device+inode; `.claude` prefix any case, checked on the path as given with `.`/`..` folded and on the canonical path; also refused: anything inside where any `~/.claude*` entry leads, so a symlinked `~/.claude` is covered) |
| `trail_close` | `{ tabId }` | nothing; drops the tab's roots |
| `trail_read` | `{ tabId, root, path }` | `TrailFile` |
| `trail_diff_marks` | `{ tabId, root, path }` | `Marks` (the same as `trail_read(...).marks`) |

- `root` must equal, as a string, a root registered for `tabId`; otherwise `Err("Not a repository of this Code trail: <root>")`.
- `path` is repository-relative: not empty, no `..`, `.` or absolute component. It is canonicalized and must stay under
  the root (symlinks followed, then checked), compared without case when the root's volume ignores case. A file that
  is gone from disk is read from `HEAD` (`git show HEAD:path`) if its nearest existing folder is inside.
- Read whole, capped at `READ_MAX_BYTES` (8 MiB, `changes.rs`); `truncated` says it was cut. A binary file is `Err`.
- Git runs only through `git::run` (`--no-optional-locks`, 10 s limit), with CV1's subcommands: `diff`, `show`,
  `ls-files` for reads; `trail_open` runs only what `related_repos` runs (`rev-parse`, `symbolic-ref`).

## The marks

```ts
type Marks = { added: [number, number][]; changed: [number, number][]; removedAfter: number[]; deleted: boolean };
type TrailFile = { text: string; marks: Marks; truncated: boolean };
```

- From `git diff HEAD -U0 --no-color --no-ext-diff -- <path>`, parsed with `changes_search::hunk_header`. Ranges are
  1-based, inclusive, in the working-tree file's lines. `removedAfter: n` is a removal between lines n and n+1 (0:
  before line 1).
- Untracked, or no `HEAD` yet: every line `added`. Unchanged: all empty.
- `deleted: true` (beyond the story's shape): the file is gone; `text` is `HEAD`'s and every line counts as removed.

## The view (`src/lib/codeTrail.ts`, `src/lib/monacoHidden.ts`)

- `CodeView` takes optional `marks` and `foldTo` (line ranges to keep; `null` keeps all). It reaches the editor
  through `MonacoWrapper`'s `onEditor` prop.
- `marksToDecorations(marks, lineCount)`: gutter classes `ct-mark-added` (green), `ct-mark-changed` (yellow),
  `ct-mark-removed` / `ct-mark-removed-above` (red tick); a deleted file is one `ct-mark-removed-line` range.
- `keepRanges(marks, lineCount)`: "Changes only", each change plus `CONTEXT_LINES` (1) around it, merged; `null`
  (show everything) when nothing changed or the file is deleted. `hiddenAreas(keep, lineCount)` is its complement.
- `setHiddenAreas(editor, areas)`: the one typed wrapper for Monaco's untyped `setHiddenAreas`; a no-op returning
  false when the method is missing or throws.
- The tab opens on **File** (the whole file); **Changes only** is a toggle.

## The sections (`src/components/codetrail/RepoSections.tsx`, reused by CV4)

- One `region` per repository in order (`own` first), headed `name · branch · N files · +a −r`, collapsible; "no
  changes" when clean; "not found: <path>" per skipped checkout; "+N more" for the overflow.
- Each section has its own `changes_status({ dir: root })` and its own watch, `watchRepo(root, refresh, onLive)`
  (`src/lib/watchRepo.ts`, the Changes panel's watch extracted: same exclusions and REFRESH_MS throttle), so an event
  refreshes only that section. "not live" shows once its watch fails or reports an error.
- **Opened**: files visited in this tab that aren't currently changed, kept per tab id for the session only.
