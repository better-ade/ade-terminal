---
title: 'LW1: a measured speed pass'
type: 'chore'
ticket: 'LW1-speed-pass'
created: '2026-11-30'
status: 'in-progress'
baseline_revision: '3c2aa0b68e0697cac71b6a9311fca6d313937a01'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The terminal loads more JavaScript at start than the first terminal needs, the release binary is built
with the default profile, and nothing stops a later feature from making the app heavy again.

**Approach:** Measure startup JS, installer size, cold start and idle memory; cut what costs the most (keeping a cut
only if its number moves); record the after numbers plus 10% headroom in `docs/perf-budget.json`; gate startup JS with
`npm run perf:check` in the verification command and CI. The owner approved the story (2026-11-29), which is this plan.

## Boundaries & Constraints

**Always:** the terminal keeps working (existing terminal, tab and viewer tests green); only startup JS is gated;
installer size, cold start and memory are measured by hand with scripts in `scripts/perf/`; numbers that cannot be
measured here are said so, never invented.

**Never:** remove a panel or feature; change terminal behaviour beyond deferring a load; add a dependency for the
check; gate machine-dependent numbers in CI.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Under budget | build manifest whose eager graph is within `startupJsBytes` | `perf:check` exits 0, prints the bytes | none |
| Over budget | fixture manifest whose eager graph exceeds the budget | `perf:check` exits non-zero, names bytes and budget | message, exit 1 |
| Heavy in eager graph | fixture where an eager chunk holds monaco/mermaid/pdfjs/mammoth | fails, names the library | message, exit 1 |
| No build | no `dist/.vite/manifest.json` | `perf:check` builds first | build failure fails the check |

</frozen-after-approval>

## Code Map

- `src/App.tsx` -- statically imports `components/Scratchpad` (31 KB minified plus its helpers) into the eager graph; every other panel is already `lazy()`.
- `src/hooks/useTerminal.ts` `openTerminal()` -- loads `@xterm/addon-image` (55 KB, sixel wasm inline) synchronously; search (31 KB) and serialize (16 KB) are read synchronously elsewhere (`getSearchAddon`, `serializeTerminalBuffer`) and stay.
- `src/main.tsx` -- entry; `lazy(() => import("./App"))` loads at once, so "startup JS" = entry closure + `App` chunk closure.
- `src/components/editor/monacoSetup.ts` -- Monaco workers are `?worker` constructors, created on demand already; mermaid/pdfjs/mammoth are already lazy (manifest confirms).
- `smol-toml` -- no importer left after ST1 slice 1.
- `src-tauri/Cargo.toml` -- no `[profile.release]` yet.
- `vitest.config.ts` -- includes `scripts/**/*.test.ts`.
- `.github/workflows/ci.yml` job `frontend` -- builds with `npx vite build`; add the perf check after it.
- `docs/architecture.md` "In force" -- add the `npm run perf:check` line.

## Tasks & Acceptance

**Execution:**
- [ ] `scripts/perf/startupJs.ts` -- pure functions: eager graph from a manifest (entries + the chunk the entry loads at once), byte total, heavy-library scan via chunk module names -- shared by check and tests.
- [ ] `scripts/perf/check.ts` + `package.json` `perf:check` -- build with manifest, compare to `docs/perf-budget.json`, exit 1 when over or heavy.
- [ ] `scripts/perf/{installer-size,cold-start,idle-memory,unused-deps}.sh|mjs` -- by-hand measurements.
- [ ] `scripts/perf/__tests__` / `scripts/lw*.test.ts` -- lw_budget_file, lw_startup_js (over-limit fixture), lw_lazy_heavy, lw_release_profile.
- [ ] `src/App.tsx` -- Scratchpad via `lazy()` in its own Suspense.
- [ ] `src/hooks/useTerminal.ts` -- image addon via dynamic import after open.
- [ ] `src-tauri/Cargo.toml` -- `[profile.release]` with the chosen settings.
- [ ] `docs/perf-budget.json`, `.ade/context/perf-budget.md`, `docs/architecture.md`, `.github/workflows/ci.yml`.

**Acceptance Criteria:**
- Given the story's five ACs, when `npm test` runs, then each named test passes; lw_still_terminal = the existing suite green.

## Implementation Notes

The builder implements directly (it is itself the delegated builder; measuring and cutting are one loop).

## Plan Change Log

## Review Triage Log

## Verification

**Commands:**
- the "In force" lines of `docs/architecture.md` plus `npm run perf:check` -- expected: each exits 0
