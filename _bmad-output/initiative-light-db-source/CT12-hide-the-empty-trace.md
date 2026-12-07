# CT12: hide the Trace pane while nothing is traced

Status: **Approved** (owner, 2026-12-08: "can we hide this", with a screenshot of the docked Code trail panel: the
empty Trace section, "⌥⇧H on a name, or right-click Trace, shows its definition and what uses it.", taking the
bottom of the panel under the empty file view). Rules marked *(default)* are the coordinator's; the owner can change
them.
Risk: **low** (front end only, no IPC, no permission). Verification: the command in `docs/architecture.md`, "In force".
Depends on: CT4 (the Trace column), CT11 (built on its branch).

## Why
The Trace column (`src/components/codetrail/TraceColumn.tsx`) is always there. With nothing traced it shows only a
hint, yet it takes 300 px side by side and up to 40% of the height when the docked panel stacks it
(`CodeTrail.css`, the `ct-panel` container query). That is the file view's space.

## The idea
- **Nothing traced:** no Trace header, no hint, no "In other repositories". The column holds the Trail alone when the
  Trail has steps, and is not rendered at all when it has none, so the file view takes the space.
- **A name traced** (⌥⇧H, the context menu's Trace, a ⌘-click jump that found a definition): the column is as today,
  header, collapse button, pane, "In other repositories", then the Trail.
- Closing the trace (the pane's ×) goes back to "nothing traced".
- The hint text goes *(default)*: the context menu's Trace stays the way to find it.
- Unchanged: the column's width and its key `ade-codetrail-trace-width`, collapse and show (a collapsed column stays
  collapsed when a new name is traced, as today), the Trail itself, the popped-out dialog (no Trace).

## Acceptance criteria
Tests in `src/components/codetrail/__tests__/CodeTrailTraceEmpty.test.tsx` unless named otherwise.
1. **ct12_empty_hidden**: a tab with nothing traced and no trail steps renders no `complementary` "Trace column" and
   no hint text, in the tab and in the docked panel.
2. **ct12_trail_only**: nothing traced, one file opened (a trail step): the column shows the Trail, with no "Trace"
   title, no hint, no "Collapse Trace column" button, no "In other repositories".
3. **ct12_trace_shows**: ⌥⇧H on a name shows the header, the collapse button and the pane; the pane's × removes them,
   and the Trail stays.
4. **ct12_ct4_kept**: CT4's tests in `CodeTrailTrace.test.tsx` (collapse, resize, other repositories) and
   `CodeTrailLinks.test.tsx` pass; a test that relied on the empty column traces a name first, and nothing else in it
   changes.
5. **ct12_budget**: `npm run perf:check` passes (the column stays in the lazy Code trail chunk).

## Out of scope
Hiding the Trail; a setting to hide Trace for good; remembering collapse across restarts; the empty file view's text;
the Pull requests tab; CT11's divider.

## Contract
`.ade/context/code-trail.md`, "The Trace column (story CT4)": one bullet, the column shows the pane only while a name
is traced, and is absent with nothing traced and no trail steps.
