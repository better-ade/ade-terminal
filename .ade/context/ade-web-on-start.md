# ade web at launch (story AW1)

Story: `_bmad-output/backlog/story-ade-web-starts-with-the-terminal.md`. Code: `src/lib/adeWeb.ts`, called from
App's mount effect right after `loadSession()`.

- **Setting:** `startAdeWeb: boolean` in the settings store (`better-terminal-settings`), default `true`; a saved
  `false` is kept. Setter `setStartAdeWeb`. Settings > Terminal: "Start ade web when Better Terminal opens".
- **When:** once per main-window launch (`startAdeWebOnLaunch`), with `startAdeWeb` on, `check_command_exists("ade")`
  resolving a non-empty path (a rejection, or no path, is "not installed"), and no tab marked `adeWeb` open. The
  setting and the mark are checked again after the lookups, just before opening, so two calls in one run open one
  tab. Detached windows never call it.
- **What:** `runInNewTab("ade web", <homeDir()>, ADE_WEB_COMMAND, { focus: false, adeWeb: true })`; with no home
  known, the cwd is left unset (a new shell starts in home). Nothing is opened in a browser.
- **The mark:** `Tab.adeWeb: true`, set only through `addTab`'s `adeWeb` option. `saveSession` leaves a marked tab
  out, so every launch opens a fresh one (ade web stops when the app quits). A tab merely named "ade web"
  (`ADE_WEB_TAB`) is an ordinary tab: saved, restored, and no bar to the marked one.
- **Behind:** the tab is added last and the active tab stays (`addTab(..., { focus: false })`). Only the active tab
  is mounted, so `runInNewTabPane` starts the shell of a tab opened behind itself: `createBehindInstance`
  (useTerminal) creates its terminal at once with no container, at the active terminal's size (80x24 if none), as
  `ade open` does for a sub-terminal. Showing the tab later finds that terminal (one PTY), and a fit during
  `create_pty` resizes it once the PTY exists. `createBehindInstance` starts nothing for a pane that has a terminal
  or is in no tab.
- **The command:** `ADE_WEB_INTRO; ade web --print-link || ade web --no-open`. `ADE_WEB_INTRO` is
  `printf '%s\n'` with each line of `ADE_WEB_LINES` quoted by `shellQuote` (ADR 0008): the link, the code, Ctrl-C or
  `ade web --stop`, and the Settings switch.
- **Welcome card:** one static line under the tools: "ade web: the agents' dashboard opens in its own tab; open its
  link and type the code." The card does not check for `ade`.
