# LW1: a measured speed pass

Status: **Approved** (owner, 2026-11-29: "make it light weight"; chose "Finish ST1 + speed").
Risk: **medium**. Depends on ST1 slices 2 and 3. Verification: the command in `docs/architecture.md`, "In force",
plus the line this story adds (`npm run perf:check`).

## The idea
Measure first, then cut what costs the most, and keep it cut: a budget file the build checks, so a later feature
cannot quietly make the app heavy again.

## What is measured (before and after, recorded in the PR)
- **Installer size**: the macOS `.dmg` and the Linux `.AppImage` from `npm run tauri build`.
- **Startup JS**: the bytes of JavaScript the window loads before the first terminal is usable (the entry chunk and
  what it imports eagerly), from the Vite build's manifest.
- **Cold start**: launch to the first shell prompt drawn, median of 5 (a script using the app's existing
  `terminal_open` e2e timing).
- **Idle memory**: the app's resident memory with one tab open, after 30 s.

## The likely cuts (each kept only if the numbers move)
- Lazy-load what the first terminal does not need: Monaco, mermaid, pdfjs, mammoth, the fleet view, the browser tab,
  the contracts and tokens panels (some are lazy already; the manifest says which are not).
- Load mermaid's and Monaco's language workers on demand, not at start.
- Drop the dependencies ST1 left unused (a script lists imports with no user).
- Release profile: `lto`, `codegen-units = 1`, `strip`, `opt-level = "s"` where it does not slow the terminal.

## Acceptance criteria (each named by its test)
1. **lw_budget_file**: `docs/perf-budget.json` holds the four numbers measured after the cuts, each with 10% headroom.
2. **lw_startup_js**: `npm run perf:check` fails when the eager startup JS exceeds the budget (a vitest over the build
   manifest; a fixture over the limit fails it).
3. **lw_lazy_heavy**: Monaco, mermaid, pdfjs and mammoth are not in the entry chunk's eager graph (the same check).
4. **lw_release_profile**: `src-tauri/Cargo.toml`'s release profile has the chosen settings (a script test).
5. **lw_still_terminal**: the existing terminal, tab and viewer tests stay green.

Installer size, cold start and memory are measured by hand (scripts in `scripts/perf/`) and recorded in the PR;
only startup JS is gated in CI, since the others vary by machine.
