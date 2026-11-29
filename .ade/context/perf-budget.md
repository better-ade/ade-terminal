# Perf budget: `docs/perf-budget.json`

The weight later stories (SV1, SV2, DB1, DB2) must stay inside. Story LW1.

- **File:** `docs/perf-budget.json`. Four numbers, each `{ measured, budget, how }`, budget = measured × 1.1
  rounded up: `startupJsBytes`, `installerBytes` (macOS aarch64 `.dmg`), `coldStartMs`, `idleMemoryMB`.
- **Gated:** only `startupJsBytes`, by `npm run perf:check` (verification command and CI `frontend` job). It also
  fails when a library in `mustBeLazy` (Monaco, mermaid, pdf.js, mammoth) is in the startup graph.
- **Startup JS** = the entry chunk, the chunks named in `bootChunks` (`App`: `main.tsx` loads it at once), and their
  static imports; minified bytes on disk; dynamic imports not counted. Counted by `scripts/perf/startupJs.ts` from a
  build made with `ADE_PERF=1` (writes `.vite/manifest.json` and `.vite/modules.json`; the shipped build writes neither).
- **By hand:** `scripts/perf/installer-size.sh`, `cold-start.sh`, `idle-memory.sh` (a throw-away HOME, zsh), recorded
  in the PR. `scripts/perf/unused-deps.mjs` lists dependencies nothing imports.
- **A new feature** loads lazily (`lazy()` / `import()`), not from `App`'s static graph. Raising a budget is an owner
  decision, recorded in the story that needs it.
