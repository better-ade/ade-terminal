# CT21: slides and sheets show in the app

Status: **Approved** (owner, 2026-12-08, picked "Show it in the app" for PowerPoint and Excel: each slide's text and
pictures in order, a sheet as a table; not PowerPoint's exact look). Rules marked *(default)* are the coordinator's.
Risk: **medium** (front end only; parses untrusted zip and XML in the webview, capped; no IPC, no permission).
Verification: the command in `docs/architecture.md`, "In force".
Depends on: CT20 (the pop-out's viewers; this branch's base).

## Why
`viewerKind` has no kind for `.pptx` or `.xlsx` (`src/lib/viewerKind.ts:39-49`), so they fall to "text", and
`trail_read` refuses them as binary.

## The change
1. `viewerKind`: `pptx` → `"slides"`, `xlsx` → `"sheet"`; both are binary kinds (`isBinaryKind`), so `BinaryView`
   reads their bytes and lazy-loads `SlidesView` / `SheetView`. The file tab gets them too, through the same path.
   ```diff
   -export type ViewerKind = "pdf" | "docx" | "image" | "video" | "markdown" | "html" | "text";
   +export type ViewerKind = "pdf" | "docx" | "slides" | "sheet" | "image" | "video" | "markdown" | "html" | "none" | "text";
   +  if (ext === "pptx") return "slides";
   +  if (ext === "xlsx") return "sheet";
   +  if (NO_PREVIEW.has(ext)) return "none"; // ppt, xls, doc, key, numbers, pages, odp, ods, odt
   ```
2. `SlidesView` (new): the slides in the presentation's order (`ppt/presentation.xml`'s `p:sldIdLst` through
   `ppt/_rels/presentation.xml.rels`), each as "Slide N", its paragraphs' text (`a:p` / `a:t`), then its pictures
   (`a:blip r:embed` through the slide's rels to `ppt/media/*`, shown as `<img>` with the mime from `imageMime`).
3. `SheetView` (new): one tab per sheet (`xl/workbook.xml`), a table with column letters and row numbers; cells from
   `xl/sharedStrings.xml`, inline strings, numbers and booleans as their stored values. Formulas are not computed: the
   cached value shows *(default)*.
4. Caps *(default)*: the entries read add up to at most 50 MB unzipped (then "Too large to preview", nothing more is
   read); 200 slides; 5000 rows and 200 columns per sheet (then the first ones, with a note).
5. Safety: XML through `DOMParser("application/xml")`; every text goes in as React text, never as HTML; pictures only
   for `imageMime`'s types. A file that isn't a readable zip says "Can't read this file".
6. `"none"` kinds (`.ppt`, `.xls`, `.doc`, `.key`, `.numbers`, `.pages`, `.odp`, `.ods`, `.odt`): the pop-out stays open
   and says "No preview for .ppt files" (CT22 adds "Open in its app").
7. `jszip` becomes a direct dependency at the version the lockfile already has (3.10.2, through mammoth); no new
   package is downloaded.

## Acceptance criteria
Tests in `src/components/viewer/__tests__/SlidesView.test.tsx`, `SheetView.test.tsx` and
`src/lib/__tests__/viewerKind.test.ts`; fixtures built in the test with JSZip.
1. **ct21_kinds**: `.pptx` → slides, `.xlsx` → sheet, `.ppt`/`.xls`/`.doc` → none, `.PPTX` → slides.
2. **ct21_slides_in_order**: two slides whose files are named in the reverse of the presentation's order show as
   Slide 1 and Slide 2 in the presentation's order, each with its text.
3. **ct21_slide_picture**: a slide's PNG shows as an image of type `image/png`.
4. **ct21_sheet_table**: a workbook with two sheets shows two tabs; shared strings, numbers and an inline string land in
   their cells under A, B headers.
5. **ct21_caps**: entries past 50 MB unzipped show "Too large to preview" and the reading stops; a sheet of 6000 rows
   shows 5000 and the note.
6. **ct21_text_is_text**: slide text `<img src=x onerror=alert(1)>` shows literally; no `img` element comes from it.
7. **ct21_bad_file**: a `.pptx` that is not a zip shows "Can't read this file".
8. **ct21_no_preview**: in the Code trail pop-out, a `.ppt` row shows "No preview for .ppt files" and the dialog
   stays open.
9. **ct21_file_tab**: the file tab (`EditorTab`) shows a `.pptx` through `SlidesView`.
