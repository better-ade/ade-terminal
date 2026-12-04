# Session ledger: the files an agent session edited (story CT9)

Story: `_bmad-output/initiative-light-db-source/CT9-trail-shows-this-sessions-edits.md`. Backend
`src-tauri/src/session_ledger.rs`; frontend `watchSessionLedger` in `src/lib/codeTrail.ts`, used by the docked trail
(`CodeTrailTab`, `.ade/context/code-trail.md`) and the Changes panel (story CV7, `useTabLedgers`, one watch per terminal
tab; `.ade/context/changes-panel.md`).

## Commands

| Command | Args (JS) | Returns |
|---|---|---|
| `session_ledger_watch` | `{ tabId, ptyIds: number[], onEvent: Channel<SessionLedger> }` | the watch id (`number`). `Err("Too many panes")` over 64 pty ids; `Err("This Code trail is not open")` unless `trail_open` ran for `tabId` |
| `session_ledger_unwatch` | `{ id }` | nothing; stops that watch (unknown id: no-op) |

`onEvent` gets the ledger at once, then each time it changes. The watch also ends when the tab's trail closes
(`trail_close`), when its webview loads a page (`SessionLedgers::page_loaded`, hooked in `lib.rs` `on_page_load`,
event Started: a reload sends no unwatch, and Tauri's channel send does not fail on a reload), or when the channel
is gone.

```ts
interface SessionLedger { sessions: number; repos: LedgerRepo[]; outside: number; error?: string } // error: frontend only
interface LedgerRepo { root: string; name: string; branch: string; files: LedgerFile[] } // Repo + files
interface LedgerFile { path: string; first: string | null; last: string | null } // repo-relative; transcript timestamps
```

- `sessions`: Claude Code sessions the tab's panes follow (0 = none known: Agent status off or no prompt yet; the trail
  then shows the folder view and the Agent status toggle).
- `repos`: sorted by root, files by path. `outside`: edited files in no repository the trail may read (in home, in a
  `~/.claude*` folder, in no git repository, or not a plain absolute path); counted, never listed.
- When `session_ledger_watch` fails, the frontend helper sends `{ sessions: 0, repos: [], outside: 0, error }`: the
  trail shows the folder view with "Can't list this session's edits: <error>" (not the Agent status line).
- One watch per tab: a new `session_ledger_watch` for a tab stops that tab's earlier watch, so a late one can't
  overwrite its roots or sessions: a watch registers its roots and records its sessions only through
  `SessionLedgers::publish`, which checks the stop flag under the lock that sets it. A pane change starts a new watch;
  the panel keeps the last ledger until it answers.

## What is read

- Sessions: Agent status (`AgentStatus::pane_sessions(pty)`: the live `(session_id, cwd)` of each pane;
  `AgentStatus::session_ptys(id)`: the panes where a session is live; read-only). A tab follows only its panes'
  **current** sessions (and their sub-agents): a pane with a live session follows that session only, dropping the ones
  it had before; a pane with none keeps its last sessions (an ended session, Agent status turned off), unless a pane
  outside the tab now runs that session (resumed or continued there), when it is dropped. A dropped session's ledger
  is forgotten. At most 32 sessions per tab. The last sessions are kept per tab and pane (`SessionLedgers.seen`,
  `Panes`) for a remount; a new watch takes only the panes it was given. Closed tabs' entries are dropped lazily, when
  any tab next starts a watch.
- Transcript: `<base>/projects/<encode_project_dir(cwd)>/<session_id>.jsonl`, else any `<base>/projects/*/<id>.jsonl`
  (sorted). Bases in order: `$CLAUDE_CONFIG_DIR` (absolute only; read from ADE's environment, not the pane's), `~/.claude`,
  `~/.claude-*` (sorted); the first hit wins. The id must pass `subagent::is_agent_id`. Regular files only. Symbolic
  links are not followed: a `~/.claude-*` link is not a base, and a `projects` or project folder that is a link is
  skipped; `$CLAUDE_CONFIG_DIR` and `~/.claude` themselves are taken as given (a linked `~/.claude` is common). Not
  found: looked for on each of the first 10 polls, then at polls 15, 25, 45, 85, then every 60th (`retry_due`).
- Sub-agents: `<session>/subagents/agent-<id>.jsonl` (`subagent::subagent_transcripts`), added as they appear.
- From each line, only: top-level `type == "assistant"`, `timestamp`, and `message.content[]` blocks of type
  `tool_use` with `name` in Edit, Write, MultiEdit, NotebookEdit: `id`, `input.file_path`, else `input.notebook_path`;
  and top-level `type == "user"`, `message.content[]` blocks of type `tool_result`: `tool_use_id`, `is_error`.
  Never edit text, prompts, tool result text or file contents. A path over 4096 bytes, relative, or with `.`/`..`/NUL is
  dropped; so is a call id over 256 bytes. Lines are read incrementally from a cursor; a partial last line waits; a
  shrunk file is re-read; a broken line is skipped; a line over 16 MiB (`LINE_MAX`) is skipped without being held.
  No network; nothing is logged.
- **Only a successful edit counts**: an edit call is held (at most 4096, oldest dropped first) until a `tool_result`
  with its id arrives; it counts when `is_error` is absent or false. A denied or failed edit (`is_error: true`), or
  one with no result yet, never counts, so it never makes a repository readable. (This reverses the first CT9 build,
  after the adversarial review.)
- Not in the ledger: edits made through the shell, `Bash`, a formatter, git or an MCP tool. They show only under
  "Other changes in these repos (n)".

## Roots

For each edited file, the nearest existing folder passes `code_trail::check_added(dir, home, false)` (inside a git
repository, not home or `~/.claude*`; not required to be the top level), and the canonical top level of its repository
is registered for the tab, with the ledger's files there (`LedgerRoots`: root -> repo-relative paths), by
`TrailRegistry::set_ledger(tabId, roots)` before the ledger is sent. `set_ledger` replaces the tab's ledger roots; it
is kept across `trail_open` and dropped by `trail_close`.

In a root the tab has **only** through the ledger (not linked, not added), `trail_read` and `trail_diff_marks`
accept only the ledger's files, and only those `git ls-files --cached --others --exclude-standard` lists (tracked, or
untracked and not ignored: so never an ignored `.env`; git failing refuses); `trail_files` returns those files,
uncached. So the trail lists no "Other changes" for such a root
(`RepoSections` `othersFrom`: linked and added roots only). A root the trail also has as linked or added keeps its
full access.

## Timing

The watch polls every 1 s (not the file watcher): an edit to a transcript already found shows within about 2 s. A
new session's transcript is found within 1 s of appearing for its first 10 polls, within about 5 s after that.
The edits are grouped again every 5th poll (`REGROUP_EVERY`) even with no new edit, so a folder that becomes a git
repository, or a branch change, shows within about 5 s (only found repositories are cached).
