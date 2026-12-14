# TF1: The Code Trail tests pass on a slow runner

- **Status:** built
- **Risk:** low (tests and their settings only; nothing in the app changes)

## Why
CI on `main` was red five times in December, each time with one Code Trail test that passes on a re-run. It stops
releases: 0.39.1 failed twice in a row, on `ct5b_keyboard` and then on `tc_in_column`.

## Causes
- **`ct5b_keyboard`**: `renderApp` waited for `src/a.ts` anywhere under the repository. The tab's Opened list, kept per
  tab id from an earlier test, can show that file before the status arrives, so the test went on before Changes was
  there. With the fake status 120 ms slower it failed every time.
- **`tc_in_column`**: the trace runs the real TypeScript service, and `findByText` gives up after 1 second.

## Acceptance criteria
1. `renderApp` waits for the file inside Changes. Evidence: with the status 120 ms slower, 1 of 12 tests failed before
   the fix and 0 after.
2. `waitFor` and `findBy` wait up to 5 seconds, inside a test limit of 20 (`tf1_room_for_a_slow_runner`).
