# CT16: the pop-out reads the file in its language, and its changes side by side

Status: **Approved** (owner, 2026-12-08: "on the popout, make sure we use proper formatting based on the file. also
let's have an option to have side by side changes on the popout"). Rules marked *(default)* are the coordinator's; the
owner can change them.
Risk: **medium** (front end only; it reuses the existing, read-only `changes_diff` command; no new IPC, no permission).
Verification: the command in `docs/architecture.md`, "In force".
Depends on: CT14 (a click pops the file out), CT8 (the dialog), CV1 (`ChangesDiff`).

## Why
- The pop-out shows code through `MonacoWrapper`, whose `detectLanguage(filePath)` (`src/components/editor/MonacoWrapper.tsx:29`)
  knows a file only by its extension. A script with none (`bin/doctor`, `ade`, `Makefile`) and many common types
  (`.mjs`, `.php`, `.toml`, …) are shown as plain text, with no highlighting.
- The pop-out shows the file whole with its changes as gutter marks. To see what a line was, the owner opens the Changes
  view. The Changes view already has a side-by-side diff (`src/components/changes/ChangesDiff.tsx`, `renderSideBySide`)
  fed by `changes_diff` (`src-tauri/src/changes.rs:230`, HEAD against the working tree).

## The idea
1. **The language from the file, not only its extension.** `detectLanguage(path, text?)`:
   - the extension, as today, plus more of Monaco's languages *(default)*: `mjs cjs → javascript`, `mts cts → typescript`,
     `php`, `cs → csharp`, `scala`, `lua`, `dart`, `r`, `pl pm → perl`, `ps1 → powershell`, `bat cmd → bat`,
     `ex exs → elixir`, `clj → clojure`, `fs → fsharp`, `jl → julia`, `tf hcl → hcl`, `gql → graphql`,
     `vue svelte → html`, `mdx`, `hpp cc cxx hh → cpp`, `kts → kotlin`, `jsonc json5 → json`;
     `toml → ini` (Monaco has no TOML; `ini` colours its sections, keys and comments) *(default)*;
   - known names: `Dockerfile` and `Dockerfile.*` → dockerfile, `Makefile`/`GNUmakefile` → shell *(default: Monaco has
     no Makefile language; its recipes are shell)*, `.bashrc .zshrc .profile .bash_profile` → shell,
     `Gemfile Rakefile` → ruby;
   - else the first line's `#!`: `bash sh zsh dash ksh` → shell, `python*` → python, `node` → javascript,
     `deno bun` → typescript, `ruby`, `perl`, `php`, `pwsh` → powershell, `lua`, `Rscript` → r (through
     `/usr/bin/env [-S] X` too);
   - else plain text. An extension Monaco knows wins over a `#!`.
   Every Monaco view gets it: the pop-out, the view beside the tree, the editor tab and the Changes diff.
2. **Side by side in the pop-out.** For a file with changes, the dialog's header has a **Side by side** toggle
   (`aria-pressed`), beside "Open in a tab". On, the dialog shows `ChangesDiff` with `sideBySide`: HEAD on the left,
   the working copy on the right, from `changes_diff(root, path, oldPath, status)` with the file's status from the
   repository's latest `changes_status`. Off, the file whole with its marks, as today.
   - Remembered across pop-outs and restarts, under its own key, apart from the Changes view's Inline/Side by side
     *(default)*.
   - A file with no changes has no toggle and pops out whole *(default)*.
   - A status refresh of its repository reads the diff again, as it reads the file again today.
   - Binary or cut: the dialog says so as the Changes view does ("Binary file", "Showing the first N lines") *(default)*.
   - Pop-out only; the view beside the tree is unchanged *(default)*.

## Acceptance criteria
Language: `src/components/editor/__tests__/detectLanguage.test.ts`. Pop-out: `src/components/codetrail/__tests__/CodeTrailPopDiff.test.tsx`.
1. **ct16_lang_ext**: the new extensions map as listed; `x.toml` is `ini`; the existing ones are unchanged.
2. **ct16_lang_names**: `Dockerfile.dev`, `Makefile`, `.zshrc` and `Gemfile` map as listed.
3. **ct16_lang_shebang**: with no known extension, `#!/bin/bash`, `#!/usr/bin/env python3`, `#!/usr/bin/env -S deno run`
   and `#!/usr/bin/env node` map as listed; `x.ts` starting `#!/usr/bin/env node` stays `typescript`; no extension
   and no `#!` is `plaintext`.
4. **ct16_pop_lang**: the pop-out of `bin/doctor`, whose first line is `#!/bin/bash`, gives its editor the `shell`
   language.
5. **ct16_diff_toggle**: a changed file's pop-out has "Side by side", not pressed; pressed, `changes_diff` is asked with
   the file's root, path, oldPath and status, and the dialog shows the diff side by side, HEAD's text on the left and
   the working copy's on the right.
6. **ct16_diff_off**: pressed again, the dialog shows the file whole with its marks.
7. **ct16_diff_remembered**: the next pop-out of a changed file opens side by side, also after a new mount of the tab.
8. **ct16_diff_unchanged**: an unchanged file's pop-out has no toggle.
9. **ct16_diff_refresh**: a status refresh of its repository asks `changes_diff` again and the diff shows the new text.
10. Existing tests stay green (the Code trail and Changes tests, `MonacoWrapper.test.tsx`).
