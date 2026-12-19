---
type: story
title: "FC1: close all focus agents from the tab menu"
parent: ""
covers: []
after: [TT4]
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# FC1: close all focus agents from the tab menu

Status: **Done** (2026-12-19, the owner: "on the ade-terminal, main orchestrator tab, let's have a right click
context menu that says close all focus agents").

Risk: **medium**. A front-end menu item over the existing guarded close. It ends programs (the agents), so it always
asks first when any is running. It adds no IPC command, file write or secret.
- Review: the build's quick review on the smaller model.
- Verification: the command in `docs/architecture.md`.

## Today (origin/main 10065c1, release 0.45.0)
- A hub's focus agents open as **sub-terminals** of the orchestrator's tab: hub `bin/work` calls `ade open`, and
  `src/lib/terminalOpen.ts:212-217` adds a view to the caller's tab (`addView(tab.id, { …, spawnedBy: spawner.id })`).
  They show in `SubTerminalStrip`; each closes on its own from the strip's menu ("Close <name>") through
  `requestCloseView` (`src/hooks/useGuardedClose.ts:126-146`), which confirms when it runs a program.
- There is no way to close them all at once short of closing the whole tab.
- The tab's context menu (`src/components/TabBar.tsx:140-162`) has, for terminal tabs, "New Sub-terminal", then
  reveal, sort, reopen, restart and the close items:

`src/components/TabBar.tsx:144-147`
```tsx
    // Terminal tabs only: a sub-terminal named "Terminal" in the tab's own folder, shown, since the user asked.
    ...(menuTab && (!menuTab.type || menuTab.type === "terminal")
      ? [{ label: "New Sub-terminal", action: () => { addView(menuTab.id, { name: "Terminal", cwd: info[menuIdx]?.cwd ?? null, focus: true }); } }]
      : []),
```

## Change
1. **A menu item "Close All Focus Agents"** on a terminal tab's context menu, right after "New Sub-terminal". It is
   disabled when the tab has no sub-terminals (`viewOrder.length <= 1`). Other tab types don't show it.
2. **What it closes:** every sub-terminal of that tab (every view but `OWN_VIEW`). The tab stays, with its own
   terminal shown and focused. Other tabs are untouched.
3. **Guarded, one ask.** A new `request-close-views` path in `useGuardedClose` (with `{ tabId }`), next to
   `request-close-view`:
   - none running: close them all at once, no dialog;
   - any running: **one** confirm, never one per agent:
     - title `Close 3 focus agents?` (`Close 1 focus agent?` for one);
     - message as `closeTabCopy` words it: `2 are running a program (claude, claude). Closing ends them.`;
     - confirm label `Close all`. Cancel closes none.
4. **The contract.** In `.ade/context/terminal-open.md`, name FC1: the menu item, what it closes and the one confirm.

## Decisions (coordinator defaults; the owner can change them)
- **Every sub-terminal counts as a focus agent.** `spawnedBy` marks the ones `ade open` made, but a restored session
  sets it to `null` (`src/stores/tabStore.ts:975-982`), so it can't tell them apart after a restart. A sub-terminal
  made by hand with "New Sub-terminal" closes too; the confirm names what runs.
- **The label is the owner's words**, in the menu's Title Case: "Close All Focus Agents".
- **Not in the command palette** in this story.

## Acceptance criteria
| AC | Criterion | Test |
|---|---|---|
| 1 | A terminal tab's menu shows "Close All Focus Agents" right after "New Sub-terminal", disabled when the tab has no sub-terminals; a non-terminal tab's menu doesn't show it | `fc1_menu_item` (`src/components/__tests__/TabBar.subTerminal.test.tsx`) |
| 2 | With nothing running, choosing it closes every sub-terminal of that tab with no dialog; the tab and its own terminal stay, shown | `fc1_closes_all_sub_terminals` (`src/hooks/__tests__/useGuardedClose.test.tsx`) |
| 3 | With any running, one confirm shows the count and the running programs, with `Close all`; confirming closes them all | `fc1_confirms_once_when_running` |
| 4 | Cancel on that confirm closes none | `fc1_cancel_keeps_all` |
| 5 | Another tab's sub-terminals stay open | `fc1_other_tabs_untouched` |

## Out of scope
A palette command, a keyboard shortcut, telling sub-terminals apart by who opened them, any change to `ade open`,
hub `bin/work` or the strip's own menu.

## Verification
Run by ade-reviewer on 5d89c26 (on origin/main 10065c1, as expected), 2026-12-19. Cargo used the shared target.

| # | Command | Result |
|---|---|---|
| 1 | `npx tsc --noEmit` | exit 0, clean |
| 2 | `npm test` | exit 0; 202 files, 1783 tests passed; no unhandled error or rejection in the output (only the expected `auto-save failed Error: disk full` log from persistence.test.ts) |
| 3 | `cd src-tauri && cargo test` | exit 0; 597 passed, 3 ignored |
| 4 | `cd relay && cargo test` | exit 0; 13+2, 153, 14, 32, 5, 11, 72, 38+9 passed |
| 5 | `cd mobile && npx tsc --noEmit && npx jest` | exit 0; 6 passed |
| 6 | `cd src-tauri && cargo check -p ade-hook` | exit 0 |
| 7 | `cd src-tauri && cargo test -p ade-hook` | exit 0; 102 + 9 passed (the slow-ade flake did not fire) |
| 8 | `npm run perf:check` | exit 0; startup JS 884965 of 942581 bytes |

Test check: all 5 ACs map to named tests that assert the outcome. fc1_menu_item (TabBar.subTerminal.test.tsx:104);
fc1_closes_all_sub_terminals asserts viewOrder is only own, own shown and focused, and destroyInstance called for every
pane (4, including a split's second pane) and not the own pane; fc1_confirms_once_when_running; fc1_cancel_keeps_all
asserts the tab object is unchanged and destroyInstance never called; fc1_other_tabs_untouched asserts the other tabs are
the same object and unchanged, also after a confirmed close. Each fails without the change (no event handler, no store action).

Review (quick, medium): no high or medium finding.
- closeViews (tabStore.ts:740) is within the story: the confirm and the close need one atomic removal, and it kills each pane via destroyInstance as closeTab does, drops only the named non-own views in one update and falls back to own when the shown view goes. It skips own and unknown ids.
- useGuardedClose.ts: the count and labels come from `subs` (own excluded), so the orchestrator's own terminal is never counted or closed. The tab-close wording is unchanged: `runningMessage` is the same two strings moved verbatim. A view opened while the confirm is up is not in `subs`, so it stays.
- Cancel closes nothing; other tabs are untouched (tests above).
- Low, no action: the new confirm does not dispatch `close-view-cancelled` on Cancel; that event is only for the strip's single-view confirm, so no effect.
