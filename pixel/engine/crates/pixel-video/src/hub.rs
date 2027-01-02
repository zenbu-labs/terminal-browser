use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use pixel_core::Engine;
use pixel_core::surfaces::Rect;
use serde::Deserialize;
use serde_json::json;

use crate::{Frame, Info, Playback, Player, Tolerance};

const TIME_EVENT_INTERVAL: Duration = Duration::from_millis(125);
const SETTLING_POLL: Duration = Duration::from_millis(8);
const SCRUB_REST: Duration = Duration::from_millis(120);
const FALLBACK_FRAME_RATE: f64 = 30.0;

pub trait Surfaces {
    fn draw_size(&self, surface: u32) -> Option<(u32, u32)>;
    fn write(&mut self, surface: u32, width: u32, height: u32, bgra: &[u8], stride: usize);
    fn delete(&mut self, surface: u32);
}

impl Surfaces for Engine {
    fn draw_size(&self, surface: u32) -> Option<(u32, u32)> {
        self.surface_draw_size(surface)
    }

    fn write(&mut self, surface: u32, width: u32, height: u32, bgra: &[u8], stride: usize) {
        let whole = [Rect::sized(width, height)];
        if let Err(error) = self.ingest_surface(surface, width, height, bgra, stride, Some(&whole), None) {
            pixel_core::logging::error("video", error.to_string());
        }
    }

    fn delete(&mut self, surface: u32) {
        let _ = self.delete_surface(surface);
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Command {
    Open { id: u32, path: PathBuf, surface: u32 },
    Play { id: u32 },
    Pause { id: u32 },
    Seek { id: u32, ms: f64, exact: bool },
    Scrub { id: u32, ms: f64 },
    Scrubbable { id: u32, on: bool },
    Step { id: u32, frames: i64 },
    Rate { id: u32, rate: f64 },
    Volume { id: u32, volume: f64 },
    Muted { id: u32, muted: bool },
    Loop { id: u32, on: bool },
    Range { id: u32, start: Option<f64>, end: Option<f64> },
    Close { id: u32 },
    Stats { id: u32 },
}

impl Command {
    pub fn parse(json: &str) -> Result<Command, String> {
        serde_json::from_str(json).map_err(|error| format!("bad video command {json}: {error}"))
    }

    fn id(&self) -> u32 {
        match *self {
            Command::Open { id, .. }
            | Command::Play { id }
            | Command::Pause { id }
            | Command::Seek { id, .. }
            | Command::Scrub { id, .. }
            | Command::Scrubbable { id, .. }
            | Command::Step { id, .. }
            | Command::Rate { id, .. }
            | Command::Volume { id, .. }
            | Command::Muted { id, .. }
            | Command::Loop { id, .. }
            | Command::Range { id, .. }
            | Command::Close { id }
            | Command::Stats { id } => id,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    Ready { id: u32, info: Info },
    State { id: u32, playback: Playback },
    Time { id: u32, ms: f64 },
    Stats { id: u32, stats: Stats },
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Stats {
    pub frames_shown: u64,
    pub first_frame_ms: Option<f64>,
    pub last_seek: Option<(bool, f64)>,
}

impl Event {
    pub fn to_json(&self) -> String {
        match self {
            Event::Ready { id, info } => json!({
                "type": "video",
                "video": id,
                "kind": "ready",
                "info": {
                    "durationMs": info.duration_ms,
                    "width": info.width,
                    "height": info.height,
                    "frameRate": info.frame_rate,
                    "hasAudio": info.has_audio,
                    "rotation": info.rotation,
                },
            }),
            Event::State { id, playback } => {
                let state = match playback {
                    Playback::Loading => json!("loading"),
                    Playback::Paused => json!("paused"),
                    Playback::Playing => json!("playing"),
                    Playback::Buffering => json!("buffering"),
                    Playback::Ended => json!("ended"),
                    Playback::Failed(message) => json!({ "error": message }),
                };
                json!({ "type": "video", "video": id, "kind": "state", "state": state })
            }
            Event::Time { id, ms } => json!({ "type": "video", "video": id, "kind": "time", "ms": ms }),
            Event::Stats { id, stats } => json!({
                "type": "video",
                "video": id,
                "kind": "stats",
                "stats": {
                    "framesShown": stats.frames_shown,
                    "firstFrameMs": stats.first_frame_ms,
                    "lastSeek": stats.last_seek.map(|(exact, ms)| json!({ "exact": exact, "ms": ms })),
                },
            }),
        }
        .to_string()
    }
}

struct Video {
    player: Result<Box<dyn Player>, String>,
    surface: u32,
    info: Option<Info>,
    last_frame: Option<f64>,
    wants_playing: bool,
    ended: bool,
    looping: bool,
    range: (Option<f64>, Option<f64>),
    rate: f64,
    position_ms: f64,
    seeking: bool,
    early_seek: Option<(f64, bool)>,
    needs_frame: bool,
    sized: bool,
    playback: Option<Playback>,
    time_sent: Option<(Instant, f64)>,
    send_time: bool,
    opened: Instant,
    seek_started: Option<(Instant, bool)>,
    scrub: Scrub,
    stats: Stats,
}

#[derive(Clone, Copy, PartialEq)]
enum Scrub {
    Idle,
    Resting { since: Instant },
    Loading { next: Option<f64> },
}

impl Video {
    fn new(player: Result<Box<dyn Player>, String>, surface: u32) -> Self {
        Self {
            player,
            surface,
            info: None,
            last_frame: None,
            wants_playing: false,
            ended: false,
            looping: false,
            range: (None, None),
            rate: 1.0,
            position_ms: 0.0,
            seeking: false,
            early_seek: None,
            needs_frame: true,
            sized: false,
            playback: None,
            time_sent: None,
            send_time: true,
            opened: Instant::now(),
            seek_started: None,
            scrub: Scrub::Idle,
            stats: Stats::default(),
        }
    }

    fn frame_rate(&self) -> f64 {
        match self.info {
            Some(info) if info.frame_rate > 0.0 => info.frame_rate,
            _ => FALLBACK_FRAME_RATE,
        }
    }

    fn bounds(&self) -> (f64, f64) {
        let duration = self.info.map_or(f64::MAX, |info| info.duration_ms);
        let start = self.range.0.unwrap_or(0.0).clamp(0.0, duration);
        let end = self.range.1.unwrap_or(duration).clamp(start, duration);
        (start, end)
    }

    fn last_frame_ms(&self) -> f64 {
        self.last_frame.unwrap_or_else(|| self.info.map_or(f64::MAX, |info| (info.duration_ms - 500.0 / self.frame_rate()).max(0.0)))
    }

    fn playback_end(&self) -> f64 {
        let (_, end) = self.bounds();
        if self.last_frame.is_some() { end } else { end.min(self.last_frame_ms()) }
    }

    fn within_frames(&self, ms: f64) -> f64 {
        let (start, end) = self.bounds();
        ms.clamp(start, end.min(self.last_frame_ms()).max(start))
    }

    fn scrub(&mut self, ms: f64, now: Instant) {
        let ms = self.within_frames(ms);
        if self.info.is_some() && self.player.as_mut().is_ok_and(|player| player.scrub(ms)) {
            self.scrub = Scrub::Resting { since: now };
            self.seek_started = Some((now, true));
            self.seeking = false;
        } else if let Scrub::Loading { next } = &mut self.scrub {
            *next = Some(ms);
        } else {
            self.seek(ms, true);
            self.scrub = Scrub::Loading { next: None };
        }
        self.ended = false;
        self.position_ms = ms;
        self.send_time = true;
    }

    fn follow_scrub(&mut self, shown: bool, now: Instant) {
        match self.scrub {
            Scrub::Resting { since } if now.duration_since(since) >= SCRUB_REST => {
                self.seek(self.position_ms, true);
                self.scrub = Scrub::Loading { next: None };
            }
            Scrub::Loading { next } if shown || !self.seeking => {
                self.scrub = Scrub::Idle;
                if let Some(ms) = next {
                    self.scrub(ms, now);
                }
            }
            _ => {}
        }
    }

    fn land_scrub(&mut self) {
        if self.scrub != Scrub::Idle {
            self.seek(self.position_ms, true);
        }
    }

    fn seek(&mut self, ms: f64, exact: bool) {
        self.scrub = Scrub::Idle;
        self.seek_started = Some((Instant::now(), exact));
        let (start, end) = self.bounds();
        let ms = self.within_frames(ms);
        self.ended = false;
        self.position_ms = ms;
        self.send_time = true;
        match (&mut self.player, self.info) {
            (Ok(player), Some(_)) => {
                player.seek(ms, if exact { Tolerance::Exact } else { Tolerance::Within(start, end) });
                self.seeking = true;
            }
            _ => self.early_seek = Some((ms, exact)),
        }
    }

    fn set_playing(&mut self, playing: bool) {
        self.wants_playing = playing;
        if let Ok(player) = &mut self.player {
            player.set_playing(playing);
        }
    }

    fn apply(&mut self, command: Command) {
        match command {
            Command::Open { .. }
            | Command::Close { .. }
            | Command::Stats { .. } => {}
            Command::Scrub { ms, .. } => self.scrub(ms, Instant::now()),
            Command::Scrubbable { on, .. } => {
                if let Ok(player) = &mut self.player {
                    player.set_scrubbable(on);
                }
            }
            Command::Play { .. } => {
                self.land_scrub();
                let (start, end) = self.bounds();
                let restart_from = if self.last_frame.is_some() { end } else { end - 1000.0 / self.frame_rate() };
                if self.ended || self.position_ms >= restart_from || self.position_ms < start {
                    self.seek(start, true);
                }
                self.set_playing(true);
            }
            Command::Pause { .. } => self.set_playing(false),
            Command::Seek { ms, exact, .. } => self.seek(ms, exact),
            Command::Step { frames, .. } => {
                self.land_scrub();
                self.set_playing(false);
                let within = self.bounds();
                if let (Ok(player), Some(_)) = (&mut self.player, self.info) {
                    player.step(frames, within);
                    self.ended = false;
                    self.seeking = true;
                    self.send_time = true;
                    self.seek_started = Some((Instant::now(), true));
                }
            }
            Command::Rate { rate, .. } => {
                self.rate = rate;
                if let Ok(player) = &mut self.player {
                    player.set_rate(rate);
                }
            }
            Command::Volume { volume, .. } => {
                if let Ok(player) = &mut self.player {
                    player.set_volume(volume.clamp(0.0, 1.0));
                }
            }
            Command::Muted { muted, .. } => {
                if let Ok(player) = &mut self.player {
                    player.set_muted(muted);
                }
            }
            Command::Loop { on, .. } => self.looping = on,
            Command::Range { start, end, .. } => {
                self.range = (start, end);
                let (start, end) = self.bounds();
                if self.position_ms < start || self.position_ms > end {
                    self.seek(start, true);
                }
            }
        }
    }

    fn playback(&self, reported: &Playback) -> Playback {
        match reported {
            Playback::Failed(_) | Playback::Loading => reported.clone(),
            _ if self.ended => Playback::Ended,
            Playback::Playing | Playback::Buffering if self.seeking && !self.wants_playing => Playback::Paused,
            _ => reported.clone(),
        }
    }

    fn tick(&mut self, id: u32, engine: &mut dyn Surfaces, now: Instant, out: &mut Vec<Event>) -> Option<Duration> {
        let status = self.player.as_mut().ok().map(|player| player.status());
        if let Some(Playback::Failed(message)) = status.as_ref().map(|status| &status.playback) {
            self.player = Err(message.clone());
        }
        let status = match (&self.player, status) {
            (Ok(_), Some(status)) => status,
            (Ok(_), None) => return None,
            (Err(message), _) => {
                let failed = Playback::Failed(message.clone());
                if self.playback.as_ref() != Some(&failed) {
                    out.push(Event::State { id, playback: failed.clone() });
                    self.playback = Some(failed);
                }
                return None;
            }
        };
        self.seeking = status.seeking;
        if self.info.is_none()
            && let Some(info) = status.info
        {
            self.info = Some(info);
            self.last_frame = self.player.as_ref().ok().and_then(|player| player.last_frame_ms());
            out.push(Event::Ready { id, info });
            if let Some((ms, exact)) = self.early_seek.take() {
                self.seek(ms, exact);
            }
        }
        if !self.seeking && self.early_seek.is_none() && !self.ended && !matches!(self.scrub, Scrub::Loading { .. }) {
            self.position_ms = status.time_ms;
        }
        if self.wants_playing && self.info.is_some() {
            let (start, end) = self.bounds();
            let past_end = status.playback == Playback::Ended || !self.seeking && self.position_ms >= self.playback_end();
            if past_end && self.looping {
                self.seek(start, true);
                self.set_playing(true);
            } else if past_end {
                self.set_playing(false);
                if self.range.1.is_some() {
                    self.seek(end, true);
                }
                self.ended = true;
                self.needs_frame = true;
            }
        }
        let playback = self.playback(&status.playback);
        let playing = matches!(playback, Playback::Playing | Playback::Buffering);
        if self.playback.as_ref() != Some(&playback) {
            out.push(Event::State { id, playback: playback.clone() });
            self.playback = Some(playback);
            self.send_time = true;
        }
        let time_due = match self.time_sent {
            None => true,
            Some((at, ms)) => ms != self.position_ms && (now.duration_since(at) >= TIME_EVENT_INTERVAL || !playing),
        };
        if self.info.is_some() && (self.send_time || time_due) {
            out.push(Event::Time { id, ms: self.position_ms });
            self.time_sent = Some((now, self.position_ms));
            self.send_time = false;
        }
        let shown = self.present(engine);
        self.follow_scrub(shown, now);
        if playing {
            let interval = 1000.0 / (self.frame_rate() * self.rate.abs().max(0.25)) / 2.0;
            Some(Duration::from_secs_f64((interval / 1000.0).clamp(0.004, 0.016)))
        } else if self.seeking || self.scrub != Scrub::Idle || (self.needs_frame && self.sized) || matches!(self.playback, Some(Playback::Loading)) {
            Some(SETTLING_POLL)
        } else {
            None
        }
    }

    fn present(&mut self, engine: &mut dyn Surfaces) -> bool {
        let frame_ms = self.within_frames(self.position_ms);
        let Ok(player) = &mut self.player else { return false };
        let surface = self.surface;
        let size = engine.draw_size(surface).map(|(w, h)| match self.info {
            Some(info) if info.width > 0 && info.height > 0 => (w.min(info.width), h.min(info.height)),
            _ => (w, h),
        });
        player.set_frame_size(size);
        self.sized = size.is_some();
        if size.is_none() {
            return false;
        }
        if self.needs_frame && self.info.is_some() && !self.seeking && !self.wants_playing {
            player.seek(frame_ms, Tolerance::Exact);
            self.seeking = true;
        }
        let shown = player.take_frame(&mut |frame: Frame<'_>| {
            engine.write(surface, frame.width, frame.height, frame.bgra, frame.stride);
        });
        if shown {
            self.needs_frame = false;
            self.stats.frames_shown += 1;
            self.stats.first_frame_ms.get_or_insert_with(|| self.opened.elapsed().as_secs_f64() * 1000.0);
            if let Some((started, exact)) = self.seek_started.take() {
                self.stats.last_seek = Some((exact, started.elapsed().as_secs_f64() * 1000.0));
            }
        }
        shown
    }
}

#[derive(Default)]
pub struct Videos {
    videos: HashMap<u32, Video>,
}

impl Videos {
    pub fn is_empty(&self) -> bool {
        self.videos.is_empty()
    }

    fn insert(&mut self, id: u32, player: Result<Box<dyn Player>, String>, surface: u32) {
        self.videos.insert(id, Video::new(player, surface));
    }

    pub fn apply(&mut self, engine: &mut dyn Surfaces, out: &mut Vec<Event>, command: Command) {
        let id = command.id();
        match command {
            Command::Open { path, surface, .. } => self.insert(id, crate::open(&path), surface),
            Command::Close { .. } => {
                if let Some(video) = self.videos.remove(&id) {
                    engine.delete(video.surface);
                }
            }
            Command::Stats { .. } => {
                if let Some(video) = self.videos.get(&id) {
                    out.push(Event::Stats { id, stats: video.stats });
                }
            }
            command => {
                if let Some(video) = self.videos.get_mut(&id) {
                    video.apply(command);
                }
            }
        }
    }

    pub fn tick(&mut self, engine: &mut dyn Surfaces, out: &mut Vec<Event>) -> Option<Duration> {
        self.tick_at(engine, Instant::now(), out)
    }

    fn tick_at(&mut self, engine: &mut dyn Surfaces, now: Instant, out: &mut Vec<Event>) -> Option<Duration> {
        self.videos
            .iter_mut()
            .filter_map(|(&id, video)| video.tick(id, engine, now, out))
            .min()
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::rc::Rc;

    use super::*;
    use crate::Status;

    const INFO: Info = Info { duration_ms: 10_000.0, width: 1920, height: 1080, frame_rate: 25.0, has_audio: true, rotation: 0 };

    #[derive(Default)]
    struct Fake {
        time_ms: f64,
        playing: bool,
        ended: bool,
        seeks: Vec<(f64, bool)>,
        windows: Vec<Option<(f64, f64)>>,
        steps: Vec<(i64, (f64, f64))>,
        frame_size: Option<(u32, u32)>,
        frame_ready: bool,
        failure: Option<String>,
        seeking: bool,
        cached: bool,
        scrubs: Vec<f64>,
    }

    struct FakePlayer(Rc<RefCell<Fake>>);

    impl Player for FakePlayer {
        fn status(&mut self) -> Status {
            let fake = self.0.borrow();
            let playback = if let Some(message) = &fake.failure {
                Playback::Failed(message.clone())
            } else if fake.ended {
                Playback::Ended
            } else if fake.playing {
                Playback::Playing
            } else {
                Playback::Paused
            };
            Status { info: Some(INFO), playback, time_ms: fake.time_ms, seeking: fake.seeking }
        }
        fn set_playing(&mut self, playing: bool) {
            self.0.borrow_mut().playing = playing;
        }
        fn seek(&mut self, ms: f64, tolerance: Tolerance) {
            let mut fake = self.0.borrow_mut();
            fake.seeks.push((ms, tolerance == Tolerance::Exact));
            fake.windows.push(match tolerance {
                Tolerance::Exact => None,
                Tolerance::Within(low, high) => Some((low, high)),
            });
            fake.time_ms = ms;
            fake.ended = false;
        }
        fn scrub(&mut self, ms: f64) -> bool {
            let mut fake = self.0.borrow_mut();
            if fake.cached {
                fake.scrubs.push(ms);
                fake.time_ms = ms;
                fake.frame_ready = true;
            }
            fake.cached
        }
        fn step(&mut self, frames: i64, within: (f64, f64)) {
            let mut fake = self.0.borrow_mut();
            fake.playing = false;
            fake.steps.push((frames, within));
        }
        fn set_rate(&mut self, _rate: f64) {}
        fn set_volume(&mut self, _volume: f64) {}
        fn set_muted(&mut self, _muted: bool) {}
        fn set_frame_size(&mut self, size: Option<(u32, u32)>) {
            self.0.borrow_mut().frame_size = size;
        }
        fn take_frame(&mut self, read: &mut dyn FnMut(Frame<'_>)) -> bool {
            let mut fake = self.0.borrow_mut();
            let Some((width, height)) = fake.frame_size.filter(|_| fake.frame_ready) else { return false };
            fake.frame_ready = false;
            let bgra = vec![200u8; width as usize * height as usize * 4];
            read(Frame { width, height, stride: width as usize * 4, bgra: &bgra });
            true
        }
    }

    #[derive(Default)]
    struct FakeSurfaces {
        sizes: HashMap<u32, (u32, u32)>,
        written: Vec<(u32, u32, u32)>,
        deleted: Vec<u32>,
    }

    impl Surfaces for FakeSurfaces {
        fn draw_size(&self, surface: u32) -> Option<(u32, u32)> {
            self.sizes.get(&surface).copied()
        }
        fn write(&mut self, surface: u32, width: u32, height: u32, bgra: &[u8], stride: usize) {
            assert!(bgra.len() >= stride * height as usize);
            self.written.push((surface, width, height));
        }
        fn delete(&mut self, surface: u32) {
            self.deleted.push(surface);
        }
    }

    fn setup() -> (Videos, Rc<RefCell<Fake>>, FakeSurfaces, Instant) {
        let fake = Rc::new(RefCell::new(Fake::default()));
        let mut videos = Videos::default();
        videos.insert(1, Ok(Box::new(FakePlayer(fake.clone()))), 10);
        let mut surfaces = FakeSurfaces::default();
        let start = Instant::now();
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        (videos, fake, surfaces, start)
    }

    #[test]
    fn opening_reports_ready_then_paused_at_zero() {
        let fake = Rc::new(RefCell::new(Fake::default()));
        let mut videos = Videos::default();
        videos.insert(7, Ok(Box::new(FakePlayer(fake))), 10);
        let mut out = Vec::new();
        videos.tick_at(&mut FakeSurfaces::default(), Instant::now(), &mut out);
        assert_eq!(
            out,
            vec![
                Event::Ready { id: 7, info: INFO },
                Event::State { id: 7, playback: Playback::Paused },
                Event::Time { id: 7, ms: 0.0 },
            ]
        );
    }

    #[test]
    fn a_failure_after_opening_is_reported_once_and_stops_the_polling() {
        let (mut videos, fake, mut surfaces, start) = setup();
        let player = Rc::downgrade(&fake);
        surfaces.sizes.insert(10, (320, 240));
        fake.borrow_mut().failure = Some("corrupt frame data".to_string());
        fake.borrow_mut().seeking = true;
        drop(fake);
        let mut out = Vec::new();
        assert_eq!(videos.tick_at(&mut surfaces, start, &mut out), None);
        assert_eq!(videos.tick_at(&mut surfaces, start, &mut out), None);
        assert_eq!(out, vec![Event::State { id: 1, playback: Playback::Failed("corrupt frame data".to_string()) }]);
        assert!(player.upgrade().is_none(), "the failed player is still held");
    }

    #[test]
    fn a_video_that_fails_to_open_reports_the_error_once() {
        let mut videos = Videos::default();
        videos.insert(2, Err("no such file".to_string()), 10);
        let mut out = Vec::new();
        videos.tick_at(&mut FakeSurfaces::default(), Instant::now(), &mut out);
        videos.tick_at(&mut FakeSurfaces::default(), Instant::now(), &mut out);
        assert_eq!(out, vec![Event::State { id: 2, playback: Playback::Failed("no such file".to_string()) }]);
    }

    #[test]
    fn stepping_asks_the_player_for_its_own_neighbouring_frames_within_the_range() {
        let (mut videos, fake, mut surfaces, _) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Play { id: 1 });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Step { id: 1, frames: 1 });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Range { id: 1, start: Some(2_000.0), end: Some(3_000.0) });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Step { id: 1, frames: -3 });
        assert_eq!(fake.borrow().steps, vec![(1, (0.0, 10_000.0)), (-3, (2_000.0, 3_000.0))]);
        assert!(!fake.borrow().playing);
        assert!(fake.borrow().seeks.iter().all(|&(ms, _)| ms == 0.0 || ms == 2_000.0), "{:?}", fake.borrow().seeks);
    }

    fn scrubbing(cached: bool) -> (Videos, Rc<RefCell<Fake>>, FakeSurfaces, Instant) {
        let (mut videos, fake, mut surfaces, start) = setup();
        surfaces.sizes.insert(10, (320, 240));
        fake.borrow_mut().frame_ready = true;
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        surfaces.written.clear();
        fake.borrow_mut().seeks.clear();
        fake.borrow_mut().cached = cached;
        (videos, fake, surfaces, start)
    }

    #[test]
    fn a_scrub_waits_for_its_picture_and_then_goes_to_the_newest_position() {
        let (mut videos, fake, mut surfaces, start) = scrubbing(false);
        fake.borrow_mut().seeking = true;
        for ms in [1_000.0, 2_000.0, 3_000.0] {
            videos.apply(&mut surfaces, &mut Vec::new(), Command::Scrub { id: 1, ms });
            videos.tick_at(&mut surfaces, start, &mut Vec::new());
        }
        assert_eq!(fake.borrow().seeks, vec![(1_000.0, true)]);
        fake.borrow_mut().frame_ready = true;
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert_eq!(fake.borrow().seeks, vec![(1_000.0, true), (3_000.0, true)]);
    }

    #[test]
    fn a_scrub_to_a_cached_picture_shows_it_in_the_next_tick_and_seeks_once_it_rests() {
        let (mut videos, fake, mut surfaces, _) = scrubbing(true);
        for ms in [1_000.0, 2_000.0, 3_000.0] {
            videos.apply(&mut surfaces, &mut Vec::new(), Command::Scrub { id: 1, ms });
            videos.tick_at(&mut surfaces, Instant::now(), &mut Vec::new());
        }
        assert_eq!(surfaces.written.len(), 3);
        assert_eq!(fake.borrow().seeks, vec![]);
        videos.tick_at(&mut surfaces, Instant::now() + SCRUB_REST, &mut Vec::new());
        assert_eq!(fake.borrow().seeks, vec![(3_000.0, true)]);
    }

    #[test]
    fn a_seek_ends_a_scrub_and_drops_its_waiting_position() {
        let (mut videos, fake, mut surfaces, start) = scrubbing(false);
        fake.borrow_mut().seeking = true;
        for ms in [1_000.0, 2_000.0] {
            videos.apply(&mut surfaces, &mut Vec::new(), Command::Scrub { id: 1, ms });
        }
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Seek { id: 1, ms: 2_500.0, exact: true });
        fake.borrow_mut().frame_ready = true;
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert_eq!(fake.borrow().seeks, vec![(1_000.0, true), (2_500.0, true)]);
    }

    #[test]
    fn a_seek_past_the_end_lands_on_the_last_frame() {
        let (mut videos, fake, mut surfaces, _) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Seek { id: 1, ms: 99_000.0, exact: true });
        assert_eq!(fake.borrow().seeks.last(), Some(&(9_980.0, true)));
    }

    #[test]
    fn looping_restarts_as_soon_as_the_player_reports_the_end_even_mid_seek() {
        let (mut videos, fake, mut surfaces, start) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Loop { id: 1, on: true });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Play { id: 1 });
        fake.borrow_mut().ended = true;
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert_eq!(fake.borrow().seeks.last(), Some(&(0.0, true)));
        assert!(fake.borrow().playing);
    }

    #[test]
    fn time_reaches_js_a_few_times_a_second_while_playing() {
        let (mut videos, fake, mut surfaces, start) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Play { id: 1 });
        let mut out = Vec::new();
        for tick in 1..=120 {
            fake.borrow_mut().time_ms = tick as f64 * 8.0;
            videos.tick_at(&mut surfaces, start + Duration::from_millis(tick * 8), &mut out);
        }
        let times = out.iter().filter(|event| matches!(event, Event::Time { .. })).count();
        assert!((7..=10).contains(&times), "{times} time events in about a second");
    }

    #[test]
    fn a_seek_reports_its_time_right_away() {
        let (mut videos, _, mut surfaces, start) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Seek { id: 1, ms: 5_000.0, exact: false });
        let mut out = Vec::new();
        videos.tick_at(&mut surfaces, start + Duration::from_millis(1), &mut out);
        assert_eq!(out, vec![Event::Time { id: 1, ms: 5_000.0 }]);
    }

    #[test]
    fn playback_stays_inside_the_range_and_loops_back_to_its_start() {
        let (mut videos, fake, mut surfaces, start) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Range { id: 1, start: Some(2_000.0), end: Some(3_000.0) });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Loop { id: 1, on: true });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Play { id: 1 });
        assert_eq!(fake.borrow().time_ms, 2_000.0);
        fake.borrow_mut().time_ms = 3_001.0;
        videos.tick_at(&mut surfaces, start + Duration::from_millis(1_000), &mut Vec::new());
        assert_eq!(fake.borrow().seeks.last(), Some(&(2_000.0, true)));
        assert!(fake.borrow().playing);
    }

    #[test]
    fn without_loop_playback_ends_at_the_range_end() {
        let (mut videos, fake, mut surfaces, start) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Range { id: 1, start: None, end: Some(3_000.0) });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Play { id: 1 });
        fake.borrow_mut().time_ms = 3_010.0;
        let mut out = Vec::new();
        videos.tick_at(&mut surfaces, start + Duration::from_millis(1_000), &mut out);
        assert!(!fake.borrow().playing);
        assert!(out.contains(&Event::State { id: 1, playback: Playback::Ended }));
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Play { id: 1 });
        assert_eq!(fake.borrow().seeks.last(), Some(&(0.0, true)));
    }

    #[test]
    fn frames_are_decoded_at_the_size_the_view_is_drawn() {
        let (mut videos, fake, mut surfaces, start) = setup();
        surfaces.sizes.insert(10, (800, 450));
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert_eq!(fake.borrow().frame_size, Some((800, 450)));
        fake.borrow_mut().frame_ready = true;
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert_eq!(surfaces.written, vec![(10, 800, 450)]);
        surfaces.sizes.insert(10, (160, 90));
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert_eq!(fake.borrow().frame_size, Some((160, 90)));
        surfaces.sizes.insert(10, (61440, 34560));
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert_eq!(fake.borrow().frame_size, Some((1920, 1080)));
    }

    #[test]
    fn a_clip_that_ends_before_any_frame_is_drawn_still_shows_its_last_frame() {
        let (mut videos, fake, mut surfaces, start) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Play { id: 1 });
        surfaces.sizes.insert(10, (128, 96));
        fake.borrow_mut().time_ms = 5_000.0;
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert!(surfaces.written.is_empty());

        fake.borrow_mut().time_ms = 10_040.0;
        let mut out = Vec::new();
        videos.tick_at(&mut surfaces, start + Duration::from_millis(1_000), &mut out);
        assert!(out.contains(&Event::State { id: 1, playback: Playback::Ended }));
        assert_eq!(fake.borrow().seeks.last(), Some(&(9_980.0, true)), "the last frame, not the clock past the end");

        let seeks = fake.borrow().seeks.len();
        videos.tick_at(&mut surfaces, start + Duration::from_millis(3_100), &mut out);
        assert!(fake.borrow().seeks.len() > seeks, "a seek that brought no frame is tried again");

        fake.borrow_mut().frame_ready = true;
        videos.tick_at(&mut surfaces, start + Duration::from_millis(3_200), &mut out);
        assert_eq!(surfaces.written, vec![(10, 128, 96)]);
        let seeks = fake.borrow().seeks.len();
        assert_eq!(videos.tick_at(&mut surfaces, start + Duration::from_millis(3_300), &mut out), None);
        assert_eq!(fake.borrow().seeks.len(), seeks, "no more seeks once the frame is drawn");
        assert_eq!(out.iter().filter(|event| matches!(event, Event::State { .. })).count(), 1, "{out:?}");
    }

    #[test]
    fn an_ended_clip_redraws_its_last_frame_without_moving_its_time() {
        let (mut videos, fake, mut surfaces, start) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Play { id: 1 });
        surfaces.sizes.insert(10, (128, 96));
        fake.borrow_mut().frame_ready = true;
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert_eq!(surfaces.written.len(), 1);

        fake.borrow_mut().time_ms = 10_000.0;
        let mut out = Vec::new();
        videos.tick_at(&mut surfaces, start + Duration::from_millis(1_000), &mut out);
        assert_eq!(fake.borrow().seeks.last(), Some(&(9_980.0, true)));
        fake.borrow_mut().frame_ready = true;
        videos.tick_at(&mut surfaces, start + Duration::from_millis(1_100), &mut out);
        assert_eq!(surfaces.written.len(), 2);
        assert!(
            out.iter().all(|event| !matches!(event, Event::Time { ms, .. } if *ms < 10_000.0)),
            "the time stays at the end: {out:?}"
        );
    }

    #[test]
    fn a_video_waiting_for_its_first_frame_off_screen_does_not_poll() {
        let (mut videos, _, mut surfaces, start) = setup();
        assert_eq!(videos.tick_at(&mut surfaces, start, &mut Vec::new()), None);
        surfaces.sizes.insert(10, (128, 96));
        assert_eq!(videos.tick_at(&mut surfaces, start, &mut Vec::new()), Some(SETTLING_POLL));
    }

    #[test]
    fn nothing_is_decoded_while_the_view_is_off_screen() {
        let (mut videos, fake, mut surfaces, start) = setup();
        fake.borrow_mut().frame_ready = true;
        videos.tick_at(&mut surfaces, start, &mut Vec::new());
        assert_eq!(fake.borrow().frame_size, None);
        assert!(surfaces.written.is_empty());
    }

    #[test]
    fn closing_deletes_the_view() {
        let (mut videos, _, mut surfaces, _) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Close { id: 1 });
        assert_eq!(surfaces.deleted, vec![10]);
        assert!(videos.is_empty());
    }

    #[test]
    fn fast_seeks_may_only_land_inside_the_range() {
        let (mut videos, fake, mut surfaces, _) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Seek { id: 1, ms: 4_000.0, exact: false });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Range { id: 1, start: Some(2_000.0), end: Some(3_000.0) });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Seek { id: 1, ms: 2_500.0, exact: false });
        let windows = fake.borrow().windows.clone();
        assert_eq!(windows.first(), Some(&Some((0.0, 10_000.0))));
        assert_eq!(windows.last(), Some(&Some((2_000.0, 3_000.0))));
    }

    #[test]
    fn seeks_and_steps_outside_the_range_clamp_to_it() {
        let (mut videos, fake, mut surfaces, _) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Range { id: 1, start: Some(2_000.0), end: Some(3_000.0) });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Seek { id: 1, ms: 500.0, exact: true });
        assert_eq!(fake.borrow().seeks.last(), Some(&(2_000.0, true)));
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Seek { id: 1, ms: 8_000.0, exact: false });
        assert_eq!(fake.borrow().seeks.last(), Some(&(3_000.0, false)));
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Step { id: 1, frames: 5 });
        assert_eq!(fake.borrow().steps.last(), Some(&(5, (2_000.0, 3_000.0))));
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Range { id: 1, start: None, end: None });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Seek { id: 1, ms: 500.0, exact: true });
        assert_eq!(fake.borrow().seeks.last(), Some(&(500.0, true)));
    }

    #[test]
    fn setting_a_range_moves_a_position_outside_it_to_its_start() {
        let (mut videos, fake, mut surfaces, _) = setup();
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Seek { id: 1, ms: 6_000.0, exact: true });
        videos.apply(&mut surfaces, &mut Vec::new(), Command::Range { id: 1, start: Some(1_000.0), end: Some(4_000.0) });
        assert_eq!(fake.borrow().seeks.last(), Some(&(1_000.0, true)));
    }

    #[test]
    fn commands_parse_from_json() {
        let command = Command::parse(r#"{"op":"seek","id":3,"ms":1500,"exact":true}"#).unwrap();
        assert!(matches!(command, Command::Seek { id: 3, ms, exact: true } if ms == 1500.0));
        let command = Command::parse(r#"{"op":"open","id":3,"path":"/a.mp4","surface":9}"#).unwrap();
        assert!(matches!(command, Command::Open { id: 3, surface: 9, .. }));
        let command = Command::parse(r#"{"op":"range","id":3,"start":null,"end":null}"#).unwrap();
        assert!(matches!(command, Command::Range { id: 3, start: None, end: None }));
        assert!(Command::parse(r#"{"op":"explode","id":3}"#).is_err());
    }
}
