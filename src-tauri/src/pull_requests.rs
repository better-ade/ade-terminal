//! Story PR1 (`.ade/context/pull-requests.md`): the open pull requests of a
//! Code trail's repositories, read through the user's own `gh` sign-in.
//!
//! **Read-only, the owner's condition.** `gh` runs only from `run_gh`, with an
//! argument list (never a shell), and only when its first two arguments are
//! one of `ALLOWED`: `pr list`, `pr view`, `pr diff`. Anything else is refused
//! before a process starts. The repository `owner/name` comes from the root's
//! own git remote and is checked (`valid_repo`); a PR number is positive.

use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::code_trail::TrailRegistry;

/// The only `gh` commands the app runs. Each reads; none writes to GitHub.
pub(crate) const ALLOWED: [[&str; 2]; 3] = [["pr", "list"], ["pr", "view"], ["pr", "diff"]];

/// How long one `gh` call may take (it goes over the network).
const LIMIT: Duration = Duration::from_secs(30);

/// At most this many open PRs per list.
const LIST_MAX: u32 = 100;

/// A diff larger than this is not shown.
const DIFF_MAX_BYTES: usize = 8 * 1024 * 1024;

const LIST_FIELDS: &str = "number,title,author,headRefName,baseRefName,isDraft,reviewDecision,statusCheckRollup,createdAt,url";
const VIEW_FIELDS: &str =
    "number,title,author,headRefName,baseRefName,isDraft,reviewDecision,statusCheckRollup,createdAt,url,files,reviews";

/// What the view shows instead of a list: `kind` is "missing" (no gh),
/// "signed-out", "no-remote" (no GitHub remote) or "failed".
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PrError {
    pub kind: &'static str,
    pub message: String,
}

impl PrError {
    fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }
}

/// One `gh` call the app makes. The only way arguments are built.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum GhCall {
    List { repo: String, mine: bool },
    View { repo: String, number: u64 },
    Diff { repo: String, number: u64 },
}

impl GhCall {
    /// The argument list, after the repository and number are checked.
    pub(crate) fn args(&self) -> Result<Vec<String>, PrError> {
        let repo = match self {
            GhCall::List { repo, .. } | GhCall::View { repo, .. } | GhCall::Diff { repo, .. } => repo,
        };
        if !valid_repo(repo) {
            return Err(PrError::new("failed", format!("Not a GitHub repository name: {repo}")));
        }
        let number = |n: &u64| {
            if *n == 0 {
                Err(PrError::new("failed", "Not a pull request number: 0"))
            } else {
                Ok(n.to_string())
            }
        };
        let s = |v: &[&str]| v.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        Ok(match self {
            GhCall::List { mine, .. } => {
                let mut a = s(&["pr", "list", "--repo", repo, "--state", "open", "--limit"]);
                a.push(LIST_MAX.to_string());
                a.extend(s(&["--json", LIST_FIELDS]));
                if *mine {
                    a.extend(s(&["--author", "@me"]));
                }
                a
            }
            GhCall::View { number: n, .. } => {
                let mut a = s(&["pr", "view"]);
                a.push(number(n)?);
                a.extend(s(&["--repo", repo, "--json", VIEW_FIELDS]));
                a
            }
            GhCall::Diff { number: n, .. } => {
                let mut a = s(&["pr", "diff"]);
                a.push(number(n)?);
                a.extend(s(&["--repo", repo, "--color", "never"]));
                a
            }
        })
    }
}

/// True when `args` is one of the read-only commands in `ALLOWED`.
pub(crate) fn allowed(args: &[String]) -> bool {
    args.len() >= 2 && ALLOWED.iter().any(|[a, b]| args[0] == *a && args[1] == *b)
}

/// `owner/name`: two parts of letters, digits, `-`, `_`, `.`, neither empty,
/// starting with `-` or `.`, nor over 100 characters.
pub(crate) fn valid_repo(repo: &str) -> bool {
    let part = |p: &str| {
        !p.is_empty()
            && p.len() <= 100
            && !p.starts_with('-')
            && !p.starts_with('.')
            && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    let mut parts = repo.split('/');
    matches!((parts.next(), parts.next(), parts.next()), (Some(o), Some(n), None) if part(o) && part(n))
}

/// The `owner/name` of a github.com remote URL, checked; None for any other host.
pub(crate) fn github_repo(url: &str) -> Option<String> {
    let url = url.trim();
    let rest = if let Some(r) = url.strip_prefix("git@github.com:") {
        r
    } else {
        let (_, after) = url.split_once("://")?;
        let (host, path) = after.split_once('/')?;
        let host = host.rsplit('@').next()?;
        let host = host.split(':').next()?;
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        path
    };
    let rest = rest.trim_end_matches('/');
    let rest = rest.strip_suffix(".git").unwrap_or(rest);
    valid_repo(rest).then(|| rest.to_string())
}

/// The repository's GitHub `owner/name`: its `upstream` remote, else `origin`
/// (as `gh` prefers a fork's parent).
fn remote_repo(root: &Path) -> Result<String, PrError> {
    for remote in ["upstream", "origin"] {
        let key = format!("remote.{remote}.url");
        if let Some(url) = crate::git::run(crate::git::GIT, root, &["config", "--get", &key]) {
            if let Some(repo) = github_repo(&url) {
                return Ok(repo);
            }
        }
    }
    Err(PrError::new("no-remote", "No GitHub remote"))
}

/// Whether `gh`'s complaint means it is not signed in.
fn signed_out(stderr: &str) -> bool {
    let s = stderr.to_lowercase();
    s.contains("gh auth login") || s.contains("not logged in") || s.contains("authentication required") || s.contains("http 401")
}

/// Runs `program` (gh) with `args`, if they are allowed. The one place gh runs.
pub(crate) fn run_gh(program: &str, dir: &Path, args: &[String]) -> Result<String, PrError> {
    if !allowed(args) {
        return Err(PrError::new("failed", format!("Not a read-only gh command: {}", args.join(" "))));
    }
    let child = Command::new(program)
        .args(args)
        .current_dir(dir)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_SPINNER_DISABLED", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let child = match child {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(missing()),
        Err(e) => return Err(PrError::new("failed", format!("Can't run gh: {e}"))),
    };
    let out = crate::git::finish(child, LIMIT).ok_or_else(|| PrError::new("failed", "gh took too long"))?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if signed_out(&err) {
        return Err(PrError::new("signed-out", "Not signed in to GitHub CLI"));
    }
    Err(PrError::new("failed", if err.is_empty() { "gh failed".to_string() } else { err }))
}

fn missing() -> PrError {
    PrError::new("missing", "GitHub CLI (gh) isn't installed")
}

/// One open pull request in a list.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pr {
    pub number: u64,
    pub title: String,
    pub author: String,
    pub branch: String,
    pub base: String,
    pub draft: bool,
    /// gh's `reviewDecision`: APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or "".
    pub review: String,
    /// "passing", "failing", "pending" or "none".
    pub checks: &'static str,
    pub created_at: String,
    pub url: String,
    /// Authored by the signed-in user.
    pub mine: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PrList {
    /// `owner/name`.
    pub repo: String,
    /// Mine first, then the rest, each newest first.
    pub prs: Vec<Pr>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PrFile {
    pub path: String,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PrReview {
    pub author: String,
    pub state: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PrView {
    #[serde(flatten)]
    pub pr: Pr,
    pub files: Vec<PrFile>,
    pub reviews: Vec<PrReview>,
}

/// The checks of a `statusCheckRollup`, summed up.
pub(crate) fn checks_of(rollup: &Value) -> &'static str {
    let Some(items) = rollup.as_array().filter(|a| !a.is_empty()) else { return "none" };
    let mut pending = false;
    for item in items {
        let up = |k: &str| item.get(k).and_then(Value::as_str).unwrap_or("").to_ascii_uppercase();
        let (status, conclusion, state) = (up("status"), up("conclusion"), up("state"));
        if matches!(conclusion.as_str(), "FAILURE" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE")
            || matches!(state.as_str(), "FAILURE" | "ERROR")
        {
            return "failing";
        }
        if (!status.is_empty() && status != "COMPLETED") || matches!(state.as_str(), "PENDING" | "EXPECTED") {
            pending = true;
        }
    }
    if pending { "pending" } else { "passing" }
}

fn str_of(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

fn pr_of(v: &Value, mine: bool) -> Option<Pr> {
    Some(Pr {
        number: v.get("number")?.as_u64()?,
        title: str_of(v, "title"),
        author: v.get("author").map(|a| str_of(a, "login")).unwrap_or_default(),
        branch: str_of(v, "headRefName"),
        base: str_of(v, "baseRefName"),
        draft: v.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
        review: str_of(v, "reviewDecision"),
        checks: checks_of(v.get("statusCheckRollup").unwrap_or(&Value::Null)),
        created_at: str_of(v, "createdAt"),
        url: str_of(v, "url"),
        mine,
    })
}

fn json(text: &str) -> Result<Value, PrError> {
    serde_json::from_str(text).map_err(|e| PrError::new("failed", format!("Can't read gh's answer: {e}")))
}

/// The open PRs of `repo`: every one, those authored by the signed-in user
/// (`--author @me`) marked `mine` and listed first.
pub(crate) fn list_with(program: &str, dir: &Path, repo: &str) -> Result<PrList, PrError> {
    let ask = |mine: bool| -> Result<Vec<Value>, PrError> {
        let text = run_gh(program, dir, &GhCall::List { repo: repo.to_string(), mine }.args()?)?;
        Ok(json(&text)?.as_array().cloned().unwrap_or_default())
    };
    let mine: Vec<u64> = ask(true)?.iter().filter_map(|v| v.get("number")?.as_u64()).collect();
    let all = ask(false)?;
    let mut prs: Vec<Pr> = all.iter().filter_map(|v| {
        let n = v.get("number")?.as_u64()?;
        pr_of(v, mine.contains(&n))
    }).collect();
    // Stable: gh lists newest first; mine move to the front.
    prs.sort_by_key(|p| !p.mine);
    Ok(PrList { repo: repo.to_string(), prs })
}

/// One PR's header, files and review summaries.
pub(crate) fn view_with(program: &str, dir: &Path, repo: &str, number: u64) -> Result<PrView, PrError> {
    let v = json(&run_gh(program, dir, &GhCall::View { repo: repo.to_string(), number }.args()?)?)?;
    let pr = pr_of(&v, false).ok_or_else(|| PrError::new("failed", "gh's answer has no pull request"))?;
    let files = v.get("files").and_then(Value::as_array).map(|a| a.iter().map(|f| PrFile {
        path: str_of(f, "path"),
        additions: f.get("additions").and_then(Value::as_u64).unwrap_or(0),
        deletions: f.get("deletions").and_then(Value::as_u64).unwrap_or(0),
    }).collect()).unwrap_or_default();
    let reviews = v.get("reviews").and_then(Value::as_array).map(|a| a.iter().map(|r| PrReview {
        author: r.get("author").map(|a| str_of(a, "login")).unwrap_or_default(),
        state: str_of(r, "state"),
        body: str_of(r, "body"),
    }).collect()).unwrap_or_default();
    Ok(PrView { pr, files, reviews })
}

/// One PR's unified diff.
pub(crate) fn diff_with(program: &str, dir: &Path, repo: &str, number: u64) -> Result<String, PrError> {
    let text = run_gh(program, dir, &GhCall::Diff { repo: repo.to_string(), number }.args()?)?;
    if text.len() > DIFF_MAX_BYTES {
        return Err(PrError::new("failed", "This pull request's diff is too large to show (over 8 MB)"));
    }
    Ok(text)
}

/// The tab's registered root, its GitHub repository, and gh's path.
fn prepare(state: &TrailRegistry, tab_id: &str, root: &str) -> Result<(std::path::PathBuf, String, String), PrError> {
    let dir = state.root(tab_id, root).map_err(|e| PrError::new("failed", e))?;
    let gh = crate::find_command("gh").map_err(|_| missing())?;
    let repo = remote_repo(&dir)?;
    Ok((dir, repo, gh))
}

#[tauri::command(async)]
pub fn pr_list(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String) -> Result<PrList, PrError> {
    let (dir, repo, gh) = prepare(&state, &tab_id, &root)?;
    list_with(&gh, &dir, &repo)
}

#[tauri::command(async)]
pub fn pr_view(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String, number: u64) -> Result<PrView, PrError> {
    let (dir, repo, gh) = prepare(&state, &tab_id, &root)?;
    view_with(&gh, &dir, &repo, number)
}

#[tauri::command(async)]
pub fn pr_diff(state: tauri::State<'_, TrailRegistry>, tab_id: String, root: String, number: u64) -> Result<String, PrError> {
    let (dir, repo, gh) = prepare(&state, &tab_id, &root)?;
    diff_with(&gh, &dir, &repo, number)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-pr1-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A fake `gh`: logs each argument list (one line) to `log`, then runs `body`.
    #[cfg(unix)]
    fn fake_gh(dir: &Path, body: &str) -> (String, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let log = dir.join("gh.log");
        let path = dir.join("gh");
        std::fs::write(&path, format!("#!/bin/sh\necho \"$*\" >> '{}'\n{body}\n", log.display())).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        (path.to_string_lossy().into_owned(), log)
    }

    #[test]
    fn pr1_read_only_allowlist() {
        for ok in [&["pr", "list"][..], &["pr", "view", "1"], &["pr", "diff", "1", "--repo", "o/r"]] {
            assert!(allowed(&strings(ok)), "{ok:?}");
        }
        for bad in [
            &[][..], &["pr"], &["pr", "merge", "1"], &["pr", "comment", "1"], &["pr", "review", "1", "--approve"],
            &["pr", "close", "1"], &["pr", "edit", "1"], &["pr", "create"], &["pr", "ready", "1"], &["api", "repos/o/r"],
            &["repo", "delete", "o/r"], &["issue", "comment", "1"], &["PR", "list"], &["pr", "List"], &["--repo", "pr", "list"],
            &["pr list"], &["auth", "login"],
        ] {
            assert!(!allowed(&strings(bad)), "{bad:?}");
        }
    }

    #[test]
    fn pr1_read_only_every_call_is_allowed() {
        let calls = [
            GhCall::List { repo: "o/r".into(), mine: false },
            GhCall::List { repo: "o/r".into(), mine: true },
            GhCall::View { repo: "o/r".into(), number: 97 },
            GhCall::Diff { repo: "o/r".into(), number: 97 },
        ];
        for c in &calls {
            assert!(allowed(&c.args().unwrap()), "{c:?}");
        }
        assert_eq!(calls[3].args().unwrap(), strings(&["pr", "diff", "97", "--repo", "o/r", "--color", "never"]));
        assert_eq!(&calls[1].args().unwrap()[..9], &strings(&["pr", "list", "--repo", "o/r", "--state", "open", "--limit", "100", "--json"])[..]);
        assert!(calls[1].args().unwrap().ends_with(&strings(&["--author", "@me"])));
        assert!(!calls[0].args().unwrap().contains(&"@me".to_string()));
    }

    #[cfg(unix)]
    #[test]
    fn pr1_read_only_refused_before_gh_runs() {
        let dir = scratch("refuse");
        let (gh, log) = fake_gh(&dir, "exit 0");
        for bad in [&["pr", "merge", "1"][..], &["api", "-X", "POST", "repos/o/r/pulls/1/reviews"], &["pr", "comment", "1", "-b", "x"]] {
            let err = run_gh(&gh, &dir, &strings(bad)).unwrap_err();
            assert_eq!(err.kind, "failed");
            assert!(err.message.starts_with("Not a read-only gh command"), "{err:?}");
        }
        assert!(!log.exists(), "gh ran for a refused command");
        // An allowed one does run, with its arguments as a list (no shell).
        run_gh(&gh, &dir, &strings(&["pr", "view", "1", "--repo", "o/r; touch x"])).unwrap();
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "pr view 1 --repo o/r; touch x\n");
        assert!(!dir.join("x").exists());
    }

    /// The only process this module starts is in `run_gh`, after `allowed`;
    /// and no other backend file looks gh up.
    #[test]
    fn pr1_read_only_one_place_runs_gh() {
        // a Windows checkout may have CRLF line endings: compare with LF only
        let src = include_str!("pull_requests.rs").replace("\r\n", "\n");
        let body = &src[..src.find("#[cfg(test)]\nmod tests").unwrap()];
        assert_eq!(body.matches("Command::new(").count(), 1);
        let run = body.find("pub(crate) fn run_gh(").unwrap();
        let spawn = body.find("Command::new(").unwrap();
        let check = body[run..].find("if !allowed(args)").map(|i| i + run).unwrap();
        assert!(run < check && check < spawn);
        assert!(!body.contains(".arg(") && !body.contains("\"-c\""), "gh gets an argument list, never a shell line");
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            if path.extension().is_some_and(|e| e == "rs") && path.file_name().unwrap() != "pull_requests.rs" {
                let text = std::fs::read_to_string(&path).unwrap();
                assert!(!text.contains("find_command(\"gh\")"), "{} looks gh up", path.display());
            }
        }
    }

    #[test]
    fn pr1_read_only_checks_repo_and_number() {
        for ok in ["o/r", "ardata-tech/stats-arena", "a_b/c.d", "A1/b-2"] {
            assert!(valid_repo(ok), "{ok}");
        }
        for bad in ["", "o", "o/", "/r", "o/r/x", "-R/r", "o/-r", "../r", "o/..", ".o/r", "o/r x", "o/r;rm", "o\\r", "o/r\n", "ø/r"] {
            assert!(!valid_repo(bad), "{bad:?}");
            assert!(GhCall::View { repo: bad.into(), number: 1 }.args().is_err());
        }
        assert!(GhCall::View { repo: "o/r".into(), number: 0 }.args().is_err());
        assert!(GhCall::Diff { repo: "o/r".into(), number: 0 }.args().is_err());
    }

    #[test]
    fn pr1_remote_urls() {
        for (url, want) in [
            ("https://github.com/o/r.git", Some("o/r")),
            ("https://github.com/o/r", Some("o/r")),
            ("https://user@github.com/o/r.git\n", Some("o/r")),
            ("git@github.com:o/r.git", Some("o/r")),
            ("ssh://git@github.com/o/r", Some("o/r")),
            ("ssh://git@github.com:22/o/r.git", Some("o/r")),
            ("https://gitlab.com/o/r.git", None),
            ("https://github.com.evil.io/o/r", None),
            ("git@github.com:o/r/x.git", None),
            ("/local/path", None),
            ("https://github.com/-R/r", None),
        ] {
            assert_eq!(github_repo(url).as_deref(), want, "{url}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn pr1_gh_missing_and_signed_out() {
        let dir = scratch("missing");
        let args = GhCall::List { repo: "o/r".into(), mine: false }.args().unwrap();
        let err = run_gh(dir.join("no-gh").to_str().unwrap(), &dir, &args).unwrap_err();
        assert_eq!(err.kind, "missing");
        let (gh, _) = fake_gh(&dir, "echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4");
        assert_eq!(run_gh(&gh, &dir, &args).unwrap_err().kind, "signed-out");
        let (gh, _) = fake_gh(&dir, "echo 'HTTP 404: Not Found' >&2; exit 1");
        let err = run_gh(&gh, &dir, &args).unwrap_err();
        assert_eq!((err.kind, err.message.as_str()), ("failed", "HTTP 404: Not Found"));
    }

    #[test]
    fn pr1_checks_summary() {
        let v = |s: &str| serde_json::from_str::<Value>(s).unwrap();
        assert_eq!(checks_of(&Value::Null), "none");
        assert_eq!(checks_of(&v("[]")), "none");
        assert_eq!(checks_of(&v(r#"[{"status":"COMPLETED","conclusion":"SUCCESS"},{"state":"SUCCESS"}]"#)), "passing");
        assert_eq!(checks_of(&v(r#"[{"status":"IN_PROGRESS","conclusion":""}]"#)), "pending");
        assert_eq!(checks_of(&v(r#"[{"state":"PENDING"}]"#)), "pending");
        assert_eq!(checks_of(&v(r#"[{"status":"IN_PROGRESS"},{"status":"COMPLETED","conclusion":"FAILURE"}]"#)), "failing");
        assert_eq!(checks_of(&v(r#"[{"state":"ERROR"}]"#)), "failing");
    }

    #[cfg(unix)]
    #[test]
    fn pr1_mine_all_list() {
        let dir = scratch("list");
        let pr = |n: u32, who: &str| format!(
            r#"{{"number":{n},"title":"T{n}","author":{{"login":"{who}"}},"headRefName":"b{n}","baseRefName":"main","isDraft":false,"reviewDecision":"APPROVED","statusCheckRollup":[],"createdAt":"2026-12-01T00:00:00Z","url":"https://github.com/o/r/pull/{n}"}}"#
        );
        let all = format!("[{},{},{}]", pr(5, "ann"), pr(4, "me"), pr(3, "bo"));
        let mine = format!("[{}]", pr(4, "me"));
        let body = format!("case \"$*\" in *@me*) echo '{mine}';; *) echo '{all}';; esac");
        let (gh, log) = fake_gh(&dir, &body);
        let list = list_with(&gh, &dir, "o/r").unwrap();
        assert_eq!(list.repo, "o/r");
        assert_eq!(list.prs.iter().map(|p| (p.number, p.mine)).collect::<Vec<_>>(), [(4, true), (5, false), (3, false)]);
        assert_eq!((list.prs[0].author.as_str(), list.prs[0].branch.as_str(), list.prs[0].checks), ("me", "b4", "none"));
        let calls = std::fs::read_to_string(&log).unwrap();
        assert_eq!(calls.lines().count(), 2);
        assert!(calls.lines().all(|l| l.starts_with("pr list --repo o/r --state open")), "{calls}");
    }

    #[cfg(unix)]
    #[test]
    fn pr1_view_and_diff() {
        let dir = scratch("view");
        let view = r#"{"number":97,"title":"Schedule","author":{"login":"me"},"headRefName":"feat/x","baseRefName":"main","isDraft":true,"reviewDecision":"","statusCheckRollup":[{"status":"COMPLETED","conclusion":"SUCCESS"}],"createdAt":"","url":"u","files":[{"path":"a.ts","additions":2,"deletions":1}],"reviews":[{"author":{"login":"bo"},"state":"COMMENTED","body":"nice"}]}"#;
        let body = format!("case \"$2\" in view) echo '{view}';; diff) printf 'diff --git a/a.ts b/a.ts\\n';; esac");
        let (gh, log) = fake_gh(&dir, &body);
        let v = view_with(&gh, &dir, "o/r", 97).unwrap();
        assert_eq!((v.pr.number, v.pr.draft, v.pr.checks, v.pr.branch.as_str()), (97, true, "passing", "feat/x"));
        assert_eq!(v.files, [PrFile { path: "a.ts".into(), additions: 2, deletions: 1 }]);
        assert_eq!(v.reviews, [PrReview { author: "bo".into(), state: "COMMENTED".into(), body: "nice".into() }]);
        assert_eq!(diff_with(&gh, &dir, "o/r", 97).unwrap(), "diff --git a/a.ts b/a.ts\n");
        let calls = std::fs::read_to_string(&log).unwrap();
        assert_eq!(calls.lines().map(|l| l.split(' ').take(3).collect::<Vec<_>>().join(" ")).collect::<Vec<_>>(), ["pr view 97", "pr diff 97"]);
    }

    #[test]
    fn pr1_roots_must_be_the_tabs() {
        let state = TrailRegistry::default();
        let err = prepare(&state, "t1", "/somewhere").unwrap_err();
        assert_eq!(err.kind, "failed");
        assert!(err.message.contains("Not a repository of this Code trail"), "{err:?}");
    }
}
