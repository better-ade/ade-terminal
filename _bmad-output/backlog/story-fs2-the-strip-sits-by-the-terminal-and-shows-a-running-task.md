---
type: story
title: "FS2: the sub-terminal strip sits by the terminal, shows a running task, and closes only from a menu"
parent: ""
covers: []
after: [FS1]
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# FS2: the sub-terminal strip sits by the terminal, shows a running task, and closes only from a menu

Status: **Done** (2026-12-14, PR #221; the gate is in `.ade/session.md`). Asked for (owner, 2026-12-14, on a picture of the strip:
"move this to the terminal panel (left of the preview panel)", "add an animation that it's running a task", and "remove
the sub agent tab close and just have a right click close (defensive)" so that it isn't closed by accident).
Risk: **medium** (layout and display only, as FS1; no new IPC, process or permission). Verification: the command in
`docs/architecture.md`.

Defaults the coordinator applied (the owner can change them):
- The strip is left of every docked panel (Code trail, Preview, Changes, Artifact), not only Preview: one place.
- "Running a task" is the agent state `working` the strip already reads. A plain command with no agent shows nothing new.
- Delete on a focused entry opens the same menu instead of closing, so one key never closes and the keyboard keeps a route.
- ⌘W and ⌘⇧W still close the sub-terminal in sight, as before. A running program still gets the confirm.

## Today
FS1 put the strip last in the window's row, right of the docked panel, so a docked panel separates it from the
terminals it switches. A working agent's icon bobs by 2 px and carries a still 7 px ring, which is easy to miss.
Every sub-terminal has a ×, shown on hover and always on the selected entry: one click closes it, at once when idle.

## Change
1. `App.tsx` mounts `SubTerminalStrip` right after the terminal area and before the docked panels. Width rules stay.
2. A working agent's mark is a ring around the mascot whose arc turns while the agent works; the mascot still bobs
   inside it. The ring does not take the pointer, so the entry's tooltip (name and folder) still shows.
3. With `prefers-reduced-motion: reduce` nothing moves: the ring is whole and still. `needsYou` keeps its filled dot.
4. The × is gone. Right-click on a sub-terminal opens the app's `ContextMenu` with one item, Close <name>; the tab's own
   terminal has no menu. `ContextMenu` moves in when it would leave the window (the strip can be at its right edge).

## Acceptance criteria (vitest)
1. `fs2_strip_left_of_docked_panel` (`SubTerminalStrip.vertical.test.tsx`): with Changes, then Preview docked, the
   strip is the terminal area's next sibling and comes before the panel.
2. `fs2_docked_panel_layout` (`sidePanelLayout.test.tsx`): the same with the Code trail docked; the panel keeps its
   width rules and the minimums fit the default window.
3. `fs2_ring_turns_while_working`: a working view has the ring in an animating icon, and the stylesheet turns the
   ring and bobs only the mascot; an idle view has no ring.
4. `fs2_ring_still_under_reduced_motion`: the ring shows, the animating class does not, and the stylesheet's
   reduced-motion rule stops both animations.
5. `fs2_no_close_button` (`SubTerminalStrip.test.tsx`): no entry has a button; a click or middle click never closes.
6. `fs2_right_click_closes`: the menu names the sub-terminal; only its Close asks to close; the own entry has no menu.
7. `fs2_delete_opens_the_menu`: Delete closes nothing and focuses Close; Escape gives the focus back to the entry.
8. `fs2_menu_stays_in_the_window` (`ContextMenu.test.tsx`): near the right and bottom edges the menu moves in to fit.
9. FS1's other tests stay green, its × step now through the menu.
10. `fs2_escape_closes_while_the_owner_redraws` (`ContextMenu.test.tsx`): one Escape closes the menu even when the app's
    own Escape handler redraws the strip during the press (issue #222, found while taking the PR's pictures).

## Context store
`.ade/context/terminal-open.md`: the strip's mount point, the working mark and how an entry closes. `pane-busy.md` (who
sends `request-close-view`) and `reveal.md` (`ContextMenu`) follow.

## Not in this story
- The top tab bar's agent dot, the Fleet cards, the phone remote.
- An animation for a plain command with no agent.
