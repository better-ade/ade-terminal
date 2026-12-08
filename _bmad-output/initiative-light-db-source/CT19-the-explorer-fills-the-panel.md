# CT19: the explorer fills the panel; every open pops out

Status: **Approved** (owner, 2026-12-08: "since we can now just click the files to popup, we can remove the code view
here and expand the explorer", with a screenshot of the docked panel). Rules marked *(default)* are the coordinator's;
the owner can change them.
Risk: **medium** (front end only, no IPC, no permission; it removes a view and moves its tools into the pop-out).
Verification: the command in `docs/architecture.md`, "In force".
Depends on: CT17 (#184, this branch's base), CT14 (a click pops out), CT16 (side by side).

## Why
Since CT14 a click on a file pops it out (the CT8 dialog). The file view under the tree is now only seen behind the
dialog, and it takes the panel's space from the explorer (`CodeTrailTab.tsx:884-918`):

```
src/components/codetrail/CodeTrailTab.tsx:884-918
        {selected && (
          <div className="ct-tab__bar"> … name, Deleted / Too large / text match, Changes only | File …
        )}
        <div className="ct-tab__body">
          {!selected && <Centered>Pick a file to read it whole, its changes marked.</Centered>}
          … <CodeView … onOpenInTab={() => setPopped(true)} openLabel="Pop out" marks foldTo links onTrace reveal overlay />
        </div>
        {!popped && tray}
```

## The change
1. The file view goes: its bar, its body, its "Pop out", and the tree / file view divider (CT11's `.ct-tab__split` and
   its sizing code, `CodeTrailTab.tsx:655-766`). The explorer takes the space, in the docked panel and in the Code trail
   tab alike *(default: the click pops out in both since CT14)*.
2. Every open pops out: the tree, Open path (⌘P), back and forward, a trail step, a ⌘-click jump, a Trace result.
   Every one goes through `open`, so `open` sets `popped`; `popOut` and `popOutStep` fold into `open` and `openStep`.
   ```diff
    const open = useCallback((pick: TrailPick, file?: TrailFile) => {
      setSelected(pick);
   +  setPopped(true);
   ```
3. The pop-out gains what the view had *(default)*: "Changes only | File" (`foldTo`), the ⌘-click links (`links`),
   Trace (`onTrace`), the jump to a line (`reveal`, `onRevealed`), and the bar's notes (Deleted: HEAD's text, Too
   large, text match). "Side by side" (CT16) and "Open in a tab" (CT8) stay; while Side by side shows the diff,
   "Changes only | File" is hidden *(default)*.
   ```diff
                 <CodeView
                   path={`${selected.root}/${selected.path}`}
                   head={…}
                   focusOnMount={false}
                   marks={file.marks}
   +               foldTo={foldTo}
   +               links={links}
   +               onTrace={onTrace}
   +               reveal={reveal}
   +               onRevealed={(n) => setReveal((r) => (r && r.nonce === n ? null : r))}
                   overlay={overlay}
                 />
   ```
4. A ⌘-click in the pop-out with several definitions, or none, shows its choices or its note in the dialog
   *(default; today they render under Open path, which the dialog covers)*.
5. Trace from the pop-out (⌥⇧H, the context menu) closes it, so the Trace column shows its results *(default)*.
6. The tools row (← →, Open path) and the prompt tray stay under the explorer and in view however long the tree:
   the explorer scrolls, they don't *(default)*. Pending comments keep their tray there after the dialog closes.
7. Closing the dialog puts focus back on the file's row (CT8), unchanged.
8. Unread from now: `TRAIL_SPLIT_KEY` and `TRAIL_WIDTH_KEY` *(default: left in storage, harmless; out of
   `PERSISTED_KEYS` if listed there)*. `.ade/context/code-trail.md` drops the CT11 and CT13 layout rules and says
   every open pops out.

## Acceptance criteria
New tests in `src/components/codetrail/__tests__/CodeTrailNoView.test.tsx` unless named.
1. **ct19_no_file_view**: with a file opened and the dialog closed, the tab has no file bar, no "Changes only", no
   code and no "Resize the file tree" separator; in the docked panel too.
2. **ct19_every_open_pops**: Open path (a `file:line`), back, forward and a trail step each show the dialog with that
   file, revealed at that line.
3. **ct19_jump_in_popout**: ⌘-click on a name in the dialog's code shows its definition in the dialog at its line,
   as a step of the history; two definitions show both choices in the dialog.
4. **ct19_trace_from_popout**: Trace in the dialog closes it and fills the Trace column; a result pops its file out.
5. **ct19_changes_only_in_popout**: the dialog's Changes only folds to the changes, File shows it whole; with Side
   by side on, the toggle is hidden.
6. **ct19_notes_in_popout**: a deleted file shows "Deleted: HEAD's text" in the dialog; a name found by text shows
   "text match".
7. **ct19_tray_stays**: a comment added in the dialog keeps its tray under the explorer after the dialog closes.
8. **ct19_explorer_fills** (CSS read as text, like CT17's): the explorer column grows (`flex: 1`), scrolls, and the
   tools row does not shrink; no `.ct-tab__split` or `.ct-tab__body` rule is left.
9. The CT8, CT10, CT14, CT16 and CT3/CT4 tests move to the dialog and pass; `ct14_others_stay` now expects the dialog.
   CT11's divider tests and CT13's stacked-file-view tests go with what they test, each named in the commit.
