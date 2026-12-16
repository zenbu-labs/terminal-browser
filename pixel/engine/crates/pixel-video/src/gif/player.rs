use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::Instant;

use super::{Index, Reader, scale_to_bgra};
use crate::{Frame, Info, Playback, Player, Status, Tolerance};

const CLOSEST_CHECKPOINTS: usize = 8;
const CHECKPOINT_BYTES: usize = 48 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq)]
struct Wanted {
    generation: u64,
    frame: usize,
    size: (u32, u32),
}

struct Decoded {
    wanted: Wanted,
    bgra: Vec<u8>,
}

#[derive(Default)]
struct Shared {
    wanted: Option<Wanted>,
    ready: Option<Decoded>,
    spare: Vec<u8>,
    failed: Option<String>,
    closed: bool,
}

#[derive(Default)]
struct Channel {
    shared: Mutex<Shared>,
    wake: Condvar,
}

impl Channel {
    fn lock(&self) -> MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(|error| error.into_inner())
    }
}

struct Decoder {
    path: PathBuf,
    index: Arc<Index>,
    reader: Option<Reader>,
    checkpoints: BTreeMap<usize, Vec<u8>>,
    every: usize,
}

impl Decoder {
    fn show(&mut self, frame: usize) -> Result<&[u8], String> {
        let checkpoint = self.checkpoints.range(..=frame).next_back().map_or(0, |(&at, _)| at);
        let reusable = self.reader.as_ref().is_some_and(|reader| reader.position() >= checkpoint && reader.position() <= frame + 1);
        if !reusable {
            self.reader = None;
        }
        let reader = match &mut self.reader {
            Some(reader) => reader,
            empty => empty.insert(Reader::open(&self.path, self.index.clone(), checkpoint, self.checkpoints.get(&checkpoint).cloned())?),
        };
        while reader.position() <= frame {
            let next = reader.position();
            if next > 0 && next % self.every == 0 && !self.checkpoints.contains_key(&next) {
                self.checkpoints.insert(next, reader.before_next().to_vec());
            }
            reader.advance()?;
        }
        Ok(reader.shown())
    }
}

fn decode(channel: &Channel, mut decoder: Decoder) {
    let full = (decoder.index.width as usize, decoder.index.height as usize);
    loop {
        let (wanted, mut bgra) = {
            let mut shared = channel.lock();
            loop {
                if shared.closed {
                    return;
                }
                if shared.failed.is_none()
                    && let Some(wanted) = shared.wanted.take()
                {
                    break (wanted, std::mem::take(&mut shared.spare));
                }
                shared = channel.wake.wait(shared).unwrap_or_else(|error| error.into_inner());
            }
        };
        let shown = decoder.show(wanted.frame).map(|canvas| scale_to_bgra(canvas, full, (wanted.size.0 as usize, wanted.size.1 as usize), &mut bgra));
        let mut shared = channel.lock();
        match shown {
            Ok(()) => {
                if let Some(replaced) = shared.ready.replace(Decoded { wanted, bgra }) {
                    shared.spare = replaced.bgra;
                }
            }
            Err(error) => shared.failed = Some(error),
        }
    }
}

pub fn open(path: &Path) -> Result<Box<dyn Player>, String> {
    let index = Arc::new(Index::open(path)?);
    let channel = Arc::new(Channel::default());
    let every = (index.frames() * index.canvas_bytes()).div_ceil(CHECKPOINT_BYTES).max(CLOSEST_CHECKPOINTS);
    let decoder = Decoder { path: path.to_path_buf(), index: index.clone(), reader: None, checkpoints: BTreeMap::new(), every };
    let worker = {
        let channel = channel.clone();
        std::thread::Builder::new()
            .name("pixel-video-gif".into())
            .spawn(move || decode(&channel, decoder))
            .map_err(|error| error.to_string())?
    };
    Ok(Box::new(GifPlayer {
        info: index.info(),
        index,
        channel,
        worker: Some(worker),
        playing: false,
        rate: 1.0,
        anchor_us: 0.0,
        anchor_at: Instant::now(),
        generation: 0,
        target: 0,
        seeking: None,
        size: None,
        asked: None,
        shown: None,
    }))
}

struct GifPlayer {
    index: Arc<Index>,
    info: Info,
    channel: Arc<Channel>,
    worker: Option<JoinHandle<()>>,
    playing: bool,
    rate: f64,
    anchor_us: f64,
    anchor_at: Instant,
    generation: u64,
    target: usize,
    seeking: Option<f64>,
    size: Option<(u32, u32)>,
    asked: Option<Wanted>,
    shown: Option<Wanted>,
}

impl GifPlayer {
    fn now_us(&self) -> f64 {
        if !self.playing {
            return self.anchor_us;
        }
        let elapsed = self.anchor_at.elapsed().as_secs_f64() * 1e6 * self.rate;
        (self.anchor_us + elapsed).min(self.index.duration_us as f64)
    }

    fn anchor(&mut self, us: f64) {
        self.anchor_us = us;
        self.anchor_at = Instant::now();
    }

    fn go(&mut self, frame: usize, us: f64) {
        self.anchor(us);
        self.target = frame;
        self.seeking = Some(us / 1000.0);
        self.generation += 1;
    }

    fn following_the_clock(&self) -> bool {
        self.playing && self.seeking.is_none()
    }
}

impl Player for GifPlayer {
    fn status(&mut self) -> Status {
        if let Some(message) = self.channel.lock().failed.clone() {
            return Status { info: Some(self.info), playback: Playback::Failed(message), time_ms: 0.0, seeking: false };
        }
        let now = self.now_us();
        let duration = self.index.duration_us as f64;
        let playback = if self.playing && now >= duration {
            self.playing = false;
            self.anchor(duration);
            self.target = self.index.frames() - 1;
            Playback::Ended
        } else if self.playing {
            Playback::Playing
        } else {
            Playback::Paused
        };
        Status { info: Some(self.info), playback, time_ms: self.seeking.unwrap_or(now / 1000.0), seeking: self.seeking.is_some() }
    }

    fn set_playing(&mut self, playing: bool) {
        let now = self.now_us();
        if self.following_the_clock() {
            self.target = self.index.frame_at(now as u64);
        }
        self.anchor(now);
        self.playing = playing;
    }

    fn seek(&mut self, ms: f64, _tolerance: Tolerance) {
        let us = (ms * 1000.0).clamp(0.0, self.index.duration_us as f64);
        self.go(self.index.frame_at(us as u64), us);
    }

    fn step(&mut self, frames: i64, (low, high): (f64, f64)) {
        self.set_playing(false);
        let first = self.index.frame_at((low * 1000.0).max(0.0) as u64);
        let last = self.index.frame_at((high * 1000.0 - 1.0).max(0.0) as u64).max(first);
        let frame = (self.target as i64 + frames).clamp(first as i64, last as i64) as usize;
        self.go(frame, self.index.start_us(frame) as f64);
    }

    fn set_rate(&mut self, rate: f64) {
        let now = self.now_us();
        self.anchor(now);
        self.rate = rate.max(0.01);
    }

    fn set_volume(&mut self, _volume: f64) {}

    fn set_muted(&mut self, _muted: bool) {}

    fn set_frame_size(&mut self, size: Option<(u32, u32)>) {
        self.size = size;
    }

    fn take_frame(&mut self, read: &mut dyn FnMut(Frame<'_>)) -> bool {
        let Some(size) = self.size.filter(|&(width, height)| width > 0 && height > 0) else { return false };
        let following = self.following_the_clock();
        let frame = if following { self.index.frame_at(self.now_us() as u64) } else { self.target };
        let wanted = Wanted { generation: self.generation, frame, size };
        let channel = self.channel.clone();
        let mut shared = channel.lock();
        let usable = shared.ready.as_ref().is_some_and(|ready| {
            let on_the_way = following && ready.wanted.frame < frame && self.shown.is_none_or(|shown| shown.frame < ready.wanted.frame || shown.frame > frame);
            ready.wanted.generation == wanted.generation && ready.wanted.size == size && Some(ready.wanted) != self.shown && (ready.wanted.frame == frame || on_the_way)
        });
        let mut shown = false;
        if usable && let Some(ready) = shared.ready.take() {
            read(Frame { width: size.0, height: size.1, stride: size.0 as usize * 4, bgra: &ready.bgra });
            shared.spare = ready.bgra;
            self.shown = Some(ready.wanted);
            if self.seeking.take().is_some() {
                let at = self.anchor_us;
                self.anchor(at);
            }
            shown = true;
        }
        if self.shown != Some(wanted) && self.asked != Some(wanted) {
            shared.wanted = Some(wanted);
            self.asked = Some(wanted);
            channel.wake.notify_all();
        }
        shown
    }

    fn last_frame_ms(&self) -> Option<f64> {
        Some(self.index.start_us(self.index.frames() - 1) as f64 / 1000.0)
    }
}

impl Drop for GifPlayer {
    fn drop(&mut self) {
        self.channel.lock().closed = true;
        self.channel.wake.notify_all();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
