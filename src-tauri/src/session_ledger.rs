//! Story CT9: a Claude Code session's **edit ledger**, the files it and its
//! sub-agents edited, for the Code trail (`.ade/context/session-ledger.md`).
//!
//! What is read, and only this: in a transcript line whose top-level `type` is
//! `assistant`, each `tool_use` block's `id`, `name` and, for `Edit`, `Write`,
//! `MultiEdit` and `NotebookEdit`, its `input.file_path` /
//! `input.notebook_path`; the line's `timestamp`; and in a line whose `type`
//! is `user`, each `tool_result` block's `tool_use_id` and `is_error`. An edit
//! counts only once its result says it succeeded. Never contents, edit text,
//! prompts or result text. Nothing is logged and nothing leaves the machine.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use tauri::ipc::Channel;

use crate::agent_status::AgentStatus;
use crate::code_trail::TrailRegistry;

/// The tools whose path the ledger records.
const EDIT_TOOLS: &[&str] = &["Edit", "Write", "MultiEdit", "NotebookEdit"];

/// One edited file: its repository-relative path, first and last edit time.
#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LedgerFile {
    pub path: String,
    pub first: Option<String>,
    pub last: Option<String>,
}

/// One repository holding edited files.
#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LedgerRepo {
    pub root: String,
    pub name: String,
    pub branch: String,
    pub files: Vec<LedgerFile>,
}

/// What the trail gets. `sessions == 0`: no session known for the tab's
/// panes (Agent status off, or not Claude Code), so the folder view shows.
#[derive(serde::Serialize, Debug, PartialEq, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionLedger {
    pub sessions: usize,
    pub repos: Vec<LedgerRepo>,
    /// Edited files outside any repository the trail may read.
    pub outside: usize,
}

/// Absolute path -> (first, last) edit time.
pub type Edits = BTreeMap<String, (Option<String>, Option<String>)>;

/// The longest path, timestamp or call id kept; anything longer is not a real one.
const PATH_MAX: usize = 4096;
const TIME_MAX: usize = 40;
const ID_MAX: usize = 256;
/// The longest transcript line read; a longer one (a huge `Write`) is
/// skipped without being held in memory.
pub const LINE_MAX: usize = 16 * 1024 * 1024;
/// The most edit calls held while their result is awaited; the oldest go first.
const PENDING_MAX: usize = 4096;

/// A path the ledger may hold: absolute, no `.` or `..` part, no NUL.
fn plain_absolute(p: &str) -> bool {
    let path = Path::new(p);
    p.len() <= PATH_MAX
        && !p.contains('\0')
        && path.is_absolute()
        && path.components().all(|c| matches!(c, Component::RootDir | Component::Prefix(_) | Component::Normal(_)))
}

/// What one transcript line holds for the ledger.
#[derive(Default)]
struct Line {
    /// Each editing tool call in an assistant message: (call id, path, time).
    calls: Vec<(String, String, Option<String>)>,
    /// Each tool result in a user message: (call id, succeeded).
    results: Vec<(String, bool)>,
}

/// The edit calls and tool results in one transcript line. Lines with
/// neither a `tool_use` nor a `tool_result` are not parsed at all.
fn read_line(line: &str) -> Line {
    let mut out = Line::default();
    if !line.contains("\"tool_use\"") && !line.contains("\"tool_result\"") {
        return out;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { return out };
    let Some(blocks) = v.pointer("/message/content").and_then(|c| c.as_array()) else { return out };
    let str_of = |b: &serde_json::Value, key: &str| b.get(key).and_then(|t| t.as_str()).map(str::to_string);
    let id_of = |b: &serde_json::Value, key: &str| str_of(b, key).filter(|id| !id.is_empty() && id.len() <= ID_MAX);
    let kind = |b: &serde_json::Value| b.get("type").and_then(|t| t.as_str()).map(str::to_string);
    match v.get("type").and_then(|t| t.as_str()) {
        Some("assistant") => {
            let time = str_of(&v, "timestamp").filter(|t| t.len() <= TIME_MAX);
            out.calls = blocks
                .iter()
                .filter(|b| kind(b).as_deref() == Some("tool_use"))
                .filter(|b| b.get("name").and_then(|n| n.as_str()).is_some_and(|n| EDIT_TOOLS.contains(&n)))
                .filter_map(|b| {
                    let input = b.get("input")?;
                    let path = input.get("file_path").or_else(|| input.get("notebook_path"))?.as_str()?;
                    plain_absolute(path).then(|| (id_of(b, "id"), path.to_string(), time.clone()))
                })
                .filter_map(|(id, path, time)| Some((id?, path, time)))
                .collect();
        }
        Some("user") => {
            out.results = blocks
                .iter()
                .filter(|b| kind(b).as_deref() == Some("tool_result"))
                .filter_map(|b| {
                    let failed = b.get("is_error").and_then(|e| e.as_bool()).unwrap_or(false);
                    Some((id_of(b, "tool_use_id")?, !failed))
                })
                .collect();
        }
        _ => {}
    }
    out
}

/// One line of `r` into `buf`: Some((bytes consumed, kept)), `kept` false
/// (and `buf` empty) when it is longer than `max`, which is skipped, never
/// held. None at the end, or on a half-written last line.
fn next_line(r: &mut impl std::io::BufRead, max: usize, buf: &mut Vec<u8>) -> Option<(u64, bool)> {
    buf.clear();
    let mut n: u64 = 0;
    let mut kept = true;
    loop {
        let chunk = r.fill_buf().ok()?;
        if chunk.is_empty() {
            return None;
        }
        let (take, whole) = match chunk.iter().position(|&b| b == b'\n') {
            Some(i) => (i + 1, true),
            None => (chunk.len(), false),
        };
        if kept && buf.len() + take <= max {
            buf.extend_from_slice(&chunk[..take]);
        } else {
            kept = false;
            buf.clear();
        }
        r.consume(take);
        n += take as u64;
        if whole {
            return Some((n, kept));
        }
    }
}

/// A regular file, not followed through a link.
fn regular(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_file())
}

/// A session's ledger, read incrementally: a cursor per transcript file.
pub struct Ledger {
    cursors: HashMap<PathBuf, u64>,
    /// Edit calls awaiting their result: call id -> (path, time); `order`
    /// holds the ids oldest first (some already answered).
    pending: HashMap<String, (String, Option<String>)>,
    order: VecDeque<String>,
    /// The longest line read (`LINE_MAX`; smaller in tests).
    pub line_max: usize,
    pub edits: Edits,
}

impl Default for Ledger {
    fn default() -> Self {
        Ledger {
            cursors: HashMap::new(),
            pending: HashMap::new(),
            order: VecDeque::new(),
            line_max: LINE_MAX,
            edits: Edits::new(),
        }
    }
}

impl Ledger {
    /// Reads what is new in `transcript` and its sub-agents' transcripts.
    /// True when an edit was added or a time moved.
    pub fn follow(&mut self, transcript: &Path) -> bool {
        let mut files = vec![transcript.to_path_buf()];
        if regular(transcript) {
            files.extend(crate::subagent::subagent_transcripts(transcript));
        }
        let mut changed = false;
        for file in files {
            changed |= self.read(&file);
        }
        changed
    }

    /// Reads the whole lines added to `file` since its cursor (from the start
    /// again if it shrank). A half-written last line waits for the next read.
    fn read(&mut self, file: &Path) -> bool {
        use std::io::{Seek, SeekFrom};
        if !regular(file) {
            return false;
        }
        let Ok(f) = std::fs::File::open(file) else { return false };
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        let mut from = self.cursors.get(file).copied().unwrap_or(0);
        if len < from {
            from = 0;
        }
        let mut reader = std::io::BufReader::new(f);
        if reader.seek(SeekFrom::Start(from)).is_err() {
            return false;
        }
        let mut changed = false;
        let mut buf = Vec::new();
        // Nothing more, or a half-written last line: wait.
        while let Some((n, kept)) = next_line(&mut reader, self.line_max, &mut buf) {
            from += n;
            if !kept {
                continue;
            }
            let line = read_line(&String::from_utf8_lossy(&buf));
            for (id, path, time) in line.calls {
                self.await_result(id, path, time);
            }
            for (id, ok) in line.results {
                if let Some((path, time)) = self.pending.remove(&id) {
                    if ok {
                        changed |= self.add(path, time);
                    }
                }
            }
        }
        self.cursors.insert(file.to_path_buf(), from);
        changed
    }

    /// Holds an edit call until its result says whether it succeeded.
    fn await_result(&mut self, id: String, path: String, time: Option<String>) {
        if self.order.len() >= 2 * PENDING_MAX {
            let pending = &self.pending;
            self.order.retain(|id| pending.contains_key(id));
        }
        while self.pending.len() >= PENDING_MAX {
            let Some(old) = self.order.pop_front() else { break };
            self.pending.remove(&old);
        }
        self.order.push_back(id.clone());
        self.pending.insert(id, (path, time));
    }

    fn add(&mut self, path: String, time: Option<String>) -> bool {
        match self.edits.get_mut(&path) {
            None => {
                self.edits.insert(path, (time.clone(), time));
                true
            }
            Some((first, last)) => {
                let mut changed = false;
                if let Some(t) = time {
                    if first.as_ref().is_none_or(|f| &t < f) {
                        *first = Some(t.clone());
                        changed = true;
                    }
                    if last.as_ref().is_none_or(|l| &t > l) {
                        *last = Some(t);
                        changed = true;
                    }
                }
                changed
            }
        }
    }
}

/// The Claude Code config folders, in search order: `$CLAUDE_CONFIG_DIR`,
/// `~/.claude`, then each `~/.claude-*` by name.
pub fn config_bases(env_dir: Option<&OsStr>, home: Option<&Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    if let Some(dir) = env_dir.map(Path::new).filter(|d| d.is_absolute()) {
        out.push(dir.to_path_buf());
    }
    if let Some(home) = home {
        out.push(home.join(".claude"));
        let mut more: Vec<PathBuf> = std::fs::read_dir(home)
            .map(|rd| {
                rd.flatten()
                    .filter(|e| e.file_name().to_str().is_some_and(|n| n.starts_with(".claude-")))
                    .map(|e| e.path())
                    .filter(|p| real_dir(p))
                    .collect()
            })
            .unwrap_or_default();
        more.sort();
        out.extend(more);
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|p| seen.insert(p.clone()));
    out
}

/// A folder, not followed through a link.
fn real_dir(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_dir())
}

/// `<id>.jsonl` under the first base's `projects` that has it: the folder for
/// `cwd` first, then any project folder. A `projects` or project folder that
/// is a link is not followed (a base itself is taken as given).
pub fn find_transcript(bases: &[PathBuf], cwd: Option<&str>, id: &str) -> Option<PathBuf> {
    if !crate::subagent::is_agent_id(id) {
        return None;
    }
    let name = format!("{id}.jsonl");
    for base in bases {
        let projects = base.join("projects");
        if !real_dir(&projects) {
            continue;
        }
        // The cwd's folder, only when its name is one plain name (on Windows
        // the encoding keeps `C:\`, and an absolute name would leave `projects`).
        if let Some(enc) = cwd.map(crate::subagent::encode_project_dir).filter(|e| one_name(e)) {
            let dir = projects.join(enc);
            let p = dir.join(&name);
            if real_dir(&dir) && regular(&p) {
                return Some(p);
            }
        }
        let Ok(rd) = std::fs::read_dir(&projects) else { continue };
        let mut dirs: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|d| real_dir(d)).collect();
        dirs.sort();
        if let Some(p) = dirs.into_iter().map(|d| d.join(&name)).find(|p| regular(p)) {
            return Some(p);
        }
    }
    None
}

/// Whether `s` is a single plain path component.
fn one_name(s: &str) -> bool {
    let mut parts = Path::new(s).components();
    matches!((parts.next(), parts.next()), (Some(Component::Normal(_)), None))
}

/// The edits grouped by repository, each repository past `check_added`
/// (exact); the rest counted as `outside`. Repositories sorted by root, files
/// by path.
/// `cache`: nearest existing folder -> (that folder canonical, its
/// repository's top level), None when it fails the checks.
pub fn group(edits: &Edits, home: Option<&Path>, cache: &mut HashMap<PathBuf, (PathBuf, PathBuf)>) -> (Vec<LedgerRepo>, usize) {
    let mut by_root: BTreeMap<PathBuf, Vec<LedgerFile>> = BTreeMap::new();
    let mut outside = 0;
    for (path, (first, last)) in edits {
        match repo_of(Path::new(path), home, cache) {
            Some((root, rel)) => by_root.entry(root).or_default().push(LedgerFile { path: rel, first: first.clone(), last: last.clone() }),
            None => outside += 1,
        }
    }
    let repos = by_root
        .into_iter()
        .map(|(root, mut files)| {
            files.sort_by(|a, b| a.path.cmp(&b.path));
            let repo = crate::related_repos::repo_at(&root);
            LedgerRepo { root: repo.root, name: repo.name, branch: repo.branch, files }
        })
        .collect();
    (repos, outside)
}

/// The repository holding `path` and the path inside it, when that
/// repository passes Add repository's checks.
fn repo_of(path: &Path, home: Option<&Path>, cache: &mut HashMap<PathBuf, (PathBuf, PathBuf)>) -> Option<(PathBuf, String)> {
    if !path.to_str().is_some_and(plain_absolute) {
        return None;
    }
    // The nearest folder that exists: a file may be gone, or its folder new.
    let mut dir = path.parent()?;
    while !dir.is_dir() {
        dir = dir.parent()?;
    }
    let rest = path.strip_prefix(dir).ok()?;
    // Only a found repository is cached: a folder can become one later.
    let (real, top) = match cache.get(dir) {
        Some(hit) => hit.clone(),
        None => {
            let top = crate::code_trail::check_added(dir, home, false).ok()?;
            let real = std::fs::canonicalize(dir).ok()?;
            let hit = real.starts_with(&top).then_some((real, top))?;
            cache.insert(dir.to_path_buf(), hit.clone());
            hit
        }
    };
    // Always `/`-separated, as git and the frontend write it, on every OS.
    let rel = real.strip_prefix(&top).ok()?.join(rest);
    let parts: Option<Vec<&str>> = rel.components().map(|c| match c {
        Component::Normal(n) => n.to_str(),
        _ => None,
    }).collect();
    let rel = parts?.join("/");
    (!rel.is_empty()).then_some((top, rel))
}

/// The most sessions one tab's ledger follows, and the most panes it asks for.
const SESSIONS_MAX: usize = 32;
const PANES_MAX: usize = 64;
/// A session with no transcript yet is looked for on each of its first
/// `RETRY_FAST` polls (a new session's file appears with its first prompt),
/// then after `RETRY_EVERY` polls, the gap doubling up to `RETRY_SLOWEST`.
const RETRY_FAST: u32 = 10;
const RETRY_EVERY: u32 = 5;
const RETRY_SLOWEST: u32 = 60;
/// The edits are grouped again every `REGROUP_EVERY` polls even with no new
/// edit, so a `git init` or a branch change shows.
const REGROUP_EVERY: u32 = 5;

/// Whether a transcript not found `miss` times is looked for this poll.
fn retry_due(miss: u32) -> bool {
    if miss <= RETRY_FAST {
        return true;
    }
    let (mut at, mut gap) = (RETRY_FAST, RETRY_EVERY);
    while gap < RETRY_SLOWEST {
        at += gap;
        if at >= miss {
            return at == miss;
        }
        gap *= 2;
    }
    (miss - at) % RETRY_SLOWEST == 0
}

/// Pane (pty id) -> the sessions it has: id -> cwd, as Agent status had it.
pub type Panes = BTreeMap<u32, BTreeMap<String, Option<String>>>;

/// A ledger repository's top level -> its ledger files, repository-relative:
/// all the tab's trail may read there unless the trail has the root anyway.
pub type LedgerRoots = BTreeMap<PathBuf, BTreeSet<String>>;

/// One tab's ledger, polled: each pane's current sessions (a pane's last ones
/// kept after they end, so the list doesn't vanish, until the pane starts
/// another or the session runs in a pane outside the tab), each session's
/// transcript and ledger.
pub struct Watch {
    bases: Vec<PathBuf>,
    home: Option<PathBuf>,
    pub panes: Panes,
    transcripts: HashMap<String, PathBuf>,
    misses: HashMap<String, u32>,
    ledgers: HashMap<PathBuf, Ledger>,
    cache: HashMap<PathBuf, (PathBuf, PathBuf)>,
    last: Option<SessionLedger>,
    polls: u32,
    /// The repositories and files of the last ledger sent, for
    /// `TrailRegistry::set_ledger`.
    pub roots: LedgerRoots,
}

impl Watch {
    pub fn new(bases: Vec<PathBuf>, home: Option<PathBuf>, panes: Panes) -> Self {
        Watch {
            bases,
            home,
            panes,
            transcripts: HashMap::new(),
            misses: HashMap::new(),
            ledgers: HashMap::new(),
            cache: HashMap::new(),
            last: None,
            polls: 0,
            roots: LedgerRoots::new(),
        }
    }

    /// The sessions followed: each pane's, once.
    fn current(&self) -> BTreeMap<String, Option<String>> {
        let mut out = BTreeMap::new();
        for sessions in self.panes.values() {
            for (id, cwd) in sessions {
                out.entry(id.clone()).or_insert_with(|| cwd.clone());
            }
        }
        out
    }

    pub fn sessions(&self) -> usize {
        self.current().len()
    }

    /// One poll. `live`: the tab's panes' sessions now, as (pane, id, cwd);
    /// `elsewhere(id)`: the session is live in a pane outside the tab. The
    /// ledger when it differs from the last one returned (always on the
    /// first poll).
    pub fn tick(&mut self, live: Vec<(u32, String, Option<String>)>, elsewhere: impl Fn(&str) -> bool) -> Option<SessionLedger> {
        let mut changed = self.last.is_none();
        // A pane with a live session follows that session only; one without
        // keeps its last, unless another tab's pane now runs it.
        let mut now = Panes::new();
        for (pty, id, cwd) in live {
            if crate::subagent::is_agent_id(&id) {
                now.entry(pty).or_default().insert(id, cwd);
            }
        }
        let mut next = Panes::new();
        for (pty, sessions) in &self.panes {
            if !now.contains_key(pty) {
                let kept: BTreeMap<String, Option<String>> = sessions.iter().filter(|(id, _)| !elsewhere(id)).map(|(i, c)| (i.clone(), c.clone())).collect();
                if !kept.is_empty() {
                    next.insert(*pty, kept);
                }
            }
        }
        next.extend(now);
        let mut ids = BTreeSet::new();
        for sessions in next.values_mut() {
            sessions.retain(|id, _| ids.contains(id) || ids.len() < SESSIONS_MAX && ids.insert(id.clone()));
        }
        next.retain(|_, sessions| !sessions.is_empty());
        if next != self.panes {
            self.panes = next;
            changed = true;
        }
        let current = self.current();
        // A session no longer followed is forgotten, with its ledger.
        self.transcripts.retain(|id, _| current.contains_key(id));
        self.misses.retain(|id, _| current.contains_key(id));
        let transcripts = &self.transcripts;
        self.ledgers.retain(|t, _| transcripts.values().any(|v| v == t));
        for (id, cwd) in &current {
            if !self.transcripts.contains_key(id) {
                let miss = self.misses.entry(id.clone()).or_insert(0);
                *miss = miss.saturating_add(1);
                if !retry_due(*miss) {
                    continue;
                }
                let Some(t) = find_transcript(&self.bases, cwd.as_deref(), id) else { continue };
                self.transcripts.insert(id.clone(), t);
            }
            let t = &self.transcripts[id];
            changed |= self.ledgers.entry(t.clone()).or_default().follow(t);
        }
        self.polls = self.polls.wrapping_add(1);
        if !changed && self.polls % REGROUP_EVERY != 0 {
            return None;
        }
        let mut edits = Edits::new();
        for ledger in self.ledgers.values() {
            for (path, (first, last)) in &ledger.edits {
                let e = edits.entry(path.clone()).or_insert((None, None));
                if e.0.is_none() || first.is_some() && first < &e.0 {
                    e.0 = first.clone();
                }
                if last > &e.1 {
                    e.1 = last.clone();
                }
            }
        }
        let (repos, outside) = group(&edits, self.home.as_deref(), &mut self.cache);
        let out = SessionLedger { sessions: current.len(), repos, outside };
        if self.last.as_ref() == Some(&out) {
            return None;
        }
        self.roots = out.repos.iter().map(|r| (PathBuf::from(&r.root), r.files.iter().map(|f| f.path.clone()).collect())).collect();
        self.last = Some(out.clone());
        Some(out)
    }
}

/// The ledger watches, and the sessions each tab's panes last had (so a
/// remount, or a session that ended, keeps its list).
#[derive(Default)]
pub struct SessionLedgers {
    next: AtomicU32,
    /// Watch id -> its tab, its webview's label and its stop flag.
    stops: Mutex<HashMap<u32, (String, String, Arc<AtomicBool>)>>,
    seen: Mutex<HashMap<String, Panes>>,
}

impl SessionLedgers {
    /// The sessions `tab`'s panes `ptys` last had; first drops the tabs
    /// `is_open` says are closed.
    fn seed(&self, tab: &str, ptys: &[u32], is_open: impl Fn(&str) -> bool) -> Panes {
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        seen.retain(|t, _| t == tab || is_open(t));
        let mut panes = seen.get(tab).cloned().unwrap_or_default();
        panes.retain(|p, _| ptys.contains(p));
        panes
    }

    fn record(&self, tab: &str, panes: Panes) {
        self.seen.lock().unwrap_or_else(|e| e.into_inner()).insert(tab.to_string(), panes);
    }

    /// A new watch for `tab`, in the webview `webview`: its id and stop flag.
    /// The tab's earlier watches stop, so a late one can't overwrite this
    /// one's roots or sessions.
    fn start(&self, tab: &str, webview: &str) -> (u32, Arc<AtomicBool>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let stop = Arc::new(AtomicBool::new(false));
        let mut stops = self.stops.lock().unwrap_or_else(|e| e.into_inner());
        stops.retain(|_, (t, _, flag)| {
            if t == tab {
                flag.store(true, Ordering::Relaxed);
            }
            t != tab
        });
        stops.insert(id, (tab.to_string(), webview.to_string(), stop.clone()));
        (id, stop)
    }

    /// Runs `publish` (register the roots, record the sessions) unless the
    /// watch was stopped, checked under the lock that stops it: a watch a
    /// newer one replaced never overwrites it. What `publish` returns, or
    /// false when stopped.
    fn publish(&self, stop: &AtomicBool, publish: impl FnOnce() -> bool) -> bool {
        let _stops = self.stops.lock().unwrap_or_else(|e| e.into_inner());
        if stop.load(Ordering::Relaxed) {
            return false;
        }
        publish()
    }

    /// A page load in webview `label` (a reload sends no unwatch) stops its watches.
    pub fn page_loaded(&self, label: &str) {
        self.stops.lock().unwrap_or_else(|e| e.into_inner()).retain(|_, (_, w, flag)| {
            if w == label {
                flag.store(true, Ordering::Relaxed);
            }
            w != label
        });
    }

    fn stop(&self, id: u32) {
        if let Some((_, _, stop)) = self.stops.lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
            stop.store(true, Ordering::Relaxed);
        }
    }

    /// Forgets a finished watch, unless a newer one took its id's place.
    fn end(&self, id: u32, stop: &Arc<AtomicBool>) {
        let mut stops = self.stops.lock().unwrap_or_else(|e| e.into_inner());
        if stops.get(&id).is_some_and(|(_, _, s)| Arc::ptr_eq(s, stop)) {
            stops.remove(&id);
        }
    }
}

/// How often a watch polls: the trail updates within 2 s of an edit.
const POLL: std::time::Duration = std::time::Duration::from_secs(1);

/// Story CT9: streams the tab's edit ledger, from the current sessions of
/// `pty_ids` (the tab's panes), on `on_event`: at once, then on each change.
/// Ends on `session_ledger_unwatch`, when the tab's trail closes, when its
/// webview loads a page, or when the channel is gone. Each ledger repository
/// is registered for the tab's trail, limited to the ledger's files there.
#[tauri::command]
pub fn session_ledger_watch(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, SessionLedgers>,
    tab_id: String,
    pty_ids: Vec<u32>,
    on_event: Channel<SessionLedger>,
) -> Result<u32, String> {
    use tauri::Manager;
    if pty_ids.len() > PANES_MAX {
        return Err("Too many panes".to_string());
    }
    let trail = app.state::<TrailRegistry>();
    if !trail.is_open(&tab_id) {
        return Err("This Code trail is not open".to_string());
    }
    let home = crate::env_home();
    let bases = config_bases(std::env::var_os("CLAUDE_CONFIG_DIR").as_deref(), home.as_deref());
    let seed = state.seed(&tab_id, &pty_ids, |t| trail.is_open(t));
    let (id, stop) = state.start(&tab_id, webview.label());
    let handle = app.clone();
    let ours = stop.clone();
    let spawned = std::thread::Builder::new().name("session-ledger".into()).spawn(move || {
        let mut watch = Watch::new(bases, home, seed);
        while !stop.load(Ordering::Relaxed) {
            let trail = handle.state::<TrailRegistry>();
            if !trail.is_open(&tab_id) {
                break;
            }
            let status = handle.try_state::<AgentStatus>().map(|s| s.inner());
            let live: Vec<(u32, String, Option<String>)> = status
                .map(|s| pty_ids.iter().flat_map(|p| s.pane_sessions(*p).into_iter().map(move |(id, cwd)| (*p, id, cwd))).collect())
                .unwrap_or_default();
            let elsewhere = |sid: &str| status.is_some_and(|s| s.session_ptys(sid).iter().any(|p| !pty_ids.contains(p)));
            if let Some(out) = watch.tick(live, elsewhere) {
                let ledgers = handle.state::<SessionLedgers>();
                // Registered before it is sent, so the trail can read them;
                // never by a watch a newer one replaced.
                let published = ledgers.publish(&stop, || {
                    let open = trail.set_ledger(&tab_id, watch.roots.clone());
                    if open {
                        ledgers.record(&tab_id, watch.panes.clone());
                    }
                    open
                });
                if !published || on_event.send(out).is_err() {
                    break;
                }
            }
            std::thread::sleep(POLL);
        }
        handle.state::<SessionLedgers>().end(id, &stop);
    });
    if let Err(e) = spawned {
        state.end(id, &ours);
        return Err(format!("Failed to watch the session ledger: {e}"));
    }
    Ok(id)
}

#[tauri::command]
pub fn session_ledger_unwatch(state: tauri::State<'_, SessionLedgers>, id: u32) {
    state.stop(id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-ct9-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(&dir).unwrap()
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn append(path: &Path, text: &str) {
        use std::io::Write;
        std::fs::OpenOptions::new().append(true).open(path).unwrap().write_all(text.as_bytes()).unwrap();
    }

    /// An assistant line calling `tool` with `input`, at `ts`, as call `id`.
    /// A fixture path absolute on each OS: `/w/a.rs` as is on Unix,
    /// `C:\w\a.rs` on Windows (where `/w/a.rs` is not absolute).
    fn abs(p: &str) -> String {
        if cfg!(windows) && p.starts_with('/') { format!("C:{}", p.replace('/', "\\")) } else { p.to_string() }
    }

    /// `abs` undone, so assertions read the same on each OS.
    fn unabs(p: &str) -> String {
        match p.strip_prefix("C:\\") {
            Some(rest) if cfg!(windows) => format!("/{}", rest.replace('\\', "/")),
            _ => p.to_string(),
        }
    }

    /// The input with its `file_path`/`notebook_path` made absolute (`abs`).
    fn abs_input(mut input: serde_json::Value) -> serde_json::Value {
        for key in ["file_path", "notebook_path"] {
            if let Some(serde_json::Value::String(p)) = input.get_mut(key) {
                *p = abs(p);
            }
        }
        input
    }

    /// A project folder's name for `cwd` under `projects`: the product's
    /// encoding on Unix; on Windows (whose encoding keeps `\` and `:`) a plain
    /// name, which `find_transcript` finds by scanning.
    fn proj_name(cwd: &str) -> String {
        let enc = crate::subagent::encode_project_dir(cwd);
        if cfg!(windows) { enc.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' }).collect() } else { enc }
    }

    fn use_line(id: &str, tool: &str, input: serde_json::Value, ts: &str) -> String {
        let input = abs_input(input);
        serde_json::json!({
            "type": "assistant",
            "timestamp": ts,
            "message": { "content": [ { "type": "tool_use", "id": id, "name": tool, "input": input } ] }
        })
        .to_string()
            + "\n"
    }

    /// The user line answering call `id`: `is_error` as given (None: absent).
    fn result_line(id: &str, is_error: Option<bool>) -> String {
        let mut block = serde_json::json!({ "type": "tool_result", "tool_use_id": id, "content": "done" });
        if let Some(e) = is_error {
            block["is_error"] = serde_json::Value::Bool(e);
        }
        serde_json::json!({ "type": "user", "message": { "content": [ block ] } }).to_string() + "\n"
    }

    /// A call of `tool` with `input` at `ts` that succeeded: its line and its result's.
    fn call(tool: &str, input: serde_json::Value, ts: &str) -> String {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let id = format!("toolu_{}", NEXT.fetch_add(1, Ordering::Relaxed));
        use_line(&id, tool, input, ts) + &result_line(&id, None)
    }

    fn paths(l: &Ledger) -> Vec<String> {
        l.edits.keys().map(|p| unabs(p)).collect()
    }

    #[test]
    fn ct9_ledger_edit_tools() {
        let dir = temp("tools");
        let t = dir.join("s.jsonl");
        let text = [
            call("Edit", serde_json::json!({"file_path": "/w/edit.rs", "old_string": "a", "new_string": "b"}), "2026-12-03T01:00:00Z"),
            call("Write", serde_json::json!({"file_path": "/w/write.rs", "content": "x"}), "2026-12-03T01:00:01Z"),
            call("MultiEdit", serde_json::json!({"file_path": "/w/multi.rs", "edits": []}), "2026-12-03T01:00:02Z"),
            call("NotebookEdit", serde_json::json!({"notebook_path": "/w/nb.ipynb", "new_source": "y"}), "2026-12-03T01:00:03Z"),
            call("Read", serde_json::json!({"file_path": "/w/read.rs"}), "2026-12-03T01:00:04Z"),
            call("Bash", serde_json::json!({"command": "sed -i s/a/b/ /w/bash.rs"}), "2026-12-03T01:00:05Z"),
            call("Edit", serde_json::json!({"file_path": "/w/edit.rs", "old_string": "b", "new_string": "c"}), "2026-12-03T01:00:06Z"),
        ]
        .concat();
        write(&t, &text);
        let mut l = Ledger::default();
        assert!(l.follow(&t));
        assert_eq!(paths(&l), vec!["/w/edit.rs", "/w/multi.rs", "/w/nb.ipynb", "/w/write.rs"]);
        assert_eq!(
            l.edits[&abs("/w/edit.rs")],
            (Some("2026-12-03T01:00:00Z".into()), Some("2026-12-03T01:00:06Z".into())),
            "first and last edit time"
        );
        assert!(!l.follow(&t), "nothing new");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ct9_ledger_subagents() {
        let dir = temp("sub");
        let t = dir.join("s.jsonl");
        write(&t, &call("Edit", serde_json::json!({"file_path": "/w/main.rs"}), "2026-12-03T01:00:00Z"));
        write(&dir.join("s/subagents/agent-a1b2.jsonl"), &call("Write", serde_json::json!({"file_path": "/repo/sub.rs"}), "2026-12-03T01:00:01Z"));
        // Not a sub-agent transcript: never read.
        write(&dir.join("s/subagents/notes.jsonl"), &call("Write", serde_json::json!({"file_path": "/repo/no.rs"}), "2026-12-03T01:00:02Z"));
        write(&dir.join("s/subagents/agent-../x.jsonl"), &call("Write", serde_json::json!({"file_path": "/repo/no2.rs"}), "2026-12-03T01:00:02Z"));
        let mut l = Ledger::default();
        l.follow(&t);
        assert_eq!(paths(&l), vec!["/repo/sub.rs", "/w/main.rs"]);
        // A sub-agent started later is picked up on the next read.
        write(&dir.join("s/subagents/agent-c3.jsonl"), &call("Edit", serde_json::json!({"file_path": "/repo/late.rs"}), "2026-12-03T01:00:03Z"));
        assert!(l.follow(&t));
        assert!(l.edits.contains_key(&abs("/repo/late.rs")));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ct9_ledger_no_content() {
        let dir = temp("content");
        let t = dir.join("s.jsonl");
        let text = [
            call("Edit", serde_json::json!({"file_path": "/w/a.rs", "old_string": "/etc/passwd", "new_string": "\"file_path\": \"/etc/shadow\""}), "2026-12-03T01:00:00Z"),
            call("Write", serde_json::json!({"file_path": "/w/b.rs", "content": "{\"notebook_path\": \"/secret/c.ipynb\"}"}), "2026-12-03T01:00:01Z"),
            // A user line quoting an edit call is not an edit.
            serde_json::json!({"type": "user", "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": abs("/w/user.rs")}}]}}).to_string() + "\n",
            // A tool result naming a path is not an edit.
            serde_json::json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": "Edited /w/result.rs"}]}}).to_string() + "\n",
            // A relative path is not recorded.
            call("Edit", serde_json::json!({"file_path": "rel/d.rs"}), "2026-12-03T01:00:02Z"),
        ]
        .concat();
        write(&t, &text);
        let mut l = Ledger::default();
        l.follow(&t);
        assert_eq!(paths(&l), vec!["/w/a.rs", "/w/b.rs"]);
        // What leaves the backend: paths and times only.
        let out = serde_json::to_value(LedgerFile { path: "a.rs".into(), first: None, last: None }).unwrap();
        let keys: Vec<&String> = out.as_object().unwrap().keys().collect();
        assert_eq!(keys, vec!["first", "last", "path"]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ct9_ledger_malformed() {
        let dir = temp("bad");
        let t = dir.join("s.jsonl");
        write(&t, "not json\n{\"type\":\"assistant\",\"message\":{\"content\":\"tool_use\"}}\n{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"name\":\"Edit\",\"input\":{\"file_path\":7}}]}}\n");
        let mut l = Ledger::default();
        l.follow(&t);
        assert!(l.edits.is_empty());
        // A half-written last line is read only once it is whole.
        let line = call("Edit", serde_json::json!({"file_path": "/w/late.rs"}), "2026-12-03T01:00:00Z");
        let (a, b) = line.split_at(30);
        append(&t, a);
        assert!(!l.follow(&t));
        append(&t, b);
        assert!(l.follow(&t));
        assert_eq!(paths(&l), vec!["/w/late.rs"]);
        // A missing transcript is no error.
        let mut gone = Ledger::default();
        assert!(!gone.follow(&dir.join("missing.jsonl")));
        std::fs::remove_dir_all(dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn ct9_ledger_symlink_not_followed() {
        let dir = temp("link");
        let real = dir.join("real.jsonl");
        write(&real, &call("Edit", serde_json::json!({"file_path": "/w/a.rs"}), "2026-12-03T01:00:00Z"));
        let t = dir.join("s.jsonl");
        std::os::unix::fs::symlink(&real, &t).unwrap();
        let mut l = Ledger::default();
        assert!(!l.follow(&t));
        assert!(l.edits.is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ct9_transcript_dirs() {
        let home = temp("home");
        let env = temp("env");
        for d in [".claude", ".claude-x", ".claude-a", "claude-no"] {
            std::fs::create_dir_all(home.join(d)).unwrap();
        }
        let bases = config_bases(Some(env.as_os_str()), Some(&home));
        assert_eq!(bases, vec![env.clone(), home.join(".claude"), home.join(".claude-a"), home.join(".claude-x")]);
        assert_eq!(config_bases(None, Some(&home))[0], home.join(".claude"));
        assert_eq!(config_bases(Some(OsStr::new("relative")), Some(&home))[0], home.join(".claude"), "a relative CLAUDE_CONFIG_DIR is ignored");

        let cwd = "/w/proj";
        let enc = crate::subagent::encode_project_dir(cwd);
        // Under $CLAUDE_CONFIG_DIR, in the cwd's project folder.
        write(&env.join("projects").join(&enc).join("id-env.jsonl"), "");
        // Under ~/.claude, in another project folder (the session changed directory).
        write(&home.join(".claude/projects/-elsewhere/id-home.jsonl"), "");
        // Under ~/.claude-x.
        write(&home.join(".claude-x/projects").join(&enc).join("id-x.jsonl"), "");
        // The same id in two bases: the first base wins.
        write(&home.join(".claude/projects").join(&enc).join("id-env.jsonl"), "");
        assert_eq!(find_transcript(&bases, Some(cwd), "id-env"), Some(env.join("projects").join(&enc).join("id-env.jsonl")));
        assert_eq!(find_transcript(&bases, Some(cwd), "id-home"), Some(home.join(".claude/projects/-elsewhere/id-home.jsonl")));
        assert_eq!(find_transcript(&bases, None, "id-x"), Some(home.join(".claude-x/projects").join(&enc).join("id-x.jsonl")));
        // None found: no transcript, so an empty ledger.
        assert_eq!(find_transcript(&bases, Some(cwd), "id-none"), None);
        assert_eq!(find_transcript(&[], Some(cwd), "id-env"), None);
        // An id that is not a session id never becomes a path.
        write(&home.join(".claude/x.jsonl"), "");
        assert_eq!(find_transcript(&bases, Some(cwd), "../../x"), None);
        assert_eq!(find_transcript(&bases, Some(cwd), ""), None);
        std::fs::remove_dir_all(home).ok();
        std::fs::remove_dir_all(env).ok();
    }

    /// Another session's transcript in the same project folder never adds to
    /// this session's ledger.
    #[test]
    fn ct9_ledger_other_session() {
        let home = temp("other");
        let proj = home.join(".claude/projects/-w");
        write(&proj.join("mine.jsonl"), &call("Edit", serde_json::json!({"file_path": "/w/mine.rs"}), "2026-12-03T01:00:00Z"));
        write(&proj.join("theirs.jsonl"), &call("Edit", serde_json::json!({"file_path": "/w/theirs.rs"}), "2026-12-03T01:00:00Z"));
        write(&proj.join("theirs/subagents/agent-z.jsonl"), &call("Edit", serde_json::json!({"file_path": "/w/theirs-sub.rs"}), "2026-12-03T01:00:00Z"));
        let bases = config_bases(None, Some(&home));
        let t = find_transcript(&bases, Some("/w"), "mine").unwrap();
        let mut l = Ledger::default();
        l.follow(&t);
        assert_eq!(paths(&l), vec!["/w/mine.rs"]);
        std::fs::remove_dir_all(home).ok();
    }

    fn has_git() -> bool {
        Command::new("git").arg("--version").output().is_ok_and(|o| o.status.success())
    }

    fn git_repo(dir: &Path) {
        let out = Command::new("git").current_dir(dir).args(["init", "-q", "-b", "main"]).output().unwrap();
        assert!(out.status.success());
    }

    /// Files are grouped by repository with repository-relative paths; files
    /// in home itself, in a `~/.claude` folder, in no repository, or with a
    /// `..` are counted as outside and never listed.
    #[test]
    fn ct9_ledger_outside_roots() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let home = temp("roots");
        let repo = home.join("code/app");
        std::fs::create_dir_all(repo.join("src")).unwrap();
        git_repo(&repo);
        let claude = home.join(".claude");
        std::fs::create_dir_all(&claude).unwrap();
        git_repo(&claude);
        let plain = home.join("notes");
        std::fs::create_dir_all(&plain).unwrap();
        let mut edits = Edits::new();
        let t = |s: &str| (Some(s.to_string()), Some(s.to_string()));
        edits.insert(repo.join("src/a.rs").to_string_lossy().into(), t("1"));
        edits.insert(repo.join("new/dir/b.rs").to_string_lossy().into(), t("2"));
        edits.insert(home.join(".zshrc").to_string_lossy().into(), t("3"));
        edits.insert(claude.join("settings.json").to_string_lossy().into(), t("4"));
        edits.insert(plain.join("x.md").to_string_lossy().into(), t("5"));
        edits.insert(format!("{}{}", repo.display(), ["", "src", "..", "..", "..", ".zshrc"].join(std::path::MAIN_SEPARATOR_STR)), t("6"));
        let mut cache = HashMap::new();
        let (repos, outside) = group(&edits, Some(&home), &mut cache);
        assert_eq!(outside, 4);
        assert_eq!(repos.len(), 1);
        assert_eq!(repos[0].root, repo.to_string_lossy());
        assert_eq!(repos[0].name, "app");
        let files: Vec<&str> = repos[0].files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(files, vec!["new/dir/b.rs", "src/a.rs"]);
        assert_eq!(repos[0].files[1].first.as_deref(), Some("1"));
        // Home unknown: nothing can be checked, so nothing is listed.
        let (none, all) = group(&edits, None, &mut HashMap::new());
        assert!(none.is_empty());
        assert_eq!(all, 6);
        std::fs::remove_dir_all(home).ok();
    }

    /// The watch: the first poll always answers; later ones only on a change;
    /// a session that ends keeps its edits; a live one's new edits arrive.
    #[test]
    fn ct9_watch_tick() {
        let home = temp("watch");
        let proj = home.join(".claude/projects/-w");
        write(&proj.join("s1.jsonl"), &call("Edit", serde_json::json!({"file_path": "/w/one.rs"}), "2026-12-03T01:00:00Z"));
        write(&proj.join("s2.jsonl"), &call("Edit", serde_json::json!({"file_path": "/w/two.rs"}), "2026-12-03T01:00:00Z"));
        let mut w = Watch::new(config_bases(None, Some(&home)), Some(home.clone()), Panes::new());
        let nowhere = |_: &str| false;
        // No session: an answer saying so (the folder view).
        assert_eq!(w.tick(vec![], nowhere), Some(SessionLedger::default()));
        assert_eq!(w.tick(vec![], nowhere), None);
        // A session: its edits ("/w" is in no repository here, so outside).
        let one = w.tick(vec![(1, "s1".into(), Some("/w".into()))], nowhere).unwrap();
        assert_eq!((one.sessions, one.outside), (1, 1));
        assert_eq!(w.tick(vec![(1, "s1".into(), Some("/w".into()))], nowhere), None, "no change, nothing sent");
        // It ends, and runs nowhere else; it is still counted.
        assert_eq!(w.tick(vec![], nowhere), None);
        // A new edit arrives.
        append(&proj.join("s1.jsonl"), &call("Write", serde_json::json!({"file_path": "/w/three.rs"}), "2026-12-03T01:00:01Z"));
        assert_eq!(w.tick(vec![], nowhere).unwrap().outside, 2);
        // A session id that is not one is never followed.
        assert_eq!(w.tick(vec![(2, "../s2".into(), None)], nowhere), None);
        assert_eq!(w.sessions(), 1);
        std::fs::remove_dir_all(home).ok();
    }

    /// A session whose transcript appears after it is first seen is found on
    /// the next poll while it is new (the 2 s budget), then less often.
    #[test]
    fn ct9_watch_late_transcript() {
        let home = temp("late");
        let proj = home.join(".claude/projects/-w");
        std::fs::create_dir_all(&proj).unwrap();
        let mut w = Watch::new(config_bases(None, Some(&home)), Some(home.clone()), Panes::new());
        let live = || vec![(1, "s1".to_string(), Some("/w".to_string()))];
        let nowhere = |_: &str| false;
        assert_eq!(w.tick(live(), nowhere).unwrap().outside, 0, "no transcript yet: an empty ledger");
        write(&proj.join("s1.jsonl"), &call("Edit", serde_json::json!({"file_path": "/w/a.rs"}), "2026-12-03T01:00:00Z"));
        assert_eq!(w.tick(live(), nowhere).map(|l| l.outside), Some(1), "found on the next poll");
        // Never found for a while: looked for less often, but still found.
        let mut late = Watch::new(config_bases(None, Some(&home)), Some(home.clone()), Panes::new());
        let gone = || vec![(1, "s2".to_string(), Some("/w".to_string()))];
        for _ in 0..RETRY_FAST {
            late.tick(gone(), nowhere);
        }
        write(&proj.join("s2.jsonl"), &call("Edit", serde_json::json!({"file_path": "/w/b.rs"}), "2026-12-03T01:00:00Z"));
        let found = (0..RETRY_EVERY).find_map(|_| late.tick(gone(), nowhere));
        assert_eq!(found.map(|l| l.outside), Some(1), "found within RETRY_EVERY polls");
        std::fs::remove_dir_all(home).ok();
    }

    /// A transcript that shrank (rewritten) is read again from the start.
    #[test]
    fn ct9_ledger_shrunk_reread() {
        let dir = temp("shrink");
        let t = dir.join("s.jsonl");
        let long = format!("{}{}", call("Edit", serde_json::json!({"file_path": "/w/a.rs"}), "2026-12-03T01:00:00Z"),
            call("Edit", serde_json::json!({"file_path": "/w/c.rs"}), "2026-12-03T01:00:00Z"));
        write(&t, &long);
        let mut l = Ledger::default();
        assert!(l.follow(&t));
        write(&t, &call("Edit", serde_json::json!({"file_path": "/w/b.rs"}), "2026-12-03T01:00:01Z"));
        assert!(l.follow(&t), "a shorter rewrite is read from the start");
        assert_eq!(paths(&l), vec!["/w/a.rs", "/w/b.rs", "/w/c.rs"]);
        std::fs::remove_dir_all(dir).ok();
    }

    /// A tab keeps the sessions its panes last had across watches (a
    /// remount, an ended session), only for the panes it still has; a closed
    /// tab's are dropped; a new watch for a tab stops the tab's earlier one.
    #[test]
    fn ct9_seen_and_one_watch_per_tab() {
        let ledgers = SessionLedgers::default();
        let open = |t: &str| t == "a";
        assert!(ledgers.seed("a", &[1], open).is_empty());
        let one_pane: BTreeMap<String, Option<String>> = [("s1".to_string(), Some("/w".to_string()))].into();
        let panes: Panes = [(1, one_pane.clone()), (2, [("s2".to_string(), None)].into())].into();
        ledgers.record("a", panes.clone());
        ledgers.record("b", panes.clone());
        assert_eq!(ledgers.seed("a", &[1, 2], open), panes, "a remount starts from what the tab's panes had");
        assert_eq!(ledgers.seed("a", &[1, 3], open), Panes::from([(1, one_pane)]), "a pane the tab no longer has is dropped");
        assert!(ledgers.seed("b", &[1], |_| false).is_empty(), "a closed tab's sessions are dropped");
        let (one, stop_one) = ledgers.start("a", "main");
        let (two, stop_two) = ledgers.start("a", "main");
        assert_ne!(one, two);
        assert!(stop_one.load(Ordering::Relaxed), "the tab's earlier watch is stopped");
        assert!(!stop_two.load(Ordering::Relaxed));
        let (_, stop_other) = ledgers.start("c", "main");
        assert!(!stop_two.load(Ordering::Relaxed) && !stop_other.load(Ordering::Relaxed), "other tabs' watches run on");
        ledgers.stop(two);
        assert!(stop_two.load(Ordering::Relaxed));
    }

    /// A folder that was in no repository is checked again later: the agent
    /// may run `git init` after writing there.
    #[test]
    fn ct9_ledger_repo_found_later() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let home = temp("later");
        let dir = home.join("code/new");
        std::fs::create_dir_all(&dir).unwrap();
        let mut edits = Edits::new();
        edits.insert(dir.join("a.rs").to_string_lossy().into(), (None, None));
        let mut cache = HashMap::new();
        assert_eq!(group(&edits, Some(&home), &mut cache).1, 1, "no repository yet: outside");
        git_repo(&dir);
        let (repos, outside) = group(&edits, Some(&home), &mut cache);
        assert_eq!((repos.len(), outside), (1, 0), "a repository now");
        std::fs::remove_dir_all(home).ok();
    }

    /// Adversarial review, 1a: an edit counts only once its result says it
    /// succeeded; a denied or failed one (`is_error: true`) never does, nor
    /// one with no result yet, nor a result for no edit.
    #[test]
    fn ct9_ledger_denied_or_failed() {
        let dir = temp("denied");
        let t = dir.join("s.jsonl");
        let ts = "2026-12-03T01:00:00Z";
        let text = [
            use_line("d1", "Edit", serde_json::json!({"file_path": "/other/.env"}), ts),
            result_line("d1", Some(true)),
            use_line("p1", "Write", serde_json::json!({"file_path": "/w/pending.rs"}), ts),
            use_line("o1", "Edit", serde_json::json!({"file_path": "/w/ok.rs"}), ts),
            result_line("o1", None),
            use_line("o2", "Edit", serde_json::json!({"file_path": "/w/ok2.rs"}), ts),
            result_line("o2", Some(false)),
            result_line("nobody", None),
            // A result in an assistant line is not one.
            serde_json::json!({"type": "assistant", "message": {"content": [{"type": "tool_result", "tool_use_id": "p1"}]}}).to_string() + "\n",
        ]
        .concat();
        write(&t, &text);
        let mut l = Ledger::default();
        assert!(l.follow(&t));
        assert_eq!(paths(&l), vec!["/w/ok.rs", "/w/ok2.rs"], "denied, failed and unanswered edits don't count");
        // The result arrives in a later read.
        append(&t, &result_line("p1", None));
        assert!(l.follow(&t));
        assert_eq!(paths(&l), vec!["/w/ok.rs", "/w/ok2.rs", "/w/pending.rs"]);
        // A second result for the same call adds nothing.
        append(&t, &result_line("d1", None));
        assert!(!l.follow(&t));
        assert!(!l.edits.contains_key(&abs("/other/.env")));
        std::fs::remove_dir_all(dir).ok();
    }

    fn files_of(out: &SessionLedger) -> Vec<String> {
        out.repos.iter().flat_map(|r| r.files.iter().map(|f| f.path.clone())).collect()
    }

    /// One poll of a tab's watch, `live` every pane's sessions in the app.
    fn poll(w: &mut Watch, live: &BTreeMap<u32, Vec<&str>>, tab: &[u32], cwd: &str) -> Option<SessionLedger> {
        let mine = tab
            .iter()
            .flat_map(|p| live.get(p).into_iter().flatten().map(move |id| (*p, id.to_string(), Some(cwd.to_string()))))
            .collect();
        w.tick(mine, |id| live.iter().any(|(p, ids)| !tab.contains(p) && ids.contains(&id)))
    }

    /// Adversarial review, 2 and 3: two tabs, two sessions in one repository:
    /// each tab lists only its own session's edits; a session that moves to
    /// the other tab's pane leaves the first tab, and its new edits never
    /// show there; a pane that starts another session drops the old one.
    #[test]
    fn ct9_two_sessions_one_repo() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let home = temp("two");
        let repo = home.join("code/app");
        std::fs::create_dir_all(&repo).unwrap();
        git_repo(&repo);
        let cwd = repo.to_string_lossy().to_string();
        let proj = home.join(".claude/projects").join(proj_name(&cwd));
        let edit = |id: &str, file: &str| {
            let line = call("Edit", serde_json::json!({"file_path": repo.join(file)}), "2026-12-03T01:00:00Z");
            let t = proj.join(format!("{id}.jsonl"));
            if t.exists() { append(&t, &line) } else { write(&t, &line) }
        };
        edit("sA", "a.rs");
        edit("sB", "b.rs");
        let bases = config_bases(None, Some(&home));
        let mut a = Watch::new(bases.clone(), Some(home.clone()), Panes::new());
        let mut b = Watch::new(bases.clone(), Some(home.clone()), Panes::new());
        let mut live: BTreeMap<u32, Vec<&str>> = [(1, vec!["sA"]), (2, vec!["sB"])].into();
        assert_eq!(files_of(&poll(&mut a, &live, &[1], &cwd).unwrap()), vec!["a.rs"]);
        assert_eq!(files_of(&poll(&mut b, &live, &[2], &cwd).unwrap()), vec!["b.rs"]);
        // Both edit again: still apart.
        edit("sA", "a2.rs");
        edit("sB", "b2.rs");
        assert_eq!(files_of(&poll(&mut a, &live, &[1], &cwd).unwrap()), vec!["a.rs", "a2.rs"]);
        assert_eq!(files_of(&poll(&mut b, &live, &[2], &cwd).unwrap()), vec!["b.rs", "b2.rs"]);
        // sA ends in pane 1: tab A keeps its list.
        live.insert(1, vec![]);
        assert_eq!(poll(&mut a, &live, &[1], &cwd), None);
        // sA is resumed in tab B's pane and edits c.rs.
        live.insert(2, vec!["sA"]);
        edit("sA", "c.rs");
        let left = poll(&mut a, &live, &[1], &cwd).expect("tab A drops sA");
        assert_eq!((left.sessions, files_of(&left)), (0, vec![]), "sA now belongs to tab B");
        let moved = poll(&mut b, &live, &[2], &cwd).unwrap();
        assert_eq!(files_of(&moved), vec!["a.rs", "a2.rs", "c.rs"], "tab B follows its pane's current session only");
        edit("sA", "d.rs");
        assert_eq!(poll(&mut a, &live, &[1], &cwd), None, "sA's new edits never reach tab A");
        // Pane 1 starts sC: a session pane 1 had before is not followed.
        edit("sOld", "old.rs");
        edit("sC", "e.rs");
        let mut c = Watch::new(bases, Some(home.clone()), Panes::from([(1, BTreeMap::from([("sOld".to_string(), Some(cwd.clone()))]))]));
        live.insert(1, vec!["sC"]);
        assert_eq!(files_of(&poll(&mut c, &live, &[1], &cwd).unwrap()), vec!["e.rs"], "a seeded session the pane replaced is dropped");
        std::fs::remove_dir_all(home).ok();
    }

    /// Adversarial review, 5: the grouping is redone on a timer, so a folder
    /// that becomes a repository is seen without a new transcript line.
    #[test]
    fn ct9_watch_regroups() {
        if !has_git() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let home = temp("regroup");
        let dir = home.join("code/new");
        std::fs::create_dir_all(&dir).unwrap();
        write(&home.join(".claude/projects/-w/s1.jsonl"), &call("Write", serde_json::json!({"file_path": dir.join("a.rs")}), "2026-12-03T01:00:00Z"));
        let mut w = Watch::new(config_bases(None, Some(&home)), Some(home.clone()), Panes::new());
        let live = || vec![(1, "s1".to_string(), Some("/w".to_string()))];
        assert_eq!(w.tick(live(), |_| false).unwrap().outside, 1);
        git_repo(&dir);
        let found = (0..REGROUP_EVERY).find_map(|_| w.tick(live(), |_| false));
        assert_eq!(found.map(|l| (l.repos.len(), l.outside)), Some((1, 0)), "found within REGROUP_EVERY polls");
        std::fs::remove_dir_all(home).ok();
    }

    /// Adversarial review, 7: a `~/.claude-*` folder, a `projects` folder or a
    /// project folder that is a symbolic link is not followed.
    #[cfg(unix)]
    #[test]
    fn ct9_symlinked_dirs_not_followed() {
        use std::os::unix::fs::symlink;
        let home = temp("dirlinks");
        let elsewhere = temp("dirlinks-target");
        write(&elsewhere.join("projects/-w/id-a.jsonl"), "");
        write(&elsewhere.join("-w/id-b.jsonl"), "");
        std::fs::create_dir_all(home.join(".claude/projects")).unwrap();
        std::fs::create_dir_all(home.join(".claude-real/projects")).unwrap();
        symlink(&elsewhere, home.join(".claude-link")).unwrap();
        let bases = config_bases(None, Some(&home));
        assert_eq!(bases, vec![home.join(".claude"), home.join(".claude-real")], "a linked ~/.claude-* is not a base");
        // A linked project folder, by the cwd's name or any name.
        symlink(elsewhere.join("-w"), home.join(".claude/projects/-w")).unwrap();
        assert_eq!(find_transcript(&bases, Some("/w"), "id-b"), None);
        assert_eq!(find_transcript(&bases, None, "id-b"), None);
        // A linked projects folder.
        std::fs::remove_dir_all(home.join(".claude-real/projects")).unwrap();
        symlink(elsewhere.join("projects"), home.join(".claude-real/projects")).unwrap();
        assert_eq!(find_transcript(&bases, Some("/w"), "id-a"), None);
        assert_eq!(find_transcript(&bases, None, "id-a"), None);
        std::fs::remove_dir_all(home).ok();
        std::fs::remove_dir_all(elsewhere).ok();
    }

    /// Adversarial review, 8: a stopped watch never publishes, checked under
    /// the same lock that stops it.
    #[test]
    fn ct9_publish_after_stop() {
        let ledgers = SessionLedgers::default();
        let (_, old) = ledgers.start("a", "main");
        let (_, new) = ledgers.start("a", "main");
        assert!(!ledgers.publish(&old, || panic!("a stopped watch must not publish")));
        let mut ran = false;
        assert!(ledgers.publish(&new, || {
            ran = true;
            true
        }));
        assert!(ran);
        assert!(!ledgers.publish(&new, || false), "what the publish returns");
    }

    /// Adversarial review, 9: a page load in a webview stops that webview's
    /// watches (a reload sends no `trail_close`), and only those.
    #[test]
    fn ct9_page_load_stops_watches() {
        let ledgers = SessionLedgers::default();
        let (_, a) = ledgers.start("a", "main");
        let (_, b) = ledgers.start("b", "other");
        ledgers.page_loaded("main");
        assert!(a.load(Ordering::Relaxed));
        assert!(!b.load(Ordering::Relaxed));
    }

    /// Adversarial review, 10: a line longer than the cap is skipped without
    /// being held; the lines after it are read.
    #[test]
    fn ct9_ledger_long_line_skipped() {
        let dir = temp("long");
        let t = dir.join("s.jsonl");
        let long = call("Write", serde_json::json!({"file_path": "/w/long.rs", "content": "x".repeat(2000)}), "2026-12-03T01:00:00Z");
        write(&t, &(long + &call("Edit", serde_json::json!({"file_path": "/w/a.rs"}), "2026-12-03T01:00:01Z")));
        let mut l = Ledger { line_max: 400, ..Ledger::default() };
        assert!(l.follow(&t));
        assert_eq!(paths(&l), vec!["/w/a.rs"]);
        // A long line still being written is skipped once whole, and what follows is read.
        let big = use_line("big", "Write", serde_json::json!({"file_path": "/w/big.rs", "content": "y".repeat(2000)}), "2026-12-03T01:00:02Z");
        let (head, tail) = big.split_at(1000);
        append(&t, head);
        assert!(!l.follow(&t));
        append(&t, &(tail.to_string() + &result_line("big", None) + &call("Edit", serde_json::json!({"file_path": "/w/b.rs"}), "2026-12-03T01:00:03Z")));
        assert!(l.follow(&t));
        assert_eq!(paths(&l), vec!["/w/a.rs", "/w/b.rs"]);
        assert_eq!(Ledger::default().line_max, LINE_MAX);
        std::fs::remove_dir_all(dir).ok();
    }

    /// The ledger keeps only plain absolute paths, on each OS: never a
    /// relative one, nor one with a `..` part.
    #[test]
    fn ct9_plain_absolute() {
        let ok: &[&str] = if cfg!(windows) { &["C:\\w\\a.rs", "C:/w/a.rs", "\\\\server\\share\\a.rs"] } else { &["/w/a.rs"] };
        for p in ok {
            assert!(plain_absolute(p), "{p}");
        }
        let bad: &[&str] = if cfg!(windows) {
            &["w\\a.rs", "\\w\\a.rs", "C:w\\a.rs", "C:\\w\\..\\x", "C:/w/../x", "C:\\w\\a\0.rs", ""]
        } else {
            &["w/a.rs", "./a.rs", "/w/../x", "/w/a\0.rs", ""]
        };
        for p in bad {
            assert!(!plain_absolute(p), "{p:?}");
        }
    }

    /// The cwd's project folder is looked in only when its encoded name is one
    /// plain name: never `projects` itself (an empty cwd), nor, on Windows, an
    /// absolute folder outside `projects`.
    #[test]
    fn ct9_transcript_cwd_one_name() {
        let home = temp("onename");
        let projects = home.join(".claude/projects");
        write(&projects.join("id-top.jsonl"), "");
        let bases = config_bases(None, Some(&home));
        assert_eq!(find_transcript(&bases, Some(""), "id-top"), None);
        let outside = temp("onename-cwd");
        write(&outside.join("id-out.jsonl"), "");
        assert_eq!(find_transcript(&bases, Some(&outside.to_string_lossy()), "id-out"), None);
        // A plain name is still found by the cwd.
        write(&projects.join(proj_name("/w/x")).join("id-w.jsonl"), "");
        assert!(find_transcript(&bases, Some("/w/x"), "id-w").is_some());
        assert!(one_name("-w-x") && !one_name("") && !one_name("a/b") && !one_name(".."));
        std::fs::remove_dir_all(home).ok();
        std::fs::remove_dir_all(outside).ok();
    }

    /// Adversarial review, 10: a transcript never found is looked for each
    /// poll while new, then ever less often, at most every `RETRY_SLOWEST`.
    #[test]
    fn ct9_transcript_retry_backoff() {
        let due: Vec<u32> = (1..=300).filter(|&m| retry_due(m)).collect();
        let mut want: Vec<u32> = (1..=RETRY_FAST).collect();
        want.extend([15, 25, 45, 85, 145, 205, 265]);
        assert_eq!(due, want);
        // The count saturates: no overflow however long it runs.
        retry_due(u32::MAX);
    }
}
