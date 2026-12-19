---
type: story
title: "DH1: the review pop-ups colour code by its file"
parent: ""
covers: []
after: [TT4]
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# DH1: the review pop-ups colour code by its file

Status: **Done** (2026-12-19, ade-reviewer, gate green on 80edcbb; approved the same day by the owner: "on the ade-terminal popup, make sure we have a code viewer based on the
type of file extension").

Risk: **medium**. A front-end change to two read-only viewers. It adds no IPC command, write, process or secret.
- Review: the build's quick review on the smaller model.
- Verification: the command in `docs/architecture.md`.

## Today (origin/main 10065c1, release 0.45.0)
- File views already pick a language by extension. `CodeView` (`src/components/viewer/CodeView.tsx`) hands its `path`
  to `MonacoWrapper`, which calls `detectLanguage(filePath, text?)` (story CT16): the extension, else the file name,
  else a `#!` line, else `plaintext`. The Preview, the file pop-out, the Source tab and the Code trail all use it.
- The two diff pop-ups do not. They give `CodeView` a made-up `.diff` path, so every file shows as plain text:

`src/components/codetrail/TaskReview.tsx:217-225`
```tsx
                <CodeView
                  key={reviewKey(file)}
                  // Its own model: never the file's (an open tab's), and no language checks on diff text.
                  path={`${file.root}/.task-${newest}/${file.path}.diff`}
                  head={{ text: shown.text, size: shown.text.length, truncated: false, binary: false, lossy: false }}
                  focusOnMount={false}
                  marks={marks}
                  links={links}
                />
```

`src/components/codetrail/PullRequestDialog.tsx:141-150`
```tsx
                  <CodeView
                    key={selected}
                    // Its own model: never the file's (an open tab's), and no language checks on diff text.
                    path={`${root}/.pr-${pr.number}/${selected}.diff`}
                    head={{ text: diff.text, size: diff.text.length, truncated: false, binary: false, lossy: false }}
                    focusOnMount={false}
                    marks={marks}
                    links={links}
                    overlay={overlay}
                  />
```

## Change
1. **`CodeView` takes an optional `language`.** When given, `MonacoWrapper` uses it in place of its own
   `detectLanguage` answer. Absent, nothing changes for any other viewer.
2. **The Task review pop-up** (`TaskReview`) passes `language={detectLanguage(file.path)}`: the real file's language,
   by its extension or name. The diff text is not passed, so a `#!` line inside a diff is never read.
3. **The pull request pop-up** (`PullRequestDialog`) does the same with `detectLanguage(selected)`.
4. **The model stays the pop-up's own.** The `.task-…/….diff` and `.pr-…/….diff` paths stay as they are, so the pop-up
   never shares a model with an open tab of the same file.
5. **No error marks on diff text.** Diff text is not valid code, so the pop-up's editor shows no validation marks:
   `renderValidationDecorations: "off"` in its options (a `CodeView` prop the two pop-ups set, or set with
   `language`; the builder picks one and says which).
6. **What stays.** The `+`/`-` line text, the gutter labels (the file's own line numbers), the green and red marks
   (`diffMarks`), the `path:line` links and the PR comment overlay all stay as they are.
7. **The contract.** In `.ade/context/code-trail.md`, where `CodeView` and `detectLanguage` are described, name DH1:
   the `language` prop and the two pop-ups' use of it.

## Decisions (coordinator defaults; the owner can change them)
- **Colour the diff as it is**, with its `+`/`-` prefix and commit heading lines. A side-by-side Monaco diff
  (`ChangesDiff`) would need both whole files per commit: a bigger change, not this story.
- **An unknown extension stays plain text**, as `detectLanguage` does today.
- **Real `.diff` and `.patch` files** are not touched: Monaco has no diff language.

## Acceptance criteria
| AC | Criterion | Test |
|---|---|---|
| 1 | `CodeView` given `language` hands that language to the editor; without it, the editor gets `detectLanguage(path)` as today | `dh1_codeview_language` (`src/components/viewer/__tests__/CodeView.test.tsx`) |
| 2 | The Task review pop-up shows a `.ts` file's diff with language `typescript`, a `.py` file's with `python`, a `Makefile`'s with `shell`, and an unknown extension's with `plaintext`; its model path still ends in `.diff` | `dh1_task_review_language` (`TaskReview.test.tsx`) |
| 3 | The pull request pop-up shows a file's diff with that file's language; its model path still ends in `.diff` | `dh1_pr_language` (`PullRequestDialog.test.tsx`) |
| 4 | Both pop-ups' editors get `renderValidationDecorations: "off"`; other viewers' options are unchanged | `dh1_no_error_marks` |
| 5 | A `#!/usr/bin/env python3` line inside a diff of `notes.txt` does not make it `python` | `dh1_diff_text_not_read` |

## Out of scope
A side-by-side diff, a diff language for real `.diff` files, any change to `detectLanguage`'s table, the Preview, the
file pop-out, `trail_commit_diff` or `gh pr diff`.

## Verification
**Run by ade-reviewer, 2026-12-19, in the build worktree, on 80edcbb (on origin/main 10065c1).** Overview: the gate for DH1. Each line exited 0.

1. `npx tsc --noEmit`: exit 0, clean.
2. `npm test`: exit 0; 203 files, 1790 tests passed.
3. `cd src-tauri && cargo test`: exit 0; 597 passed, 0 failed.
4. `cd relay && cargo test`: exit 0; 349 passed, 0 failed.
5. `cd mobile && npx tsc --noEmit && npx jest`: exit 0; 1 suite, 6 tests passed.
6. `cd src-tauri && cargo check -p ade-hook`: exit 0.
7. `cd src-tauri && cargo test -p ade-hook`: exit 0; 102 + 9 passed. The known slow-ade flake did not fail.
8. `npm run perf:check`: exit 0; startup JS 883642 of 942581 bytes.

Test check: each criterion has a named test that asserts the language handed to the editor and would fail without the change (the editor would get plaintext or the path-derived language): `dh1_codeview_language`, `dh1_task_review_language`, `dh1_pr_language` (also asserts the model stays the pop-up's own `.diff` and that the PR dialog imports `detectLanguage` from the Monaco-free module), `dh1_no_error_marks` (language set and `renderValidationDecorations` is "off"), `dh1_diff_text_not_read` (a `#!/usr/bin/env python3` line in a `.txt` diff stays plaintext).

Review findings (one quick pass):
- The move of `detectLanguage` to `src/components/editor/detectLanguage.ts` is within the story and is byte-identical: the tables and functions, compared against 10065c1's MonacoWrapper.tsx, differ by nothing (only the header comment is new). MonacoWrapper re-exports it (MonacoWrapper.tsx:8-9), so ChangesDiff's import (src/components/changes/ChangesDiff.tsx:5) still works. It keeps Monaco out of the docked Code trail chunk, which the perf check supports. This is a refactor with no change to the table, as "out of scope" requires.
- `renderValidationDecorations: "off"`: true for both pop-ups. Both render CodeView, which passes `readOnly` (src/components/viewer/CodeView.tsx:160); MonacoWrapper applies READ_ONLY_OPTIONS, which holds `renderValidationDecorations: "off"` (src/components/editor/MonacoWrapper.tsx:65-70, merged at :198-201). Nothing to add.
- Path-only detection: TaskReview.tsx:223 and PullRequestDialog.tsx:146 call `detectLanguage(path)` without text, so diff text never selects the language.
- No high, medium or low finding open. Scope: 10 files, all in the story (code, tests, story file, `.ade/context/code-trail.md`).

Definition of Done: criteria covered by tests, gate green, within the story, contract noted in `.ade/context/code-trail.md`. Related: story DH1. Not pushed.

