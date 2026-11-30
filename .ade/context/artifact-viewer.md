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
- **No script of ours.** No initialization script, no eval, devtools off.
- **One native call, and only this one.** `with_webview` is used once, on macOS only, on the viewer only (never the
  main web view): `mac_media` moves the viewer's own WKUIDelegate object to a subclass (no added state) whose
  `requestMediaCapturePermissionForOrigin` answers `WKPermissionDecisionDeny`, because wry's delegate grants camera
  and microphone (the app has a microphone usage description). The viewer is made on `about:blank`, the deny is
  awaited, and only then is the artifact loaded; if the deny fails the viewer is closed and nothing loads. Test
  `av_native_webview_builder` allows exactly that one `with_webview`; `av_media_capture_denied` checks the deny.
- **The channel-fetch residual, said plainly.** Tauri injects its IPC bridge into every web view's **top** frame (not
  subframes). Capabilities and `gate_ipc` refuse app and plugin commands, but Tauri 2.10 exempts
  `plugin:__TAURI_CHANNEL__|fetch` from the ACL, and channel payloads (PTY output among them) wait in one app-wide
  queue under sequential ids. Any script in the viewer's top frame could poll for them. So the **top frame** is held
  to `TOP_FRAME_HOSTS`, matched exactly: `claude.ai`, `www.claude.ai`, `accounts.google.com`, `appleid.apple.com`
  (plus `about:blank`); artifact content hosts (`claudeusercontent.com`, `claude.site`) and the bot check load only
  as subframes (`frame_policy`, test `av_top_frame_policy`). `on_page_load`, which sees the top frame only on every
  platform, replaces any other top frame with `about:blank` and offers it (`artifact-blocked`, reason `top-frame`).
  **What remains:** script that claude.ai itself serves in its top frame (a compromised or malicious claude.ai, or a
  script-injection flaw in it) can read terminal output through channel fetch; and a refused top-frame page can run
  for the moment between its commit and the `about:blank` replacing it. The owner is asked to accept this residual.
- **Navigation** (`navigation()`, every frame on macOS): https on the default port, no user info, on a whole
  allowlisted host (the host or a subdomain of it): `claude.ai`, `claudeusercontent.com`, `claude.site`,
  `accounts.google.com`, `appleid.apple.com`, `challenges.cloudflare.com`. `about:blank` and `about:srcdoc` are
  allowed. Any other http(s) URL is cancelled and **never opened by itself**: it is sent to the panel
  (`artifact-blocked`, reason `navigation`), which shows a bar, and only the user's click opens it in the browser.
  Every other scheme (`javascript:`, `data:`, `blob:`, `file:`, `tauri:`…) is cancelled silently. New windows
  (`window.open`, `target=_blank`, which WebKit allows only on a user gesture) are never made: an http(s) one goes
  to the browser, at most one every 2 s and the same URL once a minute (`HandOffGate`).
- **Its store.** `<app local data>/artifact-viewer` (`data_dir`), never the app's own folder: the WebView2 user data
  folder on Windows, the WebKitGTK context on Linux. On macOS WKWebView ignores the folder; on macOS 14+ it uses the
  data store `MACOS_STORE_ID` (fixed, `6b1e3a52-9c47-4d0f-a12e-587c0d93b461`), and on older macOS it runs incognito
  (signed in until the app quits).
- **Downloads are off in the viewer.** The download handler refuses every one and sends its URL to the panel
  (`artifact-blocked`, reason `download`); the bar offers "Open in browser" to download there (a `blob:`/`data:`
  link, which cannot leave the viewer, offers the artifact's own page). Test `av_download_denied`.

## IPC (all `async`, all refused from the viewer itself)

- `artifact_open({ url, bounds })`: `url` must be an artifact link (`is_artifact_url`). Makes the web view at `bounds`,
  or navigates the one there.
- `artifact_bounds({ bounds })`: moves it; `null` hides it. `bounds` is `{ x, y, width, height }` in the main window's
  logical pixels, cut to the window; nothing left hides.
- `artifact_reload()`.
- `artifact_close()`: destroys the web view. Its store stays.
- `artifact_sign_out()`: closes the web view first (after a best-effort `clear_all_browsing_data`), removes `data_dir`
  and, on macOS 14+, the data store, awaiting both and retrying (20 × 150 ms) while the closing view still holds them,
  and only then, if it was open, makes it again where it was (hidden if it was hidden) on `https://claude.ai/login`.
  A removal that never succeeds is an error ("try again"), not a quiet success. Nothing navigates while the store goes.
- Open, bounds, close and sign out hold one async lock (`BUILD`), so they never interleave in Rust.

## Events (to the window `main` only)

- Sent with `EventTarget::webview("main")`, so to the main web view and not to the viewer.
- `artifact-title` (string), `artifact-url` (the top frame's https URL on each load), `artifact-handed-off` (a
  new-window URL sent to the browser), `artifact-blocked` (`{ url, reason }`, reason `navigation`, `top-frame` or
  `download`: something refused, which the panel offers and opens only on a click).

## Front end

- `src/lib/artifactLinks.ts` (startup graph, tiny): `isArtifactUrl` mirrors the Rust check; `openLink(uri)` is the
  terminal's link handler. In the main window (App calls `setArtifactHost(true)`) an artifact link dispatches the window
  event `open-artifact` (`{ url }`); anything else, and every link in a detached window, goes to the browser.
- `src/lib/artifactViewer.ts` and `src/components/artifact/` load lazily; `docs/perf-budget.json` `mustBeLazy` names
  both (an entry starting `src/` matches that app path), so `npm run perf:check` fails if either reaches startup.
  - Every call to the native viewer goes through `viewerCall`, one queue in call order: a panel's closing
    `artifact_close` always lands before the next panel's `artifact_open` (test `av_close_open_race`).
  - `artifact-blocked` shows a bar, "Blocked <host>" (or "Downloads are off in the viewer") with "Open in browser"
    and ×. Nothing opens without that click; it opens through `openInBrowser`, http(s) only (`blockedOffer`, test
    `av_blocked_offer`).
  - Tabs: one web view, one tab per artifact (at most 12); switching navigates. `ade-artifact-tabs` keeps
    `{ urls, active }`, artifact links only.
  - The panel sits after the Changes panel, right of the terminal area. Every 150 ms (and on a resize) it sends the
    body's rect, cut to the panel (`webviewBounds`), or hides the web view while DOM content is over the body (checked
    with `elementFromPoint`), its menu is open, or its edge is dragged.
- Opening: a terminal link, the palette's "Toggle Artifact Panel", or the window event `toggle-artifacts`. No shortcut.
