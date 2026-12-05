#![allow(unsafe_code, clippy::undocumented_unsafe_blocks, deprecated)]

use std::path::Path;
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{AllocAnyThread, MainThreadMarker};
use objc2_av_foundation::{
    AVAssetTrack, AVMediaTypeAudio, AVMediaTypeVideo, AVPlayer, AVPlayerItem, AVPlayerItemStatus, AVPlayerItemVideoOutput,
    AVPlayerTimeControlStatus, AVURLAsset, AVVideoComposition,
};
use objc2_core_foundation::CFString;
use objc2_core_media::{CMTime, kCMTimeZero};
use objc2_core_video::{
    CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight, CVPixelBufferGetWidth,
    CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
    kCVPixelBufferHeightKey, kCVPixelBufferIOSurfacePropertiesKey, kCVPixelBufferPixelFormatTypeKey,
    kCVPixelBufferWidthKey, kCVPixelFormatType_32BGRA,
};
use objc2_foundation::{NSDictionary, NSNumber, NSString, NSURL};

use crate::{Frame, Info, Playback, Player, Status, Tolerance};

mod frames;
mod still;

pub use frames::{Frames, frame_times, frames};
pub use still::still;

const SEEK_GIVE_UP: Duration = Duration::from_secs(2);

#[link(name = "QuartzCore", kind = "framework")]
unsafe extern "C" {
    fn CACurrentMediaTime() -> f64;
}

fn engine_thread() -> MainThreadMarker {
    unsafe { MainThreadMarker::new_unchecked() }
}

pub(crate) fn file_url(path: &Path) -> Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

pub(crate) fn cm_time(ms: f64) -> CMTime {
    unsafe { CMTime::new((ms * 90.0).round() as i64, 90_000) }
}

pub(crate) fn ms_of(time: CMTime) -> f64 {
    let seconds = unsafe { time.seconds() };
    if seconds.is_finite() { seconds * 1000.0 } else { 0.0 }
}

fn asset_info(asset: &AVURLAsset) -> Info {
    let video = unsafe { AVMediaTypeVideo }.and_then(|kind| unsafe { asset.tracksWithMediaType(kind) }.firstObject());
    let has_audio = unsafe { AVMediaTypeAudio }.is_some_and(|kind| unsafe { asset.tracksWithMediaType(kind) }.count() > 0);
    let (width, height, frame_rate, rotation, mirrored) = match &video {
        Some(track) => {
            let size = unsafe { track.naturalSize() };
            let (rotation, mirrored) = orientation(track);
            let (w, h) = (size.width.round() as u32, size.height.round() as u32);
            let (w, h) = if rotation % 180 == 90 { (h, w) } else { (w, h) };
            (w, h, f64::from(unsafe { track.nominalFrameRate() }), rotation, mirrored)
        }
        None => (0, 0, 0.0, 0, false),
    };
    Info { duration_ms: ms_of(unsafe { asset.duration() }), width, height, frame_rate, has_audio, rotation, mirrored }
}

fn orientation(track: &AVAssetTrack) -> (u32, bool) {
    let transform = unsafe { track.preferredTransform() };
    let rotation = (transform.b.atan2(transform.a).to_degrees().round() as i32).rem_euclid(360) as u32;
    (rotation, transform.a * transform.d - transform.b * transform.c < 0.0)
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
    let player = unsafe { AVPlayer::playerWithPlayerItem(Some(&item), mtm) };
    Ok(Box::new(AvPlayer {
        asset,
        item,
        player,
        output: None,
        info: None,
        playing: false,
        rate: 1.0,
        seek: None,
        step_within: None,
    }))
}

struct Seek {
    target_ms: Option<f64>,
    started: Instant,
}

struct AvPlayer {
    asset: Retained<AVURLAsset>,
    item: Retained<AVPlayerItem>,
    player: Retained<AVPlayer>,
    output: Option<(Retained<AVPlayerItemVideoOutput>, (u32, u32))>,
    info: Option<Info>,
    playing: bool,
    rate: f64,
    seek: Option<Seek>,
    step_within: Option<(f64, f64)>,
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

    fn at_end(&self) -> bool {
        self.info.is_some_and(|info| self.current_ms() >= info.duration_ms - 1.0)
    }

    fn attach_output(&mut self, width: u32, height: u32) {
        let format = NSNumber::numberWithUnsignedInt(kCVPixelFormatType_32BGRA);
        let w = NSNumber::numberWithUnsignedInt(width);
        let h = NSNumber::numberWithUnsignedInt(height);
        let iosurface = NSDictionary::<NSString, AnyObject>::new();
        let keys: [&NSString; 4] = unsafe {
            [
                ns(kCVPixelBufferPixelFormatTypeKey),
                ns(kCVPixelBufferWidthKey),
                ns(kCVPixelBufferHeightKey),
                ns(kCVPixelBufferIOSurfacePropertiesKey),
            ]
        };
        let values: [&AnyObject; 4] = [&format, &w, &h, &iosurface];
        let attributes = NSDictionary::from_slices(&keys, &values);
        let output = unsafe {
            AVPlayerItemVideoOutput::initWithPixelBufferAttributes(AVPlayerItemVideoOutput::alloc(), Some(&attributes))
        };
        unsafe { self.item.addOutput(&output) };
        if let Some((old, _)) = self.output.replace((output, (width, height))) {
            unsafe { self.item.removeOutput(&old) };
        }
    }
}

pub(crate) fn ns(key: &CFString) -> &NSString {
    unsafe { &*std::ptr::from_ref(key).cast::<NSString>() }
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
            if info.rotation != 0 || info.mirrored {
                let composition = unsafe { AVVideoComposition::videoCompositionWithPropertiesOfAsset(&self.asset) };
                unsafe { self.item.setVideoComposition(Some(&composition)) };
            }
            self.info = Some(info);
        }
        if self.seek.as_ref().is_some_and(|seek| seek.started.elapsed() > SEEK_GIVE_UP || self.output.is_none()) {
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
            None => self.current_ms(),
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
        let (before, after) = match tolerance {
            Tolerance::Exact => unsafe { (kCMTimeZero, kCMTimeZero) },
            Tolerance::Within(low, high) => (cm_time((ms - low).max(0.0)), cm_time((high - ms).max(0.0))),
        };
        unsafe { self.player.seekToTime_toleranceBefore_toleranceAfter(cm_time(ms), before, after) };
        self.seek = Some(Seek { target_ms: Some(ms), started: Instant::now() });
    }

    fn step(&mut self, frames: i64, within: (f64, f64)) {
        self.set_playing(false);
        unsafe { self.item.stepByCount(frames as isize) };
        self.seek = Some(Seek { target_ms: None, started: Instant::now() });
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
        match size {
            Some(size) if self.output.as_ref().is_some_and(|(_, current)| *current == size) => {}
            Some((width, height)) => {
                self.attach_output(width, height);
                if !self.playing && self.seek.is_none() {
                    let now = self.current_ms();
                    self.seek(now, Tolerance::Exact);
                }
            }
            None => {
                if let Some((old, _)) = self.output.take() {
                    unsafe { self.item.removeOutput(&old) };
                }
            }
        }
    }

    fn take_frame(&mut self, read: &mut dyn FnMut(Frame<'_>)) -> bool {
        let Some((output, _)) = &self.output else { return false };
        let now = unsafe { output.itemTimeForHostTime(CACurrentMediaTime()) };
        if !unsafe { output.hasNewPixelBufferForItemTime(now) } {
            return false;
        }
        let Some(buffer) = (unsafe { output.copyPixelBufferForItemTime_itemTimeForDisplay(now, std::ptr::null_mut()) })
        else {
            return false;
        };
        if unsafe { CVPixelBufferLockBaseAddress(&buffer, CVPixelBufferLockFlags::ReadOnly) } != 0 {
            return false;
        }
        let width = CVPixelBufferGetWidth(&buffer) as u32;
        let height = CVPixelBufferGetHeight(&buffer) as u32;
        let stride = CVPixelBufferGetBytesPerRow(&buffer);
        let base = CVPixelBufferGetBaseAddress(&buffer).cast::<u8>();
        if !base.is_null() && width > 0 && height > 0 {
            let bgra = unsafe { std::slice::from_raw_parts(base, stride * height as usize) };
            read(Frame { width, height, stride, bgra });
        }
        unsafe { CVPixelBufferUnlockBaseAddress(&buffer, CVPixelBufferLockFlags::ReadOnly) };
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
