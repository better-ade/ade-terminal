# Reveal in the file manager: `src/lib/reveal.ts`

Built in story RF1 (`_bmad-output/initiative-light-db-source/RF1-reveal-in-finder.md`). Shows a file or folder in the
OS file manager with it selected. Nothing is opened or run.

- **Only `revealItemInDir`** from `@tauri-apps/plugin-opener`, loaded with `import()` on use. Never `openPath`/`open`
  on a file: they launch it. Allowed by `opener:default` (plugin 2.5.3 includes `allow-reveal-item-in-dir`); no new
  capability. Components call `revealPath`, never the opener (test `rf_never_opens`).
- `revealPath(path | null) -> Promise<boolean>`: no path, or one the plugin can't resolve (it canonicalizes, so a
  missing path rejects), shows a toast through the `agent-notification` window event (`{ title, body }`, App's toast)
  and does nothing else.
- `revealLabelFor(platform)` / `revealLabel()`: "Reveal in Finder" (macOS), "Show in Explorer" (Windows), "Open
  Containing Folder" (anything else). From `navigator.platform || navigator.userAgent`, as `lib/shortcuts.ts` does.
- `tabRevealPath(tab, cwds)`: `editorFilePath`, else `sourceRoot`, else `contractsRoot`, else the terminal's folder
  (`tabCwd`). Used by the tab menu and the palette command (id `reveal`).
- `src/components/ContextMenu.tsx`: a right-click menu (`role="menu"`, items `role="menuitem"`) in the tab menu's look
  (`.ctx-menu` in `index.css`). Used by the source tab's tree, the side panel's file
  browser and the sub-terminal strip. It moves in to stay inside the window; `focusFirst` is for one opened by key (story FS2).
- `src/components/PreviewPanel.tsx` (story RF2): both Preview headers reveal the previewed file through `revealPath`,
  shown only when there is one: a text button popped out, an icon button docked, each named and titled `revealLabel()`.
