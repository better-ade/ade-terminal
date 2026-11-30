//! The Artifact viewer (story AV1): a `claude.ai/artifact/…` link opens in a
//! native child web view laid over the Artifact panel, signed in with a
//! claude.ai session that lives in that web view's own data store.
//!
//! Isolation, which is what review checks:
//! - The web view's label is `LABEL`. No capability names it, and the
//!   capability files name webviews, not windows, so the main window's grants
//!   do not spread to this child (`av_no_ipc`). Tauri still injects its IPC
//!   bridge into every web view's main frame; app commands from `LABEL` are
//!   refused by `gate_ipc`, and plugin commands by the ACL (no capability
//!   matches). One IPC path is outside both: Tauri exempts
//!   `plugin:__TAURI_CHANNEL__|fetch` from the ACL, and channel data (PTY
//!   output included) waits there under sequential ids. So only hosts we trust
//!   may be the TOP frame (`top_frame_allowed`: claude.ai and its two sign-in
//!   hosts); artifact content hosts load only as subframes, which get no
//!   bridge. The residual (accepted by the owner, 2026-11-30): script served in an
//!   allowed top frame (claude.ai, accounts.google.com, appleid.apple.com),
//!   and a refused top frame, which runs until its script yields and the
//!   `about:blank` navigation lands (see `.ade/context/artifact-viewer.md`).
//! - Navigation is `navigation`: https on a whole allowlisted host (exact or
//!   `.suffix`), plus `about:blank`/`about:srcdoc`. Any other http(s) is
//!   cancelled and offered in the panel (`EVENT_BLOCKED`); only the user's
//!   click opens it in the browser. Every other scheme is cancelled. New
//!   windows are never created: WKWebView lets `window.open` run without a
//!   user gesture, so a new window is refused and offered like any other
//!   link. Downloads are refused and offered too. Nothing here opens a URL by
//!   itself; offers reach the panel at most one per `OFFER_GAP`.
//! - Its store is its own: `data_dir` on every platform (WebView2 user data
//!   folder, WebKitGTK context), and on macOS 14+ the fixed
//!   `MACOS_STORE_ID` data store (WKWebView ignores the directory). Older
//!   macOS has no custom store, so the viewer runs incognito there.
//! - It runs no script of ours: no initialization script, no eval. The one
//!   native call (`with_webview`, macOS only, this web view only) makes its
//!   UI delegate deny camera and microphone (`mac_media`).

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{Emitter, Manager, Runtime, Url};

/// The web view's label. Nothing else may use it or a label starting `LABEL-`.
pub const LABEL: &str = "artifact-viewer";
/// The window the web view is a child of (the app's only main window).
pub const HOST_WINDOW: &str = "main";
/// The data folder's name, under the app's local data folder.
pub const DATA_DIR_NAME: &str = "artifact-viewer";
/// Where "Sign out" lands.
pub const LOGIN_URL: &str = "https://claude.ai/login";
/// macOS 14+: the WKWebsiteDataStore identifier (a fixed UUID v4, one per app).
pub const MACOS_STORE_ID: [u8; 16] = [
    0x6b, 0x1e, 0x3a, 0x52, 0x9c, 0x47, 0x4d, 0x0f, 0xa1, 0x2e, 0x58, 0x7c, 0x0d, 0x93, 0xb4, 0x61,
];

/// Hosts the viewer may navigate to, matched whole: the host itself or a
/// subdomain of it (`.suffix`), never a substring.
/// - `claude.ai`: the app and its sign-in pages.
/// - `claudeusercontent.com`, `claude.site`: where claude.ai renders artifacts.
/// - `accounts.google.com`, `appleid.apple.com`: claude.ai's "Continue with"
///   sign-in.
/// - `challenges.cloudflare.com`: the bot check on the sign-in page.
pub const ALLOWED_HOSTS: &[&str] = &[
    "claude.ai",
    "claudeusercontent.com",
    "claude.site",
    "accounts.google.com",
    "appleid.apple.com",
    "challenges.cloudflare.com",
];

/// Hosts that may be the viewer's TOP frame, matched exactly: the top frame
/// gets Tauri's IPC bridge (see the module notes), so artifact content hosts
/// (`claudeusercontent.com`, `claude.site`) and the bot check load only as
/// subframes.
pub const TOP_FRAME_HOSTS: &[&str] = &["claude.ai", "www.claude.ai", "accounts.google.com", "appleid.apple.com"];

/// Events sent to the main window (never to the viewer).
pub const EVENT_TITLE: &str = "artifact-title";
pub const EVENT_URL: &str = "artifact-url";
/// `{ url, reason }`: something the viewer refused, which the panel offers to
/// open in the browser on a click. `reason` is one of `BLOCKED_*`.
pub const EVENT_BLOCKED: &str = "artifact-blocked";
pub const BLOCKED_NAVIGATION: &str = "navigation";
pub const BLOCKED_TOP_FRAME: &str = "top-frame";
pub const BLOCKED_DOWNLOAD: &str = "download";
pub const BLOCKED_NEW_WINDOW: &str = "new-window";

/// What happens to a navigation in the viewer.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Nav {
    Allow,
    /// Cancelled, and offered in the panel (`EVENT_BLOCKED`); never opened
    /// without the user's click.
    Offer,
    /// Cancelled.
    Block,
}

/// Whether `host` is an allowlisted host or a subdomain of one.
pub fn host_allowed(host: &str) -> bool {
    let host = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
    ALLOWED_HOSTS
        .iter()
        .any(|h| host == *h || (host.len() > h.len() + 1 && host.ends_with(h) && host[..host.len() - h.len()].ends_with('.')))
}

/// https, the default port, no user info.
fn plain_https(url: &Url) -> bool {
    url.scheme() == "https" && url.port().is_none() && url.username().is_empty() && url.password().is_none()
}

/// The navigation policy.
pub fn navigation(url: &Url) -> Nav {
    match url.scheme() {
        "https" if plain_https(url) && url.host_str().is_some_and(host_allowed) => Nav::Allow,
        "https" | "http" => Nav::Offer,
        "about" if matches!(url.path(), "blank" | "srcdoc") => Nav::Allow,
        _ => Nav::Block,
    }
}

/// Whether `url` may be the viewer's top frame: `about:blank`, or plain https
/// on exactly one of `TOP_FRAME_HOSTS`.
pub fn top_frame_allowed(url: &Url) -> bool {
    match url.scheme() {
        "https" => {
            plain_https(url)
                && url.host_str().is_some_and(|h| {
                    let h = h.strip_suffix('.').unwrap_or(h).to_ascii_lowercase();
                    TOP_FRAME_HOSTS.contains(&h.as_str())
                })
        }
        "about" => url.path() == "blank",
        _ => false,
    }
}

/// Which frame a load is in.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Frame {
    Top,
    Sub,
}

/// The whole policy: a subframe may load what `navigation` allows; the top
/// frame only that and `top_frame_allowed`. A refused top frame is offered.
pub fn frame_policy(url: &Url, frame: Frame) -> Nav {
    match (navigation(url), frame) {
        (Nav::Allow, Frame::Top) if !top_frame_allowed(url) => Nav::Offer,
        (nav, _) => nav,
    }
}

/// A `https://claude.ai/artifact/<id>[/…]` link (or `www.claude.ai`). The only
/// URLs `artifact_open` takes; `src/lib/artifactLinks.ts` mirrors it.
pub fn is_artifact_url(url: &Url) -> bool {
    if !plain_https(url) || !matches!(url.host_str(), Some("claude.ai") | Some("www.claude.ai")) {
        return false;
    }
    let mut segs = match url.path_segments() {
        Some(s) => s,
        None => return false,
    };
    segs.next() == Some("artifact")
        && segs
            .next()
            .is_some_and(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

/// The viewer's data folder: `DATA_DIR_NAME` under the app's local data folder.
pub fn data_dir(app_local_data: &Path) -> PathBuf {
    app_local_data.join(DATA_DIR_NAME)
}

/// Removes the viewer's data folder under `app_local_data`, and nothing else.
/// A symlink there is removed as a link; a missing folder is fine.
pub fn wipe_data_dir(app_local_data: &Path) -> std::io::Result<()> {
    let dir = data_dir(app_local_data);
    match std::fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(m) if m.file_type().is_symlink() || m.is_file() => std::fs::remove_file(&dir),
        Ok(_) => std::fs::remove_dir_all(&dir),
    }
}

/// Which WKWebView store the viewer uses on macOS.
#[derive(Debug, PartialEq, Eq)]
pub enum MacStore {
    /// macOS 14+: a persistent store of its own.
    Identifier([u8; 16]),
    /// Older (or unknown) macOS: the default store is the app's own, so the
    /// viewer runs incognito instead; the sign-in does not survive a restart.
    Incognito,
}

/// From `sysinfo::System::os_version()` ("14.5", "15").
pub fn macos_store(os_version: Option<&str>) -> MacStore {
    let major = os_version.and_then(|v| v.split('.').next()).and_then(|m| m.trim().parse::<u32>().ok());
    match major {
        Some(m) if m >= 14 => MacStore::Identifier(MACOS_STORE_ID),
        _ => MacStore::Incognito,
    }
}

/// The web view's place, in logical pixels of the main window.
#[derive(serde::Deserialize, Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// `b` cut to the window (`window` = logical width, height). None when nothing
/// is left to show, or a value is not finite.
pub fn clamp_bounds(b: Bounds, window: (f64, f64)) -> Option<Bounds> {
    let vals = [b.x, b.y, b.width, b.height, window.0, window.1];
    if vals.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let left = b.x.max(0.0);
    let top = b.y.max(0.0);
    let right = (b.x + b.width).min(window.0);
    let bottom = (b.y + b.height).min(window.1);
    if right - left < 1.0 || bottom - top < 1.0 {
        return None;
    }
    Some(Bounds { x: left, y: top, width: right - left, height: bottom - top })
}

/// At most one offer to the panel per `OFFER_GAP`; the rest are dropped, so a
/// page cannot flood the bar (or swap its URL under the user's pointer).
pub struct OfferGate {
    last: Option<Instant>,
}

pub const OFFER_GAP: Duration = Duration::from_millis(500);

impl OfferGate {
    pub const fn new() -> Self {
        Self { last: None }
    }

    pub fn allow(&mut self, now: Instant) -> bool {
        if self.last.is_some_and(|t| now.saturating_duration_since(t) < OFFER_GAP) {
            return false;
        }
        self.last = Some(now);
        true
    }
}

impl Default for OfferGate {
    fn default() -> Self {
        Self::new()
    }
}

/// Whether a command may run for the web view labelled `label`.
pub fn ipc_allowed(label: &str) -> bool {
    label != LABEL && !label.starts_with(&format!("{LABEL}-"))
}

/// The app's invoke handler, refusing every app command from the viewer.
pub fn gate_ipc<R: Runtime, F>(inner: F) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
where
    F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
{
    move |invoke: tauri::ipc::Invoke<R>| {
        if !ipc_allowed(invoke.message.webview_ref().label()) {
            invoke.resolver.reject("not allowed from the Artifact viewer");
            return true;
        }
        inner(invoke)
    }
}

// ---- The web view ---------------------------------------------------------

/// One change at a time: open, close and sign out wait for each other (sign
/// out awaits the store's removal, so this is an async lock).
static BUILD: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());
/// Where the viewer last was, and whether it was shown: sign out rebuilds it
/// there.
static PLACED: Mutex<Option<(Bounds, bool)>> = Mutex::new(None);

fn placed(at: Option<(Bounds, bool)>) {
    if let Ok(mut p) = PLACED.lock() {
        *p = at;
    }
}

/// Tells the panel the viewer refused `url`; the panel offers it, and only a
/// click opens it.
fn offer<R: Runtime>(app: &tauri::AppHandle<R>, url: &Url, reason: &str) {
    // One gate per app (the tests make many apps).
    if app.try_state::<Mutex<OfferGate>>().is_none() {
        app.manage(Mutex::new(OfferGate::new()));
    }
    let allowed = app.state::<Mutex<OfferGate>>().lock().map(|mut g| g.allow(Instant::now())).unwrap_or(false);
    if !allowed {
        return;
    }
    let _ = app.emit_to(
        tauri::EventTarget::webview(HOST_WINDOW),
        EVENT_BLOCKED,
        serde_json::json!({ "url": url.as_str(), "reason": reason }),
    );
}

/// The navigation handler. It cannot tell frames apart (on macOS it sees
/// every frame's navigation), so it applies the subframe policy; the top frame
/// is held to `TOP_FRAME_HOSTS` by `on_page_load_event`. It never opens
/// anything itself.
fn on_navigation_event<R: Runtime>(app: &tauri::AppHandle<R>, url: &Url) -> bool {
    match frame_policy(url, Frame::Sub) {
        Nav::Allow => true,
        Nav::Offer => {
            offer(app, url, BLOCKED_NAVIGATION);
            false
        }
        Nav::Block => false,
    }
}

/// The new-window handler (`window.open`, `target=_blank`). WKWebView runs
/// `window.open` with no user gesture, so a new window is never made and
/// never opened: an http(s) one is offered in the panel, like a refused link.
fn on_new_window_event<R: Runtime>(app: &tauri::AppHandle<R>, url: &Url) -> tauri::webview::NewWindowResponse<R> {
    if matches!(url.scheme(), "http" | "https") {
        offer(app, url, BLOCKED_NEW_WINDOW);
    }
    tauri::webview::NewWindowResponse::Deny
}

/// The download handler: downloads are off in the viewer; the panel offers
/// the link in the browser instead.
fn on_download_event<R: Runtime>(app: &tauri::AppHandle<R>, event: &tauri::webview::DownloadEvent<'_>) -> bool {
    if let tauri::webview::DownloadEvent::Requested { url, .. } = event {
        offer(app, url, BLOCKED_DOWNLOAD);
    }
    false
}

/// The page-load handler, which sees only the top (main) frame on every
/// platform: a top frame not in `TOP_FRAME_HOSTS` is replaced by
/// `about:blank` and offered. Returns whether the page may stay.
fn on_page_load_event<R: Runtime>(app: &tauri::AppHandle<R>, webview: &tauri::Webview<R>, url: &Url) -> bool {
    if frame_policy(url, Frame::Top) != Nav::Allow {
        if let Ok(blank) = Url::parse("about:blank") {
            let _ = webview.navigate(blank);
        }
        offer(app, url, BLOCKED_TOP_FRAME);
        return false;
    }
    if url.scheme() == "https" {
        let _ = app.emit_to(tauri::EventTarget::webview(HOST_WINDOW), EVENT_URL, url.as_str());
    }
    true
}

fn window_size<R: Runtime>(window: &tauri::Window<R>) -> Result<(f64, f64), String> {
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(scale);
    Ok((size.width, size.height))
}

fn place<R: Runtime>(webview: &tauri::Webview<R>, bounds: Option<Bounds>) -> Result<(), String> {
    let window = webview.window();
    match bounds.and_then(|b| window_size(&window).ok().and_then(|w| clamp_bounds(b, w))) {
        Some(b) => {
            webview
                .set_bounds(tauri::Rect {
                    position: tauri::LogicalPosition::new(b.x, b.y).into(),
                    size: tauri::LogicalSize::new(b.width, b.height).into(),
                })
                .map_err(|e| e.to_string())?;
            placed(Some((b, true)));
            webview.show().map_err(|e| e.to_string())
        }
        None => {
            if let Ok(mut p) = PLACED.lock() {
                if let Some((_, shown)) = p.as_mut() {
                    *shown = false;
                }
            }
            webview.hide().map_err(|e| e.to_string())
        }
    }
}

/// macOS: wry's UI delegate grants every camera and microphone request
/// (`requestMediaCapturePermissionForOrigin`). The viewer's own delegate
/// object, and no other, is moved to a subclass that denies them.
#[cfg(target_os = "macos")]
pub mod mac_media {
    use block2::Block;
    use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Sel};

    /// `WKPermissionDecisionDeny`.
    pub const DENY: isize = 2;
    pub const SELECTOR: &std::ffi::CStr = c"webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:";
    const PREFIX: &str = "AdeArtifactDenyMedia_";

    extern "C-unwind" fn deny(
        _this: &AnyObject,
        _cmd: Sel,
        _webview: *mut AnyObject,
        _origin: *mut AnyObject,
        _frame: *mut AnyObject,
        _capture: isize,
        decision: &Block<dyn Fn(isize)>,
    ) {
        decision.call((DENY,));
    }

    /// Moves `delegate` (one object) to a subclass of its class that denies
    /// media capture. The subclass adds no state, so the object's layout is
    /// unchanged (`AnyObject::set_class`'s rule). Calling it twice is fine.
    ///
    /// # Safety
    /// `delegate` is a live object used on this thread.
    pub unsafe fn deny_media_capture(delegate: &AnyObject) -> Result<(), String> {
        let cls = delegate.class();
        let name = cls.name().to_string_lossy();
        if name.starts_with(PREFIX) {
            return Ok(());
        }
        let sub_name = std::ffi::CString::new(format!("{PREFIX}{name}")).map_err(|e| e.to_string())?;
        let sub = match AnyClass::get(&sub_name) {
            Some(c) => c,
            None => {
                let mut b = ClassBuilder::new(&sub_name, cls).ok_or("cannot subclass the UI delegate")?;
                // SAFETY: the signature is WKUIDelegate's for this selector
                // (objects, an NSInteger, a block taking an NSInteger).
                unsafe { b.add_method(Sel::register(SELECTOR), deny as extern "C-unwind" fn(_, _, _, _, _, _, _)) };
                b.register()
            }
        };
        if sub.superclass() != Some(cls) || sub.instance_size() != cls.instance_size() {
            return Err("the media-deny class does not fit the delegate".into());
        }
        // SAFETY: `sub` is a direct subclass of `cls` with no ivars of its own,
        // and its one method has the superclass's signature.
        let old = unsafe { AnyObject::set_class(delegate, sub) };
        if old != cls {
            return Err("the UI delegate changed class underneath".into());
        }
        Ok(())
    }

    /// The viewer's WKWebView (`PlatformWebview::inner`) → its UI delegate,
    /// moved to the denying class.
    ///
    /// # Safety
    /// `wk` is the live WKWebView, on the main thread.
    pub unsafe fn deny_for_webview(wk: *mut std::ffi::c_void) -> Result<(), String> {
        use objc2::msg_send;
        let wk = unsafe { (wk as *mut AnyObject).as_ref() }.ok_or("no WKWebView")?;
        let delegate: *mut AnyObject = unsafe { msg_send![wk, UIDelegate] };
        let delegate = unsafe { delegate.as_ref() }.ok_or("the web view has no UI delegate")?;
        unsafe { deny_media_capture(delegate) }
    }
}

/// macOS: makes the viewer deny camera and microphone before it loads
/// anything but `about:blank`, and waits for that. Elsewhere, nothing to do.
#[cfg(target_os = "macos")]
fn deny_media<R: Runtime>(webview: &tauri::Webview<R>) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    webview
        .with_webview(move |pw| {
            // SAFETY: Tauri runs this on the main thread with the live view.
            let _ = tx.send(unsafe { mac_media::deny_for_webview(pw.inner()) });
        })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "the media deny did not run".to_string())?
}

#[cfg(not(target_os = "macos"))]
fn deny_media<R: Runtime>(_webview: &tauri::Webview<R>) -> Result<(), String> {
    Ok(())
}

/// Makes the viewer at `bounds` and loads `url` into it, after `deny_media`.
fn build<R: Runtime>(app: &tauri::AppHandle<R>, url: Url, bounds: Bounds) -> Result<tauri::Webview<R>, String> {
    let window = app.get_window(HOST_WINDOW).ok_or("no main window")?;
    let b = clamp_bounds(bounds, window_size(&window)?).ok_or("the panel has no room")?;
    let dir = data_dir(&app.path().app_local_data_dir().map_err(|e| e.to_string())?);
    let blank = Url::parse("about:blank").map_err(|e| e.to_string())?;
    let (nav_app, win_app, title_app, load_app, dl_app) = (app.clone(), app.clone(), app.clone(), app.clone(), app.clone());

    #[allow(unused_mut)]
    let mut builder = tauri::webview::WebviewBuilder::new(LABEL, tauri::WebviewUrl::External(blank))
        .data_directory(dir)
        .devtools(false)
        .on_navigation(move |u| on_navigation_event(&nav_app, u))
        .on_new_window(move |u, _features| on_new_window_event(&win_app, &u))
        .on_document_title_changed(move |_wv, title| {
            let _ = title_app.emit_to(tauri::EventTarget::webview(HOST_WINDOW), EVENT_TITLE, title);
        })
        .on_page_load(move |wv, payload| {
            on_page_load_event(&load_app, &wv, payload.url());
        })
        .on_download(move |_wv, event| on_download_event(&dl_app, &event));

    #[cfg(target_os = "macos")]
    {
        builder = match macos_store(sysinfo::System::os_version().as_deref()) {
            MacStore::Identifier(id) => builder.data_store_identifier(id),
            MacStore::Incognito => builder.incognito(true),
        };
    }

    let webview = window
        .add_child(builder, tauri::LogicalPosition::new(b.x, b.y), tauri::LogicalSize::new(b.width, b.height))
        .map_err(|e| e.to_string())?;
    placed(Some((b, true)));
    if let Err(e) = deny_media(&webview) {
        // No half-built viewer: without the deny it never loads a page.
        let _ = webview.close();
        placed(None);
        return Err(format!("the Artifact viewer could not turn off camera and microphone: {e}"));
    }
    webview.navigate(url).map_err(|e| e.to_string())?;
    Ok(webview)
}

fn viewer<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<tauri::Webview<R>> {
    app.get_webview(LABEL)
}

/// Opens `url` (an artifact link) in the viewer, creating it at `bounds` the
/// first time.
#[tauri::command]
pub async fn artifact_open(app: tauri::AppHandle, url: String, bounds: Bounds) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    if !is_artifact_url(&parsed) {
        return Err("not a claude.ai artifact link".into());
    }
    let _guard = BUILD.lock().await;
    match viewer(&app) {
        Some(wv) => {
            wv.navigate(parsed).map_err(|e| e.to_string())?;
            place(&wv, Some(bounds))
        }
        None => build(&app, parsed, bounds).map(|_| ()),
    }
}

/// Moves the viewer to `bounds`, or hides it (null).
#[tauri::command]
pub async fn artifact_bounds(app: tauri::AppHandle, bounds: Option<Bounds>) -> Result<(), String> {
    let _guard = BUILD.lock().await;
    match viewer(&app) {
        Some(wv) => place(&wv, bounds),
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn artifact_reload(app: tauri::AppHandle) -> Result<(), String> {
    match viewer(&app) {
        Some(wv) => wv.reload().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// Destroys the viewer (the panel closed). Its store stays.
#[tauri::command]
pub async fn artifact_close(app: tauri::AppHandle) -> Result<(), String> {
    let _guard = BUILD.lock().await;
    placed(None);
    match viewer(&app) {
        Some(wv) => wv.close().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// How often sign out tries to remove a store the closing viewer still holds.
const WIPE_TRIES: u32 = 20;
const WIPE_PAUSE: Duration = Duration::from_millis(150);

/// What sign out says when the session could not be removed.
pub const SIGN_OUT_FAILED: &str = "sign-out could not clear the session; quit the app and try again";

async fn pause(d: Duration) {
    if d.is_zero() {
        return;
    }
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

/// Runs `remove` until it succeeds, retrying `tries` times `wait` apart (the
/// closing viewer may still hold its store). One that never succeeds is
/// `SIGN_OUT_FAILED`: the session may still be there.
async fn retry_removal<F, Fut, E>(mut remove: F, tries: u32, wait: Duration) -> Result<(), String>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<(), E>>,
    E: std::fmt::Display,
{
    let mut left = tries;
    loop {
        match remove().await {
            Ok(()) => return Ok(()),
            Err(_) if left > 0 => {
                left -= 1;
                pause(wait).await;
            }
            Err(e) => return Err(format!("{SIGN_OUT_FAILED} ({e})")),
        }
    }
}

/// Signs the viewer out: it is closed first (so nothing loads while its store
/// goes), its folder and, on macOS 14+, its data store are removed (waiting
/// for both, retrying while the closing view still holds them; never removed
/// is an error, `SIGN_OUT_FAILED`), and only then, if it was open, it is made
/// again at its place on claude.ai's sign-in page.
#[tauri::command]
pub async fn artifact_sign_out(app: tauri::AppHandle) -> Result<(), String> {
    let _guard = BUILD.lock().await;
    let reopen = match viewer(&app) {
        Some(wv) => {
            let at = PLACED.lock().ok().and_then(|p| *p);
            // Best effort while it is still alive (the WebKitGTK context is
            // kept for the app's life); the removal below is what counts.
            let _ = wv.clear_all_browsing_data();
            wv.close().map_err(|e| e.to_string())?;
            placed(None);
            Some(at)
        }
        None => None,
    };
    let base = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    // Windows: WebView2 lets go of its folder a moment after the close.
    retry_removal(|| std::future::ready(wipe_data_dir(&base)), WIPE_TRIES, WIPE_PAUSE).await?;
    // Retried whether or not the viewer was open: with none open, a failure
    // still means the session may be there, so it is an error, not success.
    #[cfg(target_os = "macos")]
    if let MacStore::Identifier(id) = macos_store(sysinfo::System::os_version().as_deref()) {
        retry_removal(|| app.remove_data_store(id), WIPE_TRIES, WIPE_PAUSE).await?;
    }
    if let Some(Some((bounds, shown))) = reopen {
        let login = Url::parse(LOGIN_URL).map_err(|e| e.to_string())?;
        let wv = build(&app, login, bounds)?;
        if !shown {
            place(&wv, None)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    /// av_navigation_allowlist: whole hosts only, https only.
    #[test]
    fn av_navigation_allowlist() {
        for ok in [
            "https://claude.ai/artifact/abc",
            "https://www.claude.ai/login",
            "https://CLAUDE.AI./x",
            "https://www.claudeusercontent.com/artifact",
            "https://foo.claude.site/",
            "https://accounts.google.com/o/oauth2/auth",
            "https://appleid.apple.com/auth",
            "https://challenges.cloudflare.com/turnstile",
            "about:blank",
            "about:srcdoc",
        ] {
            assert_eq!(navigation(&u(ok)), Nav::Allow, "{ok}");
        }
        for off in [
            "https://claude.ai.evil.com/",
            "https://evilclaude.ai/",
            "https://notclaude.ai/",
            "https://claude.aii/",
            "https://google.com/",
            "https://evil.com/?https://claude.ai/",
            "https://evil.com/claude.ai",
            "https://claude.ai:8443/",
            "https://user@claude.ai/",
            "http://claude.ai/artifact/abc",
            "https://xn--clude-6ve.ai/",
        ] {
            assert_eq!(navigation(&u(off)), Nav::Offer, "{off}");
        }
        for blocked in [
            "data:text/html,<script>1</script>",
            "javascript:alert(1)",
            "blob:https://claude.ai/123",
            "file:///etc/passwd",
            "tauri://localhost/",
            "ipc://localhost/x",
            "about:config",
            "ftp://claude.ai/",
        ] {
            assert_eq!(navigation(&u(blocked)), Nav::Block, "{blocked}");
        }
        assert!(host_allowed("claude.ai") && host_allowed("a.b.claude.ai"));
        assert!(!host_allowed("xclaude.ai") && !host_allowed(".claude.ai.") && !host_allowed("ai"));
    }

    /// N4: one offer per `OFFER_GAP`.
    #[test]
    fn av_offer_gate() {
        let mut g = OfferGate::new();
        let t = Instant::now();
        assert!(g.allow(t));
        assert!(!g.allow(t + Duration::from_millis(100)), "too soon");
        assert!(!g.allow(t + Duration::from_millis(499)), "too soon");
        assert!(g.allow(t + Duration::from_millis(500)));
        assert!(!g.allow(t + Duration::from_millis(600)));
    }

    #[test]
    fn av_artifact_url_only() {
        for ok in [
            "https://claude.ai/artifact/abc-123_X",
            "https://www.claude.ai/artifact/abc/view?x=1#y",
        ] {
            assert!(is_artifact_url(&u(ok)), "{ok}");
        }
        for no in [
            "https://claude.ai/chat/abc",
            "https://claude.ai/code/artifact/abc",
            "https://claude.ai/artifact/",
            "https://claude.ai/artifact/a%2Fb",
            "https://claude.ai.evil.com/artifact/abc",
            "https://evilclaude.ai/artifact/abc",
            "http://claude.ai/artifact/abc",
            "https://claude.ai:444/artifact/abc",
            "https://x@claude.ai/artifact/abc",
        ] {
            assert!(!is_artifact_url(&u(no)), "{no}");
        }
    }

    /// av_native_webview (data folder): its own folder under the app's local
    /// data folder, never the folder itself (Tauri's main web view uses that
    /// one on Windows and Linux).
    #[test]
    fn av_native_webview_data_dir() {
        let base = std::env::temp_dir().join(format!("ade-av-dir-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let dir = data_dir(&base);
        std::fs::create_dir_all(&dir).unwrap();
        let (cb, cd) = (base.canonicalize().unwrap(), dir.canonicalize().unwrap());
        assert!(cd.starts_with(&cb) && cd != cb);
        assert_eq!(cd.parent().unwrap(), cb);
        assert_eq!(cd.file_name().unwrap(), DATA_DIR_NAME);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// av_native_webview (macOS store): a fixed store of its own on 14+,
    /// incognito where none exists, never the shared default store.
    #[test]
    fn av_native_webview_macos_store() {
        assert_eq!(macos_store(Some("14.0")), MacStore::Identifier(MACOS_STORE_ID));
        assert_eq!(macos_store(Some("15.3.1")), MacStore::Identifier(MACOS_STORE_ID));
        assert_eq!(macos_store(Some("13.6")), MacStore::Incognito);
        assert_eq!(macos_store(Some("")), MacStore::Incognito);
        assert_eq!(macos_store(None), MacStore::Incognito);
        assert_ne!(MACOS_STORE_ID, [0u8; 16]);
    }

    /// av_native_webview (source): what the builder is given. It scans this
    /// file, so it reads it with Windows line ends folded.
    #[test]
    fn av_native_webview_builder() {
        let src = include_str!("artifact.rs").replace("\r\n", "\n");
        let body = &src[src.find("fn build<R").unwrap()..src.find("fn viewer<R").unwrap()];
        for must in [
            "WebviewBuilder::new(LABEL, tauri::WebviewUrl::External(blank))",
            ".data_directory(dir)",
            ".on_navigation(move |u| on_navigation_event(&nav_app, u))",
            ".on_new_window(",
            ".on_page_load(move |wv, payload| {\n            on_page_load_event(&load_app, &wv, payload.url());",
            ".on_download(move |_wv, event| on_download_event(&dl_app, &event))",
            "builder.data_store_identifier(id)",
            "builder.incognito(true)",
            "let webview = window\n        .add_child(builder",
            "emit_to(tauri::EventTarget::webview(HOST_WINDOW)",
        ] {
            assert!(body.contains(must), "build() lacks {must}");
        }
        // The real page loads only after the media deny is in place (M4).
        let (deny, nav) = (body.find("deny_media(&webview)").unwrap(), body.find("webview.navigate(url)").unwrap());
        assert!(deny < nav, "the page loads before the media deny");
        // The module (its code, not these tests) never injects script or
        // emits to every web view.
        let code = &src[..src.find("#[cfg(test)]\nmod tests").unwrap()];
        for never in ["initialization_script", ".eval(", ".emit(", "download_target"] {
            assert!(!code.contains(never), "artifact.rs has {never}");
        }
        // Exactly one native call, and it is the macOS media deny, made only
        // on the viewer it builds (never the main web view).
        assert_eq!(code.matches("with_webview(").count(), 1, "one with_webview only");
        let deny_fn = &code[code.find("fn deny_media<R").unwrap()..code.find("#[cfg(not(target_os = \"macos\"))]\nfn deny_media").unwrap()];
        assert!(deny_fn.contains(".with_webview(move |pw|") && deny_fn.contains("mac_media::deny_for_webview(pw.inner())"));
        assert_eq!(code.matches("deny_media(&").count(), 1, "deny_media is called from build() only");
        assert!(!code.contains("get_webview(HOST_WINDOW)") && !code.contains("get_webview_window("));
        // Every event goes to the main web view only.
        let flat: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        assert_eq!(
            flat.matches("emit_to(").count(),
            flat.matches("emit_to(tauri::EventTarget::webview(HOST_WINDOW)").count(),
            "an event not aimed at the main web view"
        );
        // A new window goes to the panel's bar, like any refused link (N1).
        assert!(body.contains(".on_new_window(move |u, _features| on_new_window_event(&win_app, &u))"));
        // Closing the panel destroys the web view.
        let close = &src[src.find("pub async fn artifact_close").unwrap()..src.find("pub async fn artifact_sign_out").unwrap()];
        assert!(close.contains("wv.close()"));
    }

    /// M1: only claude.ai and its sign-in hosts may be the top frame, which
    /// gets Tauri's IPC bridge; artifact content hosts load only as subframes.
    #[test]
    fn av_top_frame_policy() {
        for top in [
            "https://claude.ai/artifact/abc",
            "https://claude.ai/login",
            "https://www.claude.ai/",
            "https://CLAUDE.AI./x",
            "https://accounts.google.com/o/oauth2/auth",
            "https://appleid.apple.com/auth",
            "about:blank",
        ] {
            assert!(top_frame_allowed(&u(top)), "{top}");
            assert_eq!(frame_policy(&u(top), Frame::Top), Nav::Allow, "{top}");
            assert_eq!(frame_policy(&u(top), Frame::Sub), Nav::Allow, "{top}");
        }
        for sub_only in [
            "https://www.claudeusercontent.com/artifact",
            "https://claudeusercontent.com/",
            "https://foo.claude.site/",
            "https://claude.site/",
            "https://challenges.cloudflare.com/turnstile",
            "https://evil.claude.ai/",
            "https://x.accounts.google.com/",
            "about:srcdoc",
        ] {
            assert!(!top_frame_allowed(&u(sub_only)), "{sub_only}");
            assert_eq!(frame_policy(&u(sub_only), Frame::Top), Nav::Offer, "{sub_only} as the top frame");
            assert_eq!(frame_policy(&u(sub_only), Frame::Sub), Nav::Allow, "{sub_only} as a subframe");
        }
        for off in ["https://evil.com/", "http://claude.ai/", "https://claude.ai:8443/", "https://u@claude.ai/"] {
            assert!(!top_frame_allowed(&u(off)), "{off}");
            assert_eq!(frame_policy(&u(off), Frame::Top), Nav::Offer, "{off}");
            assert_eq!(frame_policy(&u(off), Frame::Sub), Nav::Offer, "{off}");
        }
        for blocked in ["javascript:alert(1)", "data:text/html,x", "tauri://localhost/"] {
            assert_eq!(frame_policy(&u(blocked), Frame::Top), Nav::Block, "{blocked}");
            assert_eq!(frame_policy(&u(blocked), Frame::Sub), Nav::Block, "{blocked}");
        }
    }

    /// The events the main web view got, by name, from a mock app.
    fn recorder(app: &tauri::App<tauri::test::MockRuntime>) -> std::sync::Arc<Mutex<Vec<(String, String)>>> {
        use tauri::Listener;
        let got = std::sync::Arc::new(Mutex::new(Vec::new()));
        // "artifact-handed-off" is gone; listening still catches its return.
        for name in [EVENT_BLOCKED, "artifact-handed-off", EVENT_URL] {
            let got = got.clone();
            app.listen_any(name, move |e| got.lock().unwrap().push((name.to_string(), e.payload().to_string())));
        }
        got
    }

    fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        mock_builder().build(mock_context(noop_assets())).unwrap()
    }

    /// M2: a navigation off the allowlist is cancelled and offered to the
    /// panel; nothing is handed to the browser (the mock app has no opener
    /// plugin, so a hand-off would panic here too).
    #[test]
    fn av_blocked_navigation_is_offered_not_opened() {
        let app = mock_app();
        let got = recorder(&app);
        let h = app.handle();
        assert!(!on_navigation_event(h, &u("https://evil.com/x")));
        assert!(!on_navigation_event(h, &u("javascript:alert(1)")));
        assert!(on_navigation_event(h, &u("https://claude.ai/artifact/a")));
        let got = got.lock().unwrap().clone();
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0].0, EVENT_BLOCKED);
        let p: serde_json::Value = serde_json::from_str(&got[0].1).unwrap();
        assert_eq!(p, serde_json::json!({ "url": "https://evil.com/x", "reason": BLOCKED_NAVIGATION }));
    }

    /// M3: every download is refused, and offered to the panel.
    #[test]
    fn av_download_denied() {
        let app = mock_app();
        let got = recorder(&app);
        let mut dest = std::env::temp_dir().join("never");
        let url = u("https://claude.ai/api/file.pdf");
        let requested = tauri::webview::DownloadEvent::Requested { url: url.clone(), destination: &mut dest };
        assert!(!on_download_event(app.handle(), &requested));
        assert_eq!(dest, std::env::temp_dir().join("never"), "no place was chosen");
        let finished = tauri::webview::DownloadEvent::Finished { url, path: None, success: false };
        assert!(!on_download_event(app.handle(), &finished));
        let got = got.lock().unwrap().clone();
        assert_eq!(got.len(), 1, "{got:?}");
        let p: serde_json::Value = serde_json::from_str(&got[0].1).unwrap();
        assert_eq!(p, serde_json::json!({ "url": "https://claude.ai/api/file.pdf", "reason": BLOCKED_DOWNLOAD }));
    }

    /// M1: a user-content host as the top frame is replaced and offered; an
    /// allowed one stays and reports its URL.
    #[test]
    fn av_top_frame_replaced() {
        let app = mock_app();
        let got = recorder(&app);
        let main = tauri::WebviewWindowBuilder::new(&app, HOST_WINDOW, Default::default()).build().unwrap();
        let wv = main.as_ref().clone();
        assert!(!on_page_load_event(app.handle(), &wv, &u("https://www.claudeusercontent.com/x")));
        assert!(on_page_load_event(app.handle(), &wv, &u("https://claude.ai/artifact/a")));
        assert!(on_page_load_event(app.handle(), &wv, &u("about:blank")));
        let got = got.lock().unwrap().clone();
        assert_eq!(got.len(), 2, "{got:?}");
        assert_eq!(got[0].0, EVENT_BLOCKED);
        let p: serde_json::Value = serde_json::from_str(&got[0].1).unwrap();
        assert_eq!(p, serde_json::json!({ "url": "https://www.claudeusercontent.com/x", "reason": BLOCKED_TOP_FRAME }));
        assert_eq!(got[1], (EVENT_URL.to_string(), "\"https://claude.ai/artifact/a\"".to_string()));
    }

    /// N1: a new window (`window.open` runs without a user gesture in
    /// WKWebView) is refused and offered in the bar, never opened. The mock
    /// app has no opener plugin, so opening anything would panic here.
    #[test]
    fn av_new_window_offered_not_opened() {
        let app = mock_app();
        let got = recorder(&app);
        let r = on_new_window_event(app.handle(), &u("https://evil.com/pop"));
        assert!(matches!(r, tauri::webview::NewWindowResponse::Deny));
        let r = on_new_window_event(app.handle(), &u("javascript:alert(1)"));
        assert!(matches!(r, tauri::webview::NewWindowResponse::Deny));
        let got = got.lock().unwrap().clone();
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0].0, EVENT_BLOCKED);
        let p: serde_json::Value = serde_json::from_str(&got[0].1).unwrap();
        assert_eq!(p, serde_json::json!({ "url": "https://evil.com/pop", "reason": BLOCKED_NEW_WINDOW }));
    }

    /// N1 (mutation guard): nothing in the Rust side opens a URL by itself.
    /// The only way out to the browser is the panel's "Open in browser"
    /// click, in the front end (`openInBrowser`).
    #[test]
    fn av_no_automatic_open() {
        let src = include_str!("artifact.rs").replace("\r\n", "\n");
        let code = &src[..src.find("#[cfg(test)]\nmod tests").unwrap()];
        for never in ["open_url", "opener", "OpenerExt", "open_path", "hand_off", "handed-off", "shell("] {
            assert!(!code.contains(never), "artifact.rs has {never}: an automatic way to open a URL");
        }
    }

    /// M1: a refused top frame is really navigated to `about:blank`; an
    /// allowed one is left alone.
    #[test]
    fn av_top_frame_navigated_to_blank() {
        let app = mock_app();
        let main = tauri::WebviewWindowBuilder::new(&app, HOST_WINDOW, Default::default()).build().unwrap();
        let wv = main.as_ref().clone();
        let marker = u("https://claude.ai/marker");
        wv.navigate(marker.clone()).unwrap();
        assert!(on_page_load_event(app.handle(), &wv, &u("https://claude.ai/artifact/a")));
        assert_eq!(wv.url().unwrap(), marker, "an allowed top frame stays");
        for refused in ["https://www.claudeusercontent.com/x", "https://evil.com/", "https://claude.site/a"] {
            wv.navigate(marker.clone()).unwrap();
            assert!(!on_page_load_event(app.handle(), &wv, &u(refused)));
            assert_eq!(wv.url().unwrap().as_str(), "about:blank", "{refused} was not replaced");
        }
    }

    /// N4: a page cannot flood the bar: at most one offer per
    /// `OFFER_GAP`, the rest dropped.
    #[test]
    fn av_offer_throttled() {
        let app = mock_app();
        let got = recorder(&app);
        let h = app.handle();
        assert!(!on_navigation_event(h, &u("https://evil.com/1")));
        assert!(!on_navigation_event(h, &u("https://evil.com/2")));
        on_new_window_event(h, &u("https://evil.com/3"));
        let got = got.lock().unwrap().clone();
        assert_eq!(got.len(), 1, "{got:?}");
        assert!(got[0].1.contains("https://evil.com/1"));
    }

    /// M4 (macOS): the media deny moves one delegate object to a denying
    /// subclass; another object of the same class (the main web view's
    /// delegate stands for it) still gets its own answer.
    #[cfg(target_os = "macos")]
    #[test]
    fn av_media_capture_denied() {
        use block2::RcBlock;
        use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, MessageReceiver, NSObject, Sel};
        use objc2::{msg_send, ClassType};
        use std::cell::Cell;
        use std::rc::Rc;

        extern "C-unwind" fn grant(
            _this: &AnyObject,
            _cmd: Sel,
            _w: *mut AnyObject,
            _o: *mut AnyObject,
            _f: *mut AnyObject,
            _t: isize,
            decision: &block2::Block<dyn Fn(isize)>,
        ) {
            decision.call((1,)); // WKPermissionDecisionGrant
        }
        let sel = Sel::register(mac_media::SELECTOR);
        let base = AnyClass::get(c"AdeTestGrantingDelegate").unwrap_or_else(|| {
            let mut b = ClassBuilder::new(c"AdeTestGrantingDelegate", NSObject::class()).unwrap();
            unsafe { b.add_method(sel, grant as extern "C-unwind" fn(_, _, _, _, _, _, _)) };
            b.register()
        });
        let ask = |obj: &AnyObject| -> isize {
            let out = Rc::new(Cell::new(-1));
            let o = out.clone();
            let block = RcBlock::new(move |d: isize| o.set(d));
            let null = std::ptr::null_mut::<AnyObject>();
            let _: () = unsafe { obj.send_message(sel, (null, null, null, 1isize, &*block)) };
            out.get()
        };
        let viewer: *mut AnyObject = unsafe { msg_send![base, new] };
        let main: *mut AnyObject = unsafe { msg_send![base, new] };
        let (viewer, main) = unsafe { (&*viewer, &*main) };
        assert_eq!(ask(viewer), 1);
        unsafe { mac_media::deny_media_capture(viewer) }.unwrap();
        unsafe { mac_media::deny_media_capture(viewer) }.unwrap(); // twice is fine
        assert_eq!(ask(viewer), mac_media::DENY, "the viewer's delegate denies");
        assert_eq!(ask(main), 1, "another delegate is untouched");
        assert!(viewer.class().name().to_string_lossy().starts_with("AdeArtifactDenyMedia_"));
        assert_eq!(viewer.class().superclass(), Some(base));
        unsafe {
            let _: () = msg_send![viewer, release];
            let _: () = msg_send![main, release];
        }
    }

    /// av_bounds_follow_panel (Rust): bounds are cut to the window; nothing
    /// left, or not finite, hides.
    #[test]
    fn av_bounds_follow_panel() {
        let w = (1200.0, 800.0);
        let b = |x, y, width, height| Bounds { x, y, width, height };
        assert_eq!(clamp_bounds(b(800.0, 40.0, 400.0, 760.0), w), Some(b(800.0, 40.0, 400.0, 760.0)));
        assert_eq!(clamp_bounds(b(900.0, 40.0, 600.0, 900.0), w), Some(b(900.0, 40.0, 300.0, 760.0)));
        assert_eq!(clamp_bounds(b(-10.0, -5.0, 100.0, 100.0), w), Some(b(0.0, 0.0, 90.0, 95.0)));
        assert_eq!(clamp_bounds(b(1300.0, 40.0, 400.0, 760.0), w), None);
        assert_eq!(clamp_bounds(b(800.0, 40.0, 0.0, 760.0), w), None);
        assert_eq!(clamp_bounds(b(f64::NAN, 40.0, 10.0, 10.0), w), None);
        assert_eq!(clamp_bounds(b(800.0, 40.0, f64::INFINITY, 10.0), w), None);
    }

    /// av_sign_out: the viewer's folder goes, its neighbours stay.
    #[test]
    fn av_sign_out() {
        let base = std::env::temp_dir().join(format!("ade-av-out-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = data_dir(&base);
        std::fs::create_dir_all(dir.join("EBWebView").join("Default")).unwrap();
        std::fs::write(dir.join("EBWebView").join("Default").join("Cookies"), "session").unwrap();
        std::fs::create_dir_all(base.join("EBWebView")).unwrap();
        std::fs::write(base.join("state.json"), "{}").unwrap();
        wipe_data_dir(&base).unwrap();
        assert!(!dir.exists());
        assert!(base.join("EBWebView").exists() && base.join("state.json").exists());
        wipe_data_dir(&base).unwrap();
        let _ = std::fs::remove_dir_all(&base);
        // Sign out navigates to the sign-in page, which the allowlist lets in.
        assert_eq!(navigation(&u(LOGIN_URL)), Nav::Allow);
        let src = include_str!("artifact.rs").replace("\r\n", "\n");
        let out = &src[src.find("pub async fn artifact_sign_out").unwrap()..src.find("#[cfg(test)]").unwrap()];
        for must in ["clear_all_browsing_data()", "Url::parse(LOGIN_URL)", "wipe_data_dir(&base)", "remove_data_store(id)"] {
            assert!(out.contains(must), "sign out lacks {must}");
        }
        // L3: close, then wipe (awaited, retried), then the sign-in page in a
        // new view; never a navigation racing the wipe.
        let at = |needle: &str| out.find(needle).unwrap_or_else(|| panic!("sign out lacks {needle}"));
        assert!(at("BUILD.lock().await") < at("wv.close()"));
        assert!(at("wv.close()") < at("wipe_data_dir(&base)"));
        assert!(at("wipe_data_dir(&base)") < at("remove_data_store(id), WIPE_TRIES, WIPE_PAUSE).await?"));
        assert!(at("remove_data_store(id), WIPE_TRIES, WIPE_PAUSE).await?") < at("build(&app, login, bounds)"));
        assert!(!out.contains(".navigate("), "sign out navigates a view whose store is going");
        // N3: with no viewer open, a failed store removal is still retried
        // and, if it never succeeds, an error (never a quiet success).
        assert!(!out.contains("reopen.is_none() => break"), "a failed removal counts as signed out");
        assert!(out.contains("retry_removal("), "the store removal is not retried");
    }

    /// N3: a removal is retried; one that never succeeds is an error that
    /// says the session is still there, never a quiet success.
    #[test]
    fn av_sign_out_retries_then_fails() {
        use std::cell::Cell;
        let calls = Cell::new(0u32);
        let always_fails = || {
            calls.set(calls.get() + 1);
            std::future::ready(Err::<(), _>("in use"))
        };
        let r = tauri::async_runtime::block_on(retry_removal(always_fails, 3, Duration::ZERO));
        assert_eq!(calls.get(), 4, "one try and three retries");
        let e = r.unwrap_err();
        assert!(e.starts_with(SIGN_OUT_FAILED), "{e}");
        assert_eq!(SIGN_OUT_FAILED, "sign-out could not clear the session; quit the app and try again");

        let calls = Cell::new(0u32);
        let third_time = || {
            calls.set(calls.get() + 1);
            std::future::ready(if calls.get() < 3 { Err("in use") } else { Ok(()) })
        };
        assert_eq!(tauri::async_runtime::block_on(retry_removal(third_time, 20, Duration::ZERO)), Ok(()));
        assert_eq!(calls.get(), 3);
    }

    #[cfg(unix)]
    #[test]
    fn av_sign_out_removes_a_symlink_not_its_target() {
        let base = std::env::temp_dir().join(format!("ade-av-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let target = base.join("elsewhere");
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("keep"), "x").unwrap();
        std::os::unix::fs::symlink(&target, data_dir(&base)).unwrap();
        wipe_data_dir(&base).unwrap();
        assert!(target.join("keep").exists());
        assert!(std::fs::symlink_metadata(data_dir(&base)).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// av_no_ipc (capabilities): no capability file can reach the viewer. They
    /// name webviews, not windows (a window's grants reach every child web view
    /// in it, this one included), none matches `LABEL`, and none allows a
    /// remote URL.
    #[test]
    fn av_no_ipc_capabilities() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut seen = 0;
        for entry in std::fs::read_dir(root.join("capabilities")).unwrap() {
            let path = entry.unwrap().path();
            let text = std::fs::read_to_string(&path).unwrap();
            let cap: serde_json::Value = if path.extension().is_some_and(|e| e == "json") {
                serde_json::from_str(&text).unwrap()
            } else {
                panic!("{}: only JSON capability files are checked; add a parser", path.display());
            };
            seen += 1;
            let globs = |k: &str| -> Vec<String> {
                cap.get(k).and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect()).unwrap_or_default()
            };
            for w in globs("windows") {
                let p = glob::Pattern::new(&w).unwrap();
                assert!(!p.matches(LABEL) && !p.matches(HOST_WINDOW), "{}: windows glob {w} reaches the viewer", path.display());
            }
            for w in globs("webviews") {
                let p = glob::Pattern::new(&w).unwrap();
                assert!(!p.matches(LABEL) && !p.matches(&format!("{LABEL}-x")), "{}: webviews glob {w} matches the viewer", path.display());
            }
            assert!(cap.get("remote").is_none(), "{}: a capability for remote URLs", path.display());
            assert_ne!(cap.get("local"), Some(&serde_json::Value::Bool(false)));
        }
        assert!(seen >= 1, "no capability files read");
        // The app's own web views keep their grants.
        let default: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let webviews: Vec<&str> = default["webviews"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
        for app_label in ["main", "detached-tab1-1700000000000"] {
            assert!(webviews.iter().any(|w| glob::Pattern::new(w).unwrap().matches(app_label)), "{app_label} lost its capability");
        }
        // No capability inline in the config.
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert!(conf["app"]["security"].get("capabilities").is_none());
    }

    #[tauri::command]
    fn ping() -> &'static str {
        "pong"
    }

    fn request(cmd: &str, url: &str) -> tauri::webview::InvokeRequest {
        tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: url.parse().unwrap(),
            body: tauri::ipc::InvokeBody::default(),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_string(),
        }
    }

    /// av_no_ipc (invoke): through Tauri's own IPC path, an app command from
    /// the viewer's label is refused, from the main web view it runs.
    #[test]
    fn av_no_ipc_invoke_rejected() {
        use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets};
        assert!(!ipc_allowed(LABEL) && !ipc_allowed("artifact-viewer-2"));
        assert!(ipc_allowed("main") && ipc_allowed("detached-1-2") && ipc_allowed("artifact-viewerx"));

        let app = mock_builder()
            .invoke_handler(gate_ipc(tauri::generate_handler![ping]))
            .build(mock_context(noop_assets()))
            .unwrap();
        let main = tauri::WebviewWindowBuilder::new(&app, HOST_WINDOW, Default::default()).build().unwrap();
        let ok = get_ipc_response(&main, request("ping", "tauri://localhost"));
        assert_eq!(ok.unwrap().deserialize::<String>().unwrap(), "pong");

        let viewer = main
            .as_ref()
            .window()
            .add_child(
                tauri::webview::WebviewBuilder::new(LABEL, tauri::WebviewUrl::External(u("https://claude.ai/artifact/x"))),
                tauri::LogicalPosition::new(0.0, 0.0),
                tauri::LogicalSize::new(10.0, 10.0),
            )
            .unwrap();
        assert_eq!(viewer.window().label(), HOST_WINDOW, "a child of the main window");
        struct Child(tauri::Webview<tauri::test::MockRuntime>);
        impl AsRef<tauri::Webview<tauri::test::MockRuntime>> for Child {
            fn as_ref(&self) -> &tauri::Webview<tauri::test::MockRuntime> {
                &self.0
            }
        }
        let viewer = Child(viewer);
        for url in ["https://claude.ai/artifact/x", "tauri://localhost"] {
            let err = get_ipc_response(&viewer, request("ping", url)).unwrap_err();
            assert_eq!(err, serde_json::json!("not allowed from the Artifact viewer"), "{url}");
        }
    }
}
