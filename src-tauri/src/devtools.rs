//! Saved connections (stories DT1, DT2 and DT3, ADR 0048): SSH sessions and
//! PostgreSQL, MySQL, SQLite and Redis databases, saved once and opened in a
//! tab with their own client. The contract is `.ade/context/saved-connections.md`.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

/// The store, in the app-data folder. It never holds a secret.
const STORE: &str = "devtools.json";

/// The keychain service for connection passwords (story DT2): its own, never
/// the vault's, whose secrets reach every terminal.
const SERVICE: &str = "com.betterterminal.devtools";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Kind {
    #[default]
    Ssh,
    Postgres,
    Mysql,
    Sqlite,
    Redis,
}

/// TLS for a database: the program's own default, require, or require and
/// verify the server (story DT2).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Tls {
    #[default]
    Default,
    Require,
    Verify,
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
    /// psql `-d`, mysql `-D` (story DT2); redis-cli `-n`, a number (story DT3).
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub tls: Tls,
    /// sqlite3: an absolute path to a file that exists.
    #[serde(default)]
    pub path: String,
    /// sqlite3 `-readonly`.
    #[serde(default)]
    pub readonly: bool,
    /// A flag only: the password is in the keychain, never here.
    #[serde(default)]
    pub has_password: bool,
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

/// Database names: `[A-Za-z0-9._$-]` (story DT2), so psql never reads one as
/// a connection string (`host=…`, `postgresql://…`).
fn database_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || "._$-".contains(c)
}

/// A Redis database (story DT3): the number redis-cli's `-n` takes, a whole
/// number from 0 to 9999, or empty for redis-cli's default, 0.
fn redis_database(value: &str) -> Result<(), String> {
    let number = value.bytes().all(|b| b.is_ascii_digit()) && value.parse::<u32>().is_ok_and(|n| n <= 9999);
    if value.is_empty() || number {
        Ok(())
    } else {
        Err("Database: must be a whole number from 0 to 9999.".into())
    }
}

/// A SQLite file: an absolute path to a file that exists, so a typo never
/// makes a new, empty database. The error names the path.
fn sqlite_file(path: &str) -> Result<(), String> {
    if path.is_empty() {
        return Err("Database file: required.".into());
    }
    if path.chars().any(char::is_control) {
        return Err("Database file: can't hold a control character.".into());
    }
    if !absolute(path) {
        return Err("Database file: must be a full path, starting with /.".into());
    }
    if !Path::new(path).is_file() {
        return Err(format!("Database file: no file at {path}."));
    }
    Ok(())
}

/// The guard on every value a connection hands its program, at save and again
/// at `launch`. The error starts with the field that failed.
pub fn check(c: &Conn) -> Result<(), String> {
    // A database's host is optional: without one, the program uses its own default.
    if c.host.is_empty() && c.kind == Kind::Ssh {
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
    if c.kind == Kind::Redis {
        redis_database(&c.database)?;
    } else {
        plain("Database", &c.database, database_char, ". _ $ -")?;
    }
    if c.kind == Kind::Sqlite {
        sqlite_file(&c.path)?;
    }
    if c.name.chars().any(char::is_control) {
        return Err("Name: can't hold a control character.".into());
    }
    Ok(())
}

/// `flag value`, only when the value is not empty.
fn push(a: &mut Vec<String>, flag: &str, value: &str) {
    if !value.is_empty() {
        a.extend([flag.into(), value.into()]);
    }
}

/// The host in a jump host's `[user@]host[:port]`: after the last `@`, less a leading `[`.
fn jump_host(jump: &str) -> &str {
    let h = jump.rsplit('@').next().unwrap_or(jump);
    h.strip_prefix('[').unwrap_or(h)
}

/// The program and its arguments: `ssh [-p P] [-J jump] [-L f]... [-i identity] -- [user@]host`;
/// `psql [-h H] [-p P] [-U U] [-d D]`; `mysql [-h H] [-P P] [-u U] [--ssl-mode=…] [-D D]`;
/// `sqlite3 [-readonly] PATH`; `redis-cli [-h H] [-p P] [--user U] [--tls] [-n N]`.
/// A password is never an argument.
pub fn argv(c: &Conn) -> Result<(String, Vec<String>), String> {
    check(c)?;
    let mut a: Vec<String> = vec![];
    let port = c.port.map(|p| p.to_string()).unwrap_or_default();
    match c.kind {
        Kind::Postgres => {
            push(&mut a, "-h", &c.host);
            push(&mut a, "-p", &port);
            push(&mut a, "-U", &c.user);
            push(&mut a, "-d", &c.database);
            return Ok(("psql".into(), a));
        }
        Kind::Mysql => {
            push(&mut a, "-h", &c.host);
            push(&mut a, "-P", &port);
            push(&mut a, "-u", &c.user);
            match c.tls {
                Tls::Require => a.push("--ssl-mode=REQUIRED".into()),
                Tls::Verify => a.push("--ssl-mode=VERIFY_IDENTITY".into()),
                Tls::Default => {}
            }
            push(&mut a, "-D", &c.database);
            return Ok(("mysql".into(), a));
        }
        Kind::Sqlite => {
            if c.readonly {
                a.push("-readonly".into());
            }
            // Absolute (check), so never read as an option.
            a.push(c.path.clone());
            return Ok(("sqlite3".into(), a));
        }
        Kind::Redis => {
            push(&mut a, "-h", &c.host);
            if let Some(p) = c.port.filter(|p| *p != 6379) {
                a.extend(["-p".into(), p.to_string()]);
            }
            push(&mut a, "--user", &c.user);
            // Story DT3: on or off. redis-cli verifies the server against the
            // system's certificates; no unverified mode is offered.
            if c.tls != Tls::Default {
                a.push("--tls".into());
            }
            // A number (check), so never read as an option.
            push(&mut a, "-n", &c.database);
            return Ok(("redis-cli".into(), a));
        }
        Kind::Ssh => {}
    }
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

/// Where connection passwords live (story DT2). The app uses `Keychain`;
/// tests use `Memory`, never the real keychain.
pub trait SecretStore: Send + Sync {
    /// `Ok(None)`: no entry.
    fn get(&self, id: &str) -> Result<Option<String>, String>;
    fn set(&self, id: &str, value: &str) -> Result<(), String>;
    /// No entry is `Ok`.
    fn delete(&self, id: &str) -> Result<(), String>;
}

/// The OS keychain, under `SERVICE`, with the connection's id as the account.
#[cfg_attr(test, allow(dead_code))]
pub struct Keychain;

#[cfg_attr(test, allow(dead_code))]
fn keychain_entry(id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, id).map_err(|e| e.to_string())
}

impl SecretStore for Keychain {
    fn get(&self, id: &str) -> Result<Option<String>, String> {
        match keychain_entry(id)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    fn set(&self, id: &str, value: &str) -> Result<(), String> {
        keychain_entry(id)?.set_password(value).map_err(|e| e.to_string())
    }
    fn delete(&self, id: &str) -> Result<(), String> {
        match keychain_entry(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// A store in memory, for tests.
#[cfg(test)]
#[derive(Default)]
pub struct Memory(pub std::sync::Mutex<std::collections::HashMap<String, String>>);

#[cfg(test)]
impl SecretStore for Memory {
    fn get(&self, id: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().get(id).cloned())
    }
    fn set(&self, id: &str, value: &str) -> Result<(), String> {
        self.0.lock().unwrap().insert(id.into(), value.into());
        Ok(())
    }
    fn delete(&self, id: &str) -> Result<(), String> {
        self.0.lock().unwrap().remove(id);
        Ok(())
    }
}

/// What a password change asks for. A blank field is `Keep`. No `Debug`, so
/// a value is never formatted.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Password {
    Keep,
    Set { value: String },
    Forget,
}

/// The variable a kind's program reads its password from; `None`: the kind
/// keeps no password.
fn password_var(kind: Kind) -> Option<&'static str> {
    match kind {
        Kind::Postgres => Some("PGPASSWORD"),
        Kind::Mysql => Some("MYSQL_PWD"),
        // Story DT3: redis-cli reads it; never -a, which ps shows.
        Kind::Redis => Some("REDISCLI_AUTH"),
        Kind::Ssh | Kind::Sqlite => None,
    }
}

/// A blank name: the host for SSH; the database, else the host, else the
/// program for PostgreSQL and MySQL; the file's name for SQLite; the host,
/// else Redis, for Redis (its database is only a number).
fn default_name(c: &Conn) -> String {
    let first = |values: &[&str]| values.iter().find(|v| !v.is_empty()).map(|v| v.to_string()).unwrap_or_default();
    match c.kind {
        Kind::Ssh => c.host.clone(),
        Kind::Postgres => first(&[&c.database, &c.host, "PostgreSQL"]),
        Kind::Mysql => first(&[&c.database, &c.host, "MySQL"]),
        Kind::Sqlite => Path::new(&c.path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        Kind::Redis => first(&[&c.host, "Redis"]),
    }
}

/// A new connection (no id) is added with a fresh id; a saved one is replaced
/// in place. Refused, with the file unchanged, when `check` fails.
///
/// Story DT2: the password store is changed first, then the file, which holds
/// only `hasPassword` (whatever the form sent). If the store fails, the file is
/// not changed and the error says so.
pub(crate) fn save_in(app_dir: &Path, store: &dyn SecretStore, conn: Conn, password: Password) -> Result<Conn, String> {
    let mut conn = conn;
    if conn.name.trim().is_empty() {
        conn.name = default_name(&conn);
    }
    check(&conn)?;
    let var = password_var(conn.kind);
    if let Password::Set { value } = &password {
        if var.is_none() {
            return Err("Password: only PostgreSQL, MySQL and Redis connections keep one.".into());
        }
        if value.is_empty() {
            return Err("Password: type one, or leave the field blank to keep the saved one.".into());
        }
        if value.contains('\0') {
            return Err("Password: can't hold a NUL character.".into());
        }
    }
    let _one_at_a_time = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut list = read_store(app_dir)?;
    let slot = if conn.id.is_empty() {
        conn.id = new_id()?;
        None
    } else if conn.id.starts_with(FROM_SSH_CONFIG) {
        return Err("This host is in ~/.ssh/config: change it there.".into());
    } else {
        let Some(i) = list.iter().position(|c| c.id == conn.id) else {
            return Err("This connection is no longer saved.".into());
        };
        Some(i)
    };
    let had = slot.is_some_and(|i| list[i].has_password);
    let keep = matches!(password, Password::Keep) && var.is_some();
    conn.has_password = match password {
        Password::Set { value } => {
            store.set(&conn.id, &value).map_err(|e| format!("Password: the keychain could not save it, so nothing was saved: {e}"))?;
            true
        }
        // Keep, for a kind with a password: as saved, never as the form says.
        _ if keep => had,
        // Forget, or a kind that keeps none: the saved one goes.
        _ => {
            if had {
                store.delete(&conn.id).map_err(|e| format!("Password: the keychain could not forget it, so nothing was saved: {e}"))?;
            }
            false
        }
    };
    match slot {
        None => list.push(conn.clone()),
        Some(i) => list[i] = conn.clone(),
    }
    if let Err(e) = write_store(app_dir, &list) {
        // A new entry the file will not name is taken out again.
        if conn.has_password && !had {
            let _ = store.delete(&conn.id);
        }
        return Err(e);
    }
    Ok(conn)
}

/// Story DT2: a saved password is removed from the store first; if the store
/// refuses, the connection stays and the error says so, so no password is
/// left behind unseen. One with no saved password never asks the store.
pub(crate) fn delete_in(app_dir: &Path, store: &dyn SecretStore, id: &str) -> Result<(), String> {
    if id.starts_with(FROM_SSH_CONFIG) {
        return Err("This host is in ~/.ssh/config: remove it there.".into());
    }
    let _one_at_a_time = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut list = read_store(app_dir)?;
    let Some(i) = list.iter().position(|c| c.id == id) else {
        return Ok(());
    };
    if list[i].has_password {
        store.delete(id).map_err(|e| {
            format!("The saved password for \"{}\" could not be removed from the keychain, so the connection was kept: {e}", list[i].name)
        })?;
    }
    list.remove(i);
    write_store(app_dir, &list)
}

/// The program, its arguments and the variables it adds: for PostgreSQL and
/// MySQL, `PGSSLMODE` and the password (story DT2); for Redis, the password
/// (story DT3).
pub(crate) type Launch = ((String, Vec<String>), Vec<(String, String)>);

/// Loads the connection again (a saved one from the store, a config host from
/// `~/.ssh/config`), checks it and builds the line the tab runs. Story DT2: then
/// its variables, and the password, read here and nowhere else, only for a
/// connection that passed the check and has one saved.
pub(crate) fn launch_in(places: &Places, store: &dyn SecretStore, id: &str) -> Result<Launch, String> {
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
    let line = through_login_shell(&places.shell, argv(&conn)?);
    let mut env = vec![];
    if conn.kind == Kind::Postgres {
        match conn.tls {
            Tls::Require => env.push(("PGSSLMODE".into(), "require".into())),
            Tls::Verify => env.push(("PGSSLMODE".into(), "verify-full".into())),
            Tls::Default => {}
        }
    }
    if let Some(var) = password_var(conn.kind).filter(|_| conn.has_password) {
        let value = store
            .get(&conn.id)
            .ok()
            .flatten()
            .ok_or_else(|| format!("The saved password for \"{}\" could not be read from the keychain.", conn.name))?;
        env.push((var.into(), value));
    }
    Ok((line, env))
}

/// A test build never reaches the keychain: without a managed `Memory`,
/// every call fails.
#[cfg(test)]
struct NoKeychainInTests;

#[cfg(test)]
impl SecretStore for NoKeychainInTests {
    fn get(&self, _: &str) -> Result<Option<String>, String> {
        Err("tests never reach the keychain".into())
    }
    fn set(&self, _: &str, _: &str) -> Result<(), String> {
        Err("tests never reach the keychain".into())
    }
    fn delete(&self, _: &str) -> Result<(), String> {
        Err("tests never reach the keychain".into())
    }
}

/// Runs `with` on the app's password store: the keychain. A test build uses
/// the `Memory` the test manages instead, and never the keychain.
fn with_store<R: Runtime, T>(app: &AppHandle<R>, with: impl FnOnce(&dyn SecretStore) -> T) -> T {
    #[cfg(test)]
    return match app.try_state::<Memory>() {
        Some(memory) => with(memory.inner()),
        None => with(&NoKeychainInTests),
    };
    #[cfg(not(test))]
    {
        let _ = app;
        with(&Keychain)
    }
}

/// What `create_pty` runs for a connection: `((program, args), env)`.
pub fn launch<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<Launch, String> {
    let places = places(app)?;
    with_store(app, |store| launch_in(&places, store, id))
}

/// `devtools_save`'s body, for any runtime.
pub(crate) fn save<R: Runtime>(app: &AppHandle<R>, conn: Conn, password: Password) -> Result<Conn, String> {
    let dir = places(app)?.app_dir;
    with_store(app, |store| save_in(&dir, store, conn, password))
}

/// `devtools_delete`'s body, for any runtime.
pub(crate) fn delete<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<(), String> {
    let dir = places(app)?.app_dir;
    with_store(app, |store| delete_in(&dir, store, id))
}

#[tauri::command(async)]
pub fn devtools_list(app: AppHandle) -> Result<Vec<Conn>, String> {
    let p = places(&app)?;
    Ok(list_in(&p.app_dir, &p.home))
}

#[tauri::command(async)]
pub fn devtools_save(app: AppHandle, conn: Conn, password: Password) -> Result<Conn, String> {
    save(&app, conn, password)
}

#[tauri::command(async)]
pub fn devtools_delete(app: AppHandle, id: String) -> Result<(), String> {
    delete(&app, &id)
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
        let path = dir.join(name);
        write_script(&path, &format!("#!/bin/sh\n{body}\n"));
        path
    }

    /// Puts an executable script at `path` without this process ever holding it open for
    /// writing: tests run in parallel, another test's fork would inherit that open file until it
    /// execs, and Linux then refuses to run the script ("Text file busy", ETXTBSY). TF2.
    #[cfg(unix)]
    pub(crate) fn write_script(path: &Path, text: &str) {
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, text).unwrap();
        let ok = std::process::Command::new("install").args(["-m", "755"]).arg(&tmp).arg(path).status().unwrap();
        assert!(ok.success(), "install {}", path.display());
        let _ = std::fs::remove_file(&tmp);
    }

    /// TF2: a script written by `write_script` runs every time, even while other threads keep
    /// starting processes (each of their forks would inherit a script this process held open).
    /// The race is Linux's (CI's runner): there, writing the script in this process failed 13 to 23
    /// of 300 runs. On macOS each new script's first run takes about 0.2 s, so 5 runs check it there.
    #[cfg(unix)]
    #[test]
    fn tf2_scripts_run_while_others_fork() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let dir = scratch("tf2-busy");
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let forkers: Vec<_> = (0..4)
            .map(|_| {
                let stop = stop.clone();
                std::thread::spawn(move || {
                    while !stop.load(Ordering::Relaxed) {
                        let _ = std::process::Command::new("true").status();
                    }
                })
            })
            .collect();
        let runs = if cfg!(target_os = "linux") { 300 } else { 5 };
        let mut failed = Vec::new();
        for i in 0..runs {
            let path = dir.join(format!("s{i}"));
            write_script(&path, "#!/bin/sh\nexit 0\n");
            match std::process::Command::new(&path).status() {
                Ok(s) if s.success() => {}
                other => failed.push(format!("{i}: {other:?}")),
            }
        }
        stop.store(true, Ordering::Relaxed);
        for f in forkers {
            f.join().unwrap();
        }
        let _ = std::fs::remove_dir_all(&dir);
        assert!(failed.is_empty(), "{} of {runs} scripts did not run: {failed:?}", failed.len());
    }

    fn strings(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    pub(crate) fn ssh(host: &str) -> Conn {
        Conn { name: host.into(), kind: Kind::Ssh, host: host.into(), ..Conn::default() }
    }

    /// Saves with no password change, in a store of its own: DT1's save.
    pub(crate) fn save_keep(dir: &Path, conn: Conn) -> Result<Conn, String> {
        save_in(dir, &Memory::default(), conn, Password::Keep)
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
        let saved = save_keep(&dir, ssh("web1")).unwrap();
        let before = std::fs::read(dir.join(STORE)).unwrap();
        for (conn, field) in bad_ones() {
            let named = |err: String| assert!(err.starts_with(&format!("{field}:")), "{conn:?} gave {err:?}");
            named(check(&conn).unwrap_err());
            named(argv(&conn).unwrap_err());
            named(save_keep(&dir, conn.clone()).unwrap_err());
            // Nor can a saved one be edited into it.
            named(save_keep(&dir, Conn { id: saved.id.clone(), ..conn.clone() }).unwrap_err());
            assert_eq!(std::fs::read(dir.join(STORE)).unwrap(), before, "{conn:?} changed the file");
        }
        // Edited by hand: launch refuses each one too, and starts nothing.
        let by_hand: Vec<Conn> =
            bad_ones().into_iter().enumerate().map(|(i, (c, _))| Conn { id: format!("c-{i:016x}"), ..c }).collect();
        std::fs::write(dir.join(STORE), serde_json::to_vec(&by_hand).unwrap()).unwrap();
        let places = places_at(&dir, &dir);
        for (conn, (_, field)) in by_hand.iter().zip(bad_ones()) {
            let err = launch_in(&places, &Memory::default(), &conn.id).unwrap_err();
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
        let a = save_keep(&dir, full()).unwrap();
        assert!(a.id.len() == 18 && a.id.starts_with("c-") && a.id[2..].chars().all(|c| c.is_ascii_hexdigit()), "{}", a.id);
        assert_eq!(Conn { id: String::new(), ..a.clone() }, full());
        let b = save_keep(&dir, Conn { name: String::new(), user: "dba".into(), ..ssh("db1") }).unwrap();
        assert_ne!(a.id, b.id);
        assert_eq!(b.name, "db1", "a blank name is the host");
        assert_eq!(list_in(&dir, &home), vec![a.clone(), b.clone()]);
        // The file is the list of records, camelCase.
        let on_disk: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(on_disk[0]["kind"], "Ssh");
        assert_eq!(on_disk[0]["forwards"][1], "6379:cache:6379");
        // An edit replaces the record in place; an unknown id is refused.
        let a2 = save_keep(&dir, Conn { name: "Web one".into(), ..a.clone() }).unwrap();
        assert_eq!(list_in(&dir, &home), vec![a2.clone(), b.clone()]);
        assert!(save_keep(&dir, Conn { id: "c-0000000000000000".into(), ..ssh("x") }).is_err());
        assert_eq!(list_in(&dir, &home), vec![a2.clone(), b.clone()]);
        delete_in(&dir, &Memory::default(), &a.id).unwrap();
        assert_eq!(list_in(&dir, &home), vec![b.clone()]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{MetadataExt, PermissionsExt};
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
            let inode = std::fs::metadata(&path).unwrap().ino();
            save_keep(&dir, ssh("cache1")).unwrap();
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
        let err = save_keep(&dir, ssh("web2")).unwrap_err();
        assert!(err.contains(&named), "{err}");
        let err = delete_in(&dir, &Memory::default(), &b.id).unwrap_err();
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
        let (program, env) = launch_in(&places, &Memory::default(), "ssh-config:web1").unwrap();
        assert_eq!(program, through_login_shell("/bin/sh", ("ssh".into(), strings(&["--", "web1"]))));
        assert_eq!(env, vec![]);
        for gone in ["ssh-config:web3", "ssh-config:*.prod", "ssh-config:included1", "ssh-config:-oProxyCommand=x", "ssh-config:"] {
            assert!(launch_in(&places, &Memory::default(), gone).is_err(), "{gone}");
        }

        // Saved ones come first; a config host is neither saved over nor deleted.
        let saved = save_keep(&app_dir, ssh("db1")).unwrap();
        assert_eq!(list_in(&app_dir, &home), [vec![saved], hosts].concat());
        assert!(save_keep(&app_dir, Conn { id: "ssh-config:web1".into(), ..ssh("web1") }).is_err());
        assert!(delete_in(&app_dir, &Memory::default(), "ssh-config:web1").is_err());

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
        let before = save_keep(&dir, ssh("web1")).map(|_| std::fs::read(dir.join(STORE)).unwrap()).unwrap();
        let bad = ["ops@-Fx", "ops@[-R0:localhost:22]", "-Fx", "a@b@-Fx"];
        for jump in bad {
            let conn = Conn { jump: jump.into(), ..ssh("web1") };
            for err in [check(&conn).unwrap_err(), save_keep(&dir, conn.clone()).unwrap_err()] {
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
            let err = launch_in(&places, &Memory::default(), &conn.id).unwrap_err();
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

    // Story DT2: PostgreSQL, MySQL and SQLite, and their passwords. Every test
    // uses `Memory` (or `Refusing`) and a temp folder, never the keychain or
    // real app data. No failure message prints an environment.

    /// Passwords the tests save. No file may hold them.
    const PW: &str = "pw-DT2-q7x";
    const PW_MY: &str = "pw-DT2-mysql-k3";
    /// What `Refusing` says.
    const REFUSED: &str = "the keychain is locked (test)";
    /// The test vault every test sets: the cache is one per process.
    const PROBE: (&str, &str) = ("ADE_DT1_VAULT_PROBE", "vault-secret-dt1");

    /// A store that refuses every call, as a locked keychain does.
    struct Refusing;
    impl SecretStore for Refusing {
        fn get(&self, _: &str) -> Result<Option<String>, String> {
            Err(REFUSED.into())
        }
        fn set(&self, _: &str, _: &str) -> Result<(), String> {
            Err(REFUSED.into())
        }
        fn delete(&self, _: &str) -> Result<(), String> {
            Err(REFUSED.into())
        }
    }

    fn pg() -> Conn {
        Conn {
            name: "orders".into(),
            kind: Kind::Postgres,
            host: "db.local".into(),
            port: Some(5433),
            user: "app".into(),
            database: "orders".into(),
            ..Conn::default()
        }
    }

    fn my() -> Conn {
        Conn { kind: Kind::Mysql, port: Some(3307), ..pg() }
    }

    fn sqlite(path: &Path) -> Conn {
        Conn { name: "app".into(), kind: Kind::Sqlite, path: path.to_string_lossy().into_owned(), ..Conn::default() }
    }

    fn set(value: &str) -> Password {
        Password::Set { value: value.into() }
    }

    fn stored(store: &Memory, id: &str) -> Option<String> {
        store.0.lock().unwrap().get(id).cloned()
    }

    fn var<'a>(env: &'a [(String, String)], name: &str) -> Option<&'a str> {
        env.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }

    /// Whether any file in `dir` holds `secret`.
    fn any_file_holds(dir: &Path, secret: &str) -> bool {
        std::fs::read_dir(dir).unwrap().any(|e| {
            let bytes = std::fs::read(e.unwrap().path()).unwrap_or_default();
            bytes.windows(secret.len()).any(|w| w == secret.as_bytes())
        })
    }

    /// The code above the tests, for checks on the source.
    /// A Windows checkout has CRLF line ends; the checks read LF.
    fn code() -> String {
        let source = include_str!("devtools.rs").replace("\r\n", "\n");
        let end = source.find(concat!("#[cfg(test)]\npub(crate) mod ", "tests {")).unwrap();
        source[..end].to_string()
    }

    /// A mock app whose connections and vault index are in `dir`, with a
    /// `Memory` store; the index lists `names`.
    fn app_in(dir: &Path, names: &[&str]) -> tauri::App<tauri::test::MockRuntime> {
        use tauri::Manager;
        crate::vault::set_cache_for_test([(PROBE.0.to_string(), PROBE.1.to_string())].into());
        let app = tauri::test::mock_builder().build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        app.manage(Places { app_dir: dir.into(), home: dir.into(), shell: "/bin/sh".into() });
        app.manage(Memory::default());
        let index = dir.join("vault-index.json");
        let metas: Vec<crate::vault::SecretMeta> =
            names.iter().map(|n| crate::vault::SecretMeta { name: n.to_string(), note: String::new(), updated_at: 1 }).collect();
        std::fs::write(&index, serde_json::to_vec(&metas).unwrap()).unwrap();
        app.manage(crate::vault::IndexForTest(index));
        app
    }

    #[test]
    fn dt2_postgres_argv() {
        assert_eq!(line(&argv(&pg()).unwrap()), "psql -h db.local -p 5433 -U app -d orders");
        // Empty fields add no flag.
        let bare = Conn { name: "local".into(), kind: Kind::Postgres, ..Conn::default() };
        assert_eq!(line(&argv(&bare).unwrap()), "psql");
        assert_eq!(line(&argv(&Conn { database: "orders".into(), ..bare.clone() }).unwrap()), "psql -d orders");
        assert_eq!(line(&argv(&Conn { user: "app".into(), port: Some(5432), ..bare.clone() }).unwrap()), "psql -p 5432 -U app");
        // TLS is PGSSLMODE, never a flag.
        let dir = scratch("dt2-pg");
        let places = places_at(&dir, &dir);
        let store = Memory::default();
        for (tls, mode) in [(Tls::Default, None), (Tls::Require, Some("require")), (Tls::Verify, Some("verify-full"))] {
            assert_eq!(argv(&Conn { tls, ..pg() }).unwrap(), argv(&pg()).unwrap(), "{tls:?} adds no flag");
            let saved = save_in(&dir, &store, Conn { tls, ..pg() }, Password::Keep).unwrap();
            let (program, env) = launch_in(&places, &store, &saved.id).unwrap();
            assert_eq!(program, through_login_shell("/bin/sh", argv(&pg()).unwrap()));
            assert_eq!(var(&env, "PGSSLMODE"), mode, "{tls:?}");
            assert_eq!(env.len(), usize::from(mode.is_some()), "{tls:?} adds nothing else");
        }
    }

    #[test]
    fn dt2_mysql_argv() {
        let full = Conn { tls: Tls::Require, ..my() };
        assert_eq!(line(&argv(&full).unwrap()), "mysql -h db.local -P 3307 -u app --ssl-mode=REQUIRED -D orders");
        let verify = Conn { tls: Tls::Verify, ..my() };
        assert_eq!(line(&argv(&verify).unwrap()), "mysql -h db.local -P 3307 -u app --ssl-mode=VERIFY_IDENTITY -D orders");
        assert_eq!(line(&argv(&my()).unwrap()), "mysql -h db.local -P 3307 -u app -D orders", "Default adds no TLS flag");
        let bare = Conn { name: "local".into(), kind: Kind::Mysql, ..Conn::default() };
        assert_eq!(line(&argv(&bare).unwrap()), "mysql");
        // MySQL's TLS is the flag alone: no PGSSLMODE.
        let dir = scratch("dt2-mysql");
        let store = Memory::default();
        let saved = save_in(&dir, &store, verify.clone(), Password::Keep).unwrap();
        let (program, env) = launch_in(&places_at(&dir, &dir), &store, &saved.id).unwrap();
        assert_eq!(program, through_login_shell("/bin/sh", argv(&verify).unwrap()));
        assert_eq!(env, vec![]);
    }

    #[test]
    fn dt2_sqlite_argv() {
        let dir = scratch("dt2-sqlite");
        let db = dir.join("app.db");
        std::fs::write(&db, b"").unwrap();
        let shown = db.to_string_lossy().into_owned();
        // The story's /data/app.db, in a temp folder: the file must exist.
        assert_eq!(argv(&Conn { readonly: true, ..sqlite(&db) }).unwrap(), ("sqlite3".to_string(), strings(&["-readonly", &shown])));
        assert_eq!(argv(&sqlite(&db)).unwrap(), ("sqlite3".to_string(), strings(&[&shown])));
        // A relative path is refused.
        for relative in ["app.db", "./app.db", "data/app.db", "-readonly", "~/app.db"] {
            let err = argv(&sqlite(Path::new(relative))).unwrap_err();
            assert!(err.starts_with("Database file:"), "{relative} gave {err:?}");
        }
        // A missing file, or a folder, is refused, and the message names the path.
        let missing = dir.join("missing.db");
        for not_a_file in [&missing, &dir] {
            let err = argv(&sqlite(not_a_file)).unwrap_err();
            assert!(err.starts_with("Database file:") && err.contains(&*not_a_file.to_string_lossy()), "{err:?}");
        }
        let store = Memory::default();
        let err = save_in(&dir, &store, sqlite(&missing), Password::Keep).unwrap_err();
        assert!(err.contains(&*missing.to_string_lossy()), "{err:?}");
        // Saved, a blank name is the file's; launch runs sqlite3 with no variable.
        let saved = save_in(&dir, &store, Conn { name: String::new(), readonly: true, ..sqlite(&db) }, Password::Keep).unwrap();
        assert_eq!(saved.name, "app.db");
        let places = places_at(&dir, &dir);
        let (program, env) = launch_in(&places, &store, &saved.id).unwrap();
        assert_eq!(program, through_login_shell("/bin/sh", ("sqlite3".into(), strings(&["-readonly", &shown]))));
        assert_eq!(env, vec![]);
        // Once the file is gone, launch refuses it, and makes no new, empty one.
        std::fs::remove_file(&db).unwrap();
        let err = launch_in(&places, &store, &saved.id).unwrap_err();
        assert!(err.starts_with("Database file:") && err.contains(&shown), "{err:?}");
        assert!(!db.exists());
    }

    /// Each refused database connection and the field its error names. `dir`
    /// gets a file whose name holds a newline, so only that rule refuses it.
    fn dt2_bad_ones(dir: &Path) -> Vec<(Conn, &'static str)> {
        let mut bad = vec![];
        for database in ["-c", "host=evil", "postgresql://x", "a b", "orders;x", "or\nders", "-"] {
            bad.push((Conn { database: database.into(), ..pg() }, "Database"));
            bad.push((Conn { database: database.into(), ..my() }, "Database"));
        }
        bad.push((Conn { user: "-o".into(), ..pg() }, "User"));
        bad.push((Conn { user: "-o".into(), ..my() }, "User"));
        bad.push((Conn { host: "-h".into(), ..pg() }, "Host"));
        let newline = dir.join("app\n.db");
        #[cfg(unix)]
        std::fs::write(&newline, b"").unwrap();
        bad.push((sqlite(&newline), "Database file"));
        bad
    }

    #[test]
    fn dt2_nothing_is_an_option() {
        let dir = scratch("dt2-option");
        let store = Memory::default();
        let saved = save_in(&dir, &store, pg(), set(PW)).unwrap();
        let before = std::fs::read(dir.join(STORE)).unwrap();
        for (conn, field) in dt2_bad_ones(&dir) {
            let named = |err: String| assert!(err.starts_with(&format!("{field}:")), "{conn:?} gave {err:?}");
            named(check(&conn).unwrap_err());
            named(argv(&conn).unwrap_err());
            named(save_in(&dir, &store, conn.clone(), Password::Keep).unwrap_err());
            // Nor can a saved one be edited into it, and its password stays.
            named(save_in(&dir, &store, Conn { id: saved.id.clone(), ..conn.clone() }, set("other")).unwrap_err());
            assert_eq!(std::fs::read(dir.join(STORE)).unwrap(), before, "{conn:?} changed the file");
            assert_eq!(stored(&store, &saved.id).as_deref(), Some(PW), "{conn:?} changed the store");
        }
        // Edited by hand: launch refuses each one too, before it reads a password.
        let by_hand: Vec<Conn> = dt2_bad_ones(&dir)
            .into_iter()
            .enumerate()
            .map(|(i, (c, _))| Conn { id: format!("c-{i:016x}"), has_password: true, ..c })
            .collect();
        std::fs::write(dir.join(STORE), serde_json::to_vec(&by_hand).unwrap()).unwrap();
        let places = places_at(&dir, &dir);
        for (conn, (_, field)) in by_hand.iter().zip(dt2_bad_ones(&dir)) {
            let err = launch_in(&places, &Refusing, &conn.id).unwrap_err();
            assert!(err.starts_with(&format!("{field}:")), "{conn:?} gave {err:?}");
        }
        // What is allowed.
        for ok in [Conn { database: "orders_2024.v1$x-y".into(), ..pg() }, Conn { database: "app".into(), user: "root".into(), ..my() }] {
            assert_eq!(check(&ok), Ok(()), "{ok:?}");
        }
    }

    #[test]
    fn dt2_password_in_keychain_only() {
        let dir = scratch("dt2-keychain");
        let file = || std::fs::read(dir.join(STORE)).unwrap();
        let flag = || serde_json::from_slice::<serde_json::Value>(&file()).unwrap()[0]["hasPassword"].clone();
        let store = Memory::default();
        // Set: the value is in the store under the connection's id; the file has only the flag.
        let a = save_in(&dir, &store, pg(), set(PW)).unwrap();
        assert!(a.has_password);
        assert_eq!(stored(&store, &a.id).as_deref(), Some(PW));
        assert_eq!(store.0.lock().unwrap().len(), 1);
        assert_eq!(flag(), true);
        assert!(!any_file_holds(&dir, PW), "no file holds the password");
        // Keep: the store as it was, and the flag, whatever the form sent.
        let before = store.0.lock().unwrap().clone();
        let b = save_in(&dir, &store, Conn { name: "orders two".into(), has_password: false, ..a.clone() }, Password::Keep).unwrap();
        assert!(b.has_password);
        assert_eq!(flag(), true);
        assert_eq!(*store.0.lock().unwrap(), before);
        // A new connection can't claim a password it doesn't have.
        let c = save_in(&dir, &store, Conn { has_password: true, ..my() }, Password::Keep).unwrap();
        assert!(!c.has_password);
        assert_eq!(stored(&store, &c.id), None);
        // Forget: the entry goes, and the flag.
        let d = save_in(&dir, &store, b.clone(), Password::Forget).unwrap();
        assert!(!d.has_password);
        assert_eq!(stored(&store, &a.id), None);
        assert_eq!(flag(), false);
        // A failing store leaves the file unchanged, and returns its error.
        let a = save_in(&dir, &store, d, set(PW)).unwrap();
        let before = file();
        for (conn, password, typed) in [(a.clone(), set("new-pw"), "new-pw"), (a.clone(), Password::Forget, PW), (pg(), set(PW), PW)] {
            let err = save_in(&dir, &Refusing, conn, password).unwrap_err();
            // Review M2: the error never repeats the password (checked before it is shown).
            assert!(!err.contains(typed), "the error holds the typed password");
            assert!(err.starts_with("Password:") && err.contains(REFUSED), "{err:?}");
            assert_eq!(file(), before, "the file is unchanged");
        }
        assert_eq!(stored(&store, &a.id).as_deref(), Some(PW));
        // Only PostgreSQL and MySQL keep a password, and a blank one is not set.
        let db = dir.join("app.db");
        std::fs::write(&db, b"").unwrap();
        // Review M4: nor one holding a NUL, which no environment can carry.
        for (conn, password) in [(ssh("web1"), set(PW)), (sqlite(&db), set(PW)), (pg(), set("")), (pg(), set("a\0b"))] {
            let err = save_in(&dir, &store, conn, password).unwrap_err();
            assert!(err.starts_with("Password:") && !err.contains(PW), "a Password: error");
            assert_eq!(file(), before);
        }
        // Edited into a kind with no password, it forgets the saved one.
        let e = save_in(&dir, &store, Conn { kind: Kind::Ssh, database: String::new(), ..a.clone() }, Password::Keep).unwrap();
        assert!(!e.has_password);
        assert_eq!(stored(&store, &a.id), None);
        assert!(!any_file_holds(&dir, PW));
    }

    /// Review M3: when the file can't be written after a new password was set,
    /// the new keychain entry is taken out again, so no password is left that
    /// no saved connection names.
    #[cfg(unix)]
    #[test]
    fn dt2_failed_write_takes_a_new_password_out() {
        use std::os::unix::fs::PermissionsExt;
        /// Gives the folder its mode back, even when an assert fails.
        struct Restore<'a>(&'a Path);
        impl Drop for Restore<'_> {
            fn drop(&mut self) {
                let _ = std::fs::set_permissions(self.0, std::fs::Permissions::from_mode(0o700));
            }
        }
        let dir = scratch("dt2-failed-write");
        let store = Memory::default();
        let saved = save_in(&dir, &store, pg(), Password::Keep).unwrap();
        assert!(!saved.has_password);
        let before = std::fs::read(dir.join(STORE)).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
        let _restore = Restore(&dir);
        let result = save_in(&dir, &store, saved.clone(), set(PW));
        if result.is_ok() {
            // Root writes through 0o500, so there is nothing to see here.
            println!("dt2_failed_write_takes_a_new_password_out: skipped, the folder stayed writable (root?)");
            return;
        }
        let err = result.unwrap_err();
        assert!(err.contains("could not be written") && !err.contains(PW), "the write's error");
        assert_eq!(stored(&store, &saved.id), None, "the new entry is taken out again");
        assert_eq!(std::fs::read(dir.join(STORE)).unwrap(), before, "the file is unchanged");
    }

    #[test]
    fn dt2_password_only_to_its_program() {
        let dir = scratch("dt2-only");
        let store = Memory::default();
        let pg = save_in(&dir, &store, pg(), set(PW)).unwrap();
        let my = save_in(&dir, &store, my(), set(PW_MY)).unwrap();
        let places = places_at(&dir, &dir);
        let launched = |id: &str| launch_in(&places, &store, id).unwrap();
        let (pg_line, pg_env) = launched(&pg.id);
        assert_eq!(pg_env, vec![("PGPASSWORD".to_string(), PW.to_string())]);
        let (my_line, my_env) = launched(&my.id);
        assert_eq!(my_env, vec![("MYSQL_PWD".to_string(), PW_MY.to_string())]);
        for (program, args) in [&pg_line, &my_line] {
            let holds = |a: &String| a.contains(PW) || a.contains(PW_MY);
            assert!(!holds(program) && !args.iter().any(holds), "a password is never an argument");
        }
        // SSH and SQLite get none, even with the flag in the file and a value in the store.
        let db = dir.join("app.db");
        std::fs::write(&db, b"").unwrap();
        let others = [
            Conn { id: "c-00000000000000e1".into(), has_password: true, ..ssh("web1") },
            Conn { id: "c-00000000000000e2".into(), has_password: true, ..sqlite(&db) },
        ];
        let mut list = read_store(&dir).unwrap();
        for c in &others {
            store.set(&c.id, PW).unwrap();
            list.push(c.clone());
        }
        write_store(&dir, &list).unwrap();
        for c in &others {
            assert_eq!(launched(&c.id).1, vec![], "{:?} gets no password", c.kind);
        }

        // Run for real: /bin/sh and a fake psql that prints its arguments, then its environment.
        #[cfg(unix)]
        {
            let bin = scratch("dt2-only-bin");
            fake_program(&bin, "psql", r#"for a in "$@"; do printf 'arg:%s\n' "$a"; done; echo -- env --; /usr/bin/env"#);
            let ((_, wrapped), env) = launched(&pg.id);
            assert_eq!(wrapped[0], "-l");
            let out = std::process::Command::new("/bin/sh")
                .args(&wrapped[1..])
                .env_clear()
                .env("PATH", &bin)
                .env("HOME", &bin)
                .envs(env)
                .output()
                .unwrap();
            assert_eq!(out.status.code(), Some(0), "the fake psql ran");
            let text = String::from_utf8(out.stdout).unwrap();
            let Some((args, environment)) = text.split_once("-- env --\n") else { panic!("the fake psql printed no environment") };
            assert!(args.contains("arg:-U\narg:app\n"), "the fake psql got its arguments");
            assert!(!args.contains(PW), "the password is in no argument");
            assert!(environment.lines().any(|l| l == format!("PGPASSWORD={PW}")), "the password is in psql's environment");
        }

        // In a PTY, as the app starts one. The connection goes through
        // pty_request: the vault index names PGPASSWORD and MYSQL_PWD, so both
        // are unset, and the password must still reach psql. A plain terminal
        // next to it, with the test's vault, never has the connection's password.
        #[cfg(unix)]
        {
            use crate::pty::{create_pty_core, pty_request, NewPty, PtyManager};
            use crate::ptysink::testing::{wait_for, Window};
            let dir = scratch("dt2-only-pty");
            let app = app_in(&dir, &[PROBE.0, "PGPASSWORD", "MYSQL_PWD"]);
            let saved = save(app.handle(), self::pg(), set(PW)).unwrap();
            let started = |new: NewPty| {
                let manager = PtyManager::new();
                let agent = crate::agent_status::AgentStatus::start(Err("helper missing".into()));
                let window = Window::new();
                create_pty_core(&manager, &agent, new, window.out()).unwrap();
                wait_for("the terminal to exit", || window.exited());
                window.text()
            };
            let probe = r#"printf '<%s|%s>\n' "${PGPASSWORD-unset}" "${MYSQL_PWD-unset}""#;
            // A fake psql, by absolute path and not under -l, so the real one never runs.
            let fake = fake_program(&dir, "psql", probe);
            let mut new = pty_request(app.handle(), Some(saved.id.clone()), 24, 200, None, None, "main").unwrap();
            assert!(new.unset.contains(&"PGPASSWORD".to_string()), "the vault index names PGPASSWORD");
            let (program, mut args) = new.shell.clone();
            assert_eq!((program.as_str(), args.remove(0).as_str()), ("/bin/sh", "-l"));
            assert_eq!(args[2], "psql");
            args[2] = fake.to_string_lossy().into_owned();
            new.shell = (program, args);
            assert!(started(new).contains(&format!("<{PW}|unset>")), "the connection's psql has its password, and only it");
            let mut plain = pty_request(app.handle(), None, 24, 200, None, None, "main").unwrap();
            assert!(plain.vault.contains(&(PROBE.0.into(), PROBE.1.into())), "the test's vault");
            plain.shell = ("/bin/sh".into(), vec!["-c".into(), probe.into()]);
            // Review finding 2: the developer's own shell may have a PGPASSWORD,
            // which a plain terminal inherits. Only the connection's must not be there.
            let plain = started(plain);
            assert!(plain.contains('<') && plain.contains('|'), "the plain terminal's probe ran");
            assert!(!plain.contains(PW), "a plain terminal never has the connection's password");
        }
    }

    #[test]
    fn dt2_unreadable_password_says_so() {
        let dir = scratch("dt2-unreadable");
        let places = places_at(&dir, &dir);
        // Saved with a password, in a store that is gone; and one that refuses.
        let saved = save_in(&dir, &Memory::default(), pg(), set(PW)).unwrap();
        let said = "The saved password for \"orders\" could not be read from the keychain.";
        assert_eq!(launch_in(&places, &Memory::default(), &saved.id).unwrap_err(), said);
        assert_eq!(launch_in(&places, &Refusing, &saved.id).unwrap_err(), said);
        let mysql = save_in(&dir, &Memory::default(), Conn { name: "shop".into(), ..my() }, set(PW_MY)).unwrap();
        let said = "The saved password for \"shop\" could not be read from the keychain.";
        assert_eq!(launch_in(&places, &Memory::default(), &mysql.id).unwrap_err(), said);
        // With no saved password it starts, with no password variable, and the store is not read.
        let none = save_in(&dir, &Memory::default(), Conn { name: "no password".into(), ..pg() }, Password::Keep).unwrap();
        assert!(!none.has_password);
        let (program, env) = launch_in(&places, &Refusing, &none.id).unwrap();
        assert_eq!(program, through_login_shell("/bin/sh", argv(&pg()).unwrap()));
        assert_eq!(env, vec![]);
    }

    #[test]
    fn dt2_password_never_returned() {
        let dir = scratch("dt2-never");
        let store = Memory::default();
        let db = dir.join("app.db");
        std::fs::write(&db, b"").unwrap();
        let mut returned = vec![
            save_in(&dir, &store, pg(), set(PW)).unwrap(),
            save_in(&dir, &store, my(), set(PW_MY)).unwrap(),
        ];
        returned.push(save_in(&dir, &store, ssh("web1"), Password::Keep).unwrap());
        returned.push(save_in(&dir, &store, sqlite(&db), Password::Keep).unwrap());
        let listed = serde_json::to_value(list_in(&dir, &dir)).unwrap();
        for json in [listed.clone(), serde_json::to_value(&returned).unwrap()] {
            let text = json.to_string();
            assert!(!text.contains(PW) && !text.contains(PW_MY), "no stored value");
            for conn in json.as_array().unwrap() {
                let keys: Vec<&String> = conn.as_object().unwrap().keys().filter(|k| k.to_lowercase().contains("password")).collect();
                assert_eq!(keys, ["hasPassword"]);
            }
        }
        assert_eq!(listed.as_array().unwrap().len(), 4);
        // The app's commands: devtools has list, save and delete, and none returns a password.
        let lib = include_str!("lib.rs");
        let start = lib.find("generate_handler![").expect("the handler list");
        let handlers = &lib[start..start + lib[start..].find("])").expect("its end")];
        let devtools: Vec<&str> =
            handlers.lines().map(|l| l.trim().trim_end_matches(',')).filter(|l| l.starts_with("devtools::")).collect();
        assert_eq!(devtools, ["devtools::devtools_list", "devtools::devtools_save", "devtools::devtools_delete"]);
        assert!(!handlers.to_lowercase().contains("password"), "no command is named for a password");
        // A password is read in one place: launch, for the program's environment.
        let code = code();
        let launch = &code[code.find("pub(crate) fn launch_in(").unwrap()..];
        let launch = &launch[..launch.find("\n}\n").unwrap()];
        let squeezed = |text: &str| text.split_whitespace().collect::<String>();
        assert_eq!(squeezed(&code).matches("store.get(").count(), 1);
        assert!(squeezed(launch).contains("store.get("));
    }

    #[test]
    fn dt2_delete_and_vault_apart() {
        let dir = scratch("dt2-delete");
        let store = Memory::default();
        let a = save_in(&dir, &store, pg(), set(PW)).unwrap();
        // A store that refuses keeps the connection, and says so.
        let err = delete_in(&dir, &Refusing, &a.id).unwrap_err();
        assert!(err.contains(REFUSED) && err.contains("\"orders\""), "{err:?}");
        assert_eq!(read_store(&dir).unwrap(), vec![a.clone()]);
        assert_eq!(stored(&store, &a.id).as_deref(), Some(PW));
        // Delete removes the store entry, then the connection.
        delete_in(&dir, &store, &a.id).unwrap();
        assert_eq!(stored(&store, &a.id), None);
        assert_eq!(read_store(&dir).unwrap(), vec![]);
        // One with no saved password never asks the store.
        let b = save_in(&dir, &store, ssh("web1"), Password::Keep).unwrap();
        delete_in(&dir, &Refusing, &b.id).unwrap();
        assert_eq!(read_store(&dir).unwrap(), vec![]);

        // Through the app's commands: the vault's index and values do not change.
        use tauri::Manager;
        let app = app_in(&dir, &[PROBE.0]);
        let index = || std::fs::read(dir.join("vault-index.json")).unwrap();
        let (index_before, vault_before) = (index(), crate::vault::env_for_terminals(app.handle()));
        let saved = save(app.handle(), pg(), set(PW)).unwrap();
        assert_eq!(stored(&app.state::<Memory>(), &saved.id).as_deref(), Some(PW), "in the connection store");
        let vault_after = crate::vault::env_for_terminals(app.handle());
        assert_eq!(index(), index_before, "vault-index.json is unchanged");
        assert!(vault_after == vault_before && !vault_after.values().any(|v| v == PW), "the vault's values are unchanged");
        assert!(!any_file_holds(&dir, PW));
        delete(app.handle(), &saved.id).unwrap();
        assert_eq!(stored(&app.state::<Memory>(), &saved.id), None);
        assert_eq!(index(), index_before);

        // The service is its own, not the vault's.
        assert_eq!(SERVICE, "com.betterterminal.devtools");
        let vault = include_str!("vault.rs");
        assert!(vault.contains(concat!("const SERVICE: &str = \"com.betterterminal", ".vault\";")));
        assert!(!vault.contains(SERVICE));
        assert_eq!(code().matches("keyring::Entry::new(").count(), 1);
        assert!(code().contains("keyring::Entry::new(SERVICE, id)"));
    }

    // Story DT3: Redis, through redis-cli, its password in REDISCLI_AUTH and
    // never `-a`. Every test uses `Memory` (or `Refusing`) and a temp folder;
    // a fake redis-cli, never the real one. No failure message prints an environment.

    /// The Redis password the tests save. No file or argument may hold it.
    const PW_REDIS: &str = "pw-DT3-redis-v9";

    fn redis() -> Conn {
        Conn {
            name: "cache".into(),
            kind: Kind::Redis,
            host: "cache.local".into(),
            port: Some(6380),
            user: "app".into(),
            tls: Tls::Verify,
            database: "2".into(),
            ..Conn::default()
        }
    }

    #[test]
    fn dt3_redis_argv() {
        assert_eq!(line(&argv(&redis()).unwrap()), "redis-cli -h cache.local -p 6380 --user app --tls -n 2");
        // Port 6379, an empty user and an empty database add nothing; TLS off adds no flag.
        let bare = Conn { port: Some(6379), user: String::new(), database: String::new(), tls: Tls::Default, ..redis() };
        assert_eq!(line(&argv(&bare).unwrap()), "redis-cli -h cache.local");
        assert_eq!(line(&argv(&Conn { port: None, ..bare.clone() }).unwrap()), "redis-cli -h cache.local");
        // TLS on is --tls, which verifies the server: there is no unverified mode.
        for tls in [Tls::Require, Tls::Verify] {
            assert_eq!(line(&argv(&Conn { tls, ..bare.clone() }).unwrap()), "redis-cli -h cache.local --tls", "{tls:?}");
        }
        assert_eq!(line(&argv(&Conn { database: "0".into(), ..bare.clone() }).unwrap()), "redis-cli -h cache.local -n 0");
        // No host: redis-cli's own default.
        assert_eq!(line(&argv(&Conn { host: String::new(), ..bare.clone() }).unwrap()), "redis-cli");
        // Saved and launched: the same line through the login shell, no TLS
        // variable, and with no saved password no variable at all.
        let dir = scratch("dt3-argv");
        let store = Memory::default();
        let saved = save_in(&dir, &store, Conn { name: String::new(), ..redis() }, Password::Keep).unwrap();
        assert_eq!(saved.name, "cache.local", "a blank name is the host");
        let unnamed = save_in(&dir, &store, Conn { name: String::new(), host: String::new(), ..redis() }, Password::Keep).unwrap();
        assert_eq!(unnamed.name, "Redis", "or Redis, with no host");
        let (program, env) = launch_in(&places_at(&dir, &dir), &store, &saved.id).unwrap();
        assert_eq!(program, through_login_shell("/bin/sh", argv(&redis()).unwrap()));
        assert_eq!(env, vec![]);
    }

    /// Each refused Redis connection and the field its error names.
    fn dt3_bad_ones() -> Vec<(Conn, &'static str)> {
        let mut bad = vec![(Conn { host: "-x".into(), ..redis() }, "Host"), (Conn { user: "--eval".into(), ..redis() }, "User")];
        for database in ["-1", "abc", "10000", "2 --pipe", "1.5", "+1", " 2", "0x1", "99999999999999999999"] {
            bad.push((Conn { database: database.into(), ..redis() }, "Database"));
        }
        bad
    }

    #[test]
    fn dt3_nothing_is_an_option() {
        let dir = scratch("dt3-option");
        let store = Memory::default();
        let saved = save_in(&dir, &store, redis(), set(PW_REDIS)).unwrap();
        let before = std::fs::read(dir.join(STORE)).unwrap();
        for (conn, field) in dt3_bad_ones() {
            let named = |err: String| assert!(err.starts_with(&format!("{field}:")), "{conn:?} gave {err:?}");
            named(check(&conn).unwrap_err());
            named(argv(&conn).unwrap_err());
            named(save_in(&dir, &store, conn.clone(), Password::Keep).unwrap_err());
            // Nor can a saved one be edited into it, and its password stays.
            named(save_in(&dir, &store, Conn { id: saved.id.clone(), ..conn.clone() }, set("other")).unwrap_err());
            assert_eq!(std::fs::read(dir.join(STORE)).unwrap(), before, "{conn:?} changed the file");
            assert_eq!(stored(&store, &saved.id).as_deref(), Some(PW_REDIS), "{conn:?} changed the store");
        }
        let err = check(&Conn { database: "10000".into(), ..redis() }).unwrap_err();
        assert_eq!(err, "Database: must be a whole number from 0 to 9999.");
        // Edited by hand: launch refuses each one too, before it reads a password.
        let by_hand: Vec<Conn> = dt3_bad_ones()
            .into_iter()
            .enumerate()
            .map(|(i, (c, _))| Conn { id: format!("c-{i:016x}"), has_password: true, ..c })
            .collect();
        std::fs::write(dir.join(STORE), serde_json::to_vec(&by_hand).unwrap()).unwrap();
        let places = places_at(&dir, &dir);
        for (conn, (_, field)) in by_hand.iter().zip(dt3_bad_ones()) {
            let err = launch_in(&places, &Refusing, &conn.id).unwrap_err();
            assert!(err.starts_with(&format!("{field}:")), "{conn:?} gave {err:?}");
        }
        // What is allowed: empty (redis-cli's 0), and 0 to 9999.
        for database in ["", "0", "2", "15", "0015", "9999"] {
            assert_eq!(check(&Conn { database: database.into(), ..redis() }), Ok(()), "{database:?}");
        }
    }

    #[test]
    fn dt3_password_by_env_only() {
        let dir = scratch("dt3-env");
        let store = Memory::default();
        let saved = save_in(&dir, &store, redis(), set(PW_REDIS)).unwrap();
        assert!(saved.has_password);
        let places = places_at(&dir, &dir);
        let ((program, args), env) = launch_in(&places, &store, &saved.id).unwrap();
        assert_eq!(env, vec![("REDISCLI_AUTH".to_string(), PW_REDIS.to_string())]);
        assert!(!program.contains(PW_REDIS), "the password is not the program");
        assert!(!args.iter().any(|a| a == "-a" || a.contains(PW_REDIS)), "never -a, and never an argument");
        assert!(args.windows(2).any(|w| w[0] == "--user" && w[1] == "app"), "the user is the name only");

        // Run for real: /bin/sh and a fake redis-cli that prints its arguments, then its environment.
        #[cfg(unix)]
        {
            let bin = scratch("dt3-env-bin");
            fake_program(&bin, "redis-cli", r#"for a in "$@"; do printf 'arg:%s\n' "$a"; done; echo -- env --; /usr/bin/env"#);
            let ((_, wrapped), env) = launch_in(&places, &store, &saved.id).unwrap();
            assert_eq!(wrapped[0], "-l");
            let out = std::process::Command::new("/bin/sh")
                .args(&wrapped[1..])
                .env_clear()
                .env("PATH", &bin)
                .env("HOME", &bin)
                .envs(env)
                .output()
                .unwrap();
            assert_eq!(out.status.code(), Some(0), "the fake redis-cli ran");
            let text = String::from_utf8(out.stdout).unwrap();
            let Some((args, environment)) = text.split_once("-- env --\n") else { panic!("the fake redis-cli printed no environment") };
            assert!(args.contains("arg:--user\narg:app\narg:--tls\narg:-n\narg:2\n"), "the fake redis-cli got its arguments");
            assert!(!args.contains(PW_REDIS) && !args.lines().any(|l| l == "arg:-a"), "the password is in no argument");
            assert!(environment.lines().any(|l| l == format!("REDISCLI_AUTH={PW_REDIS}")), "the password is in redis-cli's environment");
        }

        // In a PTY, as the app starts one: the vault index names REDISCLI_AUTH,
        // so it is unset, and the connection's own password must still reach
        // redis-cli. A plain terminal next to it never has it.
        #[cfg(unix)]
        {
            use crate::pty::{create_pty_core, pty_request, NewPty, PtyManager};
            use crate::ptysink::testing::{wait_for, Window};
            let dir = scratch("dt3-env-pty");
            let app = app_in(&dir, &[PROBE.0, "REDISCLI_AUTH"]);
            let saved = save(app.handle(), redis(), set(PW_REDIS)).unwrap();
            let started = |new: NewPty| {
                let manager = PtyManager::new();
                let agent = crate::agent_status::AgentStatus::start(Err("helper missing".into()));
                let window = Window::new();
                create_pty_core(&manager, &agent, new, window.out()).unwrap();
                wait_for("the terminal to exit", || window.exited());
                window.text()
            };
            let probe = r#"printf '<%s>\n' "${REDISCLI_AUTH-unset}""#;
            // A fake redis-cli, by absolute path and not under -l, so the real one never runs.
            let fake = fake_program(&dir, "redis-cli", probe);
            let mut new = pty_request(app.handle(), Some(saved.id.clone()), 24, 200, None, None, "main").unwrap();
            assert!(new.unset.contains(&"REDISCLI_AUTH".to_string()), "the vault index names REDISCLI_AUTH");
            let (program, mut args) = new.shell.clone();
            assert_eq!((program.as_str(), args.remove(0).as_str()), ("/bin/sh", "-l"));
            assert_eq!(args[2], "redis-cli");
            args[2] = fake.to_string_lossy().into_owned();
            new.shell = (program, args);
            assert!(started(new).contains(&format!("<{PW_REDIS}>")), "the connection's redis-cli has its password");
            let mut plain = pty_request(app.handle(), None, 24, 200, None, None, "main").unwrap();
            plain.shell = ("/bin/sh".into(), vec!["-c".into(), probe.into()]);
            let plain = started(plain);
            assert!(plain.contains('<'), "the plain terminal's probe ran");
            assert!(!plain.contains(PW_REDIS), "a plain terminal never has the connection's password");
        }
    }

    #[test]
    fn dt3_same_store_rules() {
        let dir = scratch("dt3-store");
        let store = Memory::default();
        let file = || std::fs::read(dir.join(STORE)).unwrap();
        let flag = || serde_json::from_slice::<serde_json::Value>(&file()).unwrap()[0]["hasPassword"].clone();
        // Set: the value is in the store under the connection's id; the file has only the flag.
        let a = save_in(&dir, &store, redis(), set(PW_REDIS)).unwrap();
        assert!(a.has_password);
        assert_eq!(stored(&store, &a.id).as_deref(), Some(PW_REDIS));
        assert_eq!(flag(), true);
        assert!(!any_file_holds(&dir, PW_REDIS), "no file holds the password");
        // Keep: the store as it was, and the flag, whatever the form sent.
        let before = store.0.lock().unwrap().clone();
        let b = save_in(&dir, &store, Conn { name: "cache two".into(), has_password: false, ..a.clone() }, Password::Keep).unwrap();
        assert!(b.has_password);
        assert_eq!(*store.0.lock().unwrap(), before);
        // Set again replaces it.
        let b = save_in(&dir, &store, b, set("pw-DT3-second")).unwrap();
        assert_eq!(stored(&store, &a.id).as_deref(), Some("pw-DT3-second"));
        // A store that refuses: the file unchanged, and the error says so, without the password.
        let unchanged = file();
        for (password, typed) in [(set(PW_REDIS), PW_REDIS), (Password::Forget, "pw-DT3-second")] {
            let err = save_in(&dir, &Refusing, b.clone(), password).unwrap_err();
            assert!(!err.contains(typed), "the error holds a password");
            assert!(err.starts_with("Password:") && err.contains(REFUSED), "{err:?}");
            assert_eq!(file(), unchanged, "the file is unchanged");
        }
        // Forget: the entry goes, and the flag.
        let c = save_in(&dir, &store, b, Password::Forget).unwrap();
        assert!(!c.has_password);
        assert_eq!(stored(&store, &a.id), None);
        assert_eq!(flag(), false);
        // Delete removes the entry, then the connection; a store that refuses keeps both.
        let d = save_in(&dir, &store, c, set(PW_REDIS)).unwrap();
        let err = delete_in(&dir, &Refusing, &d.id).unwrap_err();
        assert!(err.contains(REFUSED) && err.contains("\"cache two\""), "{err:?}");
        assert_eq!(stored(&store, &d.id).as_deref(), Some(PW_REDIS));
        delete_in(&dir, &store, &d.id).unwrap();
        assert_eq!(stored(&store, &d.id), None);
        assert_eq!(read_store(&dir).unwrap(), vec![]);
        // hasPassword with an empty store (or one that refuses): the keychain message, and no tab.
        let places = places_at(&dir, &dir);
        let e = save_in(&dir, &Memory::default(), redis(), set(PW_REDIS)).unwrap();
        let said = "The saved password for \"cache\" could not be read from the keychain.";
        // `.err()`: a launch that wrongly starts is never printed, with its variables.
        assert_eq!(launch_in(&places, &Memory::default(), &e.id).err().as_deref(), Some(said));
        assert_eq!(launch_in(&places, &Refusing, &e.id).err().as_deref(), Some(said));
        // With none saved it starts with no variable, and the store is not read.
        let f = save_in(&dir, &Memory::default(), Conn { name: "open cache".into(), ..redis() }, Password::Keep).unwrap();
        assert!(launch_in(&places, &Refusing, &f.id).is_ok_and(|(_, env)| env.is_empty()), "starts with no variable");
        // Edited into a kind with no password, it forgets the saved one.
        let g = save_in(&dir, &store, redis(), set(PW_REDIS)).unwrap();
        let h = save_in(&dir, &store, Conn { kind: Kind::Ssh, database: String::new(), ..g.clone() }, Password::Keep).unwrap();
        assert!(!h.has_password);
        assert_eq!(stored(&store, &g.id), None);
        assert!(!any_file_holds(&dir, PW_REDIS));
    }
}
