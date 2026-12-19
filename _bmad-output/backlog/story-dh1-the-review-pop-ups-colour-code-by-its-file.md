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

Status: **Approved** (2026-12-19, the owner: "on the ade-terminal popup, make sure we have a code viewer based on the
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
(the reviewer's record goes here)
