use std::path::Path;

use openh264::OpenH264API;
use openh264::encoder::{
    BitRate, ColorPrimaries, Encoder, EncoderConfig, FrameRate, FrameType, IntraFramePeriod, MatrixCoefficients, QpRange,
    TransferCharacteristics, UsageType, VuiConfig,
};
use pixel_raster::Canvas;
use pixel_video::blend::Overlay;
use pixel_video::splice::{Codec, Group, NewSample, Redraw, Replacement, Scratch, Track, avc_config, redraw};
use pixel_video::{Color, Matrix, turned_back};

use super::{Conversion, FrameSource, Frames, Job, Yuv420, avcc_sample, composite, nal_type, nal_units};

const BITRATE_BPS: u32 = 40_000_000;
const COARSEST_QP: u8 = 20;
const GROUP_FRAMES: u32 = 120;

pub(super) fn splice_video(job: &Job, source: &mut FrameSource, font: &pixel_core::fonts::Font, progress: &(dyn Fn(f64) + Sync)) -> Result<bool, String> {
    let only_markup = job.region.is_none() && job.trim.is_none() && job.pointer.is_empty() && job.clicks.is_empty() && job.links.is_empty();
    let (Frames::Video(video), true) = (&source.frames, only_markup) else { return Ok(false) };
    let (path, times_ms) = (video.path.clone(), video.times_ms.clone());
    let Some(track) = Track::open(&path, &times_ms) else { return Ok(false) };
    if !track.lasts(job.duration_ms) {
        return Ok(false);
    }
    let drawn: Vec<Vec<usize>> = (0..source.times.len()).map(|frame| markup_on(job, &source.times, frame)).collect();
    let changed: Vec<usize> = (0..drawn.len()).filter(|&frame| !drawn[frame].is_empty()).collect();
    if changed.is_empty() {
        return Ok(false);
    }
    let Some(groups) = track.groups_with(&changed) else { return Ok(false) };
    let total: usize = groups.iter().map(|group| group.frames.len()).sum();
    let mut done = 0;
    let mut step = || {
        done += 1;
        progress((f64::from(done) / total as f64 * 97.0).floor());
    };
    let video_out = Path::new(&job.video_out);
    let scratch = Scratch::beside(video_out).map_err(|e| format!("{}: {e}", job.video_out))?;
    let replacements = match track.codec {
        Codec::H264 => encode_h264(job, source, font, &track, groups, &drawn, &mut step)?,
        Codec::Hevc { ten_bit } => {
            let mut encoded = Vec::with_capacity(groups.len());
            for group in groups {
                let out = scratch.path("frames.mov");
                let redrawn = Redraw { source: &path, out: &out, from_ms: times_ms[group.read_from], times_ms: &times_ms[group.frames.clone()], ten_bit, size: (track.width, track.height) };
                let first = group.frames.start;
                let result = redraw(&redrawn, &mut |at| {
                    step();
                    overlay_of(job, font, &track, &drawn[first + at])
                });
                match result {
                    Ok((samples, config)) if samples.first().is_some_and(|sample| sample.sync) => encoded.push(Replacement { group, samples, config }),
                    _ => return Ok(false),
                }
            }
            Some(encoded)
        }
    };
    let Some(replacements) = replacements else { return Ok(false) };
    track.write(&path, video_out, &scratch, replacements)?;
    Ok(true)
}

fn overlay_of(job: &Job, font: &pixel_core::fonts::Font, track: &Track, drawn: &[usize]) -> Option<Overlay> {
    if drawn.is_empty() {
        return None;
    }
    let (width, height) = track.shown_size();
    let mut canvas = Canvas::from_rgba(vec![0; (width * height * 4) as usize], width, height);
    for &markup in drawn {
        composite(&mut canvas, &job.markup[markup].objects, font);
    }
    let rgba = turned_back(&canvas.pixels, width, height, track.rotation);
    Some(Overlay { rgba, width: track.width as usize, height: track.height as usize })
}

fn encode_h264(
    job: &Job,
    source: &mut FrameSource,
    font: &pixel_core::fonts::Font,
    track: &Track,
    groups: Vec<Group>,
    drawn: &[Vec<usize>],
    step: &mut dyn FnMut(),
) -> Result<Option<Vec<Replacement>>, String> {
    let Some(vui) = signalled(track.color) else { return Ok(None) };
    let mut config = EncoderConfig::new()
        .bitrate(BitRate::from_bps(BITRATE_BPS))
        .max_frame_rate(FrameRate::from_hz(60.0))
        .usage_type(UsageType::ScreenContentRealTime)
        .skip_frames(false)
        .qp(QpRange::new(0, COARSEST_QP))
        .intra_frame_period(IntraFramePeriod::from_num_frames(GROUP_FRAMES));
    if let Some(vui) = vui {
        config = config.vui(vui);
    }
    let mut encoder = Encoder::with_api_config(OpenH264API::from_source(), config).map_err(|e| format!("encoder: {e}"))?;
    let conversion = Conversion::new(track.color.matrix() == Matrix::Bt709, track.color.full_range);
    let mut yuv = Yuv420::new(track.width as usize, track.height as usize);
    let mut sets: Option<Vec<u8>> = None;
    let mut annexb = Vec::new();
    let mut replacements = Vec::with_capacity(groups.len());
    for group in groups {
        encoder.force_intra_frame();
        for frame in group.read_from..group.frames.start {
            source.display_frame(job, frame)?;
        }
        let mut samples = Vec::with_capacity(group.frames.len());
        for frame in group.frames.clone() {
            let (rgba, width, height) = source.display_frame(job, frame)?;
            if (width, height) != track.shown_size() {
                return Ok(None);
            }
            let mut canvas = Canvas::from_rgba(rgba.to_vec(), width, height);
            for &markup in &drawn[frame] {
                composite(&mut canvas, &job.markup[markup].objects, font);
            }
            if track.rotation == 0 {
                yuv.read_rgba(&canvas.pixels, &conversion);
            } else {
                yuv.read_rgba(&turned_back(&canvas.pixels, width, height, track.rotation), &conversion);
            }
            let bitstream = encoder.encode(&yuv).map_err(|e| format!("encode: {e}"))?;
            annexb.clear();
            bitstream.write_vec(&mut annexb);
            let nals = nal_units(&annexb);
            let set = |kind: u8| nals.iter().copied().find(|nal| nal_type(nal) == kind);
            if let (Some(sps), Some(pps)) = (set(7), set(8)) {
                let config = avc_config(sps, pps);
                if sets.is_some() && sets != config {
                    return Ok(None);
                }
                sets = config;
            }
            samples.push(NewSample { bytes: avcc_sample(&nals), sync: bitstream.frame_type() == FrameType::IDR });
            step();
        }
        let (Some(config), true) = (sets.clone(), samples.first().is_some_and(|sample| sample.sync)) else { return Ok(None) };
        replacements.push(Replacement { group, samples, config });
    }
    Ok(Some(replacements))
}

fn markup_on(job: &Job, times: &[u64], frame: usize) -> Vec<usize> {
    let from = if frame == 0 { 0 } else { times[frame] };
    let until = times.get(frame + 1).copied().unwrap_or(u64::MAX);
    let shows = |at_ms: u64, until_ms: u64| at_ms.max(from) < until_ms.min(until);
    (0..job.markup.len()).filter(|&at| shows(job.markup[at].at_ms, job.markup[at].until_ms)).collect()
}

fn signalled(color: Color) -> Option<Option<VuiConfig>> {
    if color.is_unspecified() {
        return Some(None);
    }
    let primaries = match color.primaries {
        1 => ColorPrimaries::Bt709,
        2 => ColorPrimaries::Unspecified,
        5 => ColorPrimaries::Bt470BG,
        6 => ColorPrimaries::Smpte170M,
        _ => return None,
    };
    let transfer = match color.transfer {
        1 => TransferCharacteristics::Bt709,
        2 => TransferCharacteristics::Unspecified,
        6 => TransferCharacteristics::Smpte170M,
        13 => TransferCharacteristics::Srgb,
        _ => return None,
    };
    let matrix = match color.coefficients {
        1 => MatrixCoefficients::Bt709,
        2 => MatrixCoefficients::Unspecified,
        5 => MatrixCoefficients::Bt470Bg,
        6 => MatrixCoefficients::Smpte170M,
        _ => return None,
    };
    Some(Some(VuiConfig::new().color_primaries(primaries).transfer_characteristics(transfer).matrix_coefficients(matrix).full_range(color.full_range)))
}
