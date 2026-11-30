# TB1: no close button on tabs

Status: **Approved** (owner, 2026-11-30: "remove the close button the tab to avoid accidentally closing tabs").
Risk: **medium** (a small UI change; a tab with running work must stay hard to close by accident). Verification: the
command in `docs/architecture.md`, "In force".

## The idea
A tab no longer shows a × on hover, so a stray click can't close it. A tab still closes the deliberate ways: ⌘W / Ctrl+W,
"Close" (and "Close Others", "Close Tabs to the Right") in the tab's right-click menu, and "Close Tab" in the palette.
Each still goes through the existing guarded close (`request-close-tab`), which asks when sub-terminals are running.

## Acceptance criteria (each named by its test)
1. **tb_no_close_button**: the tab bar renders no close button on any tab, hovered or not, with one tab or many (vitest).
2. **tb_shortcut_closes**: ⌘W / Ctrl+W still dispatches the guarded close for the active tab (vitest).
3. **tb_menu_closes**: the right-click menu's Close, Close Others and Close Tabs to the Right still dispatch the guarded
   close (vitest).
4. **tb_palette_closes**: the palette's "Close Tab" still closes the active tab (vitest).
5. **tb_budget**: the startup JS stays within LW1's budget (`npm run perf:check`).

## Out of scope
- A setting to bring the button back.
- Middle-click to close, an undo toast, or changing the guarded close's prompt. "Reopen Closed Tab" already exists.
