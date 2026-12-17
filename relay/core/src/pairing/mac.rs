//! The Mac's side of pairing (story 5a): one attempt at a time, its pending and held
//! pairs, and `welcome` reconciliation. Pure: the caller passes the time (Unix ms),
//! sends what each call returns on its relay connection, in order, and shows the
//! events. Story 8 wires it into `src-tauri`, with a file behind `MacPairStore`.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use ed25519_dalek::SigningKey;
use rand::RngCore;
use relay_protocol::{
    build_pair_code, commit_hash, name_from_bytes, open, pair_keys, sas_code, seal, Bytes, Control,
    DeviceKey, PairId, PairInfo, PairKeys, Reason, RecordFields, SasInputs, Sealed, SlotState,
    PAIR_COMMIT_LABEL, PAIR_NONCE_LABEL, PAIR_REVEAL_LABEL,
};

/// While a pair is pending and the Mac is connected, its confirm is sent again this often.
pub const ASK_EVERY_MS: u64 = 60_000;
/// What a phone whose name cleans to nothing is called.
pub const PHONE_NAME_FALLBACK: &str = "iPhone";

/// A pair the Mac holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MacPair {
    pub pair_id: PairId,
    pub record: RecordFields,
    /// The phone's cleaned name.
    pub phone_name: String,
}

/// A pair the user confirmed that the relay hasn't answered yet: saved before its
/// `pair_confirm` is sent, with all it takes to send it again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingPair {
    pub pair_id: PairId,
    pub record: RecordFields,
    pub sig_m: Bytes<64>,
    pub sig_p: Bytes<64>,
    pub phone_name: String,
    /// The 6 digits both sides showed.
    pub code: String,
}

impl PendingPair {
    fn confirm(&self) -> Control {
        Control::PairConfirm {
            record: Box::new(self.record),
            sig_m: self.sig_m,
            sig_p: self.sig_p,
        }
    }
}

/// One Mac identity's pairs on one relay.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MacPairBook {
    pub pairs: Vec<MacPair>,
    pub pending: Vec<PendingPair>,
}

/// All the Mac saves about pairing (its state file): a book per relay URL and identity
/// key, so identities sharing one file each keep their own pairs.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MacPairState {
    pub books: BTreeMap<(String, DeviceKey), MacPairBook>,
}

/// Where `MacPairState` is kept. Each change reads it, changes one book and saves it.
pub trait MacPairStore: Send + Sync {
    fn load(&self) -> std::io::Result<MacPairState>;
    fn save(&self, state: &MacPairState) -> std::io::Result<()>;
}

/// A `MacPairStore` in memory, whose saves can be made to fail.
#[derive(Debug, Default)]
pub struct MemoryMacPairStore {
    state: Mutex<MacPairState>,
    failing: AtomicBool,
}

impl MemoryMacPairStore {
    /// From now on saves fail (`true`) or succeed.
    pub fn fail_saves(&self, fail: bool) {
        self.failing.store(fail, Ordering::SeqCst);
    }

    /// The books as last saved.
    pub fn saved(&self) -> BTreeMap<(String, DeviceKey), MacPairBook> {
        self.lock().books.clone()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, MacPairState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl MacPairStore for MemoryMacPairStore {
    fn load(&self) -> std::io::Result<MacPairState> {
        Ok(self.lock().clone())
    }

    fn save(&self, state: &MacPairState) -> std::io::Result<()> {
        if self.failing.load(Ordering::SeqCst) {
            return Err(std::io::Error::other("saves are failing"));
        }
        *self.lock() = state.clone();
        Ok(())
    }
}

/// Why the Mac ended an attempt itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rejection {
    /// The commit didn't open under `k_pm`: the phone holds another secret.
    WrongSecret,
    /// The reveal didn't open, or doesn't match the commit's `H`.
    RevealMismatch,
    /// `sig_P` doesn't check.
    BadPhoneSignature,
}

/// What ADE shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MacPairEvent {
    /// Show this pairing code as a QR code; a new one replaces the last.
    ShowCode(String),
    /// Show the 6 digits and the phone's name, and ask the user to confirm.
    ShowSas { code: String, phone_name: String },
    /// A pair is complete.
    Paired {
        pair_id: PairId,
        phone: DeviceKey,
        phone_name: String,
    },
    /// The attempt on `slot` is over: close its view.
    Ended { slot: Bytes<16>, reason: Reason },
    /// A pending pair is gone: the relay holds no such pair.
    PendingDropped { pair_id: PairId, reason: Reason },
    /// The Mac ended an attempt whose commit or reveal didn't check; a new code follows.
    Rejected(Rejection),
    /// No pair is left with this phone: "no longer paired", and its session ends.
    NoLongerPaired(DeviceKey),
    /// `slot_open` was over the limit: try again after `retry_ms`.
    SlotLimited { retry_ms: u64 },
    /// The state couldn't be read or saved; nothing was sent.
    StateError,
}

/// What a call wants sent, in order, and shown.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MacPairOut {
    pub send: Vec<Control>,
    pub events: Vec<MacPairEvent>,
}

impl MacPairOut {
    fn send(msg: Control) -> Self {
        MacPairOut {
            send: vec![msg],
            events: Vec::new(),
        }
    }

    fn show(event: MacPairEvent) -> Self {
        MacPairOut {
            send: Vec::new(),
            events: vec![event],
        }
    }

    fn and(mut self, more: MacPairOut) -> Self {
        self.send.extend(more.send);
        self.events.extend(more.events);
        self
    }

    fn failed(&self) -> bool {
        self.events.contains(&MacPairEvent::StateError)
    }
}

enum Step {
    /// The code is shown, until this time (Unix ms): the slot's `ttl_s` counted from
    /// when `slot` came, as no message ends a slot no phone committed to.
    Shown { until: u64 },
    /// A commit came and the nonce went back.
    Committed { h: [u8; 32], n_m: [u8; 32] },
    /// The reveal checked; the 6 digits are shown.
    Revealed {
        phone_id: DeviceKey,
        phone_static: Bytes<32>,
        sig_p: Bytes<64>,
        phone_name: String,
        code: String,
    },
}

struct Live {
    slot: Bytes<16>,
    s: [u8; 32],
    keys: PairKeys,
    step: Step,
}

enum Attempt {
    None,
    /// `slot_open` sent; waiting for `slot`.
    Opening,
    Live(Box<Live>),
}

/// The Mac's pairing, for one identity on one relay.
pub struct MacPairing {
    relay: String,
    key: SigningKey,
    id: DeviceKey,
    statics: Bytes<32>,
    name: String,
    store: Arc<dyn MacPairStore>,
    attempt: Attempt,
    connected: bool,
    next_ask: u64,
    /// Each `pair_abort` or `pair_decline` that has had no `pair_state` yet (`true` for a
    /// decline). In memory only: if ADE quits first, the phone learns `expired`.
    ends: Vec<(Bytes<16>, bool)>,
    /// Messages answered `control_limited`, and when each goes again.
    retries: Vec<(u64, Control)>,
}

impl MacPairing {
    /// The Mac `key`, with X25519 static public key `statics` and called `name` in its
    /// codes, on the relay at `relay` (a `wss://` URL).
    pub fn new(
        relay: &str,
        key: SigningKey,
        statics: [u8; 32],
        name: &str,
        store: Arc<dyn MacPairStore>,
    ) -> Self {
        MacPairing {
            relay: relay.to_string(),
            id: Bytes(key.verifying_key().to_bytes()),
            key,
            statics: Bytes(statics),
            name: name.to_string(),
            store,
            attempt: Attempt::None,
            connected: false,
            next_ask: 0,
            ends: Vec::new(),
            retries: Vec::new(),
        }
    }

    /// This Mac's identity key.
    pub fn id(&self) -> DeviceKey {
        self.id
    }

    /// This identity's book on this relay, as saved; empty if it can't be read.
    pub fn book(&self) -> MacPairBook {
        self.store
            .load()
            .ok()
            .and_then(|mut s| s.books.remove(&self.book_key()))
            .unwrap_or_default()
    }

    fn book_key(&self) -> (String, DeviceKey) {
        (self.relay.clone(), self.id)
    }

    /// Reads the state, lets `f` change this identity's book and say what to send, and
    /// saves a changed book before anything is sent. A read or save that fails sends
    /// nothing and shows `StateError`.
    fn with_book(&self, f: impl FnOnce(&mut MacPairBook, &mut MacPairOut)) -> MacPairOut {
        let failed = MacPairOut::show(MacPairEvent::StateError);
        let Ok(mut state) = self.store.load() else {
            return failed;
        };
        let key = self.book_key();
        let mut book = state.books.remove(&key).unwrap_or_default();
        let before = book.clone();
        let mut out = MacPairOut::default();
        f(&mut book, &mut out);
        if book != before {
            if book != MacPairBook::default() {
                state.books.insert(key, book);
            }
            if self.store.save(&state).is_err() {
                return failed;
            }
        }
        out
    }

    /// ADE opens its pairing view: a new slot, whose code follows as `ShowCode`. The
    /// relay ends this Mac's previous slot.
    pub fn open_view(&mut self, _now: u64) -> MacPairOut {
        self.attempt = Attempt::Opening;
        MacPairOut::send(Control::SlotOpen {})
    }

    /// ADE closes its pairing view: before the reveal an abort, after it a decline,
    /// and once the user confirmed nothing (the confirm stands).
    pub fn close_view(&mut self, _now: u64) -> MacPairOut {
        match std::mem::replace(&mut self.attempt, Attempt::None) {
            Attempt::Live(live) => {
                let decline = matches!(live.step, Step::Revealed { .. });
                self.end_slot(live.slot, decline)
            }
            _ => MacPairOut::default(),
        }
    }

    /// The user confirmed the 6 digits: the pending pair is saved, then its
    /// `pair_confirm` is sent. `now` is the record's `paired_at`.
    pub fn confirm(&mut self, now: u64) -> MacPairOut {
        let Attempt::Live(live) = &self.attempt else {
            return MacPairOut::default();
        };
        let Live {
            slot,
            step:
                Step::Revealed {
                    phone_id,
                    phone_static,
                    sig_p,
                    ref phone_name,
                    ref code,
                },
            ..
        } = **live
        else {
            return MacPairOut::default();
        };
        let record = RecordFields {
            mac_id: self.id,
            mac_static: self.statics,
            phone_id,
            phone_static,
            slot,
            paired_at: now,
        };
        let pending = PendingPair {
            pair_id: record.pair_id(),
            record,
            sig_m: record.sign_m(&self.key),
            sig_p,
            phone_name: phone_name.clone(),
            code: code.clone(),
        };
        let confirm = pending.confirm();
        let out = self.with_book(|book, _| book.pending.push(pending));
        if out.failed() {
            return out;
        }
        self.attempt = Attempt::None;
        self.next_ask = now + ASK_EVERY_MS;
        MacPairOut::send(confirm)
    }

    /// The relay connection closed.
    pub fn on_disconnect(&mut self) {
        self.connected = false;
        self.retries.clear();
    }

    /// The user's Unpair of `phone`: an `unpair` for each pair with it, and its pending
    /// pairs discarded (an `unpair` each). If they are lost, `welcome` sends them again.
    pub fn unpair_phone(&mut self, phone: &DeviceKey) -> MacPairOut {
        self.with_book(|book, out| {
            let ids = book
                .pairs
                .iter()
                .map(|p| (p.pair_id, p.record.phone_id))
                .chain(book.pending.iter().map(|p| (p.pair_id, p.record.phone_id)));
            out.send.extend(
                ids.filter(|(_, with)| with == phone)
                    .map(|(pair_id, _)| Control::Unpair { pair_id }),
            );
            book.pairs.retain(|p| p.record.phone_id != *phone);
            book.pending.retain(|p| p.record.phone_id != *phone);
        })
    }

    /// The user discards a pending pair: its confirm stops, and an `unpair` goes now,
    /// or at the next `welcome` that lists the pair.
    pub fn discard_pending(&mut self, pair_id: &PairId) -> MacPairOut {
        self.with_book(|book, out| {
            if book.pending.iter().any(|p| p.pair_id == *pair_id) {
                book.pending.retain(|p| p.pair_id != *pair_id);
                out.send.push(Control::Unpair { pair_id: *pair_id });
            }
        })
    }

    /// Sends again what is due while connected: messages answered `control_limited`,
    /// every `ASK_EVERY_MS` the pending confirms, and a new `slot_open` once the shown
    /// code's slot has run out.
    pub fn tick(&mut self, now: u64) -> MacPairOut {
        let mut out = MacPairOut::default();
        if !self.connected {
            return out;
        }
        let (due, later) = std::mem::take(&mut self.retries)
            .into_iter()
            .partition::<Vec<_>, _>(|(at, _)| *at <= now);
        self.retries = later;
        out.send.extend(due.into_iter().map(|(_, msg)| msg));
        if now >= self.next_ask {
            self.next_ask = now + ASK_EVERY_MS;
            out.send
                .extend(self.book().pending.iter().map(PendingPair::confirm));
        }
        if let Attempt::Live(live) = &self.attempt {
            if matches!(live.step, Step::Shown { until } if now >= until) {
                self.attempt = Attempt::Opening;
                out.send.push(Control::SlotOpen {});
            }
        }
        out
    }

    /// A control message from the relay.
    pub fn on_control(&mut self, msg: &Control, now: u64) -> MacPairOut {
        match msg {
            Control::Welcome { pairs, .. } => self.on_welcome(pairs, now),
            Control::Slot { slot, ttl_s } => self.on_slot(*slot, now + ttl_s * 1000),
            Control::PairCommit { slot, sealed, .. } => self.on_commit(*slot, sealed),
            Control::PairReveal { slot, sealed } => self.on_reveal(*slot, sealed),
            Control::PairConfirmed { pair_id } => {
                self.with_book(|book, out| promote(book, pair_id, out))
            }
            Control::PairRefused { slot, reason } | Control::PairEnded { slot, reason } => self
                .end_attempt(*slot, *reason)
                .and(self.drop_pending(*slot, *reason)),
            Control::PairState {
                slot,
                state,
                reason,
            } => {
                self.ends.retain(|(s, _)| s != slot);
                if *state == SlotState::Ended {
                    self.drop_pending(*slot, reason.unwrap_or(Reason::Unknown))
                } else {
                    MacPairOut::default()
                }
            }
            Control::PairReplaced { old_pair_id, .. } => self.with_book(|book, _| {
                book.pairs.retain(|p| p.pair_id != *old_pair_id);
            }),
            Control::Unpair { pair_id } => self.with_book(|book, out| {
                if let Some(i) = book.pairs.iter().position(|p| p.pair_id == *pair_id) {
                    let phone = book.pairs.remove(i).record.phone_id;
                    if !book.pairs.iter().any(|p| p.record.phone_id == phone) {
                        out.events.push(MacPairEvent::NoLongerPaired(phone));
                    }
                }
                book.pending.retain(|p| p.pair_id != *pair_id);
            }),
            Control::ControlLimited {
                msg,
                slot,
                retry_ms,
                ..
            } => self.on_limited(msg, *slot, *retry_ms, now),
            _ => MacPairOut::default(),
        }
    }

    /// `welcome`: reconcile both ways, then send again what had no answer.
    fn on_welcome(&mut self, listed: &[PairInfo], now: u64) -> MacPairOut {
        self.connected = true;
        self.retries.clear();
        let is_listed = |id: &PairId| listed.iter().any(|p| p.pair_id == *id);
        let mut out = self.with_book(|book, out| {
            // A listed pending pair is complete.
            for p in listed {
                promote(book, &p.pair_id, out);
            }
            // A held pair not listed goes; "no longer paired" only once no pair with
            // that phone is left.
            let (kept, gone): (Vec<_>, Vec<_>) =
                book.pairs.drain(..).partition(|p| is_listed(&p.pair_id));
            book.pairs = kept;
            for p in gone {
                let phone = p.record.phone_id;
                let told = out.events.contains(&MacPairEvent::NoLongerPaired(phone));
                if !told && !book.pairs.iter().any(|h| h.record.phone_id == phone) {
                    out.events.push(MacPairEvent::NoLongerPaired(phone));
                }
            }
            // A listed pair the Mac doesn't hold is unpaired.
            for p in listed {
                let held = book.pairs.iter().any(|h| h.pair_id == p.pair_id)
                    || book.pending.iter().any(|h| h.pair_id == p.pair_id);
                if !held {
                    out.send.push(Control::Unpair { pair_id: p.pair_id });
                }
            }
            out.send
                .extend(book.pending.iter().map(PendingPair::confirm));
        });
        if out.failed() {
            return out;
        }
        self.next_ask = now + ASK_EVERY_MS;
        out.send.extend(
            self.ends
                .iter()
                .map(|&(slot, decline)| end_message(slot, decline)),
        );
        match &self.attempt {
            Attempt::Opening => out.send.push(Control::SlotOpen {}),
            Attempt::Live(live) if !matches!(live.step, Step::Revealed { .. }) => {
                // No reveal came: the old slot is aborted and a new one opened.
                let slot = live.slot;
                self.attempt = Attempt::Opening;
                out = out.and(self.end_slot(slot, false));
                out.send.push(Control::SlotOpen {});
            }
            _ => {}
        }
        out
    }

    fn on_limited(
        &mut self,
        msg: &str,
        slot: Option<Bytes<16>>,
        retry_ms: u64,
        now: u64,
    ) -> MacPairOut {
        match (msg, slot) {
            ("slot_open", _) => {
                if matches!(self.attempt, Attempt::Opening) {
                    self.attempt = Attempt::None;
                }
                MacPairOut::show(MacPairEvent::SlotLimited { retry_ms })
            }
            ("pair_abort" | "pair_decline", Some(slot)) => {
                if let Some(&(_, decline)) = self.ends.iter().find(|(s, _)| *s == slot) {
                    self.retries
                        .push((now + retry_ms, end_message(slot, decline)));
                }
                MacPairOut::default()
            }
            _ => MacPairOut::default(),
        }
    }

    fn on_slot(&mut self, slot: Bytes<16>, until: u64) -> MacPairOut {
        if !matches!(self.attempt, Attempt::Opening) {
            return MacPairOut::default();
        }
        let mut s = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut s);
        let built = build_pair_code(
            &self.relay,
            &slot.0,
            &self.id.0,
            &self.statics.0,
            &s,
            &self.name,
        );
        let Ok(code) = built else {
            self.attempt = Attempt::None;
            return self.end_slot(slot, false);
        };
        self.attempt = Attempt::Live(Box::new(Live {
            slot,
            s,
            keys: pair_keys(&s, &slot.0),
            step: Step::Shown { until },
        }));
        MacPairOut::show(MacPairEvent::ShowCode(code))
    }

    fn on_commit(&mut self, slot: Bytes<16>, sealed: &Sealed) -> MacPairOut {
        let Attempt::Live(live) = &mut self.attempt else {
            return MacPairOut::default();
        };
        if live.slot != slot || !matches!(live.step, Step::Shown { .. }) {
            return MacPairOut::default();
        }
        let h = open(&live.keys.pm, &sealed.0, PAIR_COMMIT_LABEL, 1)
            .and_then(|f| <[u8; 32]>::try_from(f[0].as_slice()).ok());
        let Some(h) = h else {
            return self.reject(Rejection::WrongSecret);
        };
        let mut n_m = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut n_m);
        live.step = Step::Committed { h, n_m };
        MacPairOut::send(Control::PairNonce {
            slot,
            sealed: Sealed(seal(&live.keys.mp, PAIR_NONCE_LABEL, &[&n_m])),
            ttl_s: None,
        })
    }

    fn on_reveal(&mut self, slot: Bytes<16>, sealed: &Sealed) -> MacPairOut {
        let Attempt::Live(live) = &mut self.attempt else {
            return MacPairOut::default();
        };
        let Step::Committed { h, n_m } = live.step else {
            return MacPairOut::default();
        };
        if live.slot != slot {
            return MacPairOut::default();
        }
        let (keys, s) = (live.keys, live.s);
        let Some(fields) = open(&keys.pm, &sealed.0, PAIR_REVEAL_LABEL, 5) else {
            return self.reject(Rejection::RevealMismatch);
        };
        let parts = (
            <[u8; 32]>::try_from(fields[0].as_slice()),
            <[u8; 32]>::try_from(fields[1].as_slice()),
            <[u8; 32]>::try_from(fields[3].as_slice()),
            <[u8; 64]>::try_from(fields[4].as_slice()),
        );
        let (Ok(i_p), Ok(s_p), Ok(n_p), Ok(sig_p)) = parts else {
            return self.reject(Rejection::RevealMismatch);
        };
        // H is checked over the name's bytes as they came, valid UTF-8 or not.
        let raw_name = &fields[2];
        if commit_hash(&i_p, &s_p, raw_name, &n_p) != h {
            return self.reject(Rejection::RevealMismatch);
        }
        let signed = RecordFields {
            mac_id: self.id,
            mac_static: self.statics,
            phone_id: Bytes(i_p),
            phone_static: Bytes(s_p),
            slot,
            paired_at: 0,
        };
        if !signed.verify_p(&Bytes(sig_p)) {
            return self.reject(Rejection::BadPhoneSignature);
        }
        let code = sas_code(&SasInputs {
            slot: slot.0,
            i_m: self.id.0,
            s_m: self.statics.0,
            i_p,
            s_p,
            n_m,
            n_p,
            s,
        });
        // A name never refuses a pairing: decoded lossily, cleaned, "iPhone" if empty.
        let mut phone_name = name_from_bytes(raw_name);
        if phone_name.is_empty() {
            phone_name = PHONE_NAME_FALLBACK.to_string();
        }
        self.attempt = Attempt::Live(Box::new(Live {
            slot,
            s,
            keys,
            step: Step::Revealed {
                phone_id: Bytes(i_p),
                phone_static: Bytes(s_p),
                sig_p: Bytes(sig_p),
                phone_name: phone_name.clone(),
                code: code.clone(),
            },
        }));
        MacPairOut::show(MacPairEvent::ShowSas { code, phone_name })
    }

    /// Ends the live attempt with an abort, showing nothing of it, and opens a new slot.
    fn reject(&mut self, why: Rejection) -> MacPairOut {
        let Attempt::Live(live) = std::mem::replace(&mut self.attempt, Attempt::Opening) else {
            return MacPairOut::default();
        };
        let mut out = self.end_slot(live.slot, false);
        out.send.push(Control::SlotOpen {});
        out.events.push(MacPairEvent::Rejected(why));
        out
    }

    /// Sends `pair_abort` (or `pair_decline`) for `slot`, and again after each
    /// `welcome` until a `pair_state` answers.
    fn end_slot(&mut self, slot: Bytes<16>, decline: bool) -> MacPairOut {
        self.ends.push((slot, decline));
        MacPairOut::send(end_message(slot, decline))
    }

    /// The live attempt on `slot`, if there is one, is over.
    fn end_attempt(&mut self, slot: Bytes<16>, reason: Reason) -> MacPairOut {
        match &self.attempt {
            Attempt::Live(live) if live.slot == slot => {
                self.attempt = Attempt::None;
                MacPairOut::show(MacPairEvent::Ended { slot, reason })
            }
            _ => MacPairOut::default(),
        }
    }

    /// The relay says `slot` is over: a pending pair on it is dropped.
    fn drop_pending(&self, slot: Bytes<16>, reason: Reason) -> MacPairOut {
        self.with_book(|book, out| {
            book.pending.retain(|p| {
                let on_slot = p.record.slot == slot;
                if on_slot {
                    out.events.push(MacPairEvent::PendingDropped {
                        pair_id: p.pair_id,
                        reason,
                    });
                }
                !on_slot
            });
        })
    }
}

fn end_message(slot: Bytes<16>, decline: bool) -> Control {
    if decline {
        Control::PairDecline { slot }
    } else {
        Control::PairAbort { slot }
    }
}

/// Moves the pending pair `pair_id`, if there is one, to the held pairs.
fn promote(book: &mut MacPairBook, pair_id: &PairId, out: &mut MacPairOut) {
    if let Some(i) = book.pending.iter().position(|p| p.pair_id == *pair_id) {
        let p = book.pending.remove(i);
        out.events.push(MacPairEvent::Paired {
            pair_id: p.pair_id,
            phone: p.record.phone_id,
            phone_name: p.phone_name.clone(),
        });
        book.pairs.push(MacPair {
            pair_id: p.pair_id,
            record: p.record,
            phone_name: p.phone_name,
        });
    }
}
