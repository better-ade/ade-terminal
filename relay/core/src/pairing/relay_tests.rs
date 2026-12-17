//! The relay's side of pairing, each test named after its line in the spec's
//! Verification > Tests > Pairing list (story 5a). The letter is the story's item.

use std::sync::Arc;
use std::time::Duration;

use ed25519_dalek::SigningKey;
use relay_protocol::{
    Bytes, Control, ControlHead, DeviceKey, PairId, Reason, RecordFields, Role, Sealed, SlotState,
};

use super::{RelayPairing, ENDED_KEPT_MS, SLOT_TTL_MS, STATUS_GAP_MS};
use crate::memory_store::MemoryStore;
use crate::{
    Clock, ControlHandler, ControlOutcome, Identity, Limits, ManualClock, Outbound, Store,
};

struct Dev {
    key: SigningKey,
    who: Identity,
    statics: Bytes<32>,
}

impl Dev {
    fn id(&self) -> DeviceKey {
        self.who.id
    }
}

fn dev(seed: u8, role: Role) -> Dev {
    let key = SigningKey::from_bytes(&[seed; 32]);
    Dev {
        who: Identity {
            id: Bytes(key.verifying_key().to_bytes()),
            role,
        },
        key,
        statics: Bytes([seed.wrapping_add(100); 32]),
    }
}

struct World {
    store: MemoryStore,
    relay: RelayPairing,
    clock: Arc<ManualClock>,
    mac: Dev,
    phone: Dev,
    other_phone: Dev,
    other_mac: Dev,
}

impl World {
    fn new() -> Self {
        let clock = Arc::new(ManualClock::new());
        let store = MemoryStore::default();
        let w = World {
            relay: RelayPairing::new(&Limits::default(), clock.clone()),
            store,
            clock,
            mac: dev(1, Role::Mac),
            phone: dev(2, Role::Phone),
            other_phone: dev(3, Role::Phone),
            other_mac: dev(4, Role::Mac),
        };
        for d in [&w.mac, &w.phone, &w.other_phone, &w.other_mac] {
            w.store.register(&d.id(), d.who.role, w.now()).unwrap();
        }
        w
    }

    /// The relay after a restart: the same store, no slots.
    fn restart(&mut self) {
        self.relay = RelayPairing::new(&Limits::default(), self.clock.clone());
    }

    fn now(&self) -> u64 {
        self.clock.now_ms()
    }

    fn advance(&self, ms: u64) {
        self.clock.advance(Duration::from_millis(ms));
    }

    /// Sends `msg` from `from` as its JSON text, the way the server hands it over.
    fn send(&self, from: &Dev, msg: Control) -> ControlOutcome {
        let text = msg.to_json();
        let head = ControlHead::read(&text).expect("a readable head");
        self.relay
            .control(&self.store, &from.who, &head, &text, self.now())
            .expect("no store error")
    }

    fn out(&self, from: &Dev, msg: Control) -> Vec<Outbound> {
        self.send(from, msg).out
    }

    fn tick(&self) -> Vec<Outbound> {
        self.relay.tick(self.now())
    }

    fn leave(&self, who: &Dev, current: bool) -> Vec<Outbound> {
        let o = self.relay.on_leave(&self.store, &who.who, current).unwrap();
        assert!(o.refresh.is_empty(), "a leave writes no pairs");
        o.out
    }

    fn open_slot(&self, mac: &Dev) -> Bytes<16> {
        match self.out(mac, Control::SlotOpen {}).as_slice() {
            [.., (to, Control::Slot { slot, ttl_s: 300 })] if *to == mac.id() => *slot,
            other => panic!("no slot: {other:?}"),
        }
    }

    fn commit(&self, phone: &Dev, slot: Bytes<16>) -> Vec<Outbound> {
        self.out(
            phone,
            Control::PairCommit {
                slot,
                sealed: sealed(1),
                ttl_s: None,
            },
        )
    }

    fn nonce(&self, mac: &Dev, slot: Bytes<16>) -> Vec<Outbound> {
        self.out(
            mac,
            Control::PairNonce {
                slot,
                sealed: sealed(2),
                ttl_s: None,
            },
        )
    }

    fn reveal(&self, phone: &Dev, slot: Bytes<16>) -> Vec<Outbound> {
        self.out(
            phone,
            Control::PairReveal {
                slot,
                sealed: sealed(3),
            },
        )
    }

    /// Steps 1 to 6 between `self.mac` and `self.phone`: the slot, revealed.
    fn revealed(&self) -> Bytes<16> {
        let slot = self.open_slot(&self.mac);
        self.commit(&self.phone, slot);
        self.nonce(&self.mac, slot);
        self.reveal(&self.phone, slot);
        slot
    }

    fn confirm_of(&self, slot: Bytes<16>) -> (RecordFields, Control) {
        let record = record(&self.mac, &self.phone, slot, self.now());
        let msg = Control::PairConfirm {
            record: Box::new(record),
            sig_m: record.sign_m(&self.mac.key),
            sig_p: record.sign_p(&self.phone.key),
        };
        (record, msg)
    }

    /// Steps 1 to 8 up to the confirm: the stored pair's id, not yet acked.
    fn confirmed(&self) -> PairId {
        let slot = self.revealed();
        let (record, confirm) = self.confirm_of(slot);
        self.out(&self.mac, confirm);
        record.pair_id()
    }

    /// A whole pairing, acked.
    fn paired(&self) -> PairId {
        let pair_id = self.confirmed();
        self.out(&self.phone, Control::PairedAck { pair_id });
        pair_id
    }

    fn status(&self, from: &Dev, slot: Bytes<16>) -> Vec<Outbound> {
        self.out(from, Control::PairStatus { slot })
    }

    /// The `pair_state` a party gets for `slot`, past the status gap.
    fn state_of(&self, from: &Dev, slot: Bytes<16>) -> (SlotState, Option<Reason>) {
        self.advance(STATUS_GAP_MS);
        match self.status(from, slot).last() {
            Some((to, Control::PairState { state, reason, .. })) if *to == from.id() => {
                (*state, *reason)
            }
            other => panic!("no pair_state: {other:?}"),
        }
    }
}

fn sealed(b: u8) -> Sealed {
    Sealed(vec![b; 60])
}

fn record(mac: &Dev, phone: &Dev, slot: Bytes<16>, paired_at: u64) -> RecordFields {
    RecordFields {
        mac_id: mac.id(),
        mac_static: mac.statics,
        phone_id: phone.id(),
        phone_static: phone.statics,
        slot,
        paired_at,
    }
}

fn refused(to: &Dev, slot: Bytes<16>, reason: Reason) -> Vec<Outbound> {
    vec![(to.id(), Control::PairRefused { slot, reason })]
}

fn ended(to: &Dev, slot: Bytes<16>, reason: Reason) -> Outbound {
    (to.id(), Control::PairEnded { slot, reason })
}

fn state(to: &Dev, slot: Bytes<16>, state: SlotState, reason: Option<Reason>) -> Outbound {
    (
        to.id(),
        Control::PairState {
            slot,
            state,
            reason,
        },
    )
}

// (A) Steps 1 to 8 as the relay runs them.

#[test]
fn a_the_relay_passes_commit_nonce_and_reveal_between_the_parties() {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    assert_eq!(
        w.commit(&w.phone, slot),
        vec![(
            w.mac.id(),
            Control::PairCommit {
                slot,
                sealed: sealed(1),
                ttl_s: Some(300)
            }
        )]
    );
    assert_eq!(
        w.nonce(&w.mac, slot),
        vec![(
            w.phone.id(),
            Control::PairNonce {
                slot,
                sealed: sealed(2),
                ttl_s: Some(300)
            }
        )]
    );
    assert_eq!(
        w.reveal(&w.phone, slot),
        vec![(
            w.mac.id(),
            Control::PairReveal {
                slot,
                sealed: sealed(3)
            }
        )]
    );
}

#[test]
fn a_the_relay_stores_the_pair_not_yet_acked_and_pair_confirmed_answers_the_mac() {
    let w = World::new();
    let slot = w.revealed();
    let (record, confirm) = w.confirm_of(slot);
    let o = w.send(&w.mac, confirm.clone());
    let pair_id = record.pair_id();
    let Control::PairConfirm { sig_m, .. } = confirm else {
        unreachable!()
    };
    assert_eq!(
        o.out,
        vec![
            (
                w.phone.id(),
                Control::Paired {
                    record: Box::new(record),
                    sig_m,
                    pair_id
                }
            ),
            (w.mac.id(), Control::PairConfirmed { pair_id }),
        ]
    );
    assert_eq!(o.refresh, vec![w.mac.id(), w.phone.id()]);
    let stored = w.store.pair(&pair_id).unwrap().expect("stored");
    assert!(!stored.acked);
    assert_eq!(
        (stored.mac, stored.phone, stored.slot, stored.sig_m),
        (w.mac.id(), w.phone.id(), slot, sig_m)
    );
}

#[test]
fn a_nothing_pairs_without_the_macs_confirm() {
    let w = World::new();
    let slot = w.revealed();
    // The phone can't confirm, even with good signatures.
    let (_, confirm) = w.confirm_of(slot);
    assert_eq!(
        w.out(&w.phone, confirm),
        refused(&w.phone, slot, Reason::Unknown)
    );
    w.advance(SLOT_TTL_MS);
    w.tick();
    assert!(w.store.all_pairs().is_empty());
}

#[test]
fn a_the_relay_checks_both_roles() {
    let w = World::new();
    let slot = w.revealed();
    // A record naming a Mac key as its phone.
    let rec = record(&w.mac, &w.other_mac, slot, w.now());
    let bad_phone = Control::PairConfirm {
        record: Box::new(rec),
        sig_m: rec.sign_m(&w.mac.key),
        sig_p: rec.sign_p(&w.other_mac.key),
    };
    assert_eq!(
        w.out(&w.mac, bad_phone),
        refused(&w.mac, slot, Reason::Unknown)
    );
    // A record naming another Mac as its Mac, sent by this one.
    let rec = record(&w.other_mac, &w.phone, slot, w.now());
    let not_mine = Control::PairConfirm {
        record: Box::new(rec),
        sig_m: rec.sign_m(&w.other_mac.key),
        sig_p: rec.sign_p(&w.phone.key),
    };
    assert_eq!(
        w.out(&w.mac, not_mine),
        refused(&w.mac, slot, Reason::Unknown)
    );
    assert!(w.store.all_pairs().is_empty());
    // The slot is left as it was: the good confirm still pairs.
    let (_, confirm) = w.confirm_of(slot);
    assert_eq!(w.send(&w.mac, confirm).out.len(), 2);
    assert_eq!(w.store.all_pairs().len(), 1);
}

#[test]
fn a_paired_ack_marks_the_pair_acked() {
    let w = World::new();
    let pair_id = w.confirmed();
    // Only the pair's phone acks it.
    let o = w.send(&w.other_phone, Control::PairedAck { pair_id });
    assert_eq!(o, ControlOutcome::default());
    assert!(!w.store.pair(&pair_id).unwrap().unwrap().acked);
    let o = w.send(&w.phone, Control::PairedAck { pair_id });
    assert_eq!(o, ControlOutcome::default());
    assert!(w.store.pair(&pair_id).unwrap().unwrap().acked);
}

// (B) Refusals the relay can see, each storing nothing.

#[test]
fn b_refused_an_expired_slot() {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    w.advance(SLOT_TTL_MS);
    assert_eq!(
        w.commit(&w.phone, slot),
        refused(&w.phone, slot, Reason::Expired)
    );
    assert!(w.store.all_pairs().is_empty());
}

#[test]
fn b_refused_a_second_commit() {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    assert_eq!(
        w.commit(&w.other_phone, slot),
        refused(&w.other_phone, slot, Reason::Taken)
    );
    assert_eq!(
        w.commit(&w.phone, slot),
        refused(&w.phone, slot, Reason::Taken)
    );
    assert!(w.store.all_pairs().is_empty());
}

#[test]
fn b_refused_a_bad_sig_p_or_sig_m() {
    let w = World::new();
    let slot = w.revealed();
    let rec = record(&w.mac, &w.phone, slot, w.now());
    let good_m = rec.sign_m(&w.mac.key);
    let good_p = rec.sign_p(&w.phone.key);
    let cases = [
        // sig_P made by another key.
        (good_m, rec.sign_p(&w.other_phone.key)),
        // sig_M made by another key.
        (rec.sign_m(&w.other_mac.key), good_p),
        // Each one over the other's fields.
        (Bytes([0; 64]), good_p),
        (good_m, good_m),
    ];
    for (sig_m, sig_p) in cases {
        let msg = Control::PairConfirm {
            record: Box::new(rec),
            sig_m,
            sig_p,
        };
        assert_eq!(w.out(&w.mac, msg), refused(&w.mac, slot, Reason::Unknown));
    }
    // A record changed after signing.
    let mut changed = rec;
    changed.paired_at += 1;
    let msg = Control::PairConfirm {
        record: Box::new(changed),
        sig_m: good_m,
        sig_p: good_p,
    };
    assert_eq!(w.out(&w.mac, msg), refused(&w.mac, slot, Reason::Unknown));
    assert!(w.store.all_pairs().is_empty());
    assert_eq!(w.state_of(&w.mac, slot), (SlotState::Open, None));
}

// (C) Each reason in its case.

#[test]
fn c_unknown_for_a_slot_never_opened_after_a_relay_restart_and_once_the_record_lapses() {
    let mut w = World::new();
    let never = Bytes([9; 16]);
    assert_eq!(
        w.commit(&w.phone, never),
        refused(&w.phone, never, Reason::Unknown)
    );
    assert_eq!(
        w.state_of(&w.mac, never),
        (SlotState::Ended, Some(Reason::Unknown))
    );

    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    w.restart();
    assert_eq!(
        w.state_of(&w.phone, slot),
        (SlotState::Ended, Some(Reason::Unknown))
    );
    assert_eq!(
        w.reveal(&w.phone, slot),
        refused(&w.phone, slot, Reason::Unknown)
    );

    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    w.out(&w.mac, Control::PairAbort { slot });
    w.advance(ENDED_KEPT_MS - STATUS_GAP_MS - 1);
    assert_eq!(
        w.state_of(&w.phone, slot),
        (SlotState::Ended, Some(Reason::Cancelled))
    );
    w.tick();
    assert_eq!(w.relay.slots_held(), 1, "kept for the hour");
    w.advance(1);
    w.tick();
    assert_eq!(w.relay.slots_held(), 0);
    assert_eq!(
        w.state_of(&w.phone, slot),
        (SlotState::Ended, Some(Reason::Unknown))
    );
}

#[test]
fn c_each_reason_in_its_case_expired_taken_cancelled_declined_disconnected_unpaired() {
    let w = World::new();
    let ended_as = |slot: Bytes<16>, who: &Dev| w.state_of(who, slot);

    let expired = w.open_slot(&w.mac);
    w.commit(&w.phone, expired);
    w.advance(SLOT_TTL_MS);
    w.tick();
    assert_eq!(
        ended_as(expired, &w.mac),
        (SlotState::Ended, Some(Reason::Expired))
    );

    let cancelled = w.open_slot(&w.mac);
    w.commit(&w.phone, cancelled);
    w.out(&w.phone, Control::PairAbort { slot: cancelled });
    assert_eq!(
        ended_as(cancelled, &w.mac),
        (SlotState::Ended, Some(Reason::Cancelled))
    );

    let declined = w.revealed();
    w.out(&w.mac, Control::PairDecline { slot: declined });
    assert_eq!(
        ended_as(declined, &w.phone),
        (SlotState::Ended, Some(Reason::Declined))
    );

    let disconnected = w.open_slot(&w.mac);
    w.commit(&w.phone, disconnected);
    w.leave(&w.phone, true);
    assert_eq!(
        ended_as(disconnected, &w.mac),
        (SlotState::Ended, Some(Reason::Disconnected))
    );

    // Taken: the slot paired, and its pair is stored. A party asking gets the pair;
    // a commit (anyone's) gets `taken`.
    let pair_id = w.paired();
    let paired = w.store.pair(&pair_id).unwrap().unwrap().slot;
    assert_eq!(
        w.commit(&w.other_phone, paired),
        refused(&w.other_phone, paired, Reason::Taken)
    );
    // Unpaired: that pair has since been unpaired.
    w.out(&w.phone, Control::Unpair { pair_id });
    assert_eq!(
        ended_as(paired, &w.mac),
        (SlotState::Ended, Some(Reason::Unpaired))
    );
    assert_eq!(
        w.commit(&w.other_phone, paired),
        refused(&w.other_phone, paired, Reason::Unpaired)
    );
}

// (D) Only the parties act on a slot, also after it ends.

#[test]
fn d_only_the_parties_act_on_a_slot_also_after_it_ends() {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    let third = &w.other_phone;
    let (_, confirm) = w.confirm_of(slot);
    for _ in 0..2 {
        assert_eq!(w.nonce(third, slot), refused(third, slot, Reason::Unknown));
        assert_eq!(w.reveal(third, slot), refused(third, slot, Reason::Unknown));
        assert_eq!(
            w.out(&w.other_mac, confirm.clone()),
            refused(&w.other_mac, slot, Reason::Unknown)
        );
        let unknown = state(third, slot, SlotState::Ended, Some(Reason::Unknown));
        w.advance(STATUS_GAP_MS);
        assert_eq!(
            w.out(third, Control::PairAbort { slot }),
            vec![unknown.clone()]
        );
        w.advance(STATUS_GAP_MS);
        assert_eq!(w.status(third, slot), vec![unknown.clone()]);
        assert_eq!(w.out(third, Control::PairDecline { slot }), vec![unknown]);
        // A Mac that isn't the slot's can't decline it either.
        assert_eq!(
            w.out(&w.other_mac, Control::PairDecline { slot }),
            vec![state(
                &w.other_mac,
                slot,
                SlotState::Ended,
                Some(Reason::Unknown)
            )]
        );
        if w.state_of(&w.mac, slot).0 == SlotState::Open {
            // Left as it was: the parties carry on, and then end it.
            assert_eq!(w.nonce(&w.mac, slot).len(), 1);
            assert_eq!(w.reveal(&w.phone, slot).len(), 1);
            w.out(&w.mac, Control::PairDecline { slot });
        }
    }
    assert_eq!(
        w.state_of(&w.phone, slot),
        (SlotState::Ended, Some(Reason::Declined))
    );
    assert!(w.store.all_pairs().is_empty());
}

#[test]
fn d_a_second_phones_commit_gets_taken_and_a_fresh_commit_to_a_committed_slot_since_expired_gets_expired(
) {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    assert_eq!(
        w.commit(&w.other_phone, slot),
        refused(&w.other_phone, slot, Reason::Taken)
    );
    w.advance(SLOT_TTL_MS);
    assert_eq!(
        w.commit(&w.other_phone, slot),
        vec![
            ended(&w.mac, slot, Reason::Expired),
            ended(&w.phone, slot, Reason::Expired),
            (
                w.other_phone.id(),
                Control::PairRefused {
                    slot,
                    reason: Reason::Expired
                }
            ),
        ]
    );
}

// (E) Lifetime.

#[test]
fn e_300_s_from_slot_until_the_first_commit() {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    w.advance(SLOT_TTL_MS - 1);
    assert_eq!(w.commit(&w.phone, slot).len(), 1, "taken just in time");

    let unused = w.open_slot(&w.mac);
    w.advance(SLOT_TTL_MS);
    // An uncommitted slot that runs out tells no one.
    assert!(w.tick().is_empty());
    assert_eq!(
        w.state_of(&w.mac, unused),
        (SlotState::Ended, Some(Reason::Expired))
    );
}

#[test]
fn e_a_slot_committed_just_before_it_runs_out_lasts_300_s_from_the_commit_and_both_sides_get_that_ttl_s(
) {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    w.advance(SLOT_TTL_MS - 1_000);
    let delivered = w.commit(&w.phone, slot);
    assert!(matches!(
        delivered.as_slice(),
        [(
            _,
            Control::PairCommit {
                ttl_s: Some(300),
                ..
            }
        )]
    ));
    w.advance(10_400);
    let delivered = w.nonce(&w.mac, slot);
    assert!(
        matches!(
            delivered.as_slice(),
            [(
                _,
                Control::PairNonce {
                    ttl_s: Some(290),
                    ..
                }
            )]
        ),
        "{delivered:?}"
    );
    w.reveal(&w.phone, slot);
    // The commit was 10.4 s ago: open until 300 s after it.
    w.advance(SLOT_TTL_MS - 10_400 - 1);
    assert!(w.tick().is_empty());
    w.advance(1);
    assert_eq!(
        w.tick(),
        vec![
            ended(&w.mac, slot, Reason::Expired),
            ended(&w.phone, slot, Reason::Expired)
        ]
    );
    assert!(w.tick().is_empty(), "told once");
}

#[test]
fn e_expiry_sends_pair_ended_to_both_parties_and_refuses_a_later_confirm() {
    let w = World::new();
    let slot = w.revealed();
    let (_, confirm) = w.confirm_of(slot);
    w.advance(SLOT_TTL_MS);
    // The confirm comes before the tick: the expiry is still taken first.
    assert_eq!(
        w.out(&w.mac, confirm.clone()),
        vec![
            ended(&w.mac, slot, Reason::Expired),
            ended(&w.phone, slot, Reason::Expired),
            (
                w.mac.id(),
                Control::PairRefused {
                    slot,
                    reason: Reason::Expired
                }
            ),
        ]
    );
    assert!(w.tick().is_empty());
    assert_eq!(
        w.out(&w.mac, confirm),
        refused(&w.mac, slot, Reason::Expired)
    );
    assert!(w.store.all_pairs().is_empty());
}

// (F) Disconnects.

#[test]
fn f_either_side_disconnecting_before_the_reveal_ends_the_slot() {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    // A replaced connection's leave isn't a disconnect.
    assert!(w.leave(&w.mac, false).is_empty());
    assert!(w.leave(&w.phone, false).is_empty());
    assert_eq!(w.state_of(&w.mac, slot), (SlotState::Open, None));
    assert_eq!(
        w.leave(&w.mac, true),
        vec![ended(&w.phone, slot, Reason::Disconnected)]
    );

    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    w.nonce(&w.mac, slot);
    assert_eq!(
        w.leave(&w.phone, true),
        vec![ended(&w.mac, slot, Reason::Disconnected)]
    );
    assert_eq!(
        w.reveal(&w.phone, slot),
        refused(&w.phone, slot, Reason::Disconnected)
    );
}

#[test]
fn f_a_commit_while_the_mac_is_offline_is_refused() {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    assert!(w.leave(&w.mac, true).is_empty(), "no phone to tell");
    assert_eq!(
        w.commit(&w.phone, slot),
        refused(&w.phone, slot, Reason::Disconnected)
    );
}

#[test]
fn f_a_disconnect_after_the_reveal_does_not_end_the_slot_and_the_mac_confirms_after_reconnecting() {
    let w = World::new();
    let slot = w.revealed();
    assert!(w.leave(&w.mac, true).is_empty());
    assert!(w.leave(&w.phone, true).is_empty());
    w.advance(60_000);
    assert_eq!(w.state_of(&w.mac, slot), (SlotState::Open, None));
    let (record, confirm) = w.confirm_of(slot);
    let out = w.out(&w.mac, confirm);
    assert_eq!(
        out.last(),
        Some(&(
            w.mac.id(),
            Control::PairConfirmed {
                pair_id: record.pair_id()
            }
        ))
    );
}

#[test]
fn f_a_new_slot_open_ends_the_macs_previous_slot_as_cancelled_and_tells_its_phone() {
    let w = World::new();
    let first = w.open_slot(&w.mac);
    w.commit(&w.phone, first);
    let out = w.out(&w.mac, Control::SlotOpen {});
    let [told, (to, Control::Slot { slot: second, .. })] = out.as_slice() else {
        panic!("{out:?}")
    };
    assert_eq!(told, &ended(&w.phone, first, Reason::Cancelled));
    assert_eq!(to, &w.mac.id());
    assert_ne!(*second, first);
    assert_eq!(
        w.state_of(&w.phone, first),
        (SlotState::Ended, Some(Reason::Cancelled))
    );
    // One slot open per Mac: an uncommitted one ends without a message.
    let third = w.open_slot(&w.mac);
    assert_eq!(
        w.state_of(&w.mac, *second),
        (SlotState::Ended, Some(Reason::Cancelled))
    );
    assert_eq!(w.state_of(&w.mac, third), (SlotState::Open, None));
    // Another Mac's slot is its own.
    let theirs = w.open_slot(&w.other_mac);
    assert_eq!(w.state_of(&w.mac, third), (SlotState::Open, None));
    assert_eq!(w.state_of(&w.other_mac, theirs), (SlotState::Open, None));
    // A phone can't open one.
    assert!(w.out(&w.phone, Control::SlotOpen {}).is_empty());
}

#[test]
fn f_slots_count_against_the_limit_when_opened_and_30_fit_in_an_hour() {
    let w = World::new();
    for _ in 0..30 {
        w.open_slot(&w.mac);
        w.advance(60_000);
    }
    let out = w.out(&w.mac, Control::SlotOpen {});
    let [(
        to,
        Control::ControlLimited {
            msg,
            slot: None,
            pair_id: None,
            peer: None,
            retry_ms,
        },
    )] = out.as_slice()
    else {
        panic!("{out:?}")
    };
    assert_eq!((to, msg.as_str()), (&w.mac.id(), "slot_open"));
    // The first slot was opened 30 minutes ago: its place frees in 30 more.
    assert_eq!(*retry_ms, 30 * 60_000);
    w.advance(*retry_ms);
    w.open_slot(&w.mac);
}

// (G) Abort and decline, the relay's part.

#[test]
fn g_abort_on_an_open_slot_ends_it_and_tells_the_other_party() {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    assert_eq!(
        w.out(&w.phone, Control::PairAbort { slot }),
        vec![
            ended(&w.mac, slot, Reason::Cancelled),
            state(&w.phone, slot, SlotState::Ended, Some(Reason::Cancelled)),
        ]
    );
    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    assert_eq!(
        w.out(&w.mac, Control::PairAbort { slot }),
        vec![
            ended(&w.phone, slot, Reason::Cancelled),
            state(&w.mac, slot, SlotState::Ended, Some(Reason::Cancelled)),
        ]
    );
}

#[test]
fn g_decline_ends_the_slot_and_the_phone_gets_pair_declined() {
    let w = World::new();
    let slot = w.revealed();
    // Only the Mac declines: the phone, a party, just learns the state.
    assert_eq!(
        w.out(&w.phone, Control::PairDecline { slot }),
        vec![state(&w.phone, slot, SlotState::Open, None)]
    );
    assert_eq!(
        w.out(&w.mac, Control::PairDecline { slot }),
        vec![
            (w.phone.id(), Control::PairDeclined { slot }),
            state(&w.mac, slot, SlotState::Ended, Some(Reason::Declined)),
        ]
    );
    // A second decline only gets the state.
    assert_eq!(
        w.out(&w.mac, Control::PairDecline { slot }),
        vec![state(
            &w.mac,
            slot,
            SlotState::Ended,
            Some(Reason::Declined)
        )]
    );
}

#[test]
fn g_pair_abort_and_pair_decline_always_get_a_pair_state_when_a_confirm_won_and_after_a_relay_restart(
) {
    let mut w = World::new();
    let pair_id = w.confirmed();
    let pair = w.store.pair(&pair_id).unwrap().unwrap();
    let slot = pair.slot;
    for restart in [false, true] {
        if restart {
            w.restart();
        }
        w.advance(STATUS_GAP_MS);
        let paired = crate::pairing::relay::paired_message(&pair);
        assert_eq!(
            w.out(&w.phone, Control::PairAbort { slot }),
            vec![
                (w.phone.id(), paired),
                state(&w.phone, slot, SlotState::Paired, None),
            ]
        );
        let confirmed = (w.mac.id(), Control::PairConfirmed { pair_id });
        let paired_state = state(&w.mac, slot, SlotState::Paired, None);
        assert_eq!(
            w.out(&w.mac, Control::PairAbort { slot }),
            vec![confirmed.clone(), paired_state.clone()]
        );
        assert_eq!(
            w.out(&w.mac, Control::PairDecline { slot }),
            vec![confirmed, paired_state]
        );
    }
    // The pair stands.
    assert!(w.store.pair(&pair_id).unwrap().is_some());
}

#[test]
fn g_a_pair_abort_sent_within_5_s_of_a_pair_status_is_control_limited_and_takes_effect_when_re_sent(
) {
    let w = World::new();
    let slot = w.open_slot(&w.mac);
    w.commit(&w.phone, slot);
    w.status(&w.phone, slot);
    w.advance(2_000);
    assert_eq!(
        w.out(&w.phone, Control::PairAbort { slot }),
        vec![(
            w.phone.id(),
            Control::ControlLimited {
                msg: "pair_abort".into(),
                slot: Some(slot),
                pair_id: None,
                peer: None,
                retry_ms: 3_000
            }
        )]
    );
    // Unprocessed: still open, and the Mac's own status isn't held up by the phone's.
    assert_eq!(
        w.status(&w.mac, slot),
        vec![state(&w.mac, slot, SlotState::Open, None)]
    );
    w.advance(3_000);
    assert_eq!(
        w.out(&w.phone, Control::PairAbort { slot }),
        vec![
            ended(&w.mac, slot, Reason::Cancelled),
            state(&w.phone, slot, SlotState::Ended, Some(Reason::Cancelled)),
        ]
    );
}

// (H) Confirm, the relay's part.

#[test]
fn h_a_repeated_identical_pair_confirm_gets_pair_confirmed_again_also_after_the_slot_has_gone() {
    let mut w = World::new();
    let slot = w.revealed();
    let (record, confirm) = w.confirm_of(slot);
    let pair_id = record.pair_id();
    w.out(&w.mac, confirm.clone());
    let again = vec![(w.mac.id(), Control::PairConfirmed { pair_id })];
    assert_eq!(w.out(&w.mac, confirm.clone()), again);
    w.advance(ENDED_KEPT_MS);
    w.tick();
    assert_eq!(w.relay.slots_held(), 0);
    assert_eq!(w.out(&w.mac, confirm.clone()), again);
    w.restart();
    let o = w.send(&w.mac, confirm);
    assert_eq!((o.out, o.refresh), (again, vec![]));
    assert_eq!(w.store.all_pairs().len(), 1);
}

#[test]
fn h_a_refused_confirm_means_the_relay_holds_no_such_pair() {
    let w = World::new();
    let slot = w.revealed();
    w.out(&w.mac, Control::PairDecline { slot });
    let (record, confirm) = w.confirm_of(slot);
    assert_eq!(
        w.out(&w.mac, confirm),
        refused(&w.mac, slot, Reason::Declined)
    );
    assert!(w.store.pair(&record.pair_id()).unwrap().is_none());
}

#[test]
fn h_a_record_naming_another_phone_than_the_committed_one_is_refused_taken() {
    let w = World::new();
    let slot = w.revealed();
    let rec = record(&w.mac, &w.other_phone, slot, w.now());
    let msg = Control::PairConfirm {
        record: Box::new(rec),
        sig_m: rec.sign_m(&w.mac.key),
        sig_p: rec.sign_p(&w.other_phone.key),
    };
    assert_eq!(w.out(&w.mac, msg), refused(&w.mac, slot, Reason::Taken));
    assert!(w.store.all_pairs().is_empty());
}

#[test]
fn a_confirm_and_an_abort_can_t_both_take_effect() {
    for _ in 0..50 {
        let w = Arc::new(World::new());
        let slot = w.revealed();
        let (record, confirm) = w.confirm_of(slot);
        let w2 = w.clone();
        let aborter = std::thread::spawn(move || w2.out(&w2.phone, Control::PairAbort { slot }));
        let confirmed = w.out(&w.mac, confirm);
        let aborted = aborter.join().unwrap();
        let stored = w.store.pair(&record.pair_id()).unwrap().is_some();
        let state_answer = aborted.last().unwrap().1.clone();
        if stored {
            assert!(matches!(
                state_answer,
                Control::PairState {
                    state: SlotState::Paired,
                    ..
                }
            ));
        } else {
            assert_eq!(confirmed, refused(&w.mac, slot, Reason::Cancelled));
            assert!(matches!(
                state_answer,
                Control::PairState {
                    state: SlotState::Ended,
                    reason: Some(Reason::Cancelled),
                    ..
                }
            ));
        }
    }
}

// (K) Unpair, the relay's part.

#[test]
fn k_unpair_works_from_either_side() {
    let w = World::new();
    for (from, to) in [(&w.phone, &w.mac), (&w.mac, &w.phone)] {
        let pair_id = w.paired();
        // Not a party: nothing.
        assert_eq!(
            w.send(&w.other_phone, Control::Unpair { pair_id }),
            ControlOutcome::default()
        );
        let o = w.send(from, Control::Unpair { pair_id });
        assert_eq!(o.out, vec![(to.id(), Control::Unpair { pair_id })]);
        assert_eq!(o.refresh, vec![w.mac.id(), w.phone.id()]);
        assert!(w.store.pair(&pair_id).unwrap().is_none());
        // Again: nothing left to do.
        assert_eq!(
            w.send(from, Control::Unpair { pair_id }),
            ControlOutcome::default()
        );
    }
}

#[test]
fn k_a_replayed_old_unpair_leaves_a_newer_pair_alone() {
    let w = World::new();
    let old = w.paired();
    w.out(&w.phone, Control::Unpair { pair_id: old });
    w.advance(1_000);
    let new = w.paired();
    assert_ne!(old, new);
    assert_eq!(
        w.send(&w.phone, Control::Unpair { pair_id: old }),
        ControlOutcome::default()
    );
    assert!(w.store.pair(&new).unwrap().is_some());
}

// (L) Pairing again, the relay's part.

#[test]
fn l_at_most_one_acked_pair_per_mac_key_and_phone_key_and_the_old_stays_until_the_ack() {
    let w = World::new();
    let old = w.paired();
    w.advance(1_000);
    let new = w.confirmed();
    assert_eq!(
        w.store.all_pairs().len(),
        2,
        "the old pair stays until the ack"
    );
    let o = w.send(&w.phone, Control::PairedAck { pair_id: new });
    let replaced = Control::PairReplaced {
        old_pair_id: old,
        pair_id: new,
    };
    assert_eq!(
        o.out,
        vec![(w.mac.id(), replaced.clone()), (w.phone.id(), replaced)]
    );
    assert_eq!(o.refresh, vec![w.mac.id(), w.phone.id()]);
    let left = w.store.all_pairs();
    assert_eq!(left.len(), 1);
    assert!(left[0].acked && left[0].pair_id == new);
    // A repeated ack replaces nothing more.
    assert_eq!(
        w.send(&w.phone, Control::PairedAck { pair_id: new }),
        ControlOutcome::default()
    );
}

#[test]
fn l_a_declined_second_attempt_leaves_the_old_pair() {
    let w = World::new();
    let old = w.paired();
    let slot = w.revealed();
    w.out(&w.mac, Control::PairDecline { slot });
    let left = w.store.all_pairs();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].pair_id, old);
}

#[test]
fn l_paired_is_re_sent_on_login_until_the_phone_acks() {
    let w = World::new();
    let acked = w.paired();
    w.advance(1_000);
    let pending = w.confirmed();
    let pair = w.store.pair(&pending).unwrap().unwrap();
    let on_login = w.relay.on_login(&w.store, &w.phone.who);
    assert_eq!(on_login, vec![crate::pairing::relay::paired_message(&pair)]);
    assert!(w.relay.on_login(&w.store, &w.mac.who).is_empty());
    w.out(&w.phone, Control::PairedAck { pair_id: pending });
    assert!(w.relay.on_login(&w.store, &w.phone.who).is_empty());
    assert!(w.store.pair(&acked).unwrap().is_none());
}

#[test]
fn an_unreadable_or_unknown_message_does_nothing() {
    let w = World::new();
    let head = ControlHead {
        t: "pair_commit".into(),
        slot: None,
        pair_id: None,
        peer: None,
    };
    let o = w
        .relay
        .control(
            &w.store,
            &w.phone.who,
            &head,
            "{\"v\":1,\"t\":\"pair_commit\"}",
            0,
        )
        .unwrap();
    assert_eq!(o, ControlOutcome::default());
    let head = ControlHead {
        t: "pair_status".into(),
        slot: None,
        pair_id: None,
        peer: None,
    };
    let o = w
        .relay
        .control(
            &w.store,
            &w.phone.who,
            &head,
            "{\"v\":1,\"t\":\"pair_status\"}",
            0,
        )
        .unwrap();
    assert_eq!(o, ControlOutcome::default());
}
