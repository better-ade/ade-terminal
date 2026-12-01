# SV3: the source tab covers every repository in the hub's ACCESS.md

Status: **Approved** (owner, 2026-12-01: "the source code viewer can only search the current directory. our structure
is that a hub can have access to multiple source code projects."; on the story, "let's work on it please"). Rules marked
*(default)* are the coordinator's; the owner can change them.
Risk: **medium** (reads more repositories; writes nothing; no new permission). Verification: the command in
`docs/architecture.md`, "In force".
Depends on: SV1 (shipped in 0.26.0). Shares its repository list with CV4: whichever is built first adds
`related_repos`, and the other reuses it unchanged.

## Why
A hub folder (for example `arena-staff-engineer`) holds context, while the code it works on lives in the repositories
named in its `ACCESS.md` (`## Code` table, `Checkout` column). The source tab is opened on one root, the active
folder's project (`src/lib/sourceTab.ts:28`, `project_root`). Its tree (`source_list_dir(path)`) and its search
(`source_search(root, query)`, `src-tauri/src/source.rs:176-183`) see only that root. From a hub you can't read or
search the code the hub is about.

## The idea
- The tab's tree shows **one top-level node per repository**: the hub's own first, then the `ACCESS.md` repositories in
  table order *(default)*. Each node is `name · branch`, with the full path on hover. Each one expands lazily with
  `source_list_dir`, as today. A repository that isn't found shows one dimmed line, "not found: <path>".
- **Search runs across all listed repositories at once.** Hits are grouped under their repository, then
  `rel:line: text` as today. The 1,000-hit cap and the cancel-on-new-search rule apply to the whole search, not to
  each repository. A **scope** menu beside the search box narrows it to one repository *(default: All)*.
- When the folder has no `ACCESS.md` repositories, the tab looks and works exactly like SV1 (a single root, no
  top-level nodes).
- Editing `ACCESS.md` while the tab is open reloads the list.
- Opening a hit, live follow, "Open in tab", Trace and Reveal work unchanged, because each uses the file's absolute
  path.

## Which repositories (the same rules as CV4, one implementation)
- Read `ACCESS.md` in the folder, then in the folder's git top level when that's different (the hub root). Nothing
  above that.
- In the `## Code` table, the column headed `Checkout` (found by name, not position). For each cell:
  - strip backticks;
  - skip empty cells and `(fill in)`-style placeholders;
  - expand `~`, and resolve a relative path against the `ACCESS.md` file's folder;
  - take `rev-parse --show-toplevel`.
- Missing or non-git paths go to `skipped`. Duplicates are removed by canonical path. The own repository is never
  listed twice. `~` and `~/.claude*` are never listed.
- At most 12 related repositories *(default)*. Any more are shown as "+N more" and not searched.

## IPC (to record in `.ade/context/source-tab.md`, and in `.ade/context/changes-panel.md` once CV4 uses it)
- `related_repos({ dir })` returns `{ repos: { root, name, branch }[], skipped: string[], overflow: string[] }`. It
  lives in a new `src-tauri/src/related_repos.rs`, and its git calls go through `git::run`, read-only.
- `source_search_roots({ roots, query })` returns the same `SearchResult` with a `root` field on each hit. It walks the
  roots one after another inside the single app-wide search, so it keeps SV1's "one search at a time" rule; separate
  `source_search` calls from the front end would cancel each other. `source_search` stays as it is.
- The tab still keys on `sourceRoot` (the hub's root). The repository list is worked out when the tab opens, not
  saved in the session.

## Acceptance criteria (each named by its test)
1. **sr_access_parse** (Rust, temp dirs): the `Checkout` column in any position, with backticks, `~`, a relative path,
   `(fill in)` and a subfolder checkout, gives the right roots. Missing and non-git paths go to `skipped`. No
   `ACCESS.md`, or no `## Code` table, gives none.
2. **sr_hub_root** (Rust): the folder's and its git top level's `ACCESS.md` are both read, and nothing above them.
3. **sr_dedupe_and_cap** (Rust): a symlinked duplicate, the own repository, `~` and `~/.claude*` are never listed.
   More than 12 gives 12 in table order, plus `overflow`.
4. **sr_tree_nodes** (vitest): one top-level node per repository (own first, `name · branch`), each expanding lazily.
   The "not found" and "+N more" lines render. With no related repositories, the tree is SV1's.
5. **sr_search_all** (Rust + vitest): one search returns hits from every listed repository, grouped by repository. The
   cap is 1,000 in total. A new search cancels the running one, and an answer for an old query is dropped.
6. **sr_scope** (vitest): the scope menu narrows the search to one repository and back to All.
7. **sr_open_hit** (vitest): a hit in a related repository opens that file at its line, follows live edits, and "Open
   in tab" hands over its absolute path.
8. **sr_reload** (vitest): editing `ACCESS.md` while the tab is open reloads the list.
9. **sv_read_only** (Rust, extended): `related_repos` and `source_search_roots` are on the tab's command list, and
   none of them writes.
10. **sv_budget** (`npm run perf:check`): nothing is added at startup; it all stays in the lazy source tab.

## Out of scope
- An allow-list on `source_list_dir` and `read_text_head`. Today they take any path (`source.rs:176`). This story
  doesn't change that; it would be its own high-risk story if wanted.
- Repositories that aren't in `ACCESS.md`.
- A separate tab per repository.
- Several files open at once, and go to definition.
