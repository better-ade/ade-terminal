//! An in-memory `Store`, for this crate's tests (story 5a). Pairs keep their insertion
//! order, as SQLite's rowid does.

use std::collections::HashMap;
use std::sync::Mutex;

use relay_protocol::{DeviceKey, PairId, PairInfo, Role};

use crate::{
    CleanupCounts, DeviceRecord, PairDirectory, PairRecord, Registered, Store, StoreCounts,
    StoreError,
};

#[derive(Default)]
pub(crate) struct MemoryStore {
    devices: Mutex<HashMap<DeviceKey, DeviceRecord>>,
    pairs: Mutex<Vec<PairRecord>>,
}

impl MemoryStore {
    pub(crate) fn all_pairs(&self) -> Vec<PairRecord> {
        self.pairs.lock().unwrap().clone()
    }
}

impl PairDirectory for MemoryStore {
    fn peers_of(&self, id: &DeviceKey) -> Result<Vec<PairInfo>, StoreError> {
        Ok(self
            .pair_records_of(id)?
            .into_iter()
            .map(|p| {
                let (peer_id, peer_role) = if p.mac == *id {
                    (p.phone, Role::Phone)
                } else {
                    (p.mac, Role::Mac)
                };
                PairInfo {
                    pair_id: p.pair_id,
                    peer_id,
                    peer_role,
                }
            })
            .collect())
    }
}

impl Store for MemoryStore {
    fn device(&self, id: &DeviceKey) -> Result<Option<DeviceRecord>, StoreError> {
        Ok(self.devices.lock().unwrap().get(id).copied())
    }

    fn register(&self, id: &DeviceKey, role: Role, now: u64) -> Result<Registered, StoreError> {
        let mut devices = self.devices.lock().unwrap();
        match devices.get_mut(id) {
            Some(d) if d.role != role => Err(StoreError::RoleConflict),
            Some(d) => {
                d.last_seen = now;
                Ok(Registered { new: false })
            }
            None => {
                devices.insert(
                    *id,
                    DeviceRecord {
                        id: *id,
                        role,
                        first_seen: now,
                        last_seen: now,
                    },
                );
                Ok(Registered { new: true })
            }
        }
    }

    fn touch(&self, id: &DeviceKey, now: u64) -> Result<bool, StoreError> {
        Ok(self
            .devices
            .lock()
            .unwrap()
            .get_mut(id)
            .map(|d| d.last_seen = now)
            .is_some())
    }

    fn insert_pair(&self, pair: &PairRecord) -> Result<(), StoreError> {
        let devices = self.devices.lock().unwrap();
        if !devices.contains_key(&pair.mac) || !devices.contains_key(&pair.phone) {
            return Err(StoreError::Failed("constraint"));
        }
        let mut pairs = self.pairs.lock().unwrap();
        if pairs.iter().any(|p| p.pair_id == pair.pair_id) {
            return Err(StoreError::Failed("constraint"));
        }
        pairs.push(*pair);
        Ok(())
    }

    fn pair(&self, pair_id: &PairId) -> Result<Option<PairRecord>, StoreError> {
        Ok(self
            .pairs
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.pair_id == *pair_id)
            .copied())
    }

    fn set_acked(&self, pair_id: &PairId) -> Result<bool, StoreError> {
        let mut pairs = self.pairs.lock().unwrap();
        Ok(pairs
            .iter_mut()
            .find(|p| p.pair_id == *pair_id)
            .map(|p| p.acked = true)
            .is_some())
    }

    fn delete_pair(&self, pair_id: &PairId) -> Result<bool, StoreError> {
        let mut pairs = self.pairs.lock().unwrap();
        let before = pairs.len();
        pairs.retain(|p| p.pair_id != *pair_id);
        Ok(pairs.len() < before)
    }

    fn pair_records_of(&self, id: &DeviceKey) -> Result<Vec<PairRecord>, StoreError> {
        Ok(self
            .pairs
            .lock()
            .unwrap()
            .iter()
            .filter(|p| p.mac == *id || p.phone == *id)
            .copied()
            .collect())
    }

    fn ack_pair(&self, pair_id: &PairId) -> Result<Option<Vec<PairId>>, StoreError> {
        let mut pairs = self.pairs.lock().unwrap();
        let Some(me) = pairs.iter().find(|p| p.pair_id == *pair_id).copied() else {
            return Ok(None);
        };
        let old: Vec<PairId> = pairs
            .iter()
            .filter(|p| {
                p.acked && p.mac == me.mac && p.phone == me.phone && p.pair_id != me.pair_id
            })
            .map(|p| p.pair_id)
            .collect();
        pairs.retain(|p| !old.contains(&p.pair_id));
        for p in pairs.iter_mut().filter(|p| p.pair_id == *pair_id) {
            p.acked = true;
        }
        Ok(Some(old))
    }

    fn put_push_token(&self, _: &DeviceKey, _: &str, _: &str, _: u64) -> Result<(), StoreError> {
        Ok(())
    }

    fn cleanup(&self, _: u64, _: u64, _: &[DeviceKey]) -> Result<CleanupCounts, StoreError> {
        Ok(CleanupCounts::default())
    }

    fn counts(&self) -> Result<StoreCounts, StoreError> {
        let pairs = self.pairs.lock().unwrap();
        Ok(StoreCounts {
            devices: self.devices.lock().unwrap().len() as u64,
            pairs: pairs.len() as u64,
            pairs_acked: pairs.iter().filter(|p| p.acked).count() as u64,
            push_tokens: 0,
        })
    }
}
