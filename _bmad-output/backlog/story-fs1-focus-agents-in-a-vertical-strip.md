---
type: story
title: "FS1: sub-terminals sit in a vertical strip on the right, with an agent icon"
parent: ""
covers: []
after: []
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# FS1: sub-terminals sit in a vertical strip on the right, with an agent icon

Status: **Done** (2026-12-10, PR #210, released in 0.38.0; the gate is in `.ade/session.md`). Asked for (owner, 2026-12-10: "for the focus agents (the ones spawned by the orchestrator agent), put them as a
vertical strip tab on the right side here and put an animating AGENT ICON"). Risk: **medium** (layout and display
only; no new IPC, process or permission). Review: the build's quick review on the smaller model. Verification: the
command in `docs/architecture.md`.

Defaults the coordinator applied (the owner can change them):
- The whole strip moves: one place, no top strip. Plain sub-terminals (no agent) sit in the same vertical strip.
- The icon is the ADE mascot (`AgentMascot`, story MT1) if that story is built; otherwise the same SVG in a shared file.
- The strip is the far right edge of the tab, right of the docked panel (Code trail, Preview, Changes).

## Today
`SubTerminalStrip` (`src/components/SubTerminalStrip.tsx`) is mounted by `App.tsx` above the shown view and renders
only with a sub-terminal: the own view first, then each in `viewOrder`. Entries carry `aria-controls`
(`SUB_TERMINAL_CONTENT_ID`), a roving focus, a flash for views added in the background, a spinner or "!" for a typed
command (story 9), × to close, and the shortcuts ⌘[ and ⌘] (`.ade/context/terminal-open.md`, "Adding and showing").
The right side is `RightPanelFrame` (`rightSideView`, one panel at a time, ADR 0033). Each pane's agent state is in
`agentStatusStore.byPty` (`working`, `needsYou`, `waiting`, `ready`, `finished`; `.ade/context/agent-events.md`).

## Change
1. A tab with a sub-terminal shows its views as a narrow vertical strip at the right edge, outside the docked panel.
   Its width is fixed and small; the terminal area gives way, not the docked panel.
2. Order: own view first, then `viewOrder`. Each entry: the agent icon over a name that truncates; the full name and
   folder on hover (as today's tooltip).
3. The icon animates while any agent in the view is `working`; is still when idle; shows a "waiting for you" mark when
   any is `needsYou` (the most urgent wins, `mostUrgent`). A view with no agent shows a still, dim icon.
4. A click shows that view (as today); × closes it through `request-close-view`; ⌘[ and ⌘] work as before.
5. Keyboard and screen reader: the strip is a `tablist` (vertical), entries are `tab`s with `aria-selected`, an
   `aria-label` naming the view and its state ("working", "waiting for you"), and the arrow up/down roving focus.
6. `prefers-reduced-motion: reduce` stops the animation; the state still shows by the mark.
7. The top strip is removed. A tab with one view shows no strip, as now.

## Acceptance criteria (vitest)
1. `fs1_strip_at_right_edge` (`src/components/__tests__/SubTerminalStrip.vertical.test.tsx`): with a sub-terminal the
   strip renders as a vertical `tablist` after the docked panel in the layout, and no horizontal strip renders.
2. `fs1_order_and_names`: own view first, then `viewOrder`; a long name truncates and its full text is the title.
3. `fs1_icon_animates_when_working`: a view whose pane is `working` has the animating class; an idle view does not.
4. `fs1_waiting_mark`: a `needsYou` pane shows the waiting mark and the label "waiting for you"; `needsYou` outranks
   `working` in one view.
5. `fs1_click_shows_view`: a click calls `showView` and focuses the terminal; × requests the close.
6. `fs1_keys_and_roles`: arrow up/down moves the roving focus; each entry has `role="tab"`, `aria-selected`, and a
   label with its state; ⌘[ and ⌘] still switch views.
7. `fs1_reduced_motion`: with `prefers-reduced-motion: reduce` no animation class is applied, and the mark remains.
8. `fs1_docked_panel_layout` (`src/components/__tests__/sidePanelLayout.test.tsx`, extended): with the Code trail
   docked, the strip is to its right and the panel keeps its width rules.
9. The existing strip tests (flash, announcer, not-typed notice, close-focus) stay green, changed only where they
   assumed a horizontal strip.

## Context store
Update `.ade/context/terminal-open.md`, "Adding and showing": `SubTerminalStrip` is a vertical strip at the tab's right
edge; its mount point moves in `App.tsx`; entries show the agent state from `agentStatusStore`.

## Not in this story
- A per-role or per-provider icon (`.ade/context/agent-colors.md` colours may be a later story).
- The Fleet cards and the phone remote's list.
- Dragging to reorder entries.
