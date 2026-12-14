---
type: story
title: "HP1: the Code trail lists the hub's projects"
parent: ""
covers: []
after: []
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# HP1: the Code trail lists the hub's projects

Status: **Done** (2026-12-10, PR #209, released in 0.38.0; the gate is in `.ade/session.md`). Asked for (owner, 2026-12-10: "add projects that was touched by this hub here", with a screenshot of the docked
Code trail on a hub tab). Risk: **medium** (front end only; no new root, so the access registry is unchanged; if the
build needs a new root or command, risk goes to **high** and the owner is asked first). Review: the build's quick review
on the smaller model. Verification: the command in `docs/architecture.md`.

Defaults the coordinator applied (the owner can change them):
- The group shows only at a hub (the CT5a hub condition: `<dir>/ACCESS.md` is a regular file, `hub: true`).
- Only roots CT5a or the ledger already registered are listed. Nothing is added.
- "Touched" means a session in any pane of the tab edited a file in that repo.

## Today
In ledger mode (story CT9) the trail shows one section per ledger repo and no more. At a hub that is the hub repo
alone, plus "N edited files outside the repositories the trail can read" and "Other changes in these repos (n)".
`.ade/context/code-trail.md`, "This session's edits":

> Otherwise ledger mode: one section per ledger repository (no added sections, no Add repository…) ... the rest of the
> linked and added repositories' changes behind a collapsed "Other changes in these repos (n)"

The hub's project repos are already registered as linked roots (CT5a reads `projects/*/ACCESS.md`, then
`ops/*/ACCESS.md`; `RELATED_MAX` 12, the rest in `overflow`). They feed only the collapsed "Other changes", so they
never show as repos.

The hub's focus agents run in sub-terminals of the hub tab, each in one project. The ledger watch already covers
them: `TrailPanel` passes `ptyIds` from `allTabPanes(tab)` (every view, own and sub-terminals), capped at 64
(`session_ledger_watch`). A sub-terminal not yet shown has no `ptyId`, so it is skipped until it starts. **The watch
needs no extension, so the risk stays medium.**

## Change
1. At a hub in ledger mode, a **Projects** group sits under the ledger sections. One collapsed row per linked repo:
   its name, branch, `via` (the ACCESS.md that named it) and its uncommitted change count.
2. Expanding a row lists its changed files as the folder view does, with the same open and diff behaviour.
3. A repo that a ledger file lives in is marked **touched** and listed first; the rest follow in registry order. A
   touched repo shows once: in its ledger section and in Projects, marked, not twice as a list of files.
4. Repos in `overflow` are not rows; the group says "N more not shown" (no access to them is given).
5. "Other changes in these repos" no longer repeats a repo the group lists.
6. Outside a hub, and in folder view (no sessions), nothing changes.

## Acceptance criteria (vitest)
1. `hp1_projects_group_at_hub` (`src/components/codetrail/__tests__/CodeTrailProjects.test.tsx`): a hub in ledger mode
   with two linked repos shows a "Projects" group with one collapsed row each (name, branch, `via`, change count).
2. `hp1_no_group_off_hub`: a non-hub folder in ledger mode and the folder view show no Projects group.
3. `hp1_expand_lists_changes`: expanding a row lists that repo's changed files; a click opens one as in the folder view.
4. `hp1_touched_first`: a repo with a ledger file is marked "touched" and listed before the untouched ones.
5. `hp1_sub_terminal_edit_counts`: a ledger from a sub-terminal's PTY (a pane outside the own view) marks its repo
   touched.
6. `hp1_overflow_not_listed`: with `overflow` repos, the group says "N more not shown" and lists none of them.
7. `hp1_others_not_repeated`: "Other changes in these repos" omits a repo the group already lists.
8. `hp1_no_new_roots` (`src-tauri/src/code_trail.rs` test module): the registry after `trail_open` and `set_ledger`
   holds the same roots as before this story, and `trail_read` still refuses a path in an unregistered root.

## Context store
Update `.ade/context/code-trail.md`, "This session's edits" (the ledger-mode bullet): at a hub, a Projects group.
`.ade/context/session-ledger.md` is unchanged (the watch and roots are not touched).

## Not in this story
- Adding a repo that no ACCESS.md names (Add repository stays a folder-view feature).
- Showing which focus agent touched which repo (a repo is touched by any pane of the tab).
- A watch that refreshes when an ACCESS.md changes (CT5a's open item).
