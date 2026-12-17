---
title: 'Pairing on the relay and the Mac, in Rust'
type: 'feature'
ticket: '5a'
created: '2026-12-17'
status: 'done'
baseline_revision: 'c8145ae' # origin/main when 5a started (2, 3, 4, 7a and 7b merged)
route: 'full'
route_source: 'auto'
risk: 'high'
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
context:
  - '{project-root}/docs/superpowers/specs/2026-10-14-relay-pairing-design.md'
  - '{project-root}/.ade/context/remote-protocol.md'
  - '{project-root}/.ade/context/relay-storage.md'
  - '{project-root}/.ade/context/phone-remote-layout.md'
  - '{project-root}/.ade/context/decisions/0006-one-task-owns-the-relays-peer-sets.md'
  - '{project-root}/_bmad-output/initiative-phone-remote/epic-phone-watch/story-relay-limits-routing-and-replacement-plan.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** After 7b the relay logs devices in, stores pairs, limits and routes, but nothing
makes a pair: every pairing message reaches `IgnoreControl`. The Mac has no pairing logic, and
the CLI can't act as a phone.

**Approach** (the owner-approved story 5a is the plan):
- The pairing messages join `relay_protocol::Control`.
- `relay-core` gains a pure relay-side slot machine, `RelayPairing`, which is a
  `ControlHandler` (7b's seam), and the Mac side, `MacPairing`, which `src-tauri` drives
  through core in story 8.
- The `Store` trait gains the two reads and one atomic write pairing needs.
- The server runs the handler's expiry tick.
- The CLI gains a Rust test phone.

## Boundaries & Constraints

**Always:**
- The spec's "Pairing: commit, then reveal" section is the behaviour. Each test is named after
  its line in "Verification > Tests > Pairing".
- ADR 0006's writers' rule: a call that adds or removes a pair returns both keys in `refresh`;
  a handler writes only pairs that name the sender; `on_login` writes nothing.
- Slots, the 1-hour record of ended slots and the per-slot status gap live in memory. One lock
  serialises every slot message, so a confirm and an abort, a decline or the expiry can't both
  take effect.
- Only a current connection's leave ends a Mac's slot (owner, 2026-10-16).
- Logs carry no keys, slots or contents.

**Never:**
- None of story 5b's work (the phone in TypeScript), story 8's (the bridge in `src-tauri`,
  the keychain, app state on disk) or story 9's (the UI).
- No push (story 10).

</frozen-after-approval>

## Code Map

- `relay/protocol/src/lib.rs`: `Control`, `KNOWN_TYPES`, `ControlHead`.
- `relay/core/src/control.rs`: `ControlHandler` (7b). 5a adds `tick`, with an empty default.
- `relay/core/src/store.rs`: the `Store` trait and `PairRecord`.
- `relay/core/src/limits.rs`: `SlotLimiter::try_open`.
- `relay/server/src/lib.rs`: `Config.control`, the cleanup timer (the tick timer copies it).
- `relay/server/src/store.rs`: `SqliteStore`.
- `relay/server/src/main.rs`: the relay binary's config.
- `relay/cli/src/lib.rs`: `Client`, `Event`.
- `relay/e2e/tests/common/mod.rs`: `CountingStore` (must implement the new trait methods).

## Tasks & Acceptance

**Execution** (test-first, in item order; each item green before the next). Relay tests are
in `relay/core/src/pairing/relay_tests.rs`, the Mac's (run against the relay) in
`mac_tests.rs`; each starts with its item's letter.
- [x] **Protocol.** The 18 pairing messages, in `KNOWN_TYPES`, round-tripping; seals as
  `Sealed`; the record fields under the spec's names (`mac_id`, `mac_static`, `phone_id`,
  `phone_static`, `slot`, `paired_at`). `pairing_messages_round_trip_with_their_wire_names`,
  `the_record_and_its_pair_id_are_rebuilt_from_the_fields`,
  `sig_m_and_sig_p_sign_their_own_fields`, `the_commit_hash_is_over_the_raw_name_bytes`.
- [x] **Store.** `pair_records_of_lists_every_pair_naming_the_key_oldest_first`,
  `ack_pair_keeps_one_acked_pair_per_mac_and_phone`.
- [x] **Server.** `the_tick_interval_must_be_positive_and_defaults_to_a_second`,
  `the_control_handler_ticks_on_its_timer_with_the_relays_time`,
  `with_pairing_installs_the_relays_pairing_handler`.
- [x] **(A)** relay: `a_the_relay_passes_commit_nonce_and_reveal_between_the_parties`,
  `a_the_relay_stores_the_pair_not_yet_acked_and_pair_confirmed_answers_the_mac`,
  `a_nothing_pairs_without_the_macs_confirm`, `a_the_relay_checks_both_roles`,
  `a_paired_ack_marks_the_pair_acked`, `a_confirm_and_an_abort_can_t_both_take_effect`;
  Mac: `a_the_right_secret_pairs`, `a_nothing_pairs_without_the_macs_confirm`.
- [x] **(B)** relay: `b_refused_an_expired_slot`, `b_refused_a_second_commit`,
  `b_refused_a_bad_sig_p_or_sig_m`; Mac: `b_refused_a_wrong_secret`,
  `b_refused_a_reveal_that_doesnt_match_its_commit`, `b_refused_a_bad_sig_p_on_the_mac`.
- [x] **(C)** `c_unknown_for_a_slot_never_opened_after_a_relay_restart_and_once_the_record_lapses`,
  `c_each_reason_in_its_case_expired_taken_cancelled_declined_disconnected_unpaired`.
- [x] **(D)** `d_only_the_parties_act_on_a_slot_also_after_it_ends`,
  `d_a_second_phones_commit_gets_taken_and_a_fresh_commit_to_a_committed_slot_since_expired_gets_expired`.
- [x] **(E)** relay: `e_300_s_from_slot_until_the_first_commit`,
  `e_a_slot_committed_just_before_it_runs_out_lasts_300_s_from_the_commit_and_both_sides_get_that_ttl_s`,
  `e_expiry_sends_pair_ended_to_both_parties_and_refuses_a_later_confirm`; Mac:
  `e_an_unscanned_code_is_redrawn_when_its_slot_runs_out`, `e_a_committed_code_is_not_redrawn`.
- [x] **(F)** relay: `f_either_side_disconnecting_before_the_reveal_ends_the_slot`,
  `f_a_commit_while_the_mac_is_offline_is_refused`,
  `f_a_disconnect_after_the_reveal_does_not_end_the_slot_and_the_mac_confirms_after_reconnecting`,
  `f_a_new_slot_open_ends_the_macs_previous_slot_as_cancelled_and_tells_its_phone`,
  `f_slots_count_against_the_limit_when_opened_and_30_fit_in_an_hour`; Mac: the same
  reconnect test, `f_the_phone_leaving_before_the_reveal_ends_the_macs_attempt`.
- [x] **(G)** relay: `g_abort_on_an_open_slot_ends_it_and_tells_the_other_party`,
  `g_decline_ends_the_slot_and_the_phone_gets_pair_declined`,
  `g_pair_abort_and_pair_decline_always_get_a_pair_state_when_a_confirm_won_and_after_a_relay_restart`,
  `g_a_pair_abort_sent_within_5_s_of_a_pair_status_is_control_limited_and_takes_effect_when_re_sent`;
  Mac: `g_closing_the_view_before_the_reveal_aborts_and_after_it_declines`,
  `g_closing_the_view_after_the_user_confirmed_sends_no_decline_and_the_pair_completes`,
  `g_ade_reconnecting_without_the_reveal_aborts_the_old_slot_and_the_phone_learns_at_once`,
  `g_a_lost_pair_decline_is_re_sent_after_each_welcome_until_pair_state_answers`,
  `g_a_pair_abort_sent_within_5_s_of_a_pair_status_is_re_sent_after_retry_ms_and_takes_effect`.
- [x] **(H)** relay: `h_a_repeated_identical_pair_confirm_gets_pair_confirmed_again_also_after_the_slot_has_gone`,
  `h_a_refused_confirm_means_the_relay_holds_no_such_pair`,
  `h_a_record_naming_another_phone_than_the_committed_one_is_refused_taken`; Mac:
  `h_the_mac_saves_its_pending_pair_before_sending_pair_confirm`,
  `h_a_pair_confirm_lost_on_a_dying_socket_is_re_sent_after_the_reconnect_and_pairs_before_the_slot_runs_out`,
  `h_a_pending_confirm_is_re_sent_every_60_s_while_connected`,
  `h_a_refused_confirm_drops_the_macs_pending_pair`, `the_state_answers_settle_a_pending_pair`.
- [x] **(K)** relay: `k_unpair_works_from_either_side`,
  `k_a_replayed_old_unpair_leaves_a_newer_pair_alone`; Mac: `k_unpair_works_from_either_side`,
  `k_ades_unpair_sends_one_unpair_per_pair_with_that_phone_and_discards_its_pending_pairs`,
  `k_welcome_reconciles_on_the_mac_in_both_directions`,
  `k_a_removed_pair_goes_silently_when_another_pair_with_that_key_remains`,
  `k_a_listed_pending_pair_completes_on_the_mac`,
  `k_a_pending_pair_discarded_by_hand_is_unpaired_at_the_next_welcome_that_lists_it`,
  `k_two_identities_sharing_one_state_file_each_keep_their_own_pairs`.
- [x] **(L)** relay: `l_at_most_one_acked_pair_per_mac_key_and_phone_key_and_the_old_stays_until_the_ack`,
  `l_a_declined_second_attempt_leaves_the_old_pair`,
  `l_paired_is_re_sent_on_login_until_the_phone_acks`; Mac:
  `l_the_mac_drops_its_old_pair_on_pair_replaced_and_shows_nothing`,
  `l_an_offline_mac_catches_up_silently_through_welcome`,
  `l_a_declined_expired_or_cancelled_second_attempt_leaves_the_old_pair`,
  `l_a_lost_paired_ack_is_made_good_at_the_phones_next_login_and_the_mac_keeps_the_pair`.
- [x] **(M)** `m_a_phone_name_with_invalid_utf8_in_the_reveal_still_pairs_with_h_checked_over_the_raw_bytes`,
  `m_the_mac_cleans_the_name_and_shows_iphone_when_it_is_empty`,
  `m_a_name_is_never_a_reason_to_refuse_a_pairing`.
- [x] **CLI.** `pairing_messages_are_events`, `send_sends_any_control_message`.
- [x] **End to end** (`relay/e2e/tests/pairing_e2e.rs`):
  `the_cli_as_the_phone_pairs_with_cores_mac_side`, `a_refused_commit_stores_nothing`,
  `a_cancel_from_either_side_ends_the_slot_and_stores_nothing`,
  `a_re_pair_replaces_the_old_pair_at_the_phones_ack`,
  `a_lost_ack_is_made_good_when_the_phone_logs_in_again`.
- [x] Contracts in `.ade/context/remote-protocol.md` (Pairing) and `relay-storage.md`.

## Design Notes

- **Who refuses what.** The relay can't read a seal, so it can't refuse a wrong secret or a
  reveal that doesn't match its commit. The Mac refuses those: it can't open the commit, or
  `H` or `sig_P` doesn't check. It shows no code, stores nothing, and ends the attempt with
  `pair_abort`, so the phone learns at once (`pair_ended cancelled`). The relay answers
  `pair_refused` for what it can see: an expired or ended slot, a commit held by another
  phone, and a confirm whose signatures, roles or keys don't check.
- **The reason for a confirm that doesn't check.** The spec's reasons don't name a bad
  signature. Such a confirm is refused `unknown`, and the slot is left as it was. A record
  that names a phone other than the committed one is refused `taken`.
- **The per-slot status gap** ("one `pair_status` or `pair_abort` per slot per 5 s") is
  keyed by sender and slot, so one party's polls can't delay the other's abort.
- **An uncommitted slot that runs out** also tells its Mac (`pair_ended expired`), so ADE can
  redraw the QR code.
- **Expiry** is swept at the start of every handler call and by a 1 s tick from the server,
  so a late confirm is refused even before the tick runs.
- **"src-tauri through core":** the Mac side lives in `relay-core` as `MacPairing`, a pure
  state machine over a serialisable `MacPairState` (keyed by relay URL and the Mac's own
  key). Story 8 wires it into `src-tauri`; 5a doesn't touch `src-tauri`.

## Plan Change Log

- 2026-12-17, while building:
  - **Wire names.** The record fields use the spec's names, `mac_id` and `phone_id`, not
    `mac` and `phone`.
  - **An uncommitted slot that runs out sends nothing**, as the spec says ("When a
    committed slot runs out..."), replacing the Design Note above. The Mac counts down the
    `slot`'s `ttl_s` itself and opens a new slot when it runs out, so the code is still
    redrawn (`e_an_unscanned_code_is_redrawn_when_its_slot_runs_out`).
  - **A party's `pair_decline`** gets the slot's true `pair_state`; only a non-party gets
    `ended unknown`.
  - **`Control` stays small.** `pair_confirm`'s and `paired`'s record is a
    `Box<RecordFields>`, flattened on the wire, and the Mac's live attempt is boxed, so
    clippy's `large_enum_variant` stays quiet in the server's enums. The relay's
    `confirm` takes the two signatures as a tuple (`too_many_arguments`).

## Implementation Notes

- **Order.** The relay side (`relay.rs`) was drafted just before its tests; to make up for
  it, `relay.rs` was mutation-checked against `relay_tests.rs`, and each mutation was
  caught. The Mac side, the CLI and the Mac's code redraw were test-first. The e2e test
  was written over the built pieces. The Mac side was also mutation-checked: dropping the
  save before `pair_confirm`, the re-sends after `welcome`, `pair_replaced`, H over the raw
  bytes, reconciliation, the `sig_P` check, the silent removal, close-after-reveal,
  the limited retry and the drop on a refused confirm are each caught by a named test.
- **Who refuses what** follows the Design Notes: the Mac aborts and opens a new slot on a
  wrong secret, a reveal mismatch or a bad `sig_P`; the relay refuses what it can see.
- **The gap** is keyed by sender and slot. A relay-side `unpair` tells the peer with
  `unpair {pair_id}`. `paired_ack` deletes only other acked pairs. Expiry is lazy on each
  message and swept by `ControlHandler::tick` (`Config::tick_interval`, default 1 s).
- **The Mac's ends** (a lost `pair_abort` or `pair_decline` awaiting `pair_state`) stay in
  memory only; pending and held pairs go through `MacPairStore`. `discard_pending`'s
  `unpair` goes at the next `welcome` through reconciliation. The Mac's own unpair shows
  no `NoLongerPaired`.
- **`paired_at`** is Unix ms from the Mac's clock. An ended slot's time is its deadline
  when it expired.
- **The e2e "CLI"** is `relay_cli::Client` as the phone's transport, with the test doing
  the phone's crypto (story 5b builds the real phone). The Mac's codes name
  `wss://relay.test`, as codes must be `wss://`, while the test relay is on
  `ws://localhost`.
- **"src-tauri through core"**: core only. Story 8 wires `MacPairing` into `src-tauri`.
- **Clippy.** `cargo clippy --workspace --all-targets -- -D warnings` reports two lints on
  base code this story doesn't touch (`server/src/store.rs:135` `type_complexity`,
  `e2e/tests/limits_and_routing.rs:847` `useless_vec`, both from 5d73348e); with those two
  allowed, it is clean. CI doesn't run clippy. Left as they are.
- **Deferred work.** 7b's entry "only a current connection's leave ends a Mac's pairing
  slot" is built (`RelayPairing::on_leave`; tested in
  `f_either_side_disconnecting_before_the_reveal_ends_the_slot`) and removed from
  `deferred-work.md`.
- **`.ade/commit-template.txt`** is missing in this repo; the commit follows the shape of
  recent commits.

## Verification

**Commands:** the verification command in `docs/architecture.md`, plus `cd relay && cargo test`.

**Builder's run (2026-12-17, on the working tree of this commit; the reviewer runs the
gate):** each line from the repository root, after `npm ci` at the root and in `mobile/`.
- `npx tsc --noEmit`: exit 0.
- `npm test`: 200 files, 1752/1752 passed; exit 0.
- `cd src-tauri && cargo test`: 597 passed, 0 failed, 3 ignored; exit 0.
- `cd relay && cargo test`: cli 13 + 2, core 153, e2e 14, limits_and_routing 32,
  pairing_e2e 5, storage 11, protocol 72, server 38 + 9; 0 failed; exit 0.
  `cargo test --locked` gives the same.
- `cd mobile && npx tsc --noEmit && npx jest`: 1 suite, 6 tests passed; exit 0.
- `cd src-tauri && cargo check -p ade-hook`: exit 0.
- `cd src-tauri && cargo test -p ade-hook`: 102 + 9 passed; exit 0.
- `npm run perf:check`: startup JS 883531 bytes (budget 942581); exit 0.
- Also: `cargo fmt --check` in `relay/` is clean; clippy as in Implementation Notes.

**Reviewer's run (2026-12-17, on 5fc8496, clean tree):** `npm ci` at the root and in
`mobile/` (exit 0 each), then each line from the repository root.
- `npx tsc --noEmit`: no output; exit 0.
- `npm test`: Test Files 200 passed (200), Tests 1752 passed (1752); exit 0.
- `cd src-tauri && cargo test`: 597 passed, 0 failed, 3 ignored; exit 0.
- `cd relay && cargo test`: cli 13 + 2, core 153, e2e 14, limits_and_routing 32,
  pairing_e2e 5, storage 11, protocol 72, server 38 + 9; 0 failed; exit 0.
- `cd relay && cargo test --locked`: the same counts; exit 0.
- `cd mobile && npx tsc --noEmit && npx jest`: 1 suite, 6 tests passed; exit 0.
- `cd src-tauri && cargo check -p ade-hook`: Finished; exit 0.
- `cd src-tauri && cargo test -p ade-hook`: 102 + 9 passed; exit 0.
- `npm run perf:check`: startup JS 883531 bytes (budget 942581); exit 0.

**Tests.** Items A to H and the Rust parts of K, L and M each map to named tests in
`relay_tests.rs` and `mac_tests.rs`; the e2e file covers a pairing, a refused commit, a
cancel, a re-pair and a lost ack (with `paired` before `welcome`). Mutation spot-check on
a scratch copy (29 mutations, `cargo test -p relay-core --lib pairing`): 25 caught by a
named test, among them dropping either signature check, the confirm's Mac and phone
checks, the party checks on nonce, reveal, abort, decline, ack and unpair, the gap, the
limiter, one open slot per Mac, expiry on the tick, the commit's deadline, H over the
raw bytes, the Mac's `sig_P` check and the book key per identity. One is equivalent (the
idempotent confirm's `p.mac == who.id`, already implied by `record.mac_id == who.id`).
Three survive, all low (findings 2 to 4).

**Review (high: thorough plus one adversarial pass).** Nothing pairs without the Mac's
confirm, both signatures and the committed phone; a third device, a hostile phone, the
network or a replay can't pair, take a slot, unpair another's pair or revive a deleted
one; the relay never sees `s`; a name or an oversized message crashes neither side;
only a hostile relay can hold a pending pair (as the spec says). Refused and cancelled
attempts store nothing; two identities in one state file keep their own pairs. Builder's
readings 1 to 4 and the Design Notes' `unknown` for a bad signature: agreed. Findings,
all low, none blocking:
1. `mac.rs:300` and `:554`: ADE opening, closing and re-opening its view inside one round
   trip shows the first slot, which the relay already cancelled; the phone gets
   `pair_refused cancelled` until the 300 s redraw (reproduced in a scratch test). Story 8
   should adopt only the reply to the last `slot_open`, or not call `open_view` twice.
2. `relay.rs:357`: the confirm's "no commit yet" refusal has no test (a mutation
   survives); reachable only with a `sig_P` the phone made for that slot.
3. `mac.rs:555`: the `Opening` guard in `on_slot` has no test (a mutation survives).
4. `mac.rs:480`: welcome's promotion is untested on its own; the re-sent confirm also
   promotes, so the behaviour holds.
5. `mac.rs:451`: `pair_replaced` drops the old pair without checking the Mac holds the
   new one, so a bad relay can remove a pair with no "no longer paired".
6. `mac.rs:529`: a `control_limited` `pair_confirm`, `pair_nonce`, `unpair` or
   `slot_open` isn't re-sent after `retry_ms` (spec, Limits), and welcome's burst isn't
   paced to 10/s; each recovers by the 60 s ask, the next welcome or the phone's abort.
7. `relay.rs:464` and `:558`: a phone's `pair_decline` gets the true state outside the
   5 s gap, so a party can poll at the 10/s control rate.
