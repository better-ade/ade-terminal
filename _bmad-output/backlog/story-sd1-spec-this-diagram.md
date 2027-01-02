---
type: story
title: "SD1: Spec this diagram"
parent: ""
covers: []
after: []
assignee: ""
specialist: fullstack
risk: medium
hitl: false
---

# SD1: Spec this diagram

Status: **In review** (plan approved by the owner, 2027-01-02). Review 1 blocked 8527daa: unsaved edits were lost; fixed since. Review 2 blocked f0c30c9: a kept draft could overwrite a file changed on disk meanwhile; fixed since. Review 3 passed d73e99a with nits. Review 4 blocked ffc599f: overlapping saves could lose text; fixed in c83e927, which review 5 passed with low findings (below).

Risk: **medium**. It adds one IPC command that creates a file, and one dependency (`ade-diagram` 0.2.0, 0.3.0 since 2027-01-02, MIT, no
dependencies of its own) from its GitHub release, pinned by the lockfile's integrity hash.
- Verification: the command in `docs/architecture.md`.

## Today (origin/main a005855, release 0.48.0)
`EditorTab` opens `.mmd` and `.mermaid` files with the text, a diagram chat and a preview. Nothing turns a diagram into
the start of a spec. `write_text_file` replaces whatever is at the path.

## Change
1. **A "Spec this diagram" button** above the text of a diagram file (`src/components/editor/SpecDiagramBar.tsx`).
2. It converts the editor's text, unsaved edits included, with `ade-diagram`'s `convert`. The diagram is not saved.
3. It writes `<name>.spec-prompt.md` beside the diagram and opens it in a tab. A taken name goes to `-2`, `-3`, up to
   100; a file already there is never replaced.
4. **`write_new_text_file(path, content) -> bool`** (`src-tauri/src/lib.rs`) creates the file in one step, and returns
   `false` when the path is taken, by a link too.
5. When the diagram can't be converted or the file can't be written, the bar says why, with the line when there is one.
   The error belongs to the text it was about, so it is gone after an edit.
6. **Unsaved edits outlive a tab switch, for every editor tab** (`src/lib/editorDrafts.ts`). The button brings the prompt
   to the front, and only the active tab is mounted, so the diagram's unsaved edits were lost. They are now kept in
   memory until the tab is saved or closed, and closing such a tab from the background asks first.
   When the file changed on disk meanwhile, a notice says so and saving waits for "Use the disk version" or "Keep mine".
   A tab left during a save waits for it on return.
7. **Each editor tab has its own state** (`EditorTab` is keyed by tab), and a `.spec-prompt.md` file opens as source.

## Decisions
- ADE has no converter of its own: the mapping belongs to `better-ade/ade-diagram` (`docs/surfaces.md` there).
- The converter loads on the first click, not at startup (`.ade/context/perf-budget.md`).

- A prompt opens as source: it quotes the diagram's labels, which may hold Markdown links or images.

## Acceptance criteria
| AC | Criterion | Test |
|---|---|---|
| 1 | The prompt is written beside the diagram and opened | `sd1_writes_beside_and_opens` (`src/components/__tests__/EditorTabSpec.test.tsx`) |
| 2 | A taken name goes to `-2`, then `-3` | `sd1_never_replaces` |
| 3 | The command creates a new file and never replaces a file or writes through a link | `write_new_text_file_creates_and_never_replaces` (`src-tauri/src/lib.rs`) |
| 4 | Unsaved edits are converted, and the diagram is not saved | `sd1_unsaved_edits` |
| 5 | A diagram that can't be converted shows the message and line, and writes nothing | `sd1_bad_diagram`, `sd1_empty_diagram`, `sd1_late_error` |
| 6 | A failed write shows the reason and opens nothing | `sd1_write_fails` |
| 7 | Other files have no button | `sd1_only_diagrams` |
| 8 | The diagram's unsaved edits are there on return, the file is untouched, and closing it from the background asks | `sd1_edits_survive`, `sd1_edits_outlive_the_file` |
| 9 | A saved, undone or closed tab keeps no draft | `sd1_draft_dropped` |
| 10 | The prompt opens as source | `sd1_edits_survive` |
| 12 | A file changed on disk while its tab was away is not overwritten until the user chooses | `sd1_changed_on_disk`, `sd1_use_disk` |
| 13 | Leaving during a save comes back right, and the unsaved dot stays on while a dirty tab loads | `sd1_save_in_flight`, `sd1_saved_in_background`, `sd1_dot_stays` |
| 14 | Saves of one tab run one at a time, and text that differs from the last save stays, marked unsaved | `sd1_overlapping_saves`, `sd1_undone_save_fails`, `sd1_save_after_failure` |
| 15 | A label is no image, and no link that hides its address, in the rendered prompt | `sd1_label_is_no_link` |
| 11 | After 100 taken names it says so | `sd1_name_limit` |

## Known limits (already so on a005855, not changed here)
- Closing the window does not ask about unsaved editor tabs (`src/App.tsx`).
- "Move to New Window" loses an editor tab's unsaved edits without asking (`detachTab`).
- A file changed on disk while its tab is in front is not noticed.
- A diagram file never shows "Save failed": only the other files' layout shows it. The text stays, marked unsaved.

## Known limits (new with this story)
- A prompt switched to Rendered shows its diagram labels' Markdown, such as bold. Since `ade-diagram` 0.3.0 a label can't be
  an image, or a link that hides its address; a bare web address in a label still becomes a link that shows it.
- Split sizes and the Source toggle start afresh when switching between editor tabs.
- A save that never finishes leaves its tab on "Loading" on return; one that fails while the tab is away shows no error,
  but the text is kept and still counts as unsaved.
- A second save waits for the first. Closing the window before the first ends loses the second; a write that never ends
  holds back every later save of that tab.
- A tab closed and reopened during a save can show the text from before it, with no notice.
- "Use the disk version" takes the text as it was when the tab came back.
- `CodeTrailLinks.test.tsx` ("path:line text in a file opens that line in another root") is intermittent, cause unknown:
  it failed in 2 full runs of this branch and 0 of 13 of a005855. It calls none of this story's code.

## Verification
Each commit's run is reported with its review; the gate is the reviewer's.
