//! Story IT1 (`.ade/context/code-trail.md`, "Implementation"): the commits of
//! a Code trail's repositories, for the panel's Implementation view, and one
//! commit's patch. Read-only: git runs only through `git::run` (so with
//! `--no-optional-locks` and a time limit), and only `log`, `show` and
//! `rev-parse`.
//!
//! A root must be one the tab has in full: its own, a hub's project, an added
//! one (`TrailRegistry::full_root`). A root the tab has only through its
//! session ledger is refused as any other is, before git runs.

use std::path::Path;

use serde::Serialize;

use crate::code_trail::TrailRegistry;
use crate::git::{self, GIT};

/// The git subcommands IT1 runs. `it1_read_only` checks every call.
#[cfg(test)]
const SUBCOMMANDS: &[&str] = &["log", "show", "rev-parse"];

/// At most this many commits per repository.
pub const COMMITS_MAX: usize = 200;

/// A commit's patch longer than this is cut to it, and says so.
pub const PATCH_MAX_BYTES: usize = 2 * 1024 * 1024;

/// One file a commit changed, from `--numstat -M`.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TaskFile {
    pub path: String,
    /// A rename's old path.
    pub old_path: Option<String>,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TaskCommit {
    pub sha: String,
    /// The commit's (committer) time, in ms since the epoch.
    pub when: i64,
    pub subject: String,
    /// The id in the subject's "(story X)", if any.
    pub story: Option<String>,
    pub files: Vec<TaskFile>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct TaskList {
    /// Newest first.
    pub commits: Vec<TaskCommit>,
    /// `COMMITS_MAX` came back: there may be more.
    pub capped: bool,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct CommitDiff {
    pub diff: String,
    /// Cut at `PATCH_MAX_BYTES`.
    pub truncated: bool,
}

/// The story id in `subject`'s "(story X)": "story" in any case, the id 1 to
/// 32 letters, digits, `.` and `-`. The first such mention counts.
pub(crate) fn story_of(subject: &str) -> Option<String> {
    const OPEN: &str = "(story ";
    let lower = subject.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find(OPEN) {
        let start = from + at + OPEN.len();
        let rest = &subject[start..];
        let len = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '.' || c == '-')).unwrap_or(rest.len());
        if (1..=32).contains(&len) && rest[len..].starts_with(')') {
            return Some(rest[..len].to_string());
        }
        from = start;
    }
    None
}

/// `git log -z --numstat` with `FORMAT`: per commit a `\x1e<sha>`, `<time>`,
/// `<subject>` field, then one field per file (`added\tremoved\tpath`; a
/// rename's path empty, its old and new paths the next two fields; `-` for a
/// binary file's counts). Fields end with NUL.
const FORMAT: &str = "--format=%x1e%H%x00%ct%x00%s";

fn parse_log(out: &str) -> Vec<TaskCommit> {
    let mut commits: Vec<TaskCommit> = Vec::new();
    let mut fields = out.split('\0');
    while let Some(field) = fields.next() {
        let field = field.trim_start_matches('\n');
        if let Some(sha) = field.strip_prefix('\u{1e}') {
            let when = fields.next().and_then(|t| t.parse::<i64>().ok()).unwrap_or(0) * 1000;
            let subject = fields.next().unwrap_or("").to_string();
            commits.push(TaskCommit { sha: sha.to_string(), when, story: story_of(&subject), subject, files: Vec::new() });
            continue;
        }
        let Some(commit) = commits.last_mut() else { continue };
        let mut parts = field.splitn(3, '\t');
        let (Some(added), Some(removed), Some(path)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let (path, old_path) = if path.is_empty() {
            let old = fields.next().unwrap_or("").to_string();
            (fields.next().unwrap_or("").to_string(), Some(old))
        } else {
            (path.to_string(), None)
        };
        commit.files.push(TaskFile {
            path,
            old_path,
            added: added.parse().unwrap_or(0),
            removed: removed.parse().unwrap_or(0),
            binary: added == "-" || removed == "-",
        });
    }
    commits
}

/// The commits of the last 14 days in `dir`, merges left out.
pub(crate) fn list(dir: &Path) -> Result<TaskList, String> {
    let max = COMMITS_MAX.to_string();
    let args = [
        "log", "--no-merges", "--since=14.days", "-n", &max, "--numstat", "-M", "-z", "--no-color", "--no-ext-diff",
        "--no-textconv", "--no-show-signature", FORMAT,
    ];
    let Some(out) = git::run(GIT, dir, &args) else {
        // A repository with no commit yet has none to list.
        let unborn = git::run(GIT, dir, &["rev-parse", "--git-dir"]).is_some()
            && git::run(GIT, dir, &["rev-parse", "--verify", "-q", "HEAD"]).is_none();
        return if unborn { Ok(TaskList { commits: Vec::new(), capped: false }) } else { Err(format!("git log failed in {}", dir.display())) };
    };
    let commits = parse_log(&out);
    let capped = commits.len() >= COMMITS_MAX;
    Ok(TaskList { commits, capped })
}

/// `text` cut to at most `max` bytes, at the end of a line where there is one.
fn cut(text: String, max: usize) -> (String, bool) {
    if text.len() <= max {
        return (text, false);
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let end = text[..end].rfind('\n').map_or(end, |at| at + 1);
    (text[..end].to_string(), true)
}

/// `sha`'s patch in `dir`, once `sha` is checked: 7 to 40 hex characters
/// (before git runs), naming a commit there.
pub(crate) fn commit_diff(dir: &Path, sha: &str) -> Result<CommitDiff, String> {
    if !(7..=40).contains(&sha.len()) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("Not a commit: {sha}"));
    }
    let named = format!("{}^{{commit}}", sha.to_ascii_lowercase());
    let full = git::run(GIT, dir, &["rev-parse", "--verify", "-q", &named])
        .map(|out| out.trim().to_string())
        .filter(|out| !out.is_empty())
        .ok_or_else(|| format!("Not a commit in {}: {sha}", dir.display()))?;
    let args = [
        "show", "--format=", "--patch", "-M", "--no-color", "--no-ext-diff", "--no-textconv", "--no-show-signature",
        "--src-prefix=a/", "--dst-prefix=b/", &full,
    ];
    let out = git::run(GIT, dir, &args).ok_or_else(|| format!("git show failed in {}", dir.display()))?;
    let (diff, truncated) = cut(out, PATCH_MAX_BYTES);
    Ok(CommitDiff { diff, truncated })
}

/// `trail_tasks`: the root checked for the tab, then its commits.
pub(crate) fn tasks(state: &TrailRegistry, tab_id: &str, root: &str) -> Result<TaskList, String> {
    let dir = state.full_root(tab_id, root)?;
    list(&dir)
}

/// `trail_commit_diff`: the root checked for the tab, then the patch.
pub(crate) fn diff(state: &TrailRegistry, tab_id: &str, root: &str, sha: &str) -> Result<CommitDiff, String> {
    let dir = state.full_root(tab_id, root)?;
    commit_diff(&dir, sha)
}

#[tauri::command(async)]
pub fn trail_tasks(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String) -> Result<TaskList, String> {
    tasks(&state, &tab_id, &root)
}

#[tauri::command(async)]
pub fn trail_commit_diff(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String, sha: String) -> Result<CommitDiff, String> {
    diff(&state, &tab_id, &root, &sha)
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::session_ledger::LedgerRoots;
    use std::io::Write;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-it1-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(&dir).unwrap()
    }

    /// A fake home, so the registry's home checks pass for the temp folder.
    fn fh() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-it1-fakehome-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn has_git() -> bool {
        Command::new("git").arg("--version").output().is_ok_and(|o| o.status.success())
    }

    /// Setup git, run directly (not through `git::run`, so not in `git::ASKED`),
    /// dated `at` (seconds since the epoch) when given. Returns its output.
    fn sh_git_at(dir: &Path, at: Option<i64>, args: &[&str]) -> String {
        let mut cmd = Command::new("git");
        cmd.current_dir(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"])
            .args(args);
        if let Some(at) = at {
            let date = format!("@{at} +0000");
            cmd.env("GIT_AUTHOR_DATE", &date).env("GIT_COMMITTER_DATE", &date);
        }
        let out = cmd.output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn sh_git(dir: &Path, args: &[&str]) -> String {
        sh_git_at(dir, None, args)
    }

    fn write(dir: &Path, rel: &str, bytes: &[u8]) {
        let p = dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, bytes).unwrap();
    }

    fn now() -> i64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    fn init(name: &str) -> PathBuf {
        let dir = temp(name);
        sh_git(&dir, &["init", "-q", "-b", "main"]);
        dir
    }

    /// A commit of everything in `dir`, dated `at`; its sha.
    fn commit_at(dir: &Path, at: i64, msg: &str) -> String {
        sh_git_at(dir, Some(at), &["add", "-A"]);
        sh_git_at(dir, Some(at), &["commit", "-q", "--allow-empty", "-m", msg]);
        sh_git(dir, &["rev-parse", "HEAD"])
    }

    /// `n` empty commits on main, dated `at`, made in one `git fast-import`.
    fn many_commits(dir: &Path, n: usize, at: i64) {
        let mut stream = String::new();
        for i in 0..n {
            let msg = format!("commit {i}");
            stream.push_str(&format!("commit refs/heads/main\ncommitter t <t@t> {at} +0000\ndata {}\n{msg}\n", msg.len()));
        }
        let mut child = Command::new("git")
            .current_dir(dir)
            .args(["fast-import", "--quiet"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(stream.as_bytes()).unwrap();
        assert!(child.wait().unwrap().success());
    }

    fn file(path: &str, old: Option<&str>, added: u64, removed: u64, binary: bool) -> TaskFile {
        TaskFile { path: path.to_string(), old_path: old.map(str::to_string), added, removed, binary }
    }

    /// The registry with `dir`'s repository open for tab "t"; its root as registered.
    fn opened(reg: &TrailRegistry, dir: &Path) -> String {
        reg.open("t", dir, &[], Some(&fh())).unwrap().own.expect("its own repository").root
    }

    const TEN: &str = "L1\nL2\nL3\nL4\nL5\nL6\nL7\nL8\nL9\nL10\n";

    #[test]
    fn it1_lists_commits() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let t = now();
        let dir = init("lists");
        // c1 on main; c2 on a side branch (a rename and a binary file); c3 on
        // main; then side merged into main, which is left out.
        write(&dir, "a.txt", TEN.as_bytes());
        let c1 = commit_at(&dir, t - 4 * 3600, "feat: one (story FS4)");
        sh_git(&dir, &["checkout", "-q", "-b", "side"]);
        sh_git(&dir, &["mv", "a.txt", "b.txt"]);
        write(&dir, "b.txt", format!("{TEN}L11\n").as_bytes());
        write(&dir, "bin.dat", &[0, 1, 2, 0, 255]);
        let c2 = commit_at(&dir, t - 3 * 3600, "fix: two (Story br1a-h3)");
        sh_git(&dir, &["checkout", "-q", "main"]);
        write(&dir, "c.txt", b"x\ny\n");
        let c3 = commit_at(&dir, t - 2 * 3600, "chore: three");
        sh_git_at(&dir, Some(t - 3600), &["merge", "-q", "--no-ff", "-m", "Merge side (story FS4)", "side"]);

        let got = list(&dir).unwrap();
        assert!(!got.capped);
        assert_eq!(
            got.commits,
            vec![
                TaskCommit { sha: c3, when: (t - 2 * 3600) * 1000, subject: "chore: three".into(), story: None, files: vec![file("c.txt", None, 2, 0, false)] },
                TaskCommit {
                    sha: c2,
                    when: (t - 3 * 3600) * 1000,
                    subject: "fix: two (Story br1a-h3)".into(),
                    story: Some("br1a-h3".into()),
                    files: vec![file("b.txt", Some("a.txt"), 1, 0, false), file("bin.dat", None, 0, 0, true)],
                },
                TaskCommit {
                    sha: c1,
                    when: (t - 4 * 3600) * 1000,
                    subject: "feat: one (story FS4)".into(),
                    story: Some("FS4".into()),
                    files: vec![file("a.txt", None, 10, 0, false)],
                },
            ]
        );
        // The JSON the view reads.
        let json = serde_json::to_value(&got.commits[1]).unwrap();
        assert_eq!(json["files"][0]["oldPath"], "a.txt");
        assert!(json.get("when").is_some() && json.get("story").is_some(), "{json}");

        // The story rule.
        assert_eq!(story_of("x (story FS4)"), Some("FS4".into()));
        assert_eq!(story_of("x (STORY v1.2-b) and (story Z9)"), Some("v1.2-b".into()));
        assert_eq!(story_of("x (story )"), None);
        assert_eq!(story_of("x (story a/b)"), None);
        assert_eq!(story_of("x (story FS4"), None);
        assert_eq!(story_of("x (stories FS4)"), None);
        assert_eq!(story_of(&format!("x (story {})", "a".repeat(32))), Some("a".repeat(32)));
        assert_eq!(story_of(&format!("x (story {})", "a".repeat(33))), None);
        assert_eq!(story_of("x (story bad!) (story OK1)"), Some("OK1".into()));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn it1_window() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let t = now();
        let dir = init("window");
        write(&dir, "old.txt", b"old\n");
        commit_at(&dir, t - 15 * 86400, "old work");
        write(&dir, "new.txt", b"new\n");
        let fresh = commit_at(&dir, t - 60, "new work");
        let got = list(&dir).unwrap();
        assert_eq!(got.commits.iter().map(|c| c.sha.clone()).collect::<Vec<_>>(), vec![fresh], "15 days old is out");
        assert!(!got.capped);

        let many = init("window-many");
        many_commits(&many, COMMITS_MAX + 1, t - 60);
        let got = list(&many).unwrap();
        assert_eq!(got.commits.len(), COMMITS_MAX);
        assert!(got.capped);
        assert_eq!(got.commits[0].subject, format!("commit {COMMITS_MAX}"), "the newest first");

        // A repository with no commit yet lists none.
        let empty = init("window-empty");
        assert_eq!(list(&empty).unwrap(), TaskList { commits: vec![], capped: false });
        for d in [dir, many, empty] {
            std::fs::remove_dir_all(d).ok();
        }
    }

    #[test]
    fn it1_roots() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = init("roots");
        write(&dir, "a.txt", TEN.as_bytes());
        let sha = commit_at(&dir, now() - 60, "one");
        let other = init("roots-ledger");
        write(&other, "a.txt", TEN.as_bytes());
        let other_sha = commit_at(&other, now() - 60, "two");
        let reg = TrailRegistry::default();
        let root = opened(&reg, &dir);
        let ledger: LedgerRoots = [(other.clone(), ["a.txt".to_string()].into())].into();
        assert!(reg.set_ledger("t", ledger));
        // The ledger-only root is readable for its files, so the refusal below is IT1's own rule.
        assert!(reg.read("t", &s(&other), "a.txt").is_ok());

        git::ASKED.with_borrow_mut(|a| a.clear());
        for (tab, r, sha) in [("t", "/nowhere".to_string(), sha.clone()), ("t", s(&other), other_sha), ("u", root.clone(), sha.clone())] {
            let want = format!("Not a repository of this Code trail: {r}");
            assert_eq!(tasks(&reg, tab, &r).unwrap_err(), want);
            assert_eq!(diff(&reg, tab, &r, &sha).unwrap_err(), want);
        }
        assert_eq!(git::ASKED.with_borrow(|a| a.clone()), Vec::<String>::new(), "git never ran");

        // The tab's own root lists, and its commit's patch reads.
        assert_eq!(tasks(&reg, "t", &root).unwrap().commits.len(), 1);
        assert!(diff(&reg, "t", &root, &sha).unwrap().diff.contains("+L10"));
        reg.close("t");
        assert!(tasks(&reg, "t", &root).is_err(), "closed");
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(other).ok();
    }

    #[test]
    fn it1_commit_diff() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = init("diff");
        write(&dir, "a.txt", TEN.as_bytes());
        commit_at(&dir, now() - 120, "one");
        write(&dir, "a.txt", TEN.replace("L5\n", "five\n").as_bytes());
        let sha = commit_at(&dir, now() - 60, "two");

        let got = commit_diff(&dir, &sha).unwrap();
        assert!(!got.truncated);
        assert!(got.diff.starts_with("diff --git a/a.txt b/a.txt\n"), "{}", got.diff);
        assert!(got.diff.contains("\n-L5\n+five\n"), "{}", got.diff);
        assert!(!got.diff.contains("two"), "no header, the patch only: {}", got.diff);
        assert_eq!(commit_diff(&dir, &sha[..7]).unwrap(), got, "a short sha");
        assert_eq!(commit_diff(&dir, &sha.to_uppercase()).unwrap(), got, "hex in capitals");

        // Not 7 to 40 hex characters: refused before git runs.
        git::ASKED.with_borrow_mut(|a| a.clear());
        for bad in ["", "abc", "abcdef", &sha[..6], "zzzzzzz", "HEAD", "HEAD~1", "--output=x", &format!("{sha}0"), "1234567 ", "12345678^{tree}"] {
            assert!(commit_diff(&dir, bad).is_err(), "{bad:?}");
        }
        assert_eq!(git::ASKED.with_borrow(|a| a.clone()), Vec::<String>::new(), "git never ran");
        // Hex, but no commit in this root: refused.
        assert!(commit_diff(&dir, "deadbeefdeadbeef").is_err());
        let tree = sh_git(&dir, &["rev-parse", "HEAD^{tree}"]);
        assert!(commit_diff(&dir, &tree).is_err(), "a tree is not a commit");
        let other = init("diff-other");
        write(&other, "z.txt", b"z\n");
        let elsewhere = commit_at(&other, now() - 60, "elsewhere");
        assert!(commit_diff(&dir, &elsewhere).is_err(), "another repository's commit");

        // Over 2 MB: cut, and said so.
        let line = format!("{}\n", "x".repeat(99));
        write(&dir, "big.txt", line.repeat(30_000).as_bytes());
        let big = commit_at(&dir, now() - 30, "big");
        let got = commit_diff(&dir, &big).unwrap();
        assert!(got.truncated);
        assert!(got.diff.len() <= PATCH_MAX_BYTES && got.diff.len() > PATCH_MAX_BYTES - 200, "{}", got.diff.len());
        assert!(got.diff.ends_with('\n'), "cut at a line's end");
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(other).ok();
    }

    #[test]
    fn it1_read_only() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = init("readonly");
        write(&dir, "a.txt", TEN.as_bytes());
        commit_at(&dir, now() - 60, "one (story R1)");
        let empty = init("readonly-empty");
        let reg = TrailRegistry::default();
        let root = opened(&reg, &dir);
        git::ASKED.with_borrow_mut(|a| a.clear());
        let listed = tasks(&reg, "t", &root).unwrap();
        diff(&reg, "t", &root, &listed.commits[0].sha).unwrap();
        diff(&reg, "t", &root, "deadbeef").unwrap_err();
        list(&empty).unwrap();
        let asked = git::ASKED.with_borrow(|a| a.clone());
        for sub in SUBCOMMANDS {
            assert!(asked.iter().any(|a| a.split(' ').next() == Some(sub)), "`git {sub}` was asked: {asked:?}");
        }
        for a in &asked {
            let sub = a.split(' ').next().unwrap_or("");
            assert!(SUBCOMMANDS.contains(&sub), "IT1 ran `git {a}`");
        }
        // Every call goes through git::run; this module spawns and writes nothing.
        let src = include_str!("task_trail.rs").replace("\r\n", "\n");
        let body = &src[..src.find("#[cfg(test)]\nmod tests").expect("the tests module")];
        assert!(!body.contains(concat!("Command", "::new")), "task_trail.rs spawns a process itself");
        for other in ["git::code(", "git::run_z(", "git::finish("] {
            assert!(!body.contains(other), "task_trail.rs uses only git::run: {other}");
        }
        for w in ["std::fs::", "File::create", "remove_file", "create_dir", "OpenOptions"] {
            assert!(!body.contains(w), "task_trail.rs touches files: {w}");
        }
        // The commands are thin: each checks its root through the registry first.
        for (cmd, call) in [("trail_tasks", "tasks(&state"), ("trail_commit_diff", "diff(&state")] {
            let at = body.find(&format!("pub fn {cmd}(")).unwrap_or_else(|| panic!("{cmd}"));
            let end = at + body[at..].find("\n}").unwrap();
            assert!(body[at..end].contains(call), "{cmd} does not call {call}");
        }
        for f in ["pub(crate) fn tasks(", "pub(crate) fn diff("] {
            let at = body.find(f).unwrap_or_else(|| panic!("{f}"));
            let end = at + body[at..].find("\n}").unwrap();
            assert!(body[at..end].contains("state.full_root(tab_id, root)?"), "{f} checks the root first");
        }
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(empty).ok();
    }
}
