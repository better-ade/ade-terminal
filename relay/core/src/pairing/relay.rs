//! The relay's side of pairing: the slot machine and the pairs handling, as story 7b's
//! `ControlHandler`.
//!
//! Slots, their 1-hour records and the per-slot status gap live in memory, behind one
//! lock that every call holds from start to end, store calls included. So one slot's
//! messages are handled one at a time, and a confirm and an abort, a decline or the
//! expiry can't both take effect. Pairs live in the store.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rand::RngCore;
use relay_protocol::{
    Bytes, Control, ControlHead, DeviceKey, PairId, Reason, RecordFields, Role, SlotState,
};

use super::{ENDED_KEPT_MS, SLOT_TTL_MS, SLOT_TTL_S, STATUS_GAP_MS};
use crate::{
    Clock, ControlHandler, ControlOutcome, Identity, Limits, Outbound, PairRecord, SlotLimiter,
    Store, StoreError,
};

/// How a slot ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ending {
    Reason(Reason),
    /// A confirm stored this pair.
    Paired(PairId),
}

#[derive(Clone, Copy, Debug)]
struct SlotEntry {
    /// The Mac identity that opened it.
    mac: DeviceKey,
    /// The phone whose commit holds it.
    phone: Option<DeviceKey>,
    /// When it runs out (Unix ms), while open.
    deadline: u64,
    /// The reveal was passed to the Mac: from then a disconnect doesn't end it.
    revealed: bool,
    /// How and when it ended. Kept for `ENDED_KEPT_MS`.
    ended: Option<(Ending, u64)>,
}

impl SlotEntry {
    fn is_party(&self, id: &DeviceKey) -> bool {
        self.mac == *id || self.phone == Some(*id)
    }
}

struct State {
    slots: HashMap<Bytes<16>, SlotEntry>,
    /// Each Mac's open slot.
    open_of: HashMap<DeviceKey, Bytes<16>>,
    /// The last `pair_status` or `pair_abort` taken, per sender and slot.
    gaps: HashMap<(DeviceKey, Bytes<16>), u64>,
    limiter: SlotLimiter,
}

/// The relay's pairing handler. Install it as `relay_server::Config::control`.
pub struct RelayPairing {
    clock: Arc<dyn Clock>,
    state: Mutex<State>,
}

impl RelayPairing {
    /// A handler with no slots. `limits.slots_per_hour` bounds `slot_open`; `clock` is
    /// read only at leave, which has no time of its own.
    pub fn new(limits: &Limits, clock: Arc<dyn Clock>) -> Self {
        RelayPairing {
            clock,
            state: Mutex::new(State {
                slots: HashMap::new(),
                open_of: HashMap::new(),
                gaps: HashMap::new(),
                limiter: SlotLimiter::new(limits),
            }),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// How many slots, open or ended, are held in memory.
    pub fn slots_held(&self) -> usize {
        self.lock().slots.len()
    }
}

fn ended(slot: Bytes<16>, reason: Reason) -> Control {
    Control::PairEnded { slot, reason }
}

fn refused(who: &Identity, slot: Bytes<16>, reason: Reason) -> Outbound {
    (who.id, Control::PairRefused { slot, reason })
}

/// The `paired` message for a stored pair.
pub(crate) fn paired_message(p: &PairRecord) -> Control {
    Control::Paired {
        record: Box::new(RecordFields {
            mac_id: p.mac,
            mac_static: p.mac_static,
            phone_id: p.phone,
            phone_static: p.phone_static,
            slot: p.slot,
            paired_at: p.paired_at,
        }),
        sig_m: p.sig_m,
        pair_id: p.pair_id,
    }
}

/// Whole seconds left until `deadline`, rounded up.
fn ttl_s(deadline: u64, now: u64) -> u64 {
    deadline.saturating_sub(now).div_ceil(1000)
}

impl State {
    fn end(&mut self, slot: Bytes<16>, ending: Ending, at: u64) {
        if let Some(e) = self.slots.get_mut(&slot) {
            if e.ended.is_none() {
                e.ended = Some((ending, at));
                if self.open_of.get(&e.mac) == Some(&slot) {
                    self.open_of.remove(&e.mac);
                }
            }
        }
    }

    /// Ends `slot` as expired if it is open and has run out. A committed one tells both
    /// parties.
    fn expire(&mut self, slot: Bytes<16>, now: u64, out: &mut Vec<Outbound>) {
        let Some(e) = self.slots.get(&slot).copied() else {
            return;
        };
        if e.ended.is_some() || now < e.deadline {
            return;
        }
        self.end(slot, Ending::Reason(Reason::Expired), e.deadline);
        if let Some(phone) = e.phone {
            out.push((e.mac, ended(slot, Reason::Expired)));
            out.push((phone, ended(slot, Reason::Expired)));
        }
    }

    /// The reason an ended slot gives. A paired one is `taken` while its pair is stored,
    /// and `unpaired` after.
    fn reason(store: &dyn Store, ending: Ending) -> Result<Reason, StoreError> {
        Ok(match ending {
            Ending::Reason(r) => r,
            Ending::Paired(id) => match store.pair(&id)? {
                Some(_) => Reason::Taken,
                None => Reason::Unpaired,
            },
        })
    }

    /// Why `slot` can't take a message from a party: `None` while it is open.
    fn closed(&self, store: &dyn Store, slot: &Bytes<16>) -> Result<Option<Reason>, StoreError> {
        match self.slots.get(slot) {
            None => Ok(Some(Reason::Unknown)),
            Some(SlotEntry {
                ended: Some((ending, _)),
                ..
            }) => Self::reason(store, *ending).map(Some),
            Some(_) => Ok(None),
        }
    }

    /// The answer to `pair_status`, `pair_abort` and `pair_decline`: the pairs table
    /// first, then the slot records.
    fn answer(
        &self,
        store: &dyn Store,
        who: &Identity,
        slot: Bytes<16>,
        out: &mut Vec<Outbound>,
    ) -> Result<(), StoreError> {
        let stored = store
            .pair_records_of(&who.id)?
            .into_iter()
            .find(|p| p.slot == slot);
        if let Some(p) = stored {
            let first = if p.phone == who.id {
                paired_message(&p)
            } else {
                Control::PairConfirmed { pair_id: p.pair_id }
            };
            out.push((who.id, first));
            out.push((
                who.id,
                Control::PairState {
                    slot,
                    state: SlotState::Paired,
                    reason: None,
                },
            ));
            return Ok(());
        }
        let (state, reason) = match self.slots.get(&slot) {
            Some(e) if e.is_party(&who.id) => match e.ended {
                None => (SlotState::Open, None),
                Some((ending, _)) => (SlotState::Ended, Some(Self::reason(store, ending)?)),
            },
            _ => (SlotState::Ended, Some(Reason::Unknown)),
        };
        out.push((
            who.id,
            Control::PairState {
                slot,
                state,
                reason,
            },
        ));
        Ok(())
    }

    /// The wait left before `who` may send another `pair_status` or `pair_abort` for
    /// `slot`, or `None` (and the time is taken) if it may now.
    fn gap(&mut self, who: &DeviceKey, slot: Bytes<16>, now: u64) -> Option<u64> {
        if let Some(&last) = self.gaps.get(&(*who, slot)) {
            if now < last + STATUS_GAP_MS {
                return Some(last + STATUS_GAP_MS - now);
            }
        }
        self.gaps.insert((*who, slot), now);
        None
    }

    /// Ends every slot `who` holds open before the reveal, as `disconnected`.
    fn leave(&mut self, who: &Identity, now: u64) -> Vec<Outbound> {
        let mut out = Vec::new();
        let held: Vec<(Bytes<16>, SlotEntry)> = self
            .slots
            .iter()
            .filter(|(_, e)| e.ended.is_none() && !e.revealed && e.is_party(&who.id))
            .map(|(s, e)| (*s, *e))
            .collect();
        for (slot, e) in held {
            self.expire(slot, now, &mut out);
            if self.slots[&slot].ended.is_some() {
                continue;
            }
            self.end(slot, Ending::Reason(Reason::Disconnected), now);
            let other = if e.mac == who.id {
                e.phone
            } else {
                Some(e.mac)
            };
            if let Some(other) = other {
                out.push((other, ended(slot, Reason::Disconnected)));
            }
        }
        out
    }

    fn slot_open(&mut self, who: &Identity, now: u64) -> Vec<Outbound> {
        if let Err(retry_ms) = self.limiter.try_open(who.id, now) {
            return vec![(
                who.id,
                Control::ControlLimited {
                    msg: "slot_open".into(),
                    slot: None,
                    pair_id: None,
                    peer: None,
                    retry_ms,
                },
            )];
        }
        let mut out = Vec::new();
        if let Some(old) = self.open_of.get(&who.id).copied() {
            self.expire(old, now, &mut out);
            if let Some(e) = self.slots.get(&old).copied() {
                if e.ended.is_none() {
                    self.end(old, Ending::Reason(Reason::Cancelled), now);
                    if let Some(phone) = e.phone {
                        out.push((phone, ended(old, Reason::Cancelled)));
                    }
                }
            }
        }
        let mut id = [0u8; 16];
        loop {
            rand::rngs::OsRng.fill_bytes(&mut id);
            if !self.slots.contains_key(&Bytes(id)) {
                break;
            }
        }
        let slot = Bytes(id);
        self.slots.insert(
            slot,
            SlotEntry {
                mac: who.id,
                phone: None,
                deadline: now + SLOT_TTL_MS,
                revealed: false,
                ended: None,
            },
        );
        self.open_of.insert(who.id, slot);
        out.push((
            who.id,
            Control::Slot {
                slot,
                ttl_s: SLOT_TTL_S,
            },
        ));
        out
    }

    fn confirm(
        &mut self,
        store: &dyn Store,
        who: &Identity,
        record: RecordFields,
        (sig_m, sig_p): (Bytes<64>, Bytes<64>),
        now: u64,
        out: &mut Vec<Outbound>,
    ) -> Result<Vec<DeviceKey>, StoreError> {
        let slot = record.slot;
        if who.role != Role::Mac || record.mac_id != who.id {
            out.push(refused(who, slot, Reason::Unknown));
            return Ok(Vec::new());
        }
        let pair_id = record.pair_id();
        if let Some(p) = store.pair(&pair_id)? {
            if p.mac == who.id {
                out.push((who.id, Control::PairConfirmed { pair_id }));
                return Ok(Vec::new());
            }
        }
        self.expire(slot, now, out);
        let entry = match self.slots.get(&slot).copied() {
            Some(e) if e.mac == who.id => e,
            _ => {
                out.push(refused(who, slot, Reason::Unknown));
                return Ok(Vec::new());
            }
        };
        if let Some(reason) = self.closed(store, &slot)? {
            out.push(refused(who, slot, reason));
            return Ok(Vec::new());
        }
        let phone_is_a_phone = store
            .device(&record.phone_id)?
            .is_some_and(|d| d.role == Role::Phone);
        let mac_is_a_mac = store
            .device(&record.mac_id)?
            .is_some_and(|d| d.role == Role::Mac);
        if !phone_is_a_phone || !mac_is_a_mac {
            out.push(refused(who, slot, Reason::Unknown));
            return Ok(Vec::new());
        }
        match entry.phone {
            None => {
                out.push(refused(who, slot, Reason::Unknown));
                return Ok(Vec::new());
            }
            Some(p) if p != record.phone_id => {
                out.push(refused(who, slot, Reason::Taken));
                return Ok(Vec::new());
            }
            Some(_) => {}
        }
        if !record.verify_m(&sig_m) || !record.verify_p(&sig_p) {
            out.push(refused(who, slot, Reason::Unknown));
            return Ok(Vec::new());
        }
        let pair = PairRecord {
            pair_id,
            mac: record.mac_id,
            phone: record.phone_id,
            mac_static: record.mac_static,
            phone_static: record.phone_static,
            slot,
            paired_at: record.paired_at,
            sig_m,
            acked: false,
        };
        store.insert_pair(&pair)?;
        self.end(slot, Ending::Paired(pair_id), now);
        out.push((pair.phone, paired_message(&pair)));
        out.push((who.id, Control::PairConfirmed { pair_id }));
        Ok(vec![pair.mac, pair.phone])
    }

    fn handle(
        &mut self,
        store: &dyn Store,
        who: &Identity,
        msg: Control,
        now: u64,
    ) -> Result<ControlOutcome, StoreError> {
        let mut out = Vec::new();
        let mut refresh = Vec::new();
        match msg {
            Control::SlotOpen {} if who.role == Role::Mac => {
                out = self.slot_open(who, now);
            }
            Control::PairCommit { slot, sealed, .. } if who.role == Role::Phone => {
                self.expire(slot, now, &mut out);
                if let Some(reason) = self.closed(store, &slot)? {
                    out.push(refused(who, slot, reason));
                } else {
                    let e = self.slots.get_mut(&slot).expect("an open slot");
                    if e.phone.is_some() {
                        out.push(refused(who, slot, Reason::Taken));
                    } else {
                        e.phone = Some(who.id);
                        e.deadline = now + SLOT_TTL_MS;
                        out.push((
                            e.mac,
                            Control::PairCommit {
                                slot,
                                sealed,
                                ttl_s: Some(SLOT_TTL_S),
                            },
                        ));
                    }
                }
            }
            Control::PairNonce { slot, sealed, .. } => {
                self.expire(slot, now, &mut out);
                match self.slots.get(&slot).copied() {
                    Some(e) if e.mac == who.id => match self.closed(store, &slot)? {
                        Some(reason) => out.push(refused(who, slot, reason)),
                        None => match e.phone {
                            Some(phone) => out.push((
                                phone,
                                Control::PairNonce {
                                    slot,
                                    sealed,
                                    ttl_s: Some(ttl_s(e.deadline, now)),
                                },
                            )),
                            None => out.push(refused(who, slot, Reason::Unknown)),
                        },
                    },
                    _ => out.push(refused(who, slot, Reason::Unknown)),
                }
            }
            Control::PairReveal { slot, sealed } => {
                self.expire(slot, now, &mut out);
                match self.slots.get(&slot).copied() {
                    Some(e) if e.phone == Some(who.id) => match self.closed(store, &slot)? {
                        Some(reason) => out.push(refused(who, slot, reason)),
                        None => {
                            self.slots.get_mut(&slot).expect("held").revealed = true;
                            out.push((e.mac, Control::PairReveal { slot, sealed }));
                        }
                    },
                    _ => out.push(refused(who, slot, Reason::Unknown)),
                }
            }
            Control::PairConfirm {
                record,
                sig_m,
                sig_p,
            } => {
                refresh = self.confirm(store, who, *record, (sig_m, sig_p), now, &mut out)?;
            }
            Control::PairDecline { slot } => {
                self.expire(slot, now, &mut out);
                if let Some(e) = self.slots.get(&slot).copied() {
                    if e.mac == who.id && e.ended.is_none() {
                        self.end(slot, Ending::Reason(Reason::Declined), now);
                        if let Some(phone) = e.phone {
                            out.push((phone, Control::PairDeclined { slot }));
                        }
                    }
                }
                self.answer(store, who, slot, &mut out)?;
            }
            Control::PairAbort { slot } => {
                self.expire(slot, now, &mut out);
                if let Some(e) = self.slots.get(&slot).copied() {
                    if e.is_party(&who.id) && e.ended.is_none() {
                        self.end(slot, Ending::Reason(Reason::Cancelled), now);
                        let other = if e.mac == who.id {
                            e.phone
                        } else {
                            Some(e.mac)
                        };
                        if let Some(other) = other {
                            out.push((other, ended(slot, Reason::Cancelled)));
                        }
                    }
                }
                self.answer(store, who, slot, &mut out)?;
            }
            Control::PairStatus { slot } => {
                self.expire(slot, now, &mut out);
                self.answer(store, who, slot, &mut out)?;
            }
            Control::PairedAck { pair_id } if who.role == Role::Phone => {
                if let Some(p) = store.pair(&pair_id)? {
                    if p.phone == who.id {
                        if let Some(old) = store.ack_pair(&pair_id)? {
                            for old_pair_id in &old {
                                let msg = Control::PairReplaced {
                                    old_pair_id: *old_pair_id,
                                    pair_id,
                                };
                                out.push((p.mac, msg.clone()));
                                out.push((p.phone, msg));
                            }
                            if !old.is_empty() {
                                refresh = vec![p.mac, p.phone];
                            }
                        }
                    }
                }
            }
            Control::Unpair { pair_id } => {
                if let Some(p) = store.pair(&pair_id)? {
                    if p.mac == who.id || p.phone == who.id {
                        store.delete_pair(&pair_id)?;
                        let peer = if p.mac == who.id { p.phone } else { p.mac };
                        out.push((peer, Control::Unpair { pair_id }));
                        refresh = vec![p.mac, p.phone];
                    }
                }
            }
            _ => {}
        }
        Ok(ControlOutcome { out, refresh })
    }
}

impl ControlHandler for RelayPairing {
    /// A phone gets `paired` again for each of its pairs not yet acked.
    fn on_login(&self, store: &dyn Store, who: &Identity) -> Vec<Control> {
        if who.role != Role::Phone {
            return Vec::new();
        }
        match store.pair_records_of(&who.id) {
            Ok(pairs) => pairs
                .iter()
                .filter(|p| !p.acked && p.phone == who.id)
                .map(paired_message)
                .collect(),
            Err(_) => Vec::new(),
        }
    }

    fn control(
        &self,
        store: &dyn Store,
        who: &Identity,
        head: &ControlHead,
        text: &str,
        now: u64,
    ) -> Result<ControlOutcome, StoreError> {
        let mut state = self.lock();
        // The per-slot gap comes before any lookup, as the control limit does.
        if matches!(head.t.as_str(), "pair_status" | "pair_abort") {
            let Some(slot) = head.slot else {
                return Ok(ControlOutcome::default());
            };
            if let Some(retry_ms) = state.gap(&who.id, slot, now) {
                return Ok(ControlOutcome {
                    out: vec![(
                        who.id,
                        Control::ControlLimited {
                            msg: head.t.clone(),
                            slot: Some(slot),
                            pair_id: None,
                            peer: None,
                            retry_ms,
                        },
                    )],
                    refresh: Vec::new(),
                });
            }
        }
        let Ok(msg) = Control::from_json(text) else {
            return Ok(ControlOutcome::default());
        };
        state.handle(store, who, msg, now)
    }

    /// Only a current connection's leave ends a slot, and only before the reveal.
    fn on_leave(
        &self,
        _store: &dyn Store,
        who: &Identity,
        current: bool,
    ) -> Result<ControlOutcome, StoreError> {
        if !current {
            return Ok(ControlOutcome::default());
        }
        let now = self.clock.now_ms();
        Ok(ControlOutcome {
            out: self.lock().leave(who, now),
            refresh: Vec::new(),
        })
    }

    /// Expires the slots that have run out, and forgets ended slots after an hour.
    fn tick(&self, now: u64) -> Vec<Outbound> {
        let mut state = self.lock();
        let mut out = Vec::new();
        let open: Vec<Bytes<16>> = state
            .slots
            .iter()
            .filter(|(_, e)| e.ended.is_none() && now >= e.deadline)
            .map(|(s, _)| *s)
            .collect();
        for slot in open {
            state.expire(slot, now, &mut out);
        }
        state
            .slots
            .retain(|_, e| !matches!(e.ended, Some((_, at)) if now >= at + ENDED_KEPT_MS));
        state.gaps.retain(|_, last| now < *last + STATUS_GAP_MS);
        state.limiter.prune(now);
        out
    }
}
