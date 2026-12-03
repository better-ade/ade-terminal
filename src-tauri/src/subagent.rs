// Sub-agent transcript parsing and live watching for the fleet view.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::ipc::Channel;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind")]
pub enum SubagentEvent {
    Spawn {
        id: String,
        agent_type: String,
        description: String,
        model: Option<String>,
        started_at: Option<String>,
    },
    /// A background sub-agent was launched. Its later notifications name the
    /// agent, not always the call that started it, so this ties the two.
    Launched {
        id: String,
        agent_id: String,
    },
    /// `id` is the tool call that started the sub-agent, empty when the line
    /// does not say; `agent_id` is set when the line names the agent itself.
    Complete {
        id: String,
        agent_id: Option<String>,
        finished_at: Option<String>,
    },
    /// A sub-agent that had reported was sent a follow-up and runs again.
    Resumed {
        agent_id: String,
        resumed_at: String,
    },
    /// The sub-agent's latest tool call, read from its own transcript
    /// (`<session>/subagents/agent-<agent_id>.jsonl`). `id` is the call that
    /// spawned it (from the transcript's `.meta.json`), empty when unknown.
    Step {
        id: String,
        agent_id: Option<String>,
        step: CurrentStep,
    },
}

/// What a sub-agent is doing now: a tool's name and a short summary of its
/// argument. Never a tool's full input or any of its output.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct CurrentStep {
    pub tool: String,
    pub summary: String,
}

/// The longest summary a step carries, in characters.
pub const SUMMARY_MAX: usize = 80;
const TOOL_MAX: usize = 48;
/// A command shows at most its program and this many more words.
const COMMAND_WORDS: usize = 3;
const WORD_MAX: usize = 32;

/// `s` cut to `max` characters, keeping its start.
fn cut_end(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max - 1).collect();
    out.push('…');
    out
}

/// `s` cut to `max` characters, keeping its end (a path's file name).
fn cut_start(s: &str, max: usize) -> String {
    let n = s.chars().count();
    if n <= max {
        return s.to_string();
    }
    let tail: String = s.chars().skip(n - (max - 1)).collect();
    format!("…{tail}")
}

fn first_line(s: &str) -> &str {
    s.lines().next().unwrap_or("").trim()
}

/// A path relative to the watched folder when it is inside it.
fn short_path(path: &str, cwd: &str) -> String {
    let path = first_line(path);
    let cwd = cwd.trim_end_matches('/');
    let rel = if path == cwd {
        "."
    } else {
        path.strip_prefix(cwd).and_then(|r| r.strip_prefix('/')).unwrap_or(path)
    };
    cut_start(rel, SUMMARY_MAX)
}

/// A word that can be shown: plain characters, short, not key-shaped.
fn plain_word(w: &str) -> bool {
    let chars_ok = w.bytes().all(|b| b.is_ascii_alphanumeric() || b"._/-+,".contains(&b));
    let letters = w.bytes().any(|b| b.is_ascii_alphabetic());
    let digits = w.bytes().filter(|b| b.is_ascii_digit()).count();
    // A long run mixing letters and digits reads like a key or a token.
    let key_shaped = w.len() >= 16 && letters && digits >= 4;
    !w.is_empty() && w.len() <= WORD_MAX && chars_ok && !key_shaped
}

/// A command's first words: its first line, without leading `NAME=value`
/// assignments, up to the first word that is not plain (a quote, `=`, `:`,
/// `@`, `&&`, a redirect...), at most `COMMAND_WORDS` words.
fn command_head(cmd: &str) -> String {
    let words = first_line(cmd).split_whitespace().skip_while(|w| w.contains('='));
    let head: Vec<&str> = words.take_while(|w| plain_word(w)).take(COMMAND_WORDS).collect();
    cut_end(&head.join(" "), SUMMARY_MAX)
}

/// A URL's host only: no credentials, path or query.
fn url_host(url: &str) -> String {
    let rest = first_line(url).split_once("://").map_or(first_line(url), |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    if host.bytes().all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b)) {
        cut_end(host, SUMMARY_MAX)
    } else {
        String::new()
    }
}

/// The step a `tool_use` block shows. Only a named field that holds a path, a
/// command, a URL or a name is read; free text (contents, edits, prompts,
/// patterns, queries, an MCP tool's arguments) never is.
fn step_of(block: &serde_json::Value, cwd: &str) -> Option<CurrentStep> {
    if block.get("type")?.as_str()? != "tool_use" {
        return None;
    }
    let name = block.get("name")?.as_str()?;
    let tool = cut_end(first_line(name), TOOL_MAX);
    let input = block.get("input");
    let field = |k: &str| input.and_then(|i| i.get(k)).and_then(|v| v.as_str());
    let summary = match name {
        "Read" | "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "NotebookRead" => {
            field("file_path").or_else(|| field("notebook_path")).map(|p| short_path(p, cwd))
        }
        "Grep" | "Glob" | "LS" => field("path").map(|p| short_path(p, cwd)),
        "Bash" => field("command").map(command_head),
        "WebFetch" => field("url").map(url_host),
        "Agent" | "Task" => field("subagent_type").filter(|w| plain_word(w)).map(str::to_string),
        "Skill" => field("skill").filter(|w| plain_word(w)).map(str::to_string),
        _ => None,
    };
    Some(CurrentStep { tool, summary: summary.unwrap_or_default() })
}

/// The last tool call on one transcript line, if it has any.
fn last_step_in_line(line: &str, cwd: &str) -> Option<CurrentStep> {
    let v = serde_json::from_str::<serde_json::Value>(line).ok()?;
    let content = v.get("message")?.get("content")?.as_array()?;
    content.iter().filter_map(|b| step_of(b, cwd)).last()
}

/// The latest tool call in `path` from byte `from`, and the offset after the
/// last complete line read.
fn read_steps(path: &Path, from: u64, cwd: &str) -> (Option<CurrentStep>, u64) {
    let Ok(mut file) = std::fs::File::open(path) else { return (None, from) };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if len < from {
        return read_steps(path, 0, cwd);
    }
    if file.seek(SeekFrom::Start(from)).is_err() {
        return (None, from);
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return (None, from);
    }
    let mut last = None;
    let mut consumed = from;
    for line in buf.split_inclusive(|b| *b == b'\n') {
        if line.last() != Some(&b'\n') {
            break; // partial trailing line
        }
        consumed += line.len() as u64;
        if let Some(step) = last_step_in_line(String::from_utf8_lossy(line).trim_end(), cwd) {
            last = Some(step);
        }
    }
    (last, consumed)
}

/// The latest tool call in a whole transcript, read from its end.
fn last_step(file: &Path, cwd: &str) -> Option<CurrentStep> {
    let mut f = std::fs::File::open(file).ok()?;
    let len = f.metadata().ok()?.len();
    let mut tail: u64 = 256 * 1024;
    loop {
        f.seek(SeekFrom::Start(len.saturating_sub(tail))).ok()?;
        let mut bytes = Vec::new();
        f.read_to_end(&mut bytes).ok()?;
        let found = String::from_utf8_lossy(&bytes).lines().rev().find_map(|l| last_step_in_line(l, cwd));
        if found.is_some() || tail >= len {
            return found;
        }
        tail = tail.saturating_mul(8);
    }
}

/// Whether `path` is a sub-agent's own transcript: `subagents/agent-<id>.jsonl`.
fn is_subagent_transcript(path: &Path) -> bool {
    let in_subagents = path.parent().and_then(|p| p.file_name()).is_some_and(|n| n == "subagents");
    in_subagents && subagent_id_of(path).is_some()
}

fn subagent_id_of(path: &Path) -> Option<&str> {
    let name = path.file_name()?.to_str()?;
    name.strip_prefix("agent-")?.strip_suffix(".jsonl").filter(|id| is_agent_id(id))
}

/// The `Step` event for a sub-agent transcript: tied to the call that spawned
/// it by the `toolUseId` in its `.meta.json`, and to the agent by its id.
fn step_event(file: &Path, step: CurrentStep) -> Option<SubagentEvent> {
    let agent_id = subagent_id_of(file).map(str::to_string);
    let id = agent_id
        .as_ref()
        .and_then(|a| std::fs::read_to_string(file.with_file_name(format!("agent-{a}.meta.json"))).ok())
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|m| m.get("toolUseId")?.as_str().map(str::to_string))
        .unwrap_or_default();
    if id.is_empty() && agent_id.is_none() {
        return None;
    }
    Some(SubagentEvent::Step { id, agent_id, step })
}

/// The sub-agent transcripts of a session transcript (`<session>.jsonl`).
pub(crate) fn subagent_transcripts(transcript: &Path) -> Vec<PathBuf> {
    let dir = transcript.with_extension("").join("subagents");
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    rd.flatten().map(|e| e.path()).filter(|p| is_subagent_transcript(p)).collect()
}

pub fn parse_line(line: &str) -> Vec<SubagentEvent> {
    let mut out = Vec::new();
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { return out };
    // Transcript lines carry a top-level ISO-8601 timestamp. Metadata lines do not.
    let ts = v
        .get("timestamp")
        .and_then(|t| t.as_str())
        .map(|s| s.to_string());
    if let Some((id, agent_id)) = notified_task(&v) {
        out.push(SubagentEvent::Complete { id, agent_id, finished_at: ts });
        return out;
    }
    let Some(content) = v.get("message").and_then(|m| m.get("content")).and_then(|c| c.as_array()) else {
        return out;
    };
    // A background sub-agent's tool result is only the acknowledgement that it
    // was launched; it finishes at its task notification (`notified_task`).
    let result = v.get("toolUseResult");
    let launched_in_background =
        result.and_then(|r| r.get("status")).and_then(|s| s.as_str()) == Some("async_launched");
    let launched_agent = result
        .and_then(|r| r.get("agentId"))
        .and_then(|a| a.as_str())
        .filter(|a| launched_in_background && is_agent_id(a));
    // A follow-up sent to a sub-agent that had already reported starts it again.
    let resumed_agent = result
        .and_then(|r| r.get("resumedAgentId"))
        .and_then(|a| a.as_str())
        .filter(|a| is_agent_id(a));
    for block in content {
        let btype = block.get("type").and_then(|t| t.as_str()).unwrap_or("");
        match btype {
            "tool_use" => {
                // The sub-agent tool is named "Agent"; "Task" is the pre-2026 name.
                let name = block.get("name").and_then(|n| n.as_str()).unwrap_or("");
                if name != "Agent" && name != "Task" {
                    continue;
                }
                let id = block.get("id").and_then(|i| i.as_str()).unwrap_or("").to_string();
                let input = block.get("input");
                let agent_type = input
                    .and_then(|i| i.get("subagent_type"))
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_string();
                let description = input
                    .and_then(|i| i.get("description"))
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_string();
                let model = input
                    .and_then(|i| i.get("model"))
                    .and_then(|s| s.as_str())
                    .map(|s| s.to_string());
                if !id.is_empty() {
                    out.push(SubagentEvent::Spawn {
                        id,
                        agent_type,
                        description,
                        model,
                        started_at: ts.clone(),
                    });
                }
            }
            "tool_result" => {
                let Some(id) = block.get("tool_use_id").and_then(|i| i.as_str()) else { continue };
                if !launched_in_background {
                    out.push(SubagentEvent::Complete {
                        id: id.to_string(),
                        agent_id: None,
                        finished_at: ts.clone(),
                    });
                } else if let Some(agent_id) = launched_agent {
                    out.push(SubagentEvent::Launched { id: id.to_string(), agent_id: agent_id.to_string() });
                }
                // Without a time the view could not tell an old resume from a new one.
                if let (Some(agent_id), Some(at)) = (resumed_agent, &ts) {
                    out.push(SubagentEvent::Resumed { agent_id: agent_id.to_string(), resumed_at: at.clone() });
                }
            }
            _ => {}
        }
    }
    out
}

/// The task a notification reports on, when `v` is the line that queues one:
/// the tool call it names (empty when it names none) and the task's own id.
///
/// Claude Code writes the finish of a background sub-agent (and of a background
/// shell command) as a `queue-operation` line whose content is a
/// `<task-notification>`; the same content is written again when it leaves the
/// queue, so only `enqueue` counts. Any status ends the run. A sub-agent that
/// is sent a follow-up reports again, and that notification names the follow-up
/// call or no call at all, which is why the task id is carried too.
fn notified_task(v: &serde_json::Value) -> Option<(String, Option<String>)> {
    if v.get("type")?.as_str()? != "queue-operation" || v.get("operation")?.as_str()? != "enqueue" {
        return None;
    }
    let content = v.get("content")?.as_str()?.trim_start();
    if !content.starts_with("<task-notification>") {
        return None;
    }
    // The ids and the status come before the summary and the result, which are
    // free text and may quote the tags of some other task.
    let header = content.split("<summary>").next().unwrap_or(content);
    let header = header.split("<result>").next().unwrap_or(header);
    if !header.contains("<status>") {
        return None;
    }
    let tag = |name: &str| {
        let open = format!("<{name}>");
        let close = format!("</{name}>");
        Some(header.split_once(&open)?.1.split_once(&close)?.0.trim().to_string()).filter(|v| !v.is_empty())
    };
    let tool_use = tag("tool-use-id");
    let task = tag("task-id").filter(|t| is_agent_id(t));
    if tool_use.is_none() && task.is_none() {
        return None;
    }
    Some((tool_use.unwrap_or_default(), task))
}

/// An agent id is a short run of letters, digits, `-` and `_`; it becomes part
/// of a file name (`stale_background`), so nothing else is accepted.
pub(crate) fn is_agent_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// How long a background sub-agent's own transcript may sit untouched before
/// the sub-agent is taken to have ended without a notification.
const STALE_AFTER: std::time::Duration = std::time::Duration::from_secs(30 * 60);

/// Completions for background sub-agents in `events` (one transcript's worth)
/// that were launched, never reported back, and have gone quiet.
///
/// A session that is quit or killed while a sub-agent runs writes no
/// notification, and the lane would say "running" for good. The sub-agent's own
/// transcript (`<session>/subagents/agent-<id>.jsonl`) is the evidence: when it
/// has not been written for `STALE_AFTER`, the sub-agent ended at its last
/// line. With no such file, or no timestamp in it, nothing is concluded.
///
/// A sub-agent waiting on one long command writes nothing either, so nothing
/// is concluded while the session's own transcript is still being written.
fn stale_background(transcript: &Path, events: &[SubagentEvent], now: SystemTime) -> Vec<SubagentEvent> {
    let session_live = std::fs::metadata(transcript)
        .and_then(|m| m.modified())
        .is_ok_and(|modified| now.duration_since(modified).map_or(true, |quiet| quiet <= STALE_AFTER));
    if session_live {
        return Vec::new();
    }
    let mut launched: Vec<(&str, &str)> = Vec::new();
    let mut open: Vec<(&str, &str)> = Vec::new();
    for ev in events {
        match ev {
            SubagentEvent::Launched { id, agent_id } => {
                launched.push((id, agent_id));
                open.push((id, agent_id));
            }
            SubagentEvent::Complete { id, agent_id, .. } => {
                open.retain(|(tool, agent)| *tool != id.as_str() && Some(*agent) != agent_id.as_deref());
            }
            // A follow-up reopens a sub-agent that had reported.
            SubagentEvent::Resumed { agent_id, .. } => {
                let known = launched.iter().find(|(_, agent)| *agent == agent_id.as_str());
                if let Some(pair) = known.filter(|pair| !open.contains(pair)) {
                    open.push(*pair);
                }
            }
            SubagentEvent::Spawn { .. } | SubagentEvent::Step { .. } => {}
        }
    }
    let session_dir = transcript.with_extension("");
    open.into_iter()
        .filter_map(|(id, agent_id)| {
            let file = session_dir.join("subagents").join(format!("agent-{agent_id}.jsonl"));
            let modified = std::fs::metadata(&file).ok()?.modified().ok()?;
            let quiet = now.duration_since(modified).ok()?;
            if quiet <= STALE_AFTER {
                return None;
            }
            // An end with no time would be read as "now" by the view.
            let finished_at = last_timestamp(&file)?;
            Some(SubagentEvent::Complete {
                id: id.to_string(),
                agent_id: Some(agent_id.to_string()),
                finished_at: Some(finished_at),
            })
        })
        .collect()
}

/// The timestamp of the last line of a transcript that has one.
fn last_timestamp(file: &Path) -> Option<String> {
    let mut f = std::fs::File::open(file).ok()?;
    let len = f.metadata().ok()?.len();
    // Most transcripts end in short lines, so read the end first; a last line
    // longer than the tail (a large tool result) needs a longer one.
    let mut tail: u64 = 256 * 1024;
    loop {
        f.seek(SeekFrom::Start(len.saturating_sub(tail))).ok()?;
        let mut bytes = Vec::new();
        f.read_to_end(&mut bytes).ok()?;
        let found = String::from_utf8_lossy(&bytes).lines().rev().find_map(|line| {
            serde_json::from_str::<serde_json::Value>(line).ok()?.get("timestamp")?.as_str().map(str::to_string)
        });
        if found.is_some() || tail >= len {
            return found;
        }
        tail = tail.saturating_mul(8);
    }
}

pub fn encode_project_dir(cwd: &str) -> String {
    cwd.chars()
        .map(|c| if c == '/' || c == '.' { '-' } else { c })
        .collect()
}

pub fn claude_project_path(home: &Path, cwd: &str) -> PathBuf {
    home.join(".claude")
        .join("projects")
        .join(encode_project_dir(cwd))
}

/// `.jsonl` transcripts in `project_dir` with their modification times.
fn transcripts(project_dir: &Path) -> Vec<(SystemTime, PathBuf)> {
    let Ok(rd) = std::fs::read_dir(project_dir) else { return Vec::new() };
    rd.flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                return None;
            }
            let mtime = entry.metadata().and_then(|m| m.modified()).ok()?;
            Some((mtime, path))
        })
        .collect()
}

pub fn newest_transcript(project_dir: &Path) -> Option<PathBuf> {
    transcripts(project_dir).into_iter().max_by_key(|(t, _)| *t).map(|(_, p)| p)
}

/// The `n` most recently modified `.jsonl` transcripts, oldest first so
/// replayed events arrive in chronological order.
pub fn recent_transcripts(project_dir: &Path, n: usize) -> Vec<PathBuf> {
    let mut entries = transcripts(project_dir);
    entries.sort_by_key(|(t, _)| *t);
    let start = entries.len().saturating_sub(n);
    entries.drain(start..).map(|(_, p)| p).collect()
}

pub struct SubagentWatcherManager {
    watchers: Mutex<HashMap<u32, RecommendedWatcher>>,
    next_id: AtomicU32,
}

impl SubagentWatcherManager {
    pub fn new() -> Self {
        Self {
            watchers: Mutex::new(HashMap::new()),
            next_id: AtomicU32::new(1),
        }
    }
}

/// The events in `path` from byte `from`, and the offset after the last
/// complete line read.
fn read_events(path: &Path, from: u64) -> (Vec<SubagentEvent>, u64) {
    let Ok(mut file) = std::fs::File::open(path) else { return (Vec::new(), from) };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if len < from {
        // File truncated/rotated — restart from beginning.
        return read_events(path, 0);
    }
    if file.seek(SeekFrom::Start(from)).is_err() {
        return (Vec::new(), from);
    }
    let mut buf = String::new();
    if file.read_to_string(&mut buf).is_err() {
        return (Vec::new(), from);
    }
    // Only consume complete lines; leave a trailing partial line for next append.
    let mut events = Vec::new();
    let mut consumed = from;
    for line in buf.split_inclusive('\n') {
        if !line.ends_with('\n') {
            break; // partial trailing line
        }
        events.extend(parse_line(line.trim_end()));
        consumed += line.len() as u64;
    }
    (events, consumed)
}

fn emit_from_offset(path: &Path, from: u64, channel: &Channel<SubagentEvent>) -> u64 {
    let (events, consumed) = read_events(path, from);
    for ev in events {
        let _ = channel.send(ev);
    }
    consumed
}

#[tauri::command]
pub fn watch_subagents(
    state: tauri::State<'_, SubagentWatcherManager>,
    cwd: String,
    on_event: Channel<SubagentEvent>,
) -> Result<u32, String> {
    let home = crate::env_home().ok_or("no HOME")?;
    let project_dir = claude_project_path(&home, &cwd);
    // Replay the 3 most recent transcripts oldest-first, then tail the newest:
    // the cursor ends at the end of the last (newest) one replayed.
    let mut offset: u64 = 0;
    let mut agent_files: Vec<PathBuf> = Vec::new();
    for path in recent_transcripts(&project_dir, 3) {
        let (events, end) = read_events(&path, 0);
        let stale = stale_background(&path, &events, SystemTime::now());
        for ev in events.into_iter().chain(stale) {
            let _ = on_event.send(ev);
        }
        offset = end;
        agent_files.extend(subagent_transcripts(&path));
    }
    // Each sub-agent's latest step, after every spawn it can belong to; then
    // only what is appended is read.
    let mut step_cursors: HashMap<PathBuf, u64> = HashMap::new();
    for file in agent_files {
        let len = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
        if let Some(ev) = last_step(&file, &cwd).and_then(|s| step_event(&file, s)) {
            let _ = on_event.send(ev);
        }
        step_cursors.insert(file, len);
    }
    let watch_dir = project_dir.clone();
    let watch_cwd = cwd.clone();
    let cursor = Arc::new(Mutex::new(offset));

    let mut watcher = RecommendedWatcher::new(
        move |res: Result<notify::Event, notify::Error>| {
            if let Ok(event) = res {
                if matches!(event.kind, EventKind::Modify(_) | EventKind::Create(_)) {
                    for file in event.paths.iter().filter(|p| is_subagent_transcript(p)) {
                        let from = step_cursors.get(file).copied().unwrap_or(0);
                        let (step, end) = read_steps(file, from, &watch_cwd);
                        step_cursors.insert(file.clone(), end);
                        if let Some(ev) = step.and_then(|s| step_event(file, s)) {
                            let _ = on_event.send(ev);
                        }
                    }
                    if let Some(path) = newest_transcript(&watch_dir) {
                        let mut cur = cursor.lock().unwrap();
                        *cur = emit_from_offset(&path, *cur, &on_event);
                    }
                }
            }
        },
        Config::default(),
    )
    .map_err(|e| e.to_string())?;

    // Directory may not exist yet; create so the watch succeeds and future sessions appear.
    let _ = std::fs::create_dir_all(&project_dir);
    // Recursive: sub-agents write their own transcripts in `<session>/subagents/`.
    watcher
        .watch(&project_dir, RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;

    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    state.watchers.lock().unwrap().insert(id, watcher);
    Ok(id)
}

#[tauri::command]
pub fn unwatch_subagents(state: tauri::State<'_, SubagentWatcherManager>, id: u32) {
    state.watchers.lock().unwrap().remove(&id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_newest_jsonl() {
        let dir = std::env::temp_dir().join("ade_tx_newest");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("old.jsonl"), "{}").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(dir.join("new.jsonl"), "{}").unwrap();
        let picked = newest_transcript(&dir).unwrap();
        assert_eq!(picked.file_name().unwrap(), "new.jsonl");
    }

    #[test]
    fn none_when_empty() {
        let dir = std::env::temp_dir().join("ade_tx_empty");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(newest_transcript(&dir).is_none());
    }

    #[test]
    fn encodes_plain_path() {
        assert_eq!(
            encode_project_dir("/Users/alvin-reyes/Project/caiden-web"),
            "-Users-alvin-reyes-Project-caiden-web"
        );
    }

    #[test]
    fn encodes_dotted_path() {
        assert_eq!(
            encode_project_dir("/Users/alvin-reyes/.claude-mem/x"),
            "-Users-alvin-reyes--claude-mem-x"
        );
    }

    #[test]
    fn builds_full_project_path() {
        let p = claude_project_path(Path::new("/home/u"), "/a/b");
        assert_eq!(p, PathBuf::from("/home/u/.claude/projects/-a-b"));
    }

    #[test]
    fn parses_agent_spawn_with_timestamp() {
        let line = r#"{"timestamp":"2026-08-07T05:29:32.936Z","message":{"role":"assistant","content":[
          {"type":"text","text":"ok"},
          {"type":"tool_use","id":"toolu_1","name":"Agent",
           "input":{"description":"Find footer","prompt":"...","subagent_type":"Explore","model":"sonnet"}}
        ]}}"#;
        assert_eq!(
            parse_line(line),
            vec![SubagentEvent::Spawn {
                id: "toolu_1".into(),
                agent_type: "Explore".into(),
                description: "Find footer".into(),
                model: Some("sonnet".into()),
                started_at: Some("2026-08-07T05:29:32.936Z".into()),
            }]
        );
    }

    #[test]
    fn a_background_launch_acknowledgement_is_not_a_completion() {
        // The tool result of a background Agent call arrives a second after
        // launch and only says the agent was started.
        let line = r#"{"type":"user","timestamp":"2026-10-12T23:58:01.778Z","message":{"role":"user","content":[
          {"type":"tool_result","tool_use_id":"toolu_bg","content":[{"type":"text","text":"Async agent launched successfully."}]}
        ]},"toolUseResult":{"isAsync":true,"status":"async_launched","agentId":"a01a","description":"Quick review"}}"#;
        assert_eq!(
            parse_line(line),
            vec![SubagentEvent::Launched { id: "toolu_bg".into(), agent_id: "a01a".into() }]
        );
    }

    #[test]
    fn a_foreground_result_still_completes() {
        let line = r#"{"type":"user","timestamp":"2026-10-12T23:58:01.778Z","message":{"role":"user","content":[
          {"type":"tool_result","tool_use_id":"toolu_fg","content":[{"type":"text","text":"done"}]}
        ]},"toolUseResult":{"status":"completed","agentId":"a02b","totalDurationMs":1200}}"#;
        assert_eq!(
            parse_line(line),
            vec![SubagentEvent::Complete { id: "toolu_fg".into(), agent_id: None, finished_at: Some("2026-10-12T23:58:01.778Z".into()) }]
        );
    }

    #[test]
    fn a_task_notification_completes_the_background_agent() {
        for status in ["completed", "killed", "failed"] {
            let line = format!(
                r#"{{"type":"queue-operation","operation":"enqueue","timestamp":"2026-10-13T00:01:38.376Z","sessionId":"s","content":"<task-notification>\n<task-id>a01a</task-id>\n<tool-use-id>toolu_bg</tool-use-id>\n<output-file>/tmp/x.output</output-file>\n<status>{status}</status>\n<summary>Agent finished</summary>\n</task-notification>"}}"#
            );
            assert_eq!(
                parse_line(&line),
                vec![SubagentEvent::Complete { id: "toolu_bg".into(), agent_id: Some("a01a".into()), finished_at: Some("2026-10-13T00:01:38.376Z".into()) }],
                "{status}"
            );
        }
    }

    #[test]
    fn only_the_enqueue_of_a_notification_counts() {
        // The same content is written again when the notification is taken off the queue.
        let removed = r#"{"type":"queue-operation","operation":"remove","timestamp":"2026-10-13T00:02:16.226Z","content":"<task-notification>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>\n</task-notification>"}"#;
        assert_eq!(parse_line(removed), vec![]);
        // A queued message that merely quotes a notification is not one.
        let quoted = r#"{"type":"queue-operation","operation":"enqueue","timestamp":"2026-10-13T00:02:16.226Z","content":"why did it say <task-notification>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>"}"#;
        assert_eq!(parse_line(quoted), vec![]);
        // A notification that names neither a call nor a task names no lane.
        let anonymous = r#"{"type":"queue-operation","operation":"enqueue","timestamp":"2026-10-13T00:02:16.226Z","content":"<task-notification>\n<status>completed</status>\n</task-notification>"}"#;
        assert_eq!(parse_line(anonymous), vec![]);
    }

    #[test]
    fn a_resumed_agents_notification_is_carried_by_its_task_id() {
        // After a follow-up, the notification names the follow-up call, or no call.
        let at = "2026-10-11T11:36:37.000Z";
        let no_call = format!(r#"{{"type":"queue-operation","operation":"enqueue","timestamp":"{at}","content":"<task-notification>\n<task-id>a91e</task-id>\n<status>completed</status>\n</task-notification>"}}"#);
        assert_eq!(
            parse_line(&no_call),
            vec![SubagentEvent::Complete { id: "".into(), agent_id: Some("a91e".into()), finished_at: Some(at.into()) }]
        );
        let other_call = format!(r#"{{"type":"queue-operation","operation":"enqueue","timestamp":"{at}","content":"<task-notification>\n<task-id>a91e</task-id>\n<tool-use-id>toolu_send</tool-use-id>\n<status>completed</status>\n</task-notification>"}}"#);
        assert_eq!(
            parse_line(&other_call),
            vec![SubagentEvent::Complete { id: "toolu_send".into(), agent_id: Some("a91e".into()), finished_at: Some(at.into()) }]
        );
    }

    #[test]
    fn a_task_spawn_and_its_result_still_pair_up() {
        let spawn = r#"{"timestamp":"2026-08-07T05:29:32.936Z","message":{"content":[
          {"type":"tool_use","id":"toolu_t","name":"Task","input":{"description":"Old","subagent_type":"Explore"}}
        ]}}"#;
        assert!(matches!(parse_line(spawn).as_slice(), [SubagentEvent::Spawn { id, .. }] if id == "toolu_t"));
        // A result line whose `toolUseResult` is plain text, as older versions wrote it.
        let result = r#"{"timestamp":"2026-08-07T05:31:00.000Z","toolUseResult":"done","message":{"content":[
          {"type":"tool_result","tool_use_id":"toolu_t","content":"done"}
        ]}}"#;
        assert_eq!(
            parse_line(result),
            vec![SubagentEvent::Complete { id: "toolu_t".into(), agent_id: None, finished_at: Some("2026-08-07T05:31:00.000Z".into()) }]
        );
    }

    /// A session folder with one sub-agent transcript, last written `quiet` ago.
    fn session_with_agent(name: &str, agent_id: &str, quiet: std::time::Duration) -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("ade_fleet_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let subagents = dir.join("sess").join("subagents");
        std::fs::create_dir_all(&subagents).unwrap();
        let file = subagents.join(format!("agent-{agent_id}.jsonl"));
        std::fs::write(&file, "{\"timestamp\":\"2026-10-12T10:00:00.000Z\"}\n{\"timestamp\":\"2026-10-12T10:05:00.000Z\"}\nnot json\n").unwrap();
        let f = std::fs::File::options().write(true).open(&file).unwrap();
        f.set_modified(SystemTime::now() - quiet).unwrap();
        (dir.clone(), dir.join("sess.jsonl"))
    }

    fn launched(id: &str, agent: &str) -> SubagentEvent {
        SubagentEvent::Launched { id: id.into(), agent_id: agent.into() }
    }

    #[test]
    fn a_background_agent_gone_quiet_ends_at_its_last_line() {
        let (dir, transcript) = session_with_agent("quiet", "a01a", std::time::Duration::from_secs(31 * 60));
        let ended = stale_background(&transcript, &[launched("toolu_bg", "a01a")], SystemTime::now());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            ended,
            vec![SubagentEvent::Complete {
                id: "toolu_bg".into(),
                agent_id: Some("a01a".into()),
                finished_at: Some("2026-10-12T10:05:00.000Z".into()),
            }]
        );
    }

    #[test]
    fn only_the_agent_that_never_reported_is_ended() {
        let (dir, transcript) = session_with_agent("pair", "b0b0", std::time::Duration::from_secs(3600));
        // A was launched and reported; an unrelated notification passed; B never reported.
        let events = [
            launched("toolu_a", "a0a0"),
            SubagentEvent::Complete { id: "toolu_a".into(), agent_id: Some("a0a0".into()), finished_at: None },
            launched("toolu_b", "b0b0"),
            SubagentEvent::Complete { id: "".into(), agent_id: None, finished_at: None },
            SubagentEvent::Complete { id: "toolu_bash".into(), agent_id: Some("zz99".into()), finished_at: None },
        ];
        let ended = stale_background(&transcript, &events, SystemTime::now());
        let _ = std::fs::remove_dir_all(&dir);
        assert!(matches!(ended.as_slice(), [SubagentEvent::Complete { id, .. }] if id == "toolu_b"), "{ended:?}");
    }

    #[test]
    fn a_quiet_agent_with_no_timestamp_in_its_transcript_is_left_alone() {
        let (dir, transcript) = session_with_agent("untimed", "a01a", std::time::Duration::from_secs(3600));
        let file = dir.join("sess").join("subagents").join("agent-a01a.jsonl");
        std::fs::write(&file, "{}\nnot json\n").unwrap();
        std::fs::File::options().write(true).open(&file).unwrap()
            .set_modified(SystemTime::now() - std::time::Duration::from_secs(3600)).unwrap();
        let ended = stale_background(&transcript, &[launched("toolu_bg", "a01a")], SystemTime::now());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(ended, vec![]);
    }

    #[test]
    fn an_id_that_is_not_an_agent_id_is_never_carried() {
        let long = "a".repeat(65);
        for bad in ["../x", "a/b", "a b", "", long.as_str()] {
            assert!(!is_agent_id(bad), "{bad:?}");
            // In a launch acknowledgement: no link is made.
            let ack = format!(r#"{{"timestamp":"t","message":{{"content":[{{"type":"tool_result","tool_use_id":"toolu_bg","content":"ok"}}]}},"toolUseResult":{{"status":"async_launched","agentId":"{bad}"}}}}"#);
            assert_eq!(parse_line(&ack), vec![], "{bad:?}");
            // In a notification: the call is kept, the task id dropped.
            let note = format!(r#"{{"type":"queue-operation","operation":"enqueue","timestamp":"t","content":"<task-notification>\n<task-id>{bad}</task-id>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>"}}"#);
            assert_eq!(
                parse_line(&note),
                vec![SubagentEvent::Complete { id: "toolu_bg".into(), agent_id: None, finished_at: Some("t".into()) }],
                "{bad:?}"
            );
        }
        assert!(is_agent_id("a01a3931d83e84880"));
    }

    #[test]
    fn a_background_agent_still_writing_is_left_running() {
        let (dir, transcript) = session_with_agent("busy", "a01a", std::time::Duration::from_secs(60));
        let ended = stale_background(&transcript, &[launched("toolu_bg", "a01a")], SystemTime::now());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(ended, vec![]);
    }

    #[test]
    fn nothing_is_concluded_for_an_agent_that_reported_or_left_no_transcript() {
        let (dir, transcript) = session_with_agent("reported", "a01a", std::time::Duration::from_secs(3600));
        let reported = [
            launched("toolu_bg", "a01a"),
            SubagentEvent::Complete { id: "".into(), agent_id: Some("a01a".into()), finished_at: None },
        ];
        let by_call = [
            launched("toolu_bg", "a01a"),
            SubagentEvent::Complete { id: "toolu_bg".into(), agent_id: None, finished_at: None },
        ];
        let no_file = [launched("toolu_x", "zzzz")];
        let out = (
            stale_background(&transcript, &reported, SystemTime::now()),
            stale_background(&transcript, &by_call, SystemTime::now()),
            stale_background(&transcript, &no_file, SystemTime::now()),
        );
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(out, (vec![], vec![], vec![]));
    }

    #[test]
    fn a_follow_up_that_resumes_a_finished_agent_says_so() {
        // The result of a SendMessage call to a sub-agent that had already reported.
        let line = r#"{"type":"user","timestamp":"2026-09-15T12:48:40.809Z","message":{"role":"user","content":[
          {"type":"tool_result","tool_use_id":"toolu_send","content":"Resuming agent a936"}
        ]},"toolUseResult":{"success":true,"message":"Resuming agent a936","resumedAgentId":"a936"}}"#;
        assert_eq!(
            parse_line(line),
            vec![
                SubagentEvent::Complete { id: "toolu_send".into(), agent_id: None, finished_at: Some("2026-09-15T12:48:40.809Z".into()) },
                SubagentEvent::Resumed { agent_id: "a936".into(), resumed_at: "2026-09-15T12:48:40.809Z".into() },
            ]
        );
        // A message queued for an agent that is still running resumes nothing.
        let queued = r#"{"timestamp":"2026-09-15T12:48:40.809Z","message":{"content":[
          {"type":"tool_result","tool_use_id":"toolu_send","content":"queued"}
        ]},"toolUseResult":{"success":true,"message":"Message queued for delivery to a936 at its next tool round."}}"#;
        assert!(!parse_line(queued).iter().any(|e| matches!(e, SubagentEvent::Resumed { .. })));
        // An id that is not an agent id, or a line with no time, resumes nothing.
        let bad = r#"{"timestamp":"t","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_send","content":"x"}]},"toolUseResult":{"resumedAgentId":"../x"}}"#;
        assert!(!parse_line(bad).iter().any(|e| matches!(e, SubagentEvent::Resumed { .. })));
        let untimed = r#"{"message":{"content":[{"type":"tool_result","tool_use_id":"toolu_send","content":"x"}]},"toolUseResult":{"resumedAgentId":"a936"}}"#;
        assert!(!parse_line(untimed).iter().any(|e| matches!(e, SubagentEvent::Resumed { .. })));
    }

    #[test]
    fn a_notification_is_read_from_its_header_only() {
        // A resumed agent's notification names no call of its own; one quoted in
        // its summary or result is not the call it reports on.
        let line = r#"{"type":"queue-operation","operation":"enqueue","timestamp":"t","content":"<task-notification>\n<task-id>a91e</task-id>\n<status>completed</status>\n<summary>saw <tool-use-id>toolu_other</tool-use-id></summary>\n<result><task-id>b22b</task-id> <tool-use-id>toolu_third</tool-use-id></result>\n</task-notification>"}"#;
        assert_eq!(
            parse_line(line),
            vec![SubagentEvent::Complete { id: "".into(), agent_id: Some("a91e".into()), finished_at: Some("t".into()) }]
        );
        // Ids and a status found only in the body make no notification.
        let body_only = r#"{"type":"queue-operation","operation":"enqueue","timestamp":"t","content":"<task-notification>\n<summary><task-id>a91e</task-id><status>completed</status></summary>\n</task-notification>"}"#;
        assert_eq!(parse_line(body_only), vec![]);
        let result_only = r#"{"type":"queue-operation","operation":"enqueue","timestamp":"t","content":"<task-notification>\n<result><tool-use-id>toolu_x</tool-use-id><status>completed</status></result>\n</task-notification>"}"#;
        assert_eq!(parse_line(result_only), vec![]);
    }

    #[test]
    fn a_resumed_agent_that_goes_quiet_is_ended_again() {
        let (dir, transcript) = session_with_agent("resumed", "a01a", std::time::Duration::from_secs(3600));
        let events = [
            launched("toolu_bg", "a01a"),
            SubagentEvent::Complete { id: "toolu_bg".into(), agent_id: Some("a01a".into()), finished_at: None },
            SubagentEvent::Resumed { agent_id: "a01a".into(), resumed_at: "2026-10-12T10:01:00.000Z".into() },
        ];
        let ended = stale_background(&transcript, &events, SystemTime::now());
        // Resumed and reported again: nothing is open.
        let mut reported = events.to_vec();
        reported.push(SubagentEvent::Complete { id: "".into(), agent_id: Some("a01a".into()), finished_at: None });
        let closed = stale_background(&transcript, &reported, SystemTime::now());
        // A resume of an agent this transcript never launched opens nothing.
        let stranger = [SubagentEvent::Resumed { agent_id: "a01a".into(), resumed_at: "t".into() }];
        let unknown = stale_background(&transcript, &stranger, SystemTime::now());
        let _ = std::fs::remove_dir_all(&dir);
        assert!(matches!(ended.as_slice(), [SubagentEvent::Complete { id, .. }] if id == "toolu_bg"), "{ended:?}");
        assert_eq!((closed, unknown), (vec![], vec![]));
    }

    #[test]
    fn a_quiet_agent_is_left_running_while_its_session_still_writes() {
        // A sub-agent waiting on one long command writes nothing; the session
        // that launched it still writing is the sign it has not been quit.
        let (dir, transcript) = session_with_agent("live", "a01a", std::time::Duration::from_secs(3600));
        std::fs::write(&transcript, "{}\n").unwrap();
        let live = stale_background(&transcript, &[launched("toolu_bg", "a01a")], SystemTime::now());
        std::fs::File::options().write(true).open(&transcript).unwrap()
            .set_modified(SystemTime::now() - std::time::Duration::from_secs(31 * 60)).unwrap();
        let gone = stale_background(&transcript, &[launched("toolu_bg", "a01a")], SystemTime::now());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(live, vec![]);
        assert_eq!(gone.len(), 1, "{gone:?}");
    }

    #[test]
    fn the_last_timestamp_is_found_behind_a_very_long_last_line() {
        let dir = std::env::temp_dir().join(format!("ade_fleet_longline_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("agent.jsonl");
        let big = "x".repeat(400 * 1024);
        // The last line has the time; then one where only an earlier line has it.
        std::fs::write(&file, format!("{{\"timestamp\":\"early\"}}\n{{\"timestamp\":\"late\",\"text\":\"{big}\"}}\n")).unwrap();
        let on_last = last_timestamp(&file);
        std::fs::write(&file, format!("{{\"timestamp\":\"early\"}}\n{{\"text\":\"{big}\"}}\n")).unwrap();
        let on_earlier = last_timestamp(&file);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(on_last.as_deref(), Some("late"));
        assert_eq!(on_earlier.as_deref(), Some("early"));
    }

    #[test]
    fn parses_legacy_task_spawn() {
        let line = r#"{"timestamp":"2026-08-07T05:29:32.936Z","message":{"content":[
          {"type":"tool_use","id":"toolu_2","name":"Task",
           "input":{"description":"Old","subagent_type":"Explore"}}
        ]}}"#;
        assert_eq!(
            parse_line(line),
            vec![SubagentEvent::Spawn {
                id: "toolu_2".into(),
                agent_type: "Explore".into(),
                description: "Old".into(),
                model: None,
                started_at: Some("2026-08-07T05:29:32.936Z".into()),
            }]
        );
    }

    #[test]
    fn spawn_without_timestamp_yields_none() {
        let line = r#"{"message":{"content":[
          {"type":"tool_use","id":"toolu_3","name":"Agent",
           "input":{"description":"d","subagent_type":"t"}}
        ]}}"#;
        assert_eq!(
            parse_line(line),
            vec![SubagentEvent::Spawn {
                id: "toolu_3".into(),
                agent_type: "t".into(),
                description: "d".into(),
                model: None,
                started_at: None,
            }]
        );
    }

    #[test]
    fn parses_tool_result_complete() {
        let line = r#"{"timestamp":"2026-08-07T05:31:00.000Z","message":{"role":"user","content":[
          {"type":"tool_result","tool_use_id":"toolu_1","content":"done"}
        ]}}"#;
        assert_eq!(
            parse_line(line),
            vec![SubagentEvent::Complete {
                id: "toolu_1".into(),
                agent_id: None,
                finished_at: Some("2026-08-07T05:31:00.000Z".into()),
            }]
        );
    }

    #[test]
    fn ignores_unrelated_tool_use() {
        let line = r#"{"message":{"content":[
          {"type":"tool_use","id":"x","name":"Bash","input":{"command":"ls"}}
        ]}}"#;
        assert_eq!(parse_line(line), Vec::<SubagentEvent>::new());
    }

    #[test]
    fn ignores_malformed_line() {
        assert_eq!(parse_line("{not json"), Vec::<SubagentEvent>::new());
        assert_eq!(parse_line(""), Vec::<SubagentEvent>::new());
    }

    #[test]
    fn recent_transcripts_returns_oldest_first_capped() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("fleet-rt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // Create four .jsonl files plus one non-transcript, each newer than the last.
        for name in ["a.jsonl", "b.jsonl", "c.jsonl", "d.jsonl", "notes.txt"] {
            let mut f = std::fs::File::create(dir.join(name)).unwrap();
            writeln!(f, "{{}}").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }

        let got = recent_transcripts(&dir, 3);
        let names: Vec<String> = got
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["b.jsonl", "c.jsonl", "d.jsonl"]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Story FV1: the fixture is a sub-agent's own transcript. Every tool call
    /// in it carries a secret somewhere: in the prompt, a file's content, an
    /// edit, an env assignment, a header, a URL, a grep pattern, a tool's output.
    const FV1_TRANSCRIPT: &str = include_str!("fixtures/fv1-subagent/agent-a0fv1.jsonl");
    const FV1_CWD: &str = "/work/proj";

    /// The step each fixture line would show on its own, in order.
    fn fv1_steps() -> Vec<CurrentStep> {
        FV1_TRANSCRIPT.lines().filter_map(|l| last_step_in_line(l, FV1_CWD)).collect()
    }

    fn step(tool: &str, summary: &str) -> CurrentStep {
        CurrentStep { tool: tool.into(), summary: summary.into() }
    }

    #[test]
    fn fv_step_from_watcher_names_the_tool_and_a_short_argument() {
        let long = fv1_steps()[2].summary.clone();
        assert_eq!(
            fv1_steps(),
            vec![
                step("Read", "src/App.tsx"),
                step("Write", ".env"),
                step("Edit", &long),
                step("Bash", "npm test --"),
                step("Bash", "curl -H"),
                step("WebFetch", "docs.example.com"),
                step("Grep", "src"),
                step("mcp__mail__send", ""),
                step("Bash", "cargo test --lib"),
            ]
        );
        // A long path keeps its end, the part that names the file.
        assert!(long.ends_with("/in/total/config.ts"), "{long}");
        assert!(long.starts_with('…'), "{long}");
    }

    #[test]
    fn fv_step_from_watcher_never_carries_a_secret_or_more_than_80_characters() {
        let steps = fv1_steps();
        assert!(!steps.is_empty());
        for s in &steps {
            assert!(s.summary.chars().count() <= SUMMARY_MAX, "{s:?}");
            assert!(!s.summary.contains('\n'), "{s:?}");
            let json = serde_json::to_string(s).unwrap();
            assert!(!json.contains("sk-live"), "a secret leaked: {json}");
            for content in ["const KEY", "PASS 42", "API_KEY", "Authorization", "token="] {
                assert!(!json.contains(content), "{content} leaked: {json}");
            }
        }
    }

    #[test]
    fn fv_step_from_watcher_reports_the_latest_tool_call() {
        let (last, end) = read_steps(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/fixtures/fv1-subagent/agent-a0fv1.jsonl"),
            0,
            FV1_CWD,
        );
        assert_eq!(last, Some(step("Bash", "cargo test --lib")));
        assert_eq!(end, FV1_TRANSCRIPT.len() as u64);
        // From the end, nothing new: no step is sent again.
        let (again, _) = read_steps(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/fixtures/fv1-subagent/agent-a0fv1.jsonl"),
            end,
            FV1_CWD,
        );
        assert_eq!(again, None);
    }

    #[test]
    fn fv_step_from_watcher_ties_the_step_to_the_call_that_spawned_it() {
        let dir = std::env::temp_dir().join(format!("ade_fv1_step_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let subagents = dir.join("sess").join("subagents");
        std::fs::create_dir_all(&subagents).unwrap();
        let file = subagents.join("agent-a0fv1.jsonl");
        std::fs::write(&file, FV1_TRANSCRIPT).unwrap();
        std::fs::write(
            subagents.join("agent-a0fv1.meta.json"),
            include_str!("fixtures/fv1-subagent/agent-a0fv1.meta.json"),
        )
        .unwrap();
        // A file the session writes that is not a sub-agent transcript.
        let other = dir.join("sess").join("tool-results").join("x.jsonl");

        let ev = step_event(&file, step("Bash", "cargo test --lib"));
        let tail = last_step(&file, FV1_CWD);
        let no_meta = {
            std::fs::remove_file(subagents.join("agent-a0fv1.meta.json")).unwrap();
            step_event(&file, step("Read", "x"))
        };
        let _ = std::fs::remove_dir_all(&dir);

        assert!(is_subagent_transcript(&file));
        assert!(!is_subagent_transcript(&other));
        assert!(!is_subagent_transcript(&dir.join("sess.jsonl")));
        assert_eq!(
            ev,
            Some(SubagentEvent::Step {
                id: "toolu_fv1spawn".into(),
                agent_id: Some("a0fv1".into()),
                step: step("Bash", "cargo test --lib"),
            })
        );
        assert_eq!(tail, Some(step("Bash", "cargo test --lib")));
        // Without its meta file the step is still tied to the agent by its id.
        assert_eq!(
            no_meta,
            Some(SubagentEvent::Step { id: "".into(), agent_id: Some("a0fv1".into()), step: step("Read", "x") })
        );
        // The event's shape on the wire.
        let wire = serde_json::to_value(ev.unwrap()).unwrap();
        assert_eq!(
            wire,
            serde_json::json!({"kind": "Step", "id": "toolu_fv1spawn", "agent_id": "a0fv1",
                               "step": {"tool": "Bash", "summary": "cargo test --lib"}})
        );
    }

    #[test]
    fn fv_step_from_watcher_leaves_the_session_events_unchanged() {
        // The session's own transcript still yields only spawn and completion events.
        for line in FV1_TRANSCRIPT.lines() {
            assert!(!parse_line(line).iter().any(|e| matches!(e, SubagentEvent::Step { .. })));
        }
    }

    #[test]
    fn recent_transcripts_missing_dir_is_empty() {
        let got = recent_transcripts(Path::new("/nonexistent/fleet/dir"), 3);
        assert!(got.is_empty());
    }
}
