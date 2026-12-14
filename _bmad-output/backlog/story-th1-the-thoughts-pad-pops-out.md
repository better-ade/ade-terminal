---
type: story
title: "TH1: the Thoughts pad pops out"
parent: ""
covers: []
after: []
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# TH1: the Thoughts pad pops out

Status: **Done** (2026-12-10, PR #211, released in 0.38.0; the gate is in `.ade/session.md`). Asked for (owner, 2026-12-10: "I want to be able to popout the scratch pad"). Risk: **medium** (front end
only; the pad's text stays in the app, nothing is sent). Review: the build's quick review on the smaller model.
Verification: the command in `docs/architecture.md`. Split from the owner's second ask: AI drafting is TH2.

Defaults the coordinator applied:
- The pad pops out into the shared `PopupDialog`, as the Preview does (`src/lib/previewPopOut.ts`, story PO1). The
  docked pad stays; nothing is removed.
- A pop-out and the docked pad are one pad: same text, History, Notes and Templates. Only one shows at a time.
- The pad holds secrets at times (a pasted token, a password). The pop-out adds no copy of the text: it is not written
  to a new key, a log or the title.

## Today
`src/components/Scratchpad.tsx` ("Thoughts": History, Notes, Templates; Send to Terminal, Copy, Save, Send, Voice) is
docked. It has no pop-out. `PopupDialog` (`src/components/ui/PopupDialog.tsx`) gives about 90% of the window,
Maximize, Esc to close and focus back through `Overlay`. The Preview and Code trail already use it.

## Change
1. A **Pop out** button on the pad moves it into a `PopupDialog` titled "Thoughts"; the docked pad closes.
2. **Dock** in the dialog does the reverse. The text, cursor, tab (History, Notes, Templates) and any unsent draft
   carry over both ways.
3. Send to Terminal, Copy, Save, Send and Voice work in the dialog as they do docked, aimed at the active terminal.
4. Esc or ✕ closes the dialog; the text is kept (as closing the docked pad keeps it today); focus goes back.
5. A palette command and the pad's existing shortcut open it in the last place it was (docked or popped out).

## Acceptance criteria (vitest)
1. `th1_pop_out_moves_pad` (`src/components/__tests__/ScratchpadPopOut.test.tsx`): Pop out shows the pad in a dialog
   named "Thoughts" and removes the docked pad.
2. `th1_text_carries_over`: text, cursor and the selected tab survive Pop out and Dock.
3. `th1_actions_work_in_dialog`: Send to Terminal, Copy and Save act on the dialog's text.
4. `th1_close_keeps_text`: Esc and ✕ close it, focus returns, and reopening shows the same text.
5. `th1_opens_where_it_was`: the shortcut reopens the pad popped out when it was last popped out.
6. `th1_no_new_copy_of_text`: no localStorage key or log line holds the text beyond the pad's existing keys.
7. The existing Scratchpad tests stay green, changed only where they assumed it can't pop out.

## Context store
New file `.ade/context/thoughts-pad.md`: where the pad's state lives (the keys), the pop-out and Dock rule. TH2 adds
its section to the same file.

## Not in this story
- AI drafting (TH2).
- A separate OS window for the pad (a dialog over the app, as the Preview).
