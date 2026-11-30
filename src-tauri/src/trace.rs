//! The Trace pane (story CV2): where a symbol is defined and who uses it.
//! TypeScript and JavaScript are traced in Monaco's TypeScript worker, which
//! gets the repository's files from `trace_sources`. Every other language is
//! traced by text: `git grep -w`, with the enclosing definition taken from the
//! nearest definition line above each hit. Nothing here writes, and the only
//! process is `git grep`, through `git::run` (so `--no-optional-locks`).
//! Contract: `.ade/context/trace.md`.

use crate::git::{self, GIT};
use std::path::{Component, Path};

/// The git subcommands CV2 runs. `tr_read_only` checks every call.
#[cfg(test)]
const SUBCOMMANDS: &[&str] = &["grep"];

/// At most this many rows per level, and the answer says when there were more.
pub const TRACE_MAX_ROWS: usize = 200;
/// A row's line is cut to this many characters.
const ROW_TEXT_MAX_CHARS: usize = 300;
/// Generated folders, skipped wherever they are, ignored by git or not.
const GENERATED: &[&str] = &["node_modules", "target", "dist", ".git"];
/// What `trace_sources` hands the TypeScript worker, at most.
const SOURCES_MAX_FILES: usize = 4000;
const SOURCES_MAX_FILE_BYTES: u64 = 1024 * 1024;
const SOURCES_MAX_TOTAL_BYTES: usize = 32 * 1024 * 1024;
/// `git grep` stops after this many lines per file: one more than a level
/// shows, so a level still knows it was cut.
const GREP_MAX_PER_FILE: usize = TRACE_MAX_ROWS + 1;
/// At most this much of what `git grep` printed is read.
const GREP_MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
const TS_EXTENSIONS: &[&str] = &["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"];

#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Enclosing {
    pub name: String,
    /// 1-based.
    pub line: usize,
}

#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TextHit {
    /// Relative to the root, `/`-separated.
    pub path: String,
    /// 1-based.
    pub line: usize,
    pub text: String,
    /// The definition the hit sits in, if one is found above it.
    pub enclosing: Option<Enclosing>,
    /// The hit's own line defines the name.
    pub definition: bool,
}

#[derive(serde::Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TextHits {
    pub hits: Vec<TextHit>,
    /// More than `TRACE_MAX_ROWS` matched; only the first ones are here.
    pub truncated: bool,
}

#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TextCall {
    pub name: String,
    /// 1-based, where it is first called in the body.
    pub line: usize,
    pub text: String,
}

#[derive(serde::Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TextCalls {
    pub calls: Vec<TextCall>,
    pub truncated: bool,
}

#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SourceFile {
    /// Relative to the root, `/`-separated.
    pub path: String,
    pub text: String,
}

#[derive(serde::Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Sources {
    pub files: Vec<SourceFile>,
    /// A limit was reached; some files were left out.
    pub truncated: bool,
}

fn is_ident(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_alphanumeric() || c == '_' || c == '$')
}

fn root_dir(root: &str) -> Result<&Path, String> {
    let dir = Path::new(root);
    if !dir.is_dir() {
        return Err(format!("Not a directory: {root}"));
    }
    Ok(dir)
}

/// A relative path inside the root: no absolute path, no `..`.
fn inside(root: &Path, rel: &str) -> Result<std::path::PathBuf, String> {
    let p = Path::new(rel);
    if rel.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("Not a path inside the repository: {rel}"));
    }
    Ok(root.join(p))
}

/// Why a file in the root was not read.
#[derive(Debug, PartialEq)]
enum Unread {
    /// It resolves (through a symlink) to somewhere outside the root.
    Outside,
    /// Over `SOURCES_MAX_FILE_BYTES`.
    TooLarge,
    Failed(String),
}

/// Reads `file`, a path under `root` (canonical), if what it resolves to is
/// inside `root` and no larger than `SOURCES_MAX_FILE_BYTES`.
fn read_inside(root: &Path, file: &Path) -> Result<String, Unread> {
    let real = std::fs::canonicalize(file).map_err(|e| Unread::Failed(e.to_string()))?;
    if !real.starts_with(root) {
        return Err(Unread::Outside);
    }
    let meta = std::fs::metadata(&real).map_err(|e| Unread::Failed(e.to_string()))?;
    if meta.len() > SOURCES_MAX_FILE_BYTES {
        return Err(Unread::TooLarge);
    }
    std::fs::read_to_string(&real).map_err(|e| Unread::Failed(e.to_string()))
}

fn canonical_root(dir: &Path) -> Result<std::path::PathBuf, String> {
    std::fs::canonicalize(dir).map_err(|e| format!("Failed to resolve {}: {e}", dir.display()))
}

fn is_generated(rel: &str) -> bool {
    rel.split('/').any(|part| GENERATED.contains(&part))
}

fn cut(text: &str) -> String {
    text.trim_end_matches(['\r', '\n']).chars().take(ROW_TEXT_MAX_CHARS).collect()
}

fn indent(line: &str) -> usize {
    line.chars().take_while(|c| c.is_whitespace()).map(|c| if c == '\t' { 4 } else { 1 }).sum()
}

fn ident_at(s: &str) -> Option<&str> {
    let end = s.find(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$')).unwrap_or(s.len());
    let name = &s[..end];
    is_ident(name).then_some(name)
}

/// Strip the first of `words` (followed by a space) that `s` starts with.
fn strip_word<'a>(s: &'a str, words: &[&str]) -> Option<&'a str> {
    words.iter().find_map(|w| s.strip_prefix(w).and_then(|r| r.strip_prefix(' ')).map(str::trim_start))
}

/// Strip any of the `mods` words in front, as many as there are.
fn strip_mods<'a>(mut s: &'a str, mods: &[&str]) -> &'a str {
    while let Some(r) = strip_word(s, mods) {
        s = r;
    }
    s
}

/// What a line defines, by the file's language: `(name, is_function)`. A
/// pattern per language, not a parser; the rows it feeds say "text match".
fn definition(ext: &str, line: &str) -> Option<(String, bool)> {
    let s = line.trim_start();
    let found = match ext {
        "rs" => rust_definition(s),
        "py" | "pyi" => python_definition(s),
        "go" => go_definition(s),
        "sh" | "bash" | "zsh" | "ksh" => shell_definition(s),
        _ => None,
    };
    found.or_else(|| generic_definition(s))
}

fn rust_definition(s: &str) -> Option<(String, bool)> {
    let mut s = s;
    if let Some(r) = s.strip_prefix("pub") {
        s = if let Some(r) = r.strip_prefix('(') { r.split_once(')')?.1.trim_start() } else { r.strip_prefix(' ')?.trim_start() };
    }
    let s = strip_mods(s, &["async", "const", "unsafe", "default", "extern \"C\"", "extern"]);
    if let Some(r) = strip_word(s, &["fn"]) {
        return ident_at(r).map(|n| (n.to_string(), true));
    }
    strip_word(s, &["struct", "enum", "trait", "type", "mod", "union", "static", "const"])
        .and_then(ident_at)
        .map(|n| (n.to_string(), false))
}

fn python_definition(s: &str) -> Option<(String, bool)> {
    let s = strip_mods(s, &["async"]);
    if let Some(r) = strip_word(s, &["def"]) {
        return ident_at(r).map(|n| (n.to_string(), true));
    }
    strip_word(s, &["class"]).and_then(ident_at).map(|n| (n.to_string(), false))
}

fn go_definition(s: &str) -> Option<(String, bool)> {
    let r = strip_word(s, &["func"])?;
    // A method: `func (r *T) Name(`.
    let r = if let Some(rest) = r.strip_prefix('(') { rest.split_once(')')?.1.trim_start() } else { r };
    ident_at(r).map(|n| (n.to_string(), true))
}

fn shell_definition(s: &str) -> Option<(String, bool)> {
    if let Some(r) = strip_word(s, &["function"]) {
        return ident_at(r).map(|n| (n.to_string(), true));
    }
    let name = ident_at(s)?;
    s[name.len()..].trim_start().starts_with("()").then(|| (name.to_string(), true))
}

/// JavaScript-like and anything else: `function name` and `class name`.
fn generic_definition(s: &str) -> Option<(String, bool)> {
    let s = strip_mods(s, &["export", "default", "async", "public", "private", "protected", "static", "abstract"]);
    if let Some(r) = strip_word(s, &["function", "function*"]) {
        return ident_at(r).map(|n| (n.to_string(), true));
    }
    strip_word(s, &["class", "interface"]).and_then(ident_at).map(|n| (n.to_string(), false))
}

fn extension(rel: &str) -> &str {
    let base = rel.rsplit('/').next().unwrap_or(rel);
    base.rsplit_once('.').map(|(_, e)| e).unwrap_or("")
}

/// The nearest definition above line `idx` (0-based) that it is indented
/// under: a function, or else a class-like definition.
fn enclosing(ext: &str, lines: &[&str], idx: usize) -> Option<Enclosing> {
    let own = indent(lines.get(idx)?);
    let mut limit = own;
    for i in (0..idx).rev() {
        let line = lines[i];
        if line.trim().is_empty() {
            continue;
        }
        let ind = indent(line);
        if ind >= limit {
            continue;
        }
        if let Some((name, _)) = definition(ext, line) {
            return Some(Enclosing { name, line: i + 1 });
        }
        limit = ind;
        if limit == 0 {
            break;
        }
    }
    None
}

fn in_repo(dir: &Path) -> bool {
    dir.ancestors().any(|d| d.join(".git").exists())
}

/// Every hit of `name` as a whole word in the root's text files (git's ignore
/// rules, generated folders left out), each with the definition around it.
#[tauri::command(async)]
pub fn trace_grep(root: String, name: String) -> Result<TextHits, String> {
    let dir = root_dir(&root)?;
    if !is_ident(&name) {
        return Err(format!("Not a name: {name}"));
    }
    let args = grep_args(&name, in_repo(dir));
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    // No match is an exit code of 1, which run() answers as None.
    let out = git::run(GIT, dir, &args).unwrap_or_default();
    Ok(hits_from(&canonical_root(dir)?, &name, &out, GREP_MAX_OUTPUT_BYTES))
}

/// The `git grep` arguments for `name`.
fn grep_args(name: &str, in_repo: bool) -> Vec<String> {
    let mut args: Vec<String> = ["grep", "-w", "-n", "-I", "-z", "--no-color", "-F", "-e", name].map(String::from).to_vec();
    args.push(format!("--max-count={GREP_MAX_PER_FILE}"));
    if in_repo {
        args.push("--untracked".into());
    } else {
        args.extend(["--no-index", "--exclude-standard"].map(String::from));
    }
    args.extend(
        ["--", ".", ":(exclude,glob)**/node_modules/**", ":(exclude,glob)**/target/**", ":(exclude,glob)**/dist/**"]
            .map(String::from),
    );
    args
}

/// The hits in what `git grep -z -n` printed, reading at most `cap` bytes of
/// it. `root` is canonical. A hit in a file that resolves outside it is left
/// out; a file too large to read is listed without its enclosing definition.
fn hits_from(root: &Path, name: &str, out: &str, cap: usize) -> TextHits {
    let mut result = TextHits::default();
    let mut files: std::collections::HashMap<String, Result<String, Unread>> = std::collections::HashMap::new();
    let mut read = 0usize;
    for record in out.split_inclusive('\n') {
        read += record.len();
        if read > cap {
            result.truncated = true;
            break;
        }
        let record = record.strip_suffix('\n').unwrap_or(record);
        let mut parts = record.splitn(3, '\0');
        let (Some(path), Some(line), Some(text)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let Ok(line) = line.parse::<usize>() else { continue };
        let path = path.trim_start_matches("./").replace('\\', "/");
        if is_generated(&path) {
            continue;
        }
        if result.hits.len() == TRACE_MAX_ROWS {
            result.truncated = true;
            break;
        }
        let ext = extension(&path).to_ascii_lowercase();
        let body = files.entry(path.clone()).or_insert_with(|| read_inside(root, &root.join(&path)));
        if body.as_ref().err() == Some(&Unread::Outside) {
            continue;
        }
        let lines: Vec<&str> = body.as_deref().map(|b| b.lines().collect()).unwrap_or_default();
        let defines = definition(&ext, text).is_some_and(|(n, _)| n == name);
        let around = if lines.is_empty() { None } else { enclosing(&ext, &lines, line - 1) };
        result.hits.push(TextHit { path, line, text: cut(text), enclosing: around, definition: defines });
    }
    result
}

const NOT_CALLS: &[&str] = &[
    "if", "for", "while", "switch", "match", "return", "catch", "fn", "def", "func", "function", "elif", "and", "or",
    "not", "in", "await", "typeof", "sizeof", "print", "with", "assert", "loop", "else", "do", "case", "class", "super",
];

/// What the definition on `line` (1-based) of `path` calls: each name written
/// as `name(` in its body, once, by the text. The body is the lines after it
/// indented deeper than it.
#[tauri::command(async)]
pub fn trace_calls_text(root: String, path: String, line: usize) -> Result<TextCalls, String> {
    let dir = root_dir(&root)?;
    let root = canonical_root(dir)?;
    let file = inside(&root, &path)?;
    let text = read_inside(&root, &file).map_err(|e| match e {
        Unread::Outside => format!("{path} resolves outside the repository"),
        Unread::TooLarge => format!("{path} is too large to trace"),
        Unread::Failed(e) => format!("Failed to read {path}: {e}"),
    })?;
    let lines: Vec<&str> = text.lines().collect();
    let Some(head) = line.checked_sub(1).and_then(|i| lines.get(i)) else {
        return Ok(TextCalls::default());
    };
    let own = definition(&extension(&path).to_ascii_lowercase(), head).map(|(n, _)| n);
    let base = indent(head);
    let mut result = TextCalls::default();
    let mut seen = std::collections::HashSet::new();
    // The head's own line too: a one-line body.
    for (i, l) in lines.iter().enumerate().skip(line - 1) {
        if i >= line && !l.trim().is_empty() && indent(l) <= base {
            break;
        }
        let code = if i == line - 1 { l.split_once(['(', ':']).map(|(_, r)| r).unwrap_or("") } else { l };
        for name in called_names(code) {
            if NOT_CALLS.contains(&name) || own.as_deref() == Some(name) || !seen.insert(name.to_string()) {
                continue;
            }
            if result.calls.len() == TRACE_MAX_ROWS {
                result.truncated = true;
                return Ok(result);
            }
            result.calls.push(TextCall { name: name.to_string(), line: i + 1, text: cut(l.trim_start()) });
        }
    }
    Ok(result)
}

/// The names written as `name(` in a line.
fn called_names(line: &str) -> Vec<&str> {
    let mut names = Vec::new();
    let bytes = line.as_bytes();
    let mut start = None;
    for (i, c) in line.char_indices() {
        let word = c.is_alphanumeric() || c == '_' || c == '$';
        match (word, start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                let rest = line[i..].trim_start();
                let before = if s == 0 { b' ' } else { bytes[s - 1] };
                if rest.starts_with('(') && before != b'#' && is_ident(&line[s..i]) {
                    names.push(&line[s..i]);
                }
                start = None;
            }
            _ => {}
        }
    }
    names
}

/// The repository's TypeScript and JavaScript files, for the worker. The
/// same ignore rules as the source tab, generated folders left out, within
/// the limits above.
#[tauri::command(async)]
pub fn trace_sources(root: String) -> Result<Sources, String> {
    let dir = root_dir(&root)?;
    let mut b = ignore::WalkBuilder::new(dir);
    b.hidden(false)
        .parents(true)
        .git_ignore(true)
        .git_exclude(true)
        .git_global(false)
        .ignore(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| !GENERATED.contains(&e.file_name().to_string_lossy().as_ref()));
    let mut result = Sources::default();
    let mut total = 0usize;
    let mut paths: Vec<std::path::PathBuf> = b
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .map(|e| e.into_path())
        .filter(|p| p.extension().and_then(|e| e.to_str()).is_some_and(|e| TS_EXTENSIONS.contains(&e)))
        .collect();
    paths.sort();
    for p in paths {
        let Ok(rel) = p.strip_prefix(dir) else { continue };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if is_generated(&rel) {
            continue;
        }
        if result.files.len() == SOURCES_MAX_FILES {
            result.truncated = true;
            break;
        }
        let Ok(meta) = std::fs::metadata(&p) else { continue };
        if meta.len() > SOURCES_MAX_FILE_BYTES {
            result.truncated = true;
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&p) else { continue };
        if total + text.len() > SOURCES_MAX_TOTAL_BYTES {
            result.truncated = true;
            break;
        }
        total += text.len();
        result.files.push(SourceFile { path: rel, text });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::process::Command;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-cv2-{name}-{}", std::process::id()));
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

    const RUST: &str = "pub fn parse_line(s: &str) -> usize {\n    s.len()\n}\n\nimpl Reader {\n    pub(crate) fn read_all(&self) -> usize {\n        let n = parse_line(\"a\");\n        n\n    }\n}\n\nfn main() {\n    println!(\"{}\", parse_line(\"b\"));\n}\n";
    const PYTHON: &str = "class Loader:\n    def load(self, path):\n        return read_rows(path)\n\n\ndef read_rows(path):\n    return open(path).readlines()\n\n\nasync def main():\n    rows = read_rows(\"x\")\n    print(rows)\n";

    /// A repository with one commit: a Rust file and a Python file.
    fn repo(name: &str) -> PathBuf {
        let dir = temp(name);
        sh_git(&dir, &["init", "-q"]);
        write(&dir, "src/reader.rs", RUST);
        write(&dir, "tools/load.py", PYTHON);
        sh_git(&dir, &["add", "-A"]);
        sh_git(&dir, &["commit", "-q", "-m", "one"]);
        dir
    }

    fn hit<'a>(hits: &'a TextHits, path: &str, line: usize) -> &'a TextHit {
        hits.hits.iter().find(|h| h.path == path && h.line == line).unwrap_or_else(|| panic!("no hit {path}:{line} in {hits:?}"))
    }

    #[test]
    fn tr_text_match_fallback() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("text");
        let root = dir.to_string_lossy().into_owned();

        // Rust: the definition, and each caller with its enclosing fn.
        let rs = trace_grep(root.clone(), "parse_line".into()).unwrap();
        assert_eq!(rs.hits.len(), 3, "{rs:?}");
        assert!(hit(&rs, "src/reader.rs", 1).definition);
        assert_eq!(hit(&rs, "src/reader.rs", 7).enclosing, Some(Enclosing { name: "read_all".into(), line: 6 }));
        assert!(!hit(&rs, "src/reader.rs", 7).definition);
        assert_eq!(hit(&rs, "src/reader.rs", 13).enclosing, Some(Enclosing { name: "main".into(), line: 12 }));
        assert_eq!(hit(&rs, "src/reader.rs", 13).text, "    println!(\"{}\", parse_line(\"b\"));");

        // Python: a method and an async def; whole words only.
        let py = trace_grep(root.clone(), "read_rows".into()).unwrap();
        assert_eq!(py.hits.len(), 3, "{py:?}");
        assert!(hit(&py, "tools/load.py", 6).definition);
        assert_eq!(hit(&py, "tools/load.py", 3).enclosing, Some(Enclosing { name: "load".into(), line: 2 }));
        assert_eq!(hit(&py, "tools/load.py", 11).enclosing, Some(Enclosing { name: "main".into(), line: 10 }));
        assert!(trace_grep(root.clone(), "read".into()).unwrap().hits.is_empty(), "read is not a whole word here");

        // An untracked file is searched too, as the Changes panel lists it.
        write(&dir, "src/new.rs", "fn fresh() {\n    parse_line(\"c\");\n}\n");
        let rs = trace_grep(root.clone(), "parse_line".into()).unwrap();
        assert_eq!(hit(&rs, "src/new.rs", 2).enclosing, Some(Enclosing { name: "fresh".into(), line: 1 }));

        // The Calls side, by text: what read_all and main call.
        let calls = trace_calls_text(root.clone(), "src/reader.rs".into(), 6).unwrap();
        assert_eq!(calls.calls.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), vec!["parse_line"]);
        assert_eq!(calls.calls[0].line, 7);
        let calls = trace_calls_text(root.clone(), "tools/load.py".into(), 6).unwrap();
        assert_eq!(calls.calls.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), vec!["open", "readlines"]);

        // Not a name, a path outside the root, or a folder that isn't one.
        assert!(trace_grep(root.clone(), "a b".into()).is_err());
        assert!(trace_grep(root.clone(), "-e".into()).is_err());
        assert!(trace_calls_text(root.clone(), "../x.rs".into(), 1).is_err());
        assert!(trace_calls_text(root.clone(), "/etc/hosts".into(), 1).is_err());
        assert!(trace_grep(dir.join("missing").to_string_lossy().into_owned(), "x".into()).is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn tr_definition_patterns() {
        let cases: &[(&str, &str, Option<(&str, bool)>)] = &[
            ("rs", "pub(crate) async fn go_on(x: u8) {", Some(("go_on", true))),
            ("rs", "    unsafe extern \"C\" fn raw() {", Some(("raw", true))),
            ("rs", "pub struct Reader {", Some(("Reader", false))),
            ("rs", "    let x = fn_ptr;", None),
            ("py", "    async def fetch(self):", Some(("fetch", true))),
            ("py", "class Loader(Base):", Some(("Loader", false))),
            ("go", "func (r *Repo) Save(ctx context.Context) error {", Some(("Save", true))),
            ("go", "func main() {", Some(("main", true))),
            ("sh", "deploy() {", Some(("deploy", true))),
            ("sh", "function clean {", Some(("clean", true))),
            ("sh", "echo deploy", None),
            ("ts", "export default async function load() {", Some(("load", true))),
        ];
        for (ext, line, want) in cases {
            assert_eq!(definition(ext, line), want.map(|(n, f)| (n.to_string(), f)), "{ext}: {line}");
        }
    }

    #[test]
    fn tr_read_only() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = repo("readonly");
        git::ASKED.with_borrow_mut(|a| a.clear());
        let root = dir.to_string_lossy().into_owned();
        trace_grep(root.clone(), "parse_line".into()).unwrap();
        trace_grep(root.clone(), "nothing_here".into()).unwrap();
        trace_calls_text(root.clone(), "src/reader.rs".into(), 6).unwrap();
        trace_sources(root.clone()).unwrap();
        // Outside a repository: still only grep.
        let loose = temp("readonly-loose");
        write(&loose, "a.py", "def f():\n    g()\n");
        let hits = trace_grep(loose.to_string_lossy().into_owned(), "g".into()).unwrap();
        assert_eq!(hits.hits.len(), 1, "{hits:?}");

        let asked = git::ASKED.with_borrow(|a| a.clone());
        assert_eq!(asked.len(), 3, "one git run per trace_grep: {asked:?}");
        for a in &asked {
            let sub = a.split(' ').next().unwrap_or("");
            assert!(SUBCOMMANDS.contains(&sub), "CV2 ran `git {a}`");
        }
        // Every call goes through git::run, which puts --no-optional-locks
        // first: this module spawns nothing of its own and writes nothing.
        assert_eq!(git::arguments(&["grep"]), vec!["--no-optional-locks", "grep"]);
        // A Windows checkout may have CRLF line endings.
        let src = include_str!("trace.rs").replace("\r\n", "\n");
        let body = &src[..src.find("#[cfg(test)]\nmod tests").expect("the tests module")];
        assert!(!body.contains(concat!("Command", "::new")), "trace.rs spawns a process itself");
        assert!(!body.contains("git::code("), "trace.rs uses only git::run");
        for w in ["std::fs::write", "File::create", "OpenOptions", "remove_file", "create_dir"] {
            assert!(!body.contains(w), "trace.rs writes: {w}");
        }

        // The front end's Trace code calls only these commands.
        let front = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src");
        let allowed = ["trace_grep", "trace_calls_text", "trace_sources", "changes_status"];
        let mut called = Vec::new();
        for f in ["components/trace/TracePane.tsx", "lib/trace.ts", "lib/traceWorker.ts"] {
            let src = std::fs::read_to_string(front.join(f)).unwrap_or_else(|e| panic!("{f}: {e}"));
            for part in src.split("invoke").skip(1) {
                let part = part.strip_prefix('<').map(|r| &r[r.find(">(").map(|i| i + 1).unwrap_or(0)..]).unwrap_or(part);
                if let Some(r) = part.strip_prefix("(\"") {
                    called.push(r[..r.find('"').unwrap()].to_string());
                }
            }
        }
        assert!(called.iter().any(|c| c == "trace_grep"), "parsed the invoke calls: {called:?}");
        for c in &called {
            assert!(allowed.contains(&c.as_str()), "the Trace pane calls {c}");
        }
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(loose).ok();
    }

    #[test]
    fn tr_limits() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = temp("limits");
        sh_git(&dir, &["init", "-q"]);
        let many: String = (0..250).map(|i| format!("fn f{i}() {{\n    hot();\n}}\n")).collect();
        write(&dir, "src/many.rs", &many);
        write(&dir, ".gitignore", "build/\n");
        write(&dir, "build/out.rs", "fn g() { hot(); }\n");
        write(&dir, "node_modules/pkg/index.js", "hot();\n");
        write(&dir, "sub/target/gen.rs", "fn h() { hot(); }\n");
        write(&dir, "web/dist/app.js", "hot();\n");
        write(&dir, "web/app.ts", "export function a() { hot(); }\n");
        write(&dir, "web/node_modules/m/x.ts", "hot();\n");
        sh_git(&dir, &["add", "-f", "src", "web/app.ts", "node_modules", "sub", "web/dist"]);
        sh_git(&dir, &["commit", "-q", "-m", "one"]);
        let root = dir.to_string_lossy().into_owned();

        let hits = trace_grep(root.clone(), "hot".into()).unwrap();
        assert_eq!(hits.hits.len(), TRACE_MAX_ROWS);
        assert!(hits.truncated);
        for h in &hits.hits {
            assert!(h.path == "src/many.rs" || h.path == "web/app.ts", "{} is generated or ignored", h.path);
        }

        let sources = trace_sources(root.clone()).unwrap();
        let paths: Vec<_> = sources.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, vec!["web/app.ts"]);
        assert!(!sources.truncated);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn tr_limits_grep_output() {
        // git grep stops after one more line than a level shows, per file.
        let args = grep_args("hot", true);
        assert!(args.iter().any(|a| *a == format!("--max-count={}", TRACE_MAX_ROWS + 1)), "{args:?}");
        assert_eq!(grep_args("hot", false).iter().filter(|a| a.starts_with("--max-count=")).count(), 1);
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        // One file with more hits than a level shows is still marked truncated.
        let dir = temp("grep-output");
        sh_git(&dir, &["init", "-q"]);
        let many: String = (0..250).map(|i| format!("fn f{i}() {{\n    hot();\n}}\n")).collect();
        write(&dir, "src/many.rs", &many);
        let hits = trace_grep(dir.to_string_lossy().into_owned(), "hot".into()).unwrap();
        assert_eq!(hits.hits.len(), TRACE_MAX_ROWS);
        assert!(hits.truncated);

        // Only the first GREP_MAX_OUTPUT_BYTES of what git printed are kept.
        write(&dir, "a.rs", "fn a() {\n    hot();\n}\n");
        let record = "a.rs\u{0}2\u{0}    hot();\n";
        let out = record.repeat(10);
        let canon = std::fs::canonicalize(&dir).unwrap();
        let all = hits_from(&canon, "hot", &out, out.len());
        assert_eq!(all.hits.len(), 10);
        assert!(!all.truncated);
        let cut_short = hits_from(&canon, "hot", &out, record.len() * 3 + 1);
        assert_eq!(cut_short.hits.len(), 3, "{cut_short:?}");
        assert!(cut_short.truncated);
        assert_eq!(cut_short.hits[0].enclosing, Some(Enclosing { name: "a".into(), line: 1 }));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn tr_limits_large_files() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let dir = temp("large-files");
        sh_git(&dir, &["init", "-q"]);
        let mut big = String::from("fn big() {\n    hot();\n}\n");
        while big.len() as u64 <= SOURCES_MAX_FILE_BYTES {
            big.push_str("// padding padding padding padding padding padding padding padding\n");
        }
        write(&dir, "src/big.rs", &big);
        write(&dir, "src/small.rs", "fn small() {\n    hot();\n}\n");
        let root = dir.to_string_lossy().into_owned();
        let hits = trace_grep(root.clone(), "hot".into()).unwrap();
        // The hit in the big file is listed, but the file is not read for its enclosing definition.
        assert_eq!(hit(&hits, "src/big.rs", 2).enclosing, None);
        assert_eq!(hit(&hits, "src/small.rs", 2).enclosing, Some(Enclosing { name: "small".into(), line: 1 }));
        let err = trace_calls_text(root.clone(), "src/big.rs".into(), 1).unwrap_err();
        assert!(err.contains("too large"), "{err}");
        assert_eq!(trace_calls_text(root, "src/small.rs".into(), 1).unwrap().calls.len(), 1);
        std::fs::remove_dir_all(dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn tr_read_only_symlinks() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let outside = temp("symlink-outside");
        write(&outside, "hot.rs", "fn secret() {\n    hot();\n}\n");
        let dir = temp("symlink-repo");
        sh_git(&dir, &["init", "-q"]);
        write(&dir, "src/own.rs", "fn own() {\n    hot();\n}\n");
        write(&dir, "src/inner/ok.rs", "fn inner() {\n    hot();\n}\n");
        // A link that leaves the repository, and one that stays inside it.
        std::os::unix::fs::symlink(outside.join("hot.rs"), dir.join("src/link.rs")).unwrap();
        std::os::unix::fs::symlink(dir.join("src/inner/ok.rs"), dir.join("src/near.rs")).unwrap();
        let root = dir.to_string_lossy().into_owned();

        let hits = trace_grep(root.clone(), "hot".into()).unwrap();
        assert!(hits.hits.iter().all(|h| h.path != "src/link.rs"), "read outside the repository: {hits:?}");
        assert!(hits.hits.iter().all(|h| h.enclosing.as_ref().is_none_or(|e| e.name != "secret")), "{hits:?}");
        hit(&hits, "src/own.rs", 2);

        let err = trace_calls_text(root.clone(), "src/link.rs".into(), 1).unwrap_err();
        assert!(err.contains("outside the repository"), "{err}");
        assert_eq!(trace_calls_text(root, "src/near.rs".into(), 1).unwrap().calls.len(), 1);
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(outside).ok();
    }
}
