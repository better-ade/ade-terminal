# Spec this diagram (story SD1)

- **Converter:** `ade-diagram`, from its GitHub release, pinned in `package-lock.json`. `convert(text)` returns
  `{ prompt }` or `{ error: { code, message, line? } }`. ADE writes no mapping of its own. Import it lazily.
  Since 0.3.0 it escapes `](` in labels. The package also has a drawing canvas under `./canvas`, which ADE doesn't import.
- **File:** `<name>.spec-prompt.md` beside the diagram, then `-2`, `-3`, up to 100 (`src/lib/specPrompt.ts`). Never replaced.
- **IPC:** `write_new_text_file(path, content) -> bool` creates a file; `false` when the path is taken, by a link too.
  It does not create folders. `write_text_file` replaces; use it only for a file the user is saving.
- **Editor drafts:** `src/lib/editorDrafts.ts` holds an editor tab's unsaved text, and the disk text it is based on,
  by tab id, in memory. Save an editor tab through `saveDraft`. `EditorTab` keeps and
  drops it, `closeTab` and `detachTab` drop it, and `editorDirty` answers from it for tabs in the background.
