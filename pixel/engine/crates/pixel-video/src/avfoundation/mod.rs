#![allow(unsafe_code, clippy::undocumented_unsafe_blocks, deprecated)]

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{AllocAnyThread, MainThreadMarker};
use objc2_av_foundation::{
    AVMediaTypeAudio, AVMediaTypeVideo, AVPlayer, AVPlayerItem, AVPlayerItemStatus, AVPlayerItemVideoOutput,
    AVPlayerTimeControlStatus, AVURLAsset, AVVideoComposition,
};
use objc2_core_foundation::{CFRetained, CFRunLoop, CFString, kCFRunLoopDefaultMode};
use objc2_core_media::{CMTime, kCMTimeZero};
use objc2_core_video::{
    CVPixelBuffer,
    CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight, CVPixelBufferGetWidth,
    CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
    kCVPixelBufferIOSurfacePropertiesKey,
};
use objc2_foundation::{NSDictionary, NSString, NSURL};

use crate::{Frame, Info, Playback, Player, Status, Tolerance};

use scale::Scaler;
use scrub::ScrubCache;

mod frames;
mod redraw;
mod scale;
mod scrub;
mod still;

pub use frames::{Frames, frame_times, frames};
pub use redraw::redraw;
pub use still::{still, stills};

const PLAYED_ON_SLACK_MS: f64 = 50.0;
const NEW_PICTURE_WAIT: Duration = Duration::from_millis(500);
const SEEK_GIVE_UP: Duration = Duration::from_secs(2);

#[link(name = "QuartzCore", kind = "framework")]
unsafe extern "C" {
    fn CACurrentMediaTime() -> f64;
}

pub fn poll_video_events() {
    if MainThreadMarker::new().is_some() {
        unsafe { CFRunLoop::run_in_mode(kCFRunLoopDefaultMode, 0.0, false) };
    }
}

fn engine_thread() -> MainThreadMarker {
    unsafe { MainThreadMarker::new_unchecked() }
}

pub(crate) fn file_url(path: &Path) -> Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

pub(crate) fn cm_time(ms: f64) -> CMTime {
    unsafe { CMTime::new((ms * 1e6).ceil() as i64, 1_000_000_000) }
}

pub(crate) fn ms_of(time: CMTime) -> f64 {
    let seconds = unsafe { time.seconds() };
    if seconds.is_finite() { seconds * 1000.0 } else { 0.0 }
}

fn asset_info(asset: &AVURLAsset) -> Info {
    let video = unsafe { AVMediaTypeVideo }.and_then(|kind| unsafe { asset.tracksWithMediaType(kind) }.firstObject());
    let has_audio = unsafe { AVMediaTypeAudio }.is_some_and(|kind| unsafe { asset.tracksWithMediaType(kind) }.count() > 0);
    let (width, height, frame_rate, rotation) = match &video {
        Some(track) => {
            let size = unsafe { track.naturalSize() };
            let transform = unsafe { track.preferredTransform() };
            let rotation = (transform.b.atan2(transform.a).to_degrees().round() as i32).rem_euclid(360) as u32;
            let (w, h) = (size.width.round() as u32, size.height.round() as u32);
            let (w, h) = if rotation % 180 == 90 { (h, w) } else { (w, h) };
            (w, h, f64::from(unsafe { track.nominalFrameRate() }), rotation)
        }
        None => (0, 0, 0.0, 0),
    };
    Info { duration_ms: ms_of(unsafe { asset.duration() }), width, height, frame_rate, has_audio, rotation }
}

pub fn info(path: &Path) -> Result<Info, String> {
    let asset = unsafe { AVURLAsset::URLAssetWithURL_options(&file_url(path), None) };
    let info = asset_info(&asset);
    if info.width == 0 {
        return Err(format!("{} has no video track", path.display()));
    }
    Ok(info)
}

pub fn open(path: &Path) -> Result<Box<dyn Player>, String> {
    let mtm = engine_thread();
    let asset = unsafe { AVURLAsset::URLAssetWithURL_options(&file_url(path), None) };
    let item = unsafe { AVPlayerItem::playerItemWithAsset(&asset, mtm) };
    // An output added just after playback starts can stop giving frames about a second in, so add it before anything can play.
    let output = video_output();
    unsafe { item.addOutput(&output) };
    let player = unsafe { AVPlayer::playerWithPlayerItem(Some(&item), mtm) };
    Ok(Box::new(AvPlayer {
        path: path.to_path_buf(),
        asset,
        item,
        player,
        output,
        frame_size: None,
        scaler: None,
        on_screen: false,
        info: None,
        playing: false,
        rate: 1.0,
        seek: None,
        step_within: None,
        scrubbable: false,
        cache: None,
        scrubbed: None,
        last_output: None,
    }))
}

struct Seek {
    target_ms: Option<f64>,
    started: Instant,
    scrubbed_over: Option<f64>,
}

impl Seek {
    fn is_stale(&self, picture_ms: f64, playing_rate: Option<f64>) -> bool {
        let played_on = playing_rate.map_or(0.0, |rate| self.started.elapsed().as_secs_f64() * 1000.0 * rate.abs() + PLAYED_ON_SLACK_MS);
        self.target_ms.zip(self.scrubbed_over).is_some_and(|(target, old)| if old < target { picture_ms <= old } else { picture_ms > target + played_on })
    }
}

struct Scrubbed {
    ms: f64,
    waiting: bool,
}

struct AvPlayer {
    path: PathBuf,
    asset: Retained<AVURLAsset>,
    item: Retained<AVPlayerItem>,
    player: Retained<AVPlayer>,
    output: Retained<AVPlayerItemVideoOutput>,
    frame_size: Option<(u32, u32)>,
    scaler: Option<Scaler>,
    on_screen: bool,
    info: Option<Info>,
    playing: bool,
    rate: f64,
    seek: Option<Seek>,
    step_within: Option<(f64, f64)>,
    scrubbable: bool,
    cache: Option<ScrubCache>,
    scrubbed: Option<Scrubbed>,
    last_output: Option<CFRetained<CVPixelBuffer>>,
}

impl AvPlayer {
    fn read_info(&self) -> Info {
        let mut info = asset_info(&self.asset);
        let duration_ms = ms_of(unsafe { self.item.duration() });
        if duration_ms > 0.0 {
            info.duration_ms = duration_ms;
        }
        info
    }

    fn current_ms(&self) -> f64 {
        ms_of(unsafe { self.item.currentTime() })
    }

    fn shown_ms(&self) -> f64 {
        self.scrubbed.as_ref().map_or_else(|| self.current_ms(), |scrubbed| scrubbed.ms)
    }

    fn keep_cache(&mut self) {
        if !self.scrubbable {
            self.cache = None;
        } else if self.cache.is_none()
            && let Some(info) = self.info
        {
            self.cache = ScrubCache::open(&self.path, info);
        }
    }

    fn stayed_on_its_picture(&self) -> bool {
        self.seek.as_ref().is_some_and(|seek| {
            let arrived = seek.target_ms.is_some_and(|target| (self.current_ms() - target).abs() < 1.0);
            seek.scrubbed_over.is_some() && arrived && seek.started.elapsed() >= NEW_PICTURE_WAIT
        })
    }

    fn output_picture(&mut self) -> Option<CFRetained<CVPixelBuffer>> {
        let output = &self.output;
        let now = unsafe { output.itemTimeForHostTime(CACurrentMediaTime()) };
        if !unsafe { output.hasNewPixelBufferForItemTime(now) } {
            return if self.stayed_on_its_picture() { self.last_output.clone() } else { None };
        }
        let mut shown = now;
        let picture = unsafe { output.copyPixelBufferForItemTime_itemTimeForDisplay(now, &mut shown) }?;
        let picture: CFRetained<CVPixelBuffer> = picture.into();
        self.last_output = self.scrubbable.then(|| picture.clone());
        let playing_rate = self.playing.then_some(self.rate);
        let stale = self.seek.as_ref().is_some_and(|seek| seek.is_stale(ms_of(shown), playing_rate));
        (!stale).then_some(picture)
    }

    fn at_end(&self) -> bool {
        self.info.is_some_and(|info| self.current_ms() >= info.duration_ms - 1.0)
    }
}

fn video_output() -> Retained<AVPlayerItemVideoOutput> {
    let attributes = iosurface_backed();
    unsafe { AVPlayerItemVideoOutput::initWithPixelBufferAttributes(AVPlayerItemVideoOutput::alloc(), Some(&attributes)) }
}

fn iosurface_backed() -> Retained<NSDictionary<NSString, AnyObject>> {
    let iosurface = NSDictionary::<NSString, AnyObject>::new();
    let keys: [&NSString; 1] = [unsafe { ns(kCVPixelBufferIOSurfacePropertiesKey) }];
    let values: [&AnyObject; 1] = [&iosurface];
    NSDictionary::from_slices(&keys, &values)
}

pub(crate) fn ns(key: &CFString) -> &NSString {
    unsafe { &*std::ptr::from_ref(key).cast::<NSString>() }
}

fn read_picture(buffer: &CVPixelBuffer, read: &mut dyn FnMut(Frame<'_>)) -> bool {
    if unsafe { CVPixelBufferLockBaseAddress(buffer, CVPixelBufferLockFlags::ReadOnly) } != 0 {
        return false;
    }
    let width = CVPixelBufferGetWidth(buffer) as u32;
    let height = CVPixelBufferGetHeight(buffer) as u32;
    let stride = CVPixelBufferGetBytesPerRow(buffer);
    let base = CVPixelBufferGetBaseAddress(buffer).cast::<u8>();
    if !base.is_null() && width > 0 && height > 0 {
        let bgra = unsafe { std::slice::from_raw_parts(base, stride * height as usize) };
        read(Frame { width, height, stride, bgra });
    }
    unsafe { CVPixelBufferUnlockBaseAddress(buffer, CVPixelBufferLockFlags::ReadOnly) };
    true
}

impl Player for AvPlayer {
    fn status(&mut self) -> Status {
        let item_status = unsafe { self.item.status() };
        if item_status == AVPlayerItemStatus::Failed {
            let message = unsafe { self.item.error() }
                .map(|error| error.localizedDescription().to_string())
                .unwrap_or_else(|| "the video could not be opened".to_string());
            return Status { info: self.info, playback: Playback::Failed(message), time_ms: 0.0, seeking: false };
        }
        if item_status != AVPlayerItemStatus::ReadyToPlay {
            return Status { info: None, playback: Playback::Loading, time_ms: 0.0, seeking: false };
        }
        if self.info.is_none() {
            let info = self.read_info();
            if info.rotation != 0 {
                let composition = unsafe { AVVideoComposition::videoCompositionWithPropertiesOfAsset(&self.asset) };
                unsafe { self.item.setVideoComposition(Some(&composition)) };
            }
            self.info = Some(info);
            self.keep_cache();
        }
        if self.seek.as_ref().is_some_and(|seek| seek.started.elapsed() > SEEK_GIVE_UP || !self.on_screen) {
            self.seek = None;
        }
        if self.seek.is_none()
            && let Some((low, high)) = self.step_within.take()
        {
            let now = self.current_ms();
            if now < low || now > high {
                self.seek(now.clamp(low, high), Tolerance::Exact);
            }
        }
        let control = unsafe { self.player.timeControlStatus() };
        let playback = if control == AVPlayerTimeControlStatus::WaitingToPlayAtSpecifiedRate {
            Playback::Buffering
        } else if control == AVPlayerTimeControlStatus::Playing {
            Playback::Playing
        } else if self.playing && self.at_end() {
            self.playing = false;
            Playback::Ended
        } else if self.playing {
            unsafe { self.player.setRate(self.rate as f32) };
            Playback::Buffering
        } else {
            Playback::Paused
        };
        let time_ms = match &self.seek {
            Some(Seek { target_ms: Some(target), .. }) => *target,
            Some(_) => self.current_ms(),
            None => self.shown_ms(),
        };
        Status { info: self.info, playback, time_ms, seeking: self.seek.is_some() }
    }

    fn set_playing(&mut self, playing: bool) {
        self.playing = playing;
        if playing {
            unsafe { self.player.setRate(self.rate as f32) };
        } else {
            unsafe { self.player.pause() };
        }
    }

    fn seek(&mut self, ms: f64, tolerance: Tolerance) {
        let scrubbed_over = self.scrubbed.take().map(|_| self.current_ms());
        if let Some(cache) = &mut self.cache {
            cache.forget_shown();
        }
        let (before, after) = match tolerance {
            Tolerance::Exact => unsafe { (kCMTimeZero, kCMTimeZero) },
            Tolerance::Within(low, high) => (cm_time((ms - low).max(0.0)), cm_time((high - ms).max(0.0))),
        };
        unsafe { self.player.seekToTime_toleranceBefore_toleranceAfter(cm_time(ms), before, after) };
        self.seek = Some(Seek { target_ms: Some(ms), started: Instant::now(), scrubbed_over });
    }

    fn set_scrubbable(&mut self, on: bool) {
        self.scrubbable = on;
        self.keep_cache();
    }

    fn scrub(&mut self, ms: f64) -> bool {
        if !self.cache.as_ref().is_some_and(ScrubCache::is_open) {
            return false;
        }
        self.seek = None;
        self.scrubbed = Some(Scrubbed { ms, waiting: true });
        true
    }

    fn step(&mut self, frames: i64, within: (f64, f64)) {
        self.set_playing(false);
        unsafe { self.item.stepByCount(frames as isize) };
        self.seek = Some(Seek { target_ms: None, started: Instant::now(), scrubbed_over: None });
        self.step_within = Some(within);
    }

    fn set_rate(&mut self, rate: f64) {
        self.rate = rate;
        if self.playing {
            unsafe { self.player.setRate(rate as f32) };
        }
    }

    fn set_volume(&mut self, volume: f64) {
        unsafe { self.player.setVolume(volume as f32) };
    }

    fn set_muted(&mut self, muted: bool) {
        unsafe { self.player.setMuted(muted) };
    }

    fn set_frame_size(&mut self, size: Option<(u32, u32)>) {
        let appeared = size.is_some() && !self.on_screen;
        self.on_screen = size.is_some();
        let Some(size) = size else { return };
        let resized = self.frame_size.replace(size) != Some(size);
        if (appeared || resized) && !self.playing && self.seek.is_none() {
            let now = self.shown_ms();
            self.seek(now, Tolerance::Exact);
        }
    }

    fn take_frame(&mut self, read: &mut dyn FnMut(Frame<'_>)) -> bool {
        let picture = match &mut self.scrubbed {
            Some(Scrubbed { waiting: false, .. }) => None,
            Some(scrubbed) => {
                let found = self.cache.as_mut().map(|cache| cache.frame(scrubbed.ms));
                scrubbed.waiting = found.as_ref().is_some_and(|found| !found.exact);
                found.and_then(|found| found.picture)
            }
            None => self.output_picture(),
        };
        let Some(frame) = picture else { return false };
        let size = self.frame_size.unwrap_or_else(|| (CVPixelBufferGetWidth(&frame) as u32, CVPixelBufferGetHeight(&frame) as u32));
        if self.scaler.as_ref().is_none_or(|scaler| scaler.size != size) {
            self.scaler = Scaler::new(size);
        }
        let Some(buffer) = self.scaler.as_ref().and_then(|scaler| scaler.scale(&frame)) else {
            return false;
        };
        if !read_picture(&buffer, read) {
            return false;
        }
        self.seek = None;
        true
    }
}

impl Drop for AvPlayer {
    fn drop(&mut self) {
        unsafe {
            self.player.pause();
            self.player.replaceCurrentItemWithPlayerItem(None);
        }
    }
}
