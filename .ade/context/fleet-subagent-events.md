# Fleet sub-agent events

What `watch_subagents` (`src-tauri/src/subagent.rs`) sends to the fleet store
(`applyEvent` in `src/stores/fleetStore.ts`), read from Claude Code's transcripts.

| Event | Fields | Written when |
|---|---|---|
| `Spawn` | `id`, `agent_type`, `description`, `model`, `started_at` | an `Agent` (or older `Task`) tool call; `id` is the tool-use id |
| `Launched` | `id`, `agent_id` | the tool result of a background sub-agent (`toolUseResult.status` is `async_launched`). It is the launch acknowledgement, not a finish |
| `Complete` | `id`, `agent_id`, `finished_at` | any tool result that is not a background launch acknowledgement (`agent_id` null), whatever the tool; or a `queue-operation` / `enqueue` line whose content begins with `<task-notification>` and carries a `<status>` |
| `Resumed` | `agent_id`, `resumed_at` | a tool result whose `toolUseResult.resumedAgentId` is set: a follow-up was sent to a sub-agent that had already reported, and it runs again. Sent after that tool result's own `Complete`, and only when the line has a timestamp |

- The store keeps only what matches a sub-agent it has a `Spawn` for. Tool results of other tools, and notifications for background shell commands, Skill calls and sub-agents launched by other sub-agents, match no record and are ignored.
- A notification's `id` is the tool-use id it names, empty when it names none; `agent_id` is its `<task-id>`, null when that is not a plain id (letters, digits, `-`, `_`). After a follow-up message a sub-agent reports again, naming the follow-up call or no call, so the store matches a record by `id` or by `agent_id`. An end time only moves later.
- A notification's ids and status are read from the part before its `<summary>` and `<result>`, which are free text and may quote the tags of another task.
- `Resumed` clears the end time of the record with that `agent_id` when it is later than that end, so the lane shows running again until the next report. A `Complete` timed before the last resume belongs to an earlier run and is ignored. A follow-up to a sub-agent that is still running (queued for its next tool round) carries no `resumedAgentId` and sends nothing.
- When the watcher for a folder starts (the first fleet view on that folder opens), a background sub-agent that was launched, never reported, and whose own transcript (`<session>/subagents/agent-<agent_id>.jsonl`) has not been written for 30 minutes is completed at that transcript's last timestamp. Without that file, or a timestamp in it, nothing is concluded. Nothing is concluded either while the session's own transcript has been written within those 30 minutes: a sub-agent waiting on one long command writes nothing, and the session still writing is the sign it was not quit. A sub-agent that was resumed and did not report again is treated the same way. The check does not run again while a view on that folder stays open.

## `Step`: a sub-agent's current step (story FV1)

| Event | Fields | Written when |
|---|---|---|
| `Step` | `id`, `agent_id`, `step: { tool, summary }` | a sub-agent's own transcript (`<session>/subagents/agent-<agent_id>.jsonl`) gains a `tool_use` line; one per batch of appended lines, the latest call. On start, the last call of each sub-agent of the replayed sessions, after all `Spawn`s |

- `id` is the spawning call's tool-use id, from the sibling `agent-<agent_id>.meta.json` (`toolUseId`); empty when that file or field is missing. `agent_id` is from the file name. The store matches a record by `id` (non-empty) or by `agent_id`, and ignores a step that matches none.
- `summary` is at most 80 characters (`SUMMARY_MAX`), one line, and never a tool's full input. It is built from one named field per tool only: `file_path` / `notebook_path` (Read, Write, Edit, MultiEdit, NotebookEdit, NotebookRead; relative to the session cwd, a long path keeps its end), `path` (Grep, Glob, LS), `command` (Bash: first line, leading `NAME=value` words dropped, at most 3 plain words, stopping at the first word that is not plain or looks like a key), `url` (WebFetch: host only), `subagent_type` (Agent, Task), `skill` (Skill). Any other tool (MCP and the rest) has an empty summary. Patterns, queries, contents, edits, prompts and tool output are never read.
- The watcher is recursive on the project folder so it sees the `subagents/` folders.

The step stays on this machine: it goes only to the app's own webview over the watcher's Channel, is held in memory, and is never persisted, synced or sent to the relay or mobile. Giving it any such path needs its own story and a high-risk review of the redaction.
