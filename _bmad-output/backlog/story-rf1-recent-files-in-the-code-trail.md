---
type: story
title: "RF1: the Code trail lists recent files"
parent: ""
covers: []
after: []
assignee: ""
specialist: frontend
risk: high
hitl: false
---

# RF1: the Code trail lists recent files

Status: **Draft** (owner, 2026-12-10: "add recently open files or generated files list", no screenshot). Risk: **high**.
It lists file paths from outside any repo, and the names of files an agent made can hold personal data or point at
secrets. It also changes a rule the access model keeps (CT9: outside files are counted, never listed). So: the build's
thorough review plus one adversarial pass on the stronger model, at most one fix round (`.ade/rules.md`, section 3).
Verification: the command in `docs/architecture.md`.

Defaults the coordinator applied (the owner can change them):
- One list, "Recent files", in the docked Code trail of a terminal tab. Newest first. A click opens the file.
- It holds files the person opened in Preview and files this tab's agents wrote.
- A click gives the file to the same open path a terminal click uses (`openFileFromTerminal`).

## Today
- Ledger mode (CT9) lists edited files only inside a readable repository. The rest are counted as `outside` and
  never listed (`session-ledger.md`: "counted, never listed"; `session_ledger.rs` `group` and `repo_of`).
- Why: the docs record the rule, not a reason. The code shows one. `trail_read` serves only roots in the
  `TrailRegistry`, and a root is only made from a folder that passes `check_added` (inside a git repo, not home, not
  `~/.claude*`). A file in no repo has no root to be read through. The paths come from an agent's transcript, which an
  agent (or a prompt that fooled it) controls. So "outside" was kept as a number.
- Preview has no such check. `read_text_head`, `read_file` and `read_file_base64` read any path the webview gives
  them (`.ade/context/side-panel-files.md`). So a listed path is as readable as a terminal link already is. This story
  adds names to a list; it adds no read access.
- Preview's file is `Tab.previewPath`, set from `handlePreviewOpen` (`src/lib/openFile.ts`). It keeps one file, so
  there is no history of opened files.

## Change
1. **Opened.** Each file the person opens in Preview (a terminal link, the file browser, the trail's own links; all
   reach `handlePreviewOpen`) is added to the tab's `recentOpened`: absolute path plus the time. Newest first, no
   duplicates (a repeat moves to the top), at most **20**. It is saved with the session, so it **survives a restart**.
   It is device-local (added to `SESSION_LOCAL_FIELDS` in `sync.rs`, like `previewPath`), so it never syncs.
2. **Generated.** The session ledger (CT9) already reads each successful `Edit`, `Write`, `MultiEdit` and
   `NotebookEdit` from the tab's agent transcripts, with a time. The ledger gains `recent`: those files by absolute
   path, newest first, at most **20**, both inside and outside repos. It comes from the same transcript lines. It
   reads no file contents. It is not saved: after a restart it comes back with the ledger while the session is
   followed.
3. **One rule decides what may be listed**, in Rust (`src-tauri/src/recent_files.rs`, `recent_listable(path, home)`),
   used for generated files in the watch and for opened files through a new command `recent_files_filter({ paths })`
   -> `bool[]`. A path is listed only when all hold:
   - it is a plain absolute path (no `.`/`..`/NUL, at most 4096 bytes);
   - it is a regular file that exists now (links followed; a folder, FIFO or missing file is not listed);
   - the path as given and its canonical form are **not** home, a folder holding home, or inside any `~/.claude*`
     (any case; what `is_home_or_claude` refuses), so a link in `/tmp` to a `~/.claude` file is refused;
   - no part of the path starts with `.` (so `.ssh`, `.aws`, `.gnupg`, `.env`, `.config`, `.git` are never listed).
   A path that fails is dropped without a trace: no row, no count of it beyond today's `outside`.
4. **What is listed.** A repo file edited by an agent. A file an agent wrote in a temp or scratch folder, or on the
   Desktop or in Downloads (an HTML report, a PDF made by a `Write` call). A file the person opened from anywhere that
   passes the rule. **What still is not:** anything under `~/.claude*`; hidden files and folders; home itself;
   directories; files that are gone; files made only by a shell command, a formatter, git or an MCP tool (the ledger
   never sees them; see the follow-up).
5. **The list.** In `CodeTrailTab`, one collapsible group "Recent files" above the tools row, in folder view and in
   ledger mode. A row: file name, its folder (home shown as `~`), a tag "opened" or "written" ("written" when both),
   a relative time. Merged by path, newest first, 20 rows at most. Empty: the group is hidden. Opened entries are
   asked of `recent_files_filter` on each show, so one that went missing or is no longer listable drops out.
6. A click calls `openFileFromTerminal(path)`. With the trail showing, Preview is not docked, so the file pops out
   (PO1). `trail_read` is not used and still refuses a path outside the registered roots. `outside` and its note are
   unchanged.

## Acceptance criteria
1. `rf1_opened_newest_first_capped` (`src/lib/__tests__/recentFiles.test.ts`): opening files through
   `handlePreviewOpen` fills the tab's `recentOpened` newest first; a repeat moves to the top; the 21st drops the oldest.
2. `rf1_opened_survives_restart` (`src/stores/__tests__/recentFilesSession.test.ts`): `recentOpened` saves and loads
   with the session; a non-string, relative or over-long entry is dropped on load; `rf1_recent_is_device_local`
   (`src-tauri/src/sync.rs` test module): the field is in `SESSION_LOCAL_FIELDS`.
3. `rf1_listable_rule` (`src-tauri/src/recent_files.rs` test module): refuses a file under `~/.claude`, under
   `~/.claude-x` in other letter case, a link to either, a path with a hidden part (`.ssh/id_rsa`), home itself, a
   relative or `..` path, a folder, a missing file; accepts a file in a temp folder and in a repo.
4. `rf1_ledger_recent_lists_outside` (`src-tauri/src/session_ledger.rs` test module): a successful `Write` to
   `<tmp>/report.html` (in no repo) is in `recent`, newest first, capped at 20; a failed edit (`is_error`) is not;
   a file the rule refuses is not; `outside` keeps today's value.
5. `rf1_no_new_access` (`src-tauri/src/code_trail.rs` test module): after `set_ledger` with an outside file in
   `recent`, the tab's registered roots are the same as before, and `trail_read` of that path is refused.
6. `rf1_filter_command_gates_opened` (`src/lib/__tests__/recentFiles.test.ts`): opened entries go through
   `recent_files_filter` before they show; a refused one is not shown, and a refused path is never saved.
7. `rf1_list_renders_merged` (`src/components/codetrail/__tests__/RecentFiles.test.tsx`): opened and written entries
   merge by path, newest first, tagged, at most 20 rows; the group shows in folder view and in ledger mode; it is
   hidden when empty.
8. `rf1_click_opens_the_file` (same file): a click on a row calls `openFileFromTerminal` with the absolute path
   (for a repo file too), and calls no `trail_read`.

## Context store
- New `.ade/context/recent-files.md`: `recent_files_filter`, `recent_listable` (the rule above), `Tab.recentOpened`
  (shape, cap 20, saved, device-local) and the `recent` field.
- Update `.ade/context/session-ledger.md`: the `SessionLedger` type gains `recent`; the `outside` line says it is
  still counted, and that the files the rule allows are now also named in `recent` (no new read access).
- Update `.ade/context/code-trail.md`: "This session's edits" names the Recent files group.
- Note in `.ade/context/side-panel-files.md`, "The panel": `handlePreviewOpen` also records the opened file.

## Not in this story (follow-up, one line each)
- Files made by a shell command or a script (a PDF a Python script wrote): the ledger sees only the four edit tools.
  A later story would need a new, careful source.
- Pin, remove or clear a row; a per-file "forget".
- Showing which agent wrote a file.
- Recording files opened in the trail's own dialog (only Preview opens are recorded).
