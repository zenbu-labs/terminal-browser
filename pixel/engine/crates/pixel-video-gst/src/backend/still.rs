use std::path::Path;

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_video as gst_video;
use gstreamer_video::prelude::*;

use super::{VideoSink, bgra_caps, clock_time, element, init, read_info, restart_turned, uri, video_sink};
use pixel_video::{Info, Still};

const STATE_TIMEOUT: gst::ClockTime = gst::ClockTime::from_seconds(10);

struct Pipeline(gst::Element);

impl Drop for Pipeline {
    fn drop(&mut self) {
        let _ = self.0.set_state(gst::State::Null);
    }
}

fn settle(playbin: &gst::Element) -> Result<(), String> {
    match playbin.state(STATE_TIMEOUT) {
        (Ok(_), gst::State::Paused, _) => Ok(()),
        _ => {
            let bus = playbin.bus().ok_or("playbin has no bus")?;
            let error = std::iter::from_fn(|| bus.pop()).find_map(|message| match message.view() {
                gst::MessageView::Error(error) => Some(error.error().to_string()),
                _ => None,
            });
            Err(error.unwrap_or_else(|| "the video did not open in time".to_string()))
        }
    }
}

struct Opened {
    pipeline: Pipeline,
    filter: gst::Element,
    sink: gstreamer_app::AppSink,
    info: Info,
}

fn open(path: &Path) -> Result<Opened, String> {
    init()?;
    let playbin = element("playbin")?;
    let pipeline = Pipeline(playbin.clone());
    playbin.set_property("uri", uri(path)?);
    playbin.set_property_from_str("flags", "video+native-video");
    let VideoSink { bin, flip, filter, sink } = video_sink(false)?;
    filter.set_property("caps", bgra_caps(None));
    playbin.set_property("video-sink", &bin);
    playbin.set_state(gst::State::Paused).map_err(|error| error.to_string())?;
    settle(&playbin)?;
    let info = read_info(&playbin).ok_or("the file has no video")?;
    if info.rotation != 0 {
        restart_turned(&playbin, &flip, info.rotation, false)?;
        settle(&playbin)?;
    }
    Ok(Opened { pipeline, filter, sink, info })
}

pub fn info(path: &Path) -> Result<Info, String> {
    open(path).map(|opened| opened.info)
}

pub fn still(path: &Path, ms: f64, max_width: u32, max_height: u32, exact: bool) -> Result<Still, String> {
    let Opened { pipeline, filter, sink, info } = open(path)?;
    let playbin = pipeline.0.clone();
    let (width, height) = pixel_video::fit_inside(info.width, info.height, max_width, max_height);
    filter.set_property("caps", bgra_caps(Some((width, height))));
    let accuracy = if exact { gst::SeekFlags::ACCURATE } else { gst::SeekFlags::KEY_UNIT | gst::SeekFlags::SNAP_NEAREST };
    let at = ms.min((info.duration_ms - 1.0).max(0.0));
    playbin.seek_simple(gst::SeekFlags::FLUSH | accuracy, clock_time(at)).map_err(|error| error.to_string())?;
    settle(&playbin)?;
    let sample = sink.try_pull_preroll(STATE_TIMEOUT).ok_or("no frame at that time")?;
    let buffer = sample.buffer().ok_or("the frame has no pixels")?;
    let video = gst_video::VideoInfo::from_caps(sample.caps().ok_or("the frame has no format")?).map_err(|e| e.to_string())?;
    let frame = gst_video::VideoFrameRef::from_buffer_ref_readable(buffer, &video).map_err(|error| error.to_string())?;
    let rows = frame.plane_data(0).map_err(|error| error.to_string())?;
    let still = Still::from_rows(frame.width(), frame.height(), rows, frame.plane_stride()[0] as usize);
    drop(frame);
    drop(pipeline);
    Ok(still)
}
