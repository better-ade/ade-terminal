# Session ledger: the files an agent session edited (story CT9)

Story: `_bmad-output/initiative-light-db-source/CT9-trail-shows-this-sessions-edits.md`. Backend
`src-tauri/src/session_ledger.rs`; frontend `watchSessionLedger` in `src/lib/codeTrail.ts`, used by the docked trail
(`CodeTrailTab`, `.ade/context/code-trail.md`).

## Commands

| Command | Args (JS) | Returns |
|---|---|---|
| `session_ledger_watch` | `{ tabId, ptyIds: number[], onEvent: Channel<SessionLedger> }` | the watch id (`number`). `Err("Too many panes")` over 64 pty ids; `Err("This Code trail is not open")` unless `trail_open` ran for `tabId` |
| `session_ledger_unwatch` | `{ id }` | nothing; stops that watch (unknown id: no-op) |

`onEvent` gets the ledger at once, then each time it changes. The watch also ends when the tab's trail closes
(`trail_close`) or the channel is gone.

```ts
interface SessionLedger { sessions: number; repos: LedgerRepo[]; outside: number; error?: string } // error: frontend only
interface LedgerRepo { root: string; name: string; branch: string; files: LedgerFile[] } // Repo + files
interface LedgerFile { path: string; first: string | null; last: string | null } // repo-relative; transcript timestamps
```

- `sessions`: Claude Code sessions seen in the panes (0 = none known: Agent status off or no prompt yet; the trail
  then shows the folder view and the Agent status toggle).
- `repos`: sorted by root, files by path. `outside`: edited files in no repository the trail may read (in home, in a
  `~/.claude*` folder, in no git repository, or not a plain absolute path); counted, never listed.
- When `session_ledger_watch` fails, the frontend helper sends `{ sessions: 0, repos: [], outside: 0, error }`: the
  trail shows the folder view with "Can't list this session's edits: <error>" (not the Agent status line).
- One watch per tab: a new `session_ledger_watch` for a tab stops that tab's earlier watch, so a late one can't
  overwrite its roots or sessions. A pane change starts a new watch; the panel keeps the last ledger until it answers.

## What is read

- Sessions: Agent status (`AgentStatus::pane_sessions(pty)`: the live `(session_id, cwd)` of each pane; read-only).
  A tab remembers every session it has seen (`SessionLedgers.seen`, per tab id), so a session that ends, a panel
  remount or Agent status turned off keeps the list. Closed tabs' entries are dropped lazily, when any tab next starts
  a watch.
- Transcript: `<base>/projects/<encode_project_dir(cwd)>/<session_id>.jsonl`, else any `<base>/projects/*/<id>.jsonl`
  (sorted). Bases in order: `$CLAUDE_CONFIG_DIR` (absolute only), `~/.claude`, `~/.claude-*` (sorted); the first hit
  wins. The id must pass `subagent::is_agent_id`. Regular files only (no symlinks). Not found: looked for again on each
  of the next 10 polls, then every 5th poll.
- Sub-agents: `<session>/subagents/agent-<id>.jsonl` (`subagent::subagent_transcripts`), added as they appear.
- From each line, only: top-level `type == "assistant"`, `timestamp`, and `message.content[]` blocks of type
  `tool_use` with `name` in Edit, Write, MultiEdit, NotebookEdit: `input.file_path`, else `input.notebook_path`.
  Never edit text, prompts, tool results or file contents. A path over 4096 bytes, relative, or with `.`/`..`/NUL is
  dropped. Lines are read incrementally from a cursor; a partial last line waits; a shrunk file is re-read; a broken
  line is skipped. No network; nothing is logged.
- A failed or denied edit still in the transcript counts as an edit.
- Not in the ledger: edits made through the shell, `Bash`, a formatter, git or an MCP tool. They show only under
  "Other changes in these repos (n)".

## Roots

For each edited file, the nearest existing folder passes `code_trail::check_added(dir, home, false)` (inside a git
repository, not home or `~/.claude*`; not required to be the top level), and the canonical top level of its repository
is registered for the tab with `TrailRegistry::set_ledger(tabId, roots)` before the ledger is sent,
so `trail_read`, `trail_files` and `trail_diff_marks` accept it. `set_ledger` replaces the tab's ledger roots; it is
kept across `trail_open` and dropped by `trail_close`.

## Timing

The watch polls every 1 s (not the file watcher): an edit to a transcript already found shows within about 2 s. A
new session's transcript is found within 1 s of appearing for its first 10 polls, within about 5 s after that.
A folder that becomes a git repository later is found on the next poll (only found repositories are cached).
