// Supported on Linux:
// - Containers: MP4, MOV, M4V, including fragmented MP4
// - Codec: H.264 (Baseline, Main, High), 8-bit 4:2:0 progressive
// - Rotation: multiples of 90 degrees
// - Edit lists: one segment, optionally after a leading delay
// - Color: BT.709 and BT.601, limited or full range
// - No audio
//
// Not supported on Linux:
// - Edit lists with several segments, or that change the playback speed

use std::path::Path;
use std::sync::Arc;

use crate::{Info, Player, Still, fit_inside};

mod container;
mod convert;
mod frames;
mod player;
mod stream;

use container::Movie;
use convert::Colors;
use stream::{Step, Stream};

pub use frames::{Frames, frame_times, frames};

pub(crate) const SUPPORTED: &str = "on Linux, pixel plays 8-bit 4:2:0 progressive H.264 video in MP4, MOV or M4V files";

pub(crate) fn unsupported(found: &str) -> String {
    format!("this file is {found}, which pixel can't play: {SUPPORTED}")
}

fn info_of(movie: &Movie) -> Info {
    let (width, height) = movie.displayed_size();
    let duration_ms = movie.duration_us as f64 / 1000.0;
    Info {
        duration_ms,
        width,
        height,
        frame_rate: if duration_ms > 0.0 { (movie.last_shown + 1 - movie.first_shown) as f64 * 1000.0 / duration_ms } else { 0.0 },
        has_audio: false,
        rotation: movie.rotation,
    }
}

pub fn redraw(_: &crate::splice::Redraw<'_>, _: &mut dyn FnMut(usize) -> Option<crate::blend::Overlay>) -> Result<(), String> {
    Err(unsupported("HEVC (H.265) video"))
}

pub fn open(path: &Path) -> Result<Box<dyn Player>, String> {
    player::open(path)
}

pub fn info(path: &Path) -> Result<Info, String> {
    Movie::open(path).map(|(movie, _)| info_of(&movie))
}

pub fn still(path: &Path, ms: f64, max_width: u32, max_height: u32, exact: bool) -> Result<Still, String> {
    let (movie, file) = Movie::open(path)?;
    let movie = Arc::new(movie);
    let (display_width, display_height) = movie.displayed_size();
    let (width, height) = fit_inside(display_width, display_height, max_width, max_height);
    let rotation = movie.rotation;
    let (convert_width, convert_height) = if rotation % 180 == 90 { (height, width) } else { (width, height) };
    let colors = Colors::new(movie.sps.color.matrix(), movie.sps.color.full_range);
    let us = crate::us_of(ms);
    let near = if exact { None } else { movie.nearest_entry(us, (0.0, f64::MAX)) };
    let (target, entry) = match near {
        Some(entry) => (entry.1, entry),
        None => {
            let target = movie.frame_at(us);
            (target, movie.entry_before(target))
        }
    };
    let mut stream = Stream::new(movie, file)?;
    stream.jump(entry)?;
    let mut converted: Option<Vec<u8>> = None;
    while converted.is_none() {
        let step = stream.step(&mut |index, picture| {
            use openh264::formats::YUVSource;
            if index < target || converted.is_some() {
                return;
            }
            let (source_width, source_height) = picture.dimensions();
            let (y_stride, u_stride, v_stride) = picture.strides();
            let planes = convert::Planes {
                y: picture.y(),
                u: picture.u(),
                v: picture.v(),
                y_stride,
                u_stride,
                v_stride,
                width: source_width,
                height: source_height,
            };
            let mut bgra = vec![0u8; convert_width as usize * convert_height as usize * 4];
            convert::to_bgra(&planes, colors, convert_width as usize, convert_height as usize, &mut bgra);
            converted = Some(bgra);
        })?;
        if matches!(step, Step::End) {
            break;
        }
    }
    let bgra = converted.ok_or_else(|| "no frame could be decoded at that time".to_string())?;
    let mut turned = Vec::new();
    crate::rotate::rotate(&bgra, convert_width as usize, convert_height as usize, rotation, &mut turned);
    Ok(Still { width, height, bgra: turned })
}
