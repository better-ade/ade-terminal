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

Status: **Approved** (2026-12-17, the owner: "add a task search on the task trail").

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
