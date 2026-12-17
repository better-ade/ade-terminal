//! Pairing's wire types (story 5a): seals as bytes, the reasons and slot states, and the
//! record of step 8, with its signatures and `pair_id`.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::SigningKey;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use sha2::{Digest, Sha256};

use crate::labels::{PAIR_COMMIT_HASH_LABEL, PAIR_PHONE_SIG_LABEL, PAIR_RECORD_LABEL};
use crate::{enc, sign, verify, Bytes, DeviceKey, PairId};

/// A seal of any length (`pair_commit`, `pair_nonce`, `pair_reveal`), carried on the
/// wire as unpadded base64url. The relay forwards it unread.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct Sealed(pub Vec<u8>);

impl Serialize for Sealed {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&URL_SAFE_NO_PAD.encode(&self.0))
    }
}

impl<'de> Deserialize<'de> for Sealed {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let text = String::deserialize(d)?;
        URL_SAFE_NO_PAD
            .decode(text.as_bytes())
            .map(Sealed)
            .map_err(serde::de::Error::custom)
    }
}

/// Why a slot isn't open, shared by `pair_state`, `pair_ended` and `pair_refused`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    /// The relay has no record of the slot (never opened, ended over an hour ago, or
    /// lost in a restart), or the asker isn't one of its parties.
    Unknown,
    /// It ran out.
    Expired,
    /// Another phone's commit holds it, or a different record was confirmed on it.
    Taken,
    /// A party aborted it, or the Mac opened a new slot.
    Cancelled,
    /// The Mac declined.
    Declined,
    /// A party disconnected before the reveal reached the Mac.
    Disconnected,
    /// It paired, and that pair has since been unpaired.
    Unpaired,
}

/// A slot's state in `pair_state`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SlotState {
    Open,
    Paired,
    Ended,
}

/// The record fields of step 8, as `pair_confirm` and `paired` carry them at their top
/// level: `mac_id` (`I_M`), `mac_static` (`S_M`), `phone_id` (`I_P`), `phone_static`
/// (`S_P`), `slot` and `paired_at` (Unix ms, the Mac's clock).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct RecordFields {
    pub mac_id: DeviceKey,
    pub mac_static: Bytes<32>,
    pub phone_id: DeviceKey,
    pub phone_static: Bytes<32>,
    pub slot: Bytes<16>,
    pub paired_at: u64,
}

impl RecordFields {
    /// `R = enc(PAIR_RECORD_LABEL, I_M, S_M, I_P, S_P, slot, u64be(paired_at))`.
    pub fn record(&self) -> Vec<u8> {
        let at = self.paired_at.to_be_bytes();
        enc(PAIR_RECORD_LABEL, &self.parts(&at))
    }

    /// `pair_id = SHA-256(R)[..16]`.
    pub fn pair_id(&self) -> PairId {
        let digest = Sha256::digest(self.record());
        let mut id = [0u8; 16];
        id.copy_from_slice(&digest[..16]);
        Bytes(id)
    }

    /// `sig_M = Sign(I_M, R)`.
    pub fn sign_m(&self, mac: &SigningKey) -> Bytes<64> {
        let at = self.paired_at.to_be_bytes();
        Bytes(sign(mac, PAIR_RECORD_LABEL, &self.parts(&at)))
    }

    /// Whether `sig` is `mac_id`'s signature over `R`.
    pub fn verify_m(&self, sig: &Bytes<64>) -> bool {
        let at = self.paired_at.to_be_bytes();
        verify(&self.mac_id.0, PAIR_RECORD_LABEL, &self.parts(&at), &sig.0)
    }

    /// `sig_P = Sign(I_P, enc(PAIR_PHONE_SIG_LABEL, slot, I_M, S_M, I_P, S_P))`.
    /// `paired_at` isn't in it: the phone signs before the Mac picks it.
    pub fn sign_p(&self, phone: &SigningKey) -> Bytes<64> {
        Bytes(sign(phone, PAIR_PHONE_SIG_LABEL, &self.phone_parts()))
    }

    /// Whether `sig` is `phone_id`'s `sig_P` over these keys and slot.
    pub fn verify_p(&self, sig: &Bytes<64>) -> bool {
        verify(
            &self.phone_id.0,
            PAIR_PHONE_SIG_LABEL,
            &self.phone_parts(),
            &sig.0,
        )
    }

    fn parts<'a>(&'a self, at: &'a [u8; 8]) -> [&'a [u8]; 6] {
        [
            &self.mac_id.0,
            &self.mac_static.0,
            &self.phone_id.0,
            &self.phone_static.0,
            &self.slot.0,
            at,
        ]
    }

    fn phone_parts(&self) -> [&[u8]; 5] {
        [
            &self.slot.0,
            &self.mac_id.0,
            &self.mac_static.0,
            &self.phone_id.0,
            &self.phone_static.0,
        ]
    }
}

/// `H = SHA-256(enc(PAIR_COMMIT_HASH_LABEL, I_P, S_P, name, N_P))`, over the name's
/// bytes as sent.
pub fn commit_hash(i_p: &[u8; 32], s_p: &[u8; 32], name: &[u8], n_p: &[u8; 32]) -> [u8; 32] {
    Sha256::digest(enc(PAIR_COMMIT_HASH_LABEL, &[i_p, s_p, name, n_p])).into()
}
