# CT14: a click on a file pops it out

Status: **Approved** (owner, 2026-12-08: "when I click on a source code on code trail, it needs to automatically
popout"). Rules marked *(default)* are the coordinator's; the owner can change them.
Risk: **low** (front end only, no IPC, no permission). Verification: the command in `docs/architecture.md`, "In force".
Depends on: CT8 (the pop-out dialog).

## Why
Today a click on a file in Code trail's tree shows it in the file view beside the tree; the dialog needs a second
click on the view's "Pop out" (`src/components/codetrail/CodeTrailTab.tsx`, `onOpenInTab={() => setPopped(true)}`).
In the docked panel the file view is small, so every file takes two clicks to read.

## The idea
- A click on a file in the tree (both `RepoSections`: the session's edits, `onOpen={open}`, and the folder view,
  `onOpen={openStep}`), or Enter on its row, opens the file and pops it out in the CT8 dialog at once.
- In the tab and in the docked panel alike *(default)*.
- Unchanged: the file is still selected in the view behind the dialog and is a step of the history; closing the dialog
  (Esc, ×) leaves it there and puts focus back on its row (CT8); "Open in a tab" in the dialog; the view's "Pop out".
- Not popped out on their own *(default)*: back and forward, a trail step, a ⌘-click jump, a Trace result, Open path
  (⌘P). With the dialog already open, these change the file it shows, as today.

## Acceptance criteria
Tests in `src/components/codetrail/__tests__/CodeTrailPopOnClick.test.tsx`.
1. **ct14_click_pops**: a click on a file row in the folder view shows the dialog with that file's name and code.
2. **ct14_ledger_click_pops**: the same for a row in the session's edits (the ledger view).
3. **ct14_enter_pops**: Enter on a focused file row does the same.
4. **ct14_docked_pops**: in the docked panel, a click on a file row shows the dialog.
5. **ct14_close_keeps**: Esc closes the dialog; the file stays selected in the view, focus is on its row, and it is a
   step of the history (back goes to the file before it).
6. **ct14_others_stay**: a trail step, back and forward, and Open path show the file in the view with no dialog.
7. Existing tests stay green (`CodeTrailDialog.test.tsx`, `CodeTrailComments.test.tsx`, the CT11 to CT13 tests).
