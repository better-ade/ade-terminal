# Code trail: the docked trail panel, the `codetrail` tab, `trail_*` commands and the marks shape

Built in story CT1 (`_bmad-output/initiative-light-db-source/CT1-code-trail-tab.md`). A read-only tab: a folder's
repositories (its own and those its ACCESS.md names) with their changed files, and one file of them whole with its
changes against `HEAD` marked. CT2 to CT4 build on it.

## The tab

- `Tab.type === "codetrail"`, with `trailFolder`: the **active pane's cwd**, resolved by `canonical_dir` (not
  `project_root`, so a hub sub-folder's own ACCESS.md is read). Named `Trail: <last folder name>`.
- One tab per canonical folder: `useTabStore.getState().addCodeTrailTab(folder)` focuses an existing one.
- Saved and restored with the session (`SavedTab.trailFolder`; a saved `codetrail` tab without it is dropped).
- **Since story CT7 nothing opens a new `codetrail` tab**: the trail docks on the right of each terminal tab (next
  section). The tab type stays so a saved session's trail tabs still restore and close; `openCodeTrail` is gone.
- **Opened with each folder** (story CT6, **replaced by CT7**: `openProjectTab` now adds the terminal tab only, and
  `trailFolder(path)` in `src/lib/newTab.ts` returns `{ folder } | { refused: true } | { failed: true }` by these same
  rules). CT6's rule was: `openProjectTab(path)` (`src/lib/newTab.ts`, the New tab dialog's project
  pick) adds the terminal tab, then `addCodeTrailTab(canonical_dir(path))` right after it, and gives the focus back to
  the terminal. One trail per folder still holds (an open one is reused). No trail, and no error tab, when
  `trailRefused(dir, home)` is true for the path as given or its canonical form (home, a folder holding home, `/`,
  `~/.claude*` in any case: what `trail_open` refuses), when home is unknown (`homeDir()` from `@tauri-apps/api/path`),
  or when `canonical_dir` fails. Not changed: ⌘T's `addTab()`, session restore, `ade open`. This path imports none of
  Code trail's lazy code.
- Closing a `codetrail` tab, or a terminal tab (its docked trail's roots are registered under the terminal tab's id),
  calls `trail_close({ tabId })` from tabStore's `closeTab`.
- Lazy: `src/components/codetrail/` and `src/lib/codeTrail.ts` are in `docs/perf-budget.json` `mustBeLazy`.

## The docked trail panel (story CT7, ADR 0033)

`_bmad-output/initiative-light-db-source/CT7-session-trail-on-the-right.md`. The trail renders on the right of a
terminal tab, as `CodeTrailTab` keyed by that tab's id (so `trail_*` roots are registered per terminal tab).

- **Per-tab fields** (`Tab`, saved with the session, kept by Reopen Closed Tab): `trailPanel`: unset | `"open"` |
  `"closed"` | `"dismissed"`; `trailFolder` (canonical, from the tab's pane cwd); `trailFolderRefused` (the folder is
  one `trail_open` refuses); `trailAdded` (CT2's added repositories); `trailTree` (CT5b's explorer expansion, below).
  Setters: `setTrailPanel(id, state)`, `setTrailFolder(id, folder | null, refused)`, `setTrailTree(id, map)`. Only
  terminal tabs carry them (a saved `codetrail` tab also keeps `trailAdded` and `trailTree`).
- **The rule** (`rightSideView(tab, panels, zoomed)` in `src/lib/rightPanel.ts`): an open Changes, Preview or Artifact
  wins (in that order); else, on a terminal tab that is not zoomed, `"open"` shows the trail, unset shows the empty
  message, `"closed"`/`"dismissed"` show nothing. Other tab types show no trail frame.
- **Store:** `useRightPanelStore` holds `changes`, `preview`, `artifact` and Preview's `focusRequest`.
  `openExclusive(panel)` opens one and closes the other two; it only hides the trail and never writes `trailPanel`.
  Story PO1: a clicked file opens the docked Preview only while it is open; otherwise it pops out over the window
  (`src/lib/previewPopOut.ts`), which is not a side panel, so Changes, Artifact and the trail stay as they are.
- **Toggle** `toggleCodeTrail()`: the palette's "Toggle Code trail", `⌘⇧E` (`SHORTCUTS.toggleCodeTrail`,
  Ctrl+Alt+Shift+E off macOS), and the Changes header's button (through `requestCodeTrail()` /
  `OPEN_CODE_TRAIL_EVENT`). Trail showing: `"closed"`. Otherwise: every panel closes and the tab's trail is `"open"`.
  A zoomed pane (nothing on the right on screen): the toggle unzooms and opens the trail (owner, 2026-12-03).
  The panel's Close button (`closeTrailPanel`): `"closed"` on the trail, `"dismissed"` on the empty message.
- **Auto-open:** an agent start opens the trail when `trailPanel` is unset or `"dismissed"` (never over `"closed"`).
  Signals: the agent picker's launch (`noteAgentLaunch(paneId)`), and, with Agent status on, a PTY joining
  `agentStatusStore.byPty` (`watchTrailAutoOpen`, mounted by App's `useAutoOpenTrail()`).
  An agent start also marks the terminal tab (`paneMetaStore.agentTabs`, `markAgentTab`; never saved), whatever its
  `trailPanel`, and the tab bar shows the mascot (`AgentMascot`) for it in the chevron's place (story MT1).
- **Folder:** `resolveTrailFolder(tabId, paneId)` reads the pane's cwd fresh (`getPtyCwd`) and runs `trailFolder`; one
  resolve in flight per tab. A resolved folder stays; refused or failed is retried on the next agent start or show.
  Refused shows "Code trail is off for this folder" and never calls `trail_open`.
- **Frame:** `src/components/RightPanelFrame.tsx` (eager, small; never imports `lib/codeTrail.ts`) renders the aside
  `aria-label="Code trail"`, a drag separator, Close, and lazily `src/components/codetrail/TrailPanel.tsx`, which claims
  the keyboard (`claimKeyboard("code-trail")`) while focus is inside. Width: app-wide, localStorage
  `ade-trail-panel-width` (in `PERSISTED_KEYS`), first use 40% of the window, min 280 px, clamped so the terminal keeps
  320 px (`useDragWidth` options `storageKey`, `initialFraction`, `keep`). Under 700 px the trail stacks (a container
  query on `.ct-panel`).
- **Four views (story PR1; Recent, story RC1; Task trail, stories IT1, TT1, TT3 and TT4):** `TrailPanel` shows
  Code trail | Task trail | Pull requests | Recent (`role="tab"`, Code trail first). `CodeTrailTab` stays mounted,
  hidden, under the other three, so its roots stay registered and its watches run. Pull requests:
  `.ade/context/pull-requests.md`. Task trail: "Task trail (stories IT1, TT1, TT3 and TT4)" below.
- **Recent (story RC1, `src/components/codetrail/RecentFiles.tsx`):** one flat list (`role="listbox"` "Recent files")
  of the trail's changed files. It reads no files and watches nothing of its own: `CodeTrailTab`'s `onChanges` reports
  `{ repos: { root, name, files: ChangedFile[] }[], open }`, the latest `changes_status` of each repository the
  trail shows (what `onStatus` got), so the list follows them live.
  - Deleted (`D`) files are left out. Each row: the name, its folder in the repository, the repository's name when
    there is more than one, a tag `new` (`A`: added or untracked) or `modified` (`M`, `R`), and the sort time as a
    relative time (the full date and what it is, "Modified …" or "Created …", in its title).
  - Sort, newest first: **Modified** (default, `mtimeMs`) | **Created** (`createdMs`; a file with none goes after,
    by `mtimeMs`). Ties by path, then root. Remembered app-wide in localStorage `ade-trail-recent-sort`
    (`"modified"` | `"created"`, in `PERSISTED_KEYS`).
  - A click selects; a double click or Enter opens the file by `open`: the trail's own click (the ledger list's
    open, else a history step), so it pops out in the trail's dialog with its marks and CT16's Side by side. ↑ ↓ Home
    End move the selection.
  - None: "No changed files". At most `RECENT_MAX` (500) rows; past it "+N more".
- **The explorer fills the tab (story CT19):** no file view and no divider. `.ct-tab__side` grows (`flex: 1`) beside
  the Trace column (in the docked panel, above it): the folder line, then `.ct-tab__tree` (the explorer, which
  scrolls), then the tools row (`.ct-tab__tools`: ← →, Open path) and the prompt tray, which keep their height and stay
  in view. Every open shows its file in the dialog ("The view"). CT11's keys `ade-trail-side-split` and
  `ade-trail-side-width` are no longer read nor in `PERSISTED_KEYS`; a stored value stays, unused. Stacked, the Trace
  column is at most 30% of the tab (shrinkable, scrolling under its sticky header, full width, no left border) and the
  prompt's text is capped at 96 px. The container query is last in `CodeTrail.css` so it wins over the rules it
  overrides.

## This session's edits (story CT9, `.ade/context/session-ledger.md`)

- `TrailPanel` passes `CodeTrailTab` the tab's pane PTY ids (`ptyIds`, from `allTabPanes`); with them, once
  `trail_open` answered, the tab runs `watchSessionLedger(tabId, ptyIds, onLedger)` and stops it on unmount. A
  `CodeTrailTab` given no `ptyIds` (a saved `codetrail` tab) never asks and shows the folder view.
- Until the first ledger arrives nothing is listed; a pane change keeps the last ledger until the new watch answers.
  A failed watch: the folder view plus "Can't list this session's edits: <error>". `sessions === 0`: the folder view (below) plus "Turn on Agent
  status to see only this session's edits" and `AgentStatusToggle({ cwd: folder })`.
- Otherwise ledger mode: one section per ledger repository (no added sections, no Add repository…); each lists only
  the session's files, a file with no diff left marked "edited, no uncommitted change"; "N edited files outside the
  repositories the trail can read" when `outside > 0`; "This session hasn't edited a file yet." when there are none;
  the rest of the linked and added repositories' changes behind a collapsed "Other changes in these repos (n)" (region
  "Other changes"; none from a repository only the ledger brings in). Opened and Open path work as before (Open path
  also searches the ledger repositories).
- At a hub (`trail_open`'s `hub`), ledger mode ends in a "Projects" group (story HP1; `RepoSections`' `projects`:
  CT5a's `repos` and `overflow`, front end only, no new root or command). One row per linked repository, collapsed by
  default: name, branch, `via <file>`, change count. Touched rows (a ledger repository: the session edited it) come
  first, marked "touched", then the rest, each part in CT5a's order. A touched row counts and lists only its changes the
  session didn't make ("N other changes"; its section above has the session's files) and takes them from that section,
  so it adds no watch; such a repository's changes are not repeated under "Other changes in these repos". An untouched
  row runs its own `changes_status` and watch, as a section does, and feeds `onStatus`. Expanded, a row lists its
  changed files; a click opens one as in ledger mode's sections. `overflow` is "N more not shown" in the group (its
  paths in the title), never a row and never read. No group off a hub or in the folder view.
- Registry: `TabRoots.ledger: LedgerRoots` (root -> the ledger's repo-relative files there), set by
  `TrailRegistry::set_ledger(tabId, roots)` (each root is the canonical top level of a repository whose edited folder
  passed `check_added(dir, home, false)`), searched by `access()` after the linked and added roots, kept by
  `trail_open`, dropped by `trail_close`. A root the tab has only through the ledger is limited: `read` and
  `diff_marks` accept only its ledger files and never a gitignored one; `files` lists those, uncached.

## The root registry (backend, `src-tauri/src/code_trail.rs`)

`TrailRegistry` (managed state): tab id -> the canonical roots that tab may read. The webview never supplies a list of
roots to trust: CT2's saved `added` roots are each re-checked as `dir` is (below).

| Command | Args (JS) | Returns |
|---|---|---|
| `canonical_dir` | `{ dir }` | the folder resolved (`fs::canonicalize`); `Err` if missing or not a folder |
| `trail_open` | `{ tabId, dir, added }` (CT2; `added` optional) | `TrailRepos` (below); CT1: `RelatedRepos` (`src/lib/relatedRepos.ts`, SV3's rules); registers `own` + `repos` roots for `tabId`, replacing any earlier list. `skipped` and `overflow` are not registered. Refused (error "Not opened: ...", nothing registered) when home is unknown (`env_home()` None), or `dir` is `~`, holds `~` (`/`, home's parent), or is in a `~/.claude*` folder; an `own` or linked root that is any of these comes back `null` / unlisted, unregistered (`is_home_or_claude`: folders by device+inode; `.claude` prefix any case, checked on the path as given with `.`/`..` folded and on the canonical path; also refused: anything inside where any `~/.claude*` entry leads, so a symlinked `~/.claude` is covered) |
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

## Hub links (story CT5a, `related_with` in `src-tauri/src/related_repos.rs`)

**Threat model.** The registry exists so the webview reads only inside repositories the user's files name. It guards
against a compromised or buggy webview asking for any path, and an ACCESS.md naming home, `~/.claude*` or a path
through a symlink. It does not guard against a user who names a repo on purpose (like Add repository). All rules are
enforced in the backend.

- **The folder.** `trail_open` canonicalises `dir` and refuses home, a folder holding home, `~/.claude*` (any case,
  anything inside) and non-directories; `own` there is `null` and unregistered (the registry table above).
- **Hub.** `<dir>/ACCESS.md` is a regular file (`symlink_metadata`; a symlink does not make a hub). Only then does
  `trail_open` also read `<dir>/projects/*/ACCESS.md`, then `<dir>/ops/*/ACCESS.md`. `related_repos` (Source tab, CV4)
  calls `related_with(.., false)` and never reads them: **until story SV4 lands, Code trail reads more ACCESS.md
  files than the Source tab.**
- **Order.** `<dir>/ACCESS.md`, the git top level's (when another folder), then `projects/*`, then `ops/*`, folder
  names sorted by bytes. A repo named twice keeps the first file. `RELATED_MAX` (12) and `overflow` apply in that order.
- **Bounds.** `projects`, `ops`, each sub-folder and each `ACCESS.md` are checked with `symlink_metadata`: a symlink at
  any level is skipped; hidden (`.`) folders skipped; only direct sub-folders (nothing deeper); only a regular file of
  at most 64 KiB (`HUB_FILE_MAX`), opened once read-only and read from that handle, whose device and inode must
  match the unfollowed path (`symlink_metadata`) and its canonical path, which must be under canonical `<dir>`; at most 64 hub files opened (`HUB_FILES_MAX`:
  every regular `ACCESS.md` opened counts, whether or not it parses or is too big; the top-level and git top level
  files are not counted). On a platform without inodes (Windows) the swap protection is only the canonical-under-`<dir>`
  check. The top-level and git top level ACCESS.md are read only when they are regular files (symlinks followed, as
  SV3): a FIFO there is not read. A checkout named several times is resolved (git asked) once. Cells keep SV3's rules (`~`, relative to the file's folder,
  absolute); each resolved root is dropped when `is_home_or_claude`.
- **Shape.** `trail_open` returns `own: TrailRepo | null`, `repos: TrailRepo[]` where `TrailRepo = Repo & { via }`:
  the ACCESS.md that named it, relative to `<dir>` with `/` (`ACCESS.md` for its own, `projects/a/ACCESS.md`),
  absolute for the git top level's; `via: null` on `own` (shown as "this folder", or "this folder (hub)" when `hub`).
  Plus `hub: boolean` and `accessFiles: string[]` (every ACCESS.md read, spelled as `via`, for the watch).
  `added` stays `Repo[]`. TS: `TrailRepo`, `TrailRepos` in `src/lib/codeTrail.ts`.
- **Refresh.** `trail_open({ tabId, dir, added })` again rebuilds the tab's roots from the files now plus `added`
  (each re-checked): a row removed from an ACCESS.md is unregistered; added roots survive. An older call that
  finishes after a newer one for the same tab registered is refused with exactly `Superseded by a newer trail_open`
  and registers nothing; the webview treats it as not an error (`isTrailSuperseded`: the Code trail asks again, at
  most 3 times; the Changes panel's ledger watch starts as on success). A linked repo has no ✕
  (edit the ACCESS.md). Story CT5b wired the explorer's refresh button (↻). Not built: a watch on `accessFiles`
  that refreshes when a read ACCESS.md changes (no story has an AC for it).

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
- `CodeView` takes an optional `language` (story DH1), handed to `MonacoWrapper`'s `language`, which the editor uses
  in place of `detectLanguage(path, text)`. Absent, nothing changes. Only the two diff pop-ups set it (Language, below).
- `marksToDecorations(marks, lineCount)`: gutter classes `ct-mark-added` (green), `ct-mark-changed` (yellow),
  `ct-mark-removed` / `ct-mark-removed-above` (red tick); a deleted file is one `ct-mark-removed-line` range.
- `keepRanges(marks, lineCount)`: "Changes only", each change plus `CONTEXT_LINES` (1) around it, merged; `null`
  (show everything) when nothing changed or the file is deleted. `hiddenAreas(keep, lineCount)` is its complement.
- `setHiddenAreas(editor, areas)`: the one typed wrapper for Monaco's untyped `setHiddenAreas`; a no-op returning
  false when the method is missing or throws.
- The dialog opens on **File** (the whole file); **Changes only** is a toggle, hidden while Side by side shows the diff.
- **Every open pops out (stories CT8, CT14, CT19):** the tree (a click or Enter), Open path, back and forward, a trail
  step, a ⌘-click jump and a Trace result each show the file in `PopupDialog` (`.ade/context/changes-panel.md`), not a
  tab; the tab has no file view. The dialog holds what the view did: the file whole with its marks, read-only; the
  notes in its header (Deleted: HEAD's text, Too large, text match); **Changes only | File** (`foldTo`); the ⌘-click
  links; Trace; the jump to a line (`reveal`); and a ⌘-click's choices or note, above the code. A read that fails says
  "Can't open <name>: <error>" in it (story CT20: a PDF, .docx, image or video shows in its viewer instead, below;
  story CT21: a .pptx or .xlsx too, and a kind with no viewer says so).
  The header has **Open in a tab**, which calls `addEditorTab(`${root}/${path}`)` and closes it. Esc, Close or a click
  outside closes it (and any choices or note), and focus goes back to the file's row (`.ct-file[aria-current="true"]`).
  `CodeView`'s `onOpenInTab` is optional: without it the header has no open button.
- **Side by side in the pop-out (story CT16):** for a file in its repository's latest `changes_status` (kept per root
  as `ChangedFile[]`), the dialog's header has **Side by side** (`aria-pressed`) before "Open in a tab". On, the dialog
  shows `ChangesDiff` with `sideBySide` (HEAD left, the working copy right) from
  `changes_diff({ root, path, oldPath, status })`, asked again on each status of that repository; binary says "binary
  file changed", a cut diff "Showing the first 5,000 lines of N." (the Changes view's words). Off, or a file with no
  changes (no toggle), the file whole with its marks. Remembered for every trail under localStorage
  `ade-trail-pop-side-by-side` (`TRAIL_POP_SPLIT_KEY`, `true`/`false`, default off; in `PERSISTED_KEYS`), apart from
  the Changes view's `ade-changes-view`.
- **Each file in its viewer (story CT20):** the dialog picks the view by `viewerKind(path)` (`src/lib/viewerKind.ts`),
  as the file tab does. `pdf`, `docx`, `image`, `video`: `BinaryView` at `${root}/${path}` (its `read_file_base64`;
  `trail_read`, which refuses binary files, is not asked); a status of its repository bumps its `reloadKey`, so it
  reads the bytes again. `markdown`, `html`: **Rendered | Source** (`aria-pressed`, group "View") in the header,
  Rendered on each open; Rendered is `MarkdownView` / `HtmlView` (`sandbox=""`, no scripts) of the text `trail_read`
  gave, Source the code view with its marks. `text`: the code view. Changes only | File, Side by side, the ⌘-click
  links, Trace and line comments belong to the code: they show for code and in Source, never over a rendered or
  binary view (a remembered Side by side waits for Source). "Open in a tab" shows for every kind.
- **Slides, sheets and no preview (story CT21):** `slides` (`.pptx`) and `sheet` (`.xlsx`) are binary kinds: `BinaryView`
  as above, which loads `SlidesView` / `SheetView` lazily (JSZip only with them). `none` (`.ppt`, `.xls`, `.doc`, `.key`,
  `.numbers`, `.pages`, `.odp`, `.ods`, `.odt`): the dialog says "No preview for .<ext> files" (`Status`) and stays
  open; nothing is read (no `trail_read`, no `read_file_base64`), no code tools, "Open in a tab" stays. Both readers
  (`src/lib/ooxml.ts`) unzip with JSZip and parse XML with `DOMParser`; text and cell values go in as React text, a
  picture only as `data:<imageMime>;base64` (a type `imageMime` doesn't know is left out). Caps (`ooxml.ts`): 50 MB
  unzipped per file (`MAX_UNZIPPED_BYTES`, counted while streaming; past it the reading stops and the view says "Too
  large to preview"), 200 slides (`MAX_SLIDES`, "Showing the first 200 slides of N."), 5,000 rows (`MAX_SHEET_ROWS`,
  "Showing the first 5,000 rows of N.") and 200 columns (`MAX_SHEET_COLS`, "Showing the first 200 columns of N.") per
  sheet. Not a zip, or no presentation or workbook in it: "Can't read this file". A cell shows its stored value (a
  formula's cached one; a boolean as 1/0), never computed. The file tab shows them through `BinaryView` the same way.
- **Language (story CT16):** every Monaco view (`MonacoWrapper`: the trail's views and the editor tab; `ChangesDiff`)
  picks it with `detectLanguage(path, text?)` (`src/components/editor/detectLanguage.ts`, which imports nothing;
  `MonacoWrapper.tsx` re-exports it): the extension (a name with no dot has none; `toml` is `ini`), else a known name
  (`Dockerfile*`, `Makefile`/`GNUmakefile` as shell, shell dotfiles, `Gemfile`/`Rakefile`), else the first line's `#!`
  (through `/usr/bin/env [-S]`), else `plaintext`. A known extension wins over a `#!`. `ChangesDiff` gives it the
  working copy's text, a deleted file's HEAD text.
- **The diff pop-ups (story DH1):** `TaskReview` gives `CodeView` `language={detectLanguage(file.path)}`,
  `PullRequestDialog` `detectLanguage(selected)`: the real file's language by its path only, never the diff text, so a
  `#!` in a diff is not read. They import it from `detectLanguage.ts`, so Monaco stays out of their chunks. The model
  stays the pop-up's own (`<root>/.task-<sha>/<path>.diff`, `<root>/.pr-<n>/<path>.diff`). Diff text is not valid
  code, so no validation marks: every read-only `MonacoWrapper` already sets `renderValidationDecorations: "off"`, and
  `CodeView` is always read-only. The `+`/`-` text, gutter labels, `diffMarks`, links and the PR comment overlay are
  unchanged.

## The explorer (story CT5b, `src/components/codetrail/RepoSections.tsx`)

- One tree (WAI-ARIA tree pattern): `ul role="tree"` "Repositories", nested `li role="treeitem"` (aria-label = the
  repository name, the group name, the folder name or the file's repo-relative path) with `ul role="group"` children,
  `aria-expanded` on expandable items, a roving tabindex and the keys on the tree (↑ ↓ Home End move; → opens, or goes
  to the first child; ← closes, or goes to the parent; Enter and Space open a file or toggle).
- Order: the own repository ("this folder", or "this folder (hub)"), the heading "Linked repositories", each linked
  repository ("via <ACCESS.md>"), "not found: <path>" per skipped checkout, "+N more" for the overflow, the added
  repositories (✕, story CT2) and the added roots that no longer pass. No own repository: the tree starts at the
  heading. CT9's ledger list (`own` not given) has no heading.
- A repository row: badge, name, branch (and where), the live dot (aria-label "live" or "not live, ↻ to retry") and
  totals `+a −r`. Each repository keeps its own `changes_status({ dir: root })` and its own watch, `watchRepo(root,
  refresh, onLive)` (`src/lib/watchRepo.ts`, the Changes panel's watch extracted: same exclusions and REFRESH_MS
  throttle), while mounted, also collapsed; an event refreshes only that repository.
- Groups per repository: **Changes** (status class `ct-st-M|A|D` on the name, "no changes" when clean); **Opened**
  (files visited in this tab that aren't currently changed, kept per tab id for the session only; hidden when empty);
  **Files** (`trail_files` through the tab's `filesOf` cache, asked on the first expand only; folders first, byte
  order; at most 2,000 entries per folder, then "+N more"; "list capped at 50,000" when capped). The open file has
  `.ct-file` and `aria-current="true"` in every group that lists it (CT8's focus-back reads the first).
- Header: "Add repository…" (folder view), ↻ "Refresh" (`trail_open` again with the saved added roots, superseded
  retried as on open; then the tab's cached file lists are dropped and the tree re-watches only the failed roots and
  lists again the Files already loaded), "Collapse all" (every repository closed) and "Filter files": 150 ms debounce,
  narrows Changes, Opened and the Files already loaded (never calls `trail_files`); matching folders show open
  without touching the saved state, so clearing it restores the expansion.
- **Saved state** `Tab.trailTree` / `SavedTab.trailTree` (`setTrailTree(id, map)`; saved in `trailFields` and in the
  non-terminal save; sanitised on load to boolean values): a map node id -> expanded, holding only what the user set.
  Node ids: `repo\t<root>`, `changes\t<root>`, `opened\t<root>`, `files\t<root>`, `dir\t<root>\t<path>`, and
  story HP1's `projects` (the group, open by default) and `project\t<root>` (a row, closed by default). A node
  not in it takes its default: a repository is open when it is the own one or holds, or has held in this view, the
  open file (every one in CT9's ledger list only; a folder with no own repository keeps its linked ones closed);
  Changes and Opened open; Files and folders closed. In the ledger list, files opened in a repository with no node
  there sit in a top-level "Opened" group (id `opened`). "Collapse all" also closes each Projects row.

## Open path and Add repository (story CT2)

`_bmad-output/initiative-light-db-source/CT2-open-path-and-add-repository.md`.

```ts
type TrailRepos = RelatedRepos & { added: Repo[]; addedMissing: string[] };   // src/lib/codeTrail.ts
type TrailFiles = { files: string[]; capped: boolean };
```

| Command | Args (JS) | Returns |
|---|---|---|
| `trail_open` | `{ tabId, dir, added?: string[] }` | `TrailRepos`. Registers CT1's roots, then each `added` root that passes `check_added` (exact: the folder must be its repository's top level). One already registered is skipped silently; one that fails is not registered and comes back in `addedMissing`, as given. The checks run with the lock free; the list is then registered in one step under the lock, and an added root removed (`trail_remove_repo`) after this call began is left out (in neither `added` nor `addedMissing`) |
| `trail_add_repo` | `{ tabId }` | `Repo` or `null` (dialog cancelled). The backend opens the native folder dialog (`tauri_plugin_dialog`, `blocking_pick_folder`); the webview never names the path. Registers the picked folder's top level (`rev-parse --show-toplevel`) after `check_added`. Errors: "This Code trail is not open", "Not a directory: X", "Not a git repository: X", "Not added: X is home, holds home, or is a ~/.claude folder", "Not added: X: home is unknown...", "Already in this Code trail: root" |
| `trail_remove_repo` | `{ tabId, root }` | nothing; unregisters an added root (not a linked one: "Not an added repository: root") and drops its file index. Reads on it are then refused |
| `trail_files` | `{ tabId, root }` | `TrailFiles`: `git ls-files --cached --others --exclude-standard -z`, read as it comes (`git::run_z`): the first `FILES_MAX` (50 000) entries git prints, then sorted and deduplicated; at entry 50 001 git is killed and `capped` is true. Git failing or passing its 10 s limit: `Err("Can't list the files of <root>")`, nothing cached. Registered roots only. Cached per tab per root, unless the root was dropped, removed, or the tab reopened while it was listed (a generation per root) |
| `trail_files_drop` | `{ tabId, root }` | nothing; forgets that root's cached `trail_files` and moves its generation on, so a listing in flight is not kept. Registered roots only |

- `check_added` (`code_trail.rs`) reuses CT1's `is_home_or_claude` on the path as given, its canonical form, and its
  top level; and `related_repos::toplevel` / `repo_at` (now `pub(crate)`), not copies.
- **`added` comes from the webview** (the tab's saved list). It is re-checked with the same rules, and `dir` already
  lets the webview register any folder's repository under those rules, so it grants nothing `dir` doesn't: both
  refuse home, home's ancestors, `~/.claude*` in any letter case, and a `~/.claude*` symlink and its target
  (`ar_added_refuses_what_dir_refuses`). `trail_add_repo` takes no path; the dialog names it.
- The tab saves its added roots as `Tab.trailAdded` / `SavedTab.trailAdded` (`setTrailAdded(id, roots)`), sends them
  to `trail_open` on every open, and shows `addedMissing` as dimmed "not found: <root>" (`.ct-sec--missing`) with a ✕
  that forgets it (no backend call: it was never registered). Added sections follow the linked ones and have a ✕
  ("Remove <name>") that calls `trail_remove_repo`, drops the root from `trailAdded`, Opened and the open file.
- "Add repository…" is in the explorer header and in the empty state ("Not a git repository and no ACCESS.md").

### Open path

- A box (`combobox` "Open path") in the tools row under the explorer (story CT19; its Matches open upward); ⌘P (the palette key, `SHORTCUTS.palette`) anywhere in
  the tab focuses it and does not reach the app's palette.
- `parseOpenPath(text)` (`src/lib/codeTrail.ts`): `path`, `path:line`, `path:line:col`, `at path:line:col`,
  `(path:line)`, a Windows drive's colon kept; a line of 0 is no line. `null` when nothing is left.
- Resolution, in order, over the registered roots (linked then added): an absolute path under a root (longest root
  wins, `containingRoot`); else, for a relative path, a `trail_read` of it in each root; else the suffix match
  `bestTail(path, lists)`: the files sharing the longest tail of whole path segments (at least the name) with the
  typed path, across all roots in order. Several at one step are a choice (`listbox` "Matches", `<repo name>/<path>`);
  none says "No file matches <path>" (plus which roots' lists were capped). A line given lands there (`CodeView`'s
  `reveal`).
- The tab fetches a root's `trail_files` on its first suffix match and keeps it; when that root's section refreshes
  (its watcher saw a change) the tab forgets it and always calls `trail_files_drop` (the backend may hold a list the
  tab never received), so the next match lists it again. A list asked before the latest drop of its root is used for
  that match but not kept (a count per root). A listing that fails shows its error in the box's note
  ("Can't list the files of <root>") and is asked again on the next match.

## Links and history (story CT3)

`_bmad-output/initiative-light-db-source/CT3-links-and-history.md`.

```ts
type TrailStep = { root: string; path: string; line: number; column: number; symbol?: string };  // src/lib/trailHistory.ts
type TrailHistory = { steps: TrailStep[]; at: number };   // at = -1 when empty; HISTORY_MAX = 200
```

- **Every open is a step**: a section's file (line 1), an Open path result, a name or path link. A new step after
  going back drops the forward steps; the same place (root, path, line, symbol) twice in a row is one step; past 200
  the oldest goes. Back, Forward and a trail step's click move `at` and push nothing.
- Back / Forward: the toolbar's "History" group (← →) and ⌥← / ⌥→ (Alt+Left / Alt+Right off macOS) anywhere in the
  tab except a text input (caught before Monaco, which would move by word).
- The trail (`section` "Trail", last in the Trace column since story CT4): one button per step, `symbol` or
  `name:line`, the current one `aria-current="step"`; "Copy trail" copies `formatTrailSteps` (`repo/path:line`, one
  per line). TracePane's own trail is hidden here (`showTrail={false}`); one trail per tab.
- **Links** (`src/components/codetrail/trailEditorLinks.ts`, `src/lib/trailLinks.ts`): ⌘-click (Ctrl-click off macOS)
  jumps; a plain click is Monaco's. Monaco's own go-to-definition contribution is disposed in this editor.
  - A name: its definitions from `TraceSource.definitions` (TS/JS: the tab's TS project, exact; else `trace_grep`,
    shown as "text match"). One jumps; several are the Matches choice; none says "No definition of X found".
  - A path: relative import specifiers and `path:line[:col]`, found on the visible lines only (again after a scroll
    or an edit). An import resolves from the file's folder in its root (as written, `.ts .tsx .d.ts .js .jsx .mjs
    .cjs`, then `index.*`); a location as an absolute path in a root, else in the file's root, then the others.
    Nothing outside the roots is a link. Existence is a `trail_read`, cached per tab and dropped with the root's
    file list. A location that resolves nowhere falls back to Open path's resolution (suffix match).
  - Under the key, a name is underlined on hover, a path once it resolves (`.ct-link`).
- The tab holds one root's TS project at a time (`acquireTsProject`, `.ade/context/trace.md` "Worker ownership"),
  released when it moves to another root or closes.

## The Trace column (story CT4)

`_bmad-output/initiative-light-db-source/CT4-trace-column-across-repos.md`. `src/components/codetrail/TraceColumn.tsx`.

- The tab's right column (`aside` "Trace column", `.ct-trace`): CV2's TracePane (lazy, `showTrail={false}`), then
  "In other repositories", then the Trail.
- **Only while a name is traced** (story CT12): the header, collapse, pane and "In other repositories" show while a
  name is traced. With nothing traced the column holds the Trail alone (its resize edge stays, no hint), and it is
  absent with nothing traced and no trail steps. The pane's × goes back to nothing traced.
- It traces a name from ⌥⇧H or the context menu's Trace in the dialog's CodeView (`onTrace`), which closes the dialog
  so the column shows (story CT19), and after a ⌘-click name jump that found a definition (the name clicked, at the
  click; the dialog stays).
- **Root**: `containingRoot(<file's absolute path>, registered roots)` (the longest wins), else the file's section
  root; `target.path` is relative to that root, and `changed` is that root's changed set from the sections.
- A pane row opens `go({ root: trace.root, path }, { line })`: shown and a history step.
- **In other repositories**: collapsed by default, and nothing runs while it is (or while the column is collapsed).
  Opened, it runs `trace_grep({ root, name })` on every registered root but the traced one and those nested with it
  either way (a root that holds the traced one, or sits inside it, is not listed: its matches would repeat the traced
  repo's), again when the target changes. One `role="group"` per root, named by the repo; rows `path:line`, "text match" and the line, at most
  `TRACE_MAX_ROWS` (200); a cut root says "Cut: showing the first 200 matches." (`role="status"`); a failed root
  "Couldn't search <name>: <error>". A row is a history step marked text match.
- **Width**: dragged by the left edge (`separator` "Resize Trace column", `useDragWidth`), 300 px default, clamped
  200 to 600 px, saved under `ade-codetrail-trace-width` (localStorage, app-wide, in `PERSISTED_KEYS`). "Collapse
  Trace column" leaves a strip with "Show Trace column"; a collapsed column doesn't mount the pane (no TS project
  held). The collapse is not saved. Under the docked panel's 700 px container query the column stacks below.
- The pane holds its own `acquireTsProject` reference beside the tab's (`.ade/context/trace.md` "Worker ownership").
- `src/components/trace/` is in `docs/perf-budget.json` `mustBeLazy`.

## Comments to a prompt (story CT10)

- In the dialog's code (story CT19: the only view of a file), a selection shows "Comment" (`src/components/codetrail/LineComments.tsx`,
  drawn over the editor through `CodeView`'s `overlay` prop). The box opens under the last selected line, in a view zone;
  Add (or ⌘↵, Ctrl+Enter off the Mac) keeps a pending comment, marked `ct-comment-mark` / `ct-comment-line`; Esc
  cancels. A selection ending at column 1 of a later line stops at the line before (`selectedLines`).
- Pending comments live in the tab's state only (not saved). The tray (`PromptTray.tsx`, region "Prompt") shows them,
  in the dialog while it is open, else under the explorer's tools row (story CT19).
- **The prompt format** (`formatPrompt` in `src/lib/linePrompt.ts`): one block per comment, in the order added, joined
  by a blank line:
  ```
  [repo: ]path:41-48        (a single line: path:41)
  > each selected line      (only when the selection is at most QUOTE_MAX = 20 lines)
  Comment: the comment
  ```
  `path` is repo-relative. `repo: ` (the repository's name) is added when the trail lists more than one repository.
  A comment on a pull request's diff (story PR1, `LineComment.pr` set) always heads `PR #97 (repo) path:41-48`
  (`.ade/context/pull-requests.md`).
- **Send to terminal** (`sendPromptToTerminal`): the active tab's active pane, through `sendToActiveTerminal(text, false)`,
  as a bracketed paste (`ESC[200~ … ESC[201~`) with control characters other than `\n` and `\t` dropped (`asPaste`), so
  nothing submits it. Refused, the comments kept, when there is no terminal (`"no-terminal"`) or the pane hasn't turned
  bracketed paste on (`"no-paste"`, read with `bracketedPasteOn(paneId)` in `src/hooks/useTerminal.ts`).
- **Send to scratchpad**: `appendToScratchpad(text)` (`src/lib/scratchpadAppend.ts`) dispatches the window event
  `SCRATCHPAD_APPEND_EVENT` (`"ade-scratchpad-append"`, `detail: { text }`); the scratchpad appends it after a blank line
  (or alone on an empty draft) and opens. The same is `ScratchpadHandle.append(text)`.
- A send clears the comments; Clear drops them. `src/lib/linePrompt.ts` is in `docs/perf-budget.json` `mustBeLazy`.

## Task trail (stories IT1, TT1, TT3 and TT4)

`_bmad-output/backlog/story-it1-the-implementation-view-shows-changes-per-task.md`,
`_bmad-output/backlog/story-tt1-the-task-trail-opens-a-review-of-a-tasks-files.md`,
`_bmad-output/backlog/story-tt3-the-task-trail-lists-only-tasks.md` and
`_bmad-output/backlog/story-tt4-search-the-task-trail.md`. The panel's Task trail view (IT1 called it
Implementation; TT1 renamed it) (`src/components/codetrail/TaskTrail.tsx`, `TaskReview.tsx`; `src/lib/taskTrail.ts`,
in `mustBeLazy`): the code changes per task, from the commits of the trail's repositories. Backend:
`src-tauri/src/task_trail.rs`. Reads only; TT1, TT3 and TT4 add no command.

| Command | Args (JS) | Returns |
|---|---|---|
| `trail_tasks` | `{ tabId, root }` | `TaskList` `{ commits: TaskCommit[], capped }`: the window's commits, newest first (git's order); `capped` when `COMMITS_MAX` (200) came back |
| `trail_commit_diff` | `{ tabId, root, sha }` | `CommitDiff` `{ diff, truncated }`: the commit's patch, cut at 2 MiB on a line end (`truncated`) |

- `TaskCommit` `{ sha, when, subject, story, files }`: `when` is the committer time in ms; `story` the id of the
  subject's first `(story X)` ("story" in any case; the id 1 to 32 of letters, digits, `.`, `-`), or `null`.
  `files`: `TaskFile` `{ path, oldPath, added, removed, binary }` (`oldPath` a rename's old path, else `null`; a
  binary file counts 0 and 0).
- **The root rule:** only a root the tab has in full (`linked` or `added`: its own, the hub's projects, the added ones),
  `TrailRegistry::full_root`. Anything else, a root it has only through the ledger too, is refused with
  `"Not a repository of this Code trail: <root>"` before git runs. The view takes that refusal as "no commits" (a
  repository the trail knows only from the session's edits), not as an error.
- **The git calls,** only through `git::run`, only `log`, `show`, `rev-parse` (`it1_read_only`):
  - `git log --no-merges --since=14.days -n 200 --numstat -M -z --no-color --no-ext-diff --no-textconv
    --no-show-signature --format=%x1e%H%x00%ct%x00%s`. A repository with no commit yet (unborn `HEAD`) lists none.
  - `trail_commit_diff`: `sha` must be 7 to 40 hex characters (else `"Not a commit: <sha>"`, no git), then
    `git rev-parse --verify -q <sha>^{commit}` in that root (else `"Not a commit in <root>: <sha>"`), then
    `git show --format= --patch -M --no-color --no-ext-diff --no-textconv --no-show-signature --src-prefix=a/
    --dst-prefix=b/ <full sha>`.
- **The window:** the last 14 days (`TASK_DAYS`), at most 200 commits per repository, merges left out.
- **The grouping rule** (`groupTasks`, pure): one task per story id (exact id, across repositories), one per commit
  with no story (its repository and sha). A task's commits are newest first, each with its repository (`root`, `repo`);
  tasks are ordered by their newest commit; the title is the newest commit's subject; the totals are its files (unique
  per repository) and the sums of its added and removed lines.
- **The view:** it gets the trail's repositories and their latest statuses, as Recent does (`onChanges`). It asks
  `trail_tasks` for each repository when it shows, and again on a new status for that repository (a new files list),
  at most once every `TASKS_REFRESH_MS` (2 s; a later status waits for it).
  - **It lists only tasks (story TT3):** no file, no commit and nothing that expands. Uncommitted files are in the
    Code trail and Recent; a task's commits show in its review, each part under its commit's short sha and subject.
  - Tasks (`role="list"` "Tasks"): a row (`.it-task`, a button) shows the story as a badge, the title, the
    repositories, "N commits", `+added −removed` and its newest commit's relative time. A click or Enter on it opens
    `TaskReview` (TT1, below).
  - **Search (story TT4):** a box above the notes and the list, `<input className="ct-filter" type="search"
    aria-label="Search tasks" placeholder="Search tasks">` (the Explorer's filter look, kept in sight while the list
    scrolls), filters the list as you type; the order stays newest first. `taskMatches(task, query)` (pure): the
    query is split on whitespace, case is ignored, and every word must be found; an empty or blank query matches every
    task. A word is found inside the story id, the title, any commit's subject, any repository name, or any file path
    or old path of its commits, or at the start of any commit's sha (prefix only). The diff text is not searched; only
    the loaded tasks are (the window above). Esc in the box, when it holds text, clears it and keeps focus there (the
    key goes no further, so the app's Esc does not move focus to the terminal). A found task opens `TaskReview` as any
    task does; focus returns to its row. The query is not kept: the view starts with an empty box each time it shows.
  - Notes: "Can't list <repo>'s commits: <error>" (the others still list); "Showing the last 200 commits of <repo>"
    when capped; "No commits in the last 14 days" when every repository answered, none failed, and there are no
    tasks, whether or not files are uncommitted (with or without a query); `No tasks match "<query>"` (`role="status"`,
    the query trimmed) when there are tasks and the search finds none. The other notes stay while searching.
- **The review (story TT1, `TaskReview`, lazy; `PopupDialog`, `PullRequestDialog`'s layout; reads only).**
  - `taskFiles(task)` (pure): each file the task touched, once per repository and path, as `TaskFileIn` `{ root, repo,
    path, oldPath, added, removed, binary, commits: { commit, path, binary }[] }`. Lines are summed; `binary` if any
    commit saw it as binary; `commits` oldest first, each with the path the file had in it. A file renamed within the
    task is listed under its newest path, `oldPath` the path before the task's first rename (shown in the row's
    title). Ordered by repository (the task's `repos` order), then by path (byte order).
  - Header: the story badge and the task's title (the dialog's name), the repositories, "N files", "R of N reviewed",
    and Previous, Next, **Reviewed and next**. The ends stop (Previous and Next are disabled there; Reviewed and next
    on the last file ticks it and stays).
  - Left: `role="listbox"` "Task files", one `role="option"` per file (roving `tabIndex`, focused on open) with a
    "Reviewed" checkbox, the path, the repository when the task has more than one, and `+/−` (or "binary"). The first
    file is selected; ↑ and ↓ move the selection and stop at the ends.
  - Right: the selected file's part of each of its commits, oldest first, as one read-only text in `CodeView`: a line
    `<short sha> <subject>`, then the part (`parseDiff`, `diffMarks`; the gutter shows the part's own line numbers),
    a blank line between parts. In a part's place: "Binary file" (the commit's numstat said binary; no patch asked),
    "Can't load <short sha>: <error>" (its `trail_commit_diff` failed), "Showing the first 2 MB of this commit" above
    a cut patch's part. Each commit's patch is asked once per open dialog, only when a selected file needs it.
  - Ticks: app-wide, localStorage `ade-task-reviewed` (`TASK_REVIEWED_KEY`, in `PERSISTED_KEYS`), a JSON list of
    `reviewKey`s: `<root>\0<path>\0<newest sha that touched the file in the task>`. A new commit to the file in the
    task gives a new key, so its tick clears. A change re-reads the list first, so another window's ticks stay.
  - Esc or Close closes it; focus goes back to the task row.
