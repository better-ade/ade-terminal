# CT13: the stacked panel keeps the open file readable

Status: **Approved** (owner, 2026-12-08: "this is broken", with a screenshot of the docked Code trail panel on 0.33.0,
then "I don't see the file open where I can put comments to prompt"). A bug fix. Rules marked *(default)* are the
coordinator's; the owner can change them.
Risk: **low** (front end, CSS and layout only, no IPC, no permission). Verification: the command in
`docs/architecture.md`, "In force".
Depends on: CT7 (the docked panel), CT11 and CT12 (built on CT12's branch).

## The bug (0.33.0, the docked panel at 700 px wide or less, so stacked)
1. **The file view is crushed.** The tree takes up to 40% of the height, the Trace column up to 40% and never shrinks
   (`flex-shrink: 0`, its pane `min-height: 120px`), and the file view's three bars take most of the rest: the code,
   where comments are added, is a line or two, partly under the Trace column.
2. **The Trace column is 300 px wide, not the panel's width.** The stacked rules (`@container ct-panel`,
   `src/components/codetrail/CodeTrail.css:103-108` in v0.33.0) come before the base `.ct-trace` rule (`:133`), so
   at equal specificity the base `width: var(--ct-trace-w, 300px)` and `border-left` win.
3. **The folder line above Explorer is a sliver.** `.ct-tab__folder` (`:4`) has `overflow: hidden`, so in the
   height-capped tree it shrinks to a few pixels; only the tops of its letters show.

## The fix
- The stacked rules win: the `@container ct-panel` block moves after every rule it overrides *(default: to the end of
  `CodeTrail.css`)*.
- **The file view first** *(default)*: stacked, the file view's code area keeps at least 160 px (CV6's and CT11's
  `DIFF_MIN_PX`). The Trace column gives way first: at most 30% of the tab's height, shrinkable to its header, its
  content scrolling inside. Then the tree, by CT11's clamp.
- Stacked, the Trace column spans the panel's width, with no left border.
- The folder line keeps its height (`flex-shrink: 0`); the tree scrolls instead.
- Side by side (a panel wider than 700 px) and the `codetrail` tab do not change.

## Acceptance criteria
Tests in `src/components/codetrail/__tests__/CodeTrailStacked.test.ts(x)`. jsdom has no layout or container queries,
so the CSS criteria read the stylesheet; the builder may add a measured check if the repo already has a way.
1. **ct13_rules_win**: in `CodeTrail.css`, each selector inside `@container ct-panel` comes after that selector's
   base rule.
2. **ct13_file_first**: the stacked rules give `.ct-trace` a `max-height` of 30% and let it shrink (`flex-shrink`
   above 0, `min-height: 0`), and its pane no `min-height` above 0 when stacked; the file view's code area has
   `min-height: 160px` when stacked.
3. **ct13_trace_width**: stacked, `.ct-trace` has `width: auto` and no left border, and these win over the base rule
   (follows from 1; tested on its own).
4. **ct13_folder_line**: `.ct-tab__folder` has `flex-shrink: 0`.
5. **ct13_side_by_side_same**: the rules outside the container query are unchanged but for the folder line's
   `flex-shrink` (a snapshot of those rules, or a diff check against CT12's).
6. **ct13_budget**: `npm run perf:check` passes.
7. **ct13_tray_visible** (fix round): stacked, `.ct-prompt__text` has a px `max-height`; side by side, none.
8. **ct13_trace_head** (fix round): stacked, `.ct-trace__head` is `position: sticky` at `top: 0`, above the content,
   on the column's background; side by side, not sticky.
9. **ct13_clamp_keeps_code** (fix round): stacked, with a prompt tray, the divider's End and a drag stop with the code
   area at 160 px or more and nothing past the tab's bottom (CT11's approach: mocked rects); side by side, CT11's clamp
   is unchanged. CT11's own tests pass unchanged.

The reviewer also opens the built CSS with the panel's markup in a real browser at 360 x 600 px, with a file open, a
name traced and a trail step, and records the code area's height (at least 160 px) and the Trace column's width (the
panel's).

## Fix round (coordinator's defaults, 2026-12-08)
Three regressions the first build introduced, fixed in this story:
1. **The prompt tray stays in view stacked.** The file view's minimum is its content's height, where the tray's 40%
   cap can't apply, so a long prompt pushed the tray out of the panel. Stacked, `.ct-prompt__text` has
   `max-height: 96px`.
2. **The Trace header stays visible while its column has room.** Stacked, `.ct-trace__head` is sticky at the top of
   the scrolling column, on the column's background (`--bg-secondary`).
3. **CT11's clamp keeps the code area's 160 px.** Stacked, the space the tree shares with the file view also leaves
   out the file view's bars and prompt tray (`.ct-tab__main` less `.ct-tab__body`), so a full drag or End no longer
   pushes the code area under 160 px. The ResizeObserver also watches `.ct-tab__body`. Side by side is unchanged
   (the tab less the Trace column's width).

## Out of scope
A bigger rework of the stacked layout (tabs for tree, file and Trace); the panel's own width; the Pull requests tab;
comment features.

## Contract
`.ade/context/code-trail.md`, the docked panel (CT7): one bullet, stacked, the file view keeps 160 px for code, the
Trace column gives way first (at most 30%), then the tree.
