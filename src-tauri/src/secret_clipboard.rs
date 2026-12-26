//! The clipboard half of the Secrets tab's Copy: the value is written here, in
//! Rust, flagged to stay on this Mac and out of clipboard history, and cleared
//! after `TTL` or on quit, only while the clipboard still holds it. Only the
//! value's hash is kept. Contract: `.ade/context/vault-read.md`.

use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager, RunEvent, Runtime};

/// How long a copied value stays on the clipboard.
pub const TTL: Duration = Duration::from_secs(30);
/// How often the wall clock is looked at, so a sleep past `TTL` clears at once.
const POLL: Duration = Duration::from_millis(500);
/// How many looks the watcher gives a clipboard that can't be read or cleared:
/// about a minute at `POLL`.
const READ_TRIES: u32 = 120;
/// How many tries quitting waits for.
const QUIT_TRIES: u32 = 5;

/// What a write asks of the system clipboard.
#[derive(Clone, Copy, PartialEq)]
pub struct Protection {
    /// Marked as a password (clipboard managers skip it).
    pub concealed: bool,
    /// Not offered to the user's other devices (macOS).
    pub local_only: bool,
    /// Not kept in clipboard history.
    pub no_history: bool,
    /// Not uploaded to the cloud clipboard (Windows).
    pub no_cloud: bool,
    /// Not processed by clipboard monitors (Windows).
    pub no_monitor: bool,
}

/// Every protection there is: the only way a secret is written.
pub const SECRET: Protection =
    Protection { concealed: true, local_only: true, no_history: true, no_cloud: true, no_monitor: true };

/// The clipboard. The errors carry nothing: a clipboard error is never shown or
/// logged.
pub trait Board: Send {
    fn write(&mut self, value: &str, protection: Protection) -> Result<(), ()>;
    /// `Ok(None)`: it shows no text.
    fn read(&mut self) -> Result<Option<String>, ()>;
    fn clear(&mut self) -> Result<(), ()>;
}

pub type Factory = Box<dyn Fn() -> Result<Box<dyn Board>, ()> + Send + Sync>;
pub type Clock = Box<dyn Fn() -> SystemTime + Send + Sync>;

struct Held {
    hash: [u8; 32],
    copied_at: SystemTime,
    generation: u64,
    failed: u32,
}

#[derive(Default)]
struct State {
    /// Kept until the clear: on X11 the contents live only as long as it does.
    board: Option<Box<dyn Board>>,
    held: Option<Held>,
    generation: u64,
    /// The app is quitting: nothing more is written.
    quit: bool,
}

struct Inner {
    factory: Factory,
    clock: Clock,
    poll: Duration,
    state: Mutex<State>,
}

/// The app's one copied secret, in Tauri's state.
#[derive(Clone)]
pub struct SecretClipboard(Arc<Inner>);

/// What a look at the clipboard found.
enum Outcome {
    /// Ours is gone: cleared here, or replaced by something else.
    Done,
    /// It couldn't be read or cleared, or showed no text.
    Failed,
}

fn hash(value: &str) -> [u8; 32] {
    Sha256::digest(value.as_bytes()).into()
}

/// Clears the clipboard if it still holds the value with this hash.
fn clear_if_ours(board: &mut dyn Board, ours: &[u8; 32]) -> Outcome {
    match board.read() {
        Ok(Some(text)) if hash(&text) == *ours => match board.clear() {
            Ok(()) => Outcome::Done,
            Err(()) => Outcome::Failed,
        },
        Ok(Some(_)) => Outcome::Done,
        // No text: Windows also answers this when it could not read, so look again.
        Ok(None) | Err(()) => Outcome::Failed,
    }
}

impl SecretClipboard {
    pub fn new(factory: Factory, clock: Clock, poll: Duration) -> Self {
        Self(Arc::new(Inner { factory, clock, poll, state: Mutex::default() }))
    }

    pub fn system() -> Self {
        Self::new(Box::new(system::open), Box::new(SystemTime::now), POLL)
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Writes `value` and starts its `TTL`; an earlier copy's timer is over.
    pub fn copy(&self, value: &str) -> Result<(), ()> {
        let mut state = self.state();
        let state = &mut *state;
        if state.quit {
            return Err(());
        }
        let board = match state.board.as_mut() {
            Some(board) => board,
            None => state.board.insert((self.0.factory)()?),
        };
        if board.write(value, SECRET).is_ok() {
            self.hold(state, value);
            return Ok(());
        }
        // A failed write can still have placed the value (Windows adds the
        // exclusions after the text): take it back, or watch it.
        match board.read() {
            Ok(Some(text)) if hash(&text) == hash(value) => {
                if board.clear().is_ok() {
                    state.held = None;
                    state.board = None;
                } else {
                    self.hold(state, value);
                }
            }
            Err(()) if state.held.is_none() => self.hold(state, value),
            _ => {
                if state.held.is_none() {
                    state.board = None;
                }
            }
        }
        Err(())
    }

    /// Records what was written and starts the watcher that clears it.
    fn hold(&self, state: &mut State, value: &str) {
        state.generation += 1;
        let generation = state.generation;
        state.held = Some(Held {
            hash: hash(value),
            copied_at: (self.0.clock)(),
            generation,
            failed: 0,
        });
        let watcher = self.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(watcher.0.poll);
            if !watcher.tick(generation) {
                break;
            }
        });
    }

    /// Clears ours if it is still there, and forgets it once it is gone.
    fn look(state: &mut State) -> Outcome {
        let (Some(board), Some(held)) = (state.board.as_mut(), state.held.as_ref()) else {
            return Outcome::Done;
        };
        let outcome = clear_if_ours(board.as_mut(), &held.hash);
        if let Outcome::Done = outcome {
            state.held = None;
            state.board = None;
        }
        outcome
    }

    /// One look by the watcher of copy `generation`; false when it should stop.
    fn tick(&self, generation: u64) -> bool {
        let mut state = self.state();
        let now = (self.0.clock)();
        match &state.held {
            Some(held) if held.generation == generation => {
                // A clock set back counts as due: it must not stretch the time.
                if now >= held.copied_at && now < held.copied_at + TTL {
                    return true;
                }
            }
            _ => return false,
        }
        match Self::look(&mut state) {
            Outcome::Done => false,
            Outcome::Failed => match state.held.as_mut() {
                Some(held) => {
                    held.failed += 1;
                    // Kept after giving up, so that quitting tries once more.
                    held.failed < READ_TRIES
                }
                None => false,
            },
        }
    }

    /// On quit: clears our value without waiting for `TTL`.
    pub fn clear_now(&self) {
        let mut state = self.state();
        state.quit = true;
        for _ in 0..QUIT_TRIES {
            match Self::look(&mut state) {
                Outcome::Done => return,
                Outcome::Failed => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }
}

/// The app's run-event handler: a normal quit clears a copied secret.
pub fn on_run_event<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    if let RunEvent::Exit = event {
        if let Some(clipboard) = app.try_state::<SecretClipboard>() {
            clipboard.clear_now();
        }
    }
}

mod system {
    use super::{Board, Protection};
    use arboard::{Clipboard, Error};

    struct System(Clipboard);

    pub fn open() -> Result<Box<dyn Board>, ()> {
        Clipboard::new()
            .map(|clipboard| Box::new(System(clipboard)) as Box<dyn Board>)
            .map_err(|_| ())
    }

    impl Board for System {
        #[cfg(target_os = "macos")]
        fn write(&mut self, value: &str, protection: Protection) -> Result<(), ()> {
            objc2::rc::autoreleasepool(|_| {
                write_pasteboard(&objc2_app_kit::NSPasteboard::generalPasteboard(), value, protection)
            })
        }

        #[cfg(windows)]
        fn write(&mut self, value: &str, protection: Protection) -> Result<(), ()> {
            use arboard::SetExtWindows;
            let mut set = self.0.set();
            if protection.no_cloud {
                set = set.exclude_from_cloud();
            }
            if protection.no_history {
                set = set.exclude_from_history();
            }
            if protection.no_monitor {
                set = set.exclude_from_monitoring();
            }
            set.text(value).map_err(|_| ())
        }

        #[cfg(all(unix, not(target_os = "macos")))]
        fn write(&mut self, value: &str, protection: Protection) -> Result<(), ()> {
            use arboard::SetExtLinux;
            let mut set = self.0.set();
            if protection.no_history || protection.concealed {
                set = set.exclude_from_history();
            }
            set.text(value).map_err(|_| ())
        }

        fn read(&mut self) -> Result<Option<String>, ()> {
            match self.0.get_text() {
                Ok(text) => Ok(Some(text)),
                Err(Error::ContentNotAvailable) => Ok(None),
                Err(_) => Err(()),
            }
        }

        fn clear(&mut self) -> Result<(), ()> {
            self.0.clear().map_err(|_| ())
        }
    }

    /// `CurrentHostOnly` keeps the item off the user's other devices.
    #[cfg(target_os = "macos")]
    pub fn contents_options(protection: Protection) -> objc2_app_kit::NSPasteboardContentsOptions {
        use objc2_app_kit::NSPasteboardContentsOptions;
        if protection.local_only {
            NSPasteboardContentsOptions::CurrentHostOnly
        } else {
            NSPasteboardContentsOptions::empty()
        }
    }

    /// arboard cannot keep an item off the user's other devices, so macOS is
    /// written here: this Mac only, and marked as a password.
    #[cfg(target_os = "macos")]
    pub fn write_pasteboard(
        pasteboard: &objc2_app_kit::NSPasteboard,
        value: &str,
        protection: Protection,
    ) -> Result<(), ()> {
        use objc2_app_kit::NSPasteboardTypeString;
        use objc2_foundation::NSString;

        pasteboard.prepareForNewContentsWithOptions(contents_options(protection));
        // The marker goes first: the value is never on the pasteboard unmarked.
        if protection.concealed {
            let marker = NSString::from_str("org.nspasteboard.ConcealedType");
            if !pasteboard.setString_forType(&NSString::from_str(""), &marker) {
                return Err(());
            }
        }
        // SAFETY: a constant AppKit exports for the life of the process.
        let text = unsafe { NSPasteboardTypeString };
        if pasteboard.setString_forType(&NSString::from_str(value), text) {
            Ok(())
        } else {
            pasteboard.clearContents();
            Err(())
        }
    }
}

#[cfg(test)]
pub(crate) mod fake {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// What the fake clipboard holds and what was asked of it.
    #[derive(Default)]
    pub struct Pad {
        pub text: Option<String>,
        pub writes: Vec<(String, Protection)>,
        pub clears: usize,
        pub reads: usize,
        pub fail_write: bool,
        pub fail_read: bool,
        /// Windows: the text lands, then adding a protection fails.
        pub half_write: bool,
        pub fail_clear: bool,
    }

    #[derive(Clone)]
    pub struct Fake {
        pub pad: Arc<Mutex<Pad>>,
        pub time: Arc<Mutex<SystemTime>>,
        pub open_boards: Arc<AtomicUsize>,
    }

    struct FakeBoard(Fake);

    impl Drop for FakeBoard {
        fn drop(&mut self) {
            self.0.open_boards.fetch_sub(1, Ordering::SeqCst);
        }
    }

    impl Board for FakeBoard {
        fn write(&mut self, value: &str, protection: Protection) -> Result<(), ()> {
            let mut pad = self.0.pad.lock().unwrap();
            if pad.fail_write {
                return Err(());
            }
            pad.writes.push((value.to_string(), protection));
            pad.text = Some(value.to_string());
            if pad.half_write {
                return Err(());
            }
            Ok(())
        }
        fn read(&mut self) -> Result<Option<String>, ()> {
            let mut pad = self.0.pad.lock().unwrap();
            pad.reads += 1;
            if pad.fail_read {
                return Err(());
            }
            Ok(pad.text.clone())
        }
        fn clear(&mut self) -> Result<(), ()> {
            let mut pad = self.0.pad.lock().unwrap();
            pad.clears += 1;
            if pad.fail_clear {
                return Err(());
            }
            pad.text = None;
            Ok(())
        }
    }

    impl Fake {
        pub fn new() -> Self {
            Self {
                pad: Arc::default(),
                time: Arc::new(Mutex::new(SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000))),
                open_boards: Arc::default(),
            }
        }
        pub fn clipboard(&self, poll: Duration) -> SecretClipboard {
            let (boards, time) = (self.clone(), self.time.clone());
            SecretClipboard::new(
                Box::new(move || {
                    boards.open_boards.fetch_add(1, Ordering::SeqCst);
                    Ok(Box::new(FakeBoard(boards.clone())) as Box<dyn Board>)
                }),
                Box::new(move || *time.lock().unwrap()),
                poll,
            )
        }
        pub fn pass(&self, secs: u64) {
            *self.time.lock().unwrap() += Duration::from_secs(secs);
        }
        pub fn text(&self) -> Option<String> {
            self.pad.lock().unwrap().text.clone()
        }
        pub fn open(&self) -> usize {
            self.open_boards.load(Ordering::SeqCst)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::Fake;
    use super::*;

    const HOUR: Duration = Duration::from_secs(3600);
    const VALUE: &str = "sentinel-not-a-real-key-7f3a";

    fn copied() -> (Fake, SecretClipboard) {
        let fake = Fake::new();
        let clip = fake.clipboard(HOUR);
        clip.copy(VALUE).unwrap();
        (fake, clip)
    }

    fn generation(clip: &SecretClipboard) -> u64 {
        clip.state().generation
    }

    #[test]
    fn vc_clears_after_30s_only_if_unchanged() {
        let (fake, clip) = copied();
        fake.pass(29);
        assert!(clip.tick(generation(&clip)));
        assert_eq!(fake.text().as_deref(), Some(VALUE));
        fake.pass(1);
        assert!(!clip.tick(generation(&clip)));
        assert_eq!(fake.text(), None);

        let (fake, clip) = copied();
        fake.pad.lock().unwrap().text = Some("something else".into());
        fake.pass(30);
        assert!(!clip.tick(generation(&clip)));
        assert_eq!(fake.text().as_deref(), Some("something else"));
        assert_eq!(fake.pad.lock().unwrap().clears, 0);
    }

    #[test]
    fn vc_second_copy_restarts_the_timer() {
        let (fake, clip) = copied();
        let first = generation(&clip);
        fake.pass(20);
        clip.copy(VALUE).unwrap();
        fake.pass(15);
        assert!(!clip.tick(first), "the first timer is over");
        assert!(clip.tick(generation(&clip)));
        assert_eq!(fake.text().as_deref(), Some(VALUE));
        fake.pass(15);
        clip.tick(generation(&clip));
        assert_eq!(fake.text(), None);
    }

    #[test]
    fn vc_deadline_is_wall_clock() {
        let (fake, clip) = copied();
        fake.pass(8 * 3600);
        assert!(!clip.tick(generation(&clip)), "woken past the deadline: the first look clears");
        assert_eq!(fake.text(), None);

        let (fake, clip) = copied();
        *fake.time.lock().unwrap() -= HOUR;
        clip.tick(generation(&clip));
        assert_eq!(fake.text(), None, "a clock set back does not keep it");
    }

    #[test]
    fn vc_the_watcher_clears_by_itself() {
        let fake = Fake::new();
        let clip = fake.clipboard(Duration::from_millis(1));
        clip.copy(VALUE).unwrap();
        fake.pass(30);
        for _ in 0..500 {
            if fake.text().is_none() {
                return;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        panic!("not cleared");
    }

    #[test]
    fn vc_unreadable_clipboard_is_retried_a_bounded_number_of_times() {
        let (fake, clip) = copied();
        fake.pad.lock().unwrap().fail_read = true;
        fake.pass(30);
        let g = generation(&clip);
        for _ in 1..READ_TRIES {
            assert!(clip.tick(g));
        }
        assert!(!clip.tick(g), "gives up");
        assert!(READ_TRIES >= 60, "about 30 s at the watcher's pace");
        assert_eq!(fake.pad.lock().unwrap().reads, READ_TRIES as usize);
        assert_eq!(fake.pad.lock().unwrap().clears, 0, "never clears what it couldn't check");

        // Readable again before giving up: cleared.
        let (fake, clip) = copied();
        fake.pad.lock().unwrap().fail_read = true;
        fake.pass(30);
        assert!(clip.tick(generation(&clip)));
        fake.pad.lock().unwrap().fail_read = false;
        assert!(!clip.tick(generation(&clip)));
        assert_eq!(fake.text(), None);
    }

    #[test]
    fn vc_exit_clears_our_value() {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let app = mock_builder().build(mock_context(noop_assets())).unwrap();
        let (fake, clip) = copied();
        app.manage(clip);
        on_run_event(app.handle(), &RunEvent::Ready);
        assert_eq!(fake.text().as_deref(), Some(VALUE), "only quitting clears");
        on_run_event(app.handle(), &RunEvent::Exit);
        assert_eq!(fake.text(), None);

        let (fake, clip) = copied();
        fake.pad.lock().unwrap().text = Some("something else".into());
        clip.clear_now();
        assert_eq!(fake.text().as_deref(), Some("something else"));

        assert!(include_str!("lib.rs").contains("secret_clipboard::on_run_event"), "the app runs the handler");
    }

    #[test]
    fn vc_the_board_lives_until_the_clear() {
        let (fake, clip) = copied();
        assert_eq!(fake.open(), 1, "kept after the write (X11)");
        clip.copy(VALUE).unwrap();
        assert_eq!(fake.open(), 1, "one board");
        fake.pass(30);
        clip.tick(generation(&clip));
        assert_eq!(fake.open(), 0);
    }

    #[test]
    fn vc_a_failed_write_keeps_the_earlier_copy() {
        let (fake, clip) = copied();
        fake.pad.lock().unwrap().fail_write = true;
        assert!(clip.copy("another").is_err());
        fake.pass(30);
        clip.tick(generation(&clip));
        assert_eq!(fake.text(), None);
    }

    #[test]
    fn vc_every_os_write_is_protected() {
        assert!(SECRET.concealed && SECRET.local_only && SECRET.no_history && SECRET.no_cloud && SECRET.no_monitor);
        // The Windows and Linux writers only compile there: each is read alone.
        // A Windows checkout has CRLF line ends.
        let src = include_str!("secret_clipboard.rs").replace("\r\n", "\n");
        let section = |from: &str| {
            let at = src.find(from).unwrap();
            &src[at..at + src[at..].find("set.text(value)").unwrap()]
        };
        let windows = section("#[cfg(windows)]\n        fn write");
        for call in ["exclude_from_cloud", "exclude_from_history", "exclude_from_monitoring"] {
            assert!(windows.contains(&format!("set = set.{call}();")), "{call}");
        }
        let linux = section("#[cfg(all(unix, not(target_os = \"macos\")))]\n        fn write");
        assert!(linux.contains("set = set.exclude_from_history();"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn vc_mac_secret_stays_on_this_mac() {
        use objc2_app_kit::NSPasteboardContentsOptions;
        assert!(system::contents_options(SECRET) == NSPasteboardContentsOptions::CurrentHostOnly);
        let shared = Protection { local_only: false, ..SECRET };
        assert!(system::contents_options(shared) == NSPasteboardContentsOptions::empty());
    }

    #[test]
    fn vc_a_half_written_value_is_not_left_behind() {
        let fake = Fake::new();
        let clip = fake.clipboard(HOUR);
        fake.pad.lock().unwrap().half_write = true;
        assert!(clip.copy(VALUE).is_err());
        assert_eq!(fake.text(), None, "cleared at once");

        // Can't be cleared yet: watched like any copy.
        fake.pad.lock().unwrap().fail_clear = true;
        assert!(clip.copy(VALUE).is_err());
        assert_eq!(fake.text().as_deref(), Some(VALUE));
        fake.pad.lock().unwrap().fail_clear = false;
        fake.pass(30);
        clip.tick(generation(&clip));
        assert_eq!(fake.text(), None);
    }

    #[test]
    fn vc_a_clipboard_busy_for_a_while_is_still_cleared() {
        let (fake, clip) = copied();
        fake.pad.lock().unwrap().fail_clear = true;
        fake.pass(30);
        // 20 s of looks at the watcher's pace.
        for _ in 0..40 {
            assert!(clip.tick(generation(&clip)));
        }
        fake.pad.lock().unwrap().fail_clear = false;
        assert!(!clip.tick(generation(&clip)));
        assert_eq!(fake.text(), None);
    }

    /// Windows reports a clipboard it couldn't read as holding no text.
    #[test]
    fn vc_no_text_is_checked_again() {
        let (fake, clip) = copied();
        fake.pad.lock().unwrap().text = None;
        fake.pass(30);
        assert!(clip.tick(generation(&clip)));
        fake.pad.lock().unwrap().text = Some(VALUE.into());
        assert!(!clip.tick(generation(&clip)));
        assert_eq!(fake.text(), None);
    }

    #[test]
    fn vc_nothing_is_written_after_quit() {
        let (fake, clip) = copied();
        clip.clear_now();
        assert!(clip.copy(VALUE).is_err(), "a copy still in flight");
        assert_eq!(fake.text(), None);
    }

    /// The real macOS writer, on a private pasteboard: never the user's.
    #[cfg(target_os = "macos")]
    #[test]
    fn vc_mac_write_is_concealed() {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        system::write_pasteboard(&pasteboard, VALUE, SECRET).unwrap();
        let types: Vec<String> =
            pasteboard.types().unwrap().iter().map(|t| t.to_string()).collect();
        assert!(types.iter().any(|t| t == "org.nspasteboard.ConcealedType"), "{types:?}");
        let text = pasteboard.stringForType(unsafe { NSPasteboardTypeString }).unwrap().to_string();
        assert_eq!(text, VALUE);
        let () = unsafe { objc2::msg_send![&*pasteboard, releaseGlobally] };
    }
}
