---
type: story
title: "AW1: ade web starts with the terminal"
parent: ""
covers: []
after: []
assignee: ""
risk: medium
hitl: false
---

# AW1: ade web starts with the terminal

Status: **Approved** (owner, 2026-12-08: "ade-terminal - enable the web ui by default and then instructions on how to
start", "on the startup"; picked "Yes, ade web": the live, read-only agents dashboard of ade-cli). Risk: **medium**:
the app starts a local program at launch. `ade web` binds 127.0.0.1 behind a random link and asks for a code shown in
its terminal, so nothing is exposed beyond this machine. Review: the build's quick review. Verification: the command in
`docs/architecture.md`, unchanged.

## Today
Nothing starts `ade web`. The start screen (`src/components/Welcome.tsx`) shows only on the first run and checks the
tools through `check_command_exists` (`Welcome.tsx:38-45`). `ade web` runs in the foreground, prints its link and a
code, and refuses a second copy ("ade web is already running"). `ade web --print-link` prints the running one's
address, else nothing and exit 1.

`src/stores/settingsStore.ts:358-361`: the settings are plain booleans, for example:
```
  /** Draw terminals with WebGL (faster); off uses the DOM renderer. */
  gpuRendering: boolean;
  /** Ask "terminal or project?" when opening a new tab. */
  askOnNewTab: boolean;
```

## Change
```diff
+  /** Start ade web (the agents' dashboard) in its own tab when the app opens (AW1). */
+  startAdeWeb: boolean;          // default true
```
- At launch, after the tabs are restored: if `startAdeWeb` is on, `ade` is installed (`check_command_exists`), and no
  ade web tab is open, open one with `runInNewTab("ade web", <home>, "ade web --print-link || ade web --no-open")`.
  That shows the running page's address, or starts one and prints its link and code. Nothing is opened in a browser.
- Every launch (coordinator, 2026-12-08, after the build: a restored tab is only a shell, so the first build started
  ade web on the first launch only). The tab is marked (`Tab.adeWeb: true`) and `saveSession` leaves it out, so the
  next launch opens a fresh one. A user's own tab that happens to be named "ade web" is an ordinary tab. The tab
  opens behind: the tab that was active after the restore stays active.
- The tab's first lines explain it: open the link, type the code it shows; stop with Ctrl-C here or `ade web --stop`;
  turn it off in Settings. The command prints them with `printf` before it runs ade web.
- Settings: a switch, "Start ade web when Better Terminal opens", on by default.
- The start screen (first run) gets one line under the tools: "ade web: the agents' dashboard opens in its own tab;
  open its link and type the code."

## Acceptance criteria
1. `aw1_default_on`: a fresh settings store has `startAdeWeb === true`. A stored `false` stays false.
2. `aw1_starts_tab`: at launch, with ade installed and the setting on, one tab named "ade web" is opened via
   `runInNewTab` with the command above, in the home folder.
3. `aw1_fresh_each_launch`: the marked tab is left out of the saved session, and the next launch opens a fresh one
   that runs ade web. A user's own tab named "ade web" is saved as before. Two calls in one run open one tab.
4. `aw1_off_or_missing`: with the setting off, or `check_command_exists("ade")` rejecting, no tab is opened.
5. `aw1_instructions`: the command starts with the printed lines (link, code, Ctrl-C or `ade web --stop`, Settings).
6. `aw1_settings_switch`: the Settings switch flips `startAdeWeb`.
7. `aw1_welcome_line`: the start screen shows the ade web line.
8. The existing Welcome, Settings and tab-restore tests pass unchanged.
9. `aw1_keeps_focus`: after the launch, the tab that was active after the restore is still active, and the ade web
   tab is last in the tab bar.
