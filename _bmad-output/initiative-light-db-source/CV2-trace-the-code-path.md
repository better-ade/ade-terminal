# CV2: trace the code path from a highlighted symbol

Status: **Approved** (owner, 2026-11-30: "add a way to view the caller or codepath when I highlight a line or variable
or a object or class ... so I can trace the codepath manually").
Preview: approved by the owner 2026-11-30 ("please go"), the Changes-panel PDF page 3.
Risk: **medium** (read-only: it reads the repo's files and runs `git grep`; it never runs the project's own code or
tools, such as its node_modules or a language server it ships). Verification: the command in `docs/architecture.md`,
"In force".
Depends on: CV1 (the Changes panel's diff view). It works the same in the source tab (SV1).

## The idea
Highlight a function, method, class, variable or object in a diff or a source file (select it, or put the cursor on it
and press **⌥⇧H**, or right-click and choose **Trace**). A **Trace** pane opens under the diff:
- **Definition**: where it's defined (file:line, with the line), click to open.
- **Callers / used by**: each place that calls or uses it, grouped by file. Each row names the *enclosing* function or
  class ("in `BinaryView()`") and shows the line. Click a row to open that line.
- **Follow up**: each caller has ▸. Expanding it shows *its* callers, and so on, so you trace the path up by hand, one
  level at a time. Nothing expands by itself.
- **Trail**: a breadcrumb of the path you've followed (`viewerKind ← BinaryView ← EditorTab ← App`). Click a step to
  go back to it, and copy the trail as text.
- **Calls** (the other way): a second tab lists what the highlighted function itself calls, each with its own ▸.
- Callers in **changed files** are marked, so you see where a change reaches.

How it finds them:
- **TypeScript and JavaScript**: precise, from the TypeScript language service in Monaco's own worker (already
  bundled), loaded with the repo's `.ts/.tsx/.js/.jsx` files. It reads the files only, with no project tooling and no
  network.
- **Every other language**: text matches. `git grep -w -n` finds the name, and the enclosing function comes from the
  nearest definition line above it (a pattern per language: Rust `fn`, Python `def`/`class`, Go `func`, shell
  `name()`). These rows are labelled **text match**, so you know they're not exact.
- It stops at 200 results per level and says so. Generated folders (`node_modules/`, `target/`, `dist/`, git-ignored
  files) are skipped.

## Acceptance criteria (each named by its test)
1. **tr_ts_callers** (vitest, fixture repo): a TS function called from two files gives two caller rows, each naming its
   enclosing function and line.
2. **tr_ts_definition** (vitest): a variable, an object property and a class each resolve to their definition line.
3. **tr_follow_up** (vitest): expanding a caller lists that caller's callers. The trail shows the path, and clicking a
   trail step goes back to it.
4. **tr_calls_tab** (vitest): the Calls tab lists the functions the highlighted function calls.
5. **tr_text_match_fallback** (Rust test on a temp repo + vitest): a Rust and a Python symbol give `git grep -w` rows
   with the enclosing `fn` or `def`, labelled "text match".
6. **tr_read_only** (Rust): the only git subcommand it runs is `grep`, through `run` with `--no-optional-locks`. It
   spawns nothing else.
7. **tr_limits** (vitest): over 200 results per level shows the first 200 and a notice. Ignored and generated folders
   are skipped.
8. **tr_changed_marker** (vitest): a caller in a file CV1 lists as changed carries the marker.
9. **tr_entry_points** (vitest): selection plus ⌥⇧H, the context menu's Trace, and the cursor on a word all open the
   pane for that symbol.
10. **tr_budget** (`npm run perf:check`): the Trace pane and the TS worker's project load are lazy and stay out of the
    startup graph.

## Out of scope
Language servers for other languages (rust-analyzer, pyright), which would make the non-TS results exact (a later
story if text matches aren't enough); a graph picture of the whole call tree; runtime traces.
