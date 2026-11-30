# MV1: video previews, and PDFs that scroll

Status: **Approved** (owner, 2026-11-30: "we should also allow video previews.. also pdf should be scrollable rather
than paged please").
Risk: **medium** (two viewer changes; no new file access: the bytes come from the existing `read_file_base64`, and
no new Tauri permission, asset scope or CSP source is added).
Verification: the command in `docs/architecture.md`, "In force".

## Today
- A video file (`.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv`) opens as text in Monaco, because `viewerKind` doesn't know it.
- `PdfView` draws one page on one canvas, and you move between pages with ‹ and ›.

## The change
- **Video**: a new `video` kind in `src/lib/viewerKind.ts`, for mp4, webm, mov, m4v and ogv. It's a binary kind, so
  there's no source view. `VideoView` turns the bytes into a `Blob` with the file's MIME type and plays it in
  `<video controls>` through a `blob:` URL. The CSP already allows `media-src blob:`. The URL is revoked when the file
  changes or the view closes. The video doesn't autoplay and starts muted. A file over **200 MB** shows "Too large to
  preview (N MB)" and is never read. Checking the size needs a size check before the read; if that needs a new
  command, it returns the size only. A format the webview can't play shows "This video format can't be played here"
  instead of a broken player.
- **PDF**: one scrolling column with every page, top to bottom, each on its own canvas. The toolbar shows the page
  you're on, which follows the scroll, out of the total ("3 / 12"). ‹ and › scroll to the previous or next page. Zoom
  works as today and keeps you on the same page. Pages render only when they're near the screen
  (IntersectionObserver), so a 300-page PDF doesn't draw every page at once. Placeholders hold each page's height so
  the scrollbar is right from the start. A cancelled render is still not an error.

## Acceptance criteria (each named by its test)
1. **video_kind** (viewerKind test): `.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv` (in any case) are `video`. `isBinaryKind`
   is true for it and `hasRenderedView` is false.
2. **video_plays_from_blob** (VideoView test): it renders a `<video controls>` with a `blob:` src, not autoplaying,
   muted, with the file's MIME type. The URL is revoked when the view unmounts or the path changes.
3. **video_too_large** (VideoView or BinaryView test): a file over 200 MB shows the "Too large to preview" message
   and the bytes are never read.
4. **video_unplayable** (VideoView test): a media error event shows the "can't be played here" message.
5. **pdf_scrolls_all_pages** (PdfView test): a 3-page document gives 3 page elements in one scrolling container, and
   there's no single-page canvas swap.
6. **pdf_lazy_render** (PdfView test): only the pages the observer reports as visible (plus their neighbours) call
   `render`.
7. **pdf_page_indicator_follows_scroll** (PdfView test): when page 2 is reported visible, the indicator reads "2 / 3",
   and › scrolls page 3 into view.
8. **pdf_zoom_keeps_page** (PdfView test): zooming in re-renders at the new scale and the current page stays the same.

## Out of scope
Audio files, video thumbnails in the file browser, streaming through the asset protocol, PDF text selection or search.
