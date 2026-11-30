# AV1: open Claude artifacts in the terminal

Status: **Approved** (owner, 2026-11-30: "also add a https://claude.ai/artifact/… viewer", "an artifact claude viewer").
Risk: **high** (it holds a claude.ai sign-in session in an embedded web view; sign-in is high whatever the size).
Review: the build's thorough review plus one adversarial pass, on the stronger model; at most one fix round.
The owner approved a second fix round on 2026-11-30, after the re-review (N1 to N4, M1).
Verification: the command in `docs/architecture.md`, "In force".
Queued after: CV1, CV2 (same checkout). Shares the right-side panel slot with the preview and Changes panels.

## The idea
A `claude.ai/artifact/…` link opens inside the terminal, on the right, rather than in the browser:
- Clicking an artifact link in terminal output, or pasting one into the panel's address field, opens it in an
  **Artifact** panel on the right. The panel has the title, ↻ reload, "Open in browser" and close.
- claude.ai refuses to load in an iframe, and artifacts need you to be signed in. So the panel is a **separate native
  web view** (Tauri `WebviewBuilder` as a child of the main window), laid over the panel's area and kept in step with
  its size. It is not an iframe and not part of the app's own page.
- **Sign-in:** the first time, the claude.ai sign-in page shows in that web view. You sign in there yourself. The
  session is kept in a **separate, persistent data store** for this web view only, so it survives restarts and the app
  never reads it. "Sign out" in the panel menu clears that store.
- **Isolation:**
  - The web view gets **no Tauri IPC**: no `invoke`, no app capabilities, no access to the app's own windows.
  - Navigation is limited to `claude.ai` and the sign-in hosts it uses. Any other link is blocked, and the panel
    offers it in the system browser; only your click opens it. A new window the page opens is offered the same
    way. Only `claude.ai` and its sign-in hosts may be the
    page itself (the top frame); artifact content hosts load only inside it.
  - Downloads are off in the viewer; the panel offers Open in browser. (Owner default, applied by the coordinator in
    the review fix round, 2026-11-30.)
  - Camera and microphone are refused in the viewer.
  - It runs no injected script.
- Several artifacts open as tabs inside the panel, and the last one opened is remembered.
- Other links (`claude.ai/chat/…`, `claude.ai/code/…`) still open in the browser. This viewer is for artifacts only.

## Acceptance criteria (each named by its test)
1. **av_link_routing** (vitest): a clicked or pasted `https://claude.ai/artifact/<id>` (with or without `www.` and a
   path suffix) opens the Artifact panel. Other claude.ai links and look-alike hosts (`claude.ai.evil.com`,
   `evilclaude.ai`) do not.
2. **av_native_webview** (Rust): opening an artifact creates a child web view with the URL, a dedicated persistent data
   directory under the app's data folder, and no IPC or capabilities. Closing the panel destroys it.
3. **av_navigation_allowlist** (Rust): navigation to `claude.ai` and the listed sign-in hosts is allowed. Every other
   host is cancelled and offered in the panel, never opened without a click (`av_blocked_navigation_is_offered_not_opened`,
   `av_blocked_offer`). The allowlist matches whole hosts (exact or `.suffix`), never substrings; the top frame is
   held to `claude.ai` and its sign-in hosts (`av_top_frame_policy`).
4. **av_no_ipc** (Rust): the web view's capability set is empty; a test asserts the capability file doesn't list its
   label, and that an `invoke` from that label is rejected.
5. **av_bounds_follow_panel** (vitest + Rust): resizing or hiding the panel moves, resizes or hides the web view. It
   never covers the terminal.
6. **av_sign_out** (Rust): "Sign out" clears the web view's data directory and reloads to the sign-in page.
7. **av_tabs** (vitest): two artifacts open as two tabs, and the last opened is restored on restart (the URL only,
   never cookies).
8. **av_budget** (`npm run perf:check`): the panel's code is lazy and stays out of the startup graph.

## Out of scope
Reading or editing an artifact's content from the app (no scraping, no automation of claude.ai); chats; offline copies.
Signing in for you: you always type your own credentials into claude.ai's page.
