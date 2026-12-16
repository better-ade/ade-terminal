# TF2: A script a test writes is never "Text file busy"

- **Status:** approved (the owner, 2026-12-16: "yes please" to writing and building this fix)
- **Risk:** low (tests only; nothing in the app changes)

## Why
CI on PR #230 (the 0.43.0 version bump) failed once on `pr1_mine_all_list` with `Can't run gh: Text file busy (os
error 26)`; a re-run passed. The same race can hit every test that writes a script and runs it.

## Cause
`fake_gh` (`src/pull_requests.rs`), `fake_program` (`src/devtools.rs`) and `missing_helper_asks_with_the_fix`
(`src/cli_guard/mod.rs`) write the script with `std::fs::write`, in the test process. Tests run in parallel threads.
A test that starts a process at that moment forks a child that holds a copy of the open file until it execs, and
Linux refuses to run a file that is open for writing (ETXTBSY).

Evidence (Linux, in the ADE Computer 0.1.9 image, 4 threads starting processes): writing the script in the test
process failed 30, 28 and 24 of 500 runs (3 rounds), and 23, 15, 14, 13 and 14 of 300 (5 rounds); writing it with
`install` failed 0 of every round. macOS refused none, but there each new script's first run takes about 0.2 s.

## The change
`write_script` (in `devtools::tests`) writes the text to a `.tmp` file and lets `install -m 755` put the script in
place, so this process never holds the script open for writing. `fake_gh` and `fake_program` use it. The `cli_guard`
test does the same inline, because `cli_guard` is also compiled into `ade-hook`, which has no `devtools`.

## Acceptance criteria
1. A script written by `write_script` runs every time while other threads keep starting processes
   (`tf2_scripts_run_while_others_fork`: 4 threads starting processes; 300 scripts on Linux, 5 elsewhere).
2. The tests that use `fake_gh`, `fake_program` and the `cli_guard` helper still pass (`cargo test`).
