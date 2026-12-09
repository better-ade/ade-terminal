//! Saved connections (story DT1, ADR 0048): SSH sessions saved once and opened
//! in a tab. The contract is `.ade/context/saved-connections.md`.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

/// The store, in the app-data folder. It never holds a secret.
const STORE: &str = "devtools.json";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Kind {
    #[default]
    Ssh,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Conn {
    /// `c-<16 hex>`, made by save.
    #[serde(default)]
    pub id: String,
    /// The tab's name.
    pub name: String,
    pub kind: Kind,
    pub host: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub user: String,
    /// `-J user@host[:port]`.
    #[serde(default)]
    pub jump: String,
    /// One `-L local:host:remote` each.
    #[serde(default)]
    pub forwards: Vec<String>,
    /// `-i`, an absolute path.
    #[serde(default)]
    pub identity: String,
}

/// The prefix of a `~/.ssh/config` host's id.
const FROM_SSH_CONFIG: &str = "ssh-config:";

/// Hosts, users and jump hosts: `[A-Za-z0-9._:%@\[\]-]`.
fn host_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || "._:%@[]-".contains(c)
}

/// Port forwards: `[A-Za-z0-9._:\[\]]`.
fn forward_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || "._:[]".contains(c)
}

/// One value that reaches the program as an argument: never option-like, and
/// only the characters `allowed` takes (no whitespace, quote or control character).
fn plain(label: &str, value: &str, allowed: fn(char) -> bool, chars: &str) -> Result<(), String> {
    if value.starts_with('-') {
        return Err(format!("{label}: can't start with \"-\"."));
    }
    if !value.chars().all(allowed) {
        return Err(format!("{label}: only letters, digits and {chars} are allowed."));
    }
    Ok(())
}

fn host_rule(label: &str, value: &str) -> Result<(), String> {
    plain(label, value, host_char, ". _ : % @ [ ] -")
}

/// A full path: `/…` (also on Windows, where `C:\…` is one too).
fn absolute(path: &str) -> bool {
    path.starts_with('/') || Path::new(path).is_absolute()
}

/// The guard on every value a connection hands its program, at save and again
/// at `launch`. The error starts with the field that failed.
pub fn check(c: &Conn) -> Result<(), String> {
    if c.host.is_empty() {
        return Err("Host: required.".into());
    }
    host_rule("Host", &c.host)?;
    if c.port == Some(0) {
        return Err("Port: must be 1 to 65535.".into());
    }
    host_rule("User", &c.user)?;
    host_rule("Jump host", &c.jump)?;
    // Story DT1c: OpenSSH puts the jump host last in its ProxyCommand.
    if jump_host(&c.jump).starts_with('-') {
        return Err("Jump host: the host can't start with \"-\".".into());
    }
    for f in &c.forwards {
        if f.is_empty() {
            return Err("Port forward: can't be empty.".into());
        }
        plain("Port forward", f, forward_char, ". _ : [ ]")?;
    }
    if c.identity.chars().any(char::is_control) {
        return Err("Identity file: can't hold a control character.".into());
    }
    if !c.identity.is_empty() && !absolute(&c.identity) {
        return Err("Identity file: must be a full path, starting with /.".into());
    }
    if c.name.chars().any(char::is_control) {
        return Err("Name: can't hold a control character.".into());
    }
    Ok(())
}

/// The host in a jump host's `[user@]host[:port]`: after the last `@`, less a leading `[`.
fn jump_host(jump: &str) -> &str {
    let h = jump.rsplit('@').next().unwrap_or(jump);
    h.strip_prefix('[').unwrap_or(h)
}

/// The program and its arguments: `ssh [-p P] [-J jump] [-L f]... [-i identity] -- [user@]host`.
pub fn argv(c: &Conn) -> Result<(String, Vec<String>), String> {
    check(c)?;
    let mut a: Vec<String> = vec![];
    if let Some(p) = c.port.filter(|p| *p != 22) {
        a.extend(["-p".into(), p.to_string()]);
    }
    if !c.jump.is_empty() {
        a.extend(["-J".into(), c.jump.clone()]);
    }
    for f in &c.forwards {
        a.extend(["-L".into(), f.clone()]);
    }
    if !c.identity.is_empty() {
        a.extend(["-i".into(), c.identity.clone()]);
    }
    a.push("--".into());
    a.push(if c.user.is_empty() { c.host.clone() } else { format!("{}@{}", c.user, c.host) });
    Ok(("ssh".into(), a))
}

/// Run by the user's login shell, so their `PATH` applies: `$0` is the program
/// and `"$@"` its arguments, never parsed by a shell.
const EXEC: &str = r#"command -v "$0" >/dev/null 2>&1 || { printf '%s is not installed on this computer.\n' "$0"; exit 127; }; exec "$0" "$@""#;

/// `[shell, -l, -c, EXEC, program, args...]`, with `/bin/sh` for a shell that
/// is not POSIX; on Windows the program runs directly.
pub fn through_login_shell(shell: &str, (prog, args): (String, Vec<String>)) -> (String, Vec<String>) {
    if crate::platform::IS_WINDOWS {
        return (prog, args);
    }
    // Story DT1c: EXEC is POSIX sh. fish, csh, tcsh and nu refuse it.
    let name = Path::new(shell).file_name().and_then(|n| n.to_str()).unwrap_or("");
    let shell = if matches!(name, "sh" | "bash" | "zsh" | "dash" | "ksh" | "mksh" | "ash") { shell } else { "/bin/sh" };
    let mut a = vec!["-l".into(), "-c".into(), EXEC.into(), prog];
    a.extend(args);
    (shell.into(), a)
}

/// The plain `Host` names in `~/.ssh/config`, in order. Patterns (`*`, `?`,
/// `!`) and names that break the host rule are skipped; `Match` and `Include`
/// add nothing. The file is only read.
pub fn ssh_config_hosts(home: &Path) -> Vec<Conn> {
    let Ok(text) = std::fs::read_to_string(home.join(".ssh").join("config")) else {
        return vec![];
    };
    let mut names: Vec<&str> = vec![];
    for line in text.lines().map(str::trim) {
        if line.starts_with('#') {
            continue;
        }
        // `Host web1`, `Host = web1` and `Host=web1` are all a Host line.
        let end = line.find(|c: char| c.is_whitespace() || c == '=').unwrap_or(line.len());
        if !line[..end].eq_ignore_ascii_case("host") {
            continue;
        }
        let rest = line[end..].trim_start().strip_prefix('=').unwrap_or(&line[end..]);
        // The host rule also skips patterns: `*`, `?` and `!` are not host characters.
        // A word that starts with `#` starts a comment (story DT1c).
        for name in rest.split_whitespace().take_while(|t| !t.starts_with('#')) {
            if host_rule("Host", name).is_ok() && !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names
        .into_iter()
        .map(|n| Conn { id: format!("{FROM_SSH_CONFIG}{n}"), name: n.into(), kind: Kind::Ssh, host: n.into(), ..Conn::default() })
        .collect()
}

/// Where a connection's pieces are: the store's folder, the home folder (for
/// `~/.ssh/config`) and the user's shell.
#[derive(Clone, Debug)]
pub(crate) struct Places {
    pub app_dir: PathBuf,
    pub home: PathBuf,
    pub shell: String,
}

fn places<R: Runtime>(app: &AppHandle<R>) -> Result<Places, String> {
    // Tests put the folders in a temp folder this way, never the real ones.
    #[cfg(test)]
    if let Some(places) = app.try_state::<Places>() {
        return Ok(places.inner().clone());
    }
    let app_dir = app.path().app_data_dir().map_err(|e| format!("no app data dir: {e}"))?;
    let home = crate::env_home().ok_or("no home folder")?;
    let (shell, _) = crate::platform::shell_from(crate::platform::IS_WINDOWS, |k| std::env::var(k).ok());
    Ok(Places { app_dir, home, shell })
}

/// Saves and deletes in this process, one at a time.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The saved connections: none without a file; an error naming the file when
/// it does not parse.
fn read_store(app_dir: &Path) -> Result<Vec<Conn>, String> {
    let path = app_dir.join(STORE);
    match std::fs::read(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(format!("{} could not be read: {e}", path.display())),
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| format!("{} is not a list of connections ({e}). Fix or move it, then try again.", path.display())),
    }
}

/// Written whole to a new temp file (mode 0600 on unix) and renamed over the store.
fn write_store(app_dir: &Path, list: &[Conn]) -> Result<(), String> {
    std::fs::create_dir_all(app_dir).map_err(|e| format!("{}: {e}", app_dir.display()))?;
    let path = app_dir.join(STORE);
    let tmp = app_dir.join(format!(".{STORE}.{}.tmp", std::process::id()));
    let json = serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?;
    let written = write_new(&tmp, &json).and_then(|()| std::fs::rename(&tmp, &path));
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("{} could not be written: {e}", path.display()));
    }
    Ok(())
}

fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    // A temp file left by a crash is replaced, never written through.
    let _ = std::fs::remove_file(path);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// `c-<16 hex>`.
fn new_id() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("no random id: {e}"))?;
    Ok(format!("c-{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()))
}

/// Saved, then `~/.ssh/config` hosts. A store that does not parse lists nothing.
pub(crate) fn list_in(app_dir: &Path, home: &Path) -> Vec<Conn> {
    let mut list = read_store(app_dir).unwrap_or_default();
    list.extend(ssh_config_hosts(home));
    list
}

/// A new connection (no id) is added with a fresh id; a saved one is replaced
/// in place. Refused, with the file unchanged, when `check` fails.
pub(crate) fn save_in(app_dir: &Path, conn: Conn) -> Result<Conn, String> {
    let mut conn = conn;
    if conn.name.trim().is_empty() {
        conn.name = conn.host.clone();
    }
    check(&conn)?;
    let _one_at_a_time = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut list = read_store(app_dir)?;
    if conn.id.is_empty() {
        conn.id = new_id()?;
        list.push(conn.clone());
    } else if conn.id.starts_with(FROM_SSH_CONFIG) {
        return Err("This host is in ~/.ssh/config: change it there.".into());
    } else {
        let Some(slot) = list.iter_mut().find(|c| c.id == conn.id) else {
            return Err("This connection is no longer saved.".into());
        };
        *slot = conn.clone();
    }
    write_store(app_dir, &list)?;
    Ok(conn)
}

pub(crate) fn delete_in(app_dir: &Path, id: &str) -> Result<(), String> {
    if id.starts_with(FROM_SSH_CONFIG) {
        return Err("This host is in ~/.ssh/config: remove it there.".into());
    }
    let _one_at_a_time = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut list = read_store(app_dir)?;
    let before = list.len();
    list.retain(|c| c.id != id);
    if list.len() == before {
        return Ok(());
    }
    write_store(app_dir, &list)
}

/// The program, its arguments and the variables it adds. DT1 adds none.
pub(crate) type Launch = ((String, Vec<String>), Vec<(String, String)>);

/// Loads the connection again (a saved one from the store, a config host from
/// `~/.ssh/config`), checks it and builds the line the tab runs.
pub(crate) fn launch_in(places: &Places, id: &str) -> Result<Launch, String> {
    let conn = match id.strip_prefix(FROM_SSH_CONFIG) {
        Some(name) => ssh_config_hosts(&places.home)
            .into_iter()
            .find(|c| c.host == name)
            .ok_or_else(|| format!("{name} is no longer a host in ~/.ssh/config."))?,
        None => read_store(&places.app_dir)?
            .into_iter()
            .find(|c| c.id == id)
            .ok_or("This connection is no longer saved.")?,
    };
    Ok((through_login_shell(&places.shell, argv(&conn)?), vec![]))
}

/// What `create_pty` runs for a connection: `((program, args), env)`.
pub fn launch<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<Launch, String> {
    launch_in(&places(app)?, id)
}

#[tauri::command(async)]
pub fn devtools_list(app: AppHandle) -> Result<Vec<Conn>, String> {
    let p = places(&app)?;
    Ok(list_in(&p.app_dir, &p.home))
}

#[tauri::command(async)]
pub fn devtools_save(app: AppHandle, conn: Conn) -> Result<Conn, String> {
    save_in(&places(&app)?.app_dir, conn)
}

#[tauri::command(async)]
pub fn devtools_delete(app: AppHandle, id: String) -> Result<(), String> {
    delete_in(&places(&app)?.app_dir, &id)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A fresh temp folder: no test reads or writes the real `~/.ssh` or app data.
    pub(crate) fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-dt1-{name}-{}-{}", std::process::id(), crate::state::now_ms()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A program named `name` in `dir` that runs `body` with `/bin/sh`.
    #[cfg(unix)]
    pub(crate) fn fake_program(dir: &Path, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    fn strings(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    pub(crate) fn ssh(host: &str) -> Conn {
        Conn { name: host.into(), kind: Kind::Ssh, host: host.into(), ..Conn::default() }
    }

    fn full() -> Conn {
        Conn {
            port: Some(2222),
            user: "deploy".into(),
            jump: "ops@bastion".into(),
            forwards: strings(&["5432:db:5432", "6379:cache:6379"]),
            identity: "/k/id_ed25519".into(),
            ..ssh("web1")
        }
    }

    fn line((prog, args): &(String, Vec<String>)) -> String {
        std::iter::once(prog.clone()).chain(args.iter().cloned()).collect::<Vec<_>>().join(" ")
    }

    fn places_at(app_dir: &Path, home: &Path) -> Places {
        Places { app_dir: app_dir.into(), home: home.into(), shell: "/bin/sh".into() }
    }

    /// Runs a wrapped line with `/bin/sh`, but not as a login shell: the
    /// system's profile can put the real ssh first on PATH.
    #[cfg(unix)]
    fn run_sh(wrapped: &[String], path: &Path, home: &Path) -> std::process::Output {
        assert_eq!(wrapped[0], "-l");
        std::process::Command::new("/bin/sh")
            .args(&wrapped[1..])
            .env_clear()
            .env("PATH", path)
            .env("HOME", home)
            .output()
            .unwrap()
    }

    #[test]
    fn dt1_ssh_argv() {
        assert_eq!(
            line(&argv(&full()).unwrap()),
            "ssh -p 2222 -J ops@bastion -L 5432:db:5432 -L 6379:cache:6379 -i /k/id_ed25519 -- deploy@web1"
        );
        let bare = ("ssh".to_string(), strings(&["--", "web1"]));
        assert_eq!(argv(&Conn { port: Some(22), ..ssh("web1") }).unwrap(), bare);
        assert_eq!(argv(&ssh("web1")).unwrap(), bare);
        assert_eq!(argv(&Conn { port: Some(22), user: "root".into(), ..ssh("web1") }).unwrap().1, strings(&["--", "root@web1"]));
    }

    /// Each refused connection and the field its error names.
    fn bad_ones() -> Vec<(Conn, &'static str)> {
        let mut bad = vec![
            (ssh("-oProxyCommand=touch x"), "Host"),
            (ssh(""), "Host"),
            (Conn { user: "-l".into(), ..ssh("web1") }, "User"),
            (Conn { jump: "-oProxyJump=x".into(), ..ssh("web1") }, "Jump host"),
            (Conn { forwards: strings(&["-R0:x:1"]), ..ssh("web1") }, "Port forward"),
            (Conn { forwards: strings(&["5432:db:5432", "8080 :x:80"]), ..ssh("web1") }, "Port forward"),
            (Conn { identity: "id_ed25519".into(), ..ssh("web1") }, "Identity file"),
            (Conn { identity: "~/.ssh/id_ed25519".into(), ..ssh("web1") }, "Identity file"),
            (Conn { identity: "/k/id\n-oProxyCommand=x".into(), ..ssh("web1") }, "Identity file"),
            (Conn { port: Some(0), ..ssh("web1") }, "Port"),
        ];
        for host in ["web 1", "web\t1", "web'1", "web\"1", "web`1", "web$1", "web;1", "web\n1", "web1\n"] {
            bad.push((ssh(host), "Host"));
        }
        for user in ["de ploy", "de'ploy", "$USER", "a;b"] {
            bad.push((Conn { user: user.into(), ..ssh("web1") }, "User"));
        }
        bad
    }

    #[test]
    fn dt1_nothing_is_an_option() {
        let dir = scratch("option");
        let saved = save_in(&dir, ssh("web1")).unwrap();
        let before = std::fs::read(dir.join(STORE)).unwrap();
        for (conn, field) in bad_ones() {
            let named = |err: String| assert!(err.starts_with(&format!("{field}:")), "{conn:?} gave {err:?}");
            named(check(&conn).unwrap_err());
            named(argv(&conn).unwrap_err());
            named(save_in(&dir, conn.clone()).unwrap_err());
            // Nor can a saved one be edited into it.
            named(save_in(&dir, Conn { id: saved.id.clone(), ..conn.clone() }).unwrap_err());
            assert_eq!(std::fs::read(dir.join(STORE)).unwrap(), before, "{conn:?} changed the file");
        }
        // Edited by hand: launch refuses each one too, and starts nothing.
        let by_hand: Vec<Conn> =
            bad_ones().into_iter().enumerate().map(|(i, (c, _))| Conn { id: format!("c-{i:016x}"), ..c }).collect();
        std::fs::write(dir.join(STORE), serde_json::to_vec(&by_hand).unwrap()).unwrap();
        let places = places_at(&dir, &dir);
        for (conn, (_, field)) in by_hand.iter().zip(bad_ones()) {
            let err = launch_in(&places, &conn.id).unwrap_err();
            assert!(err.starts_with(&format!("{field}:")), "{conn:?} gave {err:?}");
        }
        // What is allowed: names, IPv6 and scoped addresses, ports in forwards.
        for ok in [
            ssh("web1.example.com"),
            ssh("[fe80::1%en0]"),
            ssh("fe80::1"),
            Conn { user: "deploy".into(), jump: "ops@bastion:2222".into(), ..ssh("10.0.0.5") },
            Conn { forwards: strings(&["127.0.0.1:5432:db.internal:5432", "[::1]:80:web:80"]), ..ssh("web1") },
            Conn { identity: "/Users/me/My Keys/id_ed25519".into(), port: Some(65535), ..ssh("web1") },
        ] {
            assert_eq!(check(&ok), Ok(()), "{ok:?}");
        }
    }

    #[test]
    fn dt1_args_reach_ssh_unparsed() {
        let conn = Conn { identity: "/tmp/a b/$HOME/key".into(), ..full() };
        let (prog, args) = argv(&conn).unwrap();
        let (shell, wrapped) = through_login_shell("/bin/zsh", (prog.clone(), args.clone()));
        if crate::platform::IS_WINDOWS {
            // Windows: ssh.exe runs directly.
            assert_eq!((shell, wrapped), (prog, args));
            return;
        }
        assert_eq!(shell, "/bin/zsh");
        assert_eq!(wrapped[..4], ["-l", "-c", EXEC, "ssh"]);
        assert_eq!(wrapped[4..], args[..]);
        #[cfg(unix)]
        {
            let bin = scratch("unparsed");
            fake_program(&bin, "ssh", r#"for a in "$@"; do printf '%s\n' "$a"; done"#);
            let out = run_sh(&wrapped, &bin, &bin);
            assert_eq!(out.status.code(), Some(0), "{out:?}");
            let expected: String = args.iter().map(|a| format!("{a}\n")).collect();
            assert_eq!(String::from_utf8(out.stdout).unwrap(), expected);
            assert!(expected.contains("\n/tmp/a b/$HOME/key\n"));
        }
    }

    #[cfg(unix)]
    #[test]
    fn dt1_missing_program_says_so() {
        // An empty folder is the whole PATH: there is no ssh.
        let bin = scratch("missing");
        let (_, wrapped) = through_login_shell("/bin/sh", argv(&ssh("web1")).unwrap());
        let out = run_sh(&wrapped, &bin, &bin);
        assert_eq!(String::from_utf8(out.stdout).unwrap(), "ssh is not installed on this computer.\n");
        assert_eq!(out.status.code(), Some(127));
    }

    #[test]
    fn dt1_store_roundtrip() {
        let dir = scratch("store").join("app data, not yet made");
        let home = scratch("store-home");
        let path = dir.join(STORE);
        assert_eq!(list_in(&dir, &home), vec![]);
        let a = save_in(&dir, full()).unwrap();
        assert!(a.id.len() == 18 && a.id.starts_with("c-") && a.id[2..].chars().all(|c| c.is_ascii_hexdigit()), "{}", a.id);
        assert_eq!(Conn { id: String::new(), ..a.clone() }, full());
        let b = save_in(&dir, Conn { name: String::new(), user: "dba".into(), ..ssh("db1") }).unwrap();
        assert_ne!(a.id, b.id);
        assert_eq!(b.name, "db1", "a blank name is the host");
        assert_eq!(list_in(&dir, &home), vec![a.clone(), b.clone()]);
        // The file is the list of records, camelCase.
        let on_disk: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(on_disk[0]["kind"], "Ssh");
        assert_eq!(on_disk[0]["forwards"][1], "6379:cache:6379");
        // An edit replaces the record in place; an unknown id is refused.
        let a2 = save_in(&dir, Conn { name: "Web one".into(), ..a.clone() }).unwrap();
        assert_eq!(list_in(&dir, &home), vec![a2.clone(), b.clone()]);
        assert!(save_in(&dir, Conn { id: "c-0000000000000000".into(), ..ssh("x") }).is_err());
        assert_eq!(list_in(&dir, &home), vec![a2.clone(), b.clone()]);
        delete_in(&dir, &a.id).unwrap();
        assert_eq!(list_in(&dir, &home), vec![b.clone()]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{MetadataExt, PermissionsExt};
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
            let inode = std::fs::metadata(&path).unwrap().ino();
            save_in(&dir, ssh("cache1")).unwrap();
            let meta = std::fs::metadata(&path).unwrap();
            assert_eq!(meta.permissions().mode() & 0o777, 0o600);
            assert_ne!(meta.ino(), inode, "replaced by rename, not written in place");
        }
        let left: Vec<String> =
            std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(left, [STORE], "no temp file is left");
        // A corrupt file lists nothing, and is never overwritten.
        std::fs::write(&path, b"{ not json").unwrap();
        assert_eq!(list_in(&dir, &home), vec![]);
        let named = path.display().to_string();
        let err = save_in(&dir, ssh("web2")).unwrap_err();
        assert!(err.contains(&named), "{err}");
        let err = delete_in(&dir, &b.id).unwrap_err();
        assert!(err.contains(&named), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), b"{ not json");
    }

    #[test]
    fn dt1_ssh_config_hosts() {
        let home = scratch("config");
        let ssh_dir = home.join(".ssh");
        std::fs::create_dir_all(ssh_dir.join("config.d")).unwrap();
        // Include is not followed, so this host is never listed.
        std::fs::write(ssh_dir.join("config.d").join("extra"), "Host included1\n").unwrap();
        let config = ssh_dir.join("config");
        std::fs::write(
            &config,
            "# Host commented\n\
             Include ~/.ssh/config.d/*\n\
             Host web1 web2\n    HostName 10.0.0.1\n    User deploy\n\
             Host *.prod\n    User ops\n\
             Match host db*\n    User dba\n\
             host=web1\n\
             Host !web3 web?\n\
             Host *\n    ServerAliveInterval 30\n",
        )
        .unwrap();
        let before = (std::fs::read(&config).unwrap(), std::fs::metadata(&config).unwrap().modified().unwrap());

        let hosts = ssh_config_hosts(&home);
        assert_eq!(hosts.iter().map(|c| c.host.as_str()).collect::<Vec<_>>(), ["web1", "web2"]);
        assert_eq!(hosts[0], Conn { id: "ssh-config:web1".into(), ..ssh("web1") });
        let app_dir = scratch("config-app");
        assert_eq!(list_in(&app_dir, &home), hosts);

        // Opening web1 runs `ssh -- web1`; a name that is gone, or never was a plain host, does not open.
        let places = places_at(&app_dir, &home);
        let (program, env) = launch_in(&places, "ssh-config:web1").unwrap();
        assert_eq!(program, through_login_shell("/bin/sh", ("ssh".into(), strings(&["--", "web1"]))));
        assert_eq!(env, vec![]);
        for gone in ["ssh-config:web3", "ssh-config:*.prod", "ssh-config:included1", "ssh-config:-oProxyCommand=x", "ssh-config:"] {
            assert!(launch_in(&places, gone).is_err(), "{gone}");
        }

        // Saved ones come first; a config host is neither saved over nor deleted.
        let saved = save_in(&app_dir, ssh("db1")).unwrap();
        assert_eq!(list_in(&app_dir, &home), [vec![saved], hosts].concat());
        assert!(save_in(&app_dir, Conn { id: "ssh-config:web1".into(), ..ssh("web1") }).is_err());
        assert!(delete_in(&app_dir, "ssh-config:web1").is_err());

        // Read, never written.
        let after = (std::fs::read(&config).unwrap(), std::fs::metadata(&config).unwrap().modified().unwrap());
        assert_eq!(after, before);
        // No config at all lists nothing.
        assert_eq!(ssh_config_hosts(&app_dir), vec![]);
    }

    /// Story DT1c: OpenSSH puts the jump host's host last in its ProxyCommand,
    /// so a host part that starts with `-` would be read as an option there.
    #[test]
    fn dt1c_jump_host_not_option() {
        let dir = scratch("jump");
        let before = save_in(&dir, ssh("web1")).map(|_| std::fs::read(dir.join(STORE)).unwrap()).unwrap();
        let bad = ["ops@-Fx", "ops@[-R0:localhost:22]", "-Fx", "a@b@-Fx"];
        for jump in bad {
            let conn = Conn { jump: jump.into(), ..ssh("web1") };
            for err in [check(&conn).unwrap_err(), save_in(&dir, conn.clone()).unwrap_err()] {
                assert!(err.starts_with("Jump host:"), "{jump} gave {err:?}");
            }
        }
        assert_eq!(std::fs::read(dir.join(STORE)).unwrap(), before, "no refused jump host was saved");

        // Edited into the file by hand: launch refuses each one again, and starts nothing.
        let by_hand: Vec<Conn> =
            bad.iter().enumerate().map(|(i, j)| Conn { id: format!("c-{i:016x}"), jump: (*j).into(), ..ssh("web1") }).collect();
        std::fs::write(dir.join(STORE), serde_json::to_vec(&by_hand).unwrap()).unwrap();
        let places = places_at(&dir, &dir);
        for conn in &by_hand {
            let err = launch_in(&places, &conn.id).unwrap_err();
            assert!(err.starts_with("Jump host:"), "{} gave {err:?}", conn.jump);
        }

        // Still allowed: a user, a port, an IPv6 address.
        for jump in ["ops@bastion", "bastion:2222", "[::1]", "ops@[::1]:2222"] {
            let conn = Conn { jump: jump.into(), ..ssh("web1") };
            assert_eq!(check(&conn), Ok(()), "{jump}");
            assert_eq!(argv(&conn).unwrap().1[..2], ["-J".to_string(), jump.to_string()]);
        }
    }

    /// Story DT1c: EXEC is POSIX sh, so a shell that is not POSIX runs it
    /// through `/bin/sh -l`; a POSIX one keeps its own.
    #[test]
    fn dt1c_non_posix_shell_uses_sh() {
        let line = argv(&ssh("web1")).unwrap();
        for shell in ["/usr/local/bin/fish", "/opt/homebrew/bin/fish", "/bin/csh", "/bin/tcsh", "/opt/homebrew/bin/nu", "fish"] {
            let (program, wrapped) = through_login_shell(shell, line.clone());
            if crate::platform::IS_WINDOWS {
                assert_eq!((program, wrapped), line.clone(), "Windows runs the program directly");
                continue;
            }
            assert_eq!(program, "/bin/sh", "{shell}");
            assert_eq!(wrapped[..4], ["-l", "-c", EXEC, "ssh"], "{shell}");
            assert_eq!(wrapped[4..], line.1[..], "{shell}");
        }
        for shell in ["/bin/zsh", "/opt/homebrew/bin/bash", "/bin/bash", "/bin/sh"] {
            let (program, wrapped) = through_login_shell(shell, line.clone());
            if crate::platform::IS_WINDOWS {
                continue;
            }
            assert_eq!(program, shell);
            assert_eq!(wrapped[..4], ["-l", "-c", EXEC, "ssh"], "{shell}");
        }
        // What fish gets still runs: the arguments reach ssh as they are.
        #[cfg(unix)]
        {
            let bin = scratch("fish");
            fake_program(&bin, "ssh", r#"for a in "$@"; do printf '%s\n' "$a"; done"#);
            let (_, wrapped) = through_login_shell("/usr/local/bin/fish", line.clone());
            let out = run_sh(&wrapped, &bin, &bin);
            assert_eq!(out.status.code(), Some(0), "{out:?}");
            assert_eq!(String::from_utf8(out.stdout).unwrap(), "--\nweb1\n");
        }
    }

    /// Story DT1c: a word that starts with `#` ends a `Host` line, as in OpenSSH.
    #[test]
    fn dt1c_config_comment_not_a_host() {
        let home = scratch("config-comment");
        std::fs::create_dir_all(home.join(".ssh")).unwrap();
        std::fs::write(home.join(".ssh").join("config"), "Host web1 # prod box\n    User deploy\nHost a b #c\nHost=db1 #replica two\n").unwrap();
        let hosts: Vec<String> = ssh_config_hosts(&home).into_iter().map(|c| c.host).collect();
        assert_eq!(hosts, ["web1", "a", "b", "db1"]);
    }
}
