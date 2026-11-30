use std::path::Path;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use gstreamer_video as gst_video;
use gstreamer_video::prelude::*;

use pixel_video::{Frame, Info, Playback, Player, Status};

pub mod serve;
pub mod still;

const SEEK_GIVE_UP: Duration = Duration::from_secs(3);
const IDLE_FRAME_SIZE: (u32, u32) = (16, 16);

pub(crate) fn init() -> Result<(), String> {
    static INIT: OnceLock<Result<(), String>> = OnceLock::new();
    INIT.get_or_init(|| gst::init().map_err(|error| error.to_string())).clone()
}

pub(crate) fn uri(path: &Path) -> Result<String, String> {
    let path = path.canonicalize().map_err(|error| format!("{}: {error}", path.display()))?;
    gst::glib::filename_to_uri(&path, None).map(String::from).map_err(|error| error.to_string())
}

pub(crate) fn element(name: &str) -> Result<gst::Element, String> {
    // fixme: placeholder copy
    gst::ElementFactory::make(name).build().map_err(|_| format!("the GStreamer element {name} is not installed"))
}

pub(crate) fn bgra_caps(size: Option<(u32, u32)>) -> gst::Caps {
    let caps = gst::Caps::builder("video/x-raw").field("format", "BGRA").field("pixel-aspect-ratio", gst::Fraction::new(1, 1));
    match size {
        Some((width, height)) => caps.field("width", width as i32).field("height", height as i32).build(),
        None => caps.build(),
    }
}

pub(crate) struct VideoSink {
    pub bin: gst::Bin,
    pub flip: gst::Element,
    pub filter: gst::Element,
    pub sink: gst_app::AppSink,
}

pub(crate) fn video_sink(sync: bool) -> Result<VideoSink, String> {
    let bin = gst::Bin::new();
    let convert = element("videoconvert")?;
    let flip = element("videoflip")?;
    let scale = element("videoscale")?;
    scale.set_property("add-borders", false);
    let filter = element("capsfilter")?;
    let sink = gst_app::AppSink::builder().max_buffers(1).drop(true).sync(sync).wait_on_eos(false).build();
    bin.add_many([&convert, &flip, &scale, &filter, sink.upcast_ref()]).map_err(|error| error.to_string())?;
    gst::Element::link_many([&convert, &flip, &scale, &filter, sink.upcast_ref()]).map_err(|error| error.to_string())?;
    let pad = convert.static_pad("sink").ok_or("videoconvert has no sink pad")?;
    bin.add_pad(&gst::GhostPad::with_target(&pad).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    Ok(VideoSink { bin, flip, filter, sink })
}

pub(crate) fn restart_turned(playbin: &gst::Element, flip: &gst::Element, rotation: u32, playing: bool) -> Result<(), String> {
    playbin.set_state(gst::State::Ready).map_err(|error| error.to_string())?;
    turn(flip, rotation);
    let state = if playing { gst::State::Playing } else { gst::State::Paused };
    playbin.set_state(state).map(|_| ()).map_err(|error| error.to_string())
}

fn turn(flip: &gst::Element, rotation: u32) {
    let direction = match rotation {
        90 => "90r",
        180 => "180",
        270 => "90l",
        _ => "identity",
    };
    flip.set_property_from_str("video-direction", direction);
}

pub(crate) fn read_info(playbin: &gst::Element) -> Option<Info> {
    let duration = playbin.query_duration::<gst::ClockTime>()?;
    let pad = playbin.emit_by_name::<Option<gst::Pad>>("get-video-pad", &[&0i32])?;
    let caps = pad.current_caps()?;
    let video = gst_video::VideoInfo::from_caps(&caps).ok()?;
    let fps = video.fps();
    let rotation = rotation(playbin);
    let (width, height) = if rotation % 180 == 90 { (video.height(), video.width()) } else { (video.width(), video.height()) };
    Some(Info {
        duration_ms: duration.nseconds() as f64 / 1e6,
        width,
        height,
        rotation,
        frame_rate: if fps.denom() > 0 { f64::from(fps.numer()) / f64::from(fps.denom()) } else { 0.0 },
        has_audio: playbin.property::<i32>("n-audio") > 0,
    })
}

fn rotation(playbin: &gst::Element) -> u32 {
    let Some(tags) = playbin.emit_by_name::<Option<gst::TagList>>("get-video-tags", &[&0i32]) else { return 0 };
    let Some(orientation) = tags.get::<gst::tags::ImageOrientation>() else { return 0 };
    match orientation.get() {
        "rotate-90" => 90,
        "rotate-180" => 180,
        "rotate-270" => 270,
        _ => 0,
    }
}

pub(crate) fn clock_time(ms: f64) -> gst::ClockTime {
    gst::ClockTime::from_nseconds((ms.max(0.0) * 1e6).ceil() as u64)
}

pub(crate) fn open_local(path: &Path) -> Result<Box<dyn Player>, String> {
    init()?;
    let playbin = element("playbin")?;
    playbin.set_property("uri", uri(path)?);
    playbin.set_property_from_str("flags", "video+audio+soft-volume+native-video");
    let VideoSink { bin, flip, filter, sink } = video_sink(true)?;
    filter.set_property("caps", bgra_caps(Some(IDLE_FRAME_SIZE)));
    playbin.set_property("video-sink", &bin);
    playbin.set_state(gst::State::Paused).map_err(|error| error.to_string())?;
    Ok(Box::new(GstPlayer {
        bus: playbin.bus().ok_or("playbin has no bus")?,
        playbin,
        flip,
        turned: false,
        filter,
        sink,
        frame_size: None,
        info: None,
        prerolled: false,
        playing: false,
        ended: false,
        buffering: false,
        failed: None,
        rate: 1.0,
        seek: None,
        last_pts: None,
    }))
}

struct Seek {
    target_ms: f64,
    started: Instant,
}

struct GstPlayer {
    playbin: gst::Element,
    flip: gst::Element,
    turned: bool,
    bus: gst::Bus,
    filter: gst::Element,
    sink: gst_app::AppSink,
    frame_size: Option<(u32, u32)>,
    info: Option<Info>,
    prerolled: bool,
    playing: bool,
    ended: bool,
    buffering: bool,
    failed: Option<String>,
    rate: f64,
    seek: Option<Seek>,
    last_pts: Option<(gst::ClockTime, u32, u32)>,
}

impl GstPlayer {
    fn drain_bus(&mut self) {
        while let Some(message) = self.bus.pop() {
            match message.view() {
                gst::MessageView::Error(error) => self.failed = Some(error.error().to_string()),
                gst::MessageView::Eos(_) => {
                    self.ended = true;
                    self.playing = false;
                    let _ = self.playbin.set_state(gst::State::Paused);
                }
                gst::MessageView::AsyncDone(_) => {
                    self.prerolled = true;
                    self.seek = None;
                }
                gst::MessageView::Buffering(buffering) => self.buffering = buffering.percent() < 100,
                _ => {}
            }
        }
    }

    fn position_ms(&self) -> f64 {
        self.playbin.query_position::<gst::ClockTime>().map_or(0.0, |time| time.nseconds() as f64 / 1e6)
    }

    fn seek_to(&mut self, ms: f64, exact: bool) {
        let accuracy = if exact { gst::SeekFlags::ACCURATE } else { gst::SeekFlags::KEY_UNIT | gst::SeekFlags::SNAP_NEAREST };
        let result = self.playbin.seek(
            self.rate,
            gst::SeekFlags::FLUSH | accuracy,
            gst::SeekType::Set,
            clock_time(ms),
            gst::SeekType::None,
            gst::ClockTime::NONE,
        );
        if result.is_ok() {
            self.ended = false;
            self.last_pts = None;
            self.seek = Some(Seek { target_ms: ms, started: Instant::now() });
        }
    }
}

impl Player for GstPlayer {
    fn status(&mut self) -> Status {
        self.drain_bus();
        if let Some(message) = &self.failed {
            return Status { info: self.info, playback: Playback::Failed(message.clone()), time_ms: 0.0, seeking: false };
        }
        if self.info.is_none() && self.prerolled {
            match read_info(&self.playbin) {
                Some(info) if info.rotation != 0 && !self.turned => {
                    self.turned = true;
                    self.prerolled = false;
                    if let Err(error) = restart_turned(&self.playbin, &self.flip, info.rotation, self.playing) {
                        self.failed = Some(error);
                    }
                }
                info => self.info = info,
            }
        }
        let Some(info) = self.info else {
            return Status { info: None, playback: Playback::Loading, time_ms: 0.0, seeking: false };
        };
        if self.seek.as_ref().is_some_and(|seek| seek.started.elapsed() > SEEK_GIVE_UP) {
            self.seek = None;
        }
        let playback = if self.ended {
            self.ended = false;
            Playback::Ended
        } else if self.playing && (self.buffering || self.seek.is_some()) {
            Playback::Buffering
        } else if self.playing {
            Playback::Playing
        } else {
            Playback::Paused
        };
        let time_ms = match &self.seek {
            Some(seek) => seek.target_ms,
            None => self.position_ms().min(info.duration_ms),
        };
        Status { info: Some(info), playback, time_ms, seeking: self.seek.is_some() }
    }

    fn set_playing(&mut self, playing: bool) {
        self.playing = playing;
        let state = if playing { gst::State::Playing } else { gst::State::Paused };
        if let Err(error) = self.playbin.set_state(state) {
            self.failed = Some(error.to_string());
        }
    }

    fn seek(&mut self, ms: f64, exact: bool) {
        self.seek_to(ms, exact);
    }

    fn set_rate(&mut self, rate: f64) {
        if rate == self.rate {
            return;
        }
        self.rate = rate;
        if self.prerolled {
            let now = self.seek.as_ref().map_or_else(|| self.position_ms(), |seek| seek.target_ms);
            self.seek_to(now, true);
        }
    }

    fn set_volume(&mut self, volume: f64) {
        self.playbin.set_property("volume", volume);
    }

    fn set_muted(&mut self, muted: bool) {
        self.playbin.set_property("mute", muted);
    }

    fn set_frame_size(&mut self, size: Option<(u32, u32)>) {
        if size == self.frame_size {
            return;
        }
        self.frame_size = size;
        self.filter.set_property("caps", bgra_caps(Some(size.unwrap_or(IDLE_FRAME_SIZE))));
        if size.is_some() && self.prerolled && !self.playing && self.seek.is_none() {
            let now = self.position_ms();
            self.seek_to(now, true);
        }
    }

    fn take_frame(&mut self, read: &mut dyn FnMut(Frame<'_>)) -> bool {
        let Some((want_width, want_height)) = self.frame_size else { return false };
        let sample = if self.playing {
            self.sink.try_pull_sample(gst::ClockTime::ZERO)
        } else {
            self.sink.try_pull_preroll(gst::ClockTime::ZERO)
        };
        let Some(sample) = sample else { return false };
        let (Some(buffer), Some(caps)) = (sample.buffer(), sample.caps()) else { return false };
        let Ok(video) = gst_video::VideoInfo::from_caps(caps) else { return false };
        let key = (buffer.pts().unwrap_or(gst::ClockTime::ZERO), video.width(), video.height());
        if self.last_pts == Some(key) || (video.width(), video.height()) == IDLE_FRAME_SIZE && (want_width, want_height) != IDLE_FRAME_SIZE {
            return false;
        }
        let Ok(frame) = gst_video::VideoFrameRef::from_buffer_ref_readable(buffer, &video) else { return false };
        let Ok(bgra) = frame.plane_data(0) else { return false };
        read(Frame { width: frame.width(), height: frame.height(), stride: frame.plane_stride()[0] as usize, bgra });
        self.last_pts = Some(key);
        if self.seek.is_some() && self.prerolled {
            self.seek = None;
        }
        true
    }
}

impl Drop for GstPlayer {
    fn drop(&mut self) {
        let _ = self.playbin.set_state(gst::State::Null);
    }
}
