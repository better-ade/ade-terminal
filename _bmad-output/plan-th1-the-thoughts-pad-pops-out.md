---
title: 'TH1: the Thoughts pad pops out'
type: 'feature'
ticket: 'story-th1-the-thoughts-pad-pops-out'
created: '2026-12-10'
status: 'in-progress'
baseline_revision: '821e912'
route: 'oneshot'
route_source: 'pinned'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: []
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/backlog/story-th1-the-thoughts-pad-pops-out.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The Thoughts pad (`Scratchpad.tsx`) is docked below the terminal only; the owner asked on 2026-12-10:
"I want to be able to popout the scratch pad".

**Approach:** As story TH1 sets out, unchanged: a Pop out button shows the pad in the shared `PopupDialog` titled
"Thoughts" (as the Preview, story PO1); Dock puts it back. One pad, one view at a time; text, cursor, tab and draft
carry over; Esc or ✕ closes and keeps the text; the shortcut and the palette open it where it was. No new IPC,
window, capability or copy of the text. Acceptance: the story's 7 criteria, each named by its test.

</frozen-after-approval>

## Implementation Notes

Oneshot route: the approved story is the plan (risk medium), so this file only records the build.

- **Files:** `src/components/Scratchpad.tsx` (`poppedOut` state, `moveTo`, the caret carry, the Pop out and Dock
  buttons, `isPoppedOut` on the handle); `src/App.tsx` and `src/DetachedApp.tsx` (the shortcut closes the pad when
  it is popped out and focused); `src/components/__tests__/ScratchpadPopOut.test.tsx` (the ACs);
  `.ade/context/thoughts-pad.md` (the contract).
- **Same instance, two places.** The pad's markup is built once; popped out it is wrapped in `PopupDialog`, docked
  it is returned as is. The component stays mounted, so text, attachments, tab and draft carry over without being
  copied. Its markup remounts (the root changes), so the cursor is saved before the move and set again in an effect
  that runs after Overlay's own focus pass (a child's effect runs before its parent's). The text box's native undo
  history and scroll position start fresh; `DecisionsPanel`, the one child component, has no local state.
- **Focus.** Pop out focuses the active pane's terminal (`focusActiveTerminal`, as `DecisionsPanel` does) before the
  dialog mounts, so Overlay gives focus back there on Esc, ✕ or a backdrop click (the PO1 pattern). Esc reaches
  `useEscapeToClose` (window, capture) before the textarea's own Esc handler, so popped out Esc closes the dialog
  (docked, Esc in the text box still moves focus to the terminal).
- **Popped out, docked-only parts hide:** the resize handle, the fixed height, the header's icon and "Thoughts"
  label (the dialog's title says it), Pop out and "Close scratchpad" (the dialog has Dock, Maximize and ✕). The
  History, Notes and Templates toggles and every action stay.
- **The shortcut while popped out and focused closes the dialog**, because the terminal it would focus is behind a
  modal; App and DetachedApp have the same toggle logic, both changed.
- **The palette command** is the existing "Toggle Scratchpad"; no new command.
- **Where it was** is in memory only; a launch starts docked, so the app never opens into a modal.
- **Defaults not in the story:** the Pop out button sits in the docked header's right side, before ✕, styled like
  the Preview's; Dock is a `ui-popup__btn` in the dialog's actions.
- **Quick review** (medium risk; one pass, `claude -p --model sonnet`, no tools, on the diff and the story): one
  "material, verify" finding and four minor. Fixed: Pop out focused the first `.xterm-helper-textarea` in the page,
  which can be another tab's terminal, so focus came back to the wrong place (now `focusActiveTerminal`; the test
  adds another tab's terminal first and failed before the fix); the remount wording above; `th1_no_new_copy_of_text`
  now fails on any write to a key outside the pad's three, so a cut or changed copy is caught too. Checked, no
  change: the remount loses no state but the text box's undo and scroll (above); popped out Esc closes the dialog, as
  the story says; the shortcut with focus on a dialog button focuses the text box (the existing `else`); Voice has no
  test (not an AC; its state is in the Scratchpad component, which stays mounted).

## Verification

**Commands:**
- `npx vitest run src/components/__tests__/ScratchpadPopOut.test.tsx` -- expected: th1_pop_out_moves_pad,
  th1_text_carries_over, th1_actions_work_in_dialog, th1_close_keeps_text, th1_opens_where_it_was (main and detached
  window), th1_no_new_copy_of_text pass
- The verification command in `docs/architecture.md` -- the reviewer runs it for Done.

**Manual checks (if no CLI):**
- By hand, once, in the app: the popped-out pad fills the dialog, and Maximize (⌘⇧↵ outside the text box) fills the
  window.
