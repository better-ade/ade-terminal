---
type: story
title: "FS3: the sub-terminal strip marks the lead agent and shows when there is more to scroll"
parent: ""
covers: []
after: [FS2]
assignee: ""
specialist: frontend
risk: medium
hitl: false
---

# FS3: the sub-terminal strip marks the lead agent and shows when there is more to scroll

Status: **Ready** (2026-12-15). Asked for (owner, 2026-12-15, on a picture of the strip): "what happens if there are
more agents that can fit here?" and "let's set the main orchestrator agent with a glowing indicator or a leader
indicator". Risk: **medium** (display only, as FS1 and FS2; no new IPC, process or permission). Verification: the
command in `docs/architecture.md`.

Defaults the coordinator applied (the owner can change them):
- The lead is the tab's own terminal (the pinned top entry), the one the orchestrator runs in and opens the others
  from. It is marked only while an agent runs there; a plain shell on top is not a lead.
- Both a glow and a leader mark, because the strip's rule is "shape, not only colour": a steady amber glow behind
  the mascot, plus a small crown in the entry's top-left corner (that corner is free on the own entry: the typed
  marks are only on sub-terminals). Amber, not the accent, so it never reads as the working ring.
- The glow is steady, never animated, with or without reduced motion. The working ring still turns over it.

## Today
The tab's own terminal is pinned above the divider and looks like every other entry: nothing says it is the one that
leads. Below the divider the entries scroll with no scrollbar (FS1), so with more than fit (about 20 at a full window),
nothing shows that there are more above or below.

## Change
1. The own entry, when its view has an agent (`viewAgentState` is not null), carries `data-lead`, an amber glow behind
   the mascot and a crown mark (`role="img"`, `aria-label="lead agent"`) in its top-left corner. Its accessible label
   and tooltip say "lead agent". A sub-terminal never carries them.
2. The scroller sets `data-more-above` and `data-more-below` from its scroll position, on scroll, on resize and when
   entries are added or removed. The stylesheet fades the edge that hides entries (24 px), and both edges when both do.
3. When everything fits, neither flag is set and nothing fades.

## Acceptance criteria (vitest)
1. `fs3_lead_marked_when_own_has_agent` (`SubTerminalStrip.test.tsx`): the own entry with an agent has `data-lead`,
   the crown mark labelled "lead agent", and "lead agent" in its accessible label and tooltip.
2. `fs3_no_lead_without_agent`: the own entry with no agent has none of them; no sub-terminal ever has them, with or
   without an agent.
3. `fs3_lead_glow_is_steady`: the stylesheet gives the lead's glow no animation, uses a colour other than the accent,
   and keeps the working ring's rule, so a working lead shows both.
4. `fs3_more_below_and_above` (`SubTerminalStrip.vertical.test.tsx`): with the scroller's sizes stubbed, at the top
   only `data-more-below` is set, in the middle both, at the bottom only `data-more-above`; a scroll event updates them.
5. `fs3_nothing_fades_when_it_fits`: when the entries fit, neither flag is set; adding entries until they overflow
   sets `data-more-below`, without a scroll.
6. `fs3_fade_rules`: the stylesheet masks the bottom edge for `data-more-below`, the top for `data-more-above`, and
   both for both.
7. FS1's and FS2's tests stay green.

## Context store
`.ade/context/terminal-open.md`: the lead mark (which entry, when) and the scroller's two flags.

## Not in this story
- Marking a lead anywhere else (the top tab bar, Fleet cards, the phone remote).
- Detecting an orchestrator by what runs in it: the lead is the tab's own terminal.
- A visible scrollbar or a count of hidden entries.
