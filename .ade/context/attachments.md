# Scratchpad attachments: `attach_file` and `save_temp_image`

Built in story AT1 (`_bmad-output/backlog/story-at1-attach-a-pdf.md`). The Scratchpad sends an image or a PDF to the
agent as a file path after the prompt text: `<text> <path> <path>\r`. History keeps the text only.

- **From disk** (a drop from Finder, the paperclip): `invoke("attach_file", { path }) -> String`, the copy's path.
  Copies to `~/.ade/attachments/<ms>-<name>.<ext>`. `<name>` keeps letters, digits, `.`, `_`, `-`; each other run is
  one `-`; at most 60 characters ("Report Q3.pdf" is `<ms>-Report-Q3.pdf`). `<ext>` is lower case. A taken name bumps
  `<ms>`; nothing is overwritten. The logic is `attach_file_in(dir, src)` in `src-tauri/src/lib.rs` (tests pass a
  temp dir).
- **Allowed:** `pdf png jpg jpeg gif webp` (`ATTACH_EXTS`, the same list in `Scratchpad.tsx`), a regular file, at
  most 128 MB. Anything else is an `Err` naming the reason ("... is over 128 MB ..."); nothing is written.
- **Pasted or dropped in the page** (clipboard, HTML5 drop): `save_temp_image` with `extension` from the blob's type,
  `pdf` for `application/pdf`. Saved under `~/.ade/images/`. Not size-checked.
- **Finder drops** come from `getCurrentWebview().onDragDropEvent`; only `type === "drop"` on the Scratchpad's box
  attaches. The position is in points on macOS and Linux, device pixels on Windows (wry 0.54).
- **Chip:** `data-attachment="image" | "pdf"`; an image shows its preview, a PDF a `PDF` badge and its name; the
  remove button is labelled "Remove attachment". Paperclip button: "Attach a PDF or image".
- Old copies are not cleaned up (out of scope for AT1).
