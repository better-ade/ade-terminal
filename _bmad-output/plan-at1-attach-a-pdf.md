---
title: 'AT1: attach a PDF to a prompt'
type: 'feature'
ticket: 'story-at1-attach-a-pdf'
created: '2026-12-09'
status: 'in-progress'
baseline_revision: 'daa813ead0601544e71b7dea27939ca20e4aef8a'
route: 'oneshot'
route_source: 'pinned'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: []
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/backlog/story-at1-attach-a-pdf.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The Scratchpad attaches only images (paste and HTML drop, `image/*`), so a PDF cannot go with a prompt;
the owner asked for PDFs on 2026-12-09.

**Approach:** As story AT1 (`_bmad-output/backlog/story-at1-attach-a-pdf.md`) sets out, unchanged: an attachment
has a kind (`image` | `pdf`) and a name; paste and drop accept `application/pdf` (saved through `save_temp_image`
with `pdf`); a Finder drop arrives through Tauri's `onDragDropEvent` and a paperclip opens the file picker, both
calling a new Rust command `attach_file`, which copies the file into `~/.ade/attachments/<ms>-<safe name>.<ext>`
(at most 128 MB; pdf png jpg jpeg gif webp only) through `attach_file_in(dir, src)` so tests use a temp folder.
The terminal only ever gets a path the app made. Acceptance: the story's 8 criteria, each named by its test.

</frozen-after-approval>

## Implementation Notes

Oneshot route, pinned by the coordinator: the approved story is the plan (risk medium, 8 ACs each named by its
test), so this file only records the build.

- **Files:** `src-tauri/src/lib.rs` (`attach_file`, `attach_file_in`, `ATTACH_EXTS`, `ATTACH_MAX`, the handler
  entry, tests `at1_copy_safe_name`, `at1_refuses`, `at1_registered`); `src/components/Scratchpad.tsx` (the
  `Attachment` type, paste and HTML drop accept `application/pdf`, the Tauri drop listener, the paperclip, the PDF
  chip, `attachError`); `src/components/__tests__/scratchpadAttach.test.tsx` (the five frontend ACs);
  `.ade/context/attachments.md` (the contract).
- **Tauri's payload matched the story's sketch** (`{type, paths, position}`, api 2.10.1). The position's unit is
  wry's: points on macOS (`frame.height - y`) and Linux, device pixels on Windows (`ScreenToClient`). `landsOn`
  divides by `devicePixelRatio` on Windows only; the app never zooms the webview.
- **Outside Tauri** (jsdom, a browser) `getCurrentWebview()` throws; the listener is skipped in a try/catch.
- **A disk image** picked or dropped gets a badge chip (`PNG`, `JPG`, ...) and its name, not a preview:
  `attach_file` returns a path, not bytes. Pasted images keep their preview.
- **Windows CI:** the quote and line-break names in `at1_copy_safe_name` run on unix only (Windows forbids them).
- **Not size-checked:** a pasted PDF (as pasted images today); the 128 MB limit is `attach_file`'s.
- **Review:** this session had no subagent tool, so the quick lens was not launched; its filled-in prompt is
  beside this file (`plan-at1-attach-a-pdf-quick.md`, not committed) for the coordinator to run.

## Verification

**Commands:**
- `npx vitest run src/components/__tests__/scratchpadAttach.test.tsx` -- expected: at1_paste_pdf, at1_drop_from_finder,
  at1_paperclip, at1_send_paths, at1_remove pass
- `cd src-tauri && cargo test at1_` -- expected: at1_copy_safe_name, at1_refuses, at1_registered pass
- The verification command in `docs/architecture.md` -- the reviewer runs it for Done.

**Manual checks (if no CLI):**
- By hand, once, in the app: one Finder drop on the Scratchpad attaches one file, not two.
