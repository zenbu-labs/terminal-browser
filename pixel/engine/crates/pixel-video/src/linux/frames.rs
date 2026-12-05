use std::collections::VecDeque;
use std::path::Path;
use std::sync::Arc;

use openh264::formats::YUVSource;

use super::container::Movie;
use super::convert::{self, Colors, Planes};
use super::stream::{Step, Stream};
use crate::Still;

pub fn frame_times(path: &Path) -> Result<Vec<f64>, String> {
    let (movie, _) = Movie::open(path)?;
    Ok(movie.times_us[movie.first_shown..=movie.last_shown].iter().map(|&us| us as f64 / 1000.0).collect())
}

pub struct Frames {
    movie: Arc<Movie>,
    stream: Stream,
    first: usize,
    colors: Colors,
    ready: VecDeque<(f64, Still)>,
    unrotated: Vec<u8>,
    ended: bool,
}

pub fn frames(path: &Path, from_ms: f64) -> Result<Frames, String> {
    let (movie, file) = Movie::open(path)?;
    let first = movie.frame_at((from_ms * 1000.0) as u64);
    let entry = movie.entry_before(first);
    let colors = Colors::new(movie.sps.matrix(), movie.sps.full_range);
    let movie = Arc::new(movie);
    let mut stream = Stream::new(movie.clone(), file)?;
    stream.jump(entry)?;
    Ok(Frames { movie, stream, first, colors, ready: VecDeque::new(), unrotated: Vec::new(), ended: false })
}

impl Frames {
    fn decode_more(&mut self) -> Result<(), String> {
        let Frames { movie, stream, first, colors, ready, unrotated, ended } = self;
        let (width, height) = (movie.width as usize, movie.height as usize);
        let mut past_the_end = false;
        let step = stream.step(&mut |index, picture| {
            if index > movie.last_shown {
                past_the_end = true;
                return;
            }
            if index < *first {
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
            unrotated.resize(width * height * 4, 0);
            convert::to_bgra(&planes, *colors, width, height, unrotated);
            let mut bgra = Vec::new();
            crate::rotate::rotate(unrotated, width, height, movie.rotation, movie.mirrored, &mut bgra);
            let (shown_width, shown_height) = movie.displayed_size();
            ready.push_back((
                movie.times_us[index] as f64 / 1000.0,
                Still { width: shown_width, height: shown_height, bgra },
            ));
        });
        *ended = past_the_end || matches!(step, Ok(Step::End) | Err(_));
        step.map(|_| ())
    }
}

impl Iterator for Frames {
    type Item = Result<(f64, Still), String>;

    fn next(&mut self) -> Option<Self::Item> {
        while self.ready.is_empty() && !self.ended {
            if let Err(error) = self.decode_more() {
                return Some(Err(error));
            }
        }
        self.ready.pop_front().map(Ok)
    }
}
