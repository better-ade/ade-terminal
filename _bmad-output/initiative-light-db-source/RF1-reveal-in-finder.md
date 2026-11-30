# RF1: open a file or folder in Finder

Status: **Approved** (owner, 2026-11-30: "add open in finder").
Risk: **medium** (it hands a path to the OS file manager; it writes nothing and never runs the file). Verification:
the command in `docs/architecture.md`, "In force".

## The idea
Wherever ade-terminal shows a file or folder, a right-click offers to show it in the OS file manager, with that item
selected. The label follows the OS: **Reveal in Finder** (macOS), **Show in Explorer** (Windows), **Open Containing
Folder** (Linux). It uses `revealItemInDir` from `@tauri-apps/plugin-opener`, which is already a dependency, and
`opener:default` already allows it. It never calls `openPath`, which would launch the file (an `.app`, a `.command` or
a script).

## Acceptance criteria (each named by its test)
1. **rf_source_tree**: right-clicking a file or folder in the source tab's tree shows the menu item, and choosing it
   reveals that path (vitest, the opener mocked).
2. **rf_file_browser**: the same in the side panel's file browser (vitest).
3. **rf_tab**: a terminal tab's right-click menu reveals the tab's working folder; a source or editor tab reveals its
   root or its file (vitest).
4. **rf_palette**: a palette command with the same label reveals the active tab's file, or else its folder (vitest).
5. **rf_label_per_os**: the label is "Reveal in Finder", "Show in Explorer" or "Open Containing Folder" by platform
   (vitest).
6. **rf_never_opens**: no code path for this feature calls `openPath` or `open` on a file. A test over the module
   checks that only `revealItemInDir` is used. A missing path shows a toast and does nothing else (vitest).
7. **rf_budget**: the startup JS stays within LW1's budget (`npm run perf:check`).

## Out of scope
- Opening a file in another app ("Open with…").
- A "Copy path" item. It may come later as its own story.
