---
type: story
title: "IT1: the Implementation view shows the code changes per task"
parent: ""
covers: []
after: [RC1]
assignee: ""
specialist: fullstack
risk: medium
hitl: false
---

# IT1: the Implementation view shows the code changes per task

Status: **Done** (2026-12-16). Reviewer's gate green on 6fb3160 (on origin/main 558c8d1): all 8 verification lines exit 0 (tsc clean; npm test 200 files, 1752 tests; src-tauri cargo 596 passed, 3 ignored; relay 266 passed across its suites; mobile tsc + jest 6 passed; ade-hook check clean, test 102 + 9 passed; perf startup JS 883531 of 942581 bytes). All 10 criteria map to named it1_* tests. Built (2026-12-16, on branch `ct-impl-trail`). Approved
2026-12-16 (the owner: "yes please"). Asked for by the owner on a picture of the Code trail at a hub root, where every
repository read "no changes": "can we add an implementation trail where it'll show the code changes made per task".
The owner picked option B on the picker (a task is a story, from its commits) on 2026-12-16 ("pick B"). Risk:
**medium** (a new read-only IPC command and a new view; no write, process, permission or secret). Review: the
build's quick review on the smaller model. Verification: the command in `docs/architecture.md`.

The coordinator applied these defaults, and the owner can change them:
- The view is called **Implementation**. It sits after Code trail: Code trail | Implementation | Pull requests | Recent.
- A task is a story. Commits whose subject names the same story, such as "(story FS4)", are one task, across all the
  trail's repositories. A commit that names no story is a task of its own.
- The window is the last 14 days, with at most 200 commits per repository. Merges are left out.
- Only the repositories the trail lists in full are read: its own, the hub's projects and the added ones. A
  repository the trail knows only from the session's edits shows no commits.
- Work not committed yet sits on top, as "Not committed yet".
- A commit opens in the pull request dialog's layout: its files on the left and the chosen file's diff on the right.

## Today
`TrailPanel` has three views, built from `VIEWS` (`src/components/codetrail/TrailPanel.tsx:28`). Code trail and Recent
show only what differs from `HEAD`, so committed work leaves the trail. The trail's git reads run only `status`,
`diff`, `show`, `rev-parse` and `ls-files` (`code_trail.rs` `SUBCOMMANDS`, checked by `ct_read_only`).
`TrailRegistry::access` tells a root the tab has in full (`linked` or `added`) from one it has only through the
ledger. `PullRequestDialog` shows a PR's files on the left and one file's unified diff on the right
(`parseDiff`, `diffMarks`).

## Change
1. **Backend: `src-tauri/src/task_trail.rs`.** Git runs only through `git::run`, and only `log`, `show` and
   `rev-parse`.
   - `trail_tasks({ tabId, root })` returns `{ commits: TaskCommit[], capped }` for a root the tab has in full.
     Anything else is refused with "Not a repository of this Code trail: <root>", and no git runs.
     - `TaskCommit` is `{ sha, when, subject, story, files }`.
     - `story` is the id in the subject's "(story X)", or null. It is matched case-insensitively on "story". The id is
       1 to 32 characters from letters, digits, `.` and `-`.
     - `files` is `{ path, oldPath, added, removed, binary }[]`, from `--numstat -M`.
     - The command reads `git log --no-merges --since=14.days -n 200`. `capped` is true when 200 commits came back.
   - `trail_commit_diff({ tabId, root, sha })` returns `{ diff, truncated }`: the commit's patch from
     `git show --format= --patch -M --no-color --no-ext-diff --no-textconv <sha>`, cut at 2 MB.
     - The root rule is the same as above.
     - `sha` must be 7 to 40 hex characters, and must name a commit in that root (`rev-parse --verify <sha>^{commit}`).
2. **Grouping (frontend, `src/lib/taskTrail.ts`, pure).** `groupTasks(repos)` folds every repository's commits into
   tasks. There is one task per story id, and one per commit with no story.
   - A task holds its commits, newest first, and each one keeps its repository.
   - Tasks are ordered by their newest commit.
   - A task's title is its newest commit's subject. Its totals are its files (unique per repository) and its added
     and removed lines.
3. **View: `src/components/codetrail/TaskTrail.tsx`** (lazy, as the trail's other code is).
   - `TrailPanel` gets the fourth view. It passes the trail's reported repositories, the uncommitted statuses and
     `open`, as Recent does.
   - When the view shows, it asks `trail_tasks` for each repository. It asks again when the trail reports a status
     for that repository, at most once every 2 s.
   - **"Not committed yet"** comes first while the trail has uncommitted files. They open as a click in Recent does.
   - Each task row shows:
     - the story id as a badge, when there is one;
     - the title;
     - the repository names;
     - "N commits";
     - +added −removed;
     - the relative time of its newest commit.
   - Expanding a task shows its commits: short sha, subject and time. Expanding a commit shows its files with +/−.
   - A click on a commit's file opens **`CommitDialog`**, which follows `PullRequestDialog`'s layout and reads only.
     - Header: the subject, the short sha, the repository and the time.
     - The commit's files are on the left. The clicked file is selected, and its diff (from `parseDiff` on
       `trail_commit_diff`) is on the right with `diffMarks`. A cut patch says "Showing the first 2 MB of this commit".
     - Esc or Close closes it, and focus goes back to the row.
   - A repository whose `trail_tasks` fails shows "Can't list <repo>'s commits: <error>" and the others still list.
   - With no commits and nothing uncommitted, the view says "No commits in the last 14 days". A capped repository
     adds "Showing the last 200 commits of <repo>".

## Acceptance criteria
Rust (`task_trail.rs`, on temporary repositories):
1. `it1_lists_commits`: three commits give three `TaskCommit`s, newest first. Each has its sha, time, subject, story
   (`"(story FS4)"` gives `FS4`, `"(Story br1a-h3)"` gives `br1a-h3`, and none gives null) and its numstat files,
   including a rename's `oldPath` and a binary file. A merge commit is left out.
2. `it1_window`: a commit dated 15 days ago is not listed. With 201 commits, 200 are listed and `capped` is true.
3. `it1_roots`: an unknown root and a root the tab has only through its ledger are refused with the message, and git
   is never run (the test's runner records no call).
4. `it1_commit_diff`: a commit's patch comes back. A sha that is not 7 to 40 hex characters, or names no commit in that
   root, is refused. A patch over 2 MB is cut and `truncated` is true.
5. `it1_read_only`: every git call the module makes is `log`, `show` or `rev-parse`, as `ct_read_only` checks.

Vitest:
6. `it1_group_tasks` (`taskTrail.test.ts`):
   - two commits naming FS4, in two repositories, make one task with both repositories;
   - a commit with no story is its own task;
   - tasks are ordered by their newest commit, and the totals count each file once per repository.
7. `it1_view_tab` (`TaskTrail.test.tsx`): the panel's views are Code trail, Implementation, Pull requests and Recent,
   in that order. Implementation lists the mocked tasks with their badge, title, repositories, commit count, +/− and
   time.
8. `it1_uncommitted_on_top`: "Not committed yet" lists the reported uncommitted files above the tasks. A click calls
   `open` with that file, as Recent does.
9. `it1_commit_dialog`:
   - expanding a task and then a commit shows its files;
   - a file click opens the dialog with that file selected and its diff (mocked `trail_commit_diff`);
   - Esc closes it, and focus goes back to the row.
10. `it1_errors_and_empty`:
    - a failing repository shows its "Can't list" line while another still lists;
    - no commits shows "No commits in the last 14 days";
    - `capped` shows the "Showing the last 200 commits" note.

## Context store
`.ade/context/code-trail.md` gets a section "Implementation (story IT1)" covering:
- the two commands and their shapes;
- the root rule;
- the git calls;
- the window;
- the grouping rule.

`docs/perf-budget.json` `mustBeLazy` already holds `src/components/codetrail/`, which covers `TaskTrail` and
`CommitDialog`. It gains `src/lib/taskTrail.ts`, as it lists `src/lib/codeTrail.ts`.

## Not in this story
- A task as an agent session or a to-do item (options A and C on the picker).
- Line comments to a prompt on a commit's diff (CT10's tray).
- Side by side for a commit, search, a filter by story, and a window other than 14 days.
- Commits in repositories the trail knows only from the session's edits.
