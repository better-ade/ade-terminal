//! Code trail (story CT1): a tab's repositories, and one file of them read
//! whole with its changes against `HEAD` marked. Read-only: git runs only
//! through `git::run` (so with `--no-optional-locks` and a time limit), and
//! only the Changes panel's subcommands (`changes.rs`).
//!
//! The roots a tab may read are registered here, per tab id, by `trail_open`
//! from `related_repos`; the webview never hands over a list of roots. Every
//! read names its tab and a registered root, and a path that stays inside it.
//! Story CT2 adds roots the user picks in the native folder dialog (opened
//! here, never given by the webview), re-checked by `trail_open` on restore,
//! and a per-root file index for Open path.
//! Contract: `.ade/context/code-trail.md`.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use crate::changes::{count_lines, is_binary, READ_MAX_BYTES};
use crate::changes_search::hunk_header;
use crate::git::{self, GIT};
use crate::related_repos::{is_home_or_claude, related_in, repo_at, toplevel, Repo};

/// The git subcommands CT1's reads run (CV1's list). `ct_read_only` checks it.
#[cfg(test)]
const SUBCOMMANDS: &[&str] = &["status", "diff", "show", "rev-parse", "ls-files"];

/// Where a file changed against `HEAD`, in its working-tree lines (1-based,
/// inclusive ranges). `removed_after` holds the line a removal follows (0:
/// before the first line). A deleted file is `deleted`, its text `HEAD`'s.
#[derive(serde::Serialize, Debug, PartialEq, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Marks {
    pub added: Vec<[usize; 2]>,
    pub changed: Vec<[usize; 2]>,
    pub removed_after: Vec<usize>,
    pub deleted: bool,
}

/// One file, read whole (up to `READ_MAX_BYTES`), with its marks from the
/// same call, so the two can't drift.
#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrailFile {
    pub text: String,
    pub marks: Marks,
    pub truncated: bool,
}

/// At most this many paths of one root are listed by `trail_files`.
pub const FILES_MAX: usize = 50_000;

/// `trail_files`: a root's tracked and untracked-not-ignored files,
/// repository-relative, sorted; `capped` when there were more than
/// `FILES_MAX`.
#[derive(serde::Serialize, Debug, PartialEq, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrailFiles {
    pub files: Vec<String>,
    pub capped: bool,
}

/// `trail_open`: `related_repos`' answer, plus the roots added with Add
/// repository that still pass its checks (`added`) and those that no longer
/// do (`added_missing`, as saved; not registered).
#[derive(serde::Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrailRepos {
    pub own: Option<Repo>,
    pub repos: Vec<Repo>,
    pub skipped: Vec<String>,
    pub overflow: Vec<String>,
    pub added: Vec<Repo>,
    pub added_missing: Vec<String>,
}

/// One tab's readable roots, canonical: the folder's own and linked ones
/// (`linked`), the ones added with Add repository (`added`), and the file
/// index of each root asked for so far.
#[derive(Default)]
struct TabRoots {
    linked: Vec<PathBuf>,
    added: Vec<PathBuf>,
    files: HashMap<PathBuf, TrailFiles>,
}

impl TabRoots {
    fn has(&self, root: &Path) -> bool {
        self.linked.iter().chain(self.added.iter()).any(|r| r == root)
    }
}

/// The roots each tab may read, canonical.
#[derive(Default)]
pub struct TrailRegistry {
    roots: Mutex<HashMap<String, TabRoots>>,
}

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    git::run(GIT, dir, args)
}

/// Whether the volume `dir` is on ignores case: the same folder answers to
/// its name with the case of its letters swapped.
fn case_insensitive(dir: &Path) -> bool {
    let Some(name) = dir.file_name().map(|n| n.to_string_lossy().into_owned()) else { return false };
    let swapped: String =
        name.chars().map(|c| if c.is_lowercase() { c.to_ascii_uppercase() } else { c.to_ascii_lowercase() }).collect();
    if swapped == name {
        return false;
    }
    let other = dir.with_file_name(swapped);
    match (std::fs::canonicalize(dir), std::fs::canonicalize(&other)) {
        (Ok(a), Ok(b)) => a == b || same_file(dir, &other),
        _ => false,
    }
}

#[cfg(unix)]
fn same_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::metadata(a), std::fs::metadata(b)) {
        (Ok(x), Ok(y)) => x.dev() == y.dev() && x.ino() == y.ino(),
        _ => false,
    }
}

#[cfg(not(unix))]
fn same_file(_: &Path, _: &Path) -> bool {
    // Windows volumes ignore case; canonicalize already answered the same path.
    true
}

/// `path` under `root`, comparing names without case when `fold` is set;
/// the rest of `path` below `root`, `/`-joined.
fn below(root: &Path, path: &Path, fold: bool) -> Option<String> {
    let mut rest = path.components();
    for want in root.components() {
        let got = rest.next()?;
        let (w, g) = (want.as_os_str().to_string_lossy(), got.as_os_str().to_string_lossy());
        let same = if fold { w.to_lowercase() == g.to_lowercase() } else { w == g };
        if !same {
            return None;
        }
    }
    let parts: Vec<String> = rest.map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    Some(parts.join("/"))
}

/// Where `rel` is under `root` (canonical): the file it resolves to and its
/// repository-relative spelling, or None when nothing is there (a deleted
/// file; its folder must still be inside). A relative path with no `..` only;
/// what it resolves to (through symlinks) must stay under `root`.
fn resolve_inside(root: &Path, rel: &str) -> Result<(Option<PathBuf>, String), String> {
    let p = Path::new(rel);
    if rel.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("Not a path inside the repository: {rel}"));
    }
    let fold = case_insensitive(root);
    let outside = || format!("Outside the repository: {rel}");
    match std::fs::canonicalize(root.join(p)) {
        Ok(real) => {
            let inner = below(root, &real, fold).filter(|r| !r.is_empty()).ok_or_else(outside)?;
            Ok((Some(real), inner))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // Gone from disk: the nearest folder that is there must be inside.
            let mut up = root.join(p);
            while !up.exists() {
                if !up.pop() {
                    return Err(outside());
                }
            }
            let real = std::fs::canonicalize(&up).map_err(|e| e.to_string())?;
            below(root, &real, fold).ok_or_else(outside)?;
            Ok((None, rel.to_string()))
        }
        Err(e) => Err(format!("Failed to read {rel}: {e}")),
    }
}

/// The marks of a `git diff -U0` of one file.
fn marks_from_diff(out: &str) -> Marks {
    let mut m = Marks::default();
    for line in out.lines() {
        let Some((_, removed, start, added)) = hunk_header(line) else { continue };
        match (removed, added) {
            (0, 0) => {}
            (0, n) => m.added.push([start, start + n - 1]),
            (_, 0) => m.removed_after.push(start),
            (_, n) => m.changed.push([start, start + n - 1]),
        }
    }
    m
}

/// The marks of a file that is there, `lines` long.
fn diff_marks_of(root: &Path, rel: &str, lines: usize) -> Marks {
    let all_added = || Marks { added: if lines == 0 { vec![] } else { vec![[1, lines]] }, ..Marks::default() };
    // With no commit yet there is no HEAD: every line is new.
    let Some(out) = git(root, &["diff", "HEAD", "-U0", "--no-color", "--no-ext-diff", "--", rel]) else {
        return all_added();
    };
    if !out.is_empty() {
        return marks_from_diff(&out);
    }
    // No diff: unchanged, or untracked (then every line is new).
    let tracked = git(root, &["ls-files", "-z", "--", rel]).is_some_and(|o| !o.is_empty());
    if tracked {
        Marks::default()
    } else {
        all_added()
    }
}

fn cut_text(bytes: Vec<u8>) -> Result<(String, bool), String> {
    if is_binary(&bytes) {
        return Err("Binary file, not shown".to_string());
    }
    let truncated = bytes.len() as u64 >= READ_MAX_BYTES;
    Ok((String::from_utf8_lossy(&bytes).into_owned(), truncated))
}

/// `rel` under `root` (canonical, registered), whole, with its marks.
fn read_file(root: &Path, rel: &str) -> Result<TrailFile, String> {
    let (real, rel) = resolve_inside(root, rel)?;
    match real {
        Some(real) => {
            if !real.is_file() {
                return Err(format!("Not a file: {rel}"));
            }
            let bytes = crate::changes::read_head(&real).ok_or_else(|| format!("Failed to read {rel}"))?;
            let (text, truncated) = cut_text(bytes)?;
            let marks = diff_marks_of(root, &rel, count_lines(text.as_bytes()) as usize);
            Ok(TrailFile { text, marks, truncated })
        }
        None => {
            let head = git(root, &["show", &format!("HEAD:{rel}")]).ok_or_else(|| format!("No such file: {rel}"))?;
            let (text, truncated) = cut_text(head.into_bytes())?;
            Ok(TrailFile { text, marks: Marks { deleted: true, ..Marks::default() }, truncated })
        }
    }
}

/// `root`'s files from `git ls-files`, at most `cap`.
fn list_files(root: &Path, cap: usize) -> TrailFiles {
    let out = git(root, &["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).unwrap_or_default();
    let mut files: Vec<String> = out.split('\0').filter(|p| !p.is_empty()).map(str::to_string).collect();
    files.sort();
    // An unmerged file is listed once per stage.
    files.dedup();
    let capped = files.len() > cap;
    files.truncate(cap);
    TrailFiles { files, capped }
}

/// A root to add (picked in the dialog, or saved and restored): a folder,
/// not home, not holding home, not in a `~/.claude*` folder (CT1's
/// `is_home_or_claude`, on the path as given, resolved, and its top level),
/// in a git repository. Its top level, canonical. `exact`: the folder must be
/// that top level itself (a restored root, so it can't grow to a parent).
fn check_added(path: &Path, home: Option<&Path>, exact: bool) -> Result<PathBuf, String> {
    let shown = path.display();
    if home.is_none() {
        return Err(format!("Not added: {shown}: home is unknown, so it cannot be checked"));
    }
    if !path.is_dir() {
        return Err(format!("Not a directory: {shown}"));
    }
    let real = std::fs::canonicalize(path).map_err(|e| format!("Failed to resolve {shown}: {e}"))?;
    let excluded = format!("Not added: {shown} is home, holds home, or is a ~/.claude folder");
    if is_home_or_claude(path, home) || is_home_or_claude(&real, home) {
        return Err(excluded);
    }
    let top = toplevel(&real).ok_or_else(|| format!("Not a git repository: {shown}"))?;
    if is_home_or_claude(&top, home) {
        return Err(excluded);
    }
    if exact && top != real {
        return Err(format!("Not a git repository: {shown}"));
    }
    Ok(top)
}

impl TrailRegistry {
    /// The repositories for `dir` (`related_repos`' rules), and registers their
    /// roots, `own` first, for `tab_id`, then each of `added` that still
    /// passes Add repository's checks. Asked again (a refresh, a restore),
    /// the whole list is replaced.
    pub fn open(&self, tab_id: &str, dir: &Path, added: &[String], home: Option<&Path>) -> Result<TrailRepos, String> {
        if !dir.is_dir() {
            return Err(format!("Not a directory: {}", dir.display()));
        }
        if home.is_none() {
            return Err(format!("Not opened: {}: home is unknown, so it cannot be checked", dir.display()));
        }
        let real = std::fs::canonicalize(dir).map_err(|e| format!("Failed to resolve {}: {e}", dir.display()))?;
        if is_home_or_claude(dir, home) || is_home_or_claude(&real, home) {
            return Err(format!("Not opened: {} is home, holds home, or is a ~/.claude folder", dir.display()));
        }
        let mut related = related_in(&real, home);
        if related.own.as_ref().is_some_and(|own| is_home_or_claude(Path::new(&own.root), home)) {
            related.own = None;
        }
        let mut tab = TabRoots {
            linked: related.own.iter().chain(related.repos.iter()).map(|r| PathBuf::from(&r.root)).collect(),
            ..TabRoots::default()
        };
        let mut out = TrailRepos {
            own: related.own,
            repos: related.repos,
            skipped: related.skipped,
            overflow: related.overflow,
            ..TrailRepos::default()
        };
        for saved in added {
            match check_added(Path::new(saved), home, true) {
                Ok(top) if tab.has(&top) => {}
                Ok(top) => {
                    out.added.push(repo_at(&top));
                    tab.added.push(top);
                }
                Err(_) => out.added_missing.push(saved.clone()),
            }
        }
        self.roots.lock().unwrap_or_else(|e| e.into_inner()).insert(tab_id.to_string(), tab);
        Ok(out)
    }

    pub fn close(&self, tab_id: &str) {
        self.roots.lock().unwrap_or_else(|e| e.into_inner()).remove(tab_id);
    }

    /// Registers the folder the dialog returned (None: cancelled) for an open
    /// tab: its repository's top level, after `check_added`. Called only by
    /// `trail_add_repo`, which asks the dialog itself.
    pub fn add(&self, tab_id: &str, picked: Option<&Path>, home: Option<&Path>) -> Result<Option<Repo>, String> {
        let Some(picked) = picked else { return Ok(None) };
        if !self.roots.lock().unwrap_or_else(|e| e.into_inner()).contains_key(tab_id) {
            return Err("This Code trail is not open".to_string());
        }
        // Git runs with the lock free.
        let top = check_added(picked, home, false)?;
        let repo = repo_at(&top);
        let mut roots = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        let tab = roots.get_mut(tab_id).ok_or("This Code trail is not open")?;
        if tab.has(&top) {
            return Err(format!("Already in this Code trail: {}", repo.root));
        }
        tab.added.push(top);
        Ok(Some(repo))
    }

    /// Unregisters a root added with Add repository (the section's ✕).
    pub fn remove(&self, tab_id: &str, root: &str) -> Result<(), String> {
        let mut roots = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        let tab = roots.get_mut(tab_id).ok_or_else(|| format!("Not an added repository: {root}"))?;
        let at = tab.added.iter().position(|r| r.as_os_str() == root).ok_or_else(|| format!("Not an added repository: {root}"))?;
        let gone = tab.added.remove(at);
        tab.files.remove(&gone);
        Ok(())
    }

    /// `root` when it is registered for `tab_id`.
    fn root(&self, tab_id: &str, root: &str) -> Result<PathBuf, String> {
        let roots = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        roots
            .get(tab_id)
            .and_then(|tab| tab.linked.iter().chain(tab.added.iter()).find(|r| r.as_os_str() == root))
            .cloned()
            .ok_or_else(|| format!("Not a repository of this Code trail: {root}"))
    }

    /// A registered root's files, from the cache when it has them.
    pub fn files(&self, tab_id: &str, root: &str) -> Result<TrailFiles, String> {
        let path = self.root(tab_id, root)?;
        if let Some(hit) = self.roots.lock().unwrap_or_else(|e| e.into_inner()).get(tab_id).and_then(|t| t.files.get(&path)) {
            return Ok(hit.clone());
        }
        // Git runs with the lock free; kept only if the root is still registered.
        let listed = list_files(&path, FILES_MAX);
        let mut roots = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tab) = roots.get_mut(tab_id).filter(|t| t.has(&path)) {
            tab.files.insert(path, listed.clone());
        }
        Ok(listed)
    }

    /// Forgets a registered root's file index: its watcher saw a change.
    pub fn files_drop(&self, tab_id: &str, root: &str) -> Result<(), String> {
        let path = self.root(tab_id, root)?;
        if let Some(tab) = self.roots.lock().unwrap_or_else(|e| e.into_inner()).get_mut(tab_id) {
            tab.files.remove(&path);
        }
        Ok(())
    }

    pub fn read(&self, tab_id: &str, root: &str, path: &str) -> Result<TrailFile, String> {
        read_file(&self.root(tab_id, root)?, path)
    }

    pub fn diff_marks(&self, tab_id: &str, root: &str, path: &str) -> Result<Marks, String> {
        Ok(self.read(tab_id, root, path)?.marks)
    }
}

/// `dir` resolved (symlinks, `..`), so one folder has one Code trail tab.
#[tauri::command(async)]
pub fn canonical_dir(dir: String) -> Result<String, String> {
    let real = std::fs::canonicalize(&dir).map_err(|e| format!("Failed to resolve {dir}: {e}"))?;
    if !real.is_dir() {
        return Err(format!("Not a directory: {dir}"));
    }
    Ok(real.to_string_lossy().into_owned())
}

/// `added`: the roots saved with the tab, each re-checked before it is
/// registered (as `dir` is); a failing one comes back in `addedMissing`.
#[tauri::command(async)]
pub fn trail_open(
    state: tauri::State<'_, TrailRegistry>,
    tab_id: String,
    dir: String,
    added: Option<Vec<String>>,
) -> Result<TrailRepos, String> {
    state.open(&tab_id, Path::new(&dir), &added.unwrap_or_default(), crate::env_home().as_deref())
}

/// Add repository: the native folder dialog, opened here; the webview names
/// no path. Cancelled: `null`.
#[tauri::command(async)]
pub fn trail_add_repo(app: tauri::AppHandle, state: tauri::State<'_, TrailRegistry>, tab_id: String) -> Result<Option<Repo>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app.dialog().file().set_title("Add repository").blocking_pick_folder();
    let picked = picked.map(|p| p.into_path().map_err(|e| e.to_string())).transpose()?;
    state.add(&tab_id, picked.as_deref(), crate::env_home().as_deref())
}

#[tauri::command(async)]
pub fn trail_remove_repo(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String) -> Result<(), String> {
    state.remove(&tab_id, &root)
}

#[tauri::command(async)]
pub fn trail_files(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String) -> Result<TrailFiles, String> {
    state.files(&tab_id, &root)
}

#[tauri::command(async)]
pub fn trail_files_drop(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String) -> Result<(), String> {
    state.files_drop(&tab_id, &root)
}

#[tauri::command(async)]
pub fn trail_close(state: tauri::State<'_, TrailRegistry>, tab_id: String) {
    state.close(&tab_id);
}

#[tauri::command(async)]
pub fn trail_read(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String, path: String) -> Result<TrailFile, String> {
    state.read(&tab_id, &root, &path)
}

#[tauri::command(async)]
pub fn trail_diff_marks(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String, path: String) -> Result<Marks, String> {
    state.diff_marks(&tab_id, &root, &path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-ct1-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(&dir).unwrap()
    }

    /// A fake home for tests that are not about home: an empty folder of its
    /// own in the temp folder, never removed (tests share it).
    fn fh() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-ct1-fakehome-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn has_git() -> bool {
        Command::new("git").arg("--version").output().is_ok_and(|o| o.status.success())
    }

    /// Setup git, run directly so it is not counted in `git::ASKED`.
    fn sh_git(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .current_dir(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"])
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    fn write(dir: &Path, rel: &str, text: &str) {
        let p = dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    const TEN: &str = "L1\nL2\nL3\nL4\nL5\nL6\nL7\nL8\nL9\nL10\n";

    /// A repository with one commit holding a.txt (ten lines) and gone.txt.
    fn repo(name: &str) -> PathBuf {
        let dir = temp(name);
        sh_git(&dir, &["init", "-q", "-b", "main"]);
        write(&dir, "a.txt", TEN);
        write(&dir, "gone.txt", "x\ny\n");
        sh_git(&dir, &["add", "-A"]);
        sh_git(&dir, &["commit", "-q", "-m", "first"]);
        dir
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn ct_registry_refuses() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("registry");
        let other = repo("registry-other");
        let reg = TrailRegistry::default();
        let related = reg.open("t1", &dir, &[], Some(&fh())).unwrap();
        let root = related.own.expect("its own repository").root;
        assert_eq!(std::fs::canonicalize(&root).unwrap(), dir);

        // Registered for t1: both commands read.
        assert_eq!(reg.read("t1", &root, "a.txt").unwrap().text, TEN);
        assert!(reg.diff_marks("t1", &root, "a.txt").is_ok());
        // Another tab id, or a root never registered: refused.
        assert!(reg.read("t2", &root, "a.txt").unwrap_err().contains("Not a repository of this Code trail"));
        assert!(reg.diff_marks("t2", &root, "a.txt").is_err());
        assert!(reg.read("t1", &s(&other), "a.txt").is_err());
        assert!(reg.diff_marks("t1", &s(&other), "a.txt").is_err());
        // A spelling of the root that is not the registered one: refused too.
        assert!(reg.read("t1", &format!("{root}/"), "a.txt").is_err());
        // Dropped by trail_close: refused.
        reg.close("t1");
        assert!(reg.read("t1", &root, "a.txt").is_err());
        assert!(reg.diff_marks("t1", &root, "a.txt").is_err());
        // A folder that is not one is refused, and registers nothing.
        assert!(reg.open("t3", &dir.join("missing"), &[], Some(&fh())).is_err());
        assert!(reg.read("t3", &root, "a.txt").is_err());
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(other).ok();
    }

    fn commit_one(dir: &Path) {
        sh_git(dir, &["init", "-q", "-b", "main"]);
        write(dir, "a.txt", TEN);
        sh_git(dir, &["add", "-A"]);
        sh_git(dir, &["commit", "-q", "-m", "first"]);
    }

    #[test]
    fn ct_registry_excludes_home() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let home = temp("home");
        let reg = TrailRegistry::default();
        let refused = |tab: &str, dir: &Path| {
            let err = reg.open(tab, dir, &[], Some(&home)).unwrap_err();
            assert!(err.contains("Not opened"), "{tab}: {err}");
        };
        // Home itself, also spelled with a trailing `/.`: refused.
        refused("h1", &home);
        refused("h2", &home.join("."));
        // A folder in ~/.claude and in ~/.claude-work: refused.
        for (tab, rel) in [("h3", ".claude/x"), ("h4", ".claude-work/x")] {
            std::fs::create_dir_all(home.join(rel)).unwrap();
            refused(tab, &home.join(rel));
        }
        // A folder in ~/.CLAUDE, in a fresh home with no ~/.claude, so the
        // folder is new on a case-insensitive volume too: the case match decides.
        let upper = temp("home-upper");
        std::fs::create_dir_all(upper.join(".CLAUDE/x")).unwrap();
        let err = reg.open("h5", &upper.join(".CLAUDE/x"), &[], Some(&upper)).unwrap_err();
        assert!(err.contains("Not opened"), "h5: {err}");
        std::fs::remove_dir_all(upper).ok();
        // A git repository inside ~/.claude: refused, nothing registered.
        let inside = home.join(".claude/repo");
        std::fs::create_dir_all(&inside).unwrap();
        commit_one(&inside);
        refused("h6", &inside);
        for tab in ["h1", "h2", "h3", "h4", "h5", "h6"] {
            assert!(reg.read(tab, &s(&inside), "a.txt").is_err());
            assert!(reg.read(tab, &s(&home), "a.txt").is_err());
        }
        // A normal repository outside home still opens and reads.
        let dir = repo("home-normal");
        let related = reg.open("ok", &dir, &[], Some(&home)).unwrap();
        let root = related.own.expect("its own repository").root;
        assert_eq!(reg.read("ok", &root, "a.txt").unwrap().text, TEN);
        std::fs::remove_dir_all(home).ok();
        std::fs::remove_dir_all(dir).ok();
    }

    /// `~/.claude` is a symlink to a repository elsewhere (as stow sets up):
    /// the link, a path through it, and its target are all refused, and the
    /// target is never registered.
    #[cfg(unix)]
    #[test]
    fn ct_registry_refuses_claude_symlink() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let base = temp("link");
        let home = base.join("home");
        let target = base.join("dotfiles/claude");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(target.join("sub")).unwrap();
        commit_one(&target);
        std::os::unix::fs::symlink("../dotfiles/claude", home.join(".claude")).unwrap();
        let reg = TrailRegistry::default();
        for (tab, dir) in [
            ("l1", home.join(".claude")),
            ("l2", home.join(".claude/sub")),
            ("l3", target.clone()),
            ("l4", target.join("sub")),
            ("l5", home.join("x/../.claude")),
        ] {
            let _ = std::fs::create_dir_all(home.join("x"));
            let err = reg.open(tab, &dir, &[], Some(&home)).expect_err(tab);
            assert!(err.contains("Not opened"), "{tab}: {err}");
            assert!(reg.read(tab, &s(&target), "a.txt").is_err(), "{tab}: the target is registered");
        }
        // A hub elsewhere whose ACCESS.md names the target: not listed.
        let hub = temp("link-hub");
        write(&hub, "ACCESS.md", &format!("## Code\n| Repo | Checkout |\n|---|---|\n| x | {} |\n", target.display()));
        let related = reg.open("l6", &hub, &[], Some(&home)).unwrap();
        assert!(related.repos.is_empty(), "{:?}", related.repos);
        assert!(reg.read("l6", &s(&target), "a.txt").is_err());
        std::fs::remove_dir_all(base).ok();
        std::fs::remove_dir_all(hub).ok();
    }

    /// A folder that holds home (`/`, home's parent) is refused as `dir`, as
    /// `own`, and as a linked root.
    #[test]
    fn ct_registry_refuses_home_ancestors() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let parent = temp("anc");
        let home = parent.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let reg = TrailRegistry::default();
        // The root of home's own volume (`/`, or `C:\` on Windows, where `/` is
        // the current drive's root and may not hold home).
        let root = home.ancestors().last().unwrap().to_path_buf();
        for (tab, dir) in [("a1", root), ("a2", parent.clone()), ("a3", home.join(".."))] {
            let err = reg.open(tab, &dir, &[], Some(&home)).expect_err(tab);
            assert!(err.contains("Not opened"), "{tab}: {err}");
        }
        // Home's parent is a git repository: a folder in it beside home opens,
        // but its own repository (home's parent) is not registered.
        commit_one(&parent);
        std::fs::create_dir_all(parent.join("side")).unwrap();
        let related = reg.open("a4", &parent.join("side"), &[], Some(&home)).unwrap();
        assert!(related.own.is_none(), "{:?}", related.own);
        assert!(reg.read("a4", &s(&parent), "a.txt").is_err());
        // A hub elsewhere whose ACCESS.md names home's parent: not listed.
        let hub = temp("anc-hub");
        write(&hub, "ACCESS.md", &format!("## Code\n| Repo | Checkout |\n|---|---|\n| x | {} |\n", parent.display()));
        let related = reg.open("a5", &hub, &[], Some(&home)).unwrap();
        assert!(related.repos.is_empty(), "{:?}", related.repos);
        assert!(reg.read("a5", &s(&parent), "a.txt").is_err());
        std::fs::remove_dir_all(parent).ok();
        std::fs::remove_dir_all(hub).ok();
    }

    /// Home unknown (HOME unset or empty): nothing can be checked, so nothing
    /// opens and nothing is registered.
    #[test]
    fn ct_registry_refuses_unknown_home() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("nohome");
        let reg = TrailRegistry::default();
        let err = reg.open("n1", &dir, &[], None).unwrap_err();
        assert!(err.contains("Not opened"), "{err}");
        assert!(reg.read("n1", &s(&dir), "a.txt").is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ct_registry_own_home_or_claude_not_registered() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        // Home is a git repository (dotfiles): a folder in it opens, but its
        // own repository (home) is neither listed nor registered.
        let home = temp("home-own");
        commit_one(&home);
        std::fs::create_dir_all(home.join("notes")).unwrap();
        let reg = TrailRegistry::default();
        let related = reg.open("o1", &home.join("notes"), &[], Some(&home)).unwrap();
        assert!(related.own.is_none());
        assert!(reg.read("o1", &s(&home), "a.txt").is_err());

        // A folder outside home whose git top level is inside ~/.CLAUDE (a
        // `.git` file pointing at a repository with core.worktree set there).
        let inside = home.join(".CLAUDE/repo");
        std::fs::create_dir_all(&inside).unwrap();
        commit_one(&inside);
        let outside = temp("home-own-out");
        std::fs::write(outside.join(".git"), format!("gitdir: {}\n", inside.join(".git").display())).unwrap();
        sh_git(&inside, &["config", "core.worktree", &s(&inside)]);
        let related = reg.open("o2", &outside, &[], Some(&home)).unwrap();
        assert!(related.own.is_none(), "{:?}", related.own);
        assert!(reg.read("o2", &s(&inside), "a.txt").is_err());
        std::fs::remove_dir_all(home).ok();
        std::fs::remove_dir_all(outside).ok();
    }

    #[test]
    fn ct_registry_registers_access_md_repos() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let hub = temp("hub");
        let code = repo("hub-code");
        write(&hub, "ACCESS.md", &format!("## Code\n| Repo | Checkout |\n|---|---|\n| x | {} |\n", code.display()));
        let reg = TrailRegistry::default();
        let related = reg.open("t", &hub, &[], Some(&fh())).unwrap();
        assert!(related.own.is_none());
        assert_eq!(related.repos.len(), 1);
        assert_eq!(reg.read("t", &related.repos[0].root, "a.txt").unwrap().text, TEN);
        // The hub itself is not a repository: nothing of it is readable.
        assert!(reg.read("t", &s(&hub), "ACCESS.md").is_err());
        std::fs::remove_dir_all(hub).ok();
        std::fs::remove_dir_all(code).ok();
    }

    #[test]
    fn ct_read_contained() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("contained");
        let outside = temp("contained-outside");
        write(&outside, "secret.txt", "secret\n");
        write(&dir, "Readme.md", "# hi\n");
        let reg = TrailRegistry::default();
        let root = reg.open("t", &dir, &[], Some(&fh())).unwrap().own.unwrap().root;

        assert!(reg.read("t", &root, "../contained-outside/secret.txt").is_err(), "a .. path");
        assert!(reg.read("t", &root, "sub/../a.txt").is_err(), "a .. component anywhere");
        assert!(reg.read("t", &root, &s(&outside.join("secret.txt"))).is_err(), "an absolute path");
        assert!(reg.read("t", &root, "").is_err(), "no path");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("secret.txt"), dir.join("link.txt")).unwrap();
            let err = reg.read("t", &root, "link.txt").unwrap_err();
            assert!(err.contains("Outside the repository"), "{err}");
            std::os::unix::fs::symlink(&outside, dir.join("linkdir")).unwrap();
            assert!(reg.read("t", &root, "linkdir/secret.txt").is_err(), "a symlinked folder");
            assert!(reg.read("t", &root, "linkdir/missing.txt").is_err(), "a missing file through a symlinked folder");
            // A symlink that stays inside is followed.
            std::os::unix::fs::symlink(dir.join("a.txt"), dir.join("inside.txt")).unwrap();
            assert_eq!(reg.read("t", &root, "inside.txt").unwrap().text, TEN);
        }

        // Only the case differs: read on a volume that ignores case, not found
        // on one that doesn't.
        let other_case = reg.read("t", &root, "README.MD");
        if case_insensitive(&dir) {
            assert_eq!(other_case.unwrap().text, "# hi\n");
            // The root's own spelling in another case is still inside.
            assert!(below(&dir, &PathBuf::from(s(&dir).to_uppercase()).join("x"), true).is_some());
        } else {
            assert!(other_case.is_err());
        }
        assert!(below(&dir, &PathBuf::from(s(&dir).to_uppercase()).join("x"), false).is_none());
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(outside).ok();
    }

    #[test]
    fn ct_diff_marks() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("marks");
        // L1 L2 [N1 N2 added] L3 L4 [X5 changed] L6 L7 [L8 L9 removed] L10
        let now = "L1\nL2\nN1\nN2\nL3\nL4\nX5\nL6\nL7\nL10\n";
        write(&dir, "a.txt", now);
        std::fs::remove_file(dir.join("gone.txt")).unwrap();
        write(&dir, "new.txt", "one\ntwo\nthree\n");
        let reg = TrailRegistry::default();
        let root = reg.open("t", &dir, &[], Some(&fh())).unwrap().own.unwrap().root;

        // Text and marks from one call.
        git::ASKED.with_borrow_mut(|a| a.clear());
        let f = reg.read("t", &root, "a.txt").unwrap();
        assert_eq!(f.text, now);
        let want = Marks { added: vec![[3, 4]], changed: vec![[7, 7]], removed_after: vec![9], deleted: false };
        assert_eq!(f.marks, want);
        assert!(!f.truncated);
        let asked = git::ASKED.with_borrow(|a| a.clone());
        assert!(asked.iter().any(|a| a.starts_with("diff HEAD -U0 --no-color --no-ext-diff -- a.txt")), "{asked:?}");
        assert_eq!(reg.diff_marks("t", &root, "a.txt").unwrap(), want);

        // Untracked: every line added. Unchanged: no marks.
        assert_eq!(reg.read("t", &root, "new.txt").unwrap().marks, Marks { added: vec![[1, 3]], ..Marks::default() });
        sh_git(&dir, &["checkout", "--", "a.txt"]);
        assert_eq!(reg.read("t", &root, "a.txt").unwrap().marks, Marks::default());

        // Deleted: HEAD's text, all of it removed.
        let gone = reg.read("t", &root, "gone.txt").unwrap();
        assert_eq!(gone.text, "x\ny\n");
        assert!(gone.marks.deleted);
        // Never in HEAD and not on disk: an error.
        assert!(reg.read("t", &root, "never.txt").is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ct_diff_marks_parse() {
        let out = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -0,0 +1,2 @@\n+a\n+b\n@@ -4 +6 @@\n-c\n+C\n@@ -7,3 +9,0 @@\n-d\n@@ -10,2 +10,4 @@ fn x\n";
        let m = marks_from_diff(out);
        assert_eq!(m.added, vec![[1, 2]]);
        assert_eq!(m.changed, vec![[6, 6], [10, 13]]);
        assert_eq!(m.removed_after, vec![9]);
    }

    #[test]
    fn ct_read_only() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("readonly");
        write(&dir, "a.txt", "changed\n");
        write(&dir, "new.txt", "new\n");
        std::fs::remove_file(dir.join("gone.txt")).unwrap();
        let reg = TrailRegistry::default();
        let root = reg.open("t", &dir, &[], Some(&fh())).unwrap().own.unwrap().root;
        git::ASKED.with_borrow_mut(|a| a.clear());
        for p in ["a.txt", "new.txt", "gone.txt"] {
            reg.read("t", &root, p).unwrap();
            reg.diff_marks("t", &root, p).unwrap();
        }
        let asked = git::ASKED.with_borrow(|a| a.clone());
        assert!(asked.iter().any(|a| a.starts_with("show ")), "a deleted file was read from HEAD: {asked:?}");
        for a in &asked {
            let sub = a.split(' ').next().unwrap_or("");
            assert!(SUBCOMMANDS.contains(&sub), "CT1 ran `git {a}`");
        }
        // trail_open asks only what related_repos asks (SV3: rev-parse, symbolic-ref).
        git::ASKED.with_borrow_mut(|a| a.clear());
        reg.open("t", &dir, &[], Some(&fh())).unwrap();
        for a in git::ASKED.with_borrow(|a| a.clone()) {
            let sub = a.split(' ').next().unwrap_or("");
            assert!(["rev-parse", "symbolic-ref"].contains(&sub), "trail_open ran `git {a}`");
        }
        // Every call goes through git::run; this module spawns and writes nothing.
        let src = include_str!("code_trail.rs").replace("\r\n", "\n");
        let body = &src[..src.find("#[cfg(test)]\nmod tests").expect("the tests module")];
        assert!(!body.contains(concat!("Command", "::new")), "code_trail.rs spawns a process itself");
        assert!(!body.contains("git::code("), "code_trail.rs uses only git::run");
        for w in ["std::fs::write", "File::create", "remove_file", "create_dir", "OpenOptions"] {
            assert!(!body.contains(w), "code_trail.rs writes: {w}");
        }
        // The commands are thin: each goes through the registry.
        for (cmd, call) in [("trail_read", "state.read("), ("trail_diff_marks", "state.diff_marks("), ("trail_open", "state.open(")] {
            let at = body.find(&format!("pub fn {cmd}(")).unwrap_or_else(|| panic!("{cmd}"));
            let end = at + body[at..].find("\n}").unwrap();
            assert!(body[at..end].contains(call), "{cmd} does not call {call}");
        }
        std::fs::remove_dir_all(dir).ok();
    }

    // Story CT2: the file index (`trail_files`) and Add repository.

    fn files_of(reg: &TrailRegistry, tab: &str, root: &str) -> TrailFiles {
        reg.files(tab, root).unwrap()
    }

    #[test]
    fn op_files_cap_cache() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-files");
        write(&dir, ".gitignore", "ign.txt\n");
        write(&dir, "ign.txt", "ignored\n");
        write(&dir, "src/new.rs", "new\n");
        let reg = TrailRegistry::default();
        let root = reg.open("t", &dir, &[], Some(&fh())).unwrap().own.unwrap().root;

        // Tracked and untracked-not-ignored, `/`-separated, sorted; never ignored files.
        git::ASKED.with_borrow_mut(|a| a.clear());
        let first = files_of(&reg, "t", &root);
        assert_eq!(first.files, vec![".gitignore", "a.txt", "gone.txt", "src/new.rs"]);
        assert!(!first.capped);
        let asked = git::ASKED.with_borrow(|a| a.clone());
        assert_eq!(asked, vec!["ls-files --cached --others --exclude-standard -z"], "{asked:?}");

        // Served from the cache: git is not asked, a new file is not seen yet.
        write(&dir, "later.txt", "later\n");
        git::ASKED.with_borrow_mut(|a| a.clear());
        assert_eq!(files_of(&reg, "t", &root), first);
        assert!(git::ASKED.with_borrow(|a| a.is_empty()), "the second call asked git");

        // The root's watcher event drops it: the next call lists again.
        reg.files_drop("t", &root).unwrap();
        let after = files_of(&reg, "t", &root);
        assert!(after.files.contains(&"later.txt".to_string()), "{:?}", after.files);

        // At the cap it stops and says so.
        assert_eq!(FILES_MAX, 50_000);
        let capped = list_files(&dir, 2);
        assert_eq!(capped.files, vec![".gitignore", "a.txt"]);
        assert!(capped.capped);
        let exact = list_files(&dir, 5);
        assert_eq!(exact.files.len(), 5);
        assert!(!exact.capped, "exactly the cap is not over it");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn op_files_contained() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-files-in");
        let other = repo("ct2-files-other");
        let reg = TrailRegistry::default();
        let root = reg.open("t", &dir, &[], Some(&fh())).unwrap().own.unwrap().root;
        git::ASKED.with_borrow_mut(|a| a.clear());
        for (tab, r) in [("t", s(&other)), ("t2", root.clone()), ("t", format!("{root}/")), ("t", s(&dir.join("..")))] {
            let err = reg.files(tab, &r).unwrap_err();
            assert!(err.contains("Not a repository of this Code trail"), "{tab} {r}: {err}");
            assert!(reg.files_drop(tab, &r).is_err(), "{tab} {r}");
        }
        assert!(git::ASKED.with_borrow(|a| a.is_empty()), "git ran for a root that is not registered");
        assert!(reg.files("t", &root).is_ok());
        reg.close("t");
        assert!(reg.files("t", &root).is_err(), "after trail_close");
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(other).ok();
    }

    /// Add repository registers only what the dialog returned: `add` takes the
    /// picked folder, and the command that calls it takes no path.
    #[test]
    fn ar_backend_picks() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-pick");
        let picked = repo("ct2-pick-picked");
        std::fs::create_dir_all(picked.join("deep/er")).unwrap();
        let reg = TrailRegistry::default();
        reg.open("t", &dir, &[], Some(&fh())).unwrap();

        // Cancelled: nothing registered.
        assert_eq!(reg.add("t", None, Some(&fh())).unwrap(), None);
        assert!(reg.read("t", &s(&picked), "a.txt").is_err());
        // A folder inside a repository: its top level is registered.
        let repo_added = reg.add("t", Some(&picked.join("deep/er")), Some(&fh())).unwrap().expect("added");
        assert_eq!(repo_added.root, s(&picked));
        assert_eq!(repo_added.name, picked.file_name().unwrap().to_string_lossy());
        assert_eq!(reg.read("t", &s(&picked), "a.txt").unwrap().text, TEN);
        assert!(reg.files("t", &s(&picked)).is_ok());
        // Already there: not twice.
        assert!(reg.add("t", Some(&picked), Some(&fh())).unwrap_err().contains("Already"));
        // A tab that was never opened can't add.
        assert!(reg.add("nope", Some(&picked), Some(&fh())).is_err());
        assert!(reg.read("nope", &s(&picked), "a.txt").is_err());

        // The source: trail_add_repo takes no path from the webview and asks
        // the dialog; `add` is called from it alone; nothing else adds.
        let src = include_str!("code_trail.rs").replace("\r\n", "\n");
        let body = &src[..src.find("#[cfg(test)]\nmod tests").expect("the tests module")];
        let at = body.find("pub fn trail_add_repo(").expect("trail_add_repo");
        let params_end = at + body[at..].find(") ->").unwrap();
        // Argument names: what precedes `: ` (the comma in `State<'_, T>` splits a type, not an argument).
        let params = &body[at + "pub fn trail_add_repo(".len()..params_end];
        let names: Vec<&str> = params.split(',').filter_map(|p| p.split_once(": ")).map(|(n, _)| n.trim()).collect();
        assert_eq!(names, vec!["app", "state", "tab_id"], "trail_add_repo's arguments: {params:?}");
        let end = at + body[at..].find("\n}").unwrap();
        assert!(body[at..end].contains("blocking_pick_folder()"), "trail_add_repo does not ask the dialog");
        assert!(body[at..end].contains("state.add("), "trail_add_repo does not call state.add");
        assert_eq!(body.matches(".add(").count(), 1, "add is called from elsewhere");
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(picked).ok();
    }

    #[test]
    fn ar_rejects() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-rej");
        let base = temp("ct2-rej-base");
        let home = base.join("home");
        std::fs::create_dir_all(home.join("plain")).unwrap();
        // Home is a repository (dotfiles), and so is a ~/.claude folder.
        commit_one(&home);
        let claude = home.join(".claude/repo");
        std::fs::create_dir_all(&claude).unwrap();
        commit_one(&claude);
        let upper = home.join(".Claude-Work");
        std::fs::create_dir_all(&upper).unwrap();
        commit_one(&upper);
        let reg = TrailRegistry::default();
        reg.open("t", &dir, &[], Some(&home)).unwrap();

        let not_repo = temp("ct2-rej-plain");
        let err = reg.add("t", Some(&not_repo), Some(&home)).unwrap_err();
        assert_eq!(err, format!("Not a git repository: {}", not_repo.display()));
        let gone = not_repo.join("gone");
        assert!(reg.add("t", Some(&gone), Some(&home)).is_err());
        for (what, p) in [
            ("home", home.clone()),
            ("a folder in home", home.join("plain")),
            ("home's parent", base.clone()),
            ("/", PathBuf::from("/")),
            ("~/.claude/repo", claude.clone()),
            ("~/.Claude-Work", upper.clone()),
        ] {
            let err = reg.add("t", Some(&p), Some(&home)).expect_err(what);
            assert!(err.starts_with("Not added") || err.starts_with("Not a git repository"), "{what}: {err}");
        }
        // A symlinked ~/.claude-x pointing at a repository elsewhere.
        #[cfg(unix)]
        {
            let target = repo("ct2-rej-target");
            std::os::unix::fs::symlink(&target, home.join(".claude-x")).unwrap();
            assert!(reg.add("t", Some(&home.join(".claude-x")), Some(&home)).is_err(), "the link");
            assert!(reg.add("t", Some(&target), Some(&home)).is_err(), "its target");
            assert!(reg.read("t", &s(&target), "a.txt").is_err());
            std::fs::remove_dir_all(target).ok();
        }
        // Home unknown: nothing is added.
        let ok = repo("ct2-rej-ok");
        assert!(reg.add("t", Some(&ok), None).is_err());
        for p in [&home, &claude, &upper, &not_repo, &ok] {
            assert!(reg.read("t", &s(p), "a.txt").is_err(), "{} is registered", p.display());
        }
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(base).ok();
        std::fs::remove_dir_all(not_repo).ok();
        std::fs::remove_dir_all(ok).ok();
    }

    #[test]
    fn ar_restore_revalidates() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-rest");
        let good = repo("ct2-rest-good");
        let was = repo("ct2-rest-was");
        std::fs::remove_dir_all(was.join(".git")).unwrap();
        let gone = temp("ct2-rest-gone");
        std::fs::remove_dir_all(&gone).unwrap();
        let sub = good.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        let home = temp("ct2-rest-home");
        let claude = home.join(".claude/repo");
        std::fs::create_dir_all(&claude).unwrap();
        commit_one(&claude);

        let saved: Vec<String> = [&good, &was, &gone, &sub, &claude, &home].iter().map(|p| s(p)).collect();
        let reg = TrailRegistry::default();
        let opened = reg.open("t", &dir, &saved, Some(&home)).unwrap();
        assert_eq!(opened.added.iter().map(|r| r.root.clone()).collect::<Vec<_>>(), vec![s(&good)]);
        assert_eq!(opened.added_missing, saved[1..].to_vec());
        assert_eq!(reg.read("t", &s(&good), "a.txt").unwrap().text, TEN);
        for p in [&was, &gone, &sub, &claude, &home] {
            assert!(reg.read("t", &s(p), "a.txt").is_err(), "{} is registered", p.display());
        }
        // A refresh with nothing saved drops it.
        reg.open("t", &dir, &[], Some(&home)).unwrap();
        assert!(reg.read("t", &s(&good), "a.txt").is_err());
        // A saved root that is also the folder's own repository is not listed twice.
        let again = reg.open("t", &dir, &[s(&dir)], Some(&home)).unwrap();
        assert!(again.added.is_empty() && again.added_missing.is_empty(), "{:?} {:?}", again.added, again.added_missing);
        for p in [&dir, &good, &was, &home] {
            std::fs::remove_dir_all(p).ok();
        }
    }

    #[test]
    fn ar_remove() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-rm");
        let picked = repo("ct2-rm-picked");
        let reg = TrailRegistry::default();
        let own = reg.open("t", &dir, &[], Some(&fh())).unwrap().own.unwrap().root;
        reg.add("t", Some(&picked), Some(&fh())).unwrap();
        assert!(reg.read("t", &s(&picked), "a.txt").is_ok());
        reg.remove("t", &s(&picked)).unwrap();
        assert!(reg.read("t", &s(&picked), "a.txt").unwrap_err().contains("Not a repository of this Code trail"));
        assert!(reg.files("t", &s(&picked)).is_err());
        // Only an added root can be removed; the folder's own stays.
        assert!(reg.remove("t", &own).is_err());
        assert!(reg.remove("t", &s(&picked)).is_err(), "twice");
        assert!(reg.read("t", &own, "a.txt").is_ok());
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(picked).ok();
    }
}
