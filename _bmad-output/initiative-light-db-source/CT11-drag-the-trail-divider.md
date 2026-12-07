# CT11: drag the divider between the trail's file tree and the file view

Status: **Approved** (owner, 2026-12-08: "make it movable", with a screenshot of the docked Code trail panel: the
repositories tree squeezed above "Pick a file to read it whole, its changes marked."). Rules marked *(default)* are the
coordinator's; the owner can change them.
Risk: **low** (front end only, no IPC, no permission). Verification: the command in `docs/architecture.md`, "In force".
Depends on: CT7 (the docked panel). Follows CV6's divider (`src/components/changes/ChangesPanel.tsx:345-410`).

## Why
In a docked panel narrower than 700 px the tree is stacked above the file view and capped at 40% of the height
(`src/components/codetrail/CodeTrail.css:103-105`). With several linked repositories it scrolls in a small box while
the empty file view below takes the rest. Side by side (a wider panel), the tree is a fixed 300 px
(`CodeTrail.css:3`). Nothing lets you trade one for the other.

## The idea
- A **divider** (a 6 px drag strip) sits on the border between the tree (`.ct-tab__side`) and the file view
  (`.ct-tab__main`). It follows the layout the CSS chose:
  - **Stacked** (the panel's `ct-panel` container query, ≤ 700 px): horizontal, `cursor: row-resize`. Dragging changes
    the tree's height; the file view takes the rest. Kept as a **fraction** of the tab's height *(default)*, remembered
    in `localStorage` under `ade-trail-side-split`. The first time it is 40%, today's cap.
  - **Side by side**: vertical, `cursor: col-resize`. Dragging changes the tree's width. Kept in **px** *(default)*,
    remembered under `ade-trail-side-width`. The first time it is 300 px, today's width.
- Limits: the tree is at least 96 px and the file view at least 160 px, on either axis (CV6's `LIST_MIN_PX` and
  `DIFF_MIN_PX`). When the panel shrinks, the tree gives way first, so the file view keeps its minimum.
- **Double-click** the divider to go back to the default (40% or 300 px).
- **Keyboard:** the divider is focusable (`role="separator"`, `aria-orientation` matching the layout, `aria-valuenow`
  as a percentage). The arrow keys along its axis move it 16 px; Home and End jump to the limits.
- The drag code follows CV6's: `user-select: none` and the cursor on the body while dragging, and cleanup on mouseup,
  window blur and `visibilitychange`, so a drag that ends outside the window doesn't leave the cursor stuck.
- One setting for every trail panel and the old `codetrail` tab *(default)*, like CV6's.
- The Changes panel is not changed. Its constants may be imported from `src/lib/changes.ts`.

## Acceptance criteria (each named by its test, in `src/components/codetrail/__tests__/CodeTrailSplit.test.tsx`)
1. **ts_drag_stacked** (vitest): stacked, dragging the divider down makes the tree taller and the file view shorter,
   and up does the reverse.
2. **ts_drag_side** (vitest): side by side, dragging right makes the tree wider, and left narrower.
3. **ts_limits** (vitest): the tree never goes below 96 px and the file view never below 160 px. Shrinking the panel
   keeps the file view's minimum.
4. **ts_persist** (vitest): each value is saved under its key and restored when the panel reopens. Double-click
   resets it to the default.
5. **ts_keyboard** (vitest): the separator has its role, its orientation for the layout and a value. The arrow keys
   move it, and Home and End jump to the limits.
6. **ts_drag_cleanup** (vitest): mouseup, window blur and `visibilitychange` all end the drag and reset the body's
   cursor and `user-select`.
7. **ts_budget** (`npm run perf:check`): nothing is added at startup (Code trail stays lazy).

## Out of scope
Resizing the panel itself (the right slot already has its own handle); the Trace column's divider when stacked
(`.ct-trace__sep` stays hidden there); moving the panel to another side.
