/**
 * `npm run perf:check` (story LW1): builds the frontend with ADE_PERF=1 into
 * dist-perf/ and fails when the startup JS is over docs/perf-budget.json, or a
 * library that must stay lazy is in the startup graph.
 *
 *   npm run perf:check                     build, then check
 *   npm run perf:check -- --dist DIR       check an existing ADE_PERF build
 *   npm run perf:check -- --budget FILE    another budget file
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkStartup, type Budget } from "./startupJs";

const ROOT = resolve(__dirname, "../..");
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

let dist = arg("--dist");
const budgetFile = arg("--budget") ?? resolve(ROOT, "docs/perf-budget.json");

if (!dist) {
  dist = resolve(ROOT, "dist-perf");
  const build = spawnSync("npx", ["vite", "build", "--outDir", dist, "--emptyOutDir", "--logLevel", "warn"], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ADE_PERF: "1", NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--max-old-space-size=6144" },
  });
  if (build.status !== 0) {
    console.error("perf:check: the build failed");
    process.exit(1);
  }
}

const budget = JSON.parse(readFileSync(budgetFile, "utf8")) as Budget;
const result = checkStartup(resolve(dist), budget);
for (const f of [...result.files].sort((a, b) => b.bytes - a.bytes)) console.log(`  ${String(f.bytes).padStart(9)}  ${f.file}`);
console.log(`startup JS: ${result.bytes} bytes (budget ${result.budget})`);
for (const p of result.problems) console.error(`perf:check: ${p}`);
process.exit(result.ok ? 0 : 1);
