# Source tab: `source_list_dir`, `source_search` and the `source` tab

Built in story SV1 (`_bmad-output/initiative-light-db-source/SV1-source-tab.md`). A read-only view of a project's
files in a tab: a lazy tree, a search across files, and the open file in the side panel's CodeView. It reuses
`read_text_head` and `watch_file` / `unwatch_directory` as `side-panel-files.md` describes them, and `project_root`.

## `source_list_dir(path) -> SourceEntry[]`

`src-tauri/src/source.rs`, `#[tauri::command(async)]`. Invoke as `invoke<SourceEntry[]>("source_list_dir", { path })`.

```ts
type SourceEntry = { name: string; path: string; isDir: boolean };
```

- One level only (the folder's direct children). Folders first, then case-insensitive by name.
- What `.gitignore` (the folder's and its parents'), `.git/info/exclude` and `.ignore` ignore is left out; the global git
  excludes are not read. Hidden files are listed; `.git` is not. Works outside a git repository too.
- `isDir` follows links. A missing or unreadable folder is `Err("Failed to read directory <path>: <reason>")`; a file is
  `Err("Not a directory: <path>")`.

## `source_search(root, query) -> SearchResult`

`src-tauri/src/source.rs`, `#[tauri::command(async)]`, in-process with the `ignore` and `grep` crates (no ripgrep).
Invoke as `invoke<SearchResult>("source_search", { root, query })`.

```ts
type SearchHit = { path: string; rel: string; line: number; text: string };
type SearchResult = { hits: SearchHit[]; truncated: boolean; cancelled: boolean };
```

- Literal, smart case (case-insensitive unless the query has a capital). An empty query returns no hits.
- Same ignore rules as the tree; binary files (a NUL) are skipped, unreadable files too. Files in path order.
- `path` is absolute, `rel` is `/`-joined from `root`, `line` is 1-based, `text` is the line cut to 500 characters.
- At most 1,000 hits; `truncated` when there were more.
- **One search at a time, app-wide:** a new `source_search` cancels the one running, which returns what it had with
  `cancelled: true`. The front end drops any answer that is not for its latest request.

## The tab

- `Tab.type === "source"` with `Tab.sourceRoot` (the project root). `useTabStore.getState().addSourceTab(root)` opens it,
  or focuses the tab already open for that root. Saved in the session as `sourceRoot`; a saved `source` tab without one
  is dropped.
- **Opening:** dispatch `window` event `"open-source-view"` (`OPEN_SOURCE_VIEW_EVENT` / `requestSourceView()` in
  `src/lib/sourceTab.ts`). App answers with `openSourceView(activeCwd)`: `project_root` of the active folder, then
  `addSourceTab`. No folder: an `agent-notification`, no tab. The palette's "Open source view" and the new-tab
  dialog's "Source view" row (key S) send it.
- **Read-only:** the tab invokes only `project_root`, `source_list_dir`, `source_search`, `read_text_head`,
  `watch_file` and `unwatch_directory`; `sv_read_only` in `source.rs` fails if it invokes anything else or if any of
  them writes. "Open in tab" hands the file to the editor tab (`addEditorTab`), as the side panel does.
- Lazy: App loads `components/source/SourceTab` with `lazy()`, and the tab loads CodeView (Monaco) with `lazy()`.
- Live follow is the side panel's, from `src/lib/followFile.ts` (moved from PreviewPanel unchanged).
- Trace (story CV2, `.ade/context/trace.md`): the file's editor has the Trace action, and the pane opens under the
  file. Its IPC (`trace_*`, `changes_status`) is made by `components/trace/TracePane.tsx`, not by the tab's own files.
