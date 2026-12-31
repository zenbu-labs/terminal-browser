use std::path::Path;

pub mod blend;
mod boxes;
mod gif;
mod hub;
mod rotate;
mod sps;
pub mod splice;
mod still;

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
compile_error!("pixel-video plays video on macOS (AVFoundation) and Linux (openh264, in process) only");

#[cfg(target_os = "macos")]
mod avfoundation;
#[cfg(target_os = "macos")]
pub use avfoundation::poll_video_events;
#[cfg(target_os = "linux")]
mod linux;

#[cfg(target_os = "macos")]
use avfoundation as platform;
#[cfg(target_os = "linux")]
use linux as platform;

pub use hub::{Command, Event, Surfaces, Videos};
pub use sps::{Color, Matrix};
pub use still::Still;

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Info {
    pub duration_ms: f64,
    pub width: u32,
    pub height: u32,
    pub frame_rate: f64,
    pub has_audio: bool,
    pub rotation: u32,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub enum Playback {
    Loading,
    Paused,
    Playing,
    Buffering,
    Ended,
    Failed(String),
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Status {
    pub info: Option<Info>,
    pub playback: Playback,
    pub time_ms: f64,
    pub seeking: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Tolerance {
    Exact,
    Within(f64, f64),
}

pub struct Frame<'a> {
    pub width: u32,
    pub height: u32,
    pub stride: usize,
    pub bgra: &'a [u8],
}

pub trait Player {
    fn status(&mut self) -> Status;
    fn set_playing(&mut self, playing: bool);
    fn seek(&mut self, ms: f64, tolerance: Tolerance);
    fn set_scrubbable(&mut self, _on: bool) {}
    fn scrub(&mut self, _ms: f64) -> bool {
        false
    }
    fn step(&mut self, frames: i64, within: (f64, f64));
    fn set_rate(&mut self, rate: f64);
    fn set_volume(&mut self, volume: f64);
    fn set_muted(&mut self, muted: bool);
    fn set_frame_size(&mut self, size: Option<(u32, u32)>);
    fn take_frame(&mut self, read: &mut dyn FnMut(Frame<'_>)) -> bool;
    fn last_frame_ms(&self) -> Option<f64> {
        None
    }
}

pub fn open(path: &Path) -> Result<Box<dyn Player>, String> {
    if !path.exists() {
        return Err(format!("video file not found: {}", path.display()));
    }
    if gif::is_gif(path) { gif::open(path) } else { platform::open(path) }
}

pub fn info(path: &Path) -> Result<Info, String> {
    if !path.exists() {
        return Err(format!("video file not found: {}", path.display()));
    }
    if gif::is_gif(path) { gif::info(path) } else { platform::info(path) }
}

pub fn still(path: &Path, ms: f64, max_width: u32, max_height: u32, exact: bool) -> Result<Still, String> {
    if !path.exists() {
        return Err(format!("video file not found: {}", path.display()));
    }
    let (ms, max_width, max_height) = (ms.max(0.0), max_width.max(1), max_height.max(1));
    if gif::is_gif(path) {
        return gif::still(path, ms, max_width, max_height);
    }
    platform::still(path, ms, max_width, max_height, exact)
}

pub fn stills(path: &Path, times: &[f64], max_width: u32, max_height: u32) -> Result<Vec<Still>, String> {
    #[cfg(target_os = "macos")]
    if path.exists() && !gif::is_gif(path) {
        return platform::stills(path, times, max_width.max(1), max_height.max(1));
    }
    times.iter().map(|&ms| still(path, ms, max_width, max_height, true)).collect()
}

enum Source {
    Gif(Box<gif::Frames>),
    Video(platform::Frames),
}

pub struct Frames {
    frames: Source,
    from_ms: f64,
}

impl Iterator for Frames {
    type Item = Result<(f64, Still), String>;

    fn next(&mut self) -> Option<Self::Item> {
        let from_ms = self.from_ms;
        let frame = match &mut self.frames {
            Source::Gif(frames) => frames.next(),
            Source::Video(frames) => frames.next(),
        };
        frame.map(|frame| frame.map(|(ms, still)| (ms.max(from_ms), still)))
    }
}

pub fn frames(path: &Path, from_ms: f64) -> Result<Frames, String> {
    if !path.exists() {
        return Err(format!("video file not found: {}", path.display()));
    }
    let from_ms = from_ms.max(0.0);
    let frames = if gif::is_gif(path) { Source::Gif(Box::new(gif::frames(path, from_ms)?)) } else { Source::Video(platform::frames(path, from_ms)?) };
    Ok(Frames { frames, from_ms })
}

pub fn frame_times(path: &Path) -> Result<Vec<f64>, String> {
    if !path.exists() {
        return Err(format!("video file not found: {}", path.display()));
    }
    if gif::is_gif(path) { gif::frame_times(path) } else { platform::frame_times(path) }
}

pub fn turned_back(rgba: &[u8], width: u32, height: u32, rotation: u32) -> Vec<u8> {
    let mut out = Vec::new();
    rotate::rotate(rgba, width as usize, height as usize, (360 - rotation) % 360, &mut out);
    out
}

pub(crate) fn us_of(ms: f64) -> u64 {
    (ms * 1000.0).round() as u64
}

pub fn fit_inside(width: u32, height: u32, max_width: u32, max_height: u32) -> (u32, u32) {
    if width == 0 || height == 0 {
        return (max_width, max_height);
    }
    let scale = (f64::from(max_width) / f64::from(width)).min(f64::from(max_height) / f64::from(height)).min(1.0);
    (
        ((f64::from(width) * scale).round() as u32).max(1),
        ((f64::from(height) * scale).round() as u32).max(1),
    )
}


#[cfg(test)]
mod tests {
    #[test]
    fn a_frame_time_converts_back_to_the_same_microsecond() {
        for us in (0..10_000u64).map(|frame| frame * 1_000_000 / 30) {
            assert_eq!(super::us_of(us as f64 / 1000.0), us);
        }
    }
}
