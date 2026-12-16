//! Code trail (story CT1): a tab's repositories, and one file of them read
//! whole with its changes against `HEAD` marked. Read-only: git runs only
//! through `git::run` and `git::run_z` (so with `--no-optional-locks` and a
//! time limit), and only the Changes panel's subcommands (`changes.rs`).
//!
//! The roots a tab may read are registered here, per tab id, by `trail_open`
//! from `related_repos`. Every read names its tab and a registered root, and a
//! path that stays inside it. Story CT2 adds roots the user picks in the
//! native folder dialog (opened here, never named by the webview), and a
//! per-root file index for Open path. On restore the webview hands
//! `trail_open` the added roots saved with the tab (`added`); each passes the
//! same checks as `dir` (home, a folder holding home, `~/.claude*` in any
//! case or through a symlink are refused) and must be a repository's top
//! level, so `added` grants nothing that `dir` does not already allow.
//! Contract: `.ade/context/code-trail.md`.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use crate::changes::{count_lines, is_binary, READ_MAX_BYTES};
use crate::changes_search::hunk_header;
use crate::git::{self, GIT};
use crate::related_repos::{is_home_or_claude, related_with, repo_at, toplevel, Repo};
use crate::session_ledger::LedgerRoots;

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

/// A repository of the trail and the ACCESS.md it came from (story CT5a):
/// `via` is relative to the folder (`ACCESS.md` for its own), absolute for
/// the git top level's; null for `own`.
#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TrailRepo {
    pub root: String,
    pub name: String,
    pub branch: String,
    pub via: Option<String>,
}

impl TrailRepo {
    fn of(repo: Repo, via: Option<String>) -> Self {
        TrailRepo { root: repo.root, name: repo.name, branch: repo.branch, via }
    }
}

/// `trail_open`: `related_repos`' answer with hub links (story CT5a), plus
/// the roots added with Add repository that still pass its checks (`added`)
/// and those that no longer do (`added_missing`, as saved; not registered).
/// `hub`: the folder's own ACCESS.md made it a hub and its links were read;
/// `access_files`: every ACCESS.md read, spelled as `via` is (to watch).
#[derive(serde::Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrailRepos {
    pub own: Option<TrailRepo>,
    pub repos: Vec<TrailRepo>,
    pub skipped: Vec<String>,
    pub overflow: Vec<String>,
    pub added: Vec<Repo>,
    pub added_missing: Vec<String>,
    pub hub: bool,
    pub access_files: Vec<String>,
}

/// One tab's readable roots, canonical: the folder's own and linked ones
/// (`linked`), the ones added with Add repository (`added`), and the file
/// index of each root asked for so far.
///
/// Generations, from the registry's `tick`, so a call that was in flight
/// can't undo a later one: `born`, when this list was registered; `dropped`,
/// when each root's index was last dropped (a watcher event, a removal);
/// `removed`, when each added root was last removed. The last two outlive a
/// reopen.
#[derive(Default)]
struct TabRoots {
    linked: Vec<PathBuf>,
    added: Vec<PathBuf>,
    files: HashMap<PathBuf, TrailFiles>,
    born: u64,
    dropped: HashMap<PathBuf, u64>,
    removed: HashMap<PathBuf, u64>,
    /// Story CT9: the repositories of the tab's session edit ledger, each
    /// the top level of a folder that passed `check_added` (not exact), with
    /// the ledger's files there: in a root the tab has only through the
    /// ledger, only those may be read, and never a gitignored one. Replaced
    /// by the ledger watch, kept by a reopen.
    ledger: LedgerRoots,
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
    /// The generation clock; moved forward only with `roots` locked.
    tick: AtomicU64,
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

/// `root`'s files from `git ls-files`: the first `cap` git lists, sorted.
/// Git's output is read as it comes and git is stopped at entry `cap + 1`.
/// Git failing (or giving up at its time limit) is an error, never an empty
/// list.
fn list_files(root: &Path, cap: usize) -> Result<TrailFiles, String> {
    let args = ["ls-files", "--cached", "--others", "--exclude-standard", "-z"];
    let (mut files, capped) =
        git::run_z(GIT, root, &args, cap).ok_or_else(|| format!("Can't list the files of {}", root.display()))?;
    files.sort();
    // An unmerged file is listed once per stage.
    files.dedup();
    Ok(TrailFiles { files, capped })
}

/// A root to add (picked in the dialog, or saved and restored): a folder,
/// not home, not holding home, not in a `~/.claude*` folder (CT1's
/// `is_home_or_claude`, on the path as given, resolved, and its top level),
/// in a git repository. Its top level, canonical. `exact`: the folder must be
/// that top level itself (a restored root, so it can't grow to a parent).
pub(crate) fn check_added(path: &Path, home: Option<&Path>, exact: bool) -> Result<PathBuf, String> {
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
        self.open_with(tab_id, dir, added, home, || {})
    }

    /// `open`, running `during` after the checks and before registering (a
    /// test stands a concurrent call there).
    fn open_with(&self, tab_id: &str, dir: &Path, added: &[String], home: Option<&Path>, during: impl FnOnce()) -> Result<TrailRepos, String> {
        let ticket = self.now();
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
        let found = related_with(&real, home, true);
        let mut related = found.list;
        if related.own.as_ref().is_some_and(|own| is_home_or_claude(Path::new(&own.root), home)) {
            related.own = None;
        }
        let mut tab = TabRoots {
            linked: related.own.iter().chain(related.repos.iter()).map(|r| PathBuf::from(&r.root)).collect(),
            ..TabRoots::default()
        };
        let mut out = TrailRepos {
            own: related.own.map(|r| TrailRepo::of(r, None)),
            repos: related.repos.into_iter().zip(found.via).map(|(r, via)| TrailRepo::of(r, Some(via))).collect(),
            skipped: related.skipped,
            overflow: related.overflow,
            hub: found.hub,
            access_files: found.files,
            ..TrailRepos::default()
        };
        // Git runs with the lock free.
        let mut passed = Vec::new();
        for saved in added {
            match check_added(Path::new(saved), home, true) {
                Ok(top) if tab.has(&top) || passed.iter().any(|(t, _)| t == &top) => {}
                Ok(top) => {
                    let repo = repo_at(&top);
                    passed.push((top, repo));
                }
                Err(_) => out.added_missing.push(saved.clone()),
            }
        }
        during();
        // Registered in one step with the lock held: a root removed since
        // this call began stays removed.
        let mut roots = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        // A newer open registered since this one began: its list is the
        // current one; this older answer registers nothing (story CT5a).
        if roots.get(tab_id).is_some_and(|prev| prev.born > ticket) {
            return Err("Superseded by a newer trail_open".to_string());
        }
        if let Some(prev) = roots.remove(tab_id) {
            tab.dropped = prev.dropped;
            tab.removed = prev.removed;
            tab.ledger = prev.ledger;
        }
        for (top, repo) in passed {
            if tab.removed.get(&top).is_some_and(|&at| at > ticket) {
                continue;
            }
            out.added.push(repo);
            tab.added.push(top);
        }
        tab.born = self.next();
        roots.insert(tab_id.to_string(), tab);
        Ok(out)
    }

    /// The generation clock now.
    fn now(&self) -> u64 {
        self.tick.load(Ordering::SeqCst)
    }

    /// Moves the clock on; called with `roots` locked.
    fn next(&self) -> u64 {
        self.tick.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Whether `tab_id` has an open trail.
    pub fn is_open(&self, tab_id: &str) -> bool {
        self.roots.lock().unwrap_or_else(|e| e.into_inner()).contains_key(tab_id)
    }

    /// Story CT9: replaces the tab's ledger repositories and files with
    /// `roots`, which the caller has passed through `check_added`. False, and
    /// nothing registered, when the tab has no open trail.
    pub fn set_ledger(&self, tab_id: &str, roots: LedgerRoots) -> bool {
        let mut all = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        let Some(tab) = all.get_mut(tab_id) else { return false };
        tab.ledger = roots;
        true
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
        let now = self.next();
        tab.dropped.insert(gone.clone(), now);
        tab.removed.insert(gone, now);
        Ok(())
    }

    /// `root` when it is registered for `tab_id`.
    pub(crate) fn root(&self, tab_id: &str, root: &str) -> Result<PathBuf, String> {
        Ok(self.access(tab_id, root)?.0)
    }

    /// Story IT1: `root` when the tab has it in full (linked or added). A
    /// root it has only through its ledger is refused, as any other is.
    pub(crate) fn full_root(&self, tab_id: &str, root: &str) -> Result<PathBuf, String> {
        match self.access(tab_id, root)? {
            (path, None) => Ok(path),
            (_, Some(_)) => Err(format!("Not a repository of this Code trail: {root}")),
        }
    }

    /// `root` when it is registered for `tab_id`, and what the tab may read
    /// there: None, any file (a linked or added root); else, the root being
    /// the ledger's only, the ledger's files there.
    fn access(&self, tab_id: &str, root: &str) -> Result<(PathBuf, Option<std::collections::BTreeSet<String>>), String> {
        let roots = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        let tab = roots.get(tab_id);
        if let Some(full) = tab.and_then(|t| t.linked.iter().chain(t.added.iter()).find(|r| r.as_os_str() == root)) {
            return Ok((full.clone(), None));
        }
        tab.and_then(|t| t.ledger.iter().find(|(r, _)| r.as_os_str() == root))
            .map(|(r, files)| (r.clone(), Some(files.clone())))
            .ok_or_else(|| format!("Not a repository of this Code trail: {root}"))
    }

    /// A registered root's files, from the cache when it has them. In a root
    /// the tab has only through its ledger: the ledger's files, not ignored.
    pub fn files(&self, tab_id: &str, root: &str) -> Result<TrailFiles, String> {
        self.files_with(tab_id, root, |path| list_files(path, FILES_MAX))
    }

    /// `files`, listing with `list` (a test stands a concurrent call in it).
    fn files_with(&self, tab_id: &str, root: &str, list: impl FnOnce(&Path) -> Result<TrailFiles, String>) -> Result<TrailFiles, String> {
        let (path, only) = self.access(tab_id, root)?;
        if let Some(only) = only {
            // Git runs with the lock free; never cached (the ledger moves).
            let files = only.into_iter().filter(|f| ledger_listed(&path, f)).collect();
            return Ok(TrailFiles { files, capped: false });
        }
        let ticket = {
            let roots = self.roots.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(hit) = roots.get(tab_id).and_then(|t| t.files.get(&path)) {
                return Ok(hit.clone());
            }
            self.now()
        };
        // Git runs with the lock free. The list is kept only if the root is
        // still registered and nothing dropped it (or reopened the tab) since.
        let listed = list(&path)?;
        let mut roots = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        let fresh = |t: &TabRoots| t.has(&path) && t.born <= ticket && t.dropped.get(&path).is_none_or(|&at| at <= ticket);
        if let Some(tab) = roots.get_mut(tab_id).filter(|t| fresh(t)) {
            tab.files.insert(path, listed.clone());
        }
        Ok(listed)
    }

    /// Forgets a registered root's file index: its watcher saw a change.
    pub fn files_drop(&self, tab_id: &str, root: &str) -> Result<(), String> {
        let path = self.root(tab_id, root)?;
        let mut roots = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tab) = roots.get_mut(tab_id) {
            tab.files.remove(&path);
            let now = self.next();
            tab.dropped.insert(path, now);
        }
        Ok(())
    }

    pub fn read(&self, tab_id: &str, root: &str, path: &str) -> Result<TrailFile, String> {
        let (dir, only) = self.access(tab_id, root)?;
        if only.is_some_and(|only| !only.contains(path) || !ledger_listed(&dir, path)) {
            return Err(format!("Not a file this session edited: {path}"));
        }
        read_file(&dir, path)
    }

    pub fn diff_marks(&self, tab_id: &str, root: &str, path: &str) -> Result<Marks, String> {
        Ok(self.read(tab_id, root, path)?.marks)
    }
}

/// Story CT9: whether a ledger file may be read: git lists it as the trail's
/// files are listed (tracked, or untracked and not ignored). Git failing
/// refuses.
fn ledger_listed(root: &Path, rel: &str) -> bool {
    git::run(GIT, root, &["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", rel])
        .is_some_and(|out| out.split('\0').any(|p| p == rel))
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

        // At the cap it stops reading git and says so: the first entries git
        // printed, sorted.
        assert_eq!(FILES_MAX, 50_000);
        let capped = list_files(&dir, 2).unwrap();
        assert_eq!(capped.files.len(), 2);
        assert!(capped.files.is_sorted() && capped.files.iter().all(|f| after.files.contains(f)), "{:?}", capped.files);
        assert!(capped.capped);
        let exact = list_files(&dir, 5).unwrap();
        assert_eq!(exact.files.len(), 5);
        assert!(!exact.capped, "exactly the cap is not over it");
        std::fs::remove_dir_all(dir).ok();
    }

    /// The listing's git output is read as it comes (`git::run_z`), never
    /// held whole by `git::run`.
    #[test]
    fn op_files_streams() {
        let src = include_str!("code_trail.rs").replace("\r\n", "\n");
        let at = src.find("fn list_files(").expect("list_files");
        let end = at + src[at..].find("\n}").unwrap();
        assert!(src[at..end].contains("git::run_z("), "list_files does not stream");
        assert!(!src[at..end].contains("git(root"), "list_files holds git's whole output");
    }

    /// A listing that fails (git gave up, or the folder stopped being a
    /// repository) is an error, and nothing is cached: the next call asks git.
    #[test]
    fn op_files_error_not_cached() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-files-err");
        let reg = TrailRegistry::default();
        let root = reg.open("t", &dir, &[], Some(&fh())).unwrap().own.unwrap().root;
        std::fs::rename(dir.join(".git"), dir.join("git-away")).unwrap();
        let err = reg.files("t", &root).unwrap_err();
        assert!(err.contains("Can't list the files"), "{err}");
        std::fs::rename(dir.join("git-away"), dir.join(".git")).unwrap();
        git::ASKED.with_borrow_mut(|a| a.clear());
        assert_eq!(files_of(&reg, "t", &root).files, vec!["a.txt", "gone.txt"]);
        assert_eq!(git::ASKED.with_borrow(|a| a.len()), 1, "the failure was cached");
        std::fs::remove_dir_all(dir).ok();
    }

    /// The root's watcher event arrives while its listing is in flight: the
    /// listing is answered but not kept, so the next call lists again.
    #[test]
    fn op_files_drop_during_listing() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-files-gen");
        let reg = TrailRegistry::default();
        let root = reg.open("t", &dir, &[], Some(&fh())).unwrap().own.unwrap().root;
        let old = TrailFiles { files: vec!["old.txt".into()], capped: false };
        let got = reg
            .files_with("t", &root, |_| {
                reg.files_drop("t", &root).unwrap();
                Ok(old.clone())
            })
            .unwrap();
        assert_eq!(got, old, "the caller still gets its answer");
        git::ASKED.with_borrow_mut(|a| a.clear());
        assert_eq!(files_of(&reg, "t", &root).files, vec!["a.txt", "gone.txt"]);
        assert_eq!(git::ASKED.with_borrow(|a| a.len()), 1, "the stale list was kept");
        // A drop of another root does not throw this one's listing away.
        let other = repo("ct2-files-gen-other");
        reg.add("t", Some(&other), Some(&fh())).unwrap();
        reg.files_drop("t", &root).unwrap();
        reg.files_with("t", &root, |_| {
            reg.files_drop("t", &s(&other)).unwrap();
            Ok(old.clone())
        })
        .unwrap();
        git::ASKED.with_borrow_mut(|a| a.clear());
        assert_eq!(files_of(&reg, "t", &root), old);
        assert!(git::ASKED.with_borrow(|a| a.is_empty()));
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(other).ok();
    }

    /// An added root is removed and added again while its listing is in
    /// flight: the old list is not kept.
    #[test]
    fn ar_readd_during_listing() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-readd");
        let picked = repo("ct2-readd-picked");
        let reg = TrailRegistry::default();
        reg.open("t", &dir, &[], Some(&fh())).unwrap();
        reg.add("t", Some(&picked), Some(&fh())).unwrap();
        let root = s(&picked);
        reg.files_with("t", &root, |_| {
            reg.remove("t", &root).unwrap();
            reg.add("t", Some(&picked), Some(&fh())).unwrap();
            Ok(TrailFiles { files: vec!["old.txt".into()], capped: false })
        })
        .unwrap();
        assert_eq!(files_of(&reg, "t", &root).files, vec!["a.txt", "gone.txt"]);
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(picked).ok();
    }

    /// A reopen (a restore, a refresh) that was in flight when an added root
    /// was removed does not bring the root back.
    #[test]
    fn ar_remove_during_reopen() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct2-rm-race");
        let picked = repo("ct2-rm-race-picked");
        let reg = TrailRegistry::default();
        reg.open("t", &dir, &[], Some(&fh())).unwrap();
        reg.add("t", Some(&picked), Some(&fh())).unwrap();
        let saved = vec![s(&picked)];
        let reopened = reg
            .open_with("t", &dir, &saved, Some(&fh()), || reg.remove("t", &s(&picked)).unwrap())
            .unwrap();
        assert!(reopened.added.is_empty(), "{:?}", reopened.added);
        assert!(reg.read("t", &s(&picked), "a.txt").is_err(), "the removed root came back");
        // A later reopen that still names it (the user added it again) registers it.
        let again = reg.open("t", &dir, &saved, Some(&fh())).unwrap();
        assert_eq!(again.added.len(), 1);
        assert!(reg.read("t", &s(&picked), "a.txt").is_ok());
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(picked).ok();
    }

    /// `added` (the saved roots `trail_open` re-checks) grants nothing beyond
    /// what `dir` allows: each folder `dir` refuses, `added` refuses too.
    #[test]
    fn ar_added_refuses_what_dir_refuses() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let base = temp("ct2-same");
        let home = base.join("home");
        std::fs::create_dir_all(&home).unwrap();
        commit_one(&home);
        let mut refused = vec![("home", home.clone()), ("home's parent", base.clone())];
        refused.push(("/", home.ancestors().last().unwrap().to_path_buf()));
        for rel in [".claude/repo", ".CLAUDE-work/repo", ".Claude/x"] {
            let p = home.join(rel);
            std::fs::create_dir_all(&p).unwrap();
            commit_one(&p);
            refused.push((rel, p));
        }
        commit_one(&base);
        let elsewhere = temp("ct2-same-dot");
        commit_one(&elsewhere);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&elsewhere, home.join(".claude-link")).unwrap();
            refused.push(("~/.claude-link", home.join(".claude-link")));
            refused.push(("its target", elsewhere.clone()));
        }
        let ok = repo("ct2-same-ok");
        let reg = TrailRegistry::default();
        for (i, (what, p)) in refused.iter().enumerate() {
            let tab = format!("d{i}");
            let as_dir = reg.open(&tab, p, &[], Some(&home));
            assert!(as_dir.is_err(), "{what}: dir is refused");
            let as_added = reg.open(&tab, &ok, &[s(p)], Some(&home)).unwrap();
            assert!(as_added.added.is_empty(), "{what}: added registered {:?}", as_added.added);
            assert_eq!(as_added.added_missing, vec![s(p)], "{what}");
            assert!(reg.read(&tab, &s(p), "a.txt").is_err(), "{what}: readable");
        }
        std::fs::remove_dir_all(base).ok();
        std::fs::remove_dir_all(elsewhere).ok();
        std::fs::remove_dir_all(ok).ok();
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

    /// Story CT9: a repository the session's ledger holds becomes readable for
    /// the tab (registered by the ledger watch), only while the tab is open,
    /// and survives a reopen; never on a closed or unknown tab.
    #[test]
    fn ct9_ledger_roots_readable() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct9-own");
        let other = repo("ct9-other");
        let reg = TrailRegistry::default();
        let a: LedgerRoots = [(other.clone(), ["a.txt".to_string()].into())].into();
        assert!(!reg.set_ledger("t", a.clone()), "not open: nothing registered");
        reg.open("t", &dir, &[], Some(&fh())).unwrap();
        assert!(reg.is_open("t"));
        assert!(reg.read("t", &s(&other), "a.txt").is_err(), "not before the ledger names it");
        assert!(reg.set_ledger("t", a));
        assert!(reg.read("t", &s(&other), "a.txt").is_ok());
        assert!(reg.read("u", &s(&other), "a.txt").is_err(), "another tab");
        reg.open("t", &dir, &[], Some(&fh())).unwrap();
        assert!(reg.read("t", &s(&other), "a.txt").is_ok(), "kept by a reopen");
        reg.set_ledger("t", LedgerRoots::new());
        assert!(reg.read("t", &s(&other), "a.txt").is_err(), "replaced, not added to");
        reg.close("t");
        assert!(!reg.is_open("t"));
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(other).ok();
    }

    /// Story CT9 (adversarial review): a repository only the ledger brought in
    /// is readable only for the ledger's own files there, and never a
    /// gitignored one; a root the trail already had keeps its full access.
    #[test]
    fn ct9_ledger_root_only_its_files() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("ct9-own2");
        let other = repo("ct9-only");
        write(&other, ".gitignore", ".env\n");
        write(&other, ".env", "SECRET=x\n");
        write(&other, "b.txt", "b\n");
        let reg = TrailRegistry::default();
        reg.open("t", &dir, &[], Some(&fh())).unwrap();
        let only = |root: &Path, files: &[&str]| -> LedgerRoots {
            [(root.to_path_buf(), files.iter().map(|f| f.to_string()).collect())].into()
        };
        assert!(reg.set_ledger("t", only(&other, &["a.txt", ".env"])));
        assert!(reg.read("t", &s(&other), "a.txt").is_ok());
        assert!(reg.diff_marks("t", &s(&other), "a.txt").is_ok());
        assert!(reg.read("t", &s(&other), "b.txt").is_err(), "a file the ledger doesn't hold");
        assert!(reg.read("t", &s(&other), "gone.txt").is_err(), "a tracked file the ledger doesn't hold");
        assert!(reg.diff_marks("t", &s(&other), "b.txt").is_err());
        assert!(reg.read("t", &s(&other), ".env").is_err(), "gitignored, even when edited");
        assert!(reg.diff_marks("t", &s(&other), ".env").is_err());
        assert_eq!(reg.files("t", &s(&other)).unwrap().files, vec!["a.txt".to_string()], "the list: its files only");
        // The folder's own repository is unchanged, also when the ledger names it.
        assert!(reg.set_ledger("t", only(&dir, &["a.txt"])));
        assert!(reg.read("t", &s(&dir), "gone.txt").is_ok());
        assert!(reg.files("t", &s(&dir)).unwrap().files.contains(&"gone.txt".to_string()));
        reg.close("t");
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(other).ok();
    }

    // Story CT5a: hub links.

    /// An ACCESS.md whose `## Code` table names `cells` as checkouts.
    fn access(cells: &[String]) -> String {
        let mut t = "# Access\n\n## Code\n| Repo | Checkout |\n|---|---|\n".to_string();
        for c in cells {
            t.push_str(&format!("| x | {c} |\n"));
        }
        t
    }

    /// A git repository with no commit: enough to be listed and registered.
    fn bare(name: &str) -> PathBuf {
        let dir = temp(name);
        sh_git(&dir, &["init", "-q", "-b", "main"]);
        dir
    }

    fn roots_of(r: &TrailRepos) -> Vec<String> {
        r.repos.iter().map(|x| x.root.clone()).collect()
    }

    fn vias(r: &TrailRepos) -> Vec<Option<String>> {
        r.repos.iter().map(|x| x.via.clone()).collect()
    }

    fn some(v: &[&str]) -> Vec<Option<String>> {
        v.iter().map(|x| Some(x.to_string())).collect()
    }

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    fn not_registered(reg: &TrailRegistry, tab: &str, root: &Path) {
        let err = reg.read(tab, &s(root), "a.txt").unwrap_err();
        assert!(err.contains("Not a repository of this Code trail"), "{}: {err}", root.display());
    }

    /// AC1: a hub's own ACCESS.md, then `projects/*` and `ops/*` sorted by
    /// bytes, each repo with the file it came from; a repo named twice keeps
    /// the first.
    #[test]
    fn ct5a_hub_links() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let hub = temp("ct5a-hub");
        let (top, a, b, c) = (bare("ct5a-top"), bare("ct5a-a"), bare("ct5a-b"), bare("ct5a-c"));
        write(&hub, "ACCESS.md", &access(&[s(&top)]));
        write(&hub, "projects/b/ACCESS.md", &access(&[s(&b), s(&top)]));
        write(&hub, "projects/a/ACCESS.md", &access(&[s(&a)]));
        write(&hub, "ops/c/ACCESS.md", &access(&[s(&c), s(&a), s(&b)]));
        let reg = TrailRegistry::default();
        let r = reg.open("t", &hub, &[], Some(&fh())).unwrap();
        assert_eq!(roots_of(&r), vec![s(&top), s(&a), s(&b), s(&c)]);
        assert_eq!(vias(&r), some(&["ACCESS.md", "projects/a/ACCESS.md", "projects/b/ACCESS.md", "ops/c/ACCESS.md"]));
        assert!(r.hub);
        assert_eq!(r.access_files, strings(&["ACCESS.md", "projects/a/ACCESS.md", "projects/b/ACCESS.md", "ops/c/ACCESS.md"]));
        for root in [&top, &a, &b, &c] {
            assert!(reg.files("t", &s(root)).is_ok(), "{}", root.display());
        }
        // The shape the webview gets: `via` on each repo, `null` on `own`.
        let json = serde_json::to_value(&r).unwrap();
        assert_eq!(json["repos"][1]["via"], "projects/a/ACCESS.md");
        assert_eq!(json["hub"], true);
        assert_eq!(json["accessFiles"][0], "ACCESS.md");
        // Names sort by bytes, not naturally: `10` before `9`.
        write(&hub, "projects/9/ACCESS.md", &access(&[s(&c)]));
        write(&hub, "projects/10/ACCESS.md", &access(&[s(&c)]));
        let r = reg.open("t", &hub, &[], Some(&fh())).unwrap();
        assert_eq!(roots_of(&r), vec![s(&top), s(&c), s(&a), s(&b)]);
        assert_eq!(vias(&r), some(&["ACCESS.md", "projects/10/ACCESS.md", "projects/a/ACCESS.md", "projects/b/ACCESS.md"]));
        assert_eq!(r.access_files[1..3], strings(&["projects/10/ACCESS.md", "projects/9/ACCESS.md"]));
        for d in [hub, top, a, b, c] {
            std::fs::remove_dir_all(d).ok();
        }
    }

    /// AC2: no ACCESS.md of its own, no hub links; a hub outside git still
    /// lists them; a hub in git has `own` with `via: null`.
    #[test]
    fn ct5a_not_a_hub() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let plain = temp("ct5a-plain");
        let a = bare("ct5a-na-a");
        write(&plain, "projects/a/ACCESS.md", &access(&[s(&a)]));
        let reg = TrailRegistry::default();
        let r = reg.open("t", &plain, &[], Some(&fh())).unwrap();
        assert!(r.repos.is_empty(), "{:?}", r.repos);
        assert!(!r.hub);
        assert!(r.access_files.is_empty(), "{:?}", r.access_files);
        not_registered(&reg, "t", &a);
        // A symlinked ACCESS.md of its own does not make a hub.
        #[cfg(unix)]
        {
            let elsewhere = temp("ct5a-plain-else");
            write(&elsewhere, "ACCESS.md", "# Access\n");
            std::os::unix::fs::symlink(elsewhere.join("ACCESS.md"), plain.join("ACCESS.md")).unwrap();
            let r = reg.open("t", &plain, &[], Some(&fh())).unwrap();
            assert!(!r.hub && r.repos.is_empty(), "{:?}", r.repos);
            not_registered(&reg, "t", &a);
            std::fs::remove_file(plain.join("ACCESS.md")).unwrap();
            std::fs::remove_dir_all(elsewhere).ok();
        }
        // Its own ACCESS.md makes it a hub; not a repository: `own` null.
        write(&plain, "ACCESS.md", "# Access\n");
        let r = reg.open("t", &plain, &[], Some(&fh())).unwrap();
        assert!(r.hub && r.own.is_none());
        assert_eq!(roots_of(&r), vec![s(&a)]);
        assert!(reg.files("t", &s(&a)).is_ok());
        // A hub that is a repository: `own` first, `via: null`.
        let git_hub = bare("ct5a-github");
        write(&git_hub, "ACCESS.md", "# Access\n");
        write(&git_hub, "projects/a/ACCESS.md", &access(&[s(&a)]));
        let r = reg.open("g", &git_hub, &[], Some(&fh())).unwrap();
        let own = r.own.as_ref().expect("its own repository");
        assert_eq!((own.root.clone(), own.via.clone()), (s(&git_hub), None));
        assert_eq!(serde_json::to_value(&r).unwrap()["own"]["via"], serde_json::Value::Null);
        assert_eq!(vias(&r), some(&["projects/a/ACCESS.md"]));
        for d in [plain, a, git_hub] {
            std::fs::remove_dir_all(d).ok();
        }
    }

    /// AC3: what the hub scan never reads.
    #[cfg(unix)]
    #[test]
    fn ct5a_bounds() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        use std::os::unix::fs::symlink;
        let hub = temp("ct5a-bounds");
        let elsewhere = temp("ct5a-bounds-else");
        let names = ["sub", "file", "hidden", "big", "deep", "ops", "ok", "edge"];
        let r: HashMap<&str, PathBuf> = names.iter().map(|n| (*n, bare(&format!("ct5a-b-{n}")))).collect();
        write(&hub, "ACCESS.md", "# Access\n");
        // A symlinked sub-folder.
        write(&elsewhere, "sub/ACCESS.md", &access(&[s(&r["sub"])]));
        std::fs::create_dir_all(hub.join("projects")).unwrap();
        symlink(elsewhere.join("sub"), hub.join("projects/s")).unwrap();
        // A symlinked ACCESS.md.
        write(&elsewhere, "file.md", &access(&[s(&r["file"])]));
        std::fs::create_dir_all(hub.join("projects/l")).unwrap();
        symlink(elsewhere.join("file.md"), hub.join("projects/l/ACCESS.md")).unwrap();
        // A hidden folder.
        write(&hub, "projects/.hidden/ACCESS.md", &access(&[s(&r["hidden"])]));
        // Over 64 KiB; and exactly 64 KiB, which is read.
        let mut big = access(&[s(&r["big"])]);
        big.push_str(&" ".repeat(64 * 1024));
        write(&hub, "projects/big/ACCESS.md", &big);
        let mut edge = access(&[s(&r["edge"])]);
        edge.push_str(&" ".repeat(64 * 1024 - edge.len()));
        assert_eq!(edge.len(), 64 * 1024);
        write(&hub, "projects/edge/ACCESS.md", &edge);
        // Deeper than `projects/*/`.
        write(&hub, "projects/d/deep/ACCESS.md", &access(&[s(&r["deep"])]));
        // A symlinked `ops/`.
        write(&elsewhere, "ops/o/ACCESS.md", &access(&[s(&r["ops"])]));
        symlink(elsewhere.join("ops"), hub.join("ops")).unwrap();
        write(&hub, "projects/ok/ACCESS.md", &access(&[s(&r["ok"])]));
        let reg = TrailRegistry::default();
        let got = reg.open("t", &hub, &[], Some(&fh())).unwrap();
        assert_eq!(roots_of(&got), vec![s(&r["edge"]), s(&r["ok"])]);
        assert_eq!(got.access_files, strings(&["ACCESS.md", "projects/edge/ACCESS.md", "projects/ok/ACCESS.md"]));
        for n in ["sub", "file", "hidden", "big", "deep", "ops"] {
            not_registered(&reg, "t", &r[n]);
        }
        // A symlinked `projects/`.
        let hub2 = temp("ct5a-bounds2");
        write(&hub2, "ACCESS.md", "# Access\n");
        write(&elsewhere, "projects/p/ACCESS.md", &access(&[s(&r["sub"])]));
        symlink(elsewhere.join("projects"), hub2.join("projects")).unwrap();
        let got = reg.open("t2", &hub2, &[], Some(&fh())).unwrap();
        assert!(got.repos.is_empty(), "{:?}", got.repos);
        not_registered(&reg, "t2", &r["sub"]);
        // At most 64 files: the 65th (by name) is not read.
        let many = temp("ct5a-many");
        let last = bare("ct5a-b-65th");
        write(&many, "ACCESS.md", "# Access\n");
        for i in 0..65 {
            let text = if i == 64 { access(&[s(&last)]) } else { "# Access\n".to_string() };
            write(&many, &format!("projects/f{i:02}/ACCESS.md"), &text);
        }
        let got = reg.open("t3", &many, &[], Some(&fh())).unwrap();
        assert!(got.repos.is_empty(), "{:?}", got.repos);
        assert_eq!(got.access_files.len(), 65, "its own and 64 more");
        assert!(!got.access_files.contains(&"projects/f64/ACCESS.md".to_string()));
        not_registered(&reg, "t3", &last);
        // The cap counts files opened, not files that parsed: 100 files that
        // are not UTF-8, sorted before `z`, use it up.
        let junk = temp("ct5a-junk");
        let z = bare("ct5a-b-z");
        write(&junk, "ACCESS.md", "# Access\n");
        for i in 0..100 {
            std::fs::create_dir_all(junk.join(format!("projects/j{i:03}"))).unwrap();
            std::fs::write(junk.join(format!("projects/j{i:03}/ACCESS.md")), [0xff, 0xfe, 0x00, 0xc3]).unwrap();
        }
        write(&junk, "projects/z/ACCESS.md", &access(&[s(&z)]));
        let got = reg.open("t4", &junk, &[], Some(&fh())).unwrap();
        assert!(got.repos.is_empty(), "{:?}", got.repos);
        assert_eq!(got.access_files, strings(&["ACCESS.md"]));
        not_registered(&reg, "t4", &z);
        std::fs::remove_dir_all(junk).ok();
        std::fs::remove_dir_all(z).ok();
        for d in [hub, hub2, elsewhere, many, last] {
            std::fs::remove_dir_all(d).ok();
        }
        for d in r.into_values() {
            std::fs::remove_dir_all(d).ok();
        }
    }

    /// AC4: rows naming home, `~/.claude*` (any case), a symlink into it, or
    /// `..` up to home are not registered; neither is `own` there; and
    /// `trail_open` refuses those folders and a file.
    #[cfg(unix)]
    #[test]
    fn ct5a_exclusions() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let home = temp("ct5a-home");
        commit_one(&home); // Home is a repository (dotfiles).
        let claude = home.join(".claude");
        std::fs::create_dir_all(&claude).unwrap();
        commit_one(&claude);
        let upper = home.join(".CLAUDE-work/x");
        std::fs::create_dir_all(&upper).unwrap();
        commit_one(&upper);
        // `~/.CLAUDE/x`: in `~/.claude` on a volume that ignores case, its own
        // folder on one that doesn't; a repository either way.
        let shout = home.join(".CLAUDE/x");
        std::fs::create_dir_all(&shout).unwrap();
        commit_one(&shout);
        let link = temp("ct5a-link");
        std::fs::remove_dir_all(&link).unwrap();
        std::os::unix::fs::symlink(&claude, &link).unwrap();
        let ok = repo("ct5a-ok");
        let hub = home.join("hub");
        write(&hub, "ACCESS.md", &access(&["~".to_string(), "~/.claude".to_string()]));
        let rows = ["~/.CLAUDE/x".to_string(), "~/.CLAUDE-work/x".to_string(), "../../..".to_string(), s(&link), s(&ok)];
        write(&hub, "projects/a/ACCESS.md", &access(&rows));
        let reg = TrailRegistry::default();
        let got = reg.open("t", &hub, &[], Some(&home)).unwrap();
        assert!(got.own.is_none(), "home's repository is not this folder's: {:?}", got.own);
        assert_eq!(roots_of(&got), vec![s(&ok)]);
        assert!(got.overflow.is_empty(), "{:?}", got.overflow);
        assert_eq!(reg.read("t", &s(&ok), "a.txt").unwrap().text, TEN);
        for root in [&home, &claude, &shout, &upper, &link] {
            not_registered(&reg, "t", root);
        }
        // `trail_open` itself: home, `~/.claude`, `..` up to home, a file.
        for (tab, dir) in [("h1", home.clone()), ("h2", claude.clone()), ("h3", hub.join("../")), ("h4", hub.join("projects/a/../../.."))] {
            let err = reg.open(tab, &dir, &[], Some(&home)).unwrap_err();
            assert!(err.contains("Not opened"), "{tab}: {err}");
            assert!(!reg.is_open(tab), "{tab}");
        }
        let err = reg.open("h5", &hub.join("ACCESS.md"), &[], Some(&home)).unwrap_err();
        assert!(err.contains("Not a directory"), "{err}");
        // A hub outside home whose own repository is in `~/.claude*`.
        let outside = temp("ct5a-own-out");
        std::fs::write(outside.join(".git"), format!("gitdir: {}\n", upper.join(".git").display())).unwrap();
        sh_git(&upper, &["config", "core.worktree", &s(&upper)]);
        write(&outside, "ACCESS.md", &access(&[s(&ok)]));
        let got = reg.open("o", &outside, &[], Some(&home)).unwrap();
        assert!(got.own.is_none(), "{:?}", got.own);
        not_registered(&reg, "o", &upper);
        for d in [home, link, ok, outside] {
            std::fs::remove_dir_all(&d).ok();
            std::fs::remove_file(&d).ok();
        }
    }

    /// AC5: opening again rebuilds the linked roots from the files now; a
    /// root added with Add repository survives.
    #[test]
    fn ct5a_refresh() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let hub = temp("ct5a-refresh");
        let (a, b, extra) = (repo("ct5a-r-a"), repo("ct5a-r-b"), repo("ct5a-r-extra"));
        write(&hub, "ACCESS.md", "# Access\n");
        write(&hub, "projects/a/ACCESS.md", &access(&[s(&a), s(&b)]));
        let reg = TrailRegistry::default();
        let added = [s(&extra)];
        reg.open("t", &hub, &added, Some(&fh())).unwrap();
        for root in [&a, &b, &extra] {
            assert!(reg.read("t", &s(root), "a.txt").is_ok(), "{}", root.display());
        }
        write(&hub, "projects/a/ACCESS.md", &access(&[s(&b)]));
        let got = reg.open("t", &hub, &added, Some(&fh())).unwrap();
        assert_eq!(roots_of(&got), vec![s(&b)]);
        not_registered(&reg, "t", &a);
        assert!(reg.read("t", &s(&b), "a.txt").is_ok());
        assert!(reg.read("t", &s(&extra), "a.txt").is_ok(), "an added root survives");
        // An older open that finishes last is refused: it never brings back a
        // row a newer open dropped.
        write(&hub, "projects/a/ACCESS.md", &access(&[s(&a), s(&b)]));
        reg.open("t", &hub, &added, Some(&fh())).unwrap();
        let err = reg
            .open_with("t", &hub, &added, Some(&fh()), || {
                write(&hub, "projects/a/ACCESS.md", &access(&[s(&b)]));
                reg.open("t", &hub, &added, Some(&fh())).unwrap();
            })
            .unwrap_err();
        assert_eq!(err, "Superseded by a newer trail_open");
        not_registered(&reg, "t", &a);
        assert!(reg.read("t", &s(&b), "a.txt").is_ok());
        assert!(reg.read("t", &s(&extra), "a.txt").is_ok());
        for d in [hub, a, b, extra] {
            std::fs::remove_dir_all(d).ok();
        }
    }

    /// AC6: a root found through `projects/a/ACCESS.md` reads; nothing else.
    #[test]
    fn ct5a_registry_hub() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let hub = temp("ct5a-reg");
        let (a, hidden, never) = (repo("ct5a-reg-a"), repo("ct5a-reg-hidden"), repo("ct5a-reg-never"));
        write(&hub, "ACCESS.md", "# Access\n");
        write(&hub, "projects/a/ACCESS.md", &access(&[s(&a), s(&hub.join("missing"))]));
        write(&hub, "projects/.h/ACCESS.md", &access(&[s(&hidden)]));
        let reg = TrailRegistry::default();
        let got = reg.open("t", &hub, &[], Some(&fh())).unwrap();
        assert_eq!(roots_of(&got), vec![s(&a)]);
        assert_eq!(got.skipped, vec![s(&hub.join("missing"))]);
        assert_eq!(reg.read("t", &s(&a), "a.txt").unwrap().text, TEN);
        assert!(reg.read("t", &s(&a), "../ct5a-reg-never/a.txt").is_err());
        for root in [&hidden, &never, &hub, &hub.join("projects/a"), &hub.join("missing")] {
            not_registered(&reg, "t", root);
        }
        not_registered(&reg, "other-tab", &a);
        for d in [hub, a, hidden, never] {
            std::fs::remove_dir_all(d).ok();
        }
    }

    /// AC8: 14 linked repositories give 12 and 2 in `overflow`, in the fixed
    /// order; an overflowed root is not registered.
    #[test]
    fn ct5a_overflow() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let hub = temp("ct5a-over");
        let all: Vec<PathBuf> = (0..14).map(|i| bare(&format!("ct5a-over-{i:02}"))).collect();
        let cells = |r: std::ops::Range<usize>| all[r].iter().map(|p| s(p)).collect::<Vec<_>>();
        write(&hub, "ACCESS.md", &access(&cells(0..4)));
        write(&hub, "ops/z/ACCESS.md", &access(&cells(10..14)));
        write(&hub, "projects/a/ACCESS.md", &access(&cells(4..10)));
        let reg = TrailRegistry::default();
        let got = reg.open("t", &hub, &[], Some(&fh())).unwrap();
        assert_eq!(roots_of(&got), cells(0..12));
        assert_eq!(got.overflow, cells(12..14));
        assert_eq!(vias(&got)[11], Some("ops/z/ACCESS.md".to_string()));
        not_registered(&reg, "t", &all[12]);
        not_registered(&reg, "t", &all[13]);
        std::fs::remove_dir_all(hub).ok();
        for d in all {
            std::fs::remove_dir_all(d).ok();
        }
    }

    /// Story HP1, AC8: the Projects group adds no root. After `trail_open` on
    /// a hub and `set_ledger`, the tab holds CT5a's linked roots, no added
    /// ones, and the ledger's, as before the story; a repository no ACCESS.md
    /// names, an overflowed one and a project's folder still read as
    /// unregistered.
    #[test]
    fn hp1_no_new_roots() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let hub = temp("hp1-hub");
        let (top, a, b, led, never) = (repo("hp1-top"), repo("hp1-a"), repo("hp1-b"), repo("hp1-led"), repo("hp1-never"));
        let ops: Vec<PathBuf> = (0..10).map(|i| bare(&format!("hp1-ops-{i:02}"))).collect();
        write(&hub, "ACCESS.md", &access(&[s(&top)]));
        write(&hub, "projects/a/ACCESS.md", &access(&[s(&a)]));
        write(&hub, "projects/b/ACCESS.md", &access(&[s(&b)]));
        write(&hub, "ops/z/ACCESS.md", &access(&ops.iter().map(|p| s(p)).collect::<Vec<_>>()));
        let reg = TrailRegistry::default();
        let got = reg.open("t", &hub, &[], Some(&fh())).unwrap();
        assert!(got.hub);
        let mut linked = vec![s(&top), s(&a), s(&b)];
        linked.extend(ops[..9].iter().map(|p| s(p)));
        assert_eq!(roots_of(&got), linked);
        assert_eq!(got.overflow, vec![s(&ops[9])]);
        let ledger: LedgerRoots = [(a.clone(), ["a.txt".to_string()].into()), (led.clone(), ["a.txt".to_string()].into())].into();
        assert!(reg.set_ledger("t", ledger));
        {
            let roots = reg.roots.lock().unwrap();
            assert_eq!(roots.keys().collect::<Vec<_>>(), vec!["t"], "no other tab");
            let tab = &roots["t"];
            assert_eq!(tab.linked.iter().map(|p| s(p)).collect::<Vec<_>>(), linked, "CT5a's linked roots, no more");
            assert!(tab.added.is_empty(), "nothing added");
            assert_eq!(tab.ledger.keys().cloned().collect::<Vec<_>>(), vec![a.clone(), led.clone()], "the ledger's roots");
        }
        // A linked project reads any file; a root only the ledger brings, its files only.
        assert!(reg.read("t", &s(&b), "gone.txt").is_ok());
        assert!(reg.read("t", &s(&led), "a.txt").is_ok());
        assert!(reg.read("t", &s(&led), "gone.txt").is_err());
        for root in [&never, &ops[9], &hub.join("projects/a"), &hub] {
            not_registered(&reg, "t", root);
        }
        reg.close("t");
        for d in [hub, top, a, b, led, never] {
            std::fs::remove_dir_all(d).ok();
        }
        for d in ops {
            std::fs::remove_dir_all(d).ok();
        }
    }
}
