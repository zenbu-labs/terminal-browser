use pixel_core::TextRangeRow;
use pixel_core::fonts::Font;
use pixel_core::scene::Text;

use crate::canvas::Canvas;
use crate::draw::{baseline_of, draw_glyphs};

const MAX_MASK_PIXELS: u64 = 16 << 20;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextMask {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub alpha: Vec<u8>,
}

pub fn text_mask(fonts: &[Font], row: &TextRangeRow) -> Option<TextMask> {
    let runs: Vec<(Text, std::ops::Range<usize>)> = row.runs.iter().map(|run| (Text { color: [255; 4], ..run.text.clone() }, run.ink.clone())).collect();
    let paint = |canvas: &mut Canvas| {
        for (text, ink) in &runs {
            draw_glyphs(canvas, fonts, text, baseline_of(text), ink.clone());
        }
    };
    let mut bounds = Canvas::new(0, 0);
    bounds.track_glyph_ink();
    paint(&mut bounds);
    let (left, top, right, bottom) = bounds.glyph_ink()?;
    let (width, height) = (u64::try_from(i64::from(right) - i64::from(left)).ok()?, u64::try_from(i64::from(bottom) - i64::from(top)).ok()?);
    if width * height > MAX_MASK_PIXELS {
        return None;
    }
    let (width, height) = (width as u32, height as u32);
    let mut canvas = Canvas::new(width, height);
    canvas.place_glyphs_from((left, top));
    paint(&mut canvas);
    let alpha = canvas.pixels.chunks_exact(4).map(|px| px[3]).collect();
    Some(TextMask { x: left, y: top, width, height, alpha })
}
