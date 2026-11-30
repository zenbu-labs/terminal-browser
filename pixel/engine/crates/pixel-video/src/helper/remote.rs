#![allow(unsafe_code, clippy::undocumented_unsafe_blocks)]

use std::io::{Read, Write};
use std::os::fd::AsFd;
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use super::protocol::{Op, Reply, Request};
use crate::{Frame, Info, Playback, Player, Status, Still};

struct Mapping {
    id: u64,
    base: *const u8,
    len: usize,
    slot_bytes: usize,
}

impl Mapping {
    fn open(id: u64, path: &str, slot_bytes: usize) -> Result<Self, String> {
        let file = std::fs::File::open(path).map_err(|error| format!("{path}: {error}"))?;
        let _ = std::fs::remove_file(path);
        let len = slot_bytes * super::protocol::SLOTS;
        let base = unsafe {
            rustix::mm::mmap(std::ptr::null_mut(), len, rustix::mm::ProtFlags::READ, rustix::mm::MapFlags::SHARED, file.as_fd(), 0)
        }
        .map_err(|error| error.to_string())?;
        Ok(Self { id, base: base.cast(), len, slot_bytes })
    }

    fn slot(&self, slot: usize) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.base.add(slot * self.slot_bytes), self.slot_bytes) }
    }
}

impl Drop for Mapping {
    fn drop(&mut self) {
        unsafe {
            let _ = rustix::mm::munmap(self.base.cast_mut().cast(), self.len);
        }
    }
}

struct PendingFrame {
    slot: usize,
    width: u32,
    height: u32,
    stride: usize,
}

struct RemotePlayer {
    child: Child,
    input: ChildStdin,
    output: ChildStdout,
    buffered: Vec<u8>,
    seq: u64,
    status: Status,
    applied: u64,
    ended: bool,
    exited: Option<String>,
    seek: Option<(u64, f64)>,
    playing: Option<(u64, bool)>,
    mapping: Option<Mapping>,
    frame: Option<PendingFrame>,
}

pub fn open(helper: &Path, path: &Path) -> Result<Box<dyn Player>, String> {
    let mut child = Command::new(helper)
        .arg("play")
        .arg(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|error| format!("{}: {error}", helper.display()))?;
    let input = child.stdin.take().ok_or("the video helper has no stdin")?;
    let output = child.stdout.take().ok_or("the video helper has no stdout")?;
    rustix::io::ioctl_fionbio(&output, true).map_err(|error| error.to_string())?;
    Ok(Box::new(RemotePlayer {
        child,
        input,
        output,
        buffered: Vec::new(),
        seq: 0,
        status: Status { info: None, playback: Playback::Loading, time_ms: 0.0, seeking: false },
        applied: 0,
        ended: false,
        exited: None,
        seek: None,
        playing: None,
        mapping: None,
        frame: None,
    }))
}

impl RemotePlayer {
    fn send(&mut self, op: Op) -> u64 {
        self.seq += 1;
        let mut line = serde_json::to_string(&Request { seq: self.seq, op }).unwrap_or_default();
        line.push('\n');
        if self.input.write_all(line.as_bytes()).is_err() {
            // fixme: placeholder copy
            self.exited.get_or_insert_with(|| "the video helper stopped".to_string());
        }
        self.seq
    }

    fn drain(&mut self) {
        let mut chunk = [0u8; 16 * 1024];
        loop {
            match self.output.read(&mut chunk) {
                Ok(0) => {
                    self.exited.get_or_insert_with(|| "the video helper stopped".to_string());
                    break;
                }
                Ok(n) => self.buffered.extend_from_slice(&chunk[..n]),
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(error) => {
                    self.exited.get_or_insert_with(|| error.to_string());
                    break;
                }
            }
        }
        while let Some(end) = self.buffered.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buffered.drain(..=end).collect();
            match serde_json::from_slice::<Reply>(&line) {
                Ok(reply) => self.receive(reply),
                Err(error) => eprintln!("pixel-video: bad helper reply: {error}"),
            }
        }
    }

    fn receive(&mut self, reply: Reply) {
        match reply {
            Reply::Status { seq, status } => {
                self.ended |= status.playback == Playback::Ended;
                self.applied = seq;
                self.status = status;
            }
            Reply::Memory { id, path, slot_bytes } => {
                self.frame = None;
                match Mapping::open(id, &path, slot_bytes) {
                    Ok(mapping) => self.mapping = Some(mapping),
                    Err(error) => self.exited = Some(error),
                }
            }
            Reply::Frame { slot, width, height, stride } => {
                if let (Some(stale), Some(mapping)) = (self.frame.take(), &self.mapping) {
                    let id = mapping.id;
                    self.send(Op::Release { memory: id, slot: stale.slot });
                }
                self.frame = Some(PendingFrame { slot, width, height, stride });
            }
        }
    }
}

impl Player for RemotePlayer {
    fn status(&mut self) -> Status {
        self.drain();
        if let Some(message) = &self.exited {
            return Status { info: self.status.info, playback: Playback::Failed(message.clone()), time_ms: 0.0, seeking: false };
        }
        let mut status = self.status.clone();
        if std::mem::take(&mut self.ended) {
            status.playback = Playback::Ended;
        }
        if let Some((seq, target)) = self.seek {
            if self.applied < seq {
                status.seeking = true;
                status.time_ms = target;
            } else {
                self.seek = None;
            }
        }
        if let Some((seq, playing)) = self.playing {
            if self.applied < seq && status.playback != Playback::Ended {
                status.playback = if playing { Playback::Buffering } else { Playback::Paused };
            } else {
                self.playing = None;
            }
        }
        status
    }

    fn set_playing(&mut self, playing: bool) {
        let seq = self.send(Op::Playing { on: playing });
        self.playing = Some((seq, playing));
    }

    fn seek(&mut self, ms: f64, exact: bool) {
        let seq = self.send(Op::Seek { ms, exact });
        self.seek = Some((seq, ms));
    }

    fn set_rate(&mut self, rate: f64) {
        self.send(Op::Rate { rate });
    }

    fn set_volume(&mut self, volume: f64) {
        self.send(Op::Volume { volume });
    }

    fn set_muted(&mut self, muted: bool) {
        self.send(Op::Muted { muted });
    }

    fn set_frame_size(&mut self, size: Option<(u32, u32)>) {
        self.send(Op::Size { size });
    }

    fn take_frame(&mut self, read: &mut dyn FnMut(Frame<'_>)) -> bool {
        self.drain();
        let (Some(frame), Some(mapping)) = (self.frame.take(), &self.mapping) else { return false };
        let bytes = frame.stride * frame.height as usize;
        if bytes > mapping.slot_bytes {
            return false;
        }
        read(Frame { width: frame.width, height: frame.height, stride: frame.stride, bgra: &mapping.slot(frame.slot)[..bytes] });
        let id = mapping.id;
        self.send(Op::Release { memory: id, slot: frame.slot });
        true
    }
}

impl Drop for RemotePlayer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn still(helper: &Path, path: &Path, ms: f64, max_width: u32, max_height: u32, exact: bool) -> Result<Still, String> {
    let output = Command::new(helper)
        .arg("still")
        .arg(path)
        .args([ms.to_string(), max_width.to_string(), max_height.to_string(), exact.to_string()])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("{}: {error}", helper.display()))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    let header_end = output.stdout.iter().position(|&b| b == b'\n').ok_or("the video helper sent no frame")?;
    let header = String::from_utf8_lossy(&output.stdout[..header_end]).to_string();
    let mut size = header.split(' ').map(|n| n.parse::<u32>().unwrap_or(0));
    let (width, height) = (size.next().unwrap_or(0), size.next().unwrap_or(0));
    let bgra = output.stdout[header_end + 1..].to_vec();
    if width == 0 || height == 0 || bgra.len() != width as usize * height as usize * 4 {
        // fixme: placeholder copy
        return Err(format!("the video helper sent a malformed {header} frame"));
    }
    Ok(Still { width, height, bgra })
}

pub fn info(helper: &Path, path: &Path) -> Result<Info, String> {
    let output = Command::new(helper)
        .arg("info")
        .arg(path)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("{}: {error}", helper.display()))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    serde_json::from_slice(&output.stdout).map_err(|error| error.to_string())
}
