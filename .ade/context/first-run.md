# First run: the Welcome card (story D1)

- `src/components/Welcome.tsx` is mounted in App in place of the Tour. It shows on
  first launch, decides when the Tour shows, and renders `<Tour onClose>` for
  "Take the tour". `Tour` no longer reads localStorage itself.
- Done key: `WELCOME_DONE_KEY` in `src/lib/welcome.ts`, value
  `"better-terminal-tour-done"` (the Tour's old key, so a user who saw the Tour does
  not see the card). Set by every way of closing the card or the Tour.
- Replay: dispatch `SHOW_WELCOME_EVENT` (`"show-welcome"`), or call
  `requestWelcome()`; the palette's "Show welcome and tour" does. It shows the card
  whatever the done key says.
- Tools checked: `WELCOME_TOOLS` (git, claude, gh) through `check_command_exists`;
  any rejection reads as missing. Read only.
- Opening a folder: `pickProjectFolder()` in `src/lib/newTab.ts` is the one picker
  behind the New tab dialog's "Open project…" and the card's "Open a project"; the
  picked folder goes to `openProjectTab`. Nothing is written into the folder.
- Keys: Enter and Escape act only through the card's own `onKeyDown` (it has
  `role="dialog"` and takes focus when shown); no window key listener.
- ade web (story AW1): one static line under the tools; see `ade-web-on-start.md`.
