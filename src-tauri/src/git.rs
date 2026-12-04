//! Running git without taking its optional locks, and never for longer than
//! a fixed limit. The slop check and the switch use this. `sync.rs`,
//! `usage.rs` and `project_git_init` still call git directly.

use std::path::Path;
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

/// How long one git command may run. Every caller asks while a person waits,
/// and the switch asks under the lock that holds every setup back; a
/// repository on a network drive that has gone away would otherwise hold
/// them for as long as it likes.
const LIMIT: Duration = Duration::from_secs(10);

/// The program to run. Callers pass it on, so a test can name one that doesn't
/// exist and see what a machine without git sees.
pub(crate) const GIT: &str = "git";

/// `--no-optional-locks` first: `git status` otherwise refreshes the index and
/// takes `index.lock`, which fails the commit of an agent running beside ADE.
pub(crate) fn arguments<'a>(args: &[&'a str]) -> Vec<&'a str> {
    let mut all = vec!["--no-optional-locks"];
    all.extend_from_slice(args);
    all
}

#[cfg(test)]
thread_local! {
    /// What this thread has asked git, in order, whether or not git answered.
    /// A test of a caller reads it to see which questions were asked; each
    /// test runs on a thread of its own.
    pub(crate) static ASKED: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn spawn(program: &str, dir: &Path, args: &[&str]) -> Option<Child> {
    #[cfg(test)]
    ASKED.with_borrow_mut(|asked| asked.push(args.join(" ")));
    Command::new(program)
        .current_dir(dir)
        .args(arguments(args))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()
}

fn output(program: &str, dir: &Path, args: &[&str]) -> Option<Output> {
    finish(spawn(program, dir, args)?, LIMIT)
}

/// What a command printing NUL-separated entries (`-z`) printed: at most
/// `max` entries, and whether there were more. Read as it comes, so a huge
/// listing is never held whole: at entry `max + 1` the command is killed.
/// `None`: it could not run, failed, or ran past the limit.
pub(crate) fn run_z(program: &str, dir: &Path, args: &[&str], max: usize) -> Option<(Vec<String>, bool)> {
    entries(spawn(program, dir, args)?, LIMIT, max)
}

fn entries(mut child: Child, limit: Duration, max: usize) -> Option<(Vec<String>, bool)> {
    use std::io::BufRead;
    let deadline = Instant::now() + limit;
    let stdout = child.stdout.take();
    // stderr is read too, so a command that writes much there can't stall.
    if let Some(mut err) = child.stderr.take() {
        std::thread::spawn(move || std::io::copy(&mut err, &mut std::io::sink()));
    }
    // Over a channel, as in `finish`: the read may never end by itself.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let Some(stdout) = stdout else { return };
        let mut read = std::io::BufReader::new(stdout);
        let (mut got, mut entry) = (Vec::new(), Vec::new());
        let answer = loop {
            entry.clear();
            match read.read_until(0, &mut entry) {
                Ok(0) => break Some(false),
                Ok(_) => {
                    if entry.last() == Some(&0) {
                        entry.pop();
                    }
                    if entry.is_empty() {
                        continue;
                    }
                    if got.len() == max {
                        break Some(true);
                    }
                    got.push(String::from_utf8_lossy(&entry).into_owned());
                }
                Err(_) => break None,
            }
        };
        let _ = tx.send(answer.map(|more| (got, more)));
    });
    let stop = |mut child: Child| {
        let _ = child.kill();
        let _ = child.wait();
    };
    let read = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok().flatten();
    match read {
        // At the cap: the rest is not wanted.
        Some((got, true)) => {
            stop(child);
            Some((got, true))
        }
        // All of it: the answer counts only if the command succeeded.
        Some((got, false)) => {
            let mut nap = Duration::from_millis(1);
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => return status.success().then_some((got, false)),
                    Ok(None) if Instant::now() < deadline => {
                        std::thread::sleep(nap);
                        nap = (nap * 2).min(Duration::from_millis(50));
                    }
                    _ => {
                        stop(child);
                        return None;
                    }
                }
            }
        }
        None => {
            stop(child);
            None
        }
    }
}

/// What `child` printed and how it ended, when it ends within `limit`. One
/// still running then is killed and reaped, and the answer is `None`, the
/// "couldn't tell" every caller already has for a machine without git.
pub(crate) fn finish(mut child: Child, limit: Duration) -> Option<Output> {
    // Both pipes are read on threads, so a command that prints more than a
    // pipe holds can't stall. Over channels rather than join(): a process
    // git left behind can hold a pipe open after git has ended, and waiting
    // for its end would have no limit.
    fn reader<R: std::io::Read + Send + 'static>(pipe: Option<R>) -> std::sync::mpsc::Receiver<Vec<u8>> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            let _ = tx.send(bytes);
        });
        rx
    }
    let (stdout, stderr) = (reader(child.stdout.take()), reader(child.stderr.take()));
    let deadline = Instant::now() + limit;
    // Most commands end within a few milliseconds: look often at first.
    let mut nap = Duration::from_millis(1);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(nap);
                nap = (nap * 2).min(Duration::from_millis(50));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    // It has ended, so what it printed is already written: a moment is
    // enough even when the limit has just run out.
    let left = deadline.saturating_duration_since(Instant::now()).max(Duration::from_millis(100));
    Some(Output { status, stdout: stdout.recv_timeout(left).ok()?, stderr: stderr.recv_timeout(left).ok()? })
}

/// What the command printed, when it ran and succeeded.
pub(crate) fn run(program: &str, dir: &Path, args: &[&str]) -> Option<String> {
    let out = output(program, dir, args)?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The command's exit code, when it ran at all. For commands that answer with
/// it, such as `check-ignore -q`.
pub(crate) fn code(program: &str, dir: &Path, args: &[&str]) -> Option<i32> {
    output(program, dir, args)?.status.code()
}

/// `git init` a new project folder (no commit: the first commit is the owner's).
#[tauri::command(async)]
pub fn project_git_init(root: String) -> Result<bool, String> {
    let dir = Path::new(&root);
    if !dir.is_dir() {
        return Err(format!("{root} isn't a folder."));
    }
    if dir.join(".git").exists() {
        return Ok(false);
    }
    let out = Command::new(GIT).arg("init").arg("-q").current_dir(dir).output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_init_makes_a_repository_once_and_refuses_a_missing_folder() {
        let dir = temp("init");
        if run(GIT, &dir, &["--version"]).is_none() {
            eprintln!("git is not installed; skipping");
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        assert_eq!(project_git_init(root.clone()), Ok(true));
        assert!(dir.join(".git").is_dir());
        assert_eq!(project_git_init(root), Ok(false));
        assert!(project_git_init(dir.join("missing").to_string_lossy().into_owned()).is_err());
    }

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ade-git-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    // Needs the git binary; CI has it. Says so and skips on a machine without it.
    #[test]
    fn runs_git_and_returns_its_output() {
        let dir = temp("run");
        if run(GIT, &dir, &["--version"]).is_none() {
            eprintln!("git is not installed; skipping");
            return;
        }
        assert!(run(GIT, &dir, &["init", "-q"]).is_some());
        assert_eq!(run(GIT, &dir, &["rev-parse", "--is-inside-work-tree"]).as_deref().map(str::trim), Some("true"));
        // A command that fails is None from run(), and its exit code from code().
        assert_eq!(run(GIT, &dir, &["rev-parse", "--verify", "-q", "HEAD"]), None);
        assert_eq!(code(GIT, &dir, &["rev-parse", "--verify", "-q", "HEAD"]), Some(1));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_missing_git_is_none() {
        let dir = temp("missing");
        assert_eq!(run("ade-no-such-git", &dir, &["status"]), None);
        assert_eq!(code("ade-no-such-git", &dir, &["status"]), None);
        std::fs::remove_dir_all(dir).ok();
    }

    /// Whether a process with this id is there. `kill -0` only asks.
    #[cfg(unix)]
    fn running(pid: u32) -> bool {
        Command::new("kill").args(["-0", &pid.to_string()]).stderr(Stdio::null()).status().is_ok_and(|status| status.success())
    }

    #[cfg(unix)]
    fn sh(script: &str) -> Child {
        Command::new("sh").args(["-c", script]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap()
    }

    // Unix only: the stand-in for a git that hangs is a shell's `sleep`.
    #[cfg(unix)]
    #[test]
    fn a_command_that_hangs_is_stopped_at_the_limit_and_answers_nothing() {
        let hung = sh("exec sleep 5");
        let pid = hung.id();
        let started = Instant::now();
        assert!(finish(hung, Duration::from_millis(200)).is_none(), "couldn't tell");
        assert!(started.elapsed() < Duration::from_secs(4), "it was not waited for: {:?}", started.elapsed());
        assert!(!running(pid), "no child process is left");
    }

    #[cfg(unix)]
    #[test]
    fn a_command_that_ends_in_time_answers_with_all_it_printed() {
        // More than a pipe holds: read as it comes, or the command would stall.
        let out = finish(sh("head -c 300000 /dev/zero; echo oops >&2; exit 3"), Duration::from_secs(30)).unwrap();
        assert_eq!(out.stdout.len(), 300_000);
        assert_eq!(String::from_utf8_lossy(&out.stderr), "oops\n");
        assert_eq!(out.status.code(), Some(3));
    }

    // git can leave a process behind (a file-system monitor, a background
    // gc) that holds its output open after git itself has ended.
    #[cfg(unix)]
    #[test]
    fn a_process_left_holding_the_output_does_not_keep_the_answer_waiting() {
        let started = Instant::now();
        assert!(finish(sh("sleep 5 & echo done"), Duration::from_millis(200)).is_none());
        assert!(started.elapsed() < Duration::from_secs(4), "{:?}", started.elapsed());
    }

    // Story CT2: a listing (`-z`) read as it comes, stopped at the cap.
    #[cfg(unix)]
    #[test]
    fn a_listing_stops_one_past_the_cap_and_ends_the_command() {
        // Never ends by itself: only stopping it ends it.
        let endless = sh("while :; do printf 'x\\0'; done");
        let pid = endless.id();
        let started = Instant::now();
        let (got, more) = entries(endless, Duration::from_secs(30), 5).expect("an answer at the cap");
        assert_eq!(got, vec!["x"; 5]);
        assert!(more, "more than the cap said so");
        assert!(started.elapsed() < Duration::from_secs(10), "{:?}", started.elapsed());
        assert!(!running(pid), "no child process is left");
    }

    #[cfg(unix)]
    #[test]
    fn a_listing_under_the_cap_is_all_of_it_and_a_failed_one_is_none() {
        assert_eq!(entries(sh("printf 'a\\0b c\\0'"), Duration::from_secs(30), 2), Some((vec!["a".to_string(), "b c".to_string()], false)));
        assert_eq!(entries(sh("printf 'a\\0'; exit 128"), Duration::from_secs(30), 5), None);
        assert!(entries(sh("exec sleep 5"), Duration::from_millis(200), 5).is_none(), "past the limit");
        assert_eq!(run_z("ade-no-such-git", Path::new("."), &["ls-files", "-z"], 5), None);
    }

    #[test]
    fn never_takes_an_optional_lock() {
        assert_eq!(arguments(&["status", "--porcelain"]), ["--no-optional-locks", "status", "--porcelain"]);
    }
}
