//! Pairing end to end (story 5a): a real relay with `RelayPairing` on a random port, the
//! CLI's client as the phone (the test does the phone's crypto), and core's `MacPairing`
//! as the Mac over a second CLI client. Covers a pairing, a refused commit, a cancel, a
//! re-pair and a lost ack.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use ed25519_dalek::SigningKey;
use rand::RngCore;
use relay_cli::{Client, Event};
use relay_core::{
    Clock, MacPairEvent, MacPairOut, MacPairing, MemoryMacPairStore, Store, SystemClock,
};
use relay_protocol::{
    commit_hash, open, pair_keys, parse_pair_code, sas_code, seal, Bytes, Control, DeviceKey,
    PairCode, PairId, PairKeys, Reason, RecordFields, Role, SasInputs, Sealed, SlotState,
    PAIR_COMMIT_LABEL, PAIR_NONCE_LABEL, PAIR_REVEAL_LABEL,
};
use relay_server::{serve, Config, SqliteStore};
use tokio::time::timeout;

const WAIT: Duration = Duration::from_secs(5);
/// The relay URL the Mac puts in its codes. The test relay listens on ws://localhost;
/// a code needs `wss://`, and the phone here never dials the code's URL.
const CODE_RELAY: &str = "wss://relay.test";

struct Relay {
    addr: SocketAddr,
    store: Arc<SqliteStore>,
    _dir: tempfile::TempDir,
    _running: relay_server::Relay,
}

impl Relay {
    fn url(&self) -> String {
        format!("ws://localhost:{}/", self.addr.port())
    }
}

/// A relay on 127.0.0.1:0 with the pairing handler and a SQLite store on a temp file.
async fn relay() -> Relay {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(SqliteStore::open(&dir.path().join("relay.db")).unwrap());
    let mut config = Config::new(
        "127.0.0.1:0".parse().unwrap(),
        vec!["localhost".into()],
        store.clone(),
    )
    .with_pairing();
    config.ping_interval = Duration::from_millis(200);
    config.ping_timeout = Duration::from_millis(2000);
    let running = serve(config).await.expect("relay starts");
    Relay {
        addr: running.addr,
        store,
        _dir: dir,
        _running: running,
    }
}

fn id_of(k: &SigningKey) -> DeviceKey {
    Bytes(k.verifying_key().to_bytes())
}

fn random32() -> [u8; 32] {
    let mut b = [0; 32];
    rand::rngs::OsRng.fill_bytes(&mut b);
    b
}

fn now() -> u64 {
    SystemClock.now_ms()
}

async fn next(client: &mut Client) -> Event {
    timeout(WAIT, client.next_event())
        .await
        .expect("an event in time")
        .expect("the connection is open")
}

/// The next pairing message, skipping presence.
async fn next_pairing(client: &mut Client) -> Control {
    loop {
        match next(client).await {
            Event::Pairing(msg) => return msg,
            Event::Presence { .. } => continue,
            other => panic!("expected a pairing message, got {other:?}"),
        }
    }
}

/// Waits (polling the store) until `check` holds, for at most `WAIT`.
async fn eventually(what: &str, check: impl Fn() -> bool) {
    let began = std::time::Instant::now();
    while !check() {
        assert!(began.elapsed() < WAIT, "timed out waiting until {what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// ADE: `MacPairing` over a CLI client logged in as the Mac.
struct Mac {
    client: Client,
    pairing: MacPairing,
    events: Vec<MacPairEvent>,
}

impl Mac {
    async fn connect(r: &Relay, key: &SigningKey, book: Arc<MemoryMacPairStore>) -> Mac {
        let client = Client::connect(&r.url(), Role::Mac, key).await.unwrap();
        let pairing = MacPairing::new(CODE_RELAY, key.clone(), [201; 32], "Studio Mac", book);
        let mut mac = Mac {
            client,
            pairing,
            events: Vec::new(),
        };
        match next(&mut mac.client).await {
            Event::Welcome { pairs, online } => {
                let out = mac
                    .pairing
                    .on_control(&Control::Welcome { pairs, online }, now());
                mac.run(out).await;
            }
            other => panic!("expected welcome, got {other:?}"),
        }
        mac
    }

    fn id(&self) -> DeviceKey {
        self.pairing.id()
    }

    async fn run(&mut self, out: MacPairOut) {
        self.events.extend(out.events);
        for msg in out.send {
            self.client.send(&msg).await.unwrap();
        }
    }

    /// Reads from the relay and lets `MacPairing` act on it, until it has acted on a
    /// message that `until` accepts.
    async fn handle_until(&mut self, until: impl Fn(&Control) -> bool) -> Control {
        loop {
            let msg = match next(&mut self.client).await {
                Event::Pairing(msg) => msg,
                Event::ControlLimited {
                    msg,
                    slot,
                    pair_id,
                    peer,
                    retry_ms,
                } => Control::ControlLimited {
                    msg,
                    slot,
                    pair_id,
                    peer,
                    retry_ms,
                },
                Event::Presence { .. } => continue,
                other => panic!("the Mac got {other:?}"),
            };
            let out = self.pairing.on_control(&msg, now());
            self.run(out).await;
            if until(&msg) {
                return msg;
            }
        }
    }

    /// Opens the view: the code shown.
    async fn open_view(&mut self) -> String {
        let out = self.pairing.open_view(now());
        self.run(out).await;
        self.handle_until(|m| matches!(m, Control::Slot { .. }))
            .await;
        self.last_code().expect("a code shown")
    }

    fn last_code(&self) -> Option<String> {
        self.events.iter().rev().find_map(|e| match e {
            MacPairEvent::ShowCode(c) => Some(c.clone()),
            _ => None,
        })
    }

    fn sas(&self) -> Option<(String, String)> {
        self.events.iter().rev().find_map(|e| match e {
            MacPairEvent::ShowSas { code, phone_name } => Some((code.clone(), phone_name.clone())),
            _ => None,
        })
    }

    async fn confirm(&mut self) {
        let out = self.pairing.confirm(now());
        self.run(out).await;
    }

    fn pairs(&self) -> Vec<PairId> {
        self.pairing
            .book()
            .pairs
            .iter()
            .map(|p| p.pair_id)
            .collect()
    }
}

/// The phone: a CLI client, and the phone's side of the crypto.
struct Phone {
    client: Client,
    key: SigningKey,
    statics: [u8; 32],
    attempt: Option<Attempt>,
}

struct Attempt {
    code: PairCode,
    keys: PairKeys,
    n_p: [u8; 32],
    n_m: Option<[u8; 32]>,
}

const PHONE_NAME: &[u8] = b"Ana's iPhone";

impl Phone {
    async fn connect(r: &Relay, key: &SigningKey) -> Phone {
        let mut client = Client::connect(&r.url(), Role::Phone, key).await.unwrap();
        assert!(matches!(next(&mut client).await, Event::Welcome { .. }));
        Phone {
            client,
            key: key.clone(),
            statics: random32(),
            attempt: None,
        }
    }

    fn id(&self) -> DeviceKey {
        id_of(&self.key)
    }

    fn slot(&self) -> Bytes<16> {
        Bytes(self.attempt.as_ref().unwrap().code.slot)
    }

    /// Scans `code` and commits; with `wrong_secret` it seals under another secret.
    async fn commit(&mut self, code: &str, wrong_secret: bool) {
        let mut code = parse_pair_code(code).unwrap();
        if wrong_secret {
            code.s = random32();
        }
        let keys = pair_keys(&code.s, &code.slot);
        let n_p = random32();
        let h = commit_hash(&self.id().0, &self.statics, PHONE_NAME, &n_p);
        let slot = Bytes(code.slot);
        self.attempt = Some(Attempt {
            code,
            keys,
            n_p,
            n_m: None,
        });
        let msg = Control::PairCommit {
            slot,
            sealed: Sealed(seal(&keys.pm, PAIR_COMMIT_LABEL, &[&h])),
            ttl_s: None,
        };
        self.client.send(&msg).await.unwrap();
    }

    /// Reads `pair_nonce` and reveals.
    async fn reveal(&mut self) {
        let msg = next_pairing(&mut self.client).await;
        let Control::PairNonce { sealed, ttl_s, .. } = msg else {
            panic!("expected pair_nonce, got {msg:?}")
        };
        assert!(ttl_s.is_some_and(|t| t > 0 && t <= 300));
        let a = self.attempt.as_mut().unwrap();
        let n_m = open(&a.keys.mp, &sealed.0, PAIR_NONCE_LABEL, 1).expect("the nonce opens");
        a.n_m = Some(n_m[0].clone().try_into().unwrap());
        let slot = Bytes(a.code.slot);
        let signed = RecordFields {
            mac_id: Bytes(a.code.id),
            mac_static: Bytes(a.code.x),
            phone_id: id_of(&self.key),
            phone_static: Bytes(self.statics),
            slot,
            paired_at: 0,
        };
        let sig_p = signed.sign_p(&self.key);
        let sealed = seal(
            &a.keys.pm,
            PAIR_REVEAL_LABEL,
            &[
                &id_of(&self.key).0,
                &self.statics,
                PHONE_NAME,
                &a.n_p,
                &sig_p.0,
            ],
        );
        let msg = Control::PairReveal {
            slot,
            sealed: Sealed(sealed),
        };
        self.client.send(&msg).await.unwrap();
    }

    fn sas(&self) -> String {
        let a = self.attempt.as_ref().unwrap();
        sas_code(&SasInputs {
            slot: a.code.slot,
            i_m: a.code.id,
            s_m: a.code.x,
            i_p: self.id().0,
            s_p: self.statics,
            n_m: a.n_m.unwrap(),
            n_p: a.n_p,
            s: a.code.s,
        })
    }

    /// Checks `paired` as in step 8: its `pair_id`.
    fn check_paired(&self, msg: &Control) -> PairId {
        let Control::Paired {
            record,
            sig_m,
            pair_id,
        } = msg
        else {
            panic!("expected paired, got {msg:?}")
        };
        let a = self.attempt.as_ref().unwrap();
        assert_eq!(
            (record.mac_id.0, record.mac_static.0),
            (a.code.id, a.code.x)
        );
        assert_eq!(
            (record.phone_id, record.phone_static.0),
            (self.id(), self.statics)
        );
        assert_eq!(record.slot.0, a.code.slot);
        assert!(record.verify_m(sig_m), "sig_M checks");
        assert_eq!(record.pair_id(), *pair_id);
        *pair_id
    }

    async fn ack(&mut self, pair_id: PairId) {
        self.client
            .send(&Control::PairedAck { pair_id })
            .await
            .unwrap();
    }
}

/// Steps 1 to 7: the 6 digits shown on the Mac, checked against the phone's.
async fn up_to_the_sas(mac: &mut Mac, phone: &mut Phone) {
    let code = mac.open_view().await;
    phone.commit(&code, false).await;
    mac.handle_until(|m| matches!(m, Control::PairCommit { .. }))
        .await;
    phone.reveal().await;
    mac.handle_until(|m| matches!(m, Control::PairReveal { .. }))
        .await;
    let (digits, name) = mac.sas().expect("the 6 digits shown");
    assert_eq!(digits, phone.sas(), "both sides show one code");
    assert_eq!(name, "Ana's iPhone");
}

/// Step 8 up to `paired` on the phone, not acked: the pair's id.
async fn confirmed(mac: &mut Mac, phone: &mut Phone) -> PairId {
    up_to_the_sas(mac, phone).await;
    mac.confirm().await;
    mac.handle_until(|m| matches!(m, Control::PairConfirmed { .. }))
        .await;
    let msg = next_pairing(&mut phone.client).await;
    phone.check_paired(&msg)
}

/// A whole pairing, acked and seen stored.
async fn pair(r: &Relay, mac: &mut Mac, phone: &mut Phone) -> PairId {
    let pair_id = confirmed(mac, phone).await;
    phone.ack(pair_id).await;
    eventually("the pair is acked", || {
        r.store.pair(&pair_id).unwrap().is_some_and(|p| p.acked)
    })
    .await;
    pair_id
}

fn keys() -> (SigningKey, SigningKey) {
    (
        SigningKey::generate(&mut rand::rngs::OsRng),
        SigningKey::generate(&mut rand::rngs::OsRng),
    )
}

#[tokio::test]
async fn the_cli_as_the_phone_pairs_with_cores_mac_side() {
    let r = relay().await;
    let (mac_key, phone_key) = keys();
    let book = Arc::new(MemoryMacPairStore::default());
    let mut mac = Mac::connect(&r, &mac_key, book.clone()).await;
    let mut phone = Phone::connect(&r, &phone_key).await;

    let pair_id = confirmed(&mut mac, &mut phone).await;
    // Stored when the Mac confirmed, not yet acked; the Mac holds it.
    assert!(!r.store.pair(&pair_id).unwrap().unwrap().acked);
    assert_eq!(mac.pairs(), vec![pair_id]);
    assert!(mac
        .events
        .iter()
        .any(|e| matches!(e, MacPairEvent::Paired { pair_id: p, phone: who, .. } if *p == pair_id && *who == phone.id())));
    phone.ack(pair_id).await;
    eventually("the pair is acked", || {
        r.store.pair(&pair_id).unwrap().unwrap().acked
    })
    .await;

    // Both log in again and the relay lists the pair to each.
    phone.client.close().await;
    mac.client.close().await;
    let mac = Mac::connect(&r, &mac_key, book).await;
    assert_eq!(mac.pairs(), vec![pair_id]);
    let mut again = Client::connect(&r.url(), Role::Phone, &phone_key)
        .await
        .unwrap();
    match next(&mut again).await {
        Event::Welcome { pairs, online } => {
            assert_eq!(pairs.len(), 1);
            assert_eq!((pairs[0].pair_id, pairs[0].peer_id), (pair_id, mac.id()));
            assert_eq!(online, vec![mac.id()]);
        }
        other => panic!("expected welcome, got {other:?}"),
    }
}

#[tokio::test]
async fn a_refused_commit_stores_nothing() {
    let r = relay().await;
    let (mac_key, phone_key) = keys();
    let mut mac = Mac::connect(&r, &mac_key, Arc::default()).await;
    let mut phone = Phone::connect(&r, &phone_key).await;

    // A slot the relay never opened.
    let never = Bytes([9; 16]);
    let msg = Control::PairCommit {
        slot: never,
        sealed: Sealed(vec![1; 48]),
        ttl_s: None,
    };
    phone.client.send(&msg).await.unwrap();
    assert_eq!(
        next_pairing(&mut phone.client).await,
        Control::PairRefused {
            slot: never,
            reason: Reason::Unknown
        }
    );

    // A commit under another secret: the Mac refuses it, and shows a new code.
    let first = mac.open_view().await;
    phone.commit(&first, true).await;
    let slot = phone.slot();
    mac.handle_until(|m| matches!(m, Control::Slot { .. }))
        .await;
    assert!(mac
        .events
        .contains(&MacPairEvent::Rejected(relay_core::Rejection::WrongSecret)));
    assert_eq!(
        next_pairing(&mut phone.client).await,
        Control::PairEnded {
            slot,
            reason: Reason::Cancelled
        }
    );
    let second = mac.last_code().unwrap();
    assert_ne!(second, first);

    // A second phone's commit to a slot already committed is refused `taken`.
    phone.commit(&second, false).await;
    mac.handle_until(|m| matches!(m, Control::PairCommit { .. }))
        .await;
    let (_, other_key) = keys();
    let mut other = Phone::connect(&r, &other_key).await;
    other.commit(&second, false).await;
    assert_eq!(
        next_pairing(&mut other.client).await,
        Control::PairRefused {
            slot: other.slot(),
            reason: Reason::Taken
        }
    );
    assert!(r.store.pair_records_of(&mac.id()).unwrap().is_empty());
    assert!(mac.pairing.book().pending.is_empty());
}

#[tokio::test]
async fn a_cancel_from_either_side_ends_the_slot_and_stores_nothing() {
    let r = relay().await;
    let (mac_key, phone_key) = keys();
    let mut mac = Mac::connect(&r, &mac_key, Arc::default()).await;
    let mut phone = Phone::connect(&r, &phone_key).await;

    // The phone cancels after the reveal: the Mac's view closes, a late confirm is moot.
    up_to_the_sas(&mut mac, &mut phone).await;
    let slot = phone.slot();
    phone
        .client
        .send(&Control::PairAbort { slot })
        .await
        .unwrap();
    assert_eq!(
        next_pairing(&mut phone.client).await,
        Control::PairState {
            slot,
            state: SlotState::Ended,
            reason: Some(Reason::Cancelled)
        }
    );
    mac.handle_until(|m| matches!(m, Control::PairEnded { .. }))
        .await;
    assert!(mac.events.contains(&MacPairEvent::Ended {
        slot,
        reason: Reason::Cancelled
    }));
    mac.confirm().await;
    assert!(mac.pairing.book().pending.is_empty());

    // ADE closes its view before the reveal: the phone learns at once.
    let code = mac.open_view().await;
    phone.commit(&code, false).await;
    mac.handle_until(|m| matches!(m, Control::PairCommit { .. }))
        .await;
    let slot = phone.slot();
    let out = mac.pairing.close_view(now());
    mac.run(out).await;
    assert!(matches!(
        next_pairing(&mut phone.client).await,
        Control::PairNonce { slot: s, .. } if s == slot
    ));
    assert_eq!(
        next_pairing(&mut phone.client).await,
        Control::PairEnded {
            slot,
            reason: Reason::Cancelled
        }
    );
    mac.handle_until(|m| matches!(m, Control::PairState { .. }))
        .await;
    assert!(r.store.pair_records_of(&mac.id()).unwrap().is_empty());
}

#[tokio::test]
async fn a_re_pair_replaces_the_old_pair_at_the_phones_ack() {
    let r = relay().await;
    let (mac_key, phone_key) = keys();
    let mut mac = Mac::connect(&r, &mac_key, Arc::default()).await;
    let mut phone = Phone::connect(&r, &phone_key).await;
    let old = pair(&r, &mut mac, &mut phone).await;

    let new = confirmed(&mut mac, &mut phone).await;
    // Until the phone's ack, the old pair stays, on the relay and on the Mac.
    assert!(r.store.pair(&old).unwrap().is_some());
    assert_eq!(mac.pairs(), vec![old, new]);
    phone.ack(new).await;
    assert_eq!(
        next_pairing(&mut phone.client).await,
        Control::PairReplaced {
            old_pair_id: old,
            pair_id: new
        }
    );
    let before = mac.events.len();
    mac.handle_until(|m| matches!(m, Control::PairReplaced { .. }))
        .await;
    assert_eq!(mac.pairs(), vec![new]);
    assert!(mac.events[before..].is_empty(), "the Mac shows nothing");
    assert_eq!(r.store.pair(&old).unwrap(), None);
    assert!(r.store.pair(&new).unwrap().unwrap().acked);
}

#[tokio::test]
async fn a_lost_ack_is_made_good_when_the_phone_logs_in_again() {
    let r = relay().await;
    let (mac_key, phone_key) = keys();
    let mut mac = Mac::connect(&r, &mac_key, Arc::default()).await;
    let mut phone = Phone::connect(&r, &phone_key).await;
    let pair_id = confirmed(&mut mac, &mut phone).await;
    // The phone goes before it acks.
    phone.client.close().await;
    assert!(!r.store.pair(&pair_id).unwrap().unwrap().acked);

    // At its next login `paired` comes again, before `welcome`.
    let mut client = Client::connect(&r.url(), Role::Phone, &phone_key)
        .await
        .unwrap();
    let msg = match next(&mut client).await {
        Event::Pairing(msg) => msg,
        other => panic!("expected paired before welcome, got {other:?}"),
    };
    phone.client = client;
    assert_eq!(phone.check_paired(&msg), pair_id);
    match next(&mut phone.client).await {
        Event::Welcome { pairs, .. } => {
            assert_eq!(
                pairs.iter().map(|p| p.pair_id).collect::<Vec<_>>(),
                vec![pair_id]
            )
        }
        other => panic!("expected welcome, got {other:?}"),
    }
    phone.ack(pair_id).await;
    eventually("the pair is acked", || {
        r.store.pair(&pair_id).unwrap().unwrap().acked
    })
    .await;
    assert_eq!(mac.pairs(), vec![pair_id]);

    // Acked: the next login brings no `paired`.
    phone.client.close().await;
    let mut client = Client::connect(&r.url(), Role::Phone, &phone_key)
        .await
        .unwrap();
    assert!(matches!(next(&mut client).await, Event::Welcome { .. }));
}
