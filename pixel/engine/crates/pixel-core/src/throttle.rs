use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(target_os = "macos")]
use std::thread;
use std::time::Duration;

pub struct CpuThrottle {
    inner: Arc<Inner>,
}

const MAX_THREADS: usize = 8;
const RUN_QUANTUM: Duration = Duration::from_millis(4);

struct Inner {
    rate_x100: AtomicU32,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    threads: [AtomicU32; MAX_THREADS],
    shutdown: AtomicBool,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    controller: Mutex<Option<std::thread::Thread>>,
}

impl CpuThrottle {
    pub fn new() -> Self {
        let inner = Arc::new(Inner {
            rate_x100: AtomicU32::new(100),
            threads: Default::default(),
            shutdown: AtomicBool::new(false),
            controller: Mutex::new(None),
        });
        Self { inner }
    }

    #[cfg(target_os = "macos")]
    fn wake_controller(&self) {
        let mut controller = self.inner.controller.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(thread) = controller.as_ref() {
            thread.unpark();
            return;
        }
        let inner = self.inner.clone();
        *controller = thread::Builder::new()
            .name("cpu-throttle".into())
            .spawn(move || run_controller(&inner))
            .ok()
            .map(|handle| handle.thread().clone());
    }

    pub fn register_current_thread(&self) {
        #[cfg(target_os = "macos")]
        {
            let port = current_thread_port();
            for slot in &self.inner.threads {
                let existing = slot.load(Ordering::Acquire);
                if existing == port {
                    return;
                }
                if existing == 0
                    && slot
                        .compare_exchange(0, port, Ordering::AcqRel, Ordering::Acquire)
                        .is_ok()
                {
                    return;
                }
            }
        }
    }

    pub fn set_rate(&self, rate: f32) {
        let clamped = rate.clamp(1.0, 50.0);
        self.inner
            .rate_x100
            .store((clamped * 100.0) as u32, Ordering::Release);
        #[cfg(target_os = "macos")]
        if clamped > 1.01 {
            self.wake_controller();
        }
    }

    pub fn rate(&self) -> f32 {
        self.inner.rate_x100.load(Ordering::Acquire) as f32 / 100.0
    }

    pub fn supported() -> bool {
        cfg!(target_os = "macos")
    }
}

impl Default for CpuThrottle {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for CpuThrottle {
    fn drop(&mut self) {
        self.inner.shutdown.store(true, Ordering::Release);
        if let Some(thread) = self.inner.controller.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref() {
            thread.unpark();
        }
    }
}

pub(crate) fn sleep_until(at: std::time::Instant) {
    use std::time::{Duration, Instant};
    loop {
        let Some(left) = at.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()) else {
            return;
        };
        if left > Duration::from_micros(500) {
            exact_timer::sleep(left - Duration::from_micros(200));
        } else {
            std::hint::spin_loop();
        }
    }
}

pub(crate) fn wait_readable<const N: usize>(fds: [std::os::fd::BorrowedFd<'_>; N], timeout: Option<std::time::Duration>) -> std::io::Result<[bool; N]> {
    exact_timer::wait_readable(fds, timeout)
}

// macOS stretches the sleeps and poll timeouts of processes started from background launchd jobs by up to 100 ms.
// A kqueue timer marked critical is exempt, so timed waits go through one.
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod exact_timer {
    use std::io;
    use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, OwnedFd};
    use std::time::Duration;

    thread_local! {
        static QUEUE: Option<OwnedFd> = {
            let fd = unsafe { libc::kqueue() };
            (fd >= 0).then(|| unsafe { OwnedFd::from_raw_fd(fd) })
        };
    }

    fn change(queue: &OwnedFd, flags: u16, after: Duration) -> bool {
        let event = libc::kevent {
            ident: 1,
            filter: libc::EVFILT_TIMER,
            flags,
            fflags: libc::NOTE_USECONDS | libc::NOTE_CRITICAL,
            data: after.as_micros().min(isize::MAX as u128) as isize,
            udata: std::ptr::null_mut(),
        };
        unsafe { libc::kevent(queue.as_raw_fd(), &event, 1, std::ptr::null_mut(), 0, std::ptr::null()) == 0 }
    }

    fn drain(queue: &OwnedFd) {
        let mut fired = [unsafe { std::mem::zeroed::<libc::kevent>() }; 1];
        let now = libc::timespec { tv_sec: 0, tv_nsec: 0 };
        unsafe { libc::kevent(queue.as_raw_fd(), std::ptr::null(), 0, fired.as_mut_ptr(), 1, &now) };
    }

    pub(super) fn sleep(duration: Duration) {
        QUEUE.with(|queue| {
            let Some(queue) = queue.as_ref().filter(|queue| change(queue, libc::EV_ADD | libc::EV_ONESHOT, duration)) else {
                return std::thread::sleep(duration);
            };
            let mut fired = [unsafe { std::mem::zeroed::<libc::kevent>() }; 1];
            unsafe { libc::kevent(queue.as_raw_fd(), std::ptr::null(), 0, fired.as_mut_ptr(), 1, std::ptr::null()) };
        })
    }

    pub(super) fn wait_readable<const N: usize>(fds: [BorrowedFd<'_>; N], timeout: Option<Duration>) -> io::Result<[bool; N]> {
        QUEUE.with(|queue| {
            let timer = match timeout {
                Some(after) if !after.is_zero() => queue.as_ref().filter(|queue| change(queue, libc::EV_ADD | libc::EV_ONESHOT, after)),
                _ => None,
            };
            let mut polled: Vec<libc::pollfd> = fds.iter().chain(timer.map(|queue| queue.as_fd()).as_ref()).map(|fd| libc::pollfd { fd: fd.as_raw_fd(), events: libc::POLLIN, revents: 0 }).collect();
            let wait_ms = match (timer, timeout) {
                (Some(_), _) | (None, None) => -1,
                (None, Some(after)) => after.as_micros().div_ceil(1000).min(i32::MAX as u128) as i32,
            };
            let result = unsafe { libc::poll(polled.as_mut_ptr(), polled.len() as libc::nfds_t, wait_ms) };
            if let Some(queue) = timer {
                change(queue, libc::EV_DELETE, Duration::ZERO);
                drain(queue);
            }
            if result < 0 {
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::Interrupted {
                    return Err(error);
                }
            }
            Ok(std::array::from_fn(|i| polled[i].revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR) != 0))
        })
    }

}

#[cfg(not(target_os = "macos"))]
#[allow(unsafe_code)]
mod exact_timer {
    use std::io;
    use std::os::fd::{AsRawFd, BorrowedFd};
    use std::time::Duration;

    pub(super) fn sleep(duration: Duration) {
        std::thread::sleep(duration)
    }

    pub(super) fn wait_readable<const N: usize>(fds: [BorrowedFd<'_>; N], timeout: Option<Duration>) -> io::Result<[bool; N]> {
        let mut polled = fds.map(|fd| libc::pollfd { fd: fd.as_raw_fd(), events: libc::POLLIN, revents: 0 });
        let wait_ms = timeout.map_or(-1, |after| after.as_micros().div_ceil(1000).min(i32::MAX as u128) as i32);
        if unsafe { libc::poll(polled.as_mut_ptr(), N as libc::nfds_t, wait_ms) } < 0 {
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
        Ok(polled.map(|fd| fd.revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR) != 0))
    }
}

pub(crate) fn prefer_interactive() {
    #[cfg(target_os = "macos")]
    #[allow(unsafe_code)]
    {
        const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;
        unsafe extern "C" {
            fn pthread_set_qos_class_self_np(class: u32, relative_priority: i32) -> i32;
        }
        unsafe { pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0) };
    }
}

pub(crate) fn prefer_current_thread() {
    prefer_interactive();
    #[cfg(target_os = "macos")]
    #[allow(unsafe_code)]
    {
        #[repr(C)]
        struct TimeConstraint {
            period: u32,
            computation: u32,
            constraint: u32,
            preemptible: i32,
        }
        const THREAD_TIME_CONSTRAINT_POLICY: i32 = 2;
        unsafe extern "C" {
            fn mach_timebase_info(info: *mut [u32; 2]) -> i32;
            fn mach_thread_self() -> u32;
            fn thread_policy_set(thread: u32, flavor: i32, info: *mut TimeConstraint, count: u32) -> i32;
        }
        let mut timebase = [0u32; 2];
        if unsafe { mach_timebase_info(&mut timebase) } != 0 || timebase[0] == 0 {
            return;
        }
        let ticks = |ns: u64| (ns * u64::from(timebase[1]) / u64::from(timebase[0])) as u32;
        let mut policy = TimeConstraint { period: ticks(8_333_333), computation: ticks(4_000_000), constraint: ticks(8_000_000), preemptible: 1 };
        unsafe { thread_policy_set(mach_thread_self(), THREAD_TIME_CONSTRAINT_POLICY, &mut policy, 4) };
    }
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
fn current_thread_port() -> u32 {
    unsafe extern "C" {
        fn pthread_self() -> usize;
        fn pthread_mach_thread_np(thread: usize) -> u32;
    }
    unsafe { pthread_mach_thread_np(pthread_self()) }
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
fn run_controller(inner: &Inner) {
    unsafe extern "C" {
        fn thread_suspend(thread: u32) -> i32;
        fn thread_resume(thread: u32) -> i32;
    }
    let ports = |inner: &Inner| {
        let mut out = [0u32; MAX_THREADS];
        for (i, slot) in inner.threads.iter().enumerate() {
            out[i] = slot.load(Ordering::Acquire);
        }
        out
    };
    loop {
        if inner.shutdown.load(Ordering::Acquire) {
            return;
        }
        let rate = inner.rate_x100.load(Ordering::Acquire) as f32 / 100.0;
        if rate <= 1.01 {
            thread::park();
            continue;
        }
        thread::sleep(RUN_QUANTUM);
        let snapshot = ports(inner);
        for &port in snapshot.iter().filter(|&&p| p != 0) {
            unsafe {
                thread_suspend(port);
            }
        }
        let paused = RUN_QUANTUM.mul_f32(rate - 1.0);
        thread::sleep(paused.min(Duration::from_millis(500)));
        for &port in snapshot.iter().filter(|&&p| p != 0) {
            unsafe {
                thread_resume(port);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use std::time::Instant;

    #[test]
    fn rate_clamps_and_a_thread_registers_once() {
        let throttle = CpuThrottle::new();
        if CpuThrottle::supported() {
            throttle.register_current_thread();
            throttle.register_current_thread();
            let registered = throttle
                .inner
                .threads
                .iter()
                .filter(|slot| slot.load(Ordering::Acquire) != 0)
                .count();
            assert_eq!(registered, 1);
        }

        let idle = CpuThrottle::new();
        assert_eq!(idle.rate(), 1.0);
        idle.set_rate(0.25);
        assert_eq!(idle.rate(), 1.0);
        idle.set_rate(8.0);
        assert_eq!(idle.rate(), 8.0);
        idle.set_rate(99.0);
        assert_eq!(idle.rate(), 50.0);
    }

    #[test]
    fn controller_thread_only_exists_once_something_is_throttled() {
        let throttle = CpuThrottle::new();
        throttle.set_rate(1.0);
        assert!(throttle.inner.controller.lock().unwrap().is_none());
        throttle.set_rate(4.0);
        assert_eq!(throttle.inner.controller.lock().unwrap().is_some(), CpuThrottle::supported());
        throttle.set_rate(1.0);
        thread::sleep(Duration::from_millis(20));
        assert_eq!(throttle.rate(), 1.0);
    }

    #[test]
    fn timed_waits_end_close_to_their_deadline() {
        use std::os::fd::AsFd;
        let (quiet, _other) = std::os::unix::net::UnixStream::pair().unwrap();
        let median = |wait: &dyn Fn()| {
            let mut took: Vec<Duration> = (0..9)
                .map(|_| {
                    let start = Instant::now();
                    wait();
                    start.elapsed()
                })
                .collect();
            took.sort();
            took[4]
        };
        let polled = median(&|| assert_eq!(wait_readable([quiet.as_fd()], Some(Duration::from_millis(2))).unwrap(), [false]));
        let slept = median(&|| sleep_until(Instant::now() + Duration::from_millis(2)));
        assert!(polled >= Duration::from_millis(2) && polled < Duration::from_millis(20), "poll took {polled:?}");
        assert!(slept >= Duration::from_millis(2) && slept < Duration::from_millis(20), "sleep took {slept:?}");
    }

    #[test]
    fn wait_readable_reports_which_inputs_are_ready() {
        use std::io::Write;
        use std::os::fd::AsFd;
        let (quiet, _quiet_peer) = std::os::unix::net::UnixStream::pair().unwrap();
        let (ready, mut ready_peer) = std::os::unix::net::UnixStream::pair().unwrap();
        ready_peer.write_all(b"x").unwrap();
        assert_eq!(wait_readable([quiet.as_fd(), ready.as_fd()], None).unwrap(), [false, true]);
        assert_eq!(wait_readable([quiet.as_fd(), ready.as_fd()], Some(Duration::from_secs(5))).unwrap(), [false, true]);
        assert_eq!(wait_readable([quiet.as_fd()], Some(Duration::ZERO)).unwrap(), [false]);
    }

    #[test]
    #[ignore = "measures CPU share over 350 ms of wall clock, which a busy machine can flip"]
    fn throttled_thread_gets_less_cpu_per_wall_second() {
        if !CpuThrottle::supported() {
            return;
        }
        let throttle = CpuThrottle::new();
        let spin = |ms: u64| {
            let start = Instant::now();
            let mut iterations = 0u64;
            while start.elapsed() < Duration::from_millis(ms) {
                for _ in 0..1000 {
                    iterations = std::hint::black_box(iterations.wrapping_add(1));
                }
            }
            iterations
        };
        let (baseline, throttled) = thread::scope(|scope| {
            let worker = scope.spawn(|| {
                throttle.register_current_thread();
                let baseline = spin(120);
                thread::sleep(Duration::from_millis(80));
                let throttled = spin(120);
                (baseline, throttled)
            });
            thread::sleep(Duration::from_millis(150));
            throttle.set_rate(8.0);
            worker.join().unwrap()
        });
        throttle.set_rate(1.0);
        assert!(
            throttled < baseline / 2,
            "8x throttle should at least halve throughput: {throttled} vs {baseline}"
        );
        assert_eq!(throttle.rate(), 1.0);
    }
}
