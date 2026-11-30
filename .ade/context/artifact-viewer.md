# The Artifact viewer

Story AV1 (`_bmad-output/initiative-light-db-source/AV1-claude-artifact-viewer.md`). A `claude.ai/artifact/<id>`
link opens in a native child web view laid over the Artifact panel, signed in to claude.ai with a session of its own.

## The web view (`src-tauri/src/artifact.rs`)

- Label `artifact-viewer` (`LABEL`), a child of the window `main`, made with `Window::add_child` (Tauri's `unstable`
  feature). No other web view may use that label or one starting `artifact-viewer-`.
- **No IPC.** Capabilities name web views, not windows: `capabilities/default.json` has
  `webviews: ["main", "detached-*"]` (a window's capability reaches every child web view in it). No capability may
  match the label, use `windows`, or have a `remote` key; test `av_no_ipc_capabilities` reads every capability file.
  App commands from the label are refused by `artifact::gate_ipc`, which wraps the app's invoke handler
  (`av_no_ipc_invoke_rejected` sends one through Tauri's mock IPC). A new window or web view label must be added to
  `webviews` on purpose.
- **No script of ours.** No initialization script, no eval, devtools off. (Tauri still injects its own IPC bridge into
  every web view's main frame; the two rules above are what close it.)
- **Navigation** (`navigation()`): https on the default port, no user info, on a whole allowlisted host (the host or a
  subdomain of it): `claude.ai`, `claudeusercontent.com`, `claude.site`, `accounts.google.com`, `appleid.apple.com`,
  `challenges.cloudflare.com`. `about:blank` and `about:srcdoc` are allowed. Any other http(s) URL is cancelled and
  opened in the system browser (at most one every 2 s, and the same URL once a minute: on macOS every frame's
  navigation is checked). Every other scheme (`javascript:`, `data:`, `blob:`, `file:`, `tauri:`…) is cancelled. New
  windows (`window.open`, `target=_blank`) are never made: an http(s) one goes to the browser.
- **Its store.** `<app local data>/artifact-viewer` (`data_dir`), never the app's own folder: the WebView2 user data
  folder on Windows, the WebKitGTK context on Linux. On macOS WKWebView ignores the folder; on macOS 14+ it uses the
  data store `MACOS_STORE_ID` (fixed, `6b1e3a52-9c47-4d0f-a12e-587c0d93b461`), and on older macOS it runs incognito
  (signed in until the app quits).
- **Downloads** go to the Downloads folder under the suggested name's last component, cleaned and never over an
  existing file (`download_target`). Not a save dialog: a blocking dialog cannot run in the download callback.

## IPC (all `async`, all refused from the viewer itself)

- `artifact_open({ url, bounds })`: `url` must be an artifact link (`is_artifact_url`). Makes the web view at `bounds`,
  or navigates the one there.
- `artifact_bounds({ bounds })`: moves it; `null` hides it. `bounds` is `{ x, y, width, height }` in the main window's
  logical pixels, cut to the window; nothing left hides.
- `artifact_reload()`.
- `artifact_close()`: destroys the web view. Its store stays.
- `artifact_sign_out()`: with the web view open, clears its store (`clear_all_browsing_data`) and goes to
  `https://claude.ai/login`; closed, removes `data_dir` and, on macOS 14+, the data store.

## Events (to the window `main` only)

- Sent with `EventTarget::webview("main")`, so to the main web view and not to the viewer.
- `artifact-title` (string), `artifact-url` (the page's URL on each load), `artifact-handed-off` (a URL sent to the
  browser), `artifact-download` (`{ path, success }`; `path` is null on macOS).

## Front end

- `src/lib/artifactLinks.ts` (startup graph, tiny): `isArtifactUrl` mirrors the Rust check; `openLink(uri)` is the
  terminal's link handler. In the main window (App calls `setArtifactHost(true)`) an artifact link dispatches the window
  event `open-artifact` (`{ url }`); anything else, and every link in a detached window, goes to the browser.
- `src/lib/artifactViewer.ts` and `src/components/artifact/ArtifactPanel.tsx` load lazily.
  - Tabs: one web view, one tab per artifact (at most 12); switching navigates. `ade-artifact-tabs` keeps
    `{ urls, active }`, artifact links only.
  - The panel sits after the Changes panel, right of the terminal area. Every 150 ms (and on a resize) it sends the
    body's rect, cut to the panel (`webviewBounds`), or hides the web view while DOM content is over the body (checked
    with `elementFromPoint`), its menu is open, or its edge is dragged.
- Opening: a terminal link, the palette's "Toggle Artifact Panel", or the window event `toggle-artifacts`. No shortcut.
