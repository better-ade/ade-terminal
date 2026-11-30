//! The Artifact viewer (story AV1): a `claude.ai/artifact/…` link opens in a
//! native child web view laid over the Artifact panel, signed in with a
//! claude.ai session that lives in that web view's own data store.
//!
//! Isolation, which is what review checks:
//! - The web view's label is `LABEL`. No capability names it, and the
//!   capability files name webviews, not windows, so the main window's grants
//!   do not spread to this child (`av_no_ipc`). Tauri still injects its IPC
//!   bridge into every web view; app commands from `LABEL` are refused by
//!   `gate_ipc`, and plugin commands by the ACL (no capability matches).
//! - Navigation is `navigation`: https on a whole allowlisted host (exact or
//!   `.suffix`), plus `about:blank`/`about:srcdoc`. Other http(s) is cancelled
//!   and handed to the system browser (through `HandOffGate`); every other
//!   scheme is cancelled. New windows are never created.
//! - Its store is its own: `data_dir` on every platform (WebView2 user data
//!   folder, WebKitGTK context), and on macOS 14+ the fixed
//!   `MACOS_STORE_ID` data store (WKWebView ignores the directory). Older
//!   macOS has no custom store, so the viewer runs incognito there.
//! - It runs no script of ours: no initialization script, no eval.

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

/// Events sent to the main window (never to the viewer).
pub const EVENT_TITLE: &str = "artifact-title";
pub const EVENT_URL: &str = "artifact-url";
pub const EVENT_HANDED_OFF: &str = "artifact-handed-off";
pub const EVENT_DOWNLOAD: &str = "artifact-download";

/// What happens to a navigation in the viewer.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Nav {
    Allow,
    /// Cancelled, and opened in the system browser.
    HandOff,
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
        "https" | "http" => Nav::HandOff,
        "about" if matches!(url.path(), "blank" | "srcdoc") => Nav::Allow,
        _ => Nav::Block,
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

/// At most one hand-off to the browser per `MIN_GAP`, and the same URL at most
/// once per `SAME_URL`: on macOS every frame's navigation reaches the policy,
/// so an embedded frame from an unlisted host must not open tab after tab.
pub struct HandOffGate {
    last: Option<Instant>,
    recent: Vec<(String, Instant)>,
}

impl HandOffGate {
    pub const MIN_GAP: Duration = Duration::from_secs(2);
    pub const SAME_URL: Duration = Duration::from_secs(60);

    pub const fn new() -> Self {
        Self { last: None, recent: Vec::new() }
    }

    pub fn allow(&mut self, url: &str, now: Instant) -> bool {
        self.recent.retain(|(_, t)| now.saturating_duration_since(*t) < Self::SAME_URL);
        if self.recent.iter().any(|(u, _)| u == url) {
            return false;
        }
        if self.last.is_some_and(|t| now.saturating_duration_since(t) < Self::MIN_GAP) {
            return false;
        }
        self.last = Some(now);
        self.recent.push((url.to_string(), now));
        true
    }
}

impl Default for HandOffGate {
    fn default() -> Self {
        Self::new()
    }
}

/// Where a download from the viewer is saved: `dir`/the suggested name's last
/// component, cleaned, never over an existing file.
pub fn download_target(dir: &Path, suggested: &str) -> PathBuf {
    let last = suggested.rsplit(['/', '\\']).next().unwrap_or("");
    let mut name: String = last
        .chars()
        .map(|c| if c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    name = name.trim().trim_start_matches('.').to_string();
    if name.is_empty() {
        name = "download".into();
    }
    if name.chars().count() > 200 {
        name = name.chars().take(200).collect();
    }
    let first = dir.join(&name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (name[..i].to_string(), name[i..].to_string()),
        _ => (name.clone(), String::new()),
    };
    (1..10_000)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .unwrap_or(first)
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

/// One open at a time: a second `artifact_open` waits for the first to build.
static BUILD: Mutex<()> = Mutex::new(());
static HANDOFF: Mutex<HandOffGate> = Mutex::new(HandOffGate::new());

fn hand_off<R: Runtime>(app: &tauri::AppHandle<R>, url: &Url) {
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    let allowed = HANDOFF.lock().map(|mut g| g.allow(url.as_str(), Instant::now())).unwrap_or(false);
    if allowed {
        use tauri_plugin_opener::OpenerExt;
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
        let _ = app.emit_to(tauri::EventTarget::webview(HOST_WINDOW), EVENT_HANDED_OFF, url.as_str());
    }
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
            webview.show().map_err(|e| e.to_string())
        }
        None => webview.hide().map_err(|e| e.to_string()),
    }
}

fn build<R: Runtime>(app: &tauri::AppHandle<R>, url: Url, bounds: Bounds) -> Result<tauri::Webview<R>, String> {
    let window = app.get_window(HOST_WINDOW).ok_or("no main window")?;
    let b = clamp_bounds(bounds, window_size(&window)?).ok_or("the panel has no room")?;
    let dir = data_dir(&app.path().app_local_data_dir().map_err(|e| e.to_string())?);
    let (nav_app, win_app, title_app, load_app, dl_app) = (app.clone(), app.clone(), app.clone(), app.clone(), app.clone());

    #[allow(unused_mut)]
    let mut builder = tauri::webview::WebviewBuilder::new(LABEL, tauri::WebviewUrl::External(url))
        .data_directory(dir)
        .devtools(false)
        .on_navigation(move |u| match navigation(u) {
            Nav::Allow => true,
            Nav::HandOff => {
                hand_off(&nav_app, u);
                false
            }
            Nav::Block => false,
        })
        .on_new_window(move |u, _features| {
            hand_off(&win_app, &u);
            tauri::webview::NewWindowResponse::Deny
        })
        .on_document_title_changed(move |_wv, title| {
            let _ = title_app.emit_to(tauri::EventTarget::webview(HOST_WINDOW), EVENT_TITLE, title);
        })
        .on_page_load(move |_wv, payload| {
            let _ = load_app.emit_to(tauri::EventTarget::webview(HOST_WINDOW), EVENT_URL, payload.url().as_str());
        })
        .on_download(move |_wv, event| match event {
            tauri::webview::DownloadEvent::Requested { url, destination } => {
                let Ok(dir) = dl_app.path().download_dir() else { return false };
                let suggested = destination
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .or_else(|| url.path_segments().and_then(|mut s| s.next_back().map(str::to_string)))
                    .unwrap_or_default();
                *destination = download_target(&dir, &suggested);
                true
            }
            tauri::webview::DownloadEvent::Finished { path, success, .. } => {
                let _ = dl_app.emit_to(
                    tauri::EventTarget::webview(HOST_WINDOW),
                    EVENT_DOWNLOAD,
                    serde_json::json!({ "path": path.map(|p| p.to_string_lossy().into_owned()), "success": success }),
                );
                true
            }
            _ => false,
        });

    #[cfg(target_os = "macos")]
    {
        builder = match macos_store(sysinfo::System::os_version().as_deref()) {
            MacStore::Identifier(id) => builder.data_store_identifier(id),
            MacStore::Incognito => builder.incognito(true),
        };
    }

    window
        .add_child(builder, tauri::LogicalPosition::new(b.x, b.y), tauri::LogicalSize::new(b.width, b.height))
        .map_err(|e| e.to_string())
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
    let _guard = BUILD.lock().map_err(|e| e.to_string())?;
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
    let _guard = BUILD.lock().map_err(|e| e.to_string())?;
    match viewer(&app) {
        Some(wv) => wv.close().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// Clears the viewer's store and shows claude.ai's sign-in page. With the
/// viewer open, its own store is cleared through it (the WebView2 profile, the
/// WebKitGTK context, or the macOS data store it was made with); with it
/// closed, the folder is removed and, on macOS, the data store.
#[tauri::command]
pub async fn artifact_sign_out(app: tauri::AppHandle) -> Result<(), String> {
    {
        let _guard = BUILD.lock().map_err(|e| e.to_string())?;
        if let Some(wv) = viewer(&app) {
            wv.clear_all_browsing_data().map_err(|e| e.to_string())?;
            let login = Url::parse(LOGIN_URL).map_err(|e| e.to_string())?;
            return wv.navigate(login).map_err(|e| e.to_string());
        }
        let base = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
        wipe_data_dir(&base).map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    if let MacStore::Identifier(id) = macos_store(sysinfo::System::os_version().as_deref()) {
        // Fails when the store was never made; that is signed out too.
        let _ = app.remove_data_store(id).await;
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
            assert_eq!(navigation(&u(off)), Nav::HandOff, "{off}");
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

    #[test]
    fn av_handoff_gate_limits_tabs() {
        let mut g = HandOffGate::new();
        let t = Instant::now();
        assert!(g.allow("https://a/", t));
        assert!(!g.allow("https://b/", t + Duration::from_millis(500)), "too soon after the last");
        assert!(g.allow("https://b/", t + Duration::from_secs(3)));
        assert!(!g.allow("https://a/", t + Duration::from_secs(10)), "same URL inside a minute");
        assert!(g.allow("https://a/", t + Duration::from_secs(70)));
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
            "WebviewBuilder::new(LABEL, tauri::WebviewUrl::External(url))",
            ".data_directory(dir)",
            ".on_navigation(",
            ".on_new_window(",
            "NewWindowResponse::Deny",
            "builder.data_store_identifier(id)",
            "builder.incognito(true)",
            "window\n        .add_child(builder",
            "emit_to(tauri::EventTarget::webview(HOST_WINDOW)",
        ] {
            assert!(body.contains(must), "build() lacks {must}");
        }
        // The module (its code, not these tests) never injects script, reaches
        // into the native view, or emits to every web view.
        let code = &src[..src.find("#[cfg(test)]\nmod tests").unwrap()];
        for never in ["initialization_script", ".eval(", "with_webview(", ".emit("] {
            assert!(!code.contains(never), "artifact.rs has {never}");
        }
        assert_eq!(code.matches("emit_to(").count(), code.matches("emit_to(\n                    tauri::EventTarget::webview(HOST_WINDOW)").count() + code.matches("emit_to(tauri::EventTarget::webview(HOST_WINDOW)").count(), "an event not aimed at the main web view");
        // Closing the panel destroys the web view.
        let close = &src[src.find("pub async fn artifact_close").unwrap()..src.find("pub async fn artifact_sign_out").unwrap()];
        assert!(close.contains("wv.close()"));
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

    #[test]
    fn av_download_target() {
        let dir = std::env::temp_dir().join(format!("ade-av-dl-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(download_target(&dir, "report.pdf"), dir.join("report.pdf"));
        assert_eq!(download_target(&dir, "../../etc/passwd"), dir.join("passwd"));
        assert_eq!(download_target(&dir, "..\\..\\x.txt"), dir.join("x.txt"));
        assert_eq!(download_target(&dir, ".."), dir.join("download"));
        assert_eq!(download_target(&dir, ""), dir.join("download"));
        assert_eq!(download_target(&dir, ".bashrc"), dir.join("bashrc"));
        assert_eq!(download_target(&dir, "a:b\u{0}.txt"), dir.join("a_b_.txt"));
        std::fs::write(dir.join("report.pdf"), "x").unwrap();
        assert_eq!(download_target(&dir, "report.pdf"), dir.join("report (1).pdf"));
        let _ = std::fs::remove_dir_all(&dir);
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
