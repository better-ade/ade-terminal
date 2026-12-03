# Trace the code path

Story CV2 (`_bmad-output/initiative-light-db-source/CV2-trace-the-code-path.md`). Tracing only reads: it reads the
repository's files and runs `git grep`. It never runs the project's own code or tools.

## IPC (`src-tauri/src/trace.rs`)

- `trace_grep({ root, name })` gives `{ hits: TextHit[], truncated }`.
  - `TextHit`: `{ path, line, text, enclosing: { name, line } | null, definition }`. Paths are relative to `root`, and
    lines are 1-based. `text` is cut at 300 chars.
  - It runs `git grep -w -n -I -z --no-color -F -e NAME`. In a repository it adds `--untracked`; outside one it adds
    `--no-index --exclude-standard`. `node_modules/`, `target/` and `dist/` are excluded.
  - `name` must be an identifier, and `root` must be a directory.
  - `enclosing` is the nearest definition line above the hit with a smaller indent. There is one pattern per
    language: Rust `fn` (and `struct`, `enum`, `trait`, `type`, `mod`…), Python `def`/`class`, Go `func`, shell `name()` and
    `function name`, and a generic `function`/`class`/`interface`. `definition` is true when the hit's own line
    defines `name`.
  - At most `TRACE_MAX_ROWS` (200) hits; `truncated` means there were more. `git grep` stops at 201 lines per file
    (`--max-count`), and only the first 4 MB of its output are read.
  - A hit file over 1 MB is listed without `enclosing` (it is not read). A hit in a file that resolves outside the
    root (a symlink) is left out.
- `trace_calls_text({ root, path, line })` gives `{ calls: { name, line, text }[], truncated }`: the `name(` calls in
  the body of the definition at `path:line` (the lines below it that are indented deeper). It drops keywords and
  repeats, and rejects an absolute path or one containing `..`, a file that resolves outside the root, and a file
  over 1 MB.
- `trace_sources({ root })` gives `{ files: { path, text }[], truncated }`.
  - The files are `.ts/.tsx/.js/.jsx/.mts/.cts/.mjs/.cjs`, walked with the `ignore` crate, so git-ignored files are
    left out. `node_modules`, `target`, `dist` and `.git` are also skipped.
  - At most 4000 files, 1 MB each and 32 MB in total.
- Git runs through `git::run` (`--no-optional-locks`, with its time limit). The only subcommand is `grep`; test
  `tr_read_only` enforces this.

## Front end

- `src/lib/trace.ts` defines `TraceSource`, which offers `definition`, `callers` and `calls` for a `TraceTarget`
  (`{ name, path, line, column }`, path relative to the root).
  - `createTsSource(project, root)` is exact, from Monaco's TypeScriptWorker. It uses `getDefinitionAtPosition`,
    `getReferencesAtPosition` and `getNavigationTree`.
  - `createTextSource(root)` uses `trace_grep` and `trace_calls_text`. Its rows are `textMatch`.
  - A target in a TS/JS file (`isTsPath`) uses the exact source; every other file uses text matches.
  - `definitions(target)` (story CT3) returns every definition, not just the first: `definition` is `definitions[0]`.
    The text source puts definitions in the target's own file first (only those, when there are any).
- `src/lib/traceWorker.ts` (only `import()`ed) loads a root's files with `trace_sources` as extra libs of a worker.
  - The worker is the app's `ts.worker`, started through `MonacoEnvironment.getWorker`, so there is no second worker
    bundle.

### Worker ownership (story CT3)

```ts
acquireTsProject(root): { project: Promise<TsProject>; release(): void }   // TS_PROJECTS_MAX = 2
```

- One project (one worker) per root, shared by every user of that root: a Trace pane, the Code trail tab. Each user
  acquires a handle and releases it when done (the pane closing, the tab closing or moving to another root).
  `release` is idempotent; `project.dispose()` is the same release.
- A new user of a root with a worker refreshes its files (`updateExtraLibs`); it never restarts it.
- A project nobody holds stays warm in an LRU of `TS_PROJECTS_MAX` (2) unreferenced projects; past that, the least
  recently used unreferenced one is disposed. A held project is never disposed, however many roots are open.
- A handle released while `trace_sources` is still reading rejects ("The trace was closed") and starts no worker.
- `loadTsProject`, `disposeTsProject`, `worker` and `generation` are gone; `disposeAllTsProjects()` is for tests.
- `src/lib/traceAction.ts`: `addTraceAction(editor, monaco, onTrace)` adds the Monaco action `ade.trace`, labelled
  "Trace", with ⌥⇧H and the context menu (`navigation`). It traces the selection when that is a name, else the word
  at the cursor or at the selection's start.
- `src/components/trace/TracePane.tsx` (lazy) takes `{ root, target, changed?, onOpen(path, line), onClose }`.
  - The Changes panel mounts it in `.cv-body` under `.cv-diff`. It passes its listed paths as `changed`, and opens
    rows with `openFileFromTerminal`.
  - The source tab mounts it under its file. It has no `changed`, so the pane calls `changes_status` itself and maps
    the paths to the tab's root.
  - The Code trail tab's Trace column (story CT4, `.ade/context/code-trail.md`) mounts it with `showTrail={false}` and
    the traced repository's changed set.
- Editors with Trace: the diff's modified side (`ChangesDiff`), and the source tab's CodeView through
  `MonacoWrapper`'s `onTrace`. The side panel's CodeView has no Trace.
