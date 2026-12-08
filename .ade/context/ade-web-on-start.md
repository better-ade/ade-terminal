# ade web at launch (story AW1)

Story: `_bmad-output/backlog/story-ade-web-starts-with-the-terminal.md`. Code: `src/lib/adeWeb.ts`, called from
App's mount effect right after `loadSession()`.

- **Setting:** `startAdeWeb: boolean` in the settings store (`better-terminal-settings`), default `true`; a saved
  `false` is kept. Setter `setStartAdeWeb`. Settings > Terminal: "Start ade web when Better Terminal opens".
- **When:** once per main-window launch (`startAdeWebOnLaunch`), with `startAdeWeb` on, `check_command_exists("ade")`
  resolving a non-empty path (a rejection, or no path, is "not installed"), and no tab named exactly `ade web`
  (`ADE_WEB_TAB`) open. The setting and the tab are checked again after the lookups, just before opening, so two
  calls at once open one tab. Detached windows never call it.
- **What:** `runInNewTab("ade web", <homeDir()>, ADE_WEB_COMMAND)`; with no home known, the cwd is left unset (a new
  shell starts in home). Nothing is opened in a browser.
- **The command:** `ADE_WEB_INTRO; ade web --print-link || ade web --no-open`. `ADE_WEB_INTRO` is
  `printf '%s\n'` with each line of `ADE_WEB_LINES` quoted by `shellQuote` (ADR 0008): the link, the code, Ctrl-C or
  `ade web --stop`, and the Settings switch.
- **A restored `ade web` tab** counts as open: no second tab is opened. Session restore does not re-run commands, so
  that tab is a fresh shell; ade web is not started in it.
- **Welcome card:** one static line under the tools: "ade web: the agents' dashboard opens in its own tab; open its
  link and type the code." The card does not check for `ade`.
