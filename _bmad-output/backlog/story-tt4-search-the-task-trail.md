---
type: story
title: "TT4: search the Task trail"
parent: ""
covers: []
after: [TT3]
assignee: ""
specialist: fullstack
risk: medium
hitl: false
---

# TT4: search the Task trail

Status: **Done** (2026-12-17, the reviewer's gate green on febb159; Approved 2026-12-17, the owner: "add a task search on the task trail").

Risk: **medium**. It is a front-end filter over tasks the view already holds. It adds no IPC command, write, process
or secret.
- Review: the build's quick review on the smaller model.
- Verification: the command in `docs/architecture.md`.

## Today (origin/main dd95a3b, release 0.45.0)
`TaskTrail` (`src/components/codetrail/TaskTrail.tsx`) lists every task of the last 14 days (`TASK_DAYS`), newest
first, with no way to narrow the list. The Explorer already has a filter box: `RepoSections.tsx:706`,
`<input className="ct-filter" type="search" aria-label="Filter files" placeholder="Filter files" …>`.

## Change
1. **A search box** at the top of the Task trail, above the notes and the list:
   `<input className="ct-filter" type="search" aria-label="Search tasks" placeholder="Search tasks" spellCheck={false}>`,
   the same look as the Explorer's filter.
2. **What it matches.** A pure function in `src/lib/taskTrail.ts`, `taskMatches(task, query)`.
   - The query is split on whitespace into words. Case is ignored. Every word must be found somewhere in the task; an
     empty query matches every task.
   - A word is found when it is contained in:
     - the story id;
     - the title;
     - any commit's subject;
     - any repository name;
     - any file path or old path of its commits.
   - A word is also found when any commit's sha starts with it.
3. **The list filters as you type.** The order stays newest first. The notes ("Can't list …", "Showing the last …")
   stay as they are.
4. **No match.** With a query and no matching task, the view says `No tasks match "<query>"`. "No commits in the last
   14 days" shows only when there are no tasks at all, as today.
5. **Esc** in the box clears it and keeps focus in the box. A task found by the search opens `TaskReview` as any task
   does, and focus returns to its row.
6. **The contract.** In `.ade/context/code-trail.md`, the Task trail section names TT4 and describes the box, what it
   matches and the no-match note.

## Decisions (coordinator defaults; the owner can change them)
- **File paths are searched too**, so "which task touched this file?" has an answer. The diff text is not searched.
- **Only the loaded tasks** are searched: the last 14 days, at most 200 commits per repository. No backend change.
- **The query is not kept** when the panel closes or the view changes.

## Acceptance criteria
| AC | Criterion | Test |
|---|---|---|
| 1 | `taskMatches` finds a word in the story id, the title, a commit subject, a repository name, a file path and an old path, ignoring case. A sha matches by prefix only. Every word must match. An empty or blank query matches everything | `tt4_task_matches` (`src/lib/__tests__/taskTrail.test.ts`) |
| 2 | Typing in "Search tasks" leaves only the matching task rows, newest first. Clearing the box shows them all again | `tt4_search_filters` (`TaskTrail.test.tsx`) |
| 3 | With no match, the view says `No tasks match "<query>"` and not "No commits in the last 14 days" | `tt4_search_no_match` |
| 4 | Esc in the box clears it and focus stays in the box | `tt4_search_escape` |
| 5 | A click on a found task opens `TaskReview` on that task; closing it returns focus to the row | `tt4_search_opens_review` |

## Out of scope
Searching diffs or history older than the window, highlighting matches, keeping the query, any change to
`TaskReview` or `trail_tasks`.

## Verification
Run by the reviewer on febb15903ae414a0e0c664e8c591b63055b5c097 (on origin/main dd95a3b), 2026-12-17, each line from the repository root as in `docs/architecture.md`. The coordinator installed mobile's dependencies (`npm ci` in `mobile/`, 818 packages) before line 5.
1. `npx tsc --noEmit`: exit 0.
2. `npm test`: exit 0; 202 files, 1778 tests passed.
3. `cd src-tauri && cargo test`: exit 0; 597 passed, 3 ignored.
4. `cd relay && cargo test`: exit 0.
5. `cd mobile && npx tsc --noEmit && npx jest`: exit 0; tsc clean; 1 suite, 6 tests passed.
6. `cd src-tauri && cargo check -p ade-hook`: exit 0.
7. `cd src-tauri && cargo test -p ade-hook`: exit 0; 102 and 9 passed (the timing test passed first time).
8. `npm run perf:check`: exit 0; startup JS 883564 of 942581 bytes.

AC to test, all confirmed: 1 `tt4_task_matches`, 2 `tt4_search_filters`, 3 `tt4_search_no_match`, 4 `tt4_search_escape`, 5 `tt4_search_opens_review`; 6 the contract names TT4 in `.ade/context/code-trail.md`.
Review (medium, one pass): no high or medium finding. Low: the sticky box colour was not checked in every theme. Builder's three choices (Esc only clears a non-empty box, sticky box, `role="status"` no-match note) accepted. Outside the story: the Explorer's "Filter files" box has no Esc handling.
