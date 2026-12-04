# Pull requests: a read-only viewer beside the session (story PR1)

Story: `_bmad-output/initiative-light-db-source/PR1-pull-request-viewer.md` (approved 2026-12-03, **read-only**).
Backend `src-tauri/src/pull_requests.rs`; frontend `src/lib/pullRequests.ts`, `src/components/codetrail/PullRequests.tsx`
and `PullRequestDialog.tsx`, shown in the right panel's "Pull requests" view (`TrailPanel.tsx`).

## Read-only: the owner's condition

- The app runs `gh` from one place, `run_gh`, with an argument list (`Command::new(gh).args(..)`, never a shell), and
  only when the first two arguments are in `ALLOWED`: `pr list`, `pr view`, `pr diff`. Anything else is refused before
  a process starts. A test scans the module: one `Command::new`, after the `allowed` check; no other backend file
  looks `gh` up (`find_command("gh")`).
- Arguments come only from `GhCall` (List / View / Diff). The repository is `owner/name` from the root's own git remote
  (`remote.upstream.url`, else `remote.origin.url`, github.com only), checked by `valid_repo`; a PR number is > 0.
- `gh` runs with stdin closed, `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `NO_COLOR=1`, a 30 s limit
  (`git::finish`). A diff over 8 MB is refused.
- Not done, by design: approve, merge, post a comment, `gh api`, closed PRs. Inline GitHub review comments need
  `gh api`, so they are not shown; review summaries (`pr view --json reviews`) are, read-only.
- Adding a `gh` command means changing `ALLOWED` and its tests, and needs the owner's word.

## Commands

| Command | Args (JS) | Returns |
|---|---|---|
| `pr_list` | `{ tabId, root }` | `{ repo: "owner/name", prs: Pr[] }`, open PRs, the user's (`--author @me`) first with `mine: true` |
| `pr_view` | `{ tabId, root, number }` | `Pr` plus `files: {path, additions, deletions}[]`, `reviews: {author, state, body}[]` |
| `pr_diff` | `{ tabId, root, number }` | the unified diff (`gh pr diff --color never`) |

`root` must be registered for `tabId` in the Code trail (`TrailRegistry::root`: linked, added or ledger), else
`Err`. `Pr` = `{ number, title, author, branch, base, draft, review, checks, createdAt, url, mine }`; `review` is gh's
`reviewDecision`; `checks` is `passing | failing | pending | none`.

Errors are `{ kind, message }`: `missing` (no gh), `signed-out` (gh asks for `gh auth login`), `no-remote` (no GitHub
remote), `failed`. The view shows `missing` / `signed-out` as a status note with the command to run, not an error.

## The view

- Repositories: the session's (`CodeTrailTab`'s `onRepos`: CT9's ledger repositories once a session is known, else the
  tab's folder repository). CodeTrailTab stays mounted, hidden, under "Pull requests", so its roots stay registered.
- Mine (default) | All. Refreshed when the view opens and every `PR_REFRESH_MS` (60 s) while it shows.
- A PR opens in the CT8 `PopupDialog`: header, changed files, the selected file's diff (its own model,
  `<root>/.pr-<n>/<path>.diff`; gutter shows the new file's line numbers, a removed line `−old`).
- CT10's comments work on diff lines (`.ade/context/code-trail.md`, "Comments to a prompt"). A comment's range is the
  new file's lines (`parseDiff`'s `at`: a removed line or hunk head names the next new line); the prompt block is
  `PR #97 (stats-arena) path:41-48` (`LineComment.pr`; `repo` is the GitHub name's last part).
