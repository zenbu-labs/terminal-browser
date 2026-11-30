#![allow(unsafe_code, clippy::undocumented_unsafe_blocks)]

use std::io::{BufRead, Write};
use std::os::fd::AsFd;
use std::path::Path;
use std::sync::mpsc::{TryRecvError, channel};
use std::time::{Duration, Instant};

use pixel_video::helper::protocol::{Op, Reply, Request, SLOTS};
use pixel_video::{Playback, Player, Status};

const TICK: Duration = Duration::from_millis(3);
const STATUS_INTERVAL: Duration = Duration::from_millis(100);

struct Memory {
    id: u64,
    base: *mut u8,
    len: usize,
    slot_bytes: usize,
}

impl Memory {
    fn create(slot_bytes: usize) -> Result<(Self, String), String> {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path = format!("/dev/shm/pixel-video-{}-{n}", std::process::id());
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|error| format!("{path}: {error}"))?;
        let len = slot_bytes * SLOTS;
        file.set_len(len as u64).map_err(|error| error.to_string())?;
        let base = unsafe {
            rustix::mm::mmap(
                std::ptr::null_mut(),
                len,
                rustix::mm::ProtFlags::READ | rustix::mm::ProtFlags::WRITE,
                rustix::mm::MapFlags::SHARED,
                file.as_fd(),
                0,
            )
        }
        .map_err(|error| error.to_string())?;
        Ok((Self { id: n, base: base.cast(), len, slot_bytes }, path))
    }

    fn slot(&mut self, slot: usize) -> &mut [u8] {
        unsafe { std::slice::from_raw_parts_mut(self.base.add(slot * self.slot_bytes), self.slot_bytes) }
    }
}

impl Drop for Memory {
    fn drop(&mut self) {
        unsafe {
            let _ = rustix::mm::munmap(self.base.cast(), self.len);
        }
    }
}

fn send(reply: &Reply) -> bool {
    let mut line = serde_json::to_string(reply).unwrap_or_default();
    line.push('\n');
    let mut out = std::io::stdout().lock();
    out.write_all(line.as_bytes()).and_then(|()| out.flush()).is_ok()
}

fn apply(player: &mut dyn Player, op: Op, free: &mut [bool; SLOTS], memory: Option<u64>) {
    match op {
        Op::Playing { on } => player.set_playing(on),
        Op::Seek { ms, exact } => player.seek(ms, exact),
        Op::Rate { rate } => player.set_rate(rate),
        Op::Volume { volume } => player.set_volume(volume),
        Op::Muted { muted } => player.set_muted(muted),
        Op::Size { size } => player.set_frame_size(size),
        Op::Release { memory: id, slot } => {
            if memory == Some(id) && slot < SLOTS {
                free[slot] = true;
            }
        }
    }
}

fn play(path: &Path) -> Result<(), String> {
    let mut player = super::open_local(path)?;
    let (requests, inbox) = channel::<Request>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            match serde_json::from_str(&line) {
                Ok(request) => {
                    if requests.send(request).is_err() {
                        break;
                    }
                }
                Err(error) => eprintln!("pixel-video-helper: bad request {line}: {error}"),
            }
        }
    });
    let mut seq = 0;
    let mut free = [true; SLOTS];
    let mut memory: Option<Memory> = None;
    let mut sent: Option<(Status, u64, Instant)> = None;
    loop {
        loop {
            match inbox.try_recv() {
                Ok(request) => {
                    seq = request.seq;
                    apply(player.as_mut(), request.op, &mut free, memory.as_ref().map(|m| m.id));
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => return Ok(()),
            }
        }
        let status = player.status();
        let stale = sent.as_ref().is_none_or(|(last, last_seq, at)| {
            *last != status || *last_seq != seq || at.elapsed() >= STATUS_INTERVAL || status.playback == Playback::Ended
        });
        if stale {
            if !send(&Reply::Status { seq, status: status.clone() }) {
                return Ok(());
            }
            sent = Some((status, seq, Instant::now()));
        }
        if let Some(slot) = free.iter().position(|&f| f) {
            let mut failure = None;
            player.take_frame(&mut |frame| {
                let bytes = frame.stride * frame.height as usize;
                if memory.as_ref().is_none_or(|m| m.slot_bytes < bytes) {
                    match Memory::create(bytes) {
                        Ok((created, path)) => {
                            send(&Reply::Memory { id: created.id, path, slot_bytes: bytes });
                            memory = Some(created);
                            free = [true; SLOTS];
                        }
                        Err(error) => {
                            failure = Some(error);
                            return;
                        }
                    }
                }
                let Some(memory) = memory.as_mut() else { return };
                memory.slot(slot)[..bytes].copy_from_slice(&frame.bgra[..bytes]);
                free[slot] = false;
                send(&Reply::Frame { slot, width: frame.width, height: frame.height, stride: frame.stride });
            });
            if let Some(error) = failure {
                return Err(error);
            }
        }
        std::thread::sleep(TICK);
    }
}

fn still(args: &[String]) -> Result<(), String> {
    let [path, ms, width, height, exact] = args else {
        // fixme: placeholder copy
        return Err("usage: pixel-video-helper still <file> <ms> <width> <height> <exact>".to_string());
    };
    let number = |text: &str| text.parse::<f64>().map_err(|error| format!("{text}: {error}"));
    let still = super::still::still(
        Path::new(path),
        number(ms)?,
        number(width)? as u32,
        number(height)? as u32,
        exact == "true",
    )?;
    let mut out = std::io::stdout().lock();
    writeln!(out, "{} {}", still.width, still.height).map_err(|error| error.to_string())?;
    out.write_all(&still.bgra).and_then(|()| out.flush()).map_err(|error| error.to_string())
}

// fixme: placeholder copy
/// Entry point of `pixel-video-helper`: `play <file>` serves one playback over stdin and stdout, `info <file>` prints
/// the file's info as JSON, `still ...` prints one decoded frame.
pub fn serve(args: &[String]) -> i32 {
    let result = match args {
        [mode, path] if mode == "play" => play(Path::new(path)),
        [mode, rest @ ..] if mode == "still" => still(rest),
        [mode, path] if mode == "info" => super::still::info(Path::new(path)).and_then(|info| {
            println!("{}", serde_json::to_string(&info).map_err(|error| error.to_string())?);
            Ok(())
        }),
        // fixme: placeholder copy
        _ => Err("usage: pixel-video-helper play <file> | info <file> | still <file> <ms> <width> <height> <exact>".to_string()),
    };
    match result {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    }
}
