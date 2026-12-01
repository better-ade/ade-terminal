# BUG: "aN;NaNm" appears in Claude Code's input box

Status: **Reported** (owner, 2026-12-01: screenshot, "this happens from time to time"). Not yet reproduced.
Risk: **medium** (terminal input path). Verification: the command in `docs/architecture.md`, "In force".

## What happens
Now and then the text `aN;NaNm` appears in Claude Code's prompt (`❯ aN;NaNm`) without anyone typing it.

## Likely cause (traced, not reproduced)
- It is the tail of an xterm.js **SGR mouse release report**, `ESC[<0;NaN;NaNm`. xterm 6.0.0 builds
  `` `[<${button};${col};${row}${m|M}` `` (`node_modules/@xterm/xterm/lib/xterm.js`, the `SGR` encoder).
- xterm's `getCoordsRelativeToElement` subtracts `parseInt(getComputedStyle(el).getPropertyValue("padding-left"))`
  (and `padding-top`). When the terminal element is hidden (`display: none`) or detached, that is `parseInt("")`,
  which is `NaN`, so col and row become `NaN`. The clamps (`Math.min`/`Math.max`) keep `NaN`.
- ADE forwards everything from `term.onData` to the PTY (`src/hooks/useTerminal.ts:444-446`). Claude Code has mouse
  tracking on, so its input parser gets a malformed report, consumes `ESC[<0;N`, and leaves `aN;NaNm` as typed text.
- The suspected trigger: a mouse press in a terminal, then the release after that terminal is hidden or moved (tab or
  pane switch, a panel or popup opening over it, a tab moved to a detached window).

## Reproduce (to confirm first)
1. Run `claude` in a tab. Press the mouse in the terminal, switch tab with the keyboard (or open a panel), then
   release. Check the input.
2. Add a temporary `console.debug` in the `onData` handler for data matching `/NaN/` to catch it in the wild.

## Fix (after reproducing)
- In `wireInput`'s `onData`, drop any mouse report (`ESC[<` or `ESC[M`) that contains `NaN` before writing it to the
  PTY. Keep everything else unchanged. A malformed report is never valid input.
- Report it upstream to xterm.js with the repro.

## Acceptance criteria (each named by its test)
1. **nan_report_dropped** (vitest): `onData("\x1b[<0;NaN;NaNm")` writes nothing to the PTY.
2. **valid_reports_pass** (vitest): `\x1b[<0;10;5m`, `\x1b[<0;10;5M`, a key and a bracketed paste still reach the PTY
   unchanged.
3. **held_input_unchanged** (vitest): the existing `inputHeld` behaviour is the same.
