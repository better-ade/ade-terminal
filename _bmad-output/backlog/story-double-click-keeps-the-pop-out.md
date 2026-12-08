---
type: story
title: "CT18: a double click keeps the pop-out open"
parent: ""
covers: []
after: []
assignee: ""
risk: low
hitl: false
---

# CT18: a double click keeps the pop-out open

Status: **Approved** (owner, 2026-12-08: "if I double click a file, it should pop out"). Since CT14 a click on a file
in Code trail pops it out, so the first click of a double click opens the pop-out; the second lands on what is under
the pointer by then. Over the dialog that is harmless; over the dim area around it (the outer 5% of the window, where a
docked Code trail's rows end) it closes the pop-out at once. Risk: **low**: one guard in the shared Overlay, covered
by tests. Review: none beyond the verification command. Verification: the command in `docs/architecture.md`,
unchanged.

## Today
`src/components/ui/Overlay.tsx:107-115` closes on any click that starts and ends on the backdrop:

```
      onClick={(e) => {
        rest.onClick?.(e);
        if (!closeOnBackdrop) return;
        // Both ends of the gesture must be the backdrop itself.
        if (e.target !== e.currentTarget) return;
        if (!pressedBackdrop.current) return;
        onClose();
      }}
```

## Change
A click whose `detail` is 2 or more (the second click of a double click, or later) never closes it. A single click on
the backdrop still does; Esc and the close button are unchanged.

## Acceptance criteria
1. `ct18_second_click_stays` (Overlay.test.tsx): a backdrop click with `detail: 2` leaves the overlay open; one with
   `detail: 1` closes it.
2. `ct18_double_click_stays_open` (CodeTrailPopOnClick.test.tsx): a click on a file row pops it out; the second click
   of the double click, on the backdrop, leaves the pop-out open; a later single click on the backdrop closes it.
3. The Overlay tests and CT14's tests pass unchanged.

## Out of scope
A single click still pops out (CT14). No change to the row's own double-click handling.
