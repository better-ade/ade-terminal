//! The source tab (story SV1): a project's tree, one level at a time, and a
//! search across its files. Both respect `.gitignore` (the `ignore` crate) and
//! the search runs in-process (the `grep` crate); no ripgrep is bundled.
//! Nothing here writes: the tab reads files through `read_text_head` and
//! follows them with `watch_file`, like the side panel.
//! Contract: `.ade/context/source-tab.md`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// What the source tab may call. `sv_read_only` checks that the tab's code
/// calls nothing else and that none of these writes.
#[cfg(test)]
const SOURCE_TAB_COMMANDS: &[&str] = &[
    "project_root",
    "source_list_dir",
    "source_search",
    "source_search_roots",
    "related_repos",
    "read_text_head",
    "watch_file",
    "unwatch_directory",
];

/// At most this many hits come back from one search.
pub const SEARCH_MAX_HITS: usize = 1000;
/// A hit's line is cut to this many characters.
const HIT_TEXT_MAX_CHARS: usize = 500;

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceEntry {
    name: String,
    path: String,
    is_dir: bool,
}

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    /// Absolute, for opening the file.
    path: String,
    /// Relative to the searched root, `/`-separated, for showing.
    rel: String,
    /// 1-based.
    line: u64,
    text: String,
    /// The root searched, from `source_search_roots` only.
    #[serde(skip_serializing_if = "Option::is_none")]
    root: Option<String>,
}

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    hits: Vec<SearchHit>,
    /// More than `SEARCH_MAX_HITS` matched; only the first ones are here.
    truncated: bool,
    /// A newer search started; what is here is incomplete and stale.
    cancelled: bool,
}

/// A walker over `dir` with the tab's rules: `.gitignore` (and the parents'
/// ignore files, and `.git/info/exclude`) respected even outside a git repo,
/// dotfiles shown, `.git` itself never.
fn walker(dir: &Path) -> ignore::WalkBuilder {
    let mut b = ignore::WalkBuilder::new(dir);
    b.hidden(false)
        .parents(true)
        .git_ignore(true)
        .git_exclude(true)
        .git_global(false)
        .ignore(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| e.file_name() != ".git");
    b
}

/// One level of `dir`: folders first, then case-insensitive by name.
fn list_dir_in(dir: &Path) -> Result<Vec<SourceEntry>, String> {
    let meta = std::fs::metadata(dir).map_err(|e| format!("Failed to read directory {}: {}", dir.display(), e))?;
    if !meta.is_dir() {
        return Err(format!("Not a directory: {}", dir.display()));
    }
    let mut out = Vec::new();
    for entry in walker(dir).max_depth(Some(1)).build().flatten() {
        if entry.depth() == 0 {
            continue;
        }
        let path = entry.path();
        // A link to a folder lists as a folder (its target is read on expand).
        let is_dir = std::fs::metadata(path).map(|m| m.is_dir()).unwrap_or(false);
        out.push(SourceEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: path.to_string_lossy().into_owned(),
            is_dir,
        });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

/// The search behind `source_search`: `query` as a literal, smart case
/// (case-insensitive unless it has a capital), over every non-ignored,
/// non-binary file under `root`, in path order. `stop` is asked before each
/// file and each hit; once it says true the search ends, `cancelled`.
fn search_in(root: &Path, query: &str, stop: &dyn Fn() -> bool) -> Result<SearchResult, String> {
    if !query.is_empty() && !root.is_dir() {
        return Err(format!("Not a directory: {}", root.display()));
    }
    search_many(&[root], false, query, stop)
}

/// The search behind `source_search_roots` (story SV3): `search_in` over each
/// root in turn, one cap and one `stop` for them all, each hit tagged with its
/// root. A root that isn't a folder is passed over.
fn search_roots_in(roots: &[PathBuf], query: &str, stop: &dyn Fn() -> bool) -> Result<SearchResult, String> {
    let roots: Vec<&Path> = roots.iter().map(PathBuf::as_path).filter(|r| r.is_dir()).collect();
    search_many(&roots, true, query, stop)
}

fn search_many(roots: &[&Path], tag: bool, query: &str, stop: &dyn Fn() -> bool) -> Result<SearchResult, String> {
    use grep::regex::RegexMatcherBuilder;
    use grep::searcher::{sinks::Lossy, BinaryDetection, SearcherBuilder};

    let mut result = SearchResult { hits: Vec::new(), truncated: false, cancelled: false };
    if query.is_empty() {
        return Ok(result);
    }
    let matcher = RegexMatcherBuilder::new()
        .case_smart(true)
        .fixed_strings(true)
        .build(query)
        .map_err(|e| format!("Bad search: {e}"))?;
    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(0))
        .line_number(true)
        .build();

    'roots: for root in roots {
        let root_tag = tag.then(|| root.to_string_lossy().into_owned());
        let walk = walker(root).sort_by_file_path(|a, b| a.cmp(b)).build();
        for entry in walk.flatten() {
            if stop() {
                result.cancelled = true;
                break 'roots;
            }
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            let path = entry.path();
            let rel = path
                .strip_prefix(root)
                .unwrap_or(path)
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            let mut done = false;
            let sink = Lossy(|line, text| {
                if stop() {
                    result.cancelled = true;
                    done = true;
                    return Ok(false);
                }
                if result.hits.len() == SEARCH_MAX_HITS {
                    result.truncated = true;
                    done = true;
                    return Ok(false);
                }
                let text = text.trim_end_matches(['\n', '\r']);
                result.hits.push(SearchHit {
                    path: path.to_string_lossy().into_owned(),
                    rel: rel.clone(),
                    line,
                    text: text.chars().take(HIT_TEXT_MAX_CHARS).collect(),
                    root: root_tag.clone(),
                });
                Ok(true)
            });
            // A file that can't be read is skipped, as ripgrep does.
            let _ = searcher.search_path(&matcher, path, sink);
            if done {
                break 'roots;
            }
        }
    }
    Ok(result)
}

/// Bumped by every `source_search`: an older search still running sees it
/// changed and stops.
static SEARCH_GENERATION: AtomicU64 = AtomicU64::new(0);

#[tauri::command(async)]
pub fn source_list_dir(path: String) -> Result<Vec<SourceEntry>, String> {
    list_dir_in(Path::new(&path))
}

#[tauri::command(async)]
pub fn source_search(root: String, query: String) -> Result<SearchResult, String> {
    let mine = SEARCH_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    search_in(Path::new(&root), &query, &|| SEARCH_GENERATION.load(Ordering::SeqCst) != mine)
}

/// Story SV3: one search over several roots (`.ade/context/source-tab.md`),
/// in the same app-wide generation as `source_search`, so either cancels the
/// other.
#[tauri::command(async)]
pub fn source_search_roots(roots: Vec<String>, query: String) -> Result<SearchResult, String> {
    let mine = SEARCH_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let roots: Vec<PathBuf> = roots.into_iter().map(PathBuf::from).collect();
    search_roots_in(&roots, &query, &|| SEARCH_GENERATION.load(Ordering::SeqCst) != mine)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::path::PathBuf;

    /// The tests that move the app-wide `SEARCH_GENERATION` run one at a time,
    /// or one would cancel the other's search.
    static GENERATION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn temp_repo(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ade_sv1_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(".git")).unwrap();
        d
    }

    fn write(root: &Path, rel: &str, content: &[u8]) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, content).unwrap();
    }

    fn names(entries: &[SourceEntry]) -> Vec<(&str, bool)> {
        entries.iter().map(|e| (e.name.as_str(), e.is_dir)).collect()
    }

    #[test]
    fn sv_tree_lists_one_level_folders_first_and_hides_ignored() {
        let d = temp_repo("tree");
        write(&d, ".gitignore", b"build/\n*.log\n");
        write(&d, "zeta.rs", b"fn z() {}\n");
        write(&d, "b.txt", b"b\n");
        write(&d, "a.log", b"ignored\n");
        write(&d, "build/out.js", b"ignored\n");
        write(&d, "src/inner.rs", b"fn i() {}\n");
        write(&d, "src/deep/more.rs", b"\n");
        write(&d, "src/x.log", b"ignored by the root's .gitignore\n");
        write(&d, "src/.gitignore", b"secret.txt\n");
        write(&d, "src/secret.txt", b"ignored by src's own .gitignore\n");
        write(&d, "Alpha/keep.md", b"\n");

        let top = list_dir_in(&d).unwrap();
        assert_eq!(
            names(&top),
            vec![("Alpha", true), ("src", true), (".gitignore", false), ("b.txt", false), ("zeta.rs", false)],
            "folders first, case-insensitive, no .git, no ignored entries, nothing below one level"
        );
        assert_eq!(top[1].path, d.join("src").to_string_lossy());

        // Lazily: the next level only when asked, with every .gitignore above it.
        let src = list_dir_in(&d.join("src")).unwrap();
        assert_eq!(names(&src), vec![("deep", true), (".gitignore", false), ("inner.rs", false)]);

        assert!(list_dir_in(&d.join("b.txt")).unwrap_err().starts_with("Not a directory"));
        assert!(list_dir_in(&d.join("missing")).unwrap_err().starts_with("Failed to read directory"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn sv_search_returns_path_line_text_hits_and_skips_ignored_and_binary() {
        let d = temp_repo("search");
        write(&d, ".gitignore", b"dist/\n");
        write(&d, "src/a.rs", b"fn main() {\n    let needle = 1;\n}\n");
        write(&d, "src/b.rs", b"// Needle in caps\nnothing\n");
        write(&d, "dist/bundle.js", b"needle\n");
        write(&d, "blob.bin", b"needle\0\0\0binary");
        write(&d, "README.md", b"no match here\n");

        let r = search_in(&d, "needle", &|| false).unwrap();
        let got: Vec<String> = r.hits.iter().map(|h| format!("{}:{}: {}", h.rel, h.line, h.text)).collect();
        assert_eq!(got, vec!["src/a.rs:2:     let needle = 1;", "src/b.rs:1: // Needle in caps"]);
        assert_eq!(r.hits[0].path, d.join("src").join("a.rs").to_string_lossy());
        assert!(!r.truncated && !r.cancelled);

        // Smart case: a capital makes it case-sensitive. A literal, not a regex.
        let r = search_in(&d, "Needle", &|| false).unwrap();
        assert_eq!(r.hits.len(), 1);
        assert!(search_in(&d, "needle.*", &|| false).unwrap().hits.is_empty());
        assert!(search_in(&d, "", &|| false).unwrap().hits.is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn sv_search_stops_at_1000_hits() {
        let d = temp_repo("cap");
        let many: String = (0..1500).map(|i| format!("hit {i}\n")).collect();
        write(&d, "many.txt", many.as_bytes());
        let r = search_in(&d, "hit", &|| false).unwrap();
        assert_eq!(r.hits.len(), SEARCH_MAX_HITS);
        assert_eq!(SEARCH_MAX_HITS, 1000);
        assert!(r.truncated);
        assert_eq!(r.hits[999].line, 1000);

        // Exactly 1,000 is not truncated.
        let exact: String = (0..1000).map(|i| format!("hit {i}\n")).collect();
        write(&d, "many.txt", exact.as_bytes());
        let r = search_in(&d, "hit", &|| false).unwrap();
        assert_eq!((r.hits.len(), r.truncated), (1000, false));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn sv_search_is_cancelled_when_a_new_search_starts() {
        let _one_at_a_time = GENERATION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let d = temp_repo("cancel");
        for i in 0..20 {
            write(&d, &format!("f{i:02}.txt"), b"word\nword\n");
        }
        // Stop after a few checks: the search ends early and says so.
        let asked = Cell::new(0);
        let r = search_in(&d, "word", &|| {
            asked.set(asked.get() + 1);
            asked.get() > 5
        })
        .unwrap();
        assert!(r.cancelled);
        assert!(r.hits.len() < 40, "stopped early, got {}", r.hits.len());

        // The command: a later search bumps the generation an earlier one checks.
        let first = SEARCH_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        let newer = source_search(d.to_string_lossy().into_owned(), "word".into()).unwrap();
        assert_eq!((newer.hits.len(), newer.cancelled), (40, false));
        assert!(SEARCH_GENERATION.load(Ordering::SeqCst) > first);
        let r = search_in(&d, "word", &|| SEARCH_GENERATION.load(Ordering::SeqCst) != first).unwrap();
        assert!(r.cancelled && r.hits.is_empty(), "the older search stopped at once");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Story SV3, sr_search_all: one search over several roots, hits grouped by
    /// root in root order, each carrying its root; one cap and one
    /// cancellation for the whole search.
    #[test]
    fn sr_search_all() {
        let _one_at_a_time = GENERATION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let (a, b) = (temp_repo("all_a"), temp_repo("all_b"));
        write(&a, "src/one.rs", b"needle a\n");
        write(&b, "lib/two.rs", b"needle b\nneedle b2\n");
        write(&b, ".gitignore", b"skip/\n");
        write(&b, "skip/x.rs", b"needle ignored\n");
        let missing = a.join("not-here");
        let r = search_roots_in(&[b.clone(), missing, a.clone()], "needle", &|| false).unwrap();
        let got: Vec<(String, String, u64)> =
            r.hits.iter().map(|h| (h.root.clone().unwrap(), h.rel.clone(), h.line)).collect();
        let (sa, sb) = (a.to_string_lossy().into_owned(), b.to_string_lossy().into_owned());
        assert_eq!(
            got,
            vec![(sb.clone(), "lib/two.rs".into(), 1), (sb.clone(), "lib/two.rs".into(), 2), (sa.clone(), "src/one.rs".into(), 1)]
        );
        assert_eq!(r.hits[2].path, a.join("src").join("one.rs").to_string_lossy());
        assert!(!r.truncated && !r.cancelled);
        assert!(search_roots_in(&[a.clone()], "", &|| false).unwrap().hits.is_empty());

        // The JSON: `root` on each hit here, and still none from source_search.
        let json = serde_json::to_value(&r).unwrap();
        assert_eq!(json["hits"][0]["root"], serde_json::json!(sb));
        let one = serde_json::to_value(search_in(&a, "needle", &|| false).unwrap()).unwrap();
        assert!(one["hits"][0].get("root").is_none());

        // The cap is 1,000 across all the roots, not per root.
        let many: String = (0..600).map(|i| format!("hit {i}\n")).collect();
        write(&a, "many.txt", many.as_bytes());
        write(&b, "many.txt", many.as_bytes());
        let r = search_roots_in(&[a.clone(), b.clone()], "hit", &|| false).unwrap();
        assert_eq!((r.hits.len(), r.truncated), (SEARCH_MAX_HITS, true));
        assert_eq!(r.hits.iter().filter(|h| h.root.as_deref() == Some(sa.as_str())).count(), 600);

        // One search at a time, app-wide: a later search (either command)
        // cancels the earlier one.
        let first = SEARCH_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        let newer = source_search_roots(vec![sa.clone(), sb.clone()], "needle".into()).unwrap();
        assert_eq!((newer.hits.len(), newer.cancelled), (3, false));
        let r = search_roots_in(&[a.clone(), b.clone()], "needle", &|| SEARCH_GENERATION.load(Ordering::SeqCst) != first).unwrap();
        assert!(r.cancelled && r.hits.is_empty(), "the older search stopped at once");
        let gen = SEARCH_GENERATION.load(Ordering::SeqCst);
        source_search(sa.clone(), "needle".into()).unwrap();
        assert!(SEARCH_GENERATION.load(Ordering::SeqCst) > gen, "source_search bumps the same generation");
        let _ = std::fs::remove_dir_all(&a);
        let _ = std::fs::remove_dir_all(&b);
    }

    /// Story SV1, sv_read_only: the source tab calls only the commands listed
    /// here, each is registered, and none of their code writes.
    #[test]
    fn sv_read_only() {
        let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let front = crate_dir.join("../src");

        // 1. Every invoke() in the tab's own code is listed.
        let tab_files = [
            "components/source/SourceTab.tsx",
            "components/source/SourceTree.tsx",
            "components/source/SourceSearch.tsx",
            "lib/sourceTab.ts",
            "lib/followFile.ts",
        ];
        let mut called = Vec::new();
        for f in tab_files {
            let src = std::fs::read_to_string(front.join(f)).unwrap_or_else(|e| panic!("{f}: {e}"));
            let mut rest = src.as_str();
            while let Some(at) = rest.find("invoke") {
                rest = &rest[at + "invoke".len()..];
                let after_generic = match rest.strip_prefix('<') {
                    Some(r) => &r[r.find(">(").map(|i| i + 1).unwrap_or(0)..],
                    None => rest,
                };
                if let Some(r) = after_generic.strip_prefix("(\"") {
                    let name = &r[..r.find('"').unwrap()];
                    called.push((f, name.to_string()));
                }
            }
        }
        assert!(called.iter().any(|(_, n)| n == "source_search"), "parsed the tab's invoke calls: {called:?}");
        for (f, name) in &called {
            assert!(SOURCE_TAB_COMMANDS.contains(&name.as_str()), "{f} calls {name}, not a source tab command");
        }

        // 2. Each is registered with the app.
        let lib = include_str!("lib.rs");
        let start = lib.find("generate_handler![").unwrap();
        let handlers = &lib[start..start + lib[start..].find("])").unwrap()];
        for c in SOURCE_TAB_COMMANDS {
            assert!(
                handlers.lines().any(|l| l.trim().trim_end_matches(',').rsplit("::").next() == Some(c)),
                "{c} is not registered"
            );
        }

        // 3. None of their code writes: this module, and the functions behind
        // the commands that live elsewhere.
        const WRITES: &[&str] = &[
            "fs::write", "File::create", "OpenOptions", "remove_file", "remove_dir", "fs::rename",
            "create_dir", "set_permissions", "write_all", "fs::copy", "hard_link", "symlink(",
        ];
        let this = include_str!("source.rs");
        let body = &this[..this.find("\nmod tests {").unwrap()];
        let watcher = include_str!("watcher.rs");
        let fn_body = |src: &'static str, name: &str| -> &'static str {
            let at = src.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("fn {name}"));
            let end = at + src[at..].find("\n}").expect("its end");
            &src[at..end]
        };
        // Story SV3: the repository list, and the git it asks.
        let related = include_str!("related_repos.rs");
        let related = &related[..related.find("\nmod tests {").unwrap()];
        let mut scanned: Vec<(&str, &str)> = vec![("source.rs", body), ("related_repos.rs", related)];
        assert!(!related.contains("Command::"), "related_repos.rs runs git only through git::run");
        let mut asks = related.match_indices("git::run(GIT, ").map(|(at, _)| &related[at..]).peekable();
        assert!(asks.peek().is_some());
        for ask in asks {
            let sub = ask.split('"').nth(1).unwrap();
            assert!(["rev-parse", "symbolic-ref"].contains(&sub), "related_repos.rs asks git {sub}");
        }
        for name in ["project_root", "project_root_of", "read_text_head", "read_text_head_in", "read_head_from", "trim_partial_char"] {
            scanned.push((name, fn_body(lib, name)));
        }
        for name in ["watch_file", "unwatch_directory"] {
            scanned.push((name, fn_body(watcher, name)));
        }
        for (what, code) in scanned {
            for w in WRITES {
                assert!(!code.contains(w), "{what} uses {w}");
            }
        }
    }
}
