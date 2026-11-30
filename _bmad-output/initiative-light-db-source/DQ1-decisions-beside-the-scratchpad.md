# DQ1: decisions beside the scratchpad

Status: **Approved** (owner, 2026-11-30: "a view on the right side of the scratch pad on the current decisions need to
be made ... and it'll be removed after"; chose "Who is waiting").
Risk: **medium** (a new panel plus one field on the agent-status stream; no prompt content, no answering).
Verification: the command in `docs/architecture.md`, "In force".

## The idea
When the scratchpad is open, a Decisions list sits on its right. It has one row per prompt an agent is waiting on you
for, in any tab. A row shows the tab's name, the kind of prompt (**question** when the tool is `AskUserQuestion`,
**permission** otherwise) and the tool's name. Clicking a row switches to that tab and focuses the pane.
A row goes away as soon as ADE's agent status removes that prompt. That happens when you answer it, when the
`PostToolUse*` event arrives, or when the session ends. When no prompts are pending, the list isn't shown and the
scratchpad takes the full width.

Only what ADE already has goes into a row: the pane, the `tool_name` and the `agent_id` of each pending prompt (see
`.ade/context/agent-events.md`). The question's text, its options and `tool_input` never leave `ade-hook`, and that
rule doesn't change. A row only shows that a prompt is waiting; it never answers one.

## Acceptance criteria (each named by its test)
1. **dq_stream_names_tools** (Rust): each agent-status update carries the pane's pending prompts as `tool_name` and
   `agent_id` only. A prompt removed by `PostToolUse`, an answering key, `UserPromptSubmit` or `idle_prompt` drops out
   of the next update. No prompt text or input hash is sent.
2. **dq_rows_for_pending**: with the scratchpad open and prompts pending in two tabs, the panel shows one row per
   prompt, with the tab name, the kind and the tool (vitest).
3. **dq_kind**: `AskUserQuestion` is shown as "question" and any other tool as "permission" (vitest).
4. **dq_row_removed**: when an update drops a prompt, its row goes away. When none are left, the panel is not rendered
   and the scratchpad is full width (vitest).
5. **dq_click_focuses**: clicking a row makes its tab active and focuses its pane (vitest).
6. **dq_budget**: the startup JS stays within LW1's budget (`npm run perf:check`). Load the panel lazily or keep it
   small.

## Contract
`.ade/context/agent-events.md` gains the new field on the update's wire format and names its only reader.

## Out of scope
- Showing the question text or options, or answering from the panel (a separate story, high risk).
- Owner decisions that aren't agent prompts; the panel when the scratchpad is closed; the phone and the relay.
