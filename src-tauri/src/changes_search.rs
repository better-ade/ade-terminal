//! Searching the Changes panel (story CV3): a query matched against the
//! changed files' changed lines, the lines a diff against `HEAD` adds or
//! removes, and every line of an untracked file. Read-only, like CV1: git runs
//! only through `git::run` (`--no-optional-locks`, time-limited), and only
//! `diff`, `ls-files` and `rev-parse`. The query never reaches git: it is
//! matched here, with the `regex` engine (through `grep::regex`), whose time is
//! linear in the text, whatever the pattern.

use crate::changes::{count_lines, inside, is_binary, read_head, DIFF_MAX_LINES};
use crate::git::{self, GIT};
use grep::matcher::Matcher;
use grep::regex::{RegexMatcher, RegexMatcherBuilder};
use std::path::Path;

/// The git subcommands CV3 runs. `cs_read_only_and_limits` checks every call.
#[cfg(test)]
const SUBCOMMANDS: &[&str] = &["diff", "ls-files", "rev-parse"];

/// At most this many matching lines in an answer; `truncated` says there were more.
pub const SEARCH_MAX_MATCHES: usize = 500;
/// A match's `text` is cut to this many chars.
const TEXT_MAX_CHARS: usize = 300;
/// A longer query is refused.
const QUERY_MAX_CHARS: usize = 1000;
/// The compiled pattern's size limits: a pattern that would build a bigger
/// program (`a{1000}{1000}`) is an invalid pattern, not a stall.
const REGEX_SIZE_LIMIT: usize = 1 << 20;
const REGEX_DFA_SIZE_LIMIT: usize = 1 << 20;

/// One changed line that matches.
#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    /// Repository-relative, as `changes_status` gives it (the new path of a rename).
    pub path: String,
    /// `+`: an added line (or an untracked file's), numbered in the working
    /// tree. `-`: a removed line, numbered in `HEAD`.
    pub side: String,
    /// 1-based.
    pub line: usize,
    /// The line, cut at `TEXT_MAX_CHARS`.
    pub text: String,
    /// The matches in `text`, as UTF-16 `[start, end)` offsets (JavaScript's).
    pub ranges: Vec<[usize; 2]>,
    /// The first match in the whole line, as Monaco's 1-based UTF-16 columns.
    pub column: usize,
    pub end_column: usize,
}

#[derive(serde::Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchAnswer {
    pub matches: Vec<SearchMatch>,
    /// There were more than `SEARCH_MAX_MATCHES`.
    pub truncated: bool,
}

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    git::run(GIT, dir, args)
}

/// The query as a matcher: a literal unless `regex`, case-insensitive unless `case`.
fn matcher(query: &str, case: bool, regex: bool) -> Result<RegexMatcher, String> {
    RegexMatcherBuilder::new()
        .case_insensitive(!case)
        .fixed_strings(!regex)
        .size_limit(REGEX_SIZE_LIMIT)
        .dfa_size_limit(REGEX_DFA_SIZE_LIMIT)
        .build(query)
        .map_err(|e| format!("invalid pattern: {e}"))
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The longest prefix of `s` that is at most `max` chars.
fn cut_chars(s: &str, max: usize) -> &str {
    s.char_indices().nth(max).map_or(s, |(i, _)| &s[..i])
}

/// `line` as a match, when the matcher finds a non-empty match in it.
fn match_line(m: &RegexMatcher, path: &str, side: &str, number: usize, line: &str) -> Option<SearchMatch> {
    let mut found: Vec<(usize, usize)> = Vec::new();
    let _ = m.find_iter(line.as_bytes(), |hit| {
        if hit.start() < hit.end() {
            found.push((hit.start(), hit.end()));
        }
        found.len() < 64
    });
    let &(first_start, first_end) = found.first()?;
    let text = cut_chars(line, TEXT_MAX_CHARS);
    // Offsets from the matcher fall on char boundaries: it matches UTF-8 text.
    let ranges = found
        .iter()
        .filter(|&&(s, _)| s < text.len())
        .map(|&(s, e)| [utf16_len(&text[..s]), utf16_len(&text[..e.min(text.len())])])
        .collect();
    let column = utf16_len(&line[..first_start]) + 1;
    Some(SearchMatch {
        path: path.to_string(),
        side: side.to_string(),
        line: number,
        text: text.to_string(),
        ranges,
        column,
        end_column: column + utf16_len(&line[first_start..first_end]),
    })
}

/// A path as git prints it in a diff header: bare, or C-quoted (`"a\tb"`,
/// octal bytes for non-ASCII) when it has special characters.
fn unquote(raw: &str) -> String {
    let Some(inner) = raw.strip_prefix('"').and_then(|r| r.strip_suffix('"')) else {
        return raw.to_string();
    };
    let mut out: Vec<u8> = Vec::new();
    let b = inner.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'\\' || i + 1 >= b.len() {
            out.push(b[i]);
            i += 1;
            continue;
        }
        let c = b[i + 1];
        i += 2;
        out.push(match c {
            b'a' => 7,
            b'b' => 8,
            b't' => b'\t',
            b'n' => b'\n',
            b'v' => 11,
            b'f' => 12,
            b'r' => b'\r',
            b'0'..=b'7' => {
                let mut v = u32::from(c - b'0');
                for _ in 0..2 {
                    if i < b.len() && (b'0'..=b'7').contains(&b[i]) {
                        v = v * 8 + u32::from(b[i] - b'0');
                        i += 1;
                    }
                }
                v as u8
            }
            other => other,
        });
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The path in a `--- a/x` or `+++ b/x` line, None for `/dev/null`. Git ends
/// a bare path that has a space with a tab; a path with a real tab is quoted.
fn header_path(rest: &str, prefix: &str) -> Option<String> {
    let rest = rest.trim_end_matches('\r');
    let rest = rest.strip_suffix('\t').unwrap_or(rest);
    if rest == "/dev/null" {
        return None;
    }
    let p = unquote(rest);
    Some(p.strip_prefix(prefix).map(str::to_string).unwrap_or(p))
}

/// `@@ -a[,b] +c[,d] @@`: (a, b, c, d).
pub(crate) fn hunk_header(line: &str) -> Option<(usize, usize, usize, usize)> {
    let mut f = line.strip_prefix("@@ ")?.split(' ');
    let range = |s: Option<&str>, sign: char| -> Option<(usize, usize)> {
        let s = s?.strip_prefix(sign)?;
        let mut n = s.splitn(2, ',');
        let start = n.next()?.parse().ok()?;
        let count = n.next().map_or(Some(1), |c| c.parse().ok())?;
        Some((start, count))
    };
    let (a, b) = range(f.next(), '-')?;
    let (c, d) = range(f.next(), '+')?;
    Some((a, b, c, d))
}

/// One file of the diff, read so far.
#[derive(Default)]
struct DiffFile {
    old: Option<String>,
    new: Option<String>,
    plus: usize,
    minus: usize,
    matches: Vec<SearchMatch>,
}

/// The answer so far: whole files are added, so a file over the line cut can
/// still be dropped once all of it is read.
struct Collect<'a> {
    root: &'a Path,
    answer: SearchAnswer,
}

impl Collect<'_> {
    fn full(&self) -> bool {
        self.answer.truncated
    }

    fn add(&mut self, matches: Vec<SearchMatch>) {
        for m in matches {
            if self.answer.matches.len() == SEARCH_MAX_MATCHES {
                self.answer.truncated = true;
                return;
            }
            self.answer.matches.push(m);
        }
    }

    /// A diff file is done: its matches count unless it is over the line cut
    /// on either side (then it is matched by path only, in the panel).
    fn finish(&mut self, f: DiffFile) {
        if f.matches.is_empty() {
            return;
        }
        let new_lines = match &f.new {
            Some(p) => inside(self.root, p).ok().and_then(|abs| read_head(&abs)).map_or(0, |b| count_lines(&b) as usize),
            None => 0,
        };
        let old_lines = (new_lines + f.minus).saturating_sub(f.plus);
        if new_lines > DIFF_MAX_LINES || old_lines > DIFF_MAX_LINES {
            return;
        }
        self.add(f.matches);
    }

    /// An untracked (or, with no commit yet, added) file: every line is new.
    fn whole_file(&mut self, m: &RegexMatcher, rel: &str) {
        let Ok(abs) = inside(self.root, rel) else { return };
        // A regular file only: an untracked symlink is not followed out of the repository.
        if !std::fs::symlink_metadata(&abs).is_ok_and(|md| md.is_file()) {
            return;
        }
        let Some(bytes) = read_head(&abs) else { return };
        if is_binary(&bytes) || count_lines(&bytes) as usize > DIFF_MAX_LINES {
            return;
        }
        let text = String::from_utf8_lossy(&bytes);
        let mut found = Vec::new();
        for (i, line) in text.lines().enumerate() {
            if let Some(hit) = match_line(m, rel, "+", i + 1, line.trim_end_matches('\r')) {
                found.push(hit);
                if found.len() > SEARCH_MAX_MATCHES {
                    break;
                }
            }
        }
        self.add(found);
    }
}

/// The matches in `git diff -U0` output: added and removed lines only.
fn search_diff(out: &str, m: &RegexMatcher, c: &mut Collect) {
    let mut file: Option<DiffFile> = None;
    // Lines left in the current hunk, on each side, and the next line numbers.
    let (mut old_left, mut new_left, mut old_no, mut new_no) = (0usize, 0usize, 0usize, 0usize);
    for line in out.split('\n') {
        if old_left > 0 || new_left > 0 {
            let body = line.get(1..).unwrap_or("").trim_end_matches('\r');
            let Some(f) = file.as_mut() else { break };
            match line.as_bytes().first() {
                Some(b'-') => {
                    let path = f.new.clone().or_else(|| f.old.clone()).unwrap_or_default();
                    if f.matches.len() <= SEARCH_MAX_MATCHES {
                        f.matches.extend(match_line(m, &path, "-", old_no, body));
                    }
                    f.minus += 1;
                    old_no += 1;
                    old_left = old_left.saturating_sub(1);
                }
                Some(b'+') => {
                    let path = f.new.clone().unwrap_or_default();
                    if f.matches.len() <= SEARCH_MAX_MATCHES {
                        f.matches.extend(match_line(m, &path, "+", new_no, body));
                    }
                    f.plus += 1;
                    new_no += 1;
                    new_left = new_left.saturating_sub(1);
                }
                Some(b'\\') => {} // \ No newline at end of file
                _ => {
                    // Context (none with -U0) or a short hunk: count it on both sides.
                    old_left = old_left.saturating_sub(1);
                    new_left = new_left.saturating_sub(1);
                    old_no += 1;
                    new_no += 1;
                }
            }
            continue;
        }
        if line.starts_with("diff --git ") {
            if let Some(done) = file.take() {
                c.finish(done);
                if c.full() {
                    return;
                }
            }
            file = Some(DiffFile::default());
        } else if let (Some(f), Some(rest)) = (file.as_mut(), line.strip_prefix("--- ")) {
            f.old = header_path(rest, "a/");
        } else if let (Some(f), Some(rest)) = (file.as_mut(), line.strip_prefix("+++ ")) {
            f.new = header_path(rest, "b/");
        } else if let Some((a, b, cc, d)) = hunk_header(line) {
            (old_no, old_left, new_no, new_left) = (a, b, cc, d);
        }
    }
    if let Some(done) = file.take() {
        c.finish(done);
    }
}

/// The changed lines that match `query`, in diff order, then the untracked
/// files' lines. `case` matches case; `regex` reads the query as a regular
/// expression. An invalid pattern is an error, and no git runs for it.
#[tauri::command(async)]
pub fn changes_search(root: String, query: String, case: bool, regex: bool) -> Result<SearchAnswer, String> {
    if query.is_empty() {
        return Ok(SearchAnswer::default());
    }
    if query.chars().count() > QUERY_MAX_CHARS {
        return Err(format!("invalid pattern: longer than {QUERY_MAX_CHARS} characters"));
    }
    let m = matcher(&query, case, regex)?;
    let root = Path::new(&root);
    if !root.is_dir() {
        return Err(format!("Not a directory: {}", root.display()));
    }
    let mut c = Collect { root, answer: SearchAnswer::default() };
    // Fixed arguments: a user's diff.noprefix, diff.external, textconv or
    // color settings don't change what is read here.
    let diff = git(
        root,
        &[
            "diff", "HEAD", "-U0", "-M", "--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short",
            "--src-prefix=a/", "--dst-prefix=b/",
        ],
    );
    let others = git(root, &["ls-files", "--others", "--exclude-standard", "-z"]).unwrap_or_default();
    let mut whole: Vec<&str> = others.split('\0').filter(|s| !s.is_empty()).collect();
    let cached;
    match diff {
        Some(out) => search_diff(&out, &m, &mut c),
        None => {
            if git(root, &["rev-parse", "--verify", "-q", "HEAD"]).is_some() {
                return Err("git diff failed".to_string());
            }
            // No commit yet: every file in the index is new.
            cached = git(root, &["ls-files", "--cached", "-z"]).unwrap_or_default();
            let mut all: Vec<&str> = cached.split('\0').filter(|s| !s.is_empty()).collect();
            all.append(&mut whole);
            whole = all;
        }
    }
    for rel in whole {
        if c.full() {
            break;
        }
        c.whole_file(&m, rel);
    }
    Ok(c.answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::process::Command;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-cv3-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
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

    /// A repository with one commit: keep.txt and gone.txt.
    fn repo(name: &str) -> PathBuf {
        let dir = temp(name);
        sh_git(&dir, &["init", "-q", "-b", "main"]);
        write(&dir, "keep.txt", "alpha needle unchanged\nbeta\nold needle line\ngamma\n");
        write(&dir, "gone.txt", "x\nneedle in a deleted file\n");
        sh_git(&dir, &["add", "-A"]);
        sh_git(&dir, &["commit", "-q", "-m", "first"]);
        dir
    }

    fn search(dir: &Path, q: &str, case: bool, regex: bool) -> Result<SearchAnswer, String> {
        changes_search(dir.to_string_lossy().into_owned(), q.to_string(), case, regex)
    }

    fn keys(a: &SearchAnswer) -> Vec<(String, String, usize)> {
        let mut k: Vec<_> = a.matches.iter().map(|m| (m.path.clone(), m.side.clone(), m.line)).collect();
        k.sort();
        k
    }

    fn k(path: &str, side: &str, line: usize) -> (String, String, usize) {
        (path.to_string(), side.to_string(), line)
    }

    #[test]
    fn cs_search_changed_lines() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("lines");
        // Line 3 replaced: a removed line (HEAD 3) and an added one (tree 3);
        // one line added at the end (tree 5). Line 1 holds "needle" but is unchanged.
        write(&dir, "keep.txt", "alpha needle unchanged\nbeta\nnew NEEDLE line\ngamma\nend needle\n");
        std::fs::remove_file(dir.join("gone.txt")).unwrap();
        write(&dir, "src/fresh.rs", "fn a() {}\n// a needle here\n");

        let a = search(&dir, "needle", false, false).unwrap();
        assert!(!a.truncated);
        assert_eq!(
            keys(&a),
            vec![k("gone.txt", "-", 2), k("keep.txt", "+", 3), k("keep.txt", "+", 5), k("keep.txt", "-", 3), k("src/fresh.rs", "+", 2)],
            "{:?}",
            a.matches
        );
        let added = a.matches.iter().find(|m| m.path == "keep.txt" && m.side == "+" && m.line == 3).unwrap();
        assert_eq!(added.text, "new NEEDLE line");
        assert_eq!(added.ranges, vec![[4, 10]]);
        assert_eq!((added.column, added.end_column), (5, 11));
        // An unchanged line holding the text is not a match.
        assert!(!a.matches.iter().any(|m| m.text.contains("unchanged")));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn cs_options() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("options");
        write(&dir, "keep.txt", "alpha needle unchanged\nbeta\nNeedle one\ngamma\nneedle42 two\n");
        // Case: off by default, on finds only the exact case.
        assert_eq!(keys(&search(&dir, "needle", false, false).unwrap()).len(), 3);
        assert_eq!(
            keys(&search(&dir, "Needle", true, false).unwrap()),
            vec![k("keep.txt", "+", 3)],
            "match case"
        );
        // A literal: the dot and the plus are text, not a pattern.
        assert!(search(&dir, "needle\\d+", false, false).unwrap().matches.is_empty());
        assert_eq!(keys(&search(&dir, "needle\\d+", false, true).unwrap()), vec![k("keep.txt", "+", 5)], "regex");
        // UTF-16 offsets past a non-ASCII char.
        write(&dir, "keep.txt", "alpha needle unchanged\nbeta\nold needle line\ngamma\né😀 needle\n");
        let a = search(&dir, "needle", false, false).unwrap();
        let m = a.matches.iter().find(|m| m.side == "+").unwrap();
        assert_eq!(m.ranges, vec![[4, 10]]);
        assert_eq!(m.column, 5);

        // An invalid pattern is an error, and no git runs.
        git::ASKED.with_borrow_mut(|a| a.clear());
        let bad = search(&dir, "needle(", false, true);
        assert!(bad.as_ref().is_err_and(|e| e.starts_with("invalid pattern")), "{bad:?}");
        // Too big to compile is invalid too, not a stall.
        assert!(search(&dir, "(a{100}){100}{100}", false, true).is_err_and(|e| e.starts_with("invalid pattern")));
        assert!(search(&dir, &"x".repeat(QUERY_MAX_CHARS + 1), false, false).is_err());
        assert_eq!(git::ASKED.with_borrow(|a| a.len()), 0, "git ran for an invalid pattern");
        // An empty query asks nothing.
        assert_eq!(search(&dir, "", false, false), Ok(SearchAnswer::default()));
        assert_eq!(git::ASKED.with_borrow(|a| a.len()), 0);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn cs_read_only_and_limits() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("limits");
        std::fs::write(dir.join("pic.bin"), [0u8, b'n', b'e', b'e', b'd', b'l', b'e', 0]).unwrap();
        let many: String = (0..800).map(|i| format!("needle {i}\n")).collect();
        write(&dir, "many.txt", &many);
        let big: String = (0..(DIFF_MAX_LINES + 10)).map(|i| format!("needle {i}\n")).collect();
        write(&dir, "big.txt", &big);
        git::ASKED.with_borrow_mut(|a| a.clear());

        let a = search(&dir, "needle", false, false).unwrap();
        assert_eq!(a.matches.len(), 500);
        assert!(a.truncated, "stopped at the limit and said so");
        // Binary and over-the-cut files are matched by path only (in the panel).
        assert!(!a.matches.iter().any(|m| m.path == "pic.bin" || m.path == "big.txt"));

        // A tracked binary and a tracked file over the cut, changed: no content matches.
        sh_git(&dir, &["add", "-A"]);
        sh_git(&dir, &["commit", "-q", "-m", "second"]);
        std::fs::write(dir.join("pic.bin"), [0u8, b'n', b'e', b'e', b'd', b'l', b'e', b'!', 0]).unwrap();
        write(&dir, "big.txt", &format!("{big}needle at the end\n"));
        write(&dir, "keep.txt", "needle\n");
        let b = search(&dir, "needle", false, false).unwrap();
        assert!(!b.truncated);
        assert!(b.matches.iter().all(|m| m.path == "keep.txt"), "{:?}", b.matches);
        assert!(!b.matches.is_empty());

        // No commit yet: every file is new.
        let fresh = temp("limits-fresh");
        sh_git(&fresh, &["init", "-q", "-b", "main"]);
        write(&fresh, "staged.txt", "a needle\n");
        sh_git(&fresh, &["add", "-A"]);
        write(&fresh, "loose.txt", "needle too\n");
        assert_eq!(keys(&search(&fresh, "needle", false, false).unwrap()), vec![k("loose.txt", "+", 1), k("staged.txt", "+", 1)]);

        let asked = git::ASKED.with_borrow(|a| a.clone());
        assert!(asked.iter().any(|a| a.starts_with("diff HEAD -U0")), "the diff was asked for: {asked:?}");
        for a in &asked {
            let sub = a.split(' ').next().unwrap_or("");
            assert!(SUBCOMMANDS.contains(&sub), "CV3 ran `git {a}`");
            // The query is matched here; it is never an argument to git.
            assert!(!a.contains("needle"), "the query reached git: `git {a}`");
        }
        assert_eq!(git::arguments(&["diff"]), vec!["--no-optional-locks", "diff"]);
        // Every call goes through git::run; nothing is spawned or written here.
        // A Windows checkout may have CRLF line endings.
        let src = include_str!("changes_search.rs").replace("\r\n", "\n");
        let body = &src[..src.find("#[cfg(test)]\nmod tests").expect("the tests module")];
        assert!(!body.contains(concat!("Command", "::new")), "changes_search.rs spawns a process itself");
        assert!(!body.contains("git::code("), "changes_search.rs uses only git::run");
        assert!(!body.contains("std::fs::write") && !body.contains("File::create"), "changes_search.rs writes a file");
        assert!(!body.contains(concat!("pcre", "2")), "only the linear-time regex engine");
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(fresh).ok();
    }

    #[test]
    fn cs_paths_with_spaces() {
        // Git ends a `--- a/x` or `+++ b/x` path that has a space with a tab.
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = temp("spaces");
        sh_git(&dir, &["init", "-q", "-b", "main"]);
        write(&dir, "my file.txt", "one\nold needle\n");
        write(&dir, "gone file.txt", "needle gone\n");
        // Long enough for git to see the rename (`--- a/old name.txt`, `+++ b/new name.txt`).
        let body: String = (0..20).map(|i| format!("same {i}\n")).collect();
        write(&dir, "old name.txt", &format!("{body}needle before\n"));
        let big: String = (0..(DIFF_MAX_LINES + 10)).map(|i| format!("line {i}\n")).collect();
        write(&dir, "big file.txt", &big);
        sh_git(&dir, &["add", "-A"]);
        sh_git(&dir, &["commit", "-q", "-m", "first"]);

        write(&dir, "my file.txt", "one\nnew needle\n");
        std::fs::remove_file(dir.join("gone file.txt")).unwrap();
        sh_git(&dir, &["mv", "old name.txt", "new name.txt"]);
        write(&dir, "new name.txt", &format!("{body}needle after\n"));
        write(&dir, "big file.txt", &format!("{big}needle at the end\n"));

        let a = search(&dir, "needle", false, false).unwrap();
        assert_eq!(
            keys(&a),
            vec![
                k("gone file.txt", "-", 1),
                k("my file.txt", "+", 2),
                k("my file.txt", "-", 2),
                k("new name.txt", "+", 21),
                k("new name.txt", "-", 21),
            ],
            "{:?}",
            a.matches
        );
        // The file over the cut is found by its real path, so it is cut.
        assert!(!a.matches.iter().any(|m| m.path.starts_with("big file")));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn cs_diff_parsing() {
        // Quoted paths, a removed line that looks like a header, and no-newline markers.
        assert_eq!(unquote("\"a\\tb\\303\\251.txt\""), "a\tbé.txt");
        assert_eq!(unquote("plain.txt"), "plain.txt");
        assert_eq!(hunk_header("@@ -3 +3,2 @@ fn x"), Some((3, 1, 3, 2)));
        assert_eq!(hunk_header("@@ -0,0 +1 @@"), Some((0, 0, 1, 1)));
        let out = "diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -2 +2 @@\n--- needle\n\\ No newline at end of file\n+++ needle\n";
        let m = matcher("needle", false, false).unwrap();
        let root = temp("parse");
        let mut c = Collect { root: &root, answer: SearchAnswer::default() };
        search_diff(out, &m, &mut c);
        let got: Vec<_> = c.answer.matches.iter().map(|m| (m.side.as_str(), m.line, m.text.as_str())).collect();
        assert_eq!(got, vec![("-", 2, "-- needle"), ("+", 2, "++ needle")]);
        std::fs::remove_dir_all(root).ok();
    }
}
