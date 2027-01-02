mod ade_cli;
mod agent_status;
mod antislop;
mod artifact;
mod changes;
mod changes_search;
mod claude_settings;
mod code_trail;
mod cli_guard;
mod cli_rules;
mod contracts;
mod crashlog;
mod git;
mod mcp;
mod orgo_rules;
mod platform;
mod hook_forward;
mod pty;
mod pull_requests;
mod related_repos;
mod session_ledger;
mod ptysink;
mod source;
mod state;
mod subagent;
mod sync;
mod task_trail;
mod terminal_open;
mod trace;
// Story 9: the `ade open -- COMMAND` flow end to end, with real PTYs (H1 to H3).
#[cfg(all(test, unix))]
mod terminal_open_e2e;
mod usage;
mod secret_clipboard;
mod vault;
// Story DT1: saved SSH sessions, opened in a tab.
mod devtools;
mod watcher;

#[derive(serde::Serialize)]
struct FileEntry {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
    extension: Option<String>,
    is_hidden: bool,
}

/// `~` or `~/...` with `home` substituted; other paths are returned as is.
fn expand_tilde(path: &str, home: &str) -> String {
    match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{home}{rest}"),
        _ => path.to_string(),
    }
}

/// Like `expand_tilde`, looking up the home folder only when it is needed.
fn expand_home(path: &str) -> String {
    if path.starts_with('~') {
        expand_tilde(path, &get_home_dir())
    } else {
        path.to_string()
    }
}

/// $HOME as the environment has it, without `get_home_dir`'s fallbacks.
pub(crate) fn env_home() -> Option<std::path::PathBuf> {
    platform::home_from(platform::IS_WINDOWS, |k| std::env::var(k).ok())
}

const LIST_SKIP_NAMES: &[&str] = &[
    "node_modules", ".git", "target", "dist", ".DS_Store", "__pycache__", ".next", ".cache",
];

#[tauri::command(async)]
fn list_directory(path: String) -> Result<Vec<FileEntry>, String> {
    let resolved = expand_home(&path);
    let entries = std::fs::read_dir(&resolved)
        .map_err(|e| format!("Failed to read directory {}: {}", resolved, e))?;

    let mut files: Vec<FileEntry> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if LIST_SKIP_NAMES.contains(&name.as_str()) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let entry_path = entry.path();
        let extension = entry_path.extension().map(|e| e.to_string_lossy().to_string());
        let is_hidden = name.starts_with('.');
        files.push(FileEntry {
            name,
            path: entry_path.to_string_lossy().to_string(),
            is_dir: meta.is_dir(),
            size: meta.len(),
            extension,
            is_hidden,
        });
    }

    // Directories first, then case-insensitive by name.
    files.sort_by(|a, b| {
        b.is_dir.cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(files)
}

#[tauri::command(async)]
fn check_command_exists(command: String) -> Result<String, String> {
    find_command(&command)
}

/// Path of an installed CLI, looking in common install folders first and then
/// a login shell's PATH (apps started from the Dock don't inherit it).
pub(crate) fn find_command(command: &str) -> Result<String, String> {
    // The name is passed to `which` through a shell below, and it comes from
    // the webview: allow only plain command names.
    let valid = !command.is_empty()
        && command.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !command.starts_with('.');
    if !valid {
        return Err(format!("invalid command name: {:?}", command));
    }
    let home = get_home_dir();

    let search_dirs = [
        format!("{}/.local/bin", home),
        format!("{}/.cargo/bin", home),
        // Smart contract toolchains install into their own folders.
        format!("{}/.foundry/bin", home),
        format!("{}/.avm/bin", home),
        format!("{}/.local/share/solana/install/active_release/bin", home),
        format!("{}/bin", home),
        format!("{}/.nvm/versions/node/*/bin", home),
        "/usr/local/bin".to_string(),
        "/opt/homebrew/bin".to_string(),
        "/usr/bin".to_string(),
        "/bin".to_string(),
    ];

    for dir in &search_dirs {
        if dir.contains('*') {
            if let Ok(entries) = glob::glob(&format!("{}/{}", dir, command)) {
                for entry in entries.flatten() {
                    if entry.exists() {
                        return Ok(entry.to_string_lossy().to_string());
                    }
                }
            }
        } else {
            let path = format!("{}/{}", dir, command);
            if std::path::Path::new(&path).exists() {
                return Ok(path);
            }
        }
    }

    // Windows has no login shell to ask and no `which`: where.exe takes the
    // bare command name and prints every match, first one winning.
    if platform::IS_WINDOWS {
        if let Ok(output) = std::process::Command::new("where.exe").arg(command).output() {
            let found = String::from_utf8_lossy(&output.stdout);
            if let Some(first) = found.lines().map(str::trim).find(|l| !l.is_empty()) {
                return Ok(first.to_string());
            }
        }
        return Err(format!("{command} not found"));
    }

    for shell in ["/bin/zsh", "/bin/bash", "/bin/sh"] {
        let Ok(output) = std::process::Command::new(shell)
            .args(["-lc", &format!("which {}", command)])
            .env("HOME", &home)
            .output()
        else {
            continue;
        };
        let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if output.status.success() && !path.is_empty() {
            return Ok(path);
        }
    }

    Err(format!("{} not found in {} or PATH", command, home))
}

/// Resolve paths printed in a terminal to existing files, so only real files
/// become clickable. Relative paths resolve against `cwd` (the pane's folder).
/// Returns the absolute path for each input that is a regular file.
/// The project a folder belongs to: its nearest ancestor holding `.git`
/// (a directory, or a file for worktrees), or the folder itself.
fn project_root_of(path: &std::path::Path) -> std::path::PathBuf {
    path.ancestors()
        .find(|p| p.join(".git").exists())
        .unwrap_or(path)
        .to_path_buf()
}

#[tauri::command(async)]
fn project_root(path: String) -> String {
    project_root_of(std::path::Path::new(&path)).to_string_lossy().into_owned()
}

fn resolve_existing_files(paths: &[String], cwd: Option<&str>, home: &str) -> Vec<Option<String>> {
    paths
        .iter()
        .take(64)
        .map(|p| {
            let path = std::path::PathBuf::from(expand_tilde(p, home));
            let full = if path.is_absolute() { path } else { std::path::Path::new(cwd?).join(path) };
            let meta = std::fs::metadata(&full).ok()?;
            meta.is_file().then(|| full.to_string_lossy().into_owned())
        })
        .collect()
}

#[tauri::command(async)]
fn resolve_file_paths(paths: Vec<String>, cwd: Option<String>) -> Vec<Option<String>> {
    resolve_existing_files(&paths, cwd.as_deref(), &get_home_dir())
}

fn get_home_dir() -> String {
    // 1. Try HOME env var
    if let Ok(home) = std::env::var("HOME") {
        if !home.is_empty() && std::path::Path::new(&home).exists() {
            return home;
        }
    }
    // 2. Try NSHomeDirectory via swift (macOS specific, works even from Finder)
    if let Ok(output) = std::process::Command::new("/usr/bin/swift")
        .args(["-e", "import Foundation; print(NSHomeDirectory())"])
        .output()
    {
        if output.status.success() {
            let home = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !home.is_empty() && std::path::Path::new(&home).exists() {
                return home;
            }
        }
    }
    // 3. Try dscl
    if let Ok(output) = std::process::Command::new("/usr/bin/dscl")
        .args([".", "-read", &format!("/Users/{}", whoami()), "NFSHomeDirectory"])
        .output()
    {
        if output.status.success() {
            let out = String::from_utf8_lossy(&output.stdout);
            if let Some(path) = out.split_whitespace().last() {
                if std::path::Path::new(path).exists() {
                    return path.to_string();
                }
            }
        }
    }
    // 4. Try echo ~
    if let Ok(output) = std::process::Command::new("/bin/sh")
        .args(["-c", "echo ~"])
        .output()
    {
        if output.status.success() {
            let home = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !home.is_empty() && home != "~" && std::path::Path::new(&home).exists() {
                return home;
            }
        }
    }
    "/Users/unknown".to_string()
}

fn whoami() -> String {
    std::process::Command::new("/usr/bin/whoami")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

#[tauri::command(async)]
fn check_claude_plugin(plugin_name: String) -> Result<bool, String> {
    let home = env_home().ok_or("HOME not set")?;
    let content = std::fs::read_to_string(home.join(".claude/plugins/installed_plugins.json"))
        .map_err(|_| "No installed plugins file".to_string())?;
    Ok(content.contains(&plugin_name))
}

#[tauri::command(async)]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    let expanded = expand_home(&path);
    if let Some(parent) = std::path::Path::new(&expanded).parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dir: {}", e))?;
    }
    std::fs::write(&expanded, content).map_err(|e| format!("Failed to write file: {}", e))
}

/// Write a file that must not exist yet. `false` when the path is taken, by a file, a folder or any
/// link, which is left as it was (story SD1). The check and the create are one step, so nothing can slip in between.
#[tauri::command(async)]
fn write_new_text_file(path: String, content: String) -> Result<bool, String> {
    use std::io::Write;
    let expanded = expand_home(&path);
    let mut file = match std::fs::OpenOptions::new().write(true).create_new(true).open(&expanded) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Ok(false),
        Err(e) => return Err(format!("Failed to write file: {}", e)),
    };
    if let Err(e) = file.write_all(content.as_bytes()) {
        drop(file);
        let _ = std::fs::remove_file(&expanded); // ours: this call created it
        return Err(format!("Failed to write file: {}", e));
    }
    Ok(true)
}

#[tauri::command(async)]
fn create_directory(path: String) -> Result<String, String> {
    let expanded = expand_home(&path);
    std::fs::create_dir_all(&expanded).map_err(|e| format!("Failed to create dir: {}", e))?;
    Ok(expanded)
}

#[tauri::command(async)]
fn save_temp_image(base64_data: String, extension: String) -> Result<String, String> {
    use std::io::Write;

    // The extension becomes part of the file name: keep it a plain extension.
    if extension.is_empty() || extension.len() > 10 || !extension.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(format!("Unsupported image extension: {extension:?}"));
    }
    let home = env_home().unwrap_or_else(|| "/tmp".into());
    let dir = format!("{}/.ade/images", home.to_string_lossy());
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create dir: {}", e))?;
    let path = format!("{}/paste-{}.{}", dir, state::now_ms(), extension);

    let bytes = base64_decode(&base64_data)
        .map_err(|e| format!("Failed to decode base64: {}", e))?;

    let mut file = std::fs::File::create(&path)
        .map_err(|e| format!("Failed to create file: {}", e))?;
    file.write_all(&bytes)
        .map_err(|e| format!("Failed to write file: {}", e))?;

    Ok(path)
}

/// Story AT1: what attaches from disk, and the most a file can be (the Claude
/// API's request limit).
const ATTACH_EXTS: [&str; 6] = ["pdf", "png", "jpg", "jpeg", "gif", "webp"];
const ATTACH_MAX: u64 = 128 * 1024 * 1024;

/// Story AT1: copies a PDF or image the user dropped or picked into
/// `~/.ade/attachments/`. The Scratchpad types the copy's path, never the
/// file's own name, into the terminal.
#[tauri::command(async)]
fn attach_file(path: String) -> Result<String, String> {
    let home = env_home().ok_or_else(|| "No home folder".to_string())?;
    attach_file_in(&home.join(".ade").join("attachments"), std::path::Path::new(&expand_home(&path)))
}

/// Copies `src` into `dir` as `<ms>-<name>.<ext>`: `<name>` keeps only ASCII
/// letters, digits, `.`, `_` and `-` (a run of anything else becomes one `-`),
/// at most 60 of them; `<ext>` is lower case. A refusal writes nothing.
fn attach_file_in(dir: &std::path::Path, src: &std::path::Path) -> Result<String, String> {
    let shown = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = src.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !ATTACH_EXTS.contains(&ext.as_str()) {
        return Err(format!("Only a PDF or an image attaches ({}): {shown}", ATTACH_EXTS.join(", ")));
    }
    // From metadata, before anything is opened or read.
    let meta = std::fs::metadata(src).map_err(|e| format!("Cannot attach {shown}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("Not a file: {shown}"));
    }
    if meta.len() > ATTACH_MAX {
        return Err(format!("{shown} is over 128 MB, the most a file can be"));
    }
    let mut from = std::fs::File::open(src).map_err(|e| format!("Cannot attach {shown}: {e}"))?;

    let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let mut name = String::new();
    for c in stem.chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
            name.push(c);
        } else if !name.ends_with('-') {
            name.push('-');
        }
    }
    let mut name: String = name.trim_matches('-').chars().take(60).collect();
    if name.is_empty() {
        name = "file".into();
    }

    std::fs::create_dir_all(dir).map_err(|e| format!("Failed to create dir: {e}"))?;
    let mut ms = state::now_ms();
    // create_new: two files with the same name in the same millisecond never overwrite each other.
    for _ in 0..100 {
        let dest = dir.join(format!("{ms}-{name}.{ext}"));
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&dest) {
            Ok(mut to) => {
                if let Err(e) = std::io::copy(&mut from, &mut to) {
                    drop(to);
                    let _ = std::fs::remove_file(&dest);
                    return Err(format!("Cannot attach {shown}: {e}"));
                }
                return Ok(dest.to_string_lossy().into_owned());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => ms += 1,
            Err(e) => return Err(format!("Cannot attach {shown}: {e}")),
        }
    }
    Err(format!("Cannot attach {shown}: no free name"))
}

const BASE64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;

    for &byte in input.as_bytes() {
        if byte == b'=' || byte == b'\n' || byte == b'\r' || byte == b' ' {
            continue;
        }
        let val = BASE64_TABLE.iter().position(|&b| b == byte)
            .ok_or_else(|| format!("Invalid base64 char: {}", byte as char))? as u32;
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            output.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(output)
}

#[tauri::command(async)]
fn read_file_base64(path: String) -> Result<String, String> {
    let resolved = expand_home(&path);
    let bytes = std::fs::read(&resolved).map_err(|e| format!("Failed to read {}: {}", resolved, e))?;
    let table = BASE64_TABLE;
    let mut result = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        result.push(table[((triple >> 18) & 0x3F) as usize] as char);
        result.push(table[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            result.push(table[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            result.push('=');
        }
        if chunk.len() > 2 {
            result.push(table[(triple & 0x3F) as usize] as char);
        } else {
            result.push('=');
        }
    }
    Ok(result)
}

#[tauri::command(async)]
fn read_file(path: String) -> Result<String, String> {
    let resolved = expand_home(&path);
    std::fs::read_to_string(&resolved).map_err(|e| format!("Failed to read {}: {}", resolved, e))
}

/// The start of a text file, as the side panel shows it (ADR 0009).
#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct TextHead {
    text: String,
    size: u64,
    truncated: bool,
    binary: bool,
    lossy: bool,
}

/// How much of a file is looked at for a NUL byte to call it binary.
const BINARY_SNIFF_BYTES: u64 = 8 * 1024;

/// Drops an incomplete UTF-8 sequence at the end of `buf`, left by a cut.
/// Invalid bytes elsewhere are left for the lossy decode.
fn trim_partial_char(buf: &mut Vec<u8>) {
    let tail = buf.len().saturating_sub(4);
    if let Some(start) = (tail..buf.len()).rev().find(|&i| buf[i] & 0xC0 != 0x80) {
        if let Err(e) = std::str::from_utf8(&buf[start..]) {
            if e.error_len().is_none() {
                buf.truncate(start);
            }
        }
    }
}

/// `read_text_head` with the home folder given, so tests need not touch `HOME`.
/// Only regular files are opened (checked after following links), so a FIFO
/// or device can't block the call.
fn read_text_head_in(path: &str, max_bytes: u64, home: &str) -> Result<TextHead, String> {
    let resolved = expand_tilde(path, home);
    let meta = std::fs::metadata(&resolved).map_err(|e| format!("Failed to read {}: {}", resolved, e))?;
    if !meta.is_file() {
        return Err(format!("Not a regular file: {}", resolved));
    }
    let file = std::fs::File::open(&resolved).map_err(|e| format!("Failed to read {}: {}", resolved, e))?;
    read_head_from(file, meta.len(), max_bytes).map_err(|e| format!("Failed to read {}: {}", resolved, e))
}

/// The head of an opened file whose metadata says it is `len` bytes long:
/// the first 8 KiB, stopping there if they hold a NUL, else up to
/// `max_bytes + 1` bytes in all.
fn read_head_from(mut reader: impl std::io::Read, len: u64, max_bytes: u64) -> std::io::Result<TextHead> {
    use std::io::Read;
    let mut buf = Vec::new();
    (&mut reader).take(BINARY_SNIFF_BYTES).read_to_end(&mut buf)?;
    if buf.contains(&0) {
        return Ok(TextHead {
            text: String::new(),
            size: len.max(buf.len() as u64),
            truncated: false,
            binary: true,
            lossy: false,
        });
    }
    let want = max_bytes.saturating_add(1).saturating_sub(buf.len() as u64);
    (&mut reader).take(want).read_to_end(&mut buf)?;
    let read = buf.len() as u64;
    let truncated = read > max_bytes;
    let size = len.max(read);
    if truncated {
        buf.truncate(max_bytes as usize);
        trim_partial_char(&mut buf);
    }
    let decoded = String::from_utf8_lossy(&buf);
    let lossy = matches!(decoded, std::borrow::Cow::Owned(_));
    Ok(TextHead { text: decoded.into_owned(), size, truncated, binary: false, lossy })
}

/// The first `max_bytes` of a text file for the side panel: binary files (a NUL
/// in the first 8 KiB) come back empty, invalid UTF-8 is decoded lossily.
#[tauri::command(async)]
fn read_text_head(path: String, max_bytes: u64) -> Result<TextHead, String> {
    let home = if path.starts_with('~') { get_home_dir() } else { String::new() };
    read_text_head_in(&path, max_bytes, &home)
}

/// A regular file's size in bytes, and nothing else: the video viewer checks it
/// before reading the bytes (story MV1).
#[tauri::command(async)]
fn file_size(path: String) -> Result<u64, String> {
    let resolved = expand_home(&path);
    let meta = std::fs::metadata(&resolved).map_err(|e| format!("Failed to read {}: {}", resolved, e))?;
    if !meta.is_file() {
        return Err(format!("Not a regular file: {}", resolved));
    }
    Ok(meta.len())
}

/// Whether a path exists (file or directory). The board's `Fs` needs this to
/// tell "missing" from "unreadable"; read_file alone conflates the two.
#[tauri::command(async)]
fn path_exists(path: String) -> bool {
    std::path::Path::new(&expand_home(&path)).exists()
}

/// Whether the path itself is a symbolic link, without following it. The
/// runtime's walks list a linked directory but never descend into it.
#[tauri::command(async)]
fn path_is_symlink(path: String) -> bool {
    std::fs::symlink_metadata(expand_home(&path))
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
}

#[tauri::command(async)]
fn list_md_files(dir: String) -> Result<Vec<String>, String> {
    let mut files = Vec::new();
    fn walk(dir: &std::path::Path, files: &mut Vec<String>, depth: u32) {
        if depth > 5 { return; }
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
                if name.starts_with('.') || name == "node_modules" || name == "target" || name == "dist" {
                    continue;
                }
                if path.is_dir() {
                    walk(&path, files, depth + 1);
                } else if name.ends_with(".md") {
                    files.push(path.to_string_lossy().to_string());
                }
            }
        }
    }
    walk(std::path::Path::new(&dir), &mut files, 0);
    files.sort();
    Ok(files)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    crashlog::install_panic_hook();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(pty::PtyManager::new())
        .manage(secret_clipboard::SecretClipboard::system())
        .manage(watcher::WatcherManager::new())
        .manage(code_trail::TrailRegistry::default())
        .manage(subagent::SubagentWatcherManager::new())
        .manage(session_ledger::SessionLedgers::default())
        // Story CT9: a reload sends no unwatch; its page's ledger watches stop.
        .on_page_load(|webview, payload| {
            use tauri::Manager;
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                if let Some(ledgers) = webview.try_state::<session_ledger::SessionLedgers>() {
                    ledgers.page_loaded(webview.label());
                }
            }
        })
        // Agent status's endpoint is listening before the first terminal is
        // created, so every PTY gets its variables (or none, if it can't).
        .setup(|app| {
            use tauri::Manager;
            let agent = agent_status::AgentStatus::start(agent_status::helper_beside_exe());
            // `ade open`: the endpoint's /open logic needs the app and its PTYs.
            let open = std::sync::Arc::new(terminal_open::OpenService::new(app.handle().clone()));
            agent.set_open_handler(open.clone());
            app.manage(agent);
            app.manage(open);
            Ok(())
        })
        .invoke_handler(artifact::gate_ipc(tauri::generate_handler![
            pty::create_pty,
            pty::write_pty,
            pty::pty_line_editor_ready,
            pty::pty_shell_name,
            pty::resize_pty,
            pty::reattach_pty,
            pty::kill_pty,
            pty::get_pty_cwd,
            pty::pty_foreground_job,
            agent_status::agent_status_get,
            agent_status::agent_status_toggle,
            agent_status::agent_status_watch,
            agent_status::agent_status_key,
            agent_status::agent_pane_sessions,
            terminal_open::terminal_open_listen,
            terminal_open::terminal_open_done,
            watcher::watch_directory,
            watcher::watch_file,
            watcher::unwatch_directory,
            check_command_exists,
            check_claude_plugin,
            create_directory,
            write_text_file,
            write_new_text_file,
            save_temp_image,
            attach_file,
            read_file,
            read_text_head,
            path_exists,
            path_is_symlink,
            read_file_base64,
            file_size,
            resolve_file_paths,
            project_root,
            source::source_list_dir,
            source::source_search,
            source::source_search_roots,
            related_repos::related_repos,
            code_trail::canonical_dir,
            code_trail::trail_open,
            code_trail::trail_close,
            code_trail::trail_read,
            code_trail::trail_diff_marks,
            code_trail::trail_add_repo,
            code_trail::trail_remove_repo,
            code_trail::trail_files,
            code_trail::trail_files_drop,
            session_ledger::session_ledger_watch,
            session_ledger::session_ledger_unwatch,
            pull_requests::pr_list,
            pull_requests::pr_view,
            pull_requests::pr_diff,
            task_trail::trail_tasks,
            task_trail::trail_commit_diff,
            contracts::contracts_detect,
            contracts::contracts_tools,
            contracts::contracts_exec,
            usage::token_usage,
            usage::context_audit,
            usage::context_deny,
            usage::context_presets,
            usage::latest_context,
            list_md_files,
            list_directory,
            subagent::watch_subagents,
            subagent::unwatch_subagents,
            state::state_read_all,
            state::state_write,
            state::state_snapshot,
            state::state_list_snapshots,
            state::state_restore_snapshot,
            state::state_dir_path,
            sync::sync_get_config,
            sync::sync_set_config,
            sync::sync_now,
            sync::claude_mem_status,
            vault::vault_list,
            vault::vault_reveal,
            vault::vault_copy,
            vault::vault_set,
            vault::vault_delete,
            devtools::devtools_list,
            devtools::devtools_save,
            devtools::devtools_delete,
            mcp::mcp_list,
            mcp::mcp_install,
            mcp::mcp_remove,
            claude_settings::launch_rules,
            antislop::slop_diff,
            changes::changes_status,
            changes::changes_ignored,
            changes::changes_diff,
            changes_search::changes_search,
            trace::trace_grep,
            trace::trace_calls_text,
            trace::trace_sources,
            antislop::ade_plugin_marketplace,
            git::project_git_init,
            crashlog::log_error,
            crashlog::crash_log_path,
            artifact::artifact_open,
            artifact::artifact_bounds,
            artifact::artifact_reload,
            artifact::artifact_close,
            artifact::artifact_sign_out,
        ]))
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        // Secrets Copy: a normal quit clears the copied value.
        .run(|app, event| secret_clipboard::on_run_event(app, &event));
}

#[cfg(test)]
mod tests {
    /// Story ST1, slice 1 (st_no_bmad_rust): the app registers no BMAD
    /// command. ade brings the method; the terminal ships none of it.
    #[test]
    fn no_bmad_command_is_registered() {
        let src = include_str!("lib.rs");
        let start = src.find("generate_handler![").expect("the handler list");
        let list = &src[start..start + src[start..].find("])").expect("its end")];
        let commands: Vec<&str> = list
            .lines()
            .map(|l| l.trim().trim_end_matches(','))
            .filter(|l| l.contains("::"))
            .collect();
        assert!(commands.iter().any(|c| c.starts_with("pty::")), "parsed the handler list");
        for c in &commands {
            assert!(!c.to_lowercase().contains("bmad"), "BMAD command still registered: {c}");
        }
        for module in ["mod bmad;", "mod bmadconfig;", "mod bmadswitch;", "mod bmadv6;"] {
            assert!(!src.lines().any(|l| l.trim().trim_start_matches("pub ") == module), "{module} is still compiled in");
        }
    }

    #[test]
    fn no_method_command_is_registered() {
        // Story ST1, slice 2: no project setup; ade brings the method.
        let src = include_str!("lib.rs");
        let start = src.find("generate_handler![").expect("the handler list");
        let list = &src[start..start + src[start..].find("])").expect("its end")];
        assert!(list.contains("pty::"), "parsed the handler list");
        for gone in ["projectsetup::", "project_setup_", "project_agent_remove"] {
            assert!(!list.contains(gone), "{gone} is still registered");
        }
        assert!(list.contains("git::project_git_init"), "git init for a new project stays");
        assert!(!src.lines().any(|l| l.trim().trim_start_matches("pub ") == "mod projectsetup;"), "projectsetup is still compiled in");
    }

    #[test]
    fn project_root_is_the_nearest_git_ancestor() {
        let d = std::env::temp_dir().join(format!("ade_projroot_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("repo").join(".git")).unwrap();
        std::fs::create_dir_all(d.join("repo").join("src").join("deep")).unwrap();
        std::fs::create_dir_all(d.join("loose")).unwrap();
        assert_eq!(project_root_of(&d.join("repo").join("src").join("deep")), d.join("repo"));
        assert_eq!(project_root_of(&d.join("loose")), d.join("loose"));
    }

    #[test]
    fn temp_image_rejects_path_like_extensions() {
        for ext in ["../../evil", "png/x", "", "p.ng", "averyverylongext"] {
            assert!(save_temp_image("aGk=".into(), ext.into()).is_err(), "{ext}");
        }
    }

    use super::*;

    #[test]
    fn resolves_only_existing_files() {
        let dir = std::env::temp_dir().join(format!("ade-links-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("docs")).unwrap();
        std::fs::write(dir.join("docs/plan.md"), "x").unwrap();
        let cwd = dir.to_string_lossy().to_string();
        let abs = dir.join("docs/plan.md").to_string_lossy().to_string();
        let got = resolve_existing_files(
            &["docs/plan.md".into(), "./docs/plan.md".into(), abs.clone(), "docs".into(), "missing.md".into(), "~/docs/plan.md".into()],
            Some(&cwd),
            &cwd,
        );
        let want_rel = dir.join("docs/plan.md").to_string_lossy().to_string();
        assert_eq!(got[0].as_deref(), Some(want_rel.as_str()));
        assert!(got[1].is_some());
        assert_eq!(got[2].as_deref(), Some(abs.as_str()));
        assert_eq!(got[3], None, "directories are not links");
        assert_eq!(got[4], None);
        assert!(got[5].is_some(), "~ expands to home");
        // Relative paths need a folder to resolve against.
        assert_eq!(resolve_existing_files(&["docs/plan.md".into()], None, &cwd)[0], None);
    }

    #[test]
    fn tilde_expands_only_as_home_prefix() {
        assert_eq!(expand_tilde("~", "/h"), "/h");
        assert_eq!(expand_tilde("~/a/b", "/h"), "/h/a/b");
        assert_eq!(expand_tilde("~user/a", "/h"), "~user/a");
        assert_eq!(expand_tilde("/a/~/b", "/h"), "/a/~/b");
    }

    /// A fresh, empty folder under the temp dir for one test.
    fn head_dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("ade-head-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn head_of(path: &std::path::Path, max_bytes: u64) -> Result<TextHead, String> {
        read_text_head_in(&path.to_string_lossy(), max_bytes, "/nonexistent-home")
    }

    #[test]
    fn read_text_head_small_file() {
        let d = head_dir("small");
        std::fs::write(d.join("a.ts"), "const a = 1;\n").unwrap();
        let head = head_of(&d.join("a.ts"), 1024).unwrap();
        assert_eq!(
            head,
            TextHead { text: "const a = 1;\n".into(), size: 13, truncated: false, binary: false, lossy: false }
        );
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn read_text_head_truncates_only_past_the_cap() {
        let d = head_dir("cap");
        std::fs::write(d.join("over"), "0123456789X").unwrap();
        std::fs::write(d.join("exact"), "0123456789").unwrap();
        let over = head_of(&d.join("over"), 10).unwrap();
        assert!(over.truncated);
        assert_eq!(over.text, "0123456789");
        assert_eq!(over.size, 11);
        let exact = head_of(&d.join("exact"), 10).unwrap();
        assert!(!exact.truncated);
        assert_eq!(exact.text, "0123456789");
        assert_eq!(exact.size, 10);
        // A cap above the 8 KiB sniff window, crossed past it.
        let big = "x".repeat(20_001);
        std::fs::write(d.join("big"), &big).unwrap();
        let head = head_of(&d.join("big"), 20_000).unwrap();
        assert!(head.truncated);
        assert_eq!(head.text.len(), 20_000);
        assert_eq!(head.size, 20_001);
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn read_text_head_cuts_on_a_character() {
        let d = head_dir("char");
        std::fs::write(d.join("euro"), "abc€").unwrap();
        let head = head_of(&d.join("euro"), 4).unwrap();
        assert_eq!(head.text, "abc");
        assert!(head.truncated);
        assert!(!head.lossy, "a cut character is not a decoding error");
        assert_eq!(head.size, 6);
        // An invalid byte before the cut is still lossy, and the cut still trims.
        std::fs::write(d.join("both"), b"a\xffb\xe2\x82\xac").unwrap();
        let head = head_of(&d.join("both"), 5).unwrap();
        assert_eq!(head.text, "a\u{FFFD}b");
        assert!(head.lossy);
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn read_text_head_binary() {
        let d = head_dir("binary");
        std::fs::write(d.join("with-nul.bin"), b"abc\0def").unwrap();
        let head = head_of(&d.join("with-nul.bin"), 1024).unwrap();
        assert!(head.binary);
        assert_eq!(head.text, "");
        assert_eq!(head.size, 7);
        assert!(!head.truncated);
        // UTF-16 LE: a BOM, then "hi" with a NUL after each ASCII byte.
        std::fs::write(d.join("utf16"), [0xFF, 0xFE, b'h', 0, b'i', 0]).unwrap();
        assert!(head_of(&d.join("utf16"), 1024).unwrap().binary);
        // The window is 8 KiB even when the cap is smaller.
        let mut late = vec![b'x'; 5000];
        late.push(0);
        std::fs::write(d.join("small-cap"), &late).unwrap();
        let head = head_of(&d.join("small-cap"), 100).unwrap();
        assert!(head.binary, "a NUL inside 8 KiB but past the cap is binary");
        assert_eq!(head.size, 5001);
        // A NUL past the first 8 KiB is not looked for.
        let mut past = vec![b'x'; 9000];
        past.push(0);
        std::fs::write(d.join("past"), &past).unwrap();
        let head = head_of(&d.join("past"), 1 << 20).unwrap();
        assert!(!head.binary);
        assert_eq!(head.text.len(), 9001);
        std::fs::remove_dir_all(&d).ok();
    }

    /// A reader that counts the bytes taken from it.
    struct Counting<'a> {
        inner: &'a [u8],
        taken: usize,
    }

    impl std::io::Read for Counting<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = std::io::Read::read(&mut self.inner, buf)?;
            self.taken += n;
            Ok(n)
        }
    }

    #[test]
    fn read_text_head_stops_after_8_kib_for_binary() {
        let mut bytes = vec![b'x'; 100_000];
        bytes[10] = 0;
        let mut reader = Counting { inner: &bytes, taken: 0 };
        let head = read_head_from(&mut reader, bytes.len() as u64, 1 << 20).unwrap();
        assert!(head.binary);
        assert_eq!(head.size, 100_000);
        assert!(reader.taken <= 8 * 1024, "read {} bytes of a binary file", reader.taken);
        // Text is read on, up to the cap plus one byte and no further.
        let text = vec![b'y'; 100_000];
        let mut reader = Counting { inner: &text, taken: 0 };
        let head = read_head_from(&mut reader, text.len() as u64, 20_000).unwrap();
        assert!(head.truncated);
        assert_eq!(reader.taken, 20_001);
    }

    /// Files under `/proc` report a length of 0, and a file can grow between
    /// the metadata call and the read: `size` is never less than was read.
    #[test]
    fn read_text_head_size_is_at_least_what_was_read() {
        let text = vec![b'y'; 100];
        let head = read_head_from(&text[..], 0, 10).unwrap();
        assert!(head.truncated);
        assert_eq!(head.size, 100, "truncated: all of it was read in the 8 KiB sniff");
        let long = vec![b'y'; 20_000];
        let head = read_head_from(&long[..], 0, 10_000).unwrap();
        assert!(head.truncated);
        assert_eq!(head.size, 10_001, "truncated past the sniff: the cap plus the byte that proved it");
        let head = read_head_from(&text[..], 5, 1000).unwrap();
        assert!(!head.truncated);
        assert_eq!(head.size, 100);
        let binary = vec![0u8; 50];
        let head = read_head_from(&binary[..], 0, 10).unwrap();
        assert!(head.binary);
        assert_eq!(head.size, 50);
        // A true length larger than what was read is kept.
        let head = read_head_from(&text[..], 48_000, 10).unwrap();
        assert_eq!(head.size, 48_000);
    }

    #[test]
    fn read_text_head_trims_only_when_truncated() {
        let d = head_dir("trim");
        // Ends inside "€" (e2 82 ac) and is not cut: that is a decoding error.
        std::fs::write(d.join("unfinished"), b"abc\xe2\x82").unwrap();
        let head = head_of(&d.join("unfinished"), 1024).unwrap();
        assert!(!head.truncated);
        assert_eq!(head.text, "abc\u{FFFD}");
        assert!(head.lossy);
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn read_text_head_lossy() {
        let d = head_dir("lossy");
        std::fs::write(d.join("bad"), b"ab\xffcd").unwrap();
        let head = head_of(&d.join("bad"), 1024).unwrap();
        assert_eq!(head.text, "ab\u{FFFD}cd");
        assert!(head.lossy);
        assert!(!head.binary);
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn read_text_head_expands_tilde() {
        let home = head_dir("home");
        std::fs::write(home.join("x.txt"), "from home").unwrap();
        let head = read_text_head_in("~/x.txt", 1024, &home.to_string_lossy()).unwrap();
        assert_eq!(head.text, "from home");
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn read_text_head_refuses_non_files() {
        let d = head_dir("refuse");
        assert!(head_of(&d.join("missing"), 1024).is_err());
        let err = head_of(&d, 1024).unwrap_err();
        assert!(err.contains("Not a regular file"), "{err}");
        #[cfg(unix)]
        {
            let fifo = d.join("pipe");
            let made = std::process::Command::new("mkfifo").arg(&fifo).status().unwrap();
            assert!(made.success());
            // Opening a FIFO for reading blocks until a writer appears, so a
            // regression would hang: run it on its own thread and time out.
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _ = tx.send(head_of(&fifo, 1024));
            });
            let got = rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .expect("read_text_head blocked on a FIFO: it must refuse before opening");
            let err = got.unwrap_err();
            assert!(err.contains("Not a regular file"), "{err}");
        }
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn command_lookup_rejects_shell_syntax() {
        for bad in ["ls; touch /tmp/ade-pwned", "$(id)", "a b", "../bin/sh", "", ".hidden"] {
            assert!(find_command(bad).is_err(), "{bad:?}");
        }
        assert!(!std::path::Path::new("/tmp/ade-pwned").exists());
        assert!(find_command("sh").is_ok());
    }

    #[test]
    fn write_new_text_file_creates_and_never_replaces() {
        use super::write_new_text_file;
        let d = std::env::temp_dir().join(format!("ade_write_new_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let at = |n: &str| d.join(n).to_string_lossy().into_owned();
        assert_eq!(write_new_text_file(at("a.md"), "one".into()), Ok(true));
        assert_eq!(write_new_text_file(at("a.md"), "two".into()), Ok(false));
        assert_eq!(std::fs::read_to_string(d.join("a.md")).unwrap(), "one");
        assert!(write_new_text_file(at("missing/a.md"), "x".into()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(d.join("elsewhere.md"), d.join("link.md")).unwrap();
            assert_eq!(write_new_text_file(at("link.md"), "x".into()), Ok(false));
            assert!(!d.join("elsewhere.md").exists());
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn path_exists_reports_files_and_directories_and_not_missing_paths() {
        use super::path_exists;
        let d = std::env::temp_dir().join(format!("ade_exists_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("f.md"), "x").unwrap();
        assert!(path_exists(d.to_string_lossy().into()));
        assert!(path_exists(d.join("f.md").to_string_lossy().into()));
        assert!(!path_exists(d.join("missing").to_string_lossy().into()));
    }

    #[cfg(unix)]
    #[test]
    fn path_is_symlink_does_not_follow_the_link() {
        use super::path_is_symlink;
        let d = std::env::temp_dir().join(format!("ade_symlink_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("real")).unwrap();
        std::os::unix::fs::symlink(d.join("real"), d.join("link")).unwrap();
        assert!(path_is_symlink(d.join("link").to_string_lossy().into()));
        assert!(!path_is_symlink(d.join("real").to_string_lossy().into()));
        assert!(!path_is_symlink(d.join("missing").to_string_lossy().into()));
    }

    /// Story MV1: the video viewer checks the size before it reads the bytes.
    #[test]
    fn file_size_returns_the_length_only() {
        let d = std::env::temp_dir().join(format!("ade_file_size_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("clip.mp4"), vec![7u8; 1234]).unwrap();
        assert_eq!(file_size(d.join("clip.mp4").to_string_lossy().into()), Ok(1234));
        assert!(file_size(d.join("missing.mp4").to_string_lossy().into()).is_err());
        assert!(file_size(d.to_string_lossy().into()).is_err(), "a directory has no file size");
        std::fs::remove_dir_all(&d).ok();
    }

    /// Story AT1: each test's own folder under the system temp folder, never the real home.
    fn at1_dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("ade-at1-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// `^[0-9]+-[A-Za-z0-9._-]{1,60}\.(pdf|png|jpg|jpeg|gif|webp)$`, without a regex crate.
    fn at1_name_ok(name: &str) -> bool {
        let Some((ms, rest)) = name.split_once('-') else { return false };
        let Some((stem, ext)) = rest.rsplit_once('.') else { return false };
        !ms.is_empty()
            && ms.chars().all(|c| c.is_ascii_digit())
            && (1..=60).contains(&stem.len())
            && stem.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
            && ["pdf", "png", "jpg", "jpeg", "gif", "webp"].contains(&ext)
    }

    #[test]
    fn at1_copy_safe_name() {
        let d = at1_dir("copy");
        let (src, out) = (d.join("src"), d.join("out"));
        std::fs::create_dir_all(&src).unwrap();
        let long = format!("{}.pdf", "a".repeat(196));
        let mut names = vec!["Report Q3.pdf", "ü.PDF", long.as_str()];
        // Windows allows neither a quote nor a line break in a file name.
        if cfg!(unix) {
            names.extend(["a\nb.pdf", "x\";rm -rf ~.pdf"]);
        }
        for (i, name) in names.iter().enumerate() {
            let bytes: Vec<u8> = (0..=255u8).cycle().take(1000 + i).collect();
            let from = src.join(name);
            std::fs::write(&from, &bytes).unwrap();
            let got = std::path::PathBuf::from(attach_file_in(&out, &from).expect(name));
            assert_eq!(got.parent(), Some(out.as_path()), "{name:?}: inside the given folder");
            let file = got.file_name().unwrap().to_str().unwrap();
            assert!(at1_name_ok(file), "{name:?} became {file:?}");
            assert!(file.ends_with(".pdf"), "{name:?}: a lower-case extension, got {file:?}");
            assert_eq!(std::fs::read(&got).unwrap(), bytes, "{name:?}: the bytes unchanged");
        }
        let copies: Vec<String> =
            std::fs::read_dir(&out).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(copies.iter().any(|f| f.ends_with("-Report-Q3.pdf")), "the agent still sees the name: {copies:?}");
        assert_eq!(copies.len(), names.len(), "one copy a file");
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn at1_refuses() {
        let d = at1_dir("refuse");
        let (src, out) = (d.join("src"), d.join("out"));
        std::fs::create_dir_all(src.join("folder.pdf")).unwrap();
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(src.join("notes.txt"), "x").unwrap();
        // Sparse: set_len reserves no disk.
        std::fs::File::create(src.join("big.pdf")).unwrap().set_len(128 * 1024 * 1024 + 1).unwrap();
        for name in ["notes.txt", "folder.pdf", "missing.pdf", "big.pdf"] {
            let err = attach_file_in(&out, &src.join(name)).expect_err(name);
            if name == "big.pdf" {
                assert!(err.contains("128 MB"), "the limit is in the message: {err}");
            }
            assert_eq!(std::fs::read_dir(&out).unwrap().count(), 0, "{name}: a refusal writes nothing");
        }
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn at1_registered() {
        let src = include_str!("lib.rs");
        let start = src.find("generate_handler![").expect("the handler list");
        let list = &src[start..start + src[start..].find("])").expect("its end")];
        assert!(list.lines().any(|l| l.trim() == "attach_file,"), "attach_file is registered");
        // attach_file copies into the real home: tests go through attach_file_in and a temp folder.
        let tests = &src[src.find("mod tests {").expect("the tests")..];
        let direct = format!("{}(", "attach_file");
        assert_eq!(tests.matches(direct.as_str()).count(), 0, "a test calls attach_file");
        let tmp = at1_dir("home");
        if let Some(home) = env_home() {
            assert!(!tmp.starts_with(&home), "{tmp:?} is under the real home");
        }
        std::fs::remove_dir_all(&tmp).ok();
    }
}
