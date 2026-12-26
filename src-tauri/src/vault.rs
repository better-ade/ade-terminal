//! Secrets vault: values live in the OS keychain (macOS Keychain, Windows
//! Credential Manager, Linux Secret Service). Only the names are kept on disk,
//! in app data outside the synced state, so a value is never written to a file
//! or synced. New terminals get every secret as an environment variable, which
//! is how MCP servers configured with `${NAME}` receive them.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager};

const SERVICE: &str = "com.betterterminal.vault";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SecretMeta {
    pub name: String,
    #[serde(default)]
    pub note: String,
    pub updated_at: u64,
}

/// Values read from the keychain, loaded on first use.
static CACHE: OnceLock<Mutex<Option<HashMap<String, String>>>> = OnceLock::new();

fn cache() -> &'static Mutex<Option<HashMap<String, String>>> {
    CACHE.get_or_init(|| Mutex::new(None))
}

/// Variables a terminal needs to work; a secret must not replace them.
const RESERVED: &[&str] = &[
    "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "PWD", "OLDPWD", "TMPDIR", "SHLVL", "EDITOR", "VISUAL",
];

/// Variables that make a program run code of the setter's choosing.
///
/// Every secret is exported into every new terminal, so a name from this list
/// turns the vault into a way to execute something on the next shell, git
/// command or node process rather than a way to hold a token. The `LD_` and
/// `DYLD_` prefixes below cover the dynamic linker; these cover the
/// interpreters and tools a terminal actually runs.
///
/// None of this stops a determined user doing it to themselves — the point is
/// that a vault entry should never be the mechanism, so that suggesting a name
/// is never worth anything to someone else.
const EXECUTES: &[&str] = &[
    // Shells: sourced or evaluated before a command runs.
    "BASH_ENV", "ENV", "PROMPT_COMMAND", "SHELLOPTS", "BASHOPTS", "PS4", "IFS",
    // Git runs these as commands.
    "GIT_SSH", "GIT_SSH_COMMAND", "GIT_EXTERNAL_DIFF", "GIT_PAGER", "GIT_EDITOR", "GIT_PROXY_COMMAND",
    // Interpreters: load a file or module before the program.
    "NODE_OPTIONS", "PERL5OPT", "PERL5LIB", "PYTHONSTARTUP", "PYTHONPATH", "RUBYOPT",
    // Pagers and viewers, run by many tools.
    "PAGER", "MANPAGER", "LESSOPEN", "LESSCLOSE",
];

/// Environment-variable style: `OPENAI_API_KEY`, `GITHUB_TOKEN`; not a system variable.
pub fn valid_name(name: &str) -> bool {
    if RESERVED.contains(&name)
        || EXECUTES.contains(&name)
        || name.starts_with("LC_")
        || name.starts_with("LD_")
        || name.starts_with("DYLD_")
    {
        return false;
    }
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_uppercase() || c == '_')
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && name.len() <= 128
}

/// A test's own index file, so a test never reads real app data.
#[cfg(test)]
pub(crate) struct IndexForTest(pub PathBuf);

fn index_path<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    #[cfg(test)]
    if let Some(test) = app.try_state::<IndexForTest>() {
        return Ok(test.0.clone());
    }
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("vault-index.json"))
}

fn read_index(path: &PathBuf) -> Vec<SecretMeta> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_index(path: &PathBuf, list: &[SecretMeta]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

fn upsert(list: &mut Vec<SecretMeta>, name: &str, note: &str, now: u64) {
    match list.iter_mut().find(|m| m.name == name) {
        Some(m) => {
            m.note = note.to_string();
            m.updated_at = now;
        }
        None => list.push(SecretMeta { name: name.to_string(), note: note.to_string(), updated_at: now }),
    }
    list.sort_by(|a, b| a.name.cmp(&b.name));
}

fn entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, name).map_err(keychain_error)
}

fn keychain_error(e: keyring::Error) -> String {
    match e {
        keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_) => {
            format!("The system keychain isn't available: {e}")
        }
        other => other.to_string(),
    }
}

use crate::state::now_ms;

#[tauri::command(async)]
pub fn vault_list(app: AppHandle) -> Result<Vec<SecretMeta>, String> {
    Ok(read_index(&index_path(&app)?))
}

// ---- Reveal and copy ------------------------------------------------------

/// A test's own keychain: a test never reads the real one.
#[cfg(test)]
pub(crate) struct ReaderForTest(pub Box<dyn Fn(&str) -> Result<String, keyring::Error> + Send + Sync>);

const NOT_SAVED: &str = "No saved secret has that name.";

/// Names whose value only ADE's Rust side uses: never shown, though the user
/// may still copy their own.
// TODO(Orgo step 2): add "ORGO_API_KEY" with the Rust caller that holds it.
const HOST_ONLY: &[&str] = &[];

fn read_keychain<R: tauri::Runtime>(app: &AppHandle<R>, name: &str) -> Result<String, keyring::Error> {
    #[cfg(test)]
    return (app.state::<ReaderForTest>().0)(name);
    #[cfg(not(test))]
    {
        let _ = app;
        keyring::Entry::new(SERVICE, name)?.get_password()
    }
}

/// Fixed text naming only the secret. The error itself is never formatted:
/// `BadEncoding` carries the value's bytes.
fn read_error(name: &str, error: &keyring::Error) -> String {
    match error {
        keyring::Error::NoEntry => format!("{name} isn't in the system keychain."),
        keyring::Error::BadEncoding(_) => format!("{name} isn't readable text."),
        keyring::Error::PlatformFailure(_) | keyring::Error::NoStorageAccess(_) => {
            format!("The system keychain isn't available, so {name} can't be read.")
        }
        _ => format!("{name} couldn't be read from the system keychain."),
    }
}

/// A saved secret's value. A name that is invalid or not in the index is
/// refused before the keychain is asked.
fn saved_value<R: tauri::Runtime>(app: &AppHandle<R>, name: &str) -> Result<String, String> {
    if !valid_name(name) || !read_index(&index_path(app)?).iter().any(|e| e.name == name) {
        return Err(NOT_SAVED.to_string());
    }
    read_keychain(app, name).map_err(|error| read_error(name, &error))
}

/// Read one named value so the Secrets row can show it briefly, on a user press.
///
/// Who may read a value, and for how long: `.ade/context/vault-read.md`. This
/// is NOT a barrier against script running in an ADE window: it can call
/// `vault_list` and then this, or open a terminal and print the variables. The
/// Artifact viewer's webviews are refused by `gate_ipc`.
#[tauri::command(async)]
pub fn vault_reveal<R: tauri::Runtime>(app: AppHandle<R>, name: String) -> Result<String, String> {
    if HOST_ONLY.contains(&name.as_str()) {
        return Err(format!("{name} is used by ADE and isn't shown."));
    }
    saved_value(&app, &name)
}

/// Copy one value to the clipboard from Rust: it never enters the webview.
#[tauri::command(async)]
pub fn vault_copy<R: tauri::Runtime>(app: AppHandle<R>, name: String) -> Result<(), String> {
    let value = saved_value(&app, &name)?;
    app.state::<crate::secret_clipboard::SecretClipboard>()
        .copy(&value)
        .map_err(|()| format!("{name} couldn't be copied: the clipboard isn't available."))
}

// ---- Writing --------------------------------------------------------------

#[tauri::command(async)]
pub fn vault_set(app: AppHandle, name: String, value: String, note: Option<String>) -> Result<(), String> {
    if !valid_name(&name) {
        return Err("Use capitals, digits and underscores, like GITHUB_TOKEN, and not a system variable such as PATH or HOME.".into());
    }
    if value.is_empty() {
        return Err("The value is empty.".into());
    }
    entry(&name)?.set_password(&value).map_err(keychain_error)?;
    let path = index_path(&app)?;
    let mut list = read_index(&path);
    upsert(&mut list, &name, note.as_deref().unwrap_or(""), now_ms());
    write_index(&path, &list)?;
    if let Some(map) = cache().lock().unwrap().as_mut() {
        map.insert(name, value);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn vault_delete(app: AppHandle, name: String) -> Result<(), String> {
    match entry(&name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(e) => return Err(keychain_error(e)),
    }
    let path = index_path(&app)?;
    let mut list = read_index(&path);
    list.retain(|m| m.name != name);
    write_index(&path, &list)?;
    if let Some(map) = cache().lock().unwrap().as_mut() {
        map.remove(&name);
    }
    Ok(())
}

/// The name of every stored secret, from the index on disk: the keychain is
/// never read (story DT1c).
pub fn names<R: tauri::Runtime>(app: &AppHandle<R>) -> Vec<String> {
    index_path(app).map(|p| read_index(&p)).unwrap_or_default().into_iter().map(|m| m.name).collect()
}

/// Every stored secret, for a new terminal's environment. Secrets that can't
/// be read (keychain locked or missing) are skipped, and read again for the
/// next terminal: only a complete read is cached.
pub fn env_for_terminals<R: tauri::Runtime>(app: &AppHandle<R>) -> HashMap<String, String> {
    let mut guard = cache().lock().unwrap();
    if let Some(map) = guard.as_ref() {
        return map.clone();
    }
    let names = index_path(app).map(|p| read_index(&p)).unwrap_or_default();
    let total = names.len();
    let map: HashMap<String, String> = names
        .into_iter()
        .filter_map(|m| {
            let value = entry(&m.name).ok()?.get_password().ok()?;
            Some((m.name, value))
        })
        .collect();
    if map.len() == total {
        *guard = Some(map.clone());
    }
    map
}

/// Sets the values new terminals get, as if read from the keychain, so a test
/// never reads the real one.
#[cfg(test)]
pub(crate) fn set_cache_for_test(map: HashMap<String, String>) {
    *cache().lock().unwrap() = Some(map);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_env_style() {
        for ok in ["GITHUB_TOKEN", "_X", "A1"] {
            assert!(valid_name(ok), "{ok}");
        }
        for bad in ["", "github", "1ABC", "A-B", "A B", "A=B", "PATH", "HOME", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "LC_ALL"] {
            assert!(!valid_name(bad), "{bad}");
        }
    }

    #[test]
    fn refuses_names_that_would_execute_something() {
        // Every secret is exported into every new terminal, so these would turn
        // a vault entry into a way to run code on the next shell or git command.
        for bad in [
            "BASH_ENV", "ENV", "PROMPT_COMMAND", "SHELLOPTS", "PS4", "IFS",
            "GIT_SSH_COMMAND", "GIT_EXTERNAL_DIFF", "GIT_PAGER",
            "NODE_OPTIONS", "PERL5OPT", "PYTHONSTARTUP", "PYTHONPATH", "RUBYOPT",
            "PAGER", "LESSOPEN",
        ] {
            assert!(!valid_name(bad), "{bad} should be refused");
        }
        // Still an ordinary token name that happens to start the same way.
        assert!(valid_name("GIT_TOKEN"));
        assert!(valid_name("NODE_AUTH_TOKEN"));
    }

    #[test]
    fn index_keeps_names_sorted_and_updates_in_place() {
        let dir = std::env::temp_dir().join(format!("ade-vault-{}", now_ms()));
        let path = dir.join("vault-index.json");
        let mut list = read_index(&path);
        upsert(&mut list, "ZED", "", 1);
        upsert(&mut list, "ALPHA", "first", 2);
        upsert(&mut list, "ZED", "note", 3);
        write_index(&path, &list).unwrap();
        let back = read_index(&path);
        assert_eq!(back.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["ALPHA", "ZED"]);
        assert_eq!(back[1].note, "note");
        assert_eq!(back[1].updated_at, 3);
        // Values never reach the index file.
        assert!(!std::fs::read_to_string(&path).unwrap().contains("value"));
        std::fs::remove_dir_all(dir).ok();
    }

    // ---- Reveal and copy ----------------------------------------------------

    use crate::artifact::gate_ipc;
    use crate::secret_clipboard::{fake::Fake, SECRET};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};

    const VALUE: &str = "sentinel-not-a-real-key-7f3a";

    type Answer = Box<dyn Fn() -> Result<String, keyring::Error> + Send + Sync>;

    struct Rig {
        app: tauri::App<MockRuntime>,
        clip: Fake,
        reads: Arc<AtomicUsize>,
        index: PathBuf,
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            std::fs::remove_dir_all(self.index.parent().unwrap()).ok();
        }
    }

    /// An app with `saved` names in its index, a fake keychain and clipboard.
    fn rig_with(saved: &[&str], answer: Answer) -> Rig {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "ade-sec-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let index = dir.join("vault-index.json");
        let mut list = Vec::new();
        for name in saved {
            upsert(&mut list, name, "", 1);
        }
        write_index(&index, &list).unwrap();

        let app = mock_builder()
            .invoke_handler(gate_ipc(tauri::generate_handler![vault_reveal, vault_copy]))
            .build(mock_context(noop_assets()))
            .unwrap();
        let clip = Fake::new();
        let reads = Arc::new(AtomicUsize::new(0));
        let counted = reads.clone();
        app.manage(IndexForTest(index.clone()));
        app.manage(ReaderForTest(Box::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            answer()
        })));
        app.manage(clip.clipboard(std::time::Duration::from_secs(3600)));
        Rig { app, clip, reads, index }
    }

    fn rig(saved: &[&str]) -> Rig {
        rig_with(saved, Box::new(|| Ok(VALUE.to_string())))
    }

    impl Rig {
        fn reveal(&self, name: &str) -> Result<String, String> {
            vault_reveal(self.app.handle().clone(), name.to_string())
        }
        fn copy(&self, name: &str) -> Result<(), String> {
            vault_copy(self.app.handle().clone(), name.to_string())
        }
        fn reads(&self) -> usize {
            self.reads.load(Ordering::SeqCst)
        }
    }

    fn request(cmd: &str) -> tauri::webview::InvokeRequest {
        tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(serde_json::json!({ "name": "TOKEN_A" })),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_string(),
        }
    }

    /// C1, C3: registered inside the gated handler list, and `vault_get` is gone.
    #[test]
    fn vc_handlers_are_gated_and_vault_get_is_gone() {
        let src = include_str!("lib.rs");
        let start = src.find("gate_ipc(tauri::generate_handler![").expect("the gated list");
        let list = &src[start..start + src[start..].find("])").expect("its end")];
        assert!(list.contains("vault::vault_reveal,") && list.contains("vault::vault_copy,"));
        assert!(!src.contains("vault::vault_get"));
        assert!(!include_str!("vault.rs").contains(concat!("fn vault_", "get(")));
    }

    #[test]
    fn vc_refuses_unknown_or_invalid_names_without_reading() {
        // "PATH" and "bad name" are in a tampered index: still refused.
        let rig = rig(&["TOKEN_A", "PATH", "bad name"]);
        for name in ["", "token_a", "PATH", "bad name", "NOT_SAVED", "LD_PRELOAD"] {
            for err in [rig.reveal(name).unwrap_err(), rig.copy(name).unwrap_err()] {
                assert_eq!(err, "No saved secret has that name.", "{name}");
            }
        }
        assert_eq!(rig.reads(), 0);
        assert!(rig.clip.pad.lock().unwrap().writes.is_empty());
    }

    #[test]
    fn vc_viewer_labels_are_refused() {
        let rig = rig(&["TOKEN_A"]);
        let main = tauri::WebviewWindowBuilder::new(&rig.app, "main", Default::default()).build().unwrap();
        struct Child(tauri::Webview<MockRuntime>);
        impl AsRef<tauri::Webview<MockRuntime>> for Child {
            fn as_ref(&self) -> &tauri::Webview<MockRuntime> {
                &self.0
            }
        }
        for label in ["artifact-viewer", "artifact-viewer-2"] {
            let viewer = Child(
                main.as_ref()
                    .window()
                    .add_child(
                        tauri::webview::WebviewBuilder::new(label, tauri::WebviewUrl::default()),
                        tauri::LogicalPosition::new(0.0, 0.0),
                        tauri::LogicalSize::new(10.0, 10.0),
                    )
                    .unwrap(),
            );
            for cmd in ["vault_reveal", "vault_copy"] {
                let err = get_ipc_response(&viewer, request(cmd)).unwrap_err();
                assert_eq!(err, serde_json::json!("not allowed from the Artifact viewer"), "{label} {cmd}");
            }
        }
        assert_eq!(rig.reads(), 0);
        assert!(rig.clip.pad.lock().unwrap().writes.is_empty());
    }

    #[test]
    fn vc_writes_only_the_value_concealed() {
        let rig = rig(&["TOKEN_A"]);
        rig.copy("TOKEN_A").unwrap();
        let pad = rig.clip.pad.lock().unwrap();
        assert_eq!(pad.writes.len(), 1);
        assert_eq!(pad.writes[0].0, VALUE);
        assert!(pad.writes[0].1 == SECRET);
        assert!(pad.writes[0].1.local_only);
    }

    #[test]
    fn vc_copy_answers_nothing_over_ipc() {
        let rig = rig(&["TOKEN_A"]);
        let main = tauri::WebviewWindowBuilder::new(&rig.app, "main", Default::default()).build().unwrap();
        let answer = get_ipc_response(&main, request("vault_copy")).unwrap();
        assert_eq!(answer.deserialize::<serde_json::Value>().unwrap(), serde_json::Value::Null);
        assert_eq!(rig.clip.text().as_deref(), Some(VALUE));
    }

    #[test]
    fn sv_reveal_returns_the_saved_value() {
        let rig = rig(&["TOKEN_A"]);
        assert_eq!(rig.reveal("TOKEN_A").unwrap(), VALUE);
        assert_eq!(rig.reads(), 1);
        assert!(rig.clip.pad.lock().unwrap().writes.is_empty());
    }

    /// C10, C11, AC9: every failure is a fixed string naming only the secret,
    /// the clipboard is untouched and the index never holds a value.
    #[test]
    fn vc_no_value_on_disk_or_in_errors() {
        // Not UTF-8: `BadEncoding` carries the bytes, which `Debug` would print.
        let mut bytes = VALUE.as_bytes().to_vec();
        bytes.push(0xff);
        let debugged = format!("{:?}", VALUE.as_bytes());
        let debugged = debugged.trim_matches(|c| c == '[' || c == ']');
        let platform = || Box::new(std::io::Error::other(VALUE));
        let cases: [(Box<dyn Fn() -> keyring::Error + Send + Sync>, &str); 5] = [
            (Box::new(move || keyring::Error::BadEncoding(bytes.clone())), "TOKEN_A isn't readable text."),
            (Box::new(|| keyring::Error::NoEntry), "TOKEN_A isn't in the system keychain."),
            (
                Box::new(move || keyring::Error::PlatformFailure(platform())),
                "The system keychain isn't available, so TOKEN_A can't be read.",
            ),
            (
                Box::new(move || keyring::Error::NoStorageAccess(platform())),
                "The system keychain isn't available, so TOKEN_A can't be read.",
            ),
            (
                Box::new(|| keyring::Error::Invalid(VALUE.into(), VALUE.into())),
                "TOKEN_A couldn't be read from the system keychain.",
            ),
        ];
        for (error, expected) in cases {
            let rig = rig_with(&["TOKEN_A"], Box::new(move || Err(error())));
            rig.clip.pad.lock().unwrap().text = Some("what was there".into());
            for err in [rig.reveal("TOKEN_A").unwrap_err(), rig.copy("TOKEN_A").unwrap_err()] {
                assert_eq!(err, expected);
                assert!(!err.contains(VALUE) && !err.contains(debugged));
            }
            assert_eq!(rig.clip.text().as_deref(), Some("what was there"), "vc_failure_leaves_clipboard");
            assert!(rig.clip.pad.lock().unwrap().writes.is_empty());
        }

        let rig = rig(&["TOKEN_A"]);
        rig.clip.pad.lock().unwrap().fail_write = true;
        assert_eq!(rig.copy("TOKEN_A").unwrap_err(), "TOKEN_A couldn't be copied: the clipboard isn't available.");
        rig.clip.pad.lock().unwrap().fail_write = false;
        rig.copy("TOKEN_A").unwrap();
        rig.reveal("TOKEN_A").unwrap();
        assert!(!std::fs::read_to_string(&rig.index).unwrap().contains(VALUE));
    }

    /// C11: nothing in the reveal and copy code can print a result's bytes.
    #[test]
    fn vc_secret_results_are_never_debugged_or_unwrapped() {
        let vault = include_str!("vault.rs");
        let from = vault.find("// ---- Reveal and copy").unwrap();
        let vault = &vault[from..from + vault[from..].find("// ---- Writing").unwrap()];
        let clip = include_str!("secret_clipboard.rs");
        let clip = &clip[..clip.find("pub(crate) mod fake").unwrap()];
        for src in [vault, clip] {
            for bad in ["{:?}", "{:#?}", "{e}", "{error}", "{value", "log::", ".unwrap()", ".expect(", "panic!", "println!", "eprintln!", "dbg!"] {
                assert!(!src.contains(bad), "{bad}");
            }
        }
    }

    /// C5: the rule is written as it is.
    #[test]
    fn vc_the_reading_rule_is_stated() {
        let src = include_str!("vault.rs");
        let at = src.find("pub fn vault_reveal").unwrap();
        let doc = &src[src.find("// ---- Reveal and copy").unwrap()..at];
        assert!(doc.contains("on a user press"));
        assert!(doc.contains("NOT a barrier"));
        assert!(!src.contains(concat!("list-then-", "read")));
    }
}
