# FV1: a bigger Fleet panel, with more per agent

Status: **Approved** (owner, 2026-11-30: "the agent view of the terminal can be improve or enlarged"; chose the Fleet
panel and all four: larger by default, resizable, a full-screen toggle, more detail).
Risk: **medium** (UI, plus one read-only field from the sub-agent watcher). Verification: the command in
`docs/architecture.md`, "In force".

## Today
The Fleet panel is a 560px pop-up, at most 70% of the window high. Its timeline shows the last 15 minutes. Each lane
shows a label, a description, the model, the status and a cost. You can't resize it, and the only bigger view is
"↗", which moves the panel into a tab.

## The change
- It opens larger: 80% of the window wide and high, capped at 1200 x 900px and at least 560px wide.
- You can resize it by dragging its edges and its corner. The size is remembered, per window, with the other UI
  settings.
- A full-screen toggle (a button and `F`, both while the panel is open) makes it fill the window and back. Esc first
  leaves full screen, then closes the panel.
- Each lane shows more: the role (where it's known), the model, the elapsed time, the tokens and cost, and the **current
  step**, meaning the sub-agent's latest tool call (for example `Read src/App.tsx` or `Bash npm test`), cut to one
  line. The step comes from a new read-only field in `subagent.rs`'s events: the last `tool_use` in that sub-agent's
  transcript, with the tool's name and a short argument summary, never the arguments' full text.
- The timeline's range follows the panel's width: 15 minutes at the old size, up to 60 minutes when the panel is wide
  or full screen.

## Acceptance criteria (each named by its test)
1. **fv_larger_default**: with no saved size, the panel opens at 80% of the window, within the caps (vitest).
2. **fv_resizable**: dragging an edge or the corner resizes it within the minimum and the window; the size survives a
   close and reopen and an app restart (vitest; saved under the local `ade-fleet-panel` key, not the synced settings store, since a size belongs to one screen: .ade/context/fleet-panel.md).
3. **fv_full_screen**: the button and `F` toggle full screen. Esc leaves full screen before it closes the panel.
   Focus stays trapped in the dialog (vitest).
4. **fv_lane_detail**: a lane shows its role, model, elapsed time, tokens and cost, and its current step. A lane with
   no step yet shows none, not a placeholder error (vitest).
5. **fv_step_from_watcher**: the watcher emits a sub-agent's latest tool call as `{tool, summary}`, where the summary
   is at most 80 characters and never holds a file's content or a full command's output (Rust test over a transcript
   fixture).
6. **fv_range_follows_width**: the timeline's range grows with the panel's width, from 15 to 60 minutes (vitest).
7. **fv_budget**: the startup JS stays within LW1's budget; the panel stays lazy-loaded (`npm run perf:check`).

## Out of scope
- The Fleet *tab* ("↗") and the sub-terminal strip.
- Showing an agent's full transcript or output.
