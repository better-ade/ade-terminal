# CV6: drag the divider between the file list and the diff

Status: **Approved** (owner, 2026-12-01: "I want to be able to adjust the height or the vertical divider here", with a
screenshot of the Changes panel's file list above a diff). Rules marked *(default)* are the coordinator's; the owner
can change them.
Risk: **low** (front end only, no IPC, no permission). Verification: the command in `docs/architecture.md`, "In force".
Depends on: CV1. Works the same with CV4's sections and next to CV5's popup.

## Why
The file list is fixed at `max-height: 40%` of the panel (`src/components/changes/ChangesPanel.css:105-113`, `.cv-list`).
With many changed files the list scrolls in a small box. With a long diff, the diff gets too little room. Nothing lets
you trade one for the other.

## The idea
- A **horizontal divider** (a 6 px drag strip, `cursor: row-resize`) sits on the border between the file list and the
  diff (`.cv-body`). Dragging it up or down changes the list's height. The diff takes the rest.
- Limits: the list is at least about 3 rows tall (`LIST_MIN_PX`, 96) and the diff at least `DIFF_MIN_PX` (160). The
  divider never goes past either. When the panel shrinks, the list shrinks to keep the diff's minimum.
- The height is kept as a **fraction of the panel** *(default)*, so it fits after the window is resized. It is
  remembered in `localStorage` under `ade-changes-list-split`. The first time, it is 40%, today's height.
- **Double-click** the divider to go back to 40%.
- **Keyboard:** the divider is focusable (`role="separator"`, `aria-orientation="horizontal"`, `aria-valuenow` as a
  percentage). ↑ and ↓ move it 16 px, and Home and End jump to the limits.
- With no file selected, there is no diff yet, so the list uses the panel's full height and the divider is hidden.
- The drag code follows the existing pattern in `src/components/Scratchpad.tsx` (`onDragStart` with `row-resize` on
  the body, `user-select: none` while dragging, cleanup on mouseup, window blur and `visibilitychange`). That cleanup
  matters: a drag that ends outside the window must not leave the cursor stuck.
- Monaco resizes with the diff (it already uses `automaticLayout`, or calls `layout()` on resize when it doesn't).

## Acceptance criteria (each named by its test)
1. **cd_drag_resizes** (vitest): dragging the divider down makes the list taller and the diff shorter, and up does the
   reverse.
2. **cd_limits** (vitest): the list never goes below 96 px and the diff never below 160 px. Shrinking the panel keeps
   the diff's minimum.
3. **cd_persist** (vitest): the fraction is saved to `ade-changes-list-split` and restored when the panel reopens.
   Double-click resets it to 40%.
4. **cd_keyboard** (vitest): the separator has its ARIA role, orientation and value. ↑ and ↓ move it, and Home and End
   jump to the limits.
5. **cd_drag_cleanup** (vitest): mouseup, window blur and `visibilitychange` all end the drag and reset the body's
   cursor and `user-select`.
6. **cd_no_diff** (vitest): with no file selected, the divider is hidden and the list fills the panel.
7. **cd_budget** (`npm run perf:check`): nothing is added at startup.

## Out of scope
Resizing the panel's width (the right slot already has its own handle); a divider inside the popup (CV5).
