//! The repositories a folder works on, from its `ACCESS.md` (story SV3; the
//! same rules serve CV4). A hub folder holds context, and the code it is about
//! lives in the checkouts its `ACCESS.md` names in the `## Code` table's
//! `Checkout` column. Nothing here writes; git is only asked `rev-parse` and
//! `symbolic-ref`, through `git::run`.
//! Contract: `.ade/context/source-tab.md`, "related_repos".

use std::path::{Path, PathBuf};

use crate::git::{self, GIT};

/// At most this many related repositories are listed; the rest are `overflow`.
pub const RELATED_MAX: usize = 12;

#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    /// The repository's top level, canonical.
    pub root: String,
    /// The top level's folder name.
    pub name: String,
    /// The checked-out branch, or `(detached)`.
    pub branch: String,
}

#[derive(serde::Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RelatedRepos {
    /// The folder's own repository, or None outside one.
    pub own: Option<Repo>,
    /// The related repositories, in table order, at most `RELATED_MAX`.
    pub repos: Vec<Repo>,
    /// Checkouts that are missing or not in a git repository.
    pub skipped: Vec<String>,
    /// The roots of the related repositories past `RELATED_MAX`.
    pub overflow: Vec<String>,
}

fn row_cells(line: &str) -> Vec<&str> {
    let inner = line.trim().trim_start_matches('|');
    let inner = inner.strip_suffix('|').unwrap_or(inner);
    inner.split('|').map(str::trim).collect()
}

fn unquoted(cell: &str) -> &str {
    cell.trim().trim_matches('`').trim()
}

/// An empty cell, a `(fill in)`-style placeholder, or a dash.
fn is_placeholder(cell: &str) -> bool {
    cell.is_empty() || (cell.starts_with('(') && cell.ends_with(')')) || cell.chars().all(|c| matches!(c, '-' | '—' | '–'))
}

/// The `Checkout` cells of the first table under `## Code` (the column found
/// by its header), backticks stripped, placeholders left out.
pub(crate) fn checkout_cells(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_code = false;
    // Within the section: None before the table's header row, then the
    // column (None when the table has no Checkout column).
    let mut header: Option<Option<usize>> = None;
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('#') {
            if header.is_some() {
                break;
            }
            in_code = t.strip_prefix("## ").is_some_and(|h| h.trim().eq_ignore_ascii_case("code"));
            continue;
        }
        if !in_code {
            continue;
        }
        if !t.starts_with('|') {
            if header.is_some() {
                break; // The table has ended: only the first one counts.
            }
            continue;
        }
        let cells = row_cells(t);
        match header {
            None => header = Some(cells.iter().position(|c| unquoted(c).eq_ignore_ascii_case("checkout"))),
            Some(None) => {}
            Some(Some(col)) => {
                if cells.iter().all(|c| !c.is_empty() && c.chars().all(|ch| matches!(ch, '-' | ':' | ' '))) {
                    continue; // The separator row.
                }
                let cell = unquoted(cells.get(col).copied().unwrap_or(""));
                if !is_placeholder(cell) {
                    out.push(cell.to_string());
                }
            }
        }
    }
    out
}

fn canonical(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

pub(crate) fn toplevel(dir: &Path) -> Option<PathBuf> {
    let out = git::run(GIT, dir, &["rev-parse", "--show-toplevel"])?;
    let top = out.trim_end_matches(['\n', '\r']);
    (!top.is_empty()).then(|| canonical(Path::new(top)))
}

pub(crate) fn repo_at(root: &Path) -> Repo {
    let branch = git::run(GIT, root, &["symbolic-ref", "--short", "-q", "HEAD"])
        .map(|b| b.trim().to_string())
        .filter(|b| !b.is_empty())
        .unwrap_or_else(|| "(detached)".to_string());
    Repo {
        root: root.to_string_lossy().into_owned(),
        name: root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        branch,
    }
}

/// `~` itself, a folder that holds `~` (`/`, home's parent), or a
/// `~/.claude*` folder (or anything inside one): never listed, never opened.
/// Folders are matched by identity (device and inode), so no spelling of them
/// (case, git's top level, a symlink) slips past, and the `.claude` prefix is
/// matched without regard to case, so `~/.CLAUDE` is caught on a
/// case-insensitive volume (and refused on any). A `~/.claude*` entry may be a
/// symlink (stow's `~/.claude -> dotfiles/claude`): `p` is checked as given
/// (`.` and `..` folded) for the name, and its resolved path against where each
/// entry leads. Home unknown: nothing is matched (`trail_open` refuses then).
pub(crate) fn is_home_or_claude(p: &Path, home: Option<&Path>) -> bool {
    let Some(home) = home else { return false };
    let home = canonical(home);
    let real = canonical(p);
    if home.ancestors().any(|a| same_dir(a, &real)) {
        return true;
    }
    if under_home_claude(&lexical(p), &home) || under_home_claude(&real, &home) {
        return true;
    }
    let targets = claude_targets(&home);
    real.ancestors().any(|a| targets.iter().any(|t| same_dir(a, t)))
}

/// `p` is home, or is in a `.claude*` folder directly under home, by name.
fn under_home_claude(p: &Path, home: &Path) -> bool {
    let mut child: Option<&std::ffi::OsStr> = None;
    for a in p.ancestors() {
        if same_dir(a, home) {
            return child.is_none_or(|name| name.to_string_lossy().to_lowercase().starts_with(".claude"));
        }
        child = a.file_name();
    }
    false
}

/// Where each of home's `.claude*` entries (any case) leads, symlinks followed.
fn claude_targets(home: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(home) else { return Vec::new() };
    entries
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().to_lowercase().starts_with(".claude"))
        .filter_map(|e| std::fs::canonicalize(e.path()).ok())
        .collect()
}

/// `p` made absolute, with `.` and `..` folded without touching the disk.
fn lexical(p: &Path) -> PathBuf {
    use std::path::Component;
    let abs = if p.is_absolute() { p.to_path_buf() } else { std::env::current_dir().unwrap_or_default().join(p) };
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// `a` and `b` are one folder: the same device and inode where both exist,
/// else the same path, compared without case on a platform without inodes.
fn same_dir(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(x), Ok(y)) = (std::fs::metadata(a), std::fs::metadata(b)) {
            return x.dev() == y.dev() && x.ino() == y.ino();
        }
        a == b
    }
    #[cfg(not(unix))]
    {
        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    }
}

/// A cell as a path: `~` expanded with `home`, a relative path against `base`.
fn resolve(cell: &str, base: &Path, home: Option<&Path>) -> Option<PathBuf> {
    match cell.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => Some(home?.join(rest.trim_start_matches('/'))),
        _ => Some(base.join(cell)),
    }
}

/// The repositories for `dir`, with `home` for `~`: the `ACCESS.md` in `dir`,
/// then the one in its git top level when that is another folder.
pub(crate) fn related_in(dir: &Path, home: Option<&Path>) -> RelatedRepos {
    related_with(dir, home, false).list
}

/// Story CT5a: a hub reads at most this many `projects/*` and `ops/*`
/// ACCESS.md files, each at most `HUB_FILE_MAX` bytes.
pub const HUB_FILES_MAX: usize = 64;
pub const HUB_FILE_MAX: u64 = 64 * 1024;

/// `related_with`'s answer: the list, and for Code trail what it came from.
#[derive(Debug, Default)]
pub(crate) struct Related {
    pub list: RelatedRepos,
    /// The ACCESS.md each of `list.repos` came from (same order): relative to
    /// `dir` when under it, else absolute (the git top level's).
    pub via: Vec<String>,
    /// `dir` is a hub (its own ACCESS.md is a regular file) and hub links
    /// were asked for.
    pub hub: bool,
    /// The ACCESS.md files read, in order, spelled as `via` is.
    pub files: Vec<String>,
}

/// `file` spelled relative to `dir` when it is under it, else whole.
fn shown_from(dir: &Path, file: &Path) -> String {
    match file.strip_prefix(dir) {
        Ok(rel) => rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/"),
        Err(_) => file.to_string_lossy().into_owned(),
    }
}

/// A folder's entries' names, sorted by bytes.
fn sorted_names(dir: &Path) -> Vec<std::ffi::OsString> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut names: Vec<std::ffi::OsString> = entries.flatten().map(|e| e.file_name()).collect();
    names.sort_by(|a, b| a.as_encoded_bytes().cmp(b.as_encoded_bytes()));
    names
}

/// Story CT5a: the hub's `projects/*/ACCESS.md` then `ops/*/ACCESS.md`, as
/// (path, text), `dir` canonical. Nothing that is, or is reached through, a
/// symlink; no hidden folder; only a regular file of at most `HUB_FILE_MAX`
/// bytes whose canonical path is under `dir`, read from the one handle that
/// was checked; at most `HUB_FILES_MAX` files opened (whether or not they
/// parse).
fn hub_files(dir: &Path) -> Vec<(PathBuf, String)> {
    let is_dir = |p: &Path| std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_dir());
    let mut out = Vec::new();
    let mut tried = 0;
    for group in ["projects", "ops"] {
        let g = dir.join(group);
        if !is_dir(&g) {
            continue;
        }
        for name in sorted_names(&g) {
            if tried >= HUB_FILES_MAX {
                return out;
            }
            if name.as_encoded_bytes().starts_with(b".") {
                continue;
            }
            let sub = g.join(&name);
            if !is_dir(&sub) {
                continue;
            }
            let file = sub.join("ACCESS.md");
            if !std::fs::symlink_metadata(&file).is_ok_and(|m| m.file_type().is_file()) {
                continue;
            }
            tried += 1;
            if let Some(text) = read_bounded(dir, &file) {
                out.push((file, text));
            }
        }
    }
    out
}

/// `file`'s text when it is a regular file (not a symlink) of at most
/// `HUB_FILE_MAX` bytes, under `dir` (canonical) once resolved. Opened once,
/// read-only, and read from that handle; the handle must be the very file
/// `file` names without following a symlink (`symlink_metadata`) and its
/// canonical path names, so a symlink or a swap between the checks is refused.
fn read_bounded(dir: &Path, file: &Path) -> Option<String> {
    use std::io::Read;
    if !std::fs::symlink_metadata(file).ok()?.file_type().is_file() {
        return None;
    }
    let handle = std::fs::File::open(file).ok()?;
    let meta = handle.metadata().ok()?;
    if !meta.is_file() || meta.len() > HUB_FILE_MAX {
        return None;
    }
    let real = std::fs::canonicalize(file).ok()?;
    if !real.starts_with(dir) || !same_handle(&meta, file) || !same_handle(&meta, &real) {
        return None;
    }
    let mut bytes = Vec::new();
    handle.take(HUB_FILE_MAX + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > HUB_FILE_MAX {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// The open file `meta` describes is the one at `path`.
#[cfg(unix)]
fn same_handle(meta: &std::fs::Metadata, path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    std::fs::symlink_metadata(path).is_ok_and(|m| m.dev() == meta.dev() && m.ino() == meta.ino())
}

#[cfg(not(unix))]
fn same_handle(_: &std::fs::Metadata, _: &Path) -> bool {
    true
}

/// `related_in`, and with `hub_links` (Code trail, story CT5a), when `dir`'s
/// own ACCESS.md is a regular file: also each `projects/*` and `ops/*`
/// ACCESS.md (`hub_files`), after the two `related_in` reads. Each repo keeps
/// the first file that named it.
pub(crate) fn related_with(dir: &Path, home: Option<&Path>, hub_links: bool) -> Related {
    let dir = canonical(dir);
    let top = toplevel(&dir);
    let own_root = top.clone().unwrap_or_else(|| dir.clone());
    let mut files = vec![dir.join("ACCESS.md")];
    if let Some(top) = top.as_ref().filter(|t| **t != dir) {
        files.push(top.join("ACCESS.md"));
    }
    let mut texts: Vec<(PathBuf, String)> =
        files
            .into_iter()
            .filter(|f| std::fs::metadata(f).is_ok_and(|m| m.is_file())) // Not a FIFO: reading one would hang.
            .filter_map(|f| std::fs::read_to_string(&f).ok().map(|t| (f, t)))
            .collect();
    let hub = hub_links && std::fs::symlink_metadata(dir.join("ACCESS.md")).is_ok_and(|m| m.file_type().is_file());
    if hub {
        texts.extend(hub_files(&dir));
    }

    let mut out = RelatedRepos { own: top.as_deref().map(repo_at), ..Default::default() };
    let mut found: Vec<(PathBuf, String)> = Vec::new();
    let mut read = Vec::new();
    // Each checkout resolved once: a row naming one again asks git nothing.
    let mut seen = std::collections::HashSet::new();
    for (file, text) in texts {
        let via = shown_from(&dir, &file);
        read.push(via.clone());
        let base = file.parent().unwrap_or(&dir).to_path_buf();
        for cell in checkout_cells(&text) {
            let Some(path) = resolve(&cell, &base, home) else {
                out.skipped.push(cell);
                continue;
            };
            if is_home_or_claude(&path, home) || !seen.insert(canonical(&path)) {
                continue;
            }
            let shown = path.to_string_lossy().into_owned();
            let Some(root) = path.is_dir().then(|| toplevel(&path)).flatten() else {
                if !out.skipped.contains(&shown) {
                    out.skipped.push(shown);
                }
                continue;
            };
            if is_home_or_claude(&root, home) || root == own_root || found.iter().any(|(r, _)| *r == root) {
                continue;
            }
            found.push((root, via.clone()));
        }
    }
    let mut via = Vec::new();
    for (i, (root, from)) in found.iter().enumerate() {
        if i < RELATED_MAX {
            out.repos.push(repo_at(root));
            via.push(from.clone());
        } else {
            out.overflow.push(root.to_string_lossy().into_owned());
        }
    }
    Related { list: out, via, hub, files: read }
}

#[tauri::command(async)]
pub fn related_repos(dir: String) -> Result<RelatedRepos, String> {
    let dir = PathBuf::from(dir);
    if !dir.is_dir() {
        return Err(format!("Not a directory: {}", dir.display()));
    }
    Ok(related_in(&dir, crate::env_home().as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-sv3-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(&dir).unwrap()
    }

    fn has_git() -> bool {
        Command::new("git").arg("--version").output().is_ok_and(|o| o.status.success())
    }

    /// A git repository at `dir` on branch `main`, set up directly so it is
    /// not counted in `git::ASKED`.
    fn git_init(dir: &Path) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let out = Command::new("git").current_dir(dir).args(["init", "-q", "-b", "main"]).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        std::fs::canonicalize(dir).unwrap()
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    fn roots(r: &RelatedRepos) -> Vec<String> {
        r.repos.iter().map(|x| x.root.clone()).collect()
    }

    /// A `## Code` table with the `Checkout` column at `col` (0-based) of four.
    fn code_table(col: usize, cells: &[&str]) -> String {
        let mut head = vec!["Repo", "Default branch", "Who merges", "CI"];
        head.insert(col, "Checkout");
        let mut t = format!("# Access\n\n## Code\n| {} |\n|---|---|---|---|---|\n", head.join(" | "));
        for c in cells {
            let mut row = vec!["org/x", "main", "someone", "(fill in)"];
            row.insert(col, c);
            t.push_str(&format!("| {} |\n", row.join(" | ")));
        }
        t
    }

    #[test]
    fn sr_access_parse() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let base = temp("parse");
        let home = base.join("home");
        let hub = git_init(&base.join("hub"));
        let a = git_init(&base.join("a"));
        let b = git_init(&base.join("b"));
        // Built with `join`: on Windows `b` is a verbatim `\\?\` path, which takes no `/`.
        let deeper = b.join("sub").join("deeper");
        std::fs::create_dir_all(&deeper).unwrap();
        let c = git_init(&base.join("c"));
        let d = git_init(&home.join("d"));
        let z = git_init(&base.join("z"));
        std::fs::create_dir_all(base.join("plain")).unwrap();
        let cells = [
            format!("`{}`", s(&a)),
            s(&deeper),
            "../c".to_string(),
            "`~/d`".to_string(),
            "(fill in)".to_string(),
            String::new(),
            s(&base.join("nope")),
            s(&base.join("plain")),
        ];
        let cells: Vec<&str> = cells.iter().map(String::as_str).collect();
        // The column found by name, wherever it is; a later table is not read.
        for col in [0, 2, 4] {
            let text = format!("{}\n## Services\n| Service | Checkout |\n|---|---|\n| s | {} |\n", code_table(col, &cells), s(&z));
            write(&hub.join("ACCESS.md"), &text);
            crate::git::ASKED.with_borrow_mut(Vec::clear);
            let r = related_in(&hub, Some(&home));
            assert_eq!(roots(&r), vec![s(&a), s(&b), s(&c), s(&d)], "column {col}");
            assert_eq!(r.repos[1], Repo { root: s(&b), name: "b".into(), branch: "main".into() });
            assert_eq!(r.skipped, vec![s(&base.join("nope")), s(&base.join("plain"))]);
            assert!(r.overflow.is_empty());
            assert_eq!(r.own, Some(Repo { root: s(&hub), name: "hub".into(), branch: "main".into() }));
            // Read-only: git is asked only these.
            crate::git::ASKED.with_borrow(|asked| {
                assert!(!asked.is_empty());
                for q in asked {
                    assert!(q.starts_with("rev-parse --show-toplevel") || q.starts_with("symbolic-ref"), "asked git {q}");
                }
            });
        }
        assert_eq!(checkout_cells(&code_table(1, &["`x`", "(fill in)", "y"])), vec!["x", "y"]);

        // No ACCESS.md, or none with a `## Code` table: nothing.
        std::fs::remove_file(hub.join("ACCESS.md")).unwrap();
        let r = related_in(&hub, Some(&home));
        assert!(r.repos.is_empty() && r.skipped.is_empty() && r.overflow.is_empty());
        write(&hub.join("ACCESS.md"), &format!("# Access\n## Services\n| Service | Checkout |\n|---|---|\n| s | {} |\n", s(&a)));
        assert!(related_in(&hub, Some(&home)).repos.is_empty());
        // A folder outside git still reads its own ACCESS.md, with no own repo.
        let loose = base.join("plain");
        write(&loose.join("ACCESS.md"), &code_table(0, &[&s(&a)]));
        let r = related_in(&loose, Some(&home));
        assert_eq!((r.own.clone(), roots(&r)), (None, vec![s(&a)]));
        assert!(related_repos(s(&base.join("nope"))).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn sr_hub_root() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let base = temp("hub");
        let outer = base.join("outer");
        let top = git_init(&outer.join("top"));
        let app = top.join("projects/app");
        std::fs::create_dir_all(&app).unwrap();
        let (a, b, c) = (git_init(&base.join("a")), git_init(&base.join("b")), git_init(&base.join("c")));
        write(&top.join("ACCESS.md"), &code_table(1, &[&s(&a)]));
        write(&app.join("ACCESS.md"), &code_table(1, &[&s(&b)]));
        // Above the git top level: never read.
        write(&outer.join("ACCESS.md"), &code_table(1, &[&s(&c)]));
        write(&top.join("projects/ACCESS.md"), &code_table(1, &[&s(&c)]));

        let r = related_in(&app, Some(&base.join("home")));
        assert_eq!(roots(&r), vec![s(&b), s(&a)], "the folder's first, then the top level's");
        assert_eq!(r.own.map(|o| o.root), Some(s(&top)));
        let r = related_in(&top, Some(&base.join("home")));
        assert_eq!(roots(&r), vec![s(&a)]);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn sr_dedupe_and_cap() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let base = temp("dedupe");
        let home = git_init(&base.join("home"));
        std::fs::create_dir_all(home.join("notes")).unwrap();
        let claude = git_init(&home.join(".claude"));
        let claude_other = git_init(&home.join(".claude-work"));
        let hub = git_init(&base.join("hub"));
        let a = git_init(&base.join("a"));
        std::os::unix::fs::symlink(&a, base.join("link")).unwrap();
        let cells = [
            s(&a),
            s(&base.join("link")),
            ".".to_string(),
            s(&hub),
            "~".to_string(),
            "~/notes".to_string(),
            "~/.claude".to_string(),
            "~/.claude-work".to_string(),
            s(&claude),
            s(&claude_other),
        ];
        let cells: Vec<&str> = cells.iter().map(String::as_str).collect();
        write(&hub.join("ACCESS.md"), &code_table(1, &cells));
        let r = related_in(&hub, Some(&home));
        assert_eq!(roots(&r), vec![s(&a)], "one of the duplicates; never the own repo, ~ or ~/.claude*");
        assert!(r.skipped.is_empty(), "{:?}", r.skipped);

        // More than 12: the first 12 in table order, and the rest as overflow.
        let many: Vec<PathBuf> = (0..14).map(|i| git_init(&base.join(format!("r{i:02}")))).collect();
        let names: Vec<String> = many.iter().map(|p| s(p)).collect();
        write(&hub.join("ACCESS.md"), &code_table(1, &names.iter().map(String::as_str).collect::<Vec<_>>()));
        let r = related_in(&hub, Some(&home));
        assert_eq!(RELATED_MAX, 12);
        assert_eq!(roots(&r), names[..12].to_vec());
        assert_eq!(r.overflow, names[12..].to_vec());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Story CT5a, AC7: the Source tab (`related_in`, `related_repos`) never
    /// reads a hub's `projects/*/ACCESS.md`; only Code trail asks for them.
    #[test]
    fn ct5a_source_unchanged() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let base = temp("ct5a-source");
        let hub = base.join("hub");
        let (top, a) = (git_init(&base.join("top")), git_init(&base.join("a")));
        write(&hub.join("ACCESS.md"), &code_table(1, &[&s(&top)]));
        write(&hub.join("projects/a/ACCESS.md"), &code_table(1, &[&s(&a)]));
        let home = base.join("home");
        let r = related_in(&hub, Some(&home));
        assert_eq!(roots(&r), vec![s(&top)], "projects/a/ACCESS.md is not read");
        let w = related_with(&hub, Some(&home), false);
        assert_eq!((roots(&w.list), w.hub, w.files), (vec![s(&top)], false, vec!["ACCESS.md".to_string()]));
        let r = related_repos(s(&hub)).unwrap();
        assert!(!roots(&r).contains(&s(&a)), "{:?}", roots(&r));
        // Asked for, the same folder's hub links are read.
        let w = related_with(&hub, Some(&home), true);
        assert_eq!((roots(&w.list), w.hub), (vec![s(&top), s(&a)], true));
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Story CT5a (review L2): a FIFO named ACCESS.md is not read, so the
    /// list comes back rather than hanging.
    #[cfg(unix)]
    #[test]
    fn ct5a_fifo_access() {
        let base = temp("ct5a-fifo");
        let out = Command::new("mkfifo").arg(base.join("ACCESS.md")).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let (tx, rx) = std::sync::mpsc::channel();
        let dir = base.clone();
        std::thread::spawn(move || {
            let r = related_with(&dir, Some(&dir.join("home")), true);
            tx.send((roots(&r.list), r.files)).ok();
        });
        let (repos, files) = rx.recv_timeout(std::time::Duration::from_secs(5)).expect("related_with returned");
        assert!(repos.is_empty() && files.is_empty(), "{repos:?} {files:?}");
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Story CT5a (review L3): one checkout named several ways is resolved
    /// once: git is asked about it once, and it is listed once.
    #[test]
    fn ct5a_dedupe_before_git() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let base = temp("ct5a-dedupe");
        let hub = base.join("hub");
        let a = git_init(&base.join("a"));
        let cells = [s(&a), format!("{}/.", s(&a)), "../a".to_string(), s(&a)];
        let cells: Vec<&str> = cells.iter().map(String::as_str).collect();
        write(&hub.join("ACCESS.md"), &code_table(1, &cells));
        crate::git::ASKED.with_borrow_mut(Vec::clear);
        let r = related_in(&hub, Some(&base.join("home")));
        assert_eq!(roots(&r), vec![s(&a)]);
        let tops = crate::git::ASKED.with_borrow(|asked| asked.iter().filter(|q| q.starts_with("rev-parse --show-toplevel")).count());
        assert_eq!(tops, 2, "the hub's own, and a's once");
        let _ = std::fs::remove_dir_all(&base);
    }
}
