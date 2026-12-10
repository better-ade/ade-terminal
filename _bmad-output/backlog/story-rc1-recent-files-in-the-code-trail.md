---
type: story
title: "RC1: a Recent tab lists the changed files by date"
parent: ""
covers: []
after: []
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# RC1: a Recent tab lists the changed files by date

Status: **Approved** (owner, 2026-12-10: "yes please"). On 2026-12-10 the owner asked, with a screenshot of the Code trail: "add a tab here like a list of
generated or modify file sort by modified or created date please - i should be able to double click and it popsout".
An earlier ask the same day was "add recently open files or generated files list".

Risk: **medium**. It reads no file the trail can't already read, and it adds no new command. One existing command
gains one field. Verification: the command in `docs/architecture.md`.

Defaults the coordinator applied (the owner can change them):
- The tab is called **Recent**: Code trail | Pull requests | Recent.
- It lists the files the trail's repositories show as changed: modified, added, untracked or renamed. These are the
  "generated or modified" files. Deleted files stay only under Changes.
- A **single click** selects a row. A **double click**, or Enter, pops the file out.

## Today
- The panel has two views, Code trail | Pull requests (PR1, `TrailPanel.tsx`). The trail stays mounted under Pull
  requests.
- Each repository's Changes come from `changes_status`, which is re-read by the repository's watch.
  `ChangedFile.mtimeMs` already carries the modified time, or none for a deleted file (`changes.rs`). Each repository
  reports its list through `onStatus(root, files)` (`RepoSections.tsx`).
- A click on a trail file opens it in the trail's pop-out (CT22). For a changed file, the pop-out can show the diff side
  by side (CT16). The pop-out is a portal (`PopupDialog`), so it shows over any view.
- No list sorts files by date, and no file's created time is read.

## Change
1. **Created time.** `ChangedFile` gains `createdMs`: the file's birth time from `metadata.created()`. It is none for a
   deleted file and wherever the filesystem gives no birth time (some Linux filesystems). `mtimeMs` is unchanged.
2. **The tab.** `TrailPanel` gets a third view, **Recent**. The trail stays mounted under it, as it does under Pull
   requests, so its repositories, watches and pop-out keep working.
3. **The list** is one flat list across all of the trail's repositories, built from what `onStatus` already reports.
   No second read and no second watch.
   - Each row shows the file name, its folder (relative to the repository), and the repository's name when there is
     more than one.
   - Each row has a tag: **new** for status A, which includes untracked files; **modified** for M or R.
   - Each row shows the time it is sorted by, as a relative time, with the full date in its tooltip.
   - Deleted files are not listed.
4. **Sort.** A two-way switch, **Modified | Created**, newest first. Under Created, files with no created time go
   last, ordered by modified time. The choice is kept across a restart (`localStorage`, like the pop-out's split).
5. **Open.** A double click or Enter on a row opens that file in the trail's pop-out. It is the same path a trail file
   click takes (CT22), so the CT16 diff and Back/Forward behave the same. A single click only selects the row.
6. **Live.** When a repository's status changes, the list changes with it, with no refresh needed. With no changed
   files, the tab says "No changed files".
7. At most **500** rows. Past that, a note says how many more there are.

## Acceptance criteria
1. `rc1_created_time` (`src-tauri/src/changes.rs` test module): a new file has `created_ms`, a deleted file has none,
   and `mtime_ms` is unchanged.
2. `rc1_third_view` (`src/components/codetrail/__tests__/TrailPanel.test.tsx`): the panel shows three view tabs.
   Picking Recent shows the list, and the trail stays mounted under it.
3. `rc1_lists_changed_files` (`src/components/codetrail/__tests__/RecentFiles.test.tsx`): files from every repository
   are listed, deleted files are not, rows are tagged new or modified, and the newest modified file comes first.
4. `rc1_sort_created` (same file): under Created the list sorts by created time, with files that have none last. The
   choice survives a remount.
5. `rc1_double_click_pops_out` (same file): a double click, or Enter, opens that file in the trail's pop-out. A single
   click only selects it.
6. `rc1_updates_live` (same file): a new status from a repository changes the list with no refresh. An empty list
   says "No changed files". Past 500 rows, the "more" note shows.

## Context store
- Update `.ade/context/code-trail.md`: the panel's three views; the Recent list and its sort key.
- Update the `changes_status` contract, wherever it is recorded, with the new `createdMs` field.

## Not in this story (follow-up RC1b, high risk, needs its own yes)
- Files an agent wrote **outside** any repository, such as a PDF or an HTML report in a temp folder or on the Desktop.
  Today these are counted as "outside", never listed (CT9). Listing them needs a careful rule for what may be shown;
  the earlier draft of this story has that rule (git history).
- Files the person opened in Preview.
- Files that git ignores, and files made only by a shell command.

## Verification
Run by the reviewer on a clean tree at ee8f18f (2026-12-10), each line from the repository root:
- `npx tsc --noEmit`: exit 0
- `npm test`: exit 0 (195 files, 1707 tests passed)
- `cd src-tauri && cargo test`: exit 0 (`rc1_created_time` ok)
- `cd relay && cargo test`: exit 0
- `cd mobile && npx tsc --noEmit && npx jest`: exit 0 (6 tests)
- `cd src-tauri && cargo check -p ade-hook`: exit 0
- `cd src-tauri && cargo test -p ade-hook`: exit 0 (9 passed)
- `npm run perf:check`: exit 0 (startup JS 881645 of 942581 bytes)

Tests: each of the 6 criteria has its named test. Review: nothing material.
