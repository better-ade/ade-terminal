# The Thoughts pad: its state and where it shows

Built in story TH1 (`_bmad-output/backlog/story-th1-the-thoughts-pad-pops-out.md`). The pad is
`src/components/Scratchpad.tsx`, titled "Thoughts"; App and DetachedApp each mount one and drive it through
`ScratchpadHandle`.

## Where its state lives
- **Text (the unsent draft):** `localStorage["ade-scratchpad-draft"]` (`DRAFT_KEY`), written 400 ms after the last
  change and again on `pagehide` / `visibilitychange`; removed when the text is empty. `src/lib/persistence.ts`
  lists it.
- **History:** `localStorage["better-terminal-prompt-history"]` (`HISTORY_KEY`), the last 50 sent prompts.
- **Notes:** `localStorage["better-terminal-saved-notes"]` (`NOTES_KEY`).
- All three are in `persistence.ts`'s `PERSISTED_KEYS`, so auto-save mirrors them to `<app data>/state/kv`.
- **In memory only** (React state of the one pad, never saved): attachments, the open tab (History, Notes,
  Templates), the cursor, the height, open or closed, docked or popped out.
- Showing, moving or closing the pad adds no copy of the text: no new key, no `sessionStorage`, no log line, no
  window or dialog title, no IPC call (`th1_no_new_copy_of_text`). The text leaves the pad only when the person sends
  it (`write_pty`) or copies it.

## Docked or popped out
- **One pad, one view at a time.** **Pop out** (docked header) shows the same component in the shared
  `PopupDialog` titled "Thoughts", as the Preview does (story PO1); the docked pad is gone while it shows. **Dock**
  (the dialog's header) puts it back below the terminal. Text, cursor, tab, attachments and draft carry over both
  ways: the Scratchpad component stays mounted and holds them. Its markup remounts, so the text box's own undo
  history and scroll position start fresh; the cursor is set again.
- **Pop out focuses the active terminal first** (`focusActiveTerminal`), so Esc, ✕ or a click on the backdrop
  closing the dialog gives focus back there (Overlay returns it to what had focus before).
- **Closing keeps the text**, docked or popped out, and keeps where it was. `isPoppedOut` on the handle says which.
- **The shortcut (`SHORTCUTS.scratchpad`, ⌘J / Ctrl+Shift+J) and the palette's "Toggle Scratchpad"** open the pad
  where it was last, docked or popped out. Popped out and focused, the shortcut closes it (the terminal is behind
  the dialog); docked and focused, it moves focus to the terminal, as before.
- **The window event `toggle-scratchpad`** (story TB1) runs that same toggle in the main window: App listens for it,
  and the tab bar's "Scratch pad" button dispatches it. DetachedApp has no tab bar and does not listen for it.
- Where it was is not saved across launches: the app always starts with the pad docked.
- A separate OS window for the pad is out of scope (no new window or capability).

## TH2
TH2 (AI drafting, not approved yet) adds its section here.
