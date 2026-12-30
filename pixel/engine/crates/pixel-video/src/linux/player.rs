use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::Instant;

use openh264::formats::YUVSource;

use super::container::Movie;
use super::convert::{self, Colors, Planes};
use super::stream::{Step, Stream};
use crate::{Frame, Info, Playback, Player, Status, Tolerance};

const RING: usize = 6;

struct Decoded {
    generation: u64,
    index: usize,
    width: u32,
    height: u32,
    bgra: Vec<u8>,
}

struct Shared {
    generation: u64,
    target: usize,
    jump: Option<(usize, usize)>,
    size: Option<(u32, u32)>,
    ring: VecDeque<Decoded>,
    spare: Vec<Vec<u8>>,
    entry: (usize, usize),
    position: usize,
    ended: bool,
    failed: Option<String>,
    closed: bool,
}

struct Channel {
    shared: Mutex<Shared>,
    wake: Condvar,
}

impl Channel {
    fn lock(&self) -> MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(|error| error.into_inner())
    }
}

pub fn open(path: &Path) -> Result<Box<dyn Player>, String> {
    let (movie, file) = Movie::open(path)?;
    let movie = Arc::new(movie);
    let info = super::info_of(&movie);
    let channel = Arc::new(Channel {
        shared: Mutex::new(Shared {
            generation: 0,
            target: movie.first_shown,
            jump: Some(movie.entry_before(movie.first_shown)),
            size: None,
            ring: VecDeque::new(),
            spare: Vec::new(),
            entry: movie.entries[0],
            position: 0,
            ended: false,
            failed: None,
            closed: false,
        }),
        wake: Condvar::new(),
    });
    let stream = Stream::new(movie.clone(), file)?;
    let worker = {
        let channel = channel.clone();
        std::thread::Builder::new()
            .name("pixel-video-h264".into())
            .spawn(move || decode(&channel, stream))
            .map_err(|error| error.to_string())?
    };
    let first_shown = movie.first_shown;
    Ok(Box::new(H264Player {
        channel,
        worker: Some(worker),
        movie,
        info,
        playing: false,
        rate: 1.0,
        anchor_us: 0.0,
        anchor_at: Instant::now(),
        seeking: None,
        show_next: true,
        shown: None,
        requested: first_shown,
        size: None,
    }))
}

fn decode(channel: &Channel, mut stream: Stream) {
    let rotation = stream.movie().rotation;
    let sps = &stream.movie().sps;
    let colors = Colors::new(sps.color.matrix(), sps.color.full_range);
    let mut unrotated = Vec::new();
    loop {
        let (generation, target, size, buffer) = {
            let mut shared = channel.lock();
            loop {
                if shared.closed {
                    return;
                }
                let room = shared.ring.len() < RING && !shared.ended;
                if shared.failed.is_none() && shared.size.is_some() && (shared.jump.is_some() || room) {
                    break;
                }
                shared = channel.wake.wait(shared).unwrap_or_else(|error| error.into_inner());
            }
            if let Some(entry) = shared.jump.take() {
                if let Err(error) = stream.jump(entry) {
                    shared.failed = Some(error);
                    continue;
                }
                shared.entry = entry;
            }
            let buffer = shared.spare.pop().unwrap_or_default();
            (shared.generation, shared.target, shared.size.unwrap_or((1, 1)), buffer)
        };
        let (width, height) = (size.0 as usize, size.1 as usize);
        let (convert_width, convert_height) = if rotation % 180 == 90 { (height, width) } else { (width, height) };
        let mut buffer = Some(buffer);
        let mut produced = Vec::new();
        let step = stream.step(&mut |index, picture| {
            if index < target {
                return;
            }
            let (source_width, source_height) = picture.dimensions();
            let (y_stride, u_stride, v_stride) = picture.strides();
            let planes = Planes {
                y: picture.y(),
                u: picture.u(),
                v: picture.v(),
                y_stride,
                u_stride,
                v_stride,
                width: source_width,
                height: source_height,
            };
            let mut bgra = buffer.take().unwrap_or_default();
            if rotation == 0 {
                bgra.resize(width * height * 4, 0);
                convert::to_bgra(&planes, colors, width, height, &mut bgra);
            } else {
                unrotated.resize(convert_width * convert_height * 4, 0);
                convert::to_bgra(&planes, colors, convert_width, convert_height, &mut unrotated);
                crate::rotate::rotate(&unrotated, convert_width, convert_height, rotation, &mut bgra);
            }
            produced.push(Decoded { generation, index, width: size.0, height: size.1, bgra });
        });
        let mut shared = channel.lock();
        shared.position = stream.position();
        let passed_newer_target = shared.generation != generation && shared.position > shared.target;
        if passed_newer_target && shared.jump.is_none() {
            shared.jump = Some(shared.entry);
        }
        if let Some(buffer) = buffer {
            shared.spare.push(buffer);
        }
        match step {
            Ok(Step::Frame) => {}
            Ok(Step::End) => {
                if shared.generation == generation {
                    shared.ended = true;
                }
            }
            Err(error) => shared.failed = Some(error),
        }
        for frame in produced {
            if frame.generation == shared.generation {
                shared.ring.push_back(frame);
            } else {
                shared.spare.push(frame.bgra);
            }
        }
        channel.wake.notify_all();
    }
}

struct H264Player {
    channel: Arc<Channel>,
    worker: Option<JoinHandle<()>>,
    movie: Arc<Movie>,
    info: Info,
    playing: bool,
    rate: f64,
    anchor_us: f64,
    anchor_at: Instant,
    seeking: Option<f64>,
    show_next: bool,
    shown: Option<usize>,
    requested: usize,
    size: Option<(u32, u32)>,
}

impl H264Player {
    fn now_us(&self) -> f64 {
        if !self.playing {
            return self.anchor_us;
        }
        let elapsed = self.anchor_at.elapsed().as_secs_f64() * 1e6 * self.rate;
        (self.anchor_us + elapsed).min(self.movie.duration_us as f64)
    }

    fn anchor(&mut self, us: f64) {
        self.anchor_us = us;
        self.anchor_at = Instant::now();
    }

    fn go(&mut self, target: usize, entry: (usize, usize), at_us: f64) {
        self.anchor(at_us);
        self.requested = target;
        self.seeking = Some(at_us / 1000.0);
        let channel = self.channel.clone();
        let mut shared = channel.lock();
        let generation = shared.generation;
        if let Some(found) = shared.ring.iter().position(|frame| frame.generation == generation && frame.index == target) {
            let earlier: Vec<Decoded> = shared.ring.drain(..found).collect();
            shared.spare.extend(earlier.into_iter().map(|frame| frame.bgra));
            self.show_next = true;
            channel.wake.notify_all();
            return;
        }
        drop(shared);
        self.restart(target, entry);
    }

    fn restart(&mut self, target: usize, entry: (usize, usize)) {
        let channel = self.channel.clone();
        let mut shared = channel.lock();
        let ahead_in_group = shared.jump.is_none() && shared.entry == entry && shared.position <= target && !shared.ended;
        shared.generation += 1;
        shared.target = target;
        shared.jump = if ahead_in_group { None } else { Some(entry) };
        shared.ended = false;
        let stale: Vec<Decoded> = shared.ring.drain(..).collect();
        shared.spare.extend(stale.into_iter().map(|frame| frame.bgra));
        self.show_next = true;
        channel.wake.notify_all();
    }
}

impl Player for H264Player {
    fn status(&mut self) -> Status {
        if let Some(message) = self.channel.lock().failed.clone() {
            return Status { info: Some(self.info), playback: Playback::Failed(message), time_ms: 0.0, seeking: false };
        }
        let now = self.now_us();
        let playback = if self.playing && now >= self.movie.duration_us as f64 {
            self.playing = false;
            self.anchor(self.movie.duration_us as f64);
            Playback::Ended
        } else if self.playing {
            Playback::Playing
        } else {
            Playback::Paused
        };
        let time_ms = self.seeking.unwrap_or(now / 1000.0);
        Status { info: Some(self.info), playback, time_ms, seeking: self.seeking.is_some() }
    }

    fn set_playing(&mut self, playing: bool) {
        let now = self.now_us();
        self.anchor(now);
        self.playing = playing;
    }

    fn seek(&mut self, ms: f64, tolerance: Tolerance) {
        let us = (ms * 1000.0).round().max(0.0);
        let near = match tolerance {
            Tolerance::Exact => None,
            Tolerance::Within(low, high) => self.movie.nearest_entry(us as u64, (low * 1000.0, high * 1000.0)),
        };
        let (target, entry, at_us) = match near {
            Some(entry) => (entry.1, entry, self.movie.times_us[entry.1] as f64),
            None => {
                let target = self.movie.frame_at(us as u64);
                (target, self.movie.entry_before(target), us)
            }
        };
        self.go(target, entry, at_us);
    }

    fn step(&mut self, frames: i64, (low, high): (f64, f64)) {
        self.set_playing(false);
        let current = if self.show_next { self.requested } else { self.shown.unwrap_or(self.requested) };
        let first = self.movie.frame_at(crate::us_of(low));
        let last = self.movie.frame_at((high * 1000.0 - 1.0).max(0.0) as u64).max(first);
        let target = (current as i64 + frames).clamp(first as i64, last as i64) as usize;
        self.go(target, self.movie.entry_before(target), self.movie.times_us[target] as f64);
    }

    fn set_rate(&mut self, rate: f64) {
        let now = self.now_us();
        self.anchor(now);
        self.rate = rate.max(0.01);
    }


    fn set_volume(&mut self, _volume: f64) {}

    fn set_muted(&mut self, _muted: bool) {}

    fn set_frame_size(&mut self, size: Option<(u32, u32)>) {
        if size == self.size {
            return;
        }
        self.size = size;
        self.channel.lock().size = size;
        if size.is_some() {
            let target = self.shown.unwrap_or_else(|| self.movie.frame_at(self.now_us() as u64));
            self.restart(target, self.movie.entry_before(target));
        }
    }

    fn take_frame(&mut self, read: &mut dyn FnMut(Frame<'_>)) -> bool {
        let channel = self.channel.clone();
        let mut shared = channel.lock();
        let generation = shared.generation;
        while shared.ring.front().is_some_and(|frame| frame.generation != generation) {
            let stale = shared.ring.pop_front().map(|frame| frame.bgra).unwrap_or_default();
            shared.spare.push(stale);
        }
        let chosen = if self.show_next {
            shared.ring.pop_front()
        } else {
            let due = self.movie.frame_at(self.now_us() as u64);
            let mut chosen: Option<Decoded> = None;
            while shared.ring.front().is_some_and(|frame| frame.index <= due) {
                let Some(next) = shared.ring.pop_front() else { break };
                if let Some(earlier) = chosen.replace(next) {
                    shared.spare.push(earlier.bgra);
                }
            }
            chosen
        };
        let Some(frame) = chosen else { return false };
        if self.show_next && self.seeking.is_some() {
            let at = self.anchor_us;
            self.anchor(at);
        }
        self.show_next = false;
        self.seeking = None;
        self.shown = Some(frame.index);
        read(Frame { width: frame.width, height: frame.height, stride: frame.width as usize * 4, bgra: &frame.bgra });
        shared.spare.push(frame.bgra);
        channel.wake.notify_all();
        true
    }
}

impl Drop for H264Player {
    fn drop(&mut self) {
        self.channel.lock().closed = true;
        self.channel.wake.notify_all();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
