//! Commit-then-reveal pairing (story 5a): the relay's slot machine and pairs handling
//! (`RelayPairing`, a `ControlHandler`), and the Mac's side (`MacPairing`).

mod mac;
mod relay;

pub use mac::{
    MacPair, MacPairBook, MacPairEvent, MacPairOut, MacPairState, MacPairStore, MacPairing,
    MemoryMacPairStore, PendingPair, Rejection, ASK_EVERY_MS, PHONE_NAME_FALLBACK,
};
pub use relay::RelayPairing;

/// A slot's lifetime from `slot`, and again from the first commit.
pub const SLOT_TTL_MS: u64 = 300_000;
/// `SLOT_TTL_MS` in the seconds `slot` and the delivered commit carry.
pub const SLOT_TTL_S: u64 = SLOT_TTL_MS / 1000;
/// How long an ended slot's id, reason and parties are kept.
pub const ENDED_KEPT_MS: u64 = 60 * 60 * 1000;
/// One `pair_status` or `pair_abort` per sender per slot in this time.
pub const STATUS_GAP_MS: u64 = 5_000;

#[cfg(test)]
mod mac_tests;
#[cfg(test)]
mod relay_tests;
