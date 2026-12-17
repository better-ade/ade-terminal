---
type: story
title: "TT1: the Task trail opens a review of everything a task changed"
parent: ""
covers: []
after: [IT1]
assignee: ""
specialist: fullstack
risk: medium
hitl: false
---

# TT1: the Task trail opens a review of everything a task changed

Status: **Done** (2026-12-17, reviewer's gate green on d3c370f, on origin/main c8145ae). **Approved 2026-12-17** (the owner: "yes please", to TT1 on the e2e review page).

The owner asked for it on 2026-12-17:
- "do we have the implementation trail? let's call that task tail"
- "task trail is a list of task done and when the user clicks on it, it'll pull all related files generated and a way
  to review them"

Risk: **medium**. It only reads: there is no new IPC command, write, process or secret. Review: the build's quick
review on the smaller model. Verification: the command in `docs/architecture.md`.

The coordinator applied these defaults; the owner can change them.
- **The name.** "Implementation" becomes **Task trail**: Code trail | Task trail | Pull requests | Recent. A task stays
  what IT1 made it: a story, grouped from its commits' subjects.
- **The click.** A click on a task row (or Enter on it) opens the review. A separate "Show commits" control on the row
  (`aria-expanded`) still opens IT1's commits and files, as now.
- **The diffs.** A file's diff for a task is its part of each of the task's commits, oldest first. A line with the
  commit's short sha and subject comes before each part. This uses IT1's `trail_commit_diff` as it is: there is no
  new backend command. The task's commits need not be in a row in history.

## Today
- `TaskTrail` (`src/components/codetrail/TaskTrail.tsx`): a task row (`.it-task`, `aria-expanded`) toggles its
  commits, a commit toggles its files, and a file opens `CommitDialog` on that one commit.
- `src/lib/taskTrail.ts` groups the commits into tasks (`groupTasks`).
- `TrailPanel.tsx:32` names the view in `VIEWS`.

## Change
1. **The name.** `VIEWS` says "Task trail". Update the tests that name the tab, and `.ade/context/code-trail.md`'s IT1
   section (now "Task trail", stories IT1 and TT1).
2. **`taskFiles(task)`** (pure, in `taskTrail.ts`) returns each file the task touched, once per repository and path.
   - Each file has its summed `added` and `removed`, `binary` if any commit saw it as binary, and the commits that
     touched it, oldest first.
   - The files are ordered by repository (in the task's order), then by path.
   - A file renamed within the task is listed under its newest path. Its old path shows in its title.
3. **`TaskReview`** (new, `src/components/codetrail/TaskReview.tsx`, lazy). It follows `CommitDialog`'s layout and
   only reads.
   - The header shows the story badge, the task's title, its repositories, "N files" and "R of N reviewed".
   - On the left is the list of files (`role="listbox"` "Task files"), each with +/− and a "reviewed" tick. The first
     file is selected.
   - On the right is the selected file's diff (`parseDiff`, `diffMarks`): its part of each commit, oldest first,
     under a line with the commit's short sha and subject.
     - Each commit's patch is fetched once per open dialog, then reused.
     - A cut patch says "Showing the first 2 MB of this commit". A binary file says "Binary file".
   - Previous, Next, and **Reviewed and next** buttons. ↑ and ↓ in the list move the selection. The ends stop; they
     don't wrap.
   - Ticks are remembered app-wide in localStorage `ade-task-reviewed`, added to `PERSISTED_KEYS`.
     - A tick's key is the repository, the path and the newest sha that touched the file in the task.
     - So a new commit to that file in the task clears its tick.
   - Esc or Close closes the dialog. Focus goes back to the task row.

## Acceptance criteria (each named by its test)
1. **view_is_called_task_trail** (`TrailPanel.test.tsx`): the tabs read Code trail, Task trail, Pull requests,
   Recent.
2. **task_files_once** (`taskTrail.test.ts`): `taskFiles` lists a file that three of the task's commits touched once.
   - Its totals are summed and its commits are oldest first.
   - Two repositories with the same path give two files.
   - A rename within the task is listed under the newest path.
3. **click_opens_review** (`TaskReview.test.tsx`): a click on a task row opens the review with every file and the
   first selected. "Show commits" still expands the commits, as IT1 does.
4. **diff_for_the_whole_task**: the selected file shows its part of each commit, oldest first, each under its sha and
   subject. Selecting another file fetches no patch twice.
5. **next_and_previous**: the buttons and ↑/↓ move the selection and stop at the ends.
6. **reviewed_ticks**:
   - a tick marks a file, and "Reviewed and next" ticks it and moves on;
   - the header counts the ticks;
   - ticks survive closing and reopening;
   - a newer commit to a ticked file in the task clears its tick.
7. **a_failed_patch_is_said**: a commit whose patch fails shows "Can't load <short sha>: <error>" in its place, and
   the other parts still show.
8. **esc_closes_and_focus_returns**: Esc closes the review, and focus goes back to the task row.

## Not in this story
- Comments or line notes from the review that are sent to the tab's agent.
- Files the task left uncommitted (they stay under "Not committed yet").
- A task made from something other than a story id.

## Verification (reviewer, 2026-12-17, d3c370f, after `npm ci` at the root and in `mobile/`)

| Line | Result |
|---|---|
| `npx tsc --noEmit` | exit 0, clean |
| `npm test` | exit 0; 201 files, 1766 tests passed (no flake) |
| `cd src-tauri && cargo test` | exit 0; 597 passed, 3 ignored |
| `cd relay && cargo test` | exit 0; 11, 2 and 86 passed |
| `cd mobile && npx tsc --noEmit && npx jest` | exit 0; 6 passed |
| `cd src-tauri && cargo check -p ade-hook && cargo test -p ade-hook` | exit 0; 102 + 9 passed |
| `npm run perf:check` | exit 0; startup JS 883564 of 942581 bytes |

Tests: all 8 criteria map to named tests that assert the behaviour. On a scratch copy, three breaks each failed a
test: patches refetched (`diff_for_the_whole_task`); the tick keyed by the oldest sha (`reviewed_ticks`, newer commit
clears the tick); Next not stopping and ArrowDown wrapping (`next_and_previous`).

Quick review (medium): no high or medium finding. Patches are cached by root and sha and the view is derived from
that cache, so moving quickly between files cannot show a stale diff; a late reply after close is dropped. The tick
key includes the newest sha; localStorage parse errors and non-array values fall back to none; a failed write is
swallowed. Esc and focus return go through PopupDialog and TaskTrail's opener.

Findings (low, not blocking):
- `TaskReview.tsx:197-203`: every file's checkbox has the same accessible name "Reviewed"; a screen reader can't tell
  which file it ticks (the option's name is not part of it). Suggest `Reviewed: <path>`.
- `TaskReview.tsx:186-211`: the file list is not virtualised; a task with thousands of files renders them all.
