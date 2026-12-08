# PO1: the Preview pops out

Status: **Approved** (owner, 2026-12-08: "instead of doing the preview like this, lets just pop it out", with a
screenshot of a PDF in the docked Preview panel taking half the window). Rules marked *(default)* are the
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
1. `PreviewPanel` renders inside `PopupDialog` instead of a side column. Its logic stays: the tab's `previewPath`,
   follow and LIVE, reload, the path field and Open, the line reveal, the viewers (BinaryView, MarkdownView, the
   sandboxed HTML iframe, CodeView). The resize handle and the stored width go.
   - Title: the file name, with the full path as its tooltip; "Preview" when there is no file.
   - Actions: LIVE/STATIC, refresh, and **Open in a tab** (the existing `openInTab`; it closes the pop-out).
   - The footer (name, ● LIVE, time) stays at the dialog's foot.
2. Preview is no longer a side panel. `rightSideView` never returns `"preview"`, and opening Preview does not close
   Changes or Artifact (the pop-out is over them) *(default)*:

```
src/lib/rightPanel.ts:63-64
  if (panels.changes) return "changes";
  if (panels.preview) return "preview";
```
```diff
   if (panels.changes) return "changes";
-  if (panels.preview) return "preview";
   if (panels.artifact) return "artifact";
```

3. ⌘⇧B and the palette's "Preview" open the pop-out on the active tab's file, with focus inside; with no file, the
   path field has focus. ⌘⇧B again, Esc or ✕ closes it, and focus goes back to the terminal *(default)*.
4. A clicked path (`open-preview`, from the terminal, the file browser, Changes or a detached window) pops out at
   once, as it opens the panel today (`src/App.tsx:169-177`). The tab keeps `previewPath`, so ⌘⇧B shows it again.
5. The shortcut list says "Preview" (no "panel"): `src/lib/shortcutList.ts:57`.

## Acceptance criteria (each named by its test)
1. **po1_file_pops_out**: an `open-preview` event shows the file in a dialog named by its file name; no
   `[role="complementary"][aria-label="Preview"]` exists.
2. **po1_terminal_keeps_width**: with the pop-out open, `rightSideView` gives the tab's trail view (or an open Changes
   or Artifact), never `"preview"`; opening Preview leaves an open Changes open.
3. **po1_viewers**: in the dialog, a PDF renders BinaryView, Markdown MarkdownView, HTML the sandboxed iframe
   (`sandbox="allow-scripts"`, no `allow-same-origin`), and code CodeView.
4. **po1_live_follows**: with LIVE on, a change on disk reloads the dialog's view; STATIC does not.
5. **po1_line_reveal**: a `path:line` link lands on that line in the dialog's CodeView.
6. **po1_close_returns_focus**: Esc and ✕ close it; focus goes back to the terminal; the tab keeps `previewPath`.
7. **po1_shortcut**: ⌘⇧B opens the pop-out with focus inside (the path field when there is no file) and closes it
   when open.
8. **po1_open_in_tab**: "Open in a tab" opens the file in an editor tab and closes the pop-out.
9. The existing Preview tests (PreviewPanelCode, PreviewPanelFocus, PreviewPanelOpenClose, previewSecurity,
   sidePanelLayout, FileBrowserOpen, openFile, previewPerTab) stay green, changed only where they named the side
   column.

## Out of scope
- Code trail's pop-out (CT17 to CT22) and Overlay's double-click rule (CT18, #186).
- New viewers (PowerPoint and spreadsheets are CT21).
