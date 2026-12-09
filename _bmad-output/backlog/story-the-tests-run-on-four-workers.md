---
type: story
title: "TW1: the tests run on four workers"
parent: ""
covers: []
after: []
assignee: ""
risk: low
hitl: false
---

# TW1: the tests run on four workers

Status: **Approved**. On 2026-12-09 the owner chose "both". That meant a one-off 2-worker run for DT1b, plus this
story so that a plain `npm test` stops failing under its own load.

Risk: **low**. It is a test config change, covered by a test, and no app code changes. Review: the verification command
only. Verification: the command in `docs/architecture.md`, unchanged (`npm test` stays `npm test`).

## Why

`npm test` (Vitest 2.1.9, jsdom) starts about one worker per core: 11 on a 12-core Mac. The DT1b gate went red 3 times
out of 3, each time on a different Code Trail test that waits 1 s with `waitFor`. The failures were
`pr1_list_session_repos` twice and `ln_name_ts` once, and the reviewer had already logged several more in the same
files as load flakes. In the third run the 1-minute load was 13 before the suite and 109 after it: the suite makes its
own load. The same file passed when run on its own, and CT21 passed with `--minWorkers=1 --maxWorkers=2`.

## Change

`vitest.config.ts:3-9`, today:
```ts
export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts", "packages/protocol/**/*.test.ts"],
  },
});
```
Proposed:
```diff
   test: {
     environment: "jsdom",
     globals: true,
+    // ~11 jsdom workers on 12 cores push load past 100 and the Code Trail waitFor tests time out (TW1).
+    // Vitest 2 needs minWorkers too: alone, maxWorkers below the default minWorkers throws a RangeError.
+    minWorkers: 1,
+    maxWorkers: 4,
     include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts", "packages/protocol/**/*.test.ts"],
   },
```

`npm test -- --minWorkers=1 --maxWorkers=2` still overrides these values from the command line.

## Acceptance criteria

1. **`tw1_workers_capped`** (`scripts/vitest-config.test.ts`): imports `vitest.config.ts` and checks that `test.minWorkers`
   is 1 and `test.maxWorkers` is 4. It fails if either value is removed or changed.
2. **The gate is green with a plain `npm test`**. Evidence: the reviewer's run of the verification command, with no
   worker flags, recorded with `uptime` before and after it.

## Not in this story

- Longer `waitFor` timeouts in the Code Trail tests. Re-open that only if a plain `npm test` still goes red on 4 workers.
- Any change to the verification command, the other test suites, or CI's runners.
