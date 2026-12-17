---
type: story
title: "TT2: a path that starts with a dot, underscore or ~ reads the right way round"
parent: ""
covers: []
after: [TT1]
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# TT2: a path that starts with a dot, underscore or ~ reads the right way round

Status: **Done** (2026-12-17, reviewer's gate green on e8ade11, on origin/main 051a5da). **Approved 2026-12-17** (the owner: "go", to "3, then 2": this fix, then an ADE Terminal release).

Risk: **medium** (missing risk counts as medium; display only, no IPC, write, process or secret). Review: the build's
quick review on the smaller model. Verification: the command in `docs/architecture.md`.

## Today
Four lists cut a long path at its start, so the file name stays in view: `direction: rtl; text-align: left` on
`.pr-dialog__path` (`src/components/codetrail/CodeTrail.css:221`) and `.tab-switcher__path` (`src/index.css:658`).
Under `rtl`, the Unicode bidi rules move a path's leading neutral characters to its other end. Rendered in Chrome
(headless, 2026-12-17):

| Path | Shows today |
|---|---|
| `.ade/context/code-trail.md` | `ade/context/code-trail.md.` |
| `_bmad-output/backlog/story.md` | `bmad-output/backlog/story.md_` |
| `~/Project/ade-terminal` | `Project/ade-terminal/~` |
| `src/a.ts` | `src/a.ts` (fine) |

The four places:
- `src/components/codetrail/TaskReview.tsx:206` (TT1's Task review file list)
- `src/components/codetrail/CommitDialog.tsx:79` (IT1's commit dialog)
- `src/components/codetrail/PullRequestDialog.tsx:121` (PR1's pull request dialog)
- `src/components/TabSwitcher.tsx:77` (the tab switcher's folder)

## Change
Each of the four puts the path inside `<bdi dir="ltr">`, so the path is laid out left to right in its own isolate
while the span stays `rtl` and still cuts at the start. The CSS is unchanged. In the same Chrome render, every path
above reads as written, and a cut path still shows `…sions/0049-mysql.md`.

## Acceptance criteria (each named by its test)
All four in `src/components/__tests__/PathsReadLeftToRight.test.tsx`. Each renders the component with a path that
starts with `.` (the tab switcher: a folder under the home folder, shown as `~/…`). It checks that the path's span
holds one `bdi` with `dir="ltr"` whose text is the whole path, and that the span has no other text.
1. **task_review_path**: the Task review's file list.
2. **commit_dialog_path**: the commit dialog's file list.
3. **pr_dialog_path**: the pull request dialog's file list.
4. **tab_switcher_path**: the tab switcher's folder.

## Not in this story
- Any other `direction: rtl` text, or a change to how paths are cut.
- A release (the owner asked for one after this; it is its own PR).

## Verification (reviewer, 2026-12-17, e8ade11, after npm ci at the root and in mobile/)

Each line from the repository root, in the build worktree (cold cargo build):

| Line | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npm test` | exit 0, 202 files, 1770 tests passed |
| `cd src-tauri && cargo test` | exit 0, 597 passed, 3 ignored |
| `cd relay && cargo test` | exit 0 (13+2, 153, 14, 32, 5, 11, 72, 38+9 passed; 0 failed) |
| `cd mobile && npx tsc --noEmit && npx jest` | exit 0, 1 suite, 6 tests passed |
| `cd src-tauri && cargo check -p ade-hook` | exit 0 |
| `cd src-tauri && cargo test -p ade-hook` | exit 0, 102 + 9 passed |
| `npm run perf:check` | exit 0, startup JS 883564 of 942581 bytes |

Mutations (the bdi taken out of one site, `PathsReadLeftToRight.test.tsx` run, then `git checkout --`): TaskReview.tsx
failed only `task_review_path`; CommitDialog.tsx only `commit_dialog_path`; PullRequestDialog.tsx only `pr_dialog_path`;
TabSwitcher.tsx only `tab_switcher_path` (each 1 failed, 3 passed). The tree was clean of code changes afterwards.

Review (medium): the diff is one line in each of four components plus the test and this story; no CSS, `title` on the tab
switcher span unchanged, no click target or copy text changed (the bdi is inline inside the same span, and the button
and row keep the text). No finding.

