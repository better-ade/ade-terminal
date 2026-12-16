---
type: story
title: "FS4: the sub-terminal strip goes back on top, as tabs"
parent: ""
covers: []
after: [FS3]
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# FS4: the sub-terminal strip goes back on top, as tabs

Status: **Done** (2026-12-16). Reviewer's gate green on cb07f1b: all 8 verification lines exit 0 (tsc clean; npm test 198 files, 1739 tests; src-tauri cargo 591 passed, 3 ignored; relay 9 passed; mobile tsc + jest 6 passed; ade-hook check clean, test 102 + 9 passed; perf startup JS 883531 of 942581 bytes). With the source files reverted to 656f1c6, 9 FS4 tests fail (strip_on_top x2, docked_panel_layout, entry_in_one_row, keys x2, more_left_and_right x2, fade_rules). Built: Approved by the owner, 2026-12-16, on a
picture of the vertical strip: "let's just put this back as a tab on the top again". Risk: **medium** (layout and
display only, as FS1 to FS3; no new IPC, process or permission). Review: the build's quick review on the smaller
model. Verification: the command in `docs/architecture.md`.

Defaults the coordinator applied (the owner can change them):
- "On the top" is where the strip was before FS1: across the top of the terminal area, under the window's tab bar and
  above the terminal. Docked panels keep their full height beside it.
- Everything FS1 to FS3 added stays: the mascot, the working ring, the waiting dot, the lead's crown and glow, the
  typed-command marks, right-click Close (no ×), the tooltip, ⌘[ and ⌘].
- An entry is one row: the mascot, then the name, which truncates.
- The tab's own terminal stays first and pinned, then a short divider, then the others, which scroll sideways. The
  edge that hides entries fades, as FS3's top and bottom edges do now.

## Today
`App.tsx` mounts `SubTerminalStrip` after the terminal area and before the docked panels (FS2). It is a vertical
`tablist`, `SUB_TERMINAL_STRIP_WIDTH` (64 px) wide. Each entry has the mascot over its name. The scroller sets
`data-more-above` and `data-more-below` from `scrollTop` (FS3). Before FS1, `App.tsx` mounted the strip inside the
terminal area's column, above the content (`b1f5ebc^:src/App.tsx`, line 406).

## Change
1. `App.tsx` mounts `SubTerminalStrip` in the terminal area's column again: first, then story 9's
   `SubTerminalTypedNotice`, then the content. Nothing sits between the terminal area and the docked panels.
2. The strip is a horizontal `tablist` (`aria-orientation="horizontal"`) with no fixed width. Its height stays small
   and fixed. `SUB_TERMINAL_STRIP_WIDTH` goes, along with the width it took from the row.
3. An entry is a row: the mascot, then the name, which truncates at a maximum width with the full name in the
   tooltip. The selected entry's accent bar runs along its bottom edge.
4. The own entry is pinned at the left, then a short vertical divider, then the scroller. The scroller scrolls
   sideways with no scrollbar. It sets `data-more-left` and `data-more-right` from `scrollLeft`, on scroll, on resize
   and when entries are added or removed. The stylesheet fades the edge that hides entries (24 px), and both edges
   when both do.
5. Arrow left and right move the roving focus (up and down still work), and so do Home and End.
6. The strip shows only while the tab has a sub-terminal, as now.

## Acceptance criteria (vitest)
1. `fs4_strip_on_top` (`SubTerminalStrip.vertical.test.tsx`, renamed to suit): with a sub-terminal the strip is a
   horizontal `tablist` inside the terminal area, before the notice and the content. The terminal area's next sibling
   is the docked panel.
2. `fs4_docked_panel_layout` (`sidePanelLayout.test.tsx`): with the Code trail docked the panel keeps its width rules.
   The row's minimums fit the default window without the strip's width.
3. `fs4_entry_in_one_row`: each entry has the mascot, then the name. A long name truncates and its full text is the
   tooltip.
4. `fs4_more_left_and_right`: with the scroller's sizes stubbed, at the start only `data-more-right` is set, in the
   middle both, at the end only `data-more-left`. A scroll event updates them, and adding entries until they
   overflow sets `data-more-right` without a scroll.
5. `fs4_fade_rules`: the stylesheet masks the right edge for `data-more-right`, the left for `data-more-left`, and
   both for both.
6. `fs4_keys`: arrow right and left move the roving focus, and Home and End go to the ends. ⌘[ and ⌘] still switch
   views.
7. FS1's, FS2's and FS3's other tests stay green, changed only where they assumed a vertical strip. That covers the
   marks, the ring, the reduced-motion rules, the lead, right-click Close and the flash.

## Context store
`.ade/context/terminal-open.md`: the strip's mount point (the top of the terminal area), its orientation, and the
scroller's two flags, now left and right.

## Not in this story
- Moving the strip into the window's own tab bar, or marking the lead there.
- The Fleet cards and the phone remote's list.
- Dragging to reorder entries.
