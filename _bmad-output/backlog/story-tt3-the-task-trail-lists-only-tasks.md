---
type: story
title: "TT3: the Task trail lists only tasks"
parent: ""
covers: []
after: [TT1, TT2]
assignee: ""
specialist: fullstack
risk: medium
hitl: false
---

# TT3: the Task trail lists only tasks

Status: **Done** (2026-12-17, reviewer's gate green on 5375caf).

The owner, 2026-12-17, on 0.44.0: "why is the task trail still showing files? it should just show tasks".
Their definition, from TT1: "task trail is a list of task done and when the user clicks on it, it'll pull all related
files generated and a way to review them".

Risk: **medium**. It removes UI that tests cover. It adds no IPC command, write, process or secret.
- Review: the build's quick review on the smaller model.
- Verification: the command in `docs/architecture.md`.

## Today (origin/main 203484b)
The Task trail shows files in two places, both kept from IT1.
1. **"Not committed yet"** (`src/components/codetrail/TaskTrail.tsx:152-168`): every uncommitted file, above the tasks.
2. **"Show commits"** (`TaskTrail.tsx:180-190`, `212-250`): a ▸ beside each task.
   - It expands the task into its commits, and a commit into its files.
   - A file opens `CommitDialog` on that one commit.

## Change
1. **Tasks only.** `TaskTrail` renders the notes and the task list, and nothing else.
   - A task row's click (or Enter) opens `TaskReview`, as TT1 made it.
   - Remove the "Not committed yet" section, the "Show commits" button and the nested commits and files.
   - Remove their state (`openTasks`, `openCommits`, `dialog`) and what only they use.
2. **The empty note.** "No commits in the last 14 days" shows when every repository answered, none failed and there
   are no tasks, whether or not files are uncommitted.
3. **`CommitDialog`.** Nothing else uses it (`git grep CommitDialog`).
   - Delete `src/components/codetrail/CommitDialog.tsx`.
   - Delete its cases in `src/components/__tests__/PathsReadLeftToRight.test.tsx`; `TaskReview`'s path cases stay.
   - Delete the CSS that only the removed rows use (`.it-commit`, `.it-file`, `.it-sha`, `.it-task__more`,
     `.it-section`, nested lists). Keep what `.it-task` and `TaskReview` use.
4. **The contract.** In `.ade/context/code-trail.md`, "Task trail (stories IT1 and TT1)" becomes "(stories IT1, TT1 and
   TT3)". It says the view lists only tasks, and that uncommitted files are in the Code trail and Recent. The bullets
   on "Not committed yet", "Show commits" and `CommitDialog` go.

## Decisions (coordinator defaults; the owner can change them)
- **Uncommitted work is not a task.** It stays in the Code trail and Recent. A row for work not yet committed, opening
  a review of its working-tree diff, would be its own story.
- **No commit view in the Task trail.** The review lists the task's files, each diff under its commits' short sha and
  subject (TT1). That is where a task's commits show.

## Acceptance criteria (`src/components/codetrail/__tests__/TaskTrail.test.tsx`)
| AC | Criterion | Test |
|---|---|---|
| 1 | With uncommitted files and tasks, the view shows the task rows. It shows no "Not committed yet" region, no file path and no `.it-file` | `tt3_tasks_only` |
| 2 | No task row has a "Show commits" control or any `aria-expanded` element. A click on a row opens `TaskReview` on that task, and Enter does too | `tt3_tasks_only` |
| 3 | With uncommitted files and no commits, the view says "No commits in the last 14 days" | `tt3_empty_note` |
| 4 | `CommitDialog.tsx` is gone, nothing imports it, and the IT1 and TT2 tests that used it are removed or moved to `TaskReview`. The other IT1, TT1 and TT2 tests pass unchanged | `tt3_no_commit_dialog` (`import.meta.glob` finds no `CommitDialog` module) and the suite |

## Out of scope
A row for uncommitted work. Any change to `TaskReview`, `trail_tasks` or the other views.

## Verification (reviewer, 2026-12-17, on 5375caf over origin/main 203484b)
Local (the reviewer, in this worktree; the disk is nearly full so no `npm ci` or cargo):
- `npx tsc --noEmit`: exit 0.
- `npm test`: exit 0; 202 files, 1769 tests passed. (One earlier run printed one unhandled error from `rightPanel.test.ts` with all tests passing; the rerun had none.)
- `npm run perf:check`: exit 0; startup JS 883564 of 942581 bytes.

From CI on PR #236 (run 50019967124): Backend (cargo test), Backend on Windows, Frontend (typecheck, test, build), Linux
installer, Mobile (typecheck, test, export), Relay (cargo test) and Windows installer all pass. Backend on macOS was
cancelled once (no runner in 15 min; not a pass); the reviewer re-ran that job and it passed (2m22s). The `ade-hook` test
runs in the Backend jobs (`ci.yml`). The cargo, relay, mobile and ade-hook lines were not run locally.

AC to test: 1 and 2 `tt3_tasks_only` (two cases), 3 `tt3_empty_note`, 4 `tt3_no_commit_dialog` plus the suite.
Review (medium): in scope (no `TaskReview` or `trail_tasks` change; only the `TaskReview` test case rewritten). Enter's
`preventDefault` stops the button's own click, so Enter plus click does not fire twice; focus returns to the row. No removed
CSS is used by `TaskReview`. No material finding. Low: `TaskReview.tsx:64` comment still says "in `CommitDialog`'s layout";
`onOpen` is an unused optional prop.
