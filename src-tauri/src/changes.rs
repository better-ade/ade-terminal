//! The Changes panel (story CV1): what changed in a repository's working tree
//! against `HEAD`, and one file's two sides for the diff view. Read-only: git
//! runs only through `git::run` (so with `--no-optional-locks` and a time
//! limit), and only `status`, `diff`, `show`, `rev-parse` and `ls-files`.

use crate::git::{self, GIT};
use std::path::{Component, Path};

/// The git subcommands CV1 runs. `cv_git_read_only` checks every call.
#[cfg(test)]
const SUBCOMMANDS: &[&str] = &["status", "diff", "show", "rev-parse", "ls-files"];

/// A diff side longer than this is cut to it, and the diff says so.
pub const DIFF_MAX_LINES: usize = 5000;

#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
    pub mtime_ms: Option<u64>,
    /// Story RC1: the file's birth time; None for a deleted file and where the
    /// filesystem gives none.
    pub created_ms: Option<u64>,
}

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub root: String,
    pub name: String,
    pub branch: String,
    pub files: Vec<ChangedFile>,
}

#[derive(serde::Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub original: String,
    pub modified: String,
    pub binary: bool,
    pub truncated: bool,
    pub lines: usize,
}

/// At most this much of a working-tree file is read, for counting or showing.
pub(crate) const READ_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// Git's own test for binary: a NUL in the first 8,000 bytes.
const BINARY_SNIFF_BYTES: usize = 8000;
/// The ignored entries handed to the watch, at most.
const IGNORED_MAX: usize = 2000;

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    git::run(GIT, dir, args)
}

pub(crate) fn is_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(BINARY_SNIFF_BYTES)].contains(&0)
}

/// The start of a working-tree file, or None when it can't be read.
pub(crate) fn read_head(path: &Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(path).ok()?.take(READ_MAX_BYTES).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

pub(crate) fn count_lines(text: &[u8]) -> u64 {
    let newlines = text.iter().filter(|&&b| b == b'\n').count() as u64;
    newlines + u64::from(!text.is_empty() && text.last() != Some(&b'\n'))
}

fn mtime_ms(path: &Path) -> Option<u64> {
    let modified = std::fs::symlink_metadata(path).ok()?.modified().ok()?;
    Some(modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// Story RC1: the birth time, or None where the filesystem has none.
fn created_ms(path: &Path) -> Option<u64> {
    let created = std::fs::symlink_metadata(path).ok()?.created().ok()?;
    Some(created.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// A repository-relative path that stays inside the repository.
pub(crate) fn inside(root: &Path, rel: &str) -> Result<std::path::PathBuf, String> {
    let p = Path::new(rel);
    if rel.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("Not a path in the repository: {rel}"));
    }
    Ok(root.join(p))
}

/// One entry of `git status --porcelain=v2 -z`: its path, the path it was
/// renamed from, and its CV1 status letter.
fn parse_status(out: &str) -> (String, Vec<(String, Option<String>, &'static str)>) {
    let mut branch = String::new();
    let mut entries = Vec::new();
    let mut tokens = out.split('\0');
    while let Some(t) = tokens.next() {
        if let Some(head) = t.strip_prefix("# branch.head ") {
            branch = head.to_string();
        } else if let Some(rest) = t.strip_prefix("1 ") {
            // XY sub mH mI mW hH hI path
            let f: Vec<&str> = rest.splitn(8, ' ').collect();
            if f.len() == 8 {
                let xy = f[0].as_bytes();
                let status = if xy[0] == b'A' {
                    "A"
                } else if xy.contains(&b'D') {
                    "D"
                } else {
                    "M"
                };
                entries.push((f[7].to_string(), None, status));
            }
        } else if let Some(rest) = t.strip_prefix("2 ") {
            // XY sub mH mI mW hH hI Xscore path, then the original path.
            let f: Vec<&str> = rest.splitn(9, ' ').collect();
            let orig = tokens.next().unwrap_or("").to_string();
            if f.len() == 9 {
                let copy = f[7].starts_with('C');
                entries.push((f[8].to_string(), (!copy).then_some(orig), if copy { "A" } else { "R" }));
            }
        } else if let Some(rest) = t.strip_prefix("u ") {
            // XY sub m1 m2 m3 mW h1 h2 h3 path
            if let Some(path) = rest.splitn(10, ' ').nth(9) {
                entries.push((path.to_string(), None, "M"));
            }
        } else if let Some(path) = t.strip_prefix("? ") {
            entries.push((path.to_string(), None, "A"));
        }
    }
    (branch, entries)
}

/// `git diff --numstat -z`: path -> (added, removed), None for a binary file.
fn parse_numstat(out: &str) -> std::collections::HashMap<String, Option<(u64, u64)>> {
    let mut counts = std::collections::HashMap::new();
    let mut tokens = out.split('\0');
    while let Some(t) = tokens.next() {
        let mut f = t.splitn(3, '\t');
        let (Some(a), Some(r), Some(path)) = (f.next(), f.next(), f.next()) else { continue };
        // A rename: an empty path, then the old and the new path.
        let path = if path.is_empty() {
            let _old = tokens.next();
            tokens.next().unwrap_or("").to_string()
        } else {
            path.to_string()
        };
        let n = match (a.parse::<u64>(), r.parse::<u64>()) {
            (Ok(a), Ok(r)) => Some((a, r)),
            _ => None,
        };
        counts.insert(path, n);
    }
    counts
}

/// The working tree's changes against `HEAD`, or None outside a repository.
#[tauri::command(async)]
pub fn changes_status(dir: String) -> Result<Option<Changes>, String> {
    let dir = Path::new(&dir);
    if !dir.is_dir() {
        return Err(format!("Not a directory: {}", dir.display()));
    }
    let Some(top) = git(dir, &["rev-parse", "--show-toplevel"]) else { return Ok(None) };
    let root = std::path::PathBuf::from(top.trim_end_matches(['\n', '\r']));
    let status = git(&root, &["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"])
        .ok_or_else(|| "git status failed".to_string())?;
    let (branch, entries) = parse_status(&status);
    // No commit yet: there is no HEAD to count against, and the files' own
    // lines are counted below.
    let counts = git(&root, &["diff", "--numstat", "-z", "-M", "--no-ext-diff", "HEAD"])
        .map(|out| parse_numstat(&out))
        .unwrap_or_default();

    let files = entries
        .into_iter()
        .map(|(path, old_path, status)| {
            let abs = root.join(&path);
            let (added, removed, binary) = match counts.get(&path) {
                Some(Some((a, r))) => (*a, *r, false),
                Some(None) => (0, 0, true),
                // Untracked (or added with no HEAD): every line is new.
                None if status == "A" => match read_head(&abs) {
                    Some(bytes) if is_binary(&bytes) => (0, 0, true),
                    Some(bytes) => (count_lines(&bytes), 0, false),
                    None => (0, 0, false),
                },
                None => (0, 0, false),
            };
            ChangedFile {
                mtime_ms: if status == "D" { None } else { mtime_ms(&abs) },
                created_ms: if status == "D" { None } else { created_ms(&abs) },
                path,
                old_path,
                status: status.to_string(),
                added,
                removed,
                binary,
            }
        })
        .collect();

    Ok(Some(Changes {
        name: root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        root: root.to_string_lossy().into_owned(),
        branch,
        files,
    }))
}

/// The ignored files and folders (folders end in `/`), relative to `root`:
/// the watch leaves them out, so a build doesn't refresh the list.
#[tauri::command(async)]
pub fn changes_ignored(root: String) -> Vec<String> {
    git(Path::new(&root), &["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"])
        .map(|out| out.split('\0').filter(|s| !s.is_empty()).take(IGNORED_MAX).map(str::to_string).collect())
        .unwrap_or_default()
}

/// The first `max` lines of `text`, and how many it has.
fn cut(text: String, max: usize) -> (String, usize) {
    let lines = text.lines().count();
    if lines <= max {
        return (text, lines);
    }
    let end = text.match_indices('\n').nth(max - 1).map_or(text.len(), |(i, _)| i + 1);
    (text[..end].to_string(), lines)
}

/// One file's two sides: `HEAD`'s (empty for an added file) and the working
/// tree's (empty for a deleted one).
#[tauri::command(async)]
pub fn changes_diff(root: String, path: String, old_path: Option<String>, status: String) -> Result<FileDiff, String> {
    let root = Path::new(&root);
    let abs = inside(root, &path)?;
    let head_path = old_path.as_deref().unwrap_or(&path);
    inside(root, head_path)?;

    let original = if status == "A" {
        Vec::new()
    } else {
        git(root, &["show", &format!("HEAD:{head_path}")]).unwrap_or_default().into_bytes()
    };
    let modified = if status == "D" { Vec::new() } else { read_head(&abs).unwrap_or_default() };
    if is_binary(&original) || is_binary(&modified) {
        return Ok(FileDiff { binary: true, ..FileDiff::default() });
    }
    let (original, a) = cut(String::from_utf8_lossy(&original).into_owned(), DIFF_MAX_LINES);
    let (modified, b) = cut(String::from_utf8_lossy(&modified).into_owned(), DIFF_MAX_LINES);
    let lines = a.max(b);
    Ok(FileDiff { original, modified, binary: false, truncated: lines > DIFF_MAX_LINES, lines })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::process::Command;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-cv1-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // The resolved spelling (/private/var on macOS), as git reports it.
        std::fs::canonicalize(&dir).unwrap()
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

    /// A repository with one commit holding keep.txt (3 lines), gone.txt (2),
    /// old.txt (2) and pic.bin (binary).
    fn repo(name: &str) -> PathBuf {
        let dir = temp(name);
        sh_git(&dir, &["init", "-q", "-b", "main"]);
        write(&dir, "keep.txt", "a\nb\nc\n");
        write(&dir, "gone.txt", "x\ny\n");
        write(&dir, "old.txt", "one\ntwo\n");
        std::fs::write(dir.join("pic.bin"), [0u8, 1, 2, 3, 0, 9]).unwrap();
        sh_git(&dir, &["add", "-A"]);
        sh_git(&dir, &["commit", "-q", "-m", "first"]);
        dir
    }

    fn file<'a>(c: &'a Changes, path: &str) -> &'a ChangedFile {
        c.files.iter().find(|f| f.path == path).unwrap_or_else(|| panic!("{path} not in {:?}", c.files))
    }

    #[test]
    fn cv_status_list() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("status");
        write(&dir, "keep.txt", "a\nB\nc\nd\n"); // 1 line changed, 1 added: +2 -1
        write(&dir, "src/new.rs", "fn main() {}\n// two\n// three\n"); // untracked: +3
        std::fs::remove_file(dir.join("gone.txt")).unwrap(); // -2
        sh_git(&dir, &["mv", "old.txt", "renamed.txt"]);

        let c = changes_status(dir.to_string_lossy().into_owned()).unwrap().expect("a repository");
        // Git prints C:/… on Windows, canonicalize gives \\?\C:\…: compare the resolved paths.
        assert_eq!(std::fs::canonicalize(&c.root).unwrap(), std::fs::canonicalize(&dir).unwrap());
        assert_eq!(c.name, dir.file_name().unwrap().to_string_lossy());
        assert_eq!(c.branch, "main");
        assert_eq!(c.files.len(), 4, "{:?}", c.files);

        let m = file(&c, "keep.txt");
        assert_eq!((m.status.as_str(), m.added, m.removed, m.binary), ("M", 2, 1, false));
        assert!(m.mtime_ms.is_some());
        let a = file(&c, "src/new.rs");
        assert_eq!((a.status.as_str(), a.added, a.removed), ("A", 3, 0));
        let d = file(&c, "gone.txt");
        assert_eq!((d.status.as_str(), d.added, d.removed), ("D", 0, 2));
        assert_eq!(d.mtime_ms, None);
        let r = file(&c, "renamed.txt");
        assert_eq!((r.status.as_str(), r.old_path.as_deref(), r.added, r.removed), ("R", Some("old.txt"), 0, 0));

        // Asked from a folder inside the repository: the same root.
        let inner = changes_status(dir.join("src").to_string_lossy().into_owned()).unwrap().unwrap();
        assert_eq!(inner.root, c.root);
        std::fs::remove_dir_all(dir).ok();
    }

    /// Milliseconds since the epoch, as `changes_status` gives them.
    fn ms(t: std::time::SystemTime) -> u64 {
        t.duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64
    }

    #[test]
    fn rc1_created_time() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("created");
        write(&dir, "fresh.txt", "new\n"); // untracked
        write(&dir, "keep.txt", "a\nb\nc\nd\n"); // modified
        std::fs::remove_file(dir.join("gone.txt")).unwrap(); // deleted

        let c = changes_status(dir.to_string_lossy().into_owned()).unwrap().expect("a repository");
        for path in ["fresh.txt", "keep.txt"] {
            let meta = std::fs::symlink_metadata(dir.join(path)).unwrap();
            let f = file(&c, path);
            // The birth time where the filesystem has one (APFS, NTFS, most of
            // Linux through statx); none where it has not.
            assert_eq!(f.created_ms, meta.created().ok().map(ms), "{path}");
            // The modified time is as before.
            assert_eq!(f.mtime_ms, Some(ms(meta.modified().unwrap())), "{path}");
        }
        let d = file(&c, "gone.txt");
        assert_eq!((d.created_ms, d.mtime_ms), (None, None));

        // The webview reads it as `createdMs`.
        let json = serde_json::to_value(file(&c, "fresh.txt")).unwrap();
        assert!(json.get("createdMs").is_some(), "{json}");
        assert!(json.get("mtimeMs").is_some(), "{json}");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn cv_git_read_only() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("readonly");
        write(&dir, "keep.txt", "changed\n");
        write(&dir, "new.txt", "new\n");
        write(&dir, ".gitignore", "target/\n");
        write(&dir, "target/out.o", "x");
        git::ASKED.with_borrow_mut(|a| a.clear());

        let root = dir.to_string_lossy().into_owned();
        let c = changes_status(root.clone()).unwrap().unwrap();
        for f in &c.files {
            changes_diff(c.root.clone(), f.path.clone(), f.old_path.clone(), f.status.clone()).unwrap();
        }
        assert_eq!(changes_ignored(c.root.clone()), vec!["target/".to_string()]);
        assert_eq!(changes_status(temp("readonly-loose").to_string_lossy().into_owned()), Ok(None));

        let asked = git::ASKED.with_borrow(|a| a.clone());
        assert!(asked.iter().any(|a| a.starts_with("show ")), "the diff was asked for: {asked:?}");
        for a in &asked {
            let sub = a.split(' ').next().unwrap_or("");
            assert!(SUBCOMMANDS.contains(&sub), "CV1 ran `git {a}`");
        }
        // Every call goes through git::run, which puts --no-optional-locks
        // first: this module spawns nothing of its own.
        // A Windows checkout may have CRLF line endings.
        let src = include_str!("changes.rs").replace("\r\n", "\n");
        let body = &src[..src.find("#[cfg(test)]\nmod tests").expect("the tests module")];
        assert!(!body.contains(concat!("Command", "::new")), "changes.rs spawns a process itself");
        assert!(!body.contains("git::code("), "changes.rs uses only git::run");
        assert!(!body.contains("std::fs::write") && !body.contains("File::create"), "changes.rs writes a file");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn cv_not_a_repo() {
        let dir = temp("loose");
        assert_eq!(changes_status(dir.to_string_lossy().into_owned()), Ok(None));
        assert!(changes_status(dir.join("missing").to_string_lossy().into_owned()).is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn cv_large_and_binary() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("large");
        std::fs::write(dir.join("pic.bin"), [0u8, 7, 7, 7, 0]).unwrap();
        let big: String = (0..6000).map(|i| format!("line {i}\n")).collect();
        write(&dir, "big.txt", &big);
        write(&dir, "keep.txt", "a\nb\nc\nd\n");
        let root = dir.to_string_lossy().into_owned();

        let c = changes_status(root.clone()).unwrap().unwrap();
        assert!(file(&c, "pic.bin").binary);
        let bin = changes_diff(root.clone(), "pic.bin".into(), None, "M".into()).unwrap();
        assert!(bin.binary);
        assert_eq!((bin.original.as_str(), bin.modified.as_str()), ("", ""));

        let d = changes_diff(root.clone(), "big.txt".into(), None, "A".into()).unwrap();
        assert!(d.truncated && !d.binary);
        assert_eq!(d.original, "", "an untracked file has an empty left side");
        assert_eq!(d.modified.lines().count(), DIFF_MAX_LINES);
        assert_eq!(d.lines, 6000);

        let small = changes_diff(root.clone(), "keep.txt".into(), None, "M".into()).unwrap();
        assert_eq!((small.original.as_str(), small.modified.as_str(), small.truncated), ("a\nb\nc\n", "a\nb\nc\nd\n", false));

        // A path out of the repository is refused.
        assert!(changes_diff(root.clone(), "../etc/passwd".into(), None, "M".into()).is_err());
        assert!(changes_diff(root, "/etc/passwd".into(), None, "M".into()).is_err());
        std::fs::remove_dir_all(dir).ok();
    }
}
