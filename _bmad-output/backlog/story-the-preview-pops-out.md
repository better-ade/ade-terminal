# PO1: the Preview pops out

Status: **Approved** (owner, 2026-12-08: "instead of doing the preview like this, lets just pop it out", with a
screenshot of a PDF in the docked Preview panel taking half the window; then "No delete": the docked panel stays).
Rules marked *(default)* are the
coordinator's; the owner can change them.
Risk: **medium** (front end only: the same viewers, reads and follow; no new IPC, package or permission).
Verification: the command in `docs/architecture.md`, "In force".

## Why
A previewed file opens as a column beside the terminal (`role="complementary"`) and narrows it:

```
src/components/PreviewPanel.tsx:238-253
  return (
    <div
      role="complementary"
      aria-label="Preview"
      style={{
        width: `${width}px`,
        height: "100%",
        ...
        borderLeft: "1px solid var(--border)",
        position: "relative",
        // Gives way, down to its minimum, before the terminal area does.
        flexShrink: 1,
        minWidth: 280,
      }}
    >
```

Code trail already shows a file in a pop-out: `PopupDialog` (`src/components/ui/PopupDialog.tsx`, about 90% of the
window, Maximize, Esc closes, focus comes back through `Overlay`).

## The change
1. A clicked path (`open-preview`, from the terminal, the file browser, Changes or a detached window) pops out at
   once in `PopupDialog` (`src/App.tsx:169-177` opens the side panel today). The pop-out shows the same
   `PreviewPanel` body: the tab's `previewPath`, follow and LIVE, reload, the line reveal, the viewers (BinaryView,
   MarkdownView, the sandboxed HTML iframe, CodeView).
   - Title: the file name, with the full path as its tooltip.
   - Actions: LIVE/STATIC, refresh, **Open in a tab** (the existing `openInTab`; it closes the pop-out) and **Dock**.
   - The footer (name, ● LIVE, time) stays at the dialog's foot.
2. The docked Preview panel stays as it is today, nothing of it is removed: ⌘⇧B and the palette open and close it,
   with its resize handle, width, path field and the CT7 one-panel rule (`rightSideView` still returns `"preview"`).
3. **Dock** moves the pop-out's file into the side panel and closes the pop-out; the side panel gets **Pop out**,
   which does the reverse. The file, its line and its LIVE state carry over.
4. While the docked panel is open, a clicked path shows there, as today; otherwise it pops out *(default)*.
5. Esc or ✕ closes the pop-out; focus goes back to where it was. The tab keeps `previewPath`.

## Acceptance criteria (each named by its test)
1. **po1_file_pops_out**: with the side panel closed, an `open-preview` event shows the file in a dialog named by its
   file name, and no `[role="complementary"][aria-label="Preview"]` opens.
2. **po1_dock_stays**: ⌘⇧B still opens and closes the docked side panel, and an open side panel still closes Changes
   (CT7); the existing docked tests pass unchanged.
3. **po1_dock_and_pop**: Dock puts the same file in the side panel and closes the pop-out; Pop out does the reverse;
   LIVE/STATIC carries over both ways.
4. **po1_click_while_docked**: with the side panel open, a clicked path shows in the side panel and no dialog opens.
5. **po1_viewers**: in the dialog, a PDF renders BinaryView, Markdown MarkdownView, HTML the sandboxed iframe
   (`sandbox="allow-scripts"`, no `allow-same-origin`), and code CodeView.
6. **po1_live_follows**: with LIVE on, a change on disk reloads the dialog's view; STATIC does not.
7. **po1_line_reveal**: a `path:line` link lands on that line in the dialog's CodeView.
8. **po1_close_returns_focus**: Esc and ✕ close it; focus goes back; the tab keeps `previewPath`.
9. **po1_open_in_tab**: "Open in a tab" opens the file in an editor tab and closes the pop-out.
10. The existing Preview tests (PreviewPanelCode, PreviewPanelFocus, PreviewPanelOpenClose, previewSecurity,
    sidePanelLayout, FileBrowserOpen, openFile, previewPerTab, rightPanel, RightPanelFrame, rightPanelApp) stay
    green, changed only where they tested a click opening the side panel while it was closed.

## Out of scope
- Code trail's pop-out (CT17 to CT22) and Overlay's double-click rule (CT18, #186).
- New viewers (PowerPoint and spreadsheets are CT21).
