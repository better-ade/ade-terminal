//! The Mac's side of pairing, run against the relay's (`RelayPairing` over an in-memory
//! store) and a test phone that does the phone's crypto. Each test is named after its
//! line in the spec's Verification > Tests > Pairing list; the letter is the story's item.

use std::sync::Arc;
use std::time::Duration;

use ed25519_dalek::SigningKey;
use rand::RngCore;
use relay_protocol::{
    commit_hash, open, pair_keys, parse_pair_code, sas_code, seal, Bytes, Control, ControlHead,
    DeviceKey, PairCode, PairId, PairKeys, Reason, RecordFields, Role, SasInputs, Sealed,
    SlotState, PAIR_COMMIT_LABEL, PAIR_NONCE_LABEL, PAIR_REVEAL_LABEL,
};

use super::{
    MacPairEvent, MacPairState, MacPairStore, MacPairing, MemoryMacPairStore, Rejection,
    ASK_EVERY_MS, PHONE_NAME_FALLBACK, SLOT_TTL_MS, STATUS_GAP_MS,
};
use crate::memory_store::MemoryStore;
use crate::{Clock, ControlHandler, Identity, Limits, ManualClock, Outbound, PairDirectory, Store};

const RELAY: &str = "wss://relay.example";

fn random32() -> [u8; 32] {
    let mut b = [0; 32];
    rand::rngs::OsRng.fill_bytes(&mut b);
    b
}

/// How the test phone spoils its part, for the refusals.
#[derive(Clone, Copy, Default)]
struct Spoil {
    wrong_secret: bool,
    reveal_mismatch: bool,
    bad_sig_p: bool,
}

/// One pairing in progress on the test phone.
struct PhoneAttempt {
    code: PairCode,
    keys: PairKeys,
    n_p: [u8; 32],
    n_m: Option<[u8; 32]>,
}

struct Phone {
    key: SigningKey,
    who: Identity,
    statics: [u8; 32],
    name: Vec<u8>,
    online: bool,
    inbox: Vec<Control>,
    attempt: Option<PhoneAttempt>,
    spoil: Spoil,
}

impl Phone {
    fn new(seed: u8) -> Self {
        let key = SigningKey::from_bytes(&[seed; 32]);
        Phone {
            who: Identity {
                id: Bytes(key.verifying_key().to_bytes()),
                role: Role::Phone,
            },
            key,
            statics: [seed.wrapping_add(100); 32],
            name: b"Ana's iPhone".to_vec(),
            online: true,
            inbox: Vec::new(),
            attempt: None,
            spoil: Spoil::default(),
        }
    }

    fn id(&self) -> DeviceKey {
        self.who.id
    }

    fn sas(&self) -> String {
        let a = self.attempt.as_ref().expect("an attempt");
        sas_code(&SasInputs {
            slot: a.code.slot,
            i_m: a.code.id,
            s_m: a.code.x,
            i_p: self.id().0,
            s_p: self.statics,
            n_m: a.n_m.expect("the nonce"),
            n_p: a.n_p,
            s: a.code.s,
        })
    }
}

struct Net {
    store: MemoryStore,
    relay: RelayPairing,
    clock: Arc<ManualClock>,
    book: Arc<MemoryMacPairStore>,
    mac: MacPairing,
    mac_who: Identity,
    mac_online: bool,
    /// Drop what the Mac sends without it knowing (a dying socket).
    mac_socket_dying: bool,
    events: Vec<MacPairEvent>,
    phone: Phone,
}

use super::RelayPairing;

fn mac_key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

impl Net {
    fn new() -> Self {
        Self::with_book(Arc::new(MemoryMacPairStore::default()), mac_key(1))
    }

    fn with_book(book: Arc<MemoryMacPairStore>, key: SigningKey) -> Self {
        let clock = Arc::new(ManualClock::new());
        let mac = MacPairing::new(RELAY, key, [201; 32], "Studio Mac", book.clone());
        let mac_who = Identity {
            id: mac.id(),
            role: Role::Mac,
        };
        let net = Net {
            store: MemoryStore::default(),
            relay: RelayPairing::new(&Limits::default(), clock.clone()),
            clock,
            book,
            mac,
            mac_who,
            mac_online: false,
            mac_socket_dying: false,
            events: Vec::new(),
            phone: Phone::new(2),
        };
        net.store
            .register(&net.mac_who.id, Role::Mac, net.now())
            .unwrap();
        net.store
            .register(&net.phone.id(), Role::Phone, net.now())
            .unwrap();
        net
    }

    fn now(&self) -> u64 {
        self.clock.now_ms()
    }

    fn advance(&self, ms: u64) {
        self.clock.advance(Duration::from_millis(ms));
    }

    fn take_events(&mut self) -> Vec<MacPairEvent> {
        std::mem::take(&mut self.events)
    }

    /// Sends what the Mac sends; collects what it shows.
    fn run(&mut self, out: super::MacPairOut) {
        self.events.extend(out.events);
        for msg in out.send {
            if self.mac_online && !self.mac_socket_dying {
                let who = self.mac_who;
                self.relay_gets(&who, msg);
            }
        }
    }

    fn relay_gets(&mut self, from: &Identity, msg: Control) {
        let text = msg.to_json();
        let head = ControlHead::read(&text).unwrap();
        let o = self
            .relay
            .control(&self.store, from, &head, &text, self.now())
            .unwrap();
        self.deliver(o.out);
    }

    fn deliver(&mut self, out: Vec<Outbound>) {
        for (to, msg) in out {
            if to == self.mac_who.id && self.mac_online && !self.mac_socket_dying {
                let o = self.mac.on_control(&msg, self.now());
                self.run(o);
            } else if to == self.phone.id() && self.phone.online {
                self.phone.inbox.push(msg);
            }
        }
    }

    /// The Mac logs in: the relay's `welcome`, as the store lists its pairs.
    fn mac_logs_in(&mut self) {
        self.mac_online = true;
        self.mac_socket_dying = false;
        let pairs = self.store.peers_of(&self.mac_who.id).unwrap();
        let o = self.mac.on_control(
            &Control::Welcome {
                pairs,
                online: vec![],
            },
            self.now(),
        );
        self.run(o);
    }

    /// The Mac logs in, and all it sends after `welcome` is lost: what it sent.
    fn welcome_sends(&mut self) -> Vec<Control> {
        self.mac_online = true;
        self.mac_socket_dying = false;
        let pairs = self.store.peers_of(&self.mac_who.id).unwrap();
        let o = self.mac.on_control(
            &Control::Welcome {
                pairs,
                online: vec![],
            },
            self.now(),
        );
        self.events.extend(o.events);
        o.send
    }

    fn mac_leaves(&mut self) {
        self.mac_online = false;
        self.mac_socket_dying = false;
        let o = self
            .relay
            .on_leave(&self.store, &self.mac_who, true)
            .unwrap();
        self.deliver(o.out);
        self.mac.on_disconnect();
    }

    fn phone_leaves(&mut self) {
        self.phone.online = false;
        let who = self.phone.who;
        let o = self.relay.on_leave(&self.store, &who, true).unwrap();
        self.deliver(o.out);
    }

    fn phone_logs_in(&mut self) {
        self.phone.online = true;
        let msgs = self.relay.on_login(&self.store, &self.phone.who);
        self.phone.inbox.extend(msgs);
    }

    fn phone_sends(&mut self, msg: Control) {
        if self.phone.online {
            let who = self.phone.who;
            self.relay_gets(&who, msg);
        }
    }

    fn relay_ticks(&mut self) {
        let out = self.relay.tick(self.now());
        self.deliver(out);
    }

    fn mac_ticks(&mut self) {
        let o = self.mac.tick(self.now());
        self.run(o);
    }

    fn phone_inbox(&mut self) -> Vec<Control> {
        std::mem::take(&mut self.phone.inbox)
    }

    /// ADE opens its pairing view: the code it shows.
    fn open_view(&mut self) -> String {
        let o = self.mac.open_view(self.now());
        self.run(o);
        self.last_code().expect("a code shown")
    }

    fn last_code(&self) -> Option<String> {
        self.events.iter().rev().find_map(|e| match e {
            MacPairEvent::ShowCode(code) => Some(code.clone()),
            _ => None,
        })
    }

    fn close_view(&mut self) {
        let o = self.mac.close_view(self.now());
        self.run(o);
    }

    /// The phone scans `code` and commits.
    fn phone_commits(&mut self, code: &str) {
        let mut code = parse_pair_code(code).unwrap();
        if self.phone.spoil.wrong_secret {
            code.s = random32();
        }
        let keys = pair_keys(&code.s, &code.slot);
        let n_p = random32();
        let h = commit_hash(
            &self.phone.id().0,
            &self.phone.statics,
            &self.phone.name,
            &n_p,
        );
        let slot = Bytes(code.slot);
        self.phone.attempt = Some(PhoneAttempt {
            code,
            keys,
            n_p,
            n_m: None,
        });
        self.phone_sends(Control::PairCommit {
            slot,
            sealed: Sealed(seal(&keys.pm, PAIR_COMMIT_LABEL, &[&h])),
            ttl_s: None,
        });
    }

    /// The phone reads `pair_nonce` and reveals.
    fn phone_reveals(&mut self) {
        let inbox = self.phone_inbox();
        let Some(Control::PairNonce { sealed, .. }) = inbox
            .iter()
            .find(|m| matches!(m, Control::PairNonce { .. }))
            .cloned()
        else {
            panic!("no pair_nonce: {inbox:?}")
        };
        let spoil = self.phone.spoil;
        let a = self.phone.attempt.as_mut().unwrap();
        let n_m = open(&a.keys.mp, &sealed.0, PAIR_NONCE_LABEL, 1).expect("opens")[0].clone();
        a.n_m = Some(n_m.try_into().unwrap());
        let slot = Bytes(a.code.slot);
        let fields = RecordFields {
            mac_id: Bytes(a.code.id),
            mac_static: Bytes(a.code.x),
            phone_id: self.phone.who.id,
            phone_static: Bytes(self.phone.statics),
            slot,
            paired_at: 0,
        };
        let signer = if spoil.bad_sig_p {
            SigningKey::from_bytes(&[77; 32])
        } else {
            self.phone.key.clone()
        };
        let sig_p = fields.sign_p(&signer);
        let n_p = if spoil.reveal_mismatch {
            random32()
        } else {
            a.n_p
        };
        let sealed = seal(
            &a.keys.pm,
            PAIR_REVEAL_LABEL,
            &[
                &self.phone.who.id.0,
                &self.phone.statics,
                &self.phone.name,
                &n_p,
                &sig_p.0,
            ],
        );
        self.phone_sends(Control::PairReveal {
            slot,
            sealed: Sealed(sealed),
        });
    }

    /// The 6 digits ADE shows, and the phone's name.
    fn mac_sas(&self) -> Option<(String, String)> {
        self.events.iter().rev().find_map(|e| match e {
            MacPairEvent::ShowSas { code, phone_name } => Some((code.clone(), phone_name.clone())),
            _ => None,
        })
    }

    fn confirm(&mut self) {
        let o = self.mac.confirm(self.now());
        self.run(o);
    }

    /// The phone checks `paired` as in step 8 and acks it; its own `pair_id`.
    fn phone_acks(&mut self) -> PairId {
        let pair_id = self.phone_checks_paired();
        self.phone_sends(Control::PairedAck { pair_id });
        pair_id
    }

    fn phone_checks_paired(&mut self) -> PairId {
        let inbox = self.phone_inbox();
        let Some(Control::Paired {
            record,
            sig_m,
            pair_id,
        }) = inbox
            .iter()
            .rev()
            .find(|m| matches!(m, Control::Paired { .. }))
            .cloned()
        else {
            panic!("no paired: {inbox:?}")
        };
        let a = self.phone.attempt.as_ref().unwrap();
        assert_eq!(record.phone_id, self.phone.id());
        assert_eq!(record.phone_static.0, self.phone.statics);
        assert_eq!(
            (record.mac_id.0, record.mac_static.0),
            (a.code.id, a.code.x)
        );
        assert_eq!(record.slot.0, a.code.slot);
        assert!(record.verify_m(&sig_m));
        assert_eq!(record.pair_id(), pair_id);
        record.pair_id()
    }

    /// Steps 1 to 7: the code compared, nothing confirmed yet.
    fn up_to_the_sas(&mut self) -> Bytes<16> {
        let code = self.open_view();
        self.phone_commits(&code);
        self.phone_reveals();
        Bytes(self.phone.attempt.as_ref().unwrap().code.slot)
    }

    /// A whole pairing, acked: the pair's id.
    fn pair(&mut self) -> PairId {
        self.up_to_the_sas();
        self.confirm();
        self.phone_acks()
    }

    fn mac_pairs(&self) -> Vec<PairId> {
        self.mac.book().pairs.iter().map(|p| p.pair_id).collect()
    }

    fn mac_pending(&self) -> Vec<PairId> {
        self.mac.book().pending.iter().map(|p| p.pair_id).collect()
    }

    fn stored(&self) -> Vec<(PairId, bool)> {
        self.store
            .all_pairs()
            .iter()
            .map(|p| (p.pair_id, p.acked))
            .collect()
    }

    fn shown(&self, f: impl Fn(&MacPairEvent) -> bool) -> bool {
        self.events.iter().any(f)
    }
}

fn ended(slot: Bytes<16>, reason: Reason) -> Control {
    Control::PairEnded { slot, reason }
}

// (A) Steps 1 to 8 as the relay and the Mac run them.

#[test]
fn a_the_right_secret_pairs() {
    let mut n = Net::new();
    n.mac_logs_in();
    let code = n.open_view();
    let parsed = parse_pair_code(&code).unwrap();
    assert_eq!(parsed.relay, RELAY);
    assert_eq!(parsed.id, n.mac_who.id.0);
    assert_eq!(parsed.x, [201; 32]);
    assert_eq!(parsed.name.as_deref(), Some("Studio Mac"));
    n.phone_commits(&code);
    n.phone_reveals();
    let (digits, name) = n.mac_sas().expect("the code shown");
    assert_eq!(digits, n.phone.sas(), "both sides show one code");
    assert_eq!(name, "Ana's iPhone");
    assert!(n.stored().is_empty(), "nothing before the confirm");
    n.confirm();
    let pair_id = n.phone_acks();
    assert_eq!(n.stored(), vec![(pair_id, true)]);
    assert_eq!(n.mac_pairs(), vec![pair_id]);
    assert!(n.mac_pending().is_empty());
    let pair = &n.mac.book().pairs[0];
    assert_eq!(
        (pair.record.phone_id, pair.phone_name.as_str()),
        (n.phone.id(), "Ana's iPhone")
    );
    assert!(n.shown(|e| matches!(e, MacPairEvent::Paired { pair_id: p, .. } if *p == pair_id)));
}

#[test]
fn a_nothing_pairs_without_the_macs_confirm() {
    let mut n = Net::new();
    n.mac_logs_in();
    let slot = n.up_to_the_sas();
    n.advance(SLOT_TTL_MS);
    n.relay_ticks();
    assert!(n.shown(|e| *e
        == MacPairEvent::Ended {
            slot,
            reason: Reason::Expired
        }));
    assert!(n.phone_inbox().contains(&ended(slot, Reason::Expired)));
    // ADE's confirm view closed with the expiry: a late confirm does nothing.
    n.confirm();
    assert!(n.stored().is_empty());
    assert!(n.mac.book().pairs.is_empty() && n.mac.book().pending.is_empty());
}

// (B) Refusals the Mac makes: it shows no code, stores nothing and aborts.

fn refused_on_the_mac(spoil: Spoil, rejection: Rejection) {
    let mut n = Net::new();
    n.mac_logs_in();
    n.phone.spoil = spoil;
    let first = n.open_view();
    n.phone_commits(&first);
    if !spoil.wrong_secret {
        n.phone_reveals();
    }
    let slot = Bytes(parse_pair_code(&first).unwrap().slot);
    assert!(n.shown(|e| *e == MacPairEvent::Rejected(rejection)));
    assert!(n.mac_sas().is_none(), "no code shown");
    assert!(n.phone_inbox().contains(&ended(slot, Reason::Cancelled)));
    assert!(n.stored().is_empty());
    assert!(n.mac.book().pending.is_empty());
    // A new code is drawn on a new slot.
    let second = n.last_code().unwrap();
    assert_ne!(parse_pair_code(&second).unwrap().slot, slot.0);
    // And it pairs, with a phone that plays fair.
    n.phone.spoil = Spoil::default();
    n.phone_commits(&second);
    n.phone_reveals();
    n.confirm();
    n.phone_acks();
    assert_eq!(n.stored().len(), 1);
}

#[test]
fn b_refused_a_wrong_secret() {
    refused_on_the_mac(
        Spoil {
            wrong_secret: true,
            ..Spoil::default()
        },
        Rejection::WrongSecret,
    );
}

#[test]
fn b_refused_a_reveal_that_doesnt_match_its_commit() {
    refused_on_the_mac(
        Spoil {
            reveal_mismatch: true,
            ..Spoil::default()
        },
        Rejection::RevealMismatch,
    );
}

#[test]
fn b_refused_a_bad_sig_p_on_the_mac() {
    refused_on_the_mac(
        Spoil {
            bad_sig_p: true,
            ..Spoil::default()
        },
        Rejection::BadPhoneSignature,
    );
}

// (E) Lifetime, the Mac's part: no message ends a slot no phone committed to, so the
// Mac counts down its own `ttl_s` and redraws the code when it runs out.

#[test]
fn e_an_unscanned_code_is_redrawn_when_its_slot_runs_out() {
    let mut n = Net::new();
    n.mac_logs_in();
    let first = n.open_view();
    n.advance(SLOT_TTL_MS - 1);
    n.mac_ticks();
    assert_eq!(n.last_code(), Some(first.clone()), "still the first code");
    n.advance(1);
    n.mac_ticks();
    let second = n.last_code().unwrap();
    assert_ne!(second, first, "a new code once the slot ran out");
    // The old code is dead; the new one pairs.
    n.phone_commits(&first);
    let slot = Bytes(parse_pair_code(&first).unwrap().slot);
    assert!(n.phone_inbox().contains(&Control::PairRefused {
        slot,
        reason: Reason::Expired
    }));
    n.phone_commits(&second);
    n.phone_reveals();
    n.confirm();
    let pair_id = n.phone_acks();
    assert_eq!(n.mac_pairs(), vec![pair_id]);
}

#[test]
fn e_a_committed_code_is_not_redrawn() {
    let mut n = Net::new();
    n.mac_logs_in();
    let code = n.open_view();
    n.advance(SLOT_TTL_MS - 1000);
    n.phone_commits(&code);
    n.advance(1000);
    n.mac_ticks();
    assert_eq!(n.last_code(), Some(code), "the commit holds the slot");
    n.phone_reveals();
    n.confirm();
    n.phone_acks();
    assert_eq!(n.mac_pairs().len(), 1);
}

// (F) Disconnects, the Mac's part.

#[test]
fn f_a_disconnect_after_the_reveal_does_not_end_the_slot_and_the_mac_confirms_after_reconnecting() {
    let mut n = Net::new();
    n.mac_logs_in();
    n.up_to_the_sas();
    n.mac_leaves();
    n.advance(30_000);
    n.mac_logs_in();
    assert!(n.phone_inbox().is_empty(), "nothing ended");
    n.confirm();
    let pair_id = n.phone_acks();
    assert_eq!(n.mac_pairs(), vec![pair_id]);
}

#[test]
fn f_the_phone_leaving_before_the_reveal_ends_the_macs_attempt() {
    let mut n = Net::new();
    n.mac_logs_in();
    let code = n.open_view();
    n.phone_commits(&code);
    let slot = Bytes(parse_pair_code(&code).unwrap().slot);
    n.phone_inbox();
    n.phone_leaves();
    assert!(n.shown(|e| *e
        == MacPairEvent::Ended {
            slot,
            reason: Reason::Disconnected
        }));
    // The view is closed: nothing to abort.
    n.close_view();
    n.phone_logs_in();
    assert!(n.phone_inbox().is_empty());
}

// (G) Abort and decline, the Mac's part.

#[test]
fn g_closing_the_view_before_the_reveal_aborts_and_after_it_declines() {
    let mut n = Net::new();
    n.mac_logs_in();
    let code = n.open_view();
    n.phone_commits(&code);
    let slot = Bytes(parse_pair_code(&code).unwrap().slot);
    n.close_view();
    assert!(n.phone_inbox().contains(&ended(slot, Reason::Cancelled)));

    let slot = n.up_to_the_sas();
    n.close_view();
    assert!(n.phone_inbox().contains(&Control::PairDeclined { slot }));
    assert!(n.stored().is_empty());
    // Both were answered with pair_state: nothing is re-sent at the next welcome.
    n.mac_leaves();
    n.mac_logs_in();
    assert!(n.phone_inbox().is_empty());
}

#[test]
fn g_closing_the_view_after_the_user_confirmed_sends_no_decline_and_the_pair_completes() {
    let mut n = Net::new();
    n.mac_logs_in();
    n.up_to_the_sas();
    // The confirm is lost, and the view is closed.
    n.mac_socket_dying = true;
    n.confirm();
    n.close_view();
    n.mac_leaves();
    n.mac_logs_in();
    let pair_id = n.phone_acks();
    assert_eq!(n.mac_pairs(), vec![pair_id]);
    assert!(!n
        .phone
        .inbox
        .iter()
        .any(|m| matches!(m, Control::PairDeclined { .. })));
}

#[test]
fn g_ade_reconnecting_without_the_reveal_aborts_the_old_slot_and_the_phone_learns_at_once() {
    let mut n = Net::new();
    n.mac_logs_in();
    let code = n.open_view();
    n.phone_commits(&code);
    let old = Bytes(parse_pair_code(&code).unwrap().slot);
    // The reveal is lost on the Mac's dying socket; the relay marked it delivered.
    n.mac_socket_dying = true;
    n.phone_reveals();
    n.mac_leaves();
    assert!(
        n.phone_inbox().is_empty(),
        "revealed: the leave ends nothing"
    );
    n.mac_logs_in();
    assert_eq!(n.phone_inbox(), vec![ended(old, Reason::Cancelled)]);
    let new = n.last_code().unwrap();
    assert_ne!(parse_pair_code(&new).unwrap().slot, old.0);
    assert!(n.mac_sas().is_none());
}

#[test]
fn g_a_lost_pair_decline_is_re_sent_after_each_welcome_until_pair_state_answers() {
    let mut n = Net::new();
    n.mac_logs_in();
    let slot = n.up_to_the_sas();
    n.mac_socket_dying = true;
    n.close_view();
    n.mac_leaves();
    assert!(n.phone_inbox().is_empty(), "lost");
    // The next welcome sends it again, and it is lost again.
    assert_eq!(n.welcome_sends(), vec![Control::PairDecline { slot }]);
    n.mac_leaves();
    // The one after sends it again; it reaches the relay but its answer is lost.
    let sent = n.welcome_sends();
    assert_eq!(sent, vec![Control::PairDecline { slot }]);
    n.mac_socket_dying = true;
    let who = n.mac_who;
    n.relay_gets(&who, sent[0].clone());
    assert_eq!(n.phone_inbox(), vec![Control::PairDeclined { slot }]);
    n.mac_leaves();
    // Sent again, and answered: a pair_state for an ended slot.
    n.mac_logs_in();
    assert!(n.phone_inbox().is_empty(), "the phone hears it once");
    n.mac_leaves();
    // Once a pair_state came, it stops.
    assert!(n.welcome_sends().is_empty());
}

#[test]
fn g_a_pair_abort_sent_within_5_s_of_a_pair_status_is_re_sent_after_retry_ms_and_takes_effect() {
    let mut n = Net::new();
    n.mac_logs_in();
    let code = n.open_view();
    n.phone_commits(&code);
    let slot = Bytes(parse_pair_code(&code).unwrap().slot);
    n.phone_inbox();
    let who = n.mac_who;
    n.relay_gets(&who, Control::PairStatus { slot });
    n.advance(1_000);
    n.close_view();
    assert!(n.phone_inbox().is_empty(), "limited, not taken");
    n.advance(3_999);
    n.mac_ticks();
    assert!(n.phone_inbox().is_empty());
    n.advance(1);
    n.mac_ticks();
    assert_eq!(n.phone_inbox(), vec![ended(slot, Reason::Cancelled)]);
    n.advance(10_000);
    n.mac_ticks();
    assert!(n.phone_inbox().is_empty(), "sent once");
}

// (H) Confirm, the Mac's part.

#[test]
fn h_the_mac_saves_its_pending_pair_before_sending_pair_confirm() {
    let mut n = Net::new();
    n.mac_logs_in();
    n.up_to_the_sas();
    n.book.fail_saves(true);
    let o = n.mac.confirm(n.now());
    assert!(o.send.is_empty(), "no confirm without a saved pending pair");
    assert_eq!(o.events, vec![MacPairEvent::StateError]);
    n.book.fail_saves(false);
    let o = n.mac.confirm(n.now());
    let [Control::PairConfirm { record, .. }] = o.send.as_slice() else {
        panic!("{:?}", o.send)
    };
    let saved = n.book.saved();
    let book = &saved[&(RELAY.to_string(), n.mac_who.id)];
    assert_eq!(book.pending.len(), 1);
    assert_eq!(book.pending[0].pair_id, record.pair_id());
    assert_eq!(book.pending[0].phone_name, "Ana's iPhone");
    assert_eq!(book.pending[0].code, n.phone.sas());
}

#[test]
fn h_a_pair_confirm_lost_on_a_dying_socket_is_re_sent_after_the_reconnect_and_pairs_before_the_slot_runs_out(
) {
    let mut n = Net::new();
    n.mac_logs_in();
    n.up_to_the_sas();
    n.mac_socket_dying = true;
    n.confirm();
    n.mac_leaves();
    assert!(n.stored().is_empty());
    // A relaunch: a new MacPairing over the same saved state.
    n.mac = MacPairing::new(RELAY, mac_key(1), [201; 32], "Studio Mac", n.book.clone());
    assert_eq!(n.mac_pending().len(), 1);
    n.advance(SLOT_TTL_MS - 60_000);
    n.mac_logs_in();
    let pair_id = n.phone_acks();
    assert_eq!(n.mac_pairs(), vec![pair_id]);
    assert!(n.mac_pending().is_empty());
}

#[test]
fn h_a_pending_confirm_is_re_sent_every_60_s_while_connected() {
    let mut n = Net::new();
    n.mac_logs_in();
    n.up_to_the_sas();
    n.mac_socket_dying = true;
    n.confirm();
    n.mac_socket_dying = false;
    n.advance(ASK_EVERY_MS - 1);
    n.mac_ticks();
    assert!(n.stored().is_empty());
    n.advance(1);
    n.mac_ticks();
    assert_eq!(n.stored().len(), 1);
    assert_eq!(n.mac_pairs().len(), 1);
    n.advance(ASK_EVERY_MS);
    n.mac_ticks();
    assert!(
        n.phone_inbox()
            .iter()
            .filter(|m| matches!(m, Control::Paired { .. }))
            .count()
            == 1
    );
}

#[test]
fn h_a_refused_confirm_drops_the_macs_pending_pair() {
    let mut n = Net::new();
    n.mac_logs_in();
    let slot = n.up_to_the_sas();
    n.mac_socket_dying = true;
    n.confirm();
    n.mac_leaves();
    // The phone cancels while the Mac is away.
    n.phone_sends(Control::PairAbort { slot });
    n.mac_logs_in();
    assert!(n.mac_pending().is_empty());
    assert!(n.mac_pairs().is_empty());
    assert!(n.shown(|e| matches!(
        e,
        MacPairEvent::PendingDropped {
            reason: Reason::Cancelled,
            ..
        }
    )));
    n.advance(ASK_EVERY_MS);
    n.mac_ticks();
    assert!(n.stored().is_empty());
}

// (K) Unpair, and welcome on the Mac.

#[test]
fn k_unpair_works_from_either_side() {
    let mut n = Net::new();
    n.mac_logs_in();
    let pair_id = n.pair();
    let phone = n.phone.id();
    let o = n.mac.unpair_phone(&phone);
    n.run(o);
    assert!(n.stored().is_empty());
    assert!(n.mac_pairs().is_empty());
    assert_eq!(n.phone_inbox(), vec![Control::Unpair { pair_id }]);

    let pair_id = n.pair();
    n.take_events();
    n.phone_sends(Control::Unpair { pair_id });
    assert!(n.stored().is_empty());
    assert!(n.mac_pairs().is_empty());
    assert_eq!(n.take_events(), vec![MacPairEvent::NoLongerPaired(phone)]);
}

#[test]
fn k_ades_unpair_sends_one_unpair_per_pair_with_that_phone_and_discards_its_pending_pairs() {
    let mut n = Net::new();
    n.mac_logs_in();
    let first = n.pair();
    n.advance(1_000);
    // A second pairing the phone hasn't acked: the Mac holds both.
    n.up_to_the_sas();
    n.confirm();
    let second = n.phone_checks_paired();
    assert_eq!(n.mac_pairs(), vec![first, second]);
    // A third, pending: its confirm was lost.
    n.advance(1_000);
    n.up_to_the_sas();
    n.mac_socket_dying = true;
    n.confirm();
    n.mac_socket_dying = false;
    let third = n.mac_pending()[0];
    let phone = n.phone.id();
    let o = n.mac.unpair_phone(&phone);
    assert_eq!(
        o.send,
        vec![
            Control::Unpair { pair_id: first },
            Control::Unpair { pair_id: second },
            Control::Unpair { pair_id: third },
        ]
    );
    n.run(o);
    assert!(n.stored().is_empty());
    assert!(n.mac_pairs().is_empty() && n.mac_pending().is_empty());
    // The confirm re-sends stopped.
    n.advance(ASK_EVERY_MS);
    n.mac_ticks();
    n.mac_leaves();
    n.mac_logs_in();
    assert!(n.stored().is_empty());
}

#[test]
fn k_welcome_reconciles_on_the_mac_in_both_directions() {
    let mut n = Net::new();
    n.mac_logs_in();
    let pair_id = n.pair();
    let phone = n.phone.id();

    // The peer unpaired while the Mac was offline.
    n.mac_leaves();
    n.phone_sends(Control::Unpair { pair_id });
    n.take_events();
    n.mac_logs_in();
    assert!(n.mac_pairs().is_empty());
    assert_eq!(n.take_events(), vec![MacPairEvent::NoLongerPaired(phone)]);

    // The Mac unpaired while offline: queued, sent at the next welcome.
    let pair_id = n.pair();
    n.mac_leaves();
    let o = n.mac.unpair_phone(&phone);
    n.run(o);
    assert_eq!(n.stored(), vec![(pair_id, true)]);
    n.mac_logs_in();
    assert!(n.stored().is_empty());
    assert_eq!(n.phone_inbox(), vec![Control::Unpair { pair_id }]);
    // Sent once the relay no longer lists it: not again.
    n.mac_leaves();
    n.mac_logs_in();
    assert!(n.phone_inbox().is_empty());
}

#[test]
fn k_a_removed_pair_goes_silently_when_another_pair_with_that_key_remains() {
    let mut n = Net::new();
    n.mac_logs_in();
    let old = n.pair();
    n.advance(1_000);
    n.up_to_the_sas();
    n.confirm();
    let new = n.phone_checks_paired();
    assert_eq!(n.mac_pairs(), vec![old, new]);
    // The phone unpairs the old pair while the Mac is away.
    n.mac_leaves();
    n.phone_sends(Control::Unpair { pair_id: old });
    n.take_events();
    n.mac_logs_in();
    assert_eq!(n.mac_pairs(), vec![new]);
    assert!(n.take_events().is_empty(), "silent");
}

#[test]
fn k_a_listed_pending_pair_completes_on_the_mac() {
    // The relay stores the pair, and its pair_confirmed is lost.
    let mut n = Net::new();
    n.mac_logs_in();
    n.up_to_the_sas();
    let o = n.mac.confirm(n.now());
    let msg = o.send[0].clone();
    n.events.extend(o.events);
    n.mac_online = false;
    let who = n.mac_who;
    n.relay_gets(&who, msg);
    n.mac_leaves();
    assert_eq!(n.mac_pending().len(), 1);
    n.mac_logs_in();
    assert_eq!(n.mac_pairs().len(), 1);
    assert!(n.mac_pending().is_empty());
    assert!(!n.stored().is_empty(), "never unpaired");
}

#[test]
fn k_a_pending_pair_discarded_by_hand_is_unpaired_at_the_next_welcome_that_lists_it() {
    let mut n = Net::new();
    n.mac_logs_in();
    n.up_to_the_sas();
    let o = n.mac.confirm(n.now());
    let msg = o.send[0].clone();
    n.events.extend(o.events);
    let who = n.mac_who;
    n.mac_online = false;
    n.relay_gets(&who, msg);
    n.mac_leaves();
    let pair_id = n.mac_pending()[0];
    let o = n.mac.discard_pending(&pair_id);
    n.run(o);
    assert!(n.mac_pending().is_empty());
    assert_eq!(n.stored().len(), 1, "offline: not yet");
    n.mac_logs_in();
    assert!(n.stored().is_empty());
    assert!(n.mac_pairs().is_empty());
}

#[test]
fn k_two_identities_sharing_one_state_file_each_keep_their_own_pairs() {
    let book = Arc::new(MemoryMacPairStore::default());
    let mut a = Net::with_book(book.clone(), mac_key(1));
    let mut b = Net::with_book(book.clone(), mac_key(9));
    a.mac_logs_in();
    b.mac_logs_in();
    let pa = a.pair();
    let pb = b.pair();
    a.mac_leaves();
    a.mac_logs_in();
    b.mac_leaves();
    b.mac_logs_in();
    assert_eq!(a.mac_pairs(), vec![pa]);
    assert_eq!(b.mac_pairs(), vec![pb]);
    // The same identity on another relay keeps that relay's pairs apart too.
    let other_relay = MacPairing::new("wss://other.example", mac_key(1), [201; 32], "M", book);
    assert!(other_relay.book().pairs.is_empty());
    let state: MacPairState = a.book.load().unwrap();
    assert_eq!(state.books.len(), 2);
}

// (L) Pairing again, the Mac's part.

#[test]
fn l_the_mac_drops_its_old_pair_on_pair_replaced_and_shows_nothing() {
    let mut n = Net::new();
    n.mac_logs_in();
    let old = n.pair();
    n.advance(1_000);
    n.up_to_the_sas();
    n.confirm();
    n.take_events();
    let new = n.phone_acks();
    assert_eq!(n.mac_pairs(), vec![new]);
    assert!(n.take_events().is_empty(), "nothing shown");
    assert!(n.phone_inbox().contains(&Control::PairReplaced {
        old_pair_id: old,
        pair_id: new
    }));
    assert_eq!(n.stored(), vec![(new, true)]);
}

#[test]
fn l_an_offline_mac_catches_up_silently_through_welcome() {
    let mut n = Net::new();
    n.mac_logs_in();
    n.pair();
    n.advance(1_000);
    n.up_to_the_sas();
    n.confirm();
    n.mac_leaves();
    let new = n.phone_acks();
    n.take_events();
    n.mac_logs_in();
    assert_eq!(n.mac_pairs(), vec![new]);
    assert!(n.take_events().is_empty());
}

#[test]
fn l_a_declined_expired_or_cancelled_second_attempt_leaves_the_old_pair() {
    let mut n = Net::new();
    n.mac_logs_in();
    let old = n.pair();
    for end in 0..3 {
        let slot = n.up_to_the_sas();
        match end {
            0 => n.close_view(),
            1 => {
                n.advance(SLOT_TTL_MS);
                n.relay_ticks();
            }
            _ => n.phone_sends(Control::PairAbort { slot }),
        }
        n.advance(STATUS_GAP_MS);
        assert_eq!(n.mac_pairs(), vec![old]);
        assert_eq!(n.stored(), vec![(old, true)]);
    }
    assert!(!n.shown(|e| matches!(e, MacPairEvent::NoLongerPaired(_))));
}

#[test]
fn l_a_lost_paired_ack_is_made_good_at_the_phones_next_login_and_the_mac_keeps_the_pair() {
    let mut n = Net::new();
    n.mac_logs_in();
    n.up_to_the_sas();
    n.confirm();
    // The phone checks `paired`, but its ack is lost with its socket.
    let pair_id = n.phone_checks_paired();
    n.phone_leaves();
    assert_eq!(n.stored(), vec![(pair_id, false)]);
    n.phone_logs_in();
    assert!(matches!(
        n.phone.inbox.first(),
        Some(Control::Paired { pair_id: p, .. }) if *p == pair_id
    ));
    assert_eq!(n.phone_acks(), pair_id);
    assert_eq!(n.stored(), vec![(pair_id, true)]);
    assert_eq!(n.mac_pairs(), vec![pair_id]);
}

// (M) Names on the Mac.

fn pairs_with_name(name: &[u8]) -> String {
    let mut n = Net::new();
    n.phone.name = name.to_vec();
    n.mac_logs_in();
    n.pair();
    let shown = n.mac_sas().unwrap().1;
    assert_eq!(n.mac.book().pairs[0].phone_name, shown);
    shown
}

#[test]
fn m_a_phone_name_with_invalid_utf8_in_the_reveal_still_pairs_with_h_checked_over_the_raw_bytes() {
    assert_eq!(
        pairs_with_name(b"Ana\xff's \xe2\x80\xaeiPhone\xc3"),
        "Ana's iPhone"
    );
}

#[test]
fn m_the_mac_cleans_the_name_and_shows_iphone_when_it_is_empty() {
    assert_eq!(
        pairs_with_name("  \u{200b}\u{202e} ".as_bytes()),
        PHONE_NAME_FALLBACK
    );
    assert_eq!(pairs_with_name(b""), "iPhone");
    assert_eq!(pairs_with_name(b"\xff\xfe"), "iPhone");
}

#[test]
fn m_a_name_is_never_a_reason_to_refuse_a_pairing() {
    let long = "x".repeat(5_000);
    assert_eq!(pairs_with_name(long.as_bytes()).chars().count(), 40);
    assert_eq!(pairs_with_name(&[0u8; 64]), "iPhone");
}

#[test]
fn the_state_answers_settle_a_pending_pair() {
    // pair_state ended drops it; pair_state open leaves it.
    let mut n = Net::new();
    n.mac_logs_in();
    let slot = n.up_to_the_sas();
    n.mac_socket_dying = true;
    n.confirm();
    n.mac_socket_dying = false;
    let open = n.mac.on_control(
        &Control::PairState {
            slot,
            state: SlotState::Open,
            reason: None,
        },
        n.now(),
    );
    assert!(open.send.is_empty());
    assert_eq!(n.mac_pending().len(), 1);
    let o = n.mac.on_control(
        &Control::PairState {
            slot,
            state: SlotState::Ended,
            reason: Some(Reason::Unknown),
        },
        n.now(),
    );
    assert!(o.send.is_empty());
    assert!(n.mac_pending().is_empty());
}
