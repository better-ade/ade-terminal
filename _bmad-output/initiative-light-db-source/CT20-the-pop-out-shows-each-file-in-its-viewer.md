# CT20: the pop-out shows each file in its viewer

Status: **Approved** (owner, 2026-12-08: "make sure that if it's a non-code file, we have a viewer for it too (html,
pdf, docx, ppt etc)", with a screenshot of the docked Code trail). Rules marked *(default)* are the coordinator's; the
owner can change them. PowerPoint and spreadsheets are not here: no viewer exists for them yet (story CT21, the
owner's pick).
Risk: **medium** (front end only; it reuses the file tab's viewers and its existing `read_file_base64`; no new IPC, no
new package, no permission; HTML stays without scripts).
Verification: the command in `docs/architecture.md`, "In force".
Depends on: CT19 (every open pops out; this branch's base).

## Why
The file tab already renders a file by its kind (`src/lib/viewerKind.ts:39-49`, `src/components/EditorTab.tsx`):
PDF, .docx, images and video from their bytes (`BinaryView`), Markdown and HTML rendered with a Source switch. Code
trail's pop-out only has `CodeView`, fed by `trail_read`, which refuses binary files:

```
src-tauri/src/code_trail.rs:259-262
fn cut_text(bytes: Vec<u8>) -> Result<(String, bool), String> {
    if is_binary(&bytes) {
        return Err("Binary file, not shown".to_string());
    }
```

and a failed read closes the dialog (`CodeTrailTab.tsx:617-620`), so a click on a PDF shows nothing.

## The change
1. In the pop-out, `viewerKind(path)` picks the view:
   - `pdf`, `docx`, `image`, `video`: `<BinaryView path={root/path} reloadKey=…/>`, as the file tab does. `trail_read`
     is not asked for these, so its refusal can't close the dialog.
   - `markdown`, `html`: **Rendered | Source** in the dialog's actions, Rendered first for each file *(default)*.
     Rendered is `MarkdownView` / `HtmlView` of the text `trail_read` gave (HtmlView unchanged: `sandbox=""`, no
     scripts). Source is today's code view with its marks.
   - `text`: today's code view, unchanged.
   ```diff
   -            {showDiff ? ( …ChangesDiff… ) : ( <CodeView … /> )}
   +            {binaryKind ? <BinaryView path={abs} reloadKey={reloadKey} />
   +              : rendered ? (kind === "markdown" ? <MarkdownView content={file.text} filePath={abs} /> : <HtmlView content={file.text} />)
   +              : showDiff ? ( …ChangesDiff… ) : ( <CodeView … /> )}
   ```
2. Changes only, Side by side, ⌘-click, Trace and line comments belong to the code: they show in Source and for
   code, not over a rendered or binary view *(default)*.
3. A refresh of the file's repository (`onStatus`) reloads a binary view (`reloadKey`), as it reads text again today.
4. Unchanged: "Open in a tab" (the file tab already renders every kind), the tree, the history, CT19's layout.

## Acceptance criteria
Tests in `src/components/codetrail/__tests__/CodeTrailViewers.test.tsx`.
1. **ct20_pdf_pops**: a click on a `.pdf` row shows the dialog with the PDF viewer, its bytes read by
   `read_file_base64` at `root/path`; `trail_read` is not called for it.
2. **ct20_other_binary**: `.docx`, `.png` and `.mp4` rows each show their viewer in the dialog.
3. **ct20_markdown_rendered**: a `.md` row shows it rendered (its heading as a heading); Source shows the code view
   with its marks.
4. **ct20_html_rendered**: a `.html` row shows the sandboxed frame (`sandbox=""`, the file's text as `srcdoc`); Source
   shows the code view.
5. **ct20_code_unchanged**: a `.ts` row shows the code view with no Rendered | Source.
6. **ct20_tools_follow_code**: over Rendered and over a binary view, Changes only and Side by side are hidden; in
   Source they show.
7. **ct20_binary_reloads**: a status refresh of the PDF's repository reads its bytes again.
8. The CT8, CT10, CT14, CT16 and CT19 tests stay green.
