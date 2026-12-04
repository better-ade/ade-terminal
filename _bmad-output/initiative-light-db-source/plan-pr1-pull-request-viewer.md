---
title: 'PR1: a read-only pull request viewer beside the session'
type: 'feature'
ticket: 'PR1-pull-request-viewer'
created: '2026-12-04'
status: 'built'
baseline_revision: '37abbcb'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The owner wants to review a session's open pull requests (files and diff) beside the agent, and comment on diff lines into a prompt, without leaving ADE and without anything posted to GitHub.

**Approach:** The story PR1 (owner-approved 2026-12-03, read-only) is the plan: a "Pull requests" view beside "Code trail" in the right panel, read through the user's `gh` (`pr list`, `pr view`, `pr diff` only), opening a PR in the CT8 dialog with CT10's comment flow; the prompt names the PR.

## Boundaries & Constraints

**Always:** the backend runs `gh` only with an argument list (no shell), and only when its first two arguments are `pr list`, `pr view` or `pr diff` (an allowlist checked before spawn); the repo `owner/name` is derived in the backend from a registered trail root's git remote and checked; PR numbers are positive integers; `GH_PROMPT_DISABLED=1`; a time limit. Tests mock `gh` (a fake script), never the real one.

**Never:** approve, merge, comment-post, `gh api`, closed PRs, inline GitHub review comments that need `gh api` (deferred: the allowlist excludes it; review summaries from `pr view --json reviews` show instead).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Session repos | ledger repos A, B | PRs of A and B, grouped | none |
| No session | folder repo only | PRs of the folder repo | none |
| Mine / All | PRs by me and others | Mine: mine only; All: all, mine first | none |
| Not allowed | `pr merge`, `api`, `pr comment` | refused before spawn | Err, gh never runs |
| Bad repo/number | `-R`, `a/b/c`, `../x`, 0 | refused | Err |
| gh missing | no binary | "GitHub CLI (gh) isn't installed" + command | message, not an error |
| Signed out | gh says `gh auth login` | "Run gh auth login" | message, not an error |
| Not GitHub | remote elsewhere / none | repo says "No GitHub remote" | note |

</frozen-after-approval>

## Code Map

- `src-tauri/src/pull_requests.rs` (new) -- allowlist, `GhCall` args, `run_gh` (spawn + `git::finish`), remote parsing, `pr_list` / `pr_view` / `pr_diff` commands.
- `src-tauri/src/git.rs` -- make `finish` `pub(crate)` (reuse its time limit + pipe reading); no behaviour change.
- `src-tauri/src/code_trail.rs` -- `TrailRegistry::root` to `pub(crate)`: a PR command's root must be registered for the tab (linked, added or ledger).
- `src-tauri/src/lib.rs` -- `find_command("gh")` locates gh; register the three commands.
- `src/lib/pullRequests.ts` (new) -- types, `parseDiff` (per-file display text + line map), `PR_REFRESH_MS`.
- `src/lib/linePrompt.ts` -- `LineComment.pr?`; `formatPrompt` heads a PR comment `PR #97 (repo) path:41-48`.
- `src/components/codetrail/PullRequests.tsx`, `PullRequestDialog.tsx` (new) -- list, dialog (PopupDialog + CodeView + LineComments + PromptTray).
- `src/components/codetrail/TrailPanel.tsx` -- tablist Code trail | Pull requests; CodeTrailTab stays mounted (hidden) so its roots and ledger stay registered.
- `src/components/codetrail/CodeTrailTab.tsx` -- `onRepos` callback: ledger repos when a session is known, else `own`.

## Tasks & Acceptance

**Execution:**
- [ ] Rust tests first: pr1_read_only (allowlist, refusal before spawn, every call's args, source scan), repo/number checks, remote parsing, pr1_gh_missing (missing / signed out), list mine/all merge with a fake gh.
- [ ] vitest: pr1_list_session_repos, pr1_mine_all, pr1_opens_dialog, pr1_prompt_format, pr1_gh_missing, pr1_read_only (only pr_* commands invoked).
- [ ] `.ade/context/pull-requests.md`; a line in `code-trail.md`'s CT10 section.

**Acceptance Criteria:** the story's six, each named by its test.

## Implementation Notes

- Checkpoint 1 not held: the story is owner-approved (ADE rules: an approved story is the plan); the builder implements directly rather than via a further subagent (it holds the investigation).
- Defaults: Mine first; refresh on open and every 60 s; remote upstream, then origin, github.com only; gh run with an argument list, 30 s limit, diff capped at 8 MB; the diff opens as its own model (`<root>/.pr-<n>/<path>.diff`) so it never shares an open tab's model.
- Deferred: GitHub's inline review comments (they need `gh api`, outside the allowlist); pending prompt comments are kept only while the dialog is open.

## Plan Change Log

## Review Triage Log

Quick review (one pass, 2026-12-04):
- Fixed: a tab switch on the Pull requests view asked `pr_list` for the previous tab's roots (unregistered for the new tab; a lasting error when the roots matched). TrailPanel now keeps the reported repos with their tab. Test: `pr1_list_session_repos: after a tab switch, the list never asks for the previous tab's repositories`.
- Fixed: a repo with no GitHub remote now reads "No GitHub remote" (the backend's message, as the matrix says). Test: `pr1_gh_missing: a repo without a GitHub remote says so`.
- Fixed: the dialog shows the gh hint (`gh auth login`, `brew install gh`) when `pr_view`/`pr_diff` fails signed out or missing (shared `GhNote`). Test: `pr1_gh_missing: signed out while a PR is open, the dialog shows gh auth login`.
- Deferred: pending comments are dropped when the dialog closes or the tab switches (same scope as the dialog; noted above).
- Deferred: `finish` may call a diff that ends right at the 30 s limit a timeout; SSH host aliases and `insteadOf` rewrites read as "No GitHub remote" (github.com only, as planned). `PrView.mine` is always false (unread).
- Not a finding: the story file lives in the main checkout (`~/Project/ade-terminal/_bmad-output/...`), not the worktree; `.ade/knowledge/developer.md` is the builder's own knowledge line.

## Verification

**Commands:**
- `CARGO_TARGET_DIR=~/Project/ade-terminal/src-tauri/target cargo test --lib -- pull_requests` -- pass
- `npx vitest run src/components/codetrail src/lib` (touched files) and `npx tsc --noEmit` -- pass
