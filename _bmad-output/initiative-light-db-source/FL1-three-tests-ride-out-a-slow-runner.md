# FL1: three tests ride out a slow runner

Status: **Approved** (owner, 2026-12-09: "2 - yes", to "Build FL1? It fixes the tests that fail at random in CI. I'd
also add `classify_is_fast`, the speed check that failed once on main today"). Risk: **low** (tests only; no product
code). Verification: the command in `docs/architecture.md`, "In force"; CI on the PR is the gate.

## Why
CI failed four times on 2026-12-08 on three tests, each green on a re-run with no code change:
- `CodeTrailLedger.test.tsx` `ct9_other_changes`: on #192 (run 48080964369) and #184 (run 48091970440).
- `closeConfirm.test.tsx` "closing a tab, over a hermes pane": on main c0f3f49 (run 48054282177).
- `cli_guard::tests::classify_is_fast`, macOS job, on main 8984574 (run 48111842452, attempt 1):
  `bash big.sh took 434.604875ms, over 32 units of 12.691875ms`.

The two front-end tests read the screen once, synchronously, right after waiting for something else, so a slow runner
loses the race. `ct9_other_changes` waits for the rows, which come from the ledger. The note it reads next needs
`files`, the git status, which loads separately:
```
src/components/codetrail/RepoSections.tsx:373
            note={edited && files && !byPath.has(f.path) ? "edited, no uncommitted change" : undefined} />
```
```
src/components/codetrail/__tests__/CodeTrailLedger.test.tsx:153-155
    await waitFor(() => expect(rows(api)).toEqual(["src/a.rs", "src/done.rs"]));
    // A ledger file with no diff left says so.
    expect(within(api).getByText("edited, no uncommitted change")).toBeTruthy();
```
`closeConfirm` waits a fixed `flush()` (five zero timeouts), then reads:
```
src/__tests__/closeConfirm.test.tsx:159-173
          const closed = path.start();
          await flush();

          expect(screen.getByText("Active process running")).toBeTruthy();
          expect(closed()).toBe(false);
          if (path.name !== "Close others") {
            const agent = kind === "hermes" ? "Hermes Architect" : "Ollama Developer";
            expect(screen.getByText(new RegExp(`has a live ${agent} session`))).toBeTruthy();
          }

          fireEvent.click(screen.getByText("Close Anyway"));
          await flush();
          expect(closed()).toBe(true);
          expect(screen.queryByText("Active process running")).toBeNull();
```
```
src/__tests__/closeConfirm.test.tsx:187-195
    it("Cancel keeps a busy tab open", async () => {
      scene.kind = "ollama";
      render(<Host />);
      const closed = PATHS[0].start();
      await flush();
      fireEvent.click(screen.getByText("Cancel"));
      await flush();
      expect(closed()).toBe(false);
    });
```

`classify_is_fast` already times each run as the best of three, interleaved with the unit (story FT1). The macOS
runner still came in at 34.2 units against a limit of 32. The limit is there to catch a parse worse than linear,
about 256 units (`src-tauri/src/cli_guard/mod.rs:1626-1633`). One slow round should get a second look; a real
regression is over in every round. The 200 corpus commands are each timed once, with no best-of at all:
```
src-tauri/src/cli_guard/mod.rs:1641-1646
        let limit = time_in_units(|| ()).1 * SCRIPT_UNITS / 10;
        for c in cmds.iter().take(200) {
            let t = Instant::now();
            verdict(&fs, c);
            assert!(t.elapsed() < limit, "{c:?} took {:?}, over {limit:?}", t.elapsed());
        }
```

## The change
Front end: wait for what is read.
```diff
--- src/components/codetrail/__tests__/CodeTrailLedger.test.tsx
     await waitFor(() => expect(rows(api)).toEqual(["src/a.rs", "src/done.rs"]));
     // A ledger file with no diff left says so.
-    expect(within(api).getByText("edited, no uncommitted change")).toBeTruthy();
+    expect(await within(api).findByText("edited, no uncommitted change")).toBeTruthy();
```
```diff
--- src/__tests__/closeConfirm.test.tsx
           const closed = path.start();
           await flush();
 
-          expect(screen.getByText("Active process running")).toBeTruthy();
+          expect(await screen.findByText("Active process running")).toBeTruthy();
           expect(closed()).toBe(false);
 ...
           fireEvent.click(screen.getByText("Close Anyway"));
           await flush();
-          expect(closed()).toBe(true);
-          expect(screen.queryByText("Active process running")).toBeNull();
+          await waitFor(() => expect(closed()).toBe(true));
+          await waitFor(() => expect(screen.queryByText("Active process running")).toBeNull());
 ...
       const closed = PATHS[0].start();
       await flush();
-      fireEvent.click(screen.getByText("Cancel"));
+      fireEvent.click(await screen.findByText("Cancel"));
       await flush();
       expect(closed()).toBe(false);
```
Back end: a slow round gets a second look; the limits stay as they are.
```diff
--- src-tauri/src/cli_guard/mod.rs
+    /// `time_in_units`, up to three rounds, stopping at the first round under
+    /// `units` units. A busy runner can slow every run in one round (CI's
+    /// macOS job did, at 34 units of 32); a parse worse than linear (about
+    /// 256 units) is over in every round, so it still fails.
+    fn time_under<T>(units: u32, mut work: impl FnMut() -> T) -> (Duration, Duration, T) {
+        let mut round = time_in_units(&mut work);
+        for _ in 1..3 {
+            if round.0 < round.1 * units { break; }
+            round = time_in_units(&mut work);
+        }
+        round
+    }
 ...
         let limit = time_in_units(|| ()).1 * SCRIPT_UNITS / 10;
         for c in cmds.iter().take(200) {
-            let t = Instant::now();
-            verdict(&fs, c);
-            assert!(t.elapsed() < limit, "{c:?} took {:?}, over {limit:?}", t.elapsed());
+            let mut took = Duration::MAX;
+            for _ in 0..3 {
+                let t = Instant::now();
+                verdict(&fs, c);
+                took = took.min(t.elapsed());
+                if took < limit { break; }
+            }
+            assert!(took < limit, "{c:?} took {took:?}, over {limit:?}");
         }
 ...
-            let (took, unit, (v, seen)) = time_in_units(|| trace(cmd, &ctx(&fs, &no_env)));
+            let (took, unit, (v, seen)) = time_under(SCRIPT_UNITS, || trace(cmd, &ctx(&fs, &no_env)));
 ...
-            let (took, unit, v) = time_in_units(|| verdict(&fs, "source ./head.sh"));
+            let (took, unit, v) = time_under(SCRIPT_UNITS * 2, || verdict(&fs, "source ./head.sh"));
```
Nothing else changes: `SCRIPT_UNITS` stays 32, the corpus limit a tenth of it, the 4 MB budget twice it.

## Acceptance criteria
1. **fl1_ledger_waits**: `ct9_other_changes` passes with the git-status reply delayed 200 ms, and fails with that delay
   before the change (a scratch-only check, recorded in the PR, not committed).
2. **fl1_close_waits**: the closeConfirm "over a hermes pane" cases and "Cancel keeps a busy tab open" pass with the
   dialog's render delayed past `flush()`, and fail with that delay before the change (scratch-only, recorded).
3. **fl1_slow_round_gets_another_look** (`cli_guard` tests): work that is slow (a sleep of 8 units) in the first round
   only comes back under a 2-unit limit from `time_under`, after two rounds.
4. **fl1_slow_every_round_still_fails** (`cli_guard` tests): work that is slow in every round comes back over the limit
   after three rounds, so `classify_is_fast` would still fail a real regression.
5. **fl1_limits_unchanged**: `SCRIPT_UNITS` is still 32 and the three limits in `classify_is_fast` still use it as above
   (checked in review against the diff).
6. The verification command passes; CI is green on the PR.

## Out of scope
- The Linux installer's "--dry-run did not report that it changed nothing" failure on c0f3f49 (run 48054282177),
  green on every later run: it needs its own diagnosis.
- Any other test in these files that reads only for absence before anything could appear.
- GitHub's macOS runner capacity cancels ("not acquired by Runner of type hosted"): those are re-runs, not test bugs.
