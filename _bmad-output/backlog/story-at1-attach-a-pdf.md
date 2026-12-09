---
type: story
title: "AT1: attach a PDF to a prompt"
parent: ""
covers: []
after: []
assignee: ""
risk: medium
hitl: false
---

# AT1: attach a PDF to a prompt

Status: **Asked for by the owner** on 2026-12-09 ("on ade-terminal, I want to be able to attach PDF too").

Risk: **medium**. It copies files the user picks and types their new path into a terminal. The path is one the app
makes, never the file's own name, so no file name reaches the terminal as typed text. Review: the build's quick review
on the smaller model. Verification: the command in `docs/architecture.md`, unchanged.

Defaults the coordinator applied:
- **Three ways in**, for PDFs and images alike:
  - paste;
  - drop from Finder;
  - a new paperclip button that opens the file picker.
- **A file from disk is copied** into `~/.ade/attachments/` as `<ms>-<name>.<ext>`. `<name>` keeps only letters, digits,
  `.`, `_` and `-`, and is at most 60 characters. The original name is kept, minus anything unsafe, so the agent still
  sees "Report-Q3.pdf". A file name may hold spaces, quotes or a line break; typed into a shell, a line break presses
  Enter. The terminal only ever gets a path the app chose, as it does for pasted images today.
- **A pasted PDF** (no path) is saved the way pasted images are: `save_temp_image` with the extension `pdf`, which it
  already accepts.
- **At most 128 MB a file.** That is the Claude API's request limit
  (platform.claude.com/docs/en/build-with-claude/pdf-support). A bigger file is refused, and the message gives the limit.
  Claude Code reads a long PDF a few pages at a time, so page count is not checked.
- **The chip.** A PDF shows a `PDF` badge and its name instead of a thumbnail; × removes it, as for images.
- **Drops.** Tauri's own drop handling is on (no `dragDropEnabled` in `tauri.conf.json`). So a file dropped from
  Finder comes to the app as a drop event with its path, and the page's `onDrop` may never see it. The Scratchpad
  listens for that event and takes a drop that lands on it. The build checks by hand, once, that one drop attaches one
  file, not two.

## Today

Only images attach. Paste and drop filter on `image/*`; the preview is an `<img>`.

`src/components/Scratchpad.tsx:181-185`
```tsx
interface PastedImage {
  id: string;
  dataUrl: string;   // for preview
  tempPath: string;  // saved file path for CLI consumption
}
```

`src/components/Scratchpad.tsx:538-559` (in `handlePaste`)
```tsx
    // Web clipboard first (files pasted from a browser).
    if (clipboardData?.files && clipboardData.files.length > 0) {
      for (const file of Array.from(clipboardData.files)) {
        if (file.type.startsWith("image/")) {
          e.preventDefault();
          await saveImageBlob(file);
          return;
        }
      }
    }
    if (clipboardData?.items) {
      for (const item of Array.from(clipboardData.items)) {
        if (item.type.startsWith("image/")) {
          e.preventDefault();
          const blob = item.getAsFile();
          if (blob) {
            await saveImageBlob(blob);
            return;
          }
        }
      }
    }
```

`src/components/Scratchpad.tsx:580-590`
```tsx
  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const files = e.dataTransfer?.files;
    if (!files) return;
    for (const file of Array.from(files)) {
      if (file.type.startsWith("image/")) {
        await saveImageBlob(file);
      }
    }
  }, [saveImageBlob]);
```

`src/components/Scratchpad.tsx:619-626` (in `send`)
```tsx
    // Attached images go after the text as file paths for the CLI to read.
    let fullText = text;
    if (pastedImages.length > 0) {
      const imagePaths = pastedImages.map((img) => img.tempPath).join(" ");
      fullText = fullText.trim()
        ? `${fullText.trim()} ${imagePaths}`
        : imagePaths;
    }
```

`src/components/Scratchpad.tsx:1167-1175` (the preview)
```tsx
                <img
                  src={img.dataUrl}
                  alt="Pasted"
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "cover",
                  }}
                />
```

`src-tauri/src/lib.rs:302-311`
```rust
#[tauri::command(async)]
fn save_temp_image(base64_data: String, extension: String) -> Result<String, String> {
    use std::io::Write;

    // The extension becomes part of the file name: keep it a plain extension.
    if extension.is_empty() || extension.len() > 10 || !extension.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(format!("Unsupported image extension: {extension:?}"));
    }
    let home = env_home().unwrap_or_else(|| "/tmp".into());
    let dir = format!("{}/.ade/images", home.to_string_lossy());
```

## Change

A sketch; the build settles the details.

`src/components/Scratchpad.tsx`: an attachment has a kind and a name.
```diff
-interface PastedImage {
+interface Attachment {
   id: string;
-  dataUrl: string;   // for preview
+  kind: "image" | "pdf";
+  dataUrl?: string;  // image preview only
+  name: string;      // shown on the chip
   tempPath: string;  // saved file path for CLI consumption
 }
+const ATTACHABLE = (type: string) => type.startsWith("image/") || type === "application/pdf";
+const ATTACH_EXTS = ["pdf", "png", "jpg", "jpeg", "gif", "webp"];
```

Paste and drop take PDFs:
```diff
-        if (file.type.startsWith("image/")) {
+        if (ATTACHABLE(file.type)) {
           e.preventDefault();
-          await saveImageBlob(file);
+          await saveBlob(file);   // ext "pdf" for application/pdf
```

A drop from Finder, through Tauri's event:
```diff
+  useEffect(() => {
+    const off = getCurrentWebview().onDragDropEvent(async (e) => {
+      if (e.payload.type !== "drop" || !landsOn(boxRef.current, e.payload.position)) return;
+      for (const p of e.payload.paths) if (ATTACH_EXTS.includes(extOf(p))) await attachPath(p);
+    });
+    return () => { void off.then((f) => f()); };
+  }, [attachPath]);
```

The paperclip:
```diff
+  const pick = useCallback(async () => {
+    const picked = await open({ multiple: true, title: "Attach a PDF or image",
+      filters: [{ name: "PDF or image", extensions: ATTACH_EXTS }] });
+    for (const p of Array.isArray(picked) ? picked : picked ? [picked] : []) await attachPath(p);
+  }, [attachPath]);
```
`attachPath(p)` calls `invoke<string>("attach_file", { path: p })` and adds the chip. An error shows in the Scratchpad, as other errors there do.

Send is unchanged in shape: every attachment's `tempPath` goes after the text.

The chip:
```diff
-                <img
-                  src={img.dataUrl}
-                  alt="Pasted"
+                {a.kind === "pdf"
+                  ? <div className="pdf-chip"><b>PDF</b><span title={a.name}>{a.name}</span></div>
+                  : <img src={a.dataUrl} alt="Pasted" ... />}
```

`src-tauri/src/lib.rs`: a new command; the copy logic takes its folder, so tests never touch the real home.
```diff
+const ATTACH_EXTS: [&str; 6] = ["pdf", "png", "jpg", "jpeg", "gif", "webp"];
+const ATTACH_MAX: u64 = 128 * 1024 * 1024;
+
+#[tauri::command(async)]
+fn attach_file(path: String) -> Result<String, String> {
+    let home = env_home().ok_or("No home folder")?;
+    attach_file_in(&home.join(".ade").join("attachments"), Path::new(&expand_home(&path)))
+}
+
+/// Copies `src` into `dir` under a name the app makes: `<ms>-<safe name>.<ext>`.
+fn attach_file_in(dir: &Path, src: &Path) -> Result<String, String> {
+    // a file (not a folder), an allowed extension (any case), at most ATTACH_MAX bytes
+    // (from metadata, before any read); then the copy. A refusal writes nothing.
+}
```
plus `attach_file,` in the handler list beside `save_temp_image,` (`src-tauri/src/lib.rs:571`).

## Acceptance criteria

1. **at1_paste_pdf** (`src/components/__tests__/scratchpadAttach.test.tsx`). Pasting a file of type `application/pdf`
   calls `save_temp_image` with `extension: "pdf"` and shows a chip with `PDF` and the file name, and no `<img>`.
2. **at1_drop_from_finder** (same file, `@tauri-apps/api/webview` mocked). A drop of `/x/Report Q3.pdf` at a point on
   the Scratchpad calls `attach_file` with that path and shows a chip. A drop elsewhere in the window, or of
   `notes.txt`, calls nothing.
3. **at1_paperclip** (same file, `@tauri-apps/plugin-dialog` mocked). The paperclip opens the picker with `multiple:
   true` and the extensions `pdf png jpg jpeg gif webp`. Each picked path goes to `attach_file`. A cancel attaches
   nothing.
4. **at1_send_paths** (same file). With text, one image and one PDF, the terminal gets `<text> <image path> <pdf
   path>\r`. History keeps the text only, and the chips clear.
5. **at1_remove** (same file). × on a PDF chip removes it; a send then carries no path.
6. **at1_copy_safe_name** (`src-tauri/src/lib.rs` tests). `attach_file_in` copies the bytes unchanged. For the names
   `Report Q3.pdf`, `a\nb.pdf`, `x";rm -rf ~.pdf`, `ü.PDF` and a 200-character name, the new file's name matches
   `^[0-9]+-[A-Za-z0-9._-]{1,60}\.(pdf|png|jpg|jpeg|gif|webp)$`. The extension is lower case, and the file is inside the
   given folder.
7. **at1_refuses** (same). `attach_file_in` refuses a `.txt`, a folder, a missing path and a file over 128 MB (a
   sparse file made with `set_len`). The message for the last one says `128 MB`. A refusal leaves the folder empty.
8. **at1_registered** (same). `attach_file` is in the invoke handler list, and no test writes under the real home.

## Not in this story

- Other file types (Word, text, CSV).
- The mobile app.
- Removing old files from `~/.ade/images` and `~/.ade/attachments`.
- A page preview of the PDF.

## Verification

The reviewer's gate on 3d40dc3, 2026-12-09. Each line was run alone from the worktree root, after a no-network
`cp -Rc` of `mobile/node_modules` (lockfile shasum 45798af41156):

| # | Command | Exit | Counts |
|---|---|---|---|
| 1 | `npx tsc --noEmit` | 0 | clean |
| 2 | `npm test` | 0 | 190 files, 1654 tests (ct5b_keyboard did not flake); exit read from the all-green summary |
| 3 | `cd src-tauri && cargo test` | 0 | 573 passed, 3 ignored; at1_copy_safe_name, at1_refuses, at1_registered ok |
| 4 | `cd relay && cargo test` | 0 | 266 passed |
| 5 | `cd mobile && npx tsc --noEmit && npx jest` | 0 | 1 suite, 6 tests |
| 6 | `cd src-tauri && cargo check -p ade-hook` | 0 | finished |
| 7 | `cd src-tauri && cargo test -p ade-hook` | 0 | 102 + 9 passed |
| 8 | `npm run perf:check` | 0 | startup JS 880402 of 942581 bytes |

`~/.ade/attachments` did not exist after the run.

Test check: AC1 to AC8 each have their named test, and each passes (at1_paste_pdf, at1_drop_from_finder,
at1_paperclip, at1_send_paths, at1_remove, at1_copy_safe_name, at1_refuses, at1_registered). Of 14 in-place
mutations, each restored, 13 fail a test or the build. The survivor: dropping the `is_file` check, which is redundant
in effect (a folder's copy fails and removes its partial file).

Review for medium risk: the build's quick review on the smaller model, with no patch findings. It deferred these
items:
- a picked symlink is copied by content;
- a file that grows between the size check and the copy;
- Send does not quote a path with a space (also true before AT1, for images).

Still by hand, once (the owner): one Finder drop attaches one file.
