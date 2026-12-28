use std::io::{BufRead as _, BufReader, Write as _};
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

pub(crate) mod hover;
mod input;
pub(crate) mod pairing;

pub use input::{NativeInput, Pane};

pub type Waker = Box<dyn Fn() + Send>;

pub const PHASE_BEGAN: u32 = 1;

const KEEPALIVE: Duration = Duration::from_secs(2);
const REARM: Duration = Duration::from_secs(6);

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const CONNECT_RETRY: Duration = Duration::from_millis(20);
const RESPAWN_AFTER: Duration = Duration::from_millis(300);
const STABLE_AFTER: Duration = Duration::from_secs(1);
const MAX_UNSTABLE_CONNECTIONS: u32 = 3;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum TrackpadHelper {
    #[default]
    Private,
    Join(PathBuf),
    JoinOrHost(PathBuf),
}

pub type Point = (f32, f32);
pub type Rect = (f32, f32, f32, f32);

#[derive(Clone, Copy)]
pub enum NativeEvent {
    Scroll {
        delta_x: f32,
        delta_y: f32,
        precise: bool,
        phase: u32,
        point: Option<Point>,
    },
    Zoom {
        magnification: f32,
        point: Option<Point>,
    },
    Cursor {
        point: Point,
        at: Instant,
    },
    Window {
        rect: Option<Rect>,
    },
}

enum Msg {
    Scale(f32),
    Event(NativeEvent),
}

impl Msg {
    fn wakes(&self) -> bool {
        !matches!(
            self,
            Msg::Event(NativeEvent::Cursor { .. } | NativeEvent::Window { .. })
        )
    }
}

struct SharedHelper {
    id: u64,
    setting: TrackpadHelper,
    stream: Option<UnixStream>,
    subscribers: Vec<(Sender<Msg>, Option<Waker>)>,
    scale: f32,
    dead: bool,
    wanting: usize,
    armed_at: Option<Instant>,
}

impl SharedHelper {
    fn new(id: u64, setting: TrackpadHelper) -> Self {
        Self {
            id,
            setting,
            stream: None,
            subscribers: Vec::new(),
            scale: 2.0,
            dead: false,
            wanting: 0,
            armed_at: None,
        }
    }

    fn sync_arming(&mut self) {
        let want = self.wanting > 0;
        let due = match (want, self.armed_at) {
            (true, Some(at)) => at.elapsed() > KEEPALIVE,
            (true, None) => true,
            (false, Some(_)) => true,
            (false, None) => false,
        };
        if !due {
            return;
        }
        self.armed_at = want.then(Instant::now);
        let Some(mut stream) = self.stream.as_ref() else {
            return;
        };
        let line: &[u8] = if want { b"positions 1\n" } else { b"positions 0\n" };
        let _ = stream.write_all(line);
    }
}

static HELPERS: Mutex<Vec<SharedHelper>> = Mutex::new(Vec::new());
static NEXT_ID: AtomicU64 = AtomicU64::new(0);

fn with_helper<R>(id: u64, apply: impl FnOnce(&mut SharedHelper) -> R) -> Option<R> {
    let mut helpers = HELPERS.lock().unwrap();
    helpers.iter_mut().find(|helper| helper.id == id).map(apply)
}

enum Source {
    Private { helper: String },
    Shared { socket: PathBuf, helper: Option<String> },
}

fn source(setting: &TrackpadHelper) -> Option<Source> {
    match setting {
        TrackpadHelper::Private => Some(Source::Private { helper: helper_path()? }),
        TrackpadHelper::Join(socket) => Some(Source::Shared {
            socket: socket.clone(),
            helper: None,
        }),
        TrackpadHelper::JoinOrHost(socket) => Some(Source::Shared {
            socket: socket.clone(),
            helper: helper_path(),
        }),
    }
}

fn helper_path() -> Option<String> {
    std::env::var("NATIVE_SCROLL_HELPER")
        .ok()
        .or_else(|| option_env!("NATIVE_SCROLL_HELPER").map(String::from))
        .filter(|path| Path::new(path).is_file())
}

fn spawn_helper(command: &mut Command) -> bool {
    match command.stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
        Ok(mut child) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            true
        }
        Err(error) => {
            pixel_core::logging::warn(
                "engine",
                format!("native scroll helper failed to start ({:?}): {error}", command.get_program()),
            );
            false
        }
    }
}

fn start_private(helper: &str) -> Option<UnixStream> {
    let (ours, theirs) = UnixStream::pair().ok()?;
    spawn_helper(Command::new(helper).stdin(Stdio::from(OwnedFd::from(theirs)))).then_some(ours)
}

#[cfg(target_os = "macos")]
fn run_by_this_user(stream: &UnixStream) -> bool {
    use std::os::fd::AsRawFd as _;
    let (mut uid, mut gid) = (0, 0);
    // SAFETY: the descriptor is a live socket owned by `stream`, and both out pointers are valid.
    #[allow(unsafe_code)]
    let (status, me) = unsafe { (libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid), libc::getuid()) };
    status == 0 && uid == me
}

#[cfg(target_os = "linux")]
fn run_by_this_user(stream: &UnixStream) -> bool {
    use std::os::fd::AsRawFd as _;
    let mut peer = libc::ucred { pid: 0, uid: 0, gid: 0 };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: the descriptor is a live socket owned by `stream`, and `peer` holds `len` writable bytes.
    #[allow(unsafe_code)]
    let (status, me) = unsafe {
        (
            libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                (&raw mut peer).cast(),
                &mut len,
            ),
            libc::getuid(),
        )
    };
    status == 0 && len as usize == std::mem::size_of::<libc::ucred>() && peer.uid == me
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn run_by_this_user(_stream: &UnixStream) -> bool {
    false
}

fn connect(source: &Source) -> Option<UnixStream> {
    match source {
        Source::Private { helper } => start_private(helper),
        Source::Shared { socket, helper } => connect_shared(socket, helper.as_deref()),
    }
}

fn connect_shared(socket: &Path, helper: Option<&str>) -> Option<UnixStream> {
    let started = Instant::now();
    let mut spawned_at: Option<Instant> = None;
    while started.elapsed() < CONNECT_TIMEOUT {
        if let Ok(stream) = UnixStream::connect(socket) {
            return run_by_this_user(&stream).then_some(stream);
        }
        if let Some(helper) = helper
            && spawned_at.is_none_or(|at| at.elapsed() > RESPAWN_AFTER)
        {
            spawn_helper(Command::new(helper).arg(socket).stdin(Stdio::null()));
            spawned_at = Some(Instant::now());
        }
        std::thread::sleep(CONNECT_RETRY);
    }
    None
}

fn serve(id: u64, source: Source) {
    let mut unstable = 0;
    while unstable < MAX_UNSTABLE_CONNECTIONS {
        let Some(stream) = connect(&source) else {
            break;
        };
        let connected_at = Instant::now();
        let attached = with_helper(id, |helper| {
            helper.stream = stream.try_clone().ok();
            helper.armed_at = None;
            helper.sync_arming();
        });
        if attached.is_none() {
            return;
        }
        read_lines(id, stream);
        if with_helper(id, |helper| helper.stream = None).is_none() {
            return;
        }
        if connected_at.elapsed() < STABLE_AFTER {
            unstable += 1;
        } else {
            unstable = 0;
        }
    }
    with_helper(id, |helper| {
        helper.dead = true;
        helper.subscribers.clear();
    });
}

fn subscribe(setting: &TrackpadHelper, waker: Option<Waker>) -> Option<(u64, Receiver<Msg>)> {
    let mut helpers = HELPERS.lock().unwrap();
    let at = match helpers.iter().position(|helper| helper.setting == *setting) {
        Some(at) => at,
        None => {
            let source = source(setting)?;
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            std::thread::spawn(move || serve(id, source));
            helpers.push(SharedHelper::new(id, setting.clone()));
            helpers.len() - 1
        }
    };
    let helper = &mut helpers[at];
    if helper.dead {
        return None;
    }
    let (tx, rx) = channel();
    let _ = tx.send(Msg::Scale(helper.scale));
    helper.subscribers.push((tx, waker));
    Some((helper.id, rx))
}

fn read_lines(id: u64, stream: UnixStream) {
    for line in BufReader::new(stream).lines() {
        let Ok(line) = line else {
            return;
        };
        let fields: Vec<&str> = line.split_whitespace().collect();
        let msg = match fields.first().copied() {
            Some("scale") => field(&fields, 1).map(Msg::Scale),
            Some("s") => parse_scroll(&fields),
            Some("z") => field(&fields, 1).map(|magnification| {
                Msg::Event(NativeEvent::Zoom {
                    magnification,
                    point: parse_point(&fields, 2),
                })
            }),
            Some("m") => parse_point(&fields, 1).map(|point| Msg::Event(NativeEvent::Cursor { point, at: Instant::now() })),
            Some("w") => Some(Msg::Event(NativeEvent::Window {
                rect: parse_rect(&fields),
            })),
            _ => None,
        };
        let Some(msg) = msg else {
            continue;
        };
        let wakes = msg.wakes();
        let delivered = with_helper(id, |helper| {
            if let Msg::Scale(scale) = msg {
                helper.scale = scale;
            }
            helper.subscribers.retain(|(tx, waker)| {
                let delivered = tx
                    .send(match msg {
                        Msg::Scale(scale) => Msg::Scale(scale),
                        Msg::Event(event) => Msg::Event(event),
                    })
                    .is_ok();
                if delivered && wakes && let Some(waker) = waker {
                    waker();
                }
                delivered
            });
        });
        if delivered.is_none() {
            return;
        }
    }
}

fn field<T: std::str::FromStr>(fields: &[&str], index: usize) -> Option<T> {
    fields.get(index)?.parse().ok()
}

fn parse_point(fields: &[&str], index: usize) -> Option<Point> {
    Some((field(fields, index)?, field(fields, index + 1)?))
}

fn parse_rect(fields: &[&str]) -> Option<Rect> {
    let (x, y) = parse_point(fields, 1)?;
    let (w, h) = parse_point(fields, 3)?;
    Some((x, y, w, h))
}

fn parse_scroll(fields: &[&str]) -> Option<Msg> {
    Some(Msg::Event(NativeEvent::Scroll {
        delta_y: field(fields, 1)?,
        phase: field(fields, 2).unwrap_or(0),
        precise: fields.get(4).copied() == Some("1"),
        delta_x: field(fields, 5).unwrap_or(0.0),
        point: parse_point(fields, 6),
    }))
}

pub struct NativeScroll {
    helper: u64,
    rx: Receiver<Msg>,
    pub scale: f32,
    dead: bool,
    wants_positions: bool,
    synced_at: Option<Instant>,
}

impl NativeScroll {
    pub fn spawn(setting: &TrackpadHelper, waker: Option<Waker>) -> Option<Self> {
        let (helper, rx) = subscribe(setting, waker)?;
        Some(Self {
            helper,
            rx,
            scale: 2.0,
            dead: false,
            wants_positions: false,
            synced_at: None,
        })
    }

    pub fn drain(&mut self) -> Vec<NativeEvent> {
        let mut events = Vec::new();
        loop {
            match self.rx.try_recv() {
                Ok(Msg::Scale(scale)) => self.scale = scale,
                Ok(Msg::Event(event)) => events.push(event),
                Err(std::sync::mpsc::TryRecvError::Empty) => break,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    self.dead = true;
                    break;
                }
            }
        }
        events
    }

    pub fn rearm_due(&self) -> Option<Instant> {
        self.wants_positions.then_some(self.synced_at? + REARM)
    }

    pub fn request_positions(&mut self, want: bool) {
        if want == self.wants_positions
            && self.synced_at.is_some_and(|at| at.elapsed() < KEEPALIVE)
        {
            return;
        }
        self.synced_at = Some(Instant::now());
        let wanted = &mut self.wants_positions;
        with_helper(self.helper, |helper| {
            if want != *wanted {
                *wanted = want;
                if want {
                    helper.wanting += 1;
                } else {
                    helper.wanting = helper.wanting.saturating_sub(1);
                }
            }
            helper.sync_arming();
        });
    }

    // fixme: placeholder copy
    /** No helper could be reached or started, so its events will never come. */
    pub fn dead(&self) -> bool {
        self.dead
    }
}

impl Drop for NativeScroll {
    fn drop(&mut self) {
        let mut helpers = HELPERS.lock().unwrap();
        let Some(at) = helpers.iter().position(|helper| helper.id == self.helper) else {
            return;
        };
        let helper = &mut helpers[at];
        if self.wants_positions {
            helper.wanting = helper.wanting.saturating_sub(1);
            helper.sync_arming();
        }
        let scale = helper.scale;
        helper.subscribers.retain(|(tx, _)| tx.send(Msg::Scale(scale)).is_ok());
        if helper.subscribers.len() <= 1 {
            if let Some(stream) = &helper.stream {
                let _ = stream.shutdown(std::net::Shutdown::Both);
            }
            helpers.swap_remove(at);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;

    fn scroll(line: &str) -> NativeEvent {
        let fields: Vec<&str> = line.split_whitespace().collect();
        match parse_scroll(&fields) {
            Some(Msg::Event(event)) => event,
            _ => panic!("did not parse: {line}"),
        }
    }

    #[test]
    fn a_scroll_line_carries_the_cursor_and_precision_only_when_the_helper_sends_them() {
        let NativeEvent::Scroll {
            delta_y,
            delta_x,
            phase,
            precise,
            point,
            ..
        } = scroll("s 3.5 1 0 1 -2.0 400.5 350.25")
        else {
            panic!("expected a scroll")
        };
        assert_eq!((delta_y, delta_x), (3.5, -2.0));
        assert_eq!((phase, precise), (1, true));
        assert_eq!(point, Some((400.5, 350.25)));

        let NativeEvent::Scroll { delta_y, delta_x, point, .. } = scroll("s 3.5 1 0 1") else {
            panic!("expected a scroll")
        };
        assert_eq!((delta_y, delta_x, point), (3.5, 0.0, None));

        let NativeEvent::Scroll { delta_x, point, .. } = scroll("s 3.5 1 0 1 -2.0") else {
            panic!("expected a scroll")
        };
        assert_eq!((delta_x, point), (-2.0, None));

        let NativeEvent::Scroll { precise, .. } = scroll("s 5 0 0 0") else {
            panic!("expected a scroll")
        };
        assert!(!precise, "imprecise is anything but one");
    }

    #[test]
    fn a_window_line_parses_its_rect_or_its_absence() {
        let fields: Vec<&str> = "w 10 20 300 400".split_whitespace().collect();
        assert_eq!(parse_rect(&fields), Some((10.0, 20.0, 300.0, 400.0)));

        let fields: Vec<&str> = "w none".split_whitespace().collect();
        assert_eq!(parse_rect(&fields), None);
    }

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(test: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("pixel-kitty-{test}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn fake_helper(&self, script: &str) -> String {
            use std::os::unix::fs::PermissionsExt as _;
            let path = self.0.join("helper");
            std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path.to_str().unwrap().to_owned()
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn running(pid: i32) -> bool {
        #[allow(unsafe_code)]
        // SAFETY: signal 0 only checks that the process exists.
        unsafe {
            libc::kill(pid, 0) == 0
        }
    }

    #[test]
    fn a_private_helper_talks_over_its_stdin_and_exits_when_the_engine_lets_go() {
        let scratch = Scratch::new("private");
        let helper = scratch.fake_helper(
            r#"echo "scale 3 $$ $#" >&0; read line; echo "got $line" >&0; cat >/dev/null"#,
        );
        let mut stream = connect(&Source::Private { helper }).expect("helper started");
        let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();

        let hello = lines.next().unwrap().unwrap();
        let fields: Vec<&str> = hello.split_whitespace().collect();
        assert_eq!((fields[0], fields[1], fields[3]), ("scale", "3", "0"), "no socket argument");
        let pid: i32 = fields[2].parse().unwrap();

        stream.write_all(b"positions 1\n").unwrap();
        assert_eq!(lines.next().unwrap().unwrap(), "got positions 1");

        drop(lines);
        drop(stream);
        let deadline = Instant::now() + Duration::from_secs(5);
        while running(pid) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!running(pid), "the helper outlived its engine");
    }

    #[test]
    fn a_private_helper_that_keeps_dying_right_away_is_given_up_on() {
        let scratch = Scratch::new("dies");
        let helper = scratch.fake_helper("exit 0");
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let (tx, _rx) = channel();
        let mut entry = SharedHelper::new(id, TrackpadHelper::Join(scratch.0.join("unused.sock")));
        entry.subscribers.push((tx, None));
        HELPERS.lock().unwrap().push(entry);

        serve(id, Source::Private { helper });

        let (dead, subscribers) = with_helper(id, |helper| (helper.dead, helper.subscribers.len())).unwrap();
        HELPERS.lock().unwrap().retain(|helper| helper.id != id);
        assert!(dead);
        assert_eq!(subscribers, 0);
    }

    #[test]
    fn join_or_host_uses_a_socket_that_already_answers_without_starting_a_helper() {
        let scratch = Scratch::new("configured");
        let socket = scratch.0.join("listening.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let helper = scratch.fake_helper("touch \"$0.ran\"");

        let stream = connect(&Source::Shared {
            socket: socket.clone(),
            helper: Some(helper.clone()),
        });

        assert!(stream.is_some());
        assert!(listener.accept().is_ok());
        assert!(!Path::new(&format!("{helper}.ran")).exists());
    }

    #[test]
    fn joining_a_socket_nobody_serves_never_starts_a_helper_and_gives_up() {
        let scratch = Scratch::new("join-nobody");
        let socket = scratch.0.join("nobody.sock");
        let setting = TrackpadHelper::Join(socket.clone());
        assert!(matches!(source(&setting), Some(Source::Shared { helper: None, .. })));

        let mut scroll = NativeScroll::spawn(&setting, None).expect("joining always subscribes");
        let deadline = Instant::now() + CONNECT_TIMEOUT + Duration::from_secs(5);
        while !scroll.dead() && Instant::now() < deadline {
            scroll.drain();
            std::thread::sleep(Duration::from_millis(20));
        }

        assert!(scroll.dead(), "the engine kept waiting for a helper nobody serves");
        assert!(!socket.exists());
        assert!(!scratch.0.join("nobody.sock.lock").exists());
    }

    #[test]
    fn hosting_at_a_path_that_holds_a_regular_file_leaves_the_file_alone() {
        if helper_path().is_none() {
            return;
        }
        let scratch = Scratch::new("host-over-file");
        let socket = scratch.0.join("notes.txt");
        std::fs::write(&socket, "keep me").unwrap();

        let mut scroll = NativeScroll::spawn(&TrackpadHelper::JoinOrHost(socket.clone()), None).unwrap();
        let deadline = Instant::now() + CONNECT_TIMEOUT + Duration::from_secs(5);
        while !scroll.dead() && Instant::now() < deadline {
            scroll.drain();
            std::thread::sleep(Duration::from_millis(20));
        }

        assert!(scroll.dead(), "a helper claimed a path that holds someone's file");
        assert_eq!(std::fs::read_to_string(&socket).unwrap(), "keep me");
    }

    fn accept_within(listener: &UnixListener, wait: Duration) -> Option<UnixStream> {
        listener.set_nonblocking(true).unwrap();
        let deadline = Instant::now() + wait;
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    return Some(stream);
                }
                Err(_) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                Err(_) => return None,
            }
        }
    }

    #[test]
    fn each_trackpad_setting_in_one_process_gets_its_own_helper_and_roots_with_the_same_setting_share_one() {
        let scratch = Scratch::new("settings");
        let (a, b) = (scratch.0.join("a.sock"), scratch.0.join("b.sock"));
        let (listen_a, listen_b) = (UnixListener::bind(&a).unwrap(), UnixListener::bind(&b).unwrap());

        let first = NativeScroll::spawn(&TrackpadHelper::Join(a.clone()), None).unwrap();
        let second = NativeScroll::spawn(&TrackpadHelper::Join(a.clone()), None).unwrap();
        let mut other = NativeScroll::spawn(&TrackpadHelper::Join(b.clone()), None).unwrap();
        let hosting = NativeScroll::spawn(&TrackpadHelper::JoinOrHost(a.clone()), None).unwrap();

        assert_eq!(first.helper, second.helper);
        assert_ne!(first.helper, other.helper);
        assert_ne!(first.helper, hosting.helper);
        assert_ne!(other.helper, hosting.helper);

        let wait = Duration::from_secs(5);
        let on_a = [accept_within(&listen_a, wait).unwrap(), accept_within(&listen_a, wait).unwrap()];
        let on_b = accept_within(&listen_b, wait).unwrap();
        let settle = Duration::from_millis(300);
        assert!(accept_within(&listen_a, settle).is_none(), "two settings on one path connect only twice");
        assert!(accept_within(&listen_b, settle).is_none(), "one setting connects only once");

        other.request_positions(true);
        on_b.set_read_timeout(Some(wait)).unwrap();
        let mut asked = String::new();
        BufReader::new(&on_b).read_line(&mut asked).unwrap();
        assert_eq!(asked, "positions 1\n");
        for stream in &on_a {
            stream.set_nonblocking(true).unwrap();
            let mut nothing = [0; 1];
            assert!(std::io::Read::read(&mut &*stream, &mut nothing).is_err(), "another setting's helper was asked for positions");
        }

        drop((first, second, other, hosting));
        let helpers = HELPERS.lock().unwrap();
        assert!(!helpers.iter().any(|helper| matches!(&helper.setting, TrackpadHelper::Join(path) | TrackpadHelper::JoinOrHost(path) if path.starts_with(&scratch.0))));
    }

    #[test]
    fn cursor_and_window_updates_do_not_wake_a_sleeping_engine() {
        assert!(!Msg::Event(NativeEvent::Cursor { point: (1.0, 2.0), at: Instant::now() }).wakes());
        assert!(!Msg::Event(NativeEvent::Window { rect: None }).wakes());
        assert!(Msg::Scale(2.0).wakes());
        assert!(Msg::Event(scroll("s 1 0 0 1")).wakes());
    }
}
