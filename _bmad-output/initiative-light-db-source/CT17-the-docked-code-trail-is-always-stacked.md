# CT17: the docked Code trail is always stacked

Status: **Approved** (owner, 2026-12-08: "make this view default please", with a screenshot of the stacked panel, then
"Always stacked"). Rules marked *(default)* are the coordinator's; the owner can change them.
Risk: **low** (front end only, one CSS condition, no IPC, no permission). Verification: the command in
`docs/architecture.md`, "In force".
Depends on: CT7 (the docked panel), CT11 (the divider), CT13 (the stacked panel keeps the file readable).

## Why
The docked panel stacks the tree above the file view only at 700 px or less
(`src/components/codetrail/CodeTrail.css:216`); wider, the tree sits beside the file. The owner wants the stacked view
at every width.

```
@container ct-panel (max-width: 700px) {
  .ct-tab { flex-direction: column; }
```

## The change
```diff
-@container ct-panel (max-width: 700px) {
+@container ct-panel (min-width: 0px) {
   .ct-tab { flex-direction: column; }
```
- The same rules, in the same place, under a condition that always holds in the docked panel: the cascade is unchanged,
  only when it applies. The tab reads the layout back as its computed `flex-direction` (CT11), so the divider, its
  keys and its remembered fraction (`TRAIL_SPLIT_KEY`) follow with no code change.
- Unchanged *(default)*: the Code trail opened as its own tab (`App.tsx`, outside `.ct-panel`) stays side by side, with
  its remembered width (`TRAIL_WIDTH_KEY`).
- The comments that say "under 700 px" (`CodeTrail.css:102`, `:212`; `CodeTrailTab.tsx:656`) say "always".

## Acceptance criteria
Tests in `src/components/codetrail/__tests__/CodeTrailSplit.test.tsx` (jsdom has no container queries; the CSS is read
as text, as CT11's tests do).
1. **ct17_stacked_any_width**: the panel's query has no width limit (`@container ct-panel (min-width: 0px)`) and makes
   `.ct-tab` a column; no `max-width` query on `ct-panel` remains.
2. **ct17_tab_side_by_side**: outside the panel's query, `.ct-tab` is not a column (the Code trail tab keeps side by
   side).
3. CT11's and CT13's tests pass unchanged, reading the stacked rules from the new query.
