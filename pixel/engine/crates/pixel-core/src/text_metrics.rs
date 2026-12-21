use std::ops::Range;

use crate::fonts::Font;
use crate::system_fonts;
use crate::text_input::{MARK_CHAR, Mark, mark_advance_at};

pub use fontdue::LineMetrics;

pub trait TextMetrics: Send + Sync {
    fn advance(&self, font: &Font, ch: char, px: f32) -> f32;
    fn line(&self, font: &Font, px: f32) -> LineMetrics;
    fn kern(&self, font: &Font, left: char, right: char, px: f32) -> f32 {
        if monospace_advance(font, px).is_some() {
            return 0.0;
        }
        crate::kerning::kern(font.face_at(px), font.lookup_glyph_index(left), font.lookup_glyph_index(right), px)
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct FontMetrics;

impl TextMetrics for FontMetrics {
    fn advance(&self, font: &Font, ch: char, px: f32) -> f32 {
        if ch == '\t' {
            return self.advance(font, ' ', px);
        }
        if ch.is_control() {
            return 0.0;
        }
        if draws_itself(font, ch) {
            let natural = font.metrics(ch, px).advance_width;
            return match (monospace_advance(font, px), grid_advance(font, px)) {
                (Some(cell), Some(grid)) => on_grid(natural, cell, grid),
                _ => natural,
            };
        }
        match grid_advance(font, px) {
            Some(cell) => cell * columns(ch) as f32,
            None => natural_fallback_advance(font, ch, px),
        }
    }

    fn line(&self, font: &Font, px: f32) -> LineMetrics {
        font.face_at(px).horizontal_line_metrics(px).expect("font has horizontal metrics")
    }
}

fn on_grid(natural: f32, cell: f32, grid: f32) -> f32 {
    let cells = natural / cell;
    if (cells - cells.round()).abs() < 0.01 { cells.round() * grid } else { natural }
}

pub fn grid_advance(font: &Font, px: f32) -> Option<f32> {
    monospace_advance(font, px).map(|cell| cell.round().max(1.0))
}

pub fn monospace_advance(font: &Font, px: f32) -> Option<f32> {
    let narrow = font.metrics('i', px).advance_width;
    (narrow > 0.0 && narrow == font.metrics('M', px).advance_width).then_some(narrow)
}

pub fn draws_itself(font: &Font, ch: char) -> bool {
    font.lookup_glyph_index(ch) != 0 || (ch.is_whitespace() && font.fallback_for(ch).is_none())
}

pub fn columns(ch: char) -> usize {
    unicode_width::UnicodeWidthChar::width(ch).unwrap_or(1)
}

fn natural_fallback_advance(font: &Font, ch: char, px: f32) -> f32 {
    if let Some(face) = font.fallback_for(ch) {
        return face.metrics(ch, px).advance_width;
    }
    system_fonts::advance(ch, px).unwrap_or_else(|| if columns(ch) == 0 { 0.0 } else { font.metrics(ch, px).advance_width })
}

type AdvanceKey = (usize, char, u32);

std::thread_local! {
    static ADVANCE_CACHE: std::cell::RefCell<std::collections::HashMap<AdvanceKey, f32>> =
        std::cell::RefCell::new(std::collections::HashMap::new());
}

fn cached_advance(font: &Font, ch: char, px: f32) -> f32 {
    ADVANCE_CACHE.with_borrow_mut(|cache| *cache.entry((font.id(), ch, px.to_bits())).or_insert_with(|| font.text_metrics().advance(font, ch, px)))
}

pub fn measure_text(font: &Font, text: &str, px: f32) -> f32 {
    measure_marked(font, text, 0..text.len(), px, &[])
}

pub fn measure_marked(font: &Font, text: &str, range: Range<usize>, px: f32, marks: &[Mark]) -> f32 {
    let end = range.end;
    measure_within(font, text, range, end, px, marks)
}

pub fn measure_within(font: &Font, text: &str, range: Range<usize>, end: usize, px: f32, marks: &[Mark]) -> f32 {
    text[range.clone()].char_indices().map(|(i, ch)| advance_at(font, text, ch, range.start + i, end, px, marks)).sum()
}

pub fn char_advance(font: &Font, ch: char, offset: usize, px: f32, marks: &[Mark]) -> f32 {
    if ch == MARK_CHAR {
        return mark_advance_at(marks, offset);
    }
    cached_advance(font, ch, px)
}

pub fn advance_at(font: &Font, text: &str, ch: char, offset: usize, end: usize, px: f32, marks: &[Mark]) -> f32 {
    let next = text.get(offset + ch.len_utf8()..end).and_then(|rest| rest.chars().next());
    char_advance(font, ch, offset, px, marks) + kern_after(font, ch, next, px)
}

type KernKey = (usize, char, char, u32);

std::thread_local! {
    static KERN_CACHE: std::cell::RefCell<std::collections::HashMap<KernKey, f32>> =
        std::cell::RefCell::new(std::collections::HashMap::new());
}

pub fn kern_after(font: &Font, ch: char, next: Option<char>, px: f32) -> f32 {
    let Some(next) = next else { return 0.0 };
    if ch == MARK_CHAR || next == MARK_CHAR {
        return 0.0;
    }
    KERN_CACHE.with_borrow_mut(|cache| {
        *cache.entry((font.id(), ch, next, px.to_bits())).or_insert_with(|| font.text_metrics().kern(font, ch, next, px))
    })
}

#[cfg(test)]
mod grid_tests {
    #[test]
    fn a_glyph_spanning_whole_cells_takes_that_many_rounded_cells() {
        let (cell, grid) = (9.6, 10.0);
        assert_eq!(super::on_grid(9.6, cell, grid), 10.0);
        assert_eq!(super::on_grid(19.2, cell, grid), 20.0);
        assert_eq!(super::on_grid(0.0, cell, grid), 0.0);
        assert_eq!(super::on_grid(7.0, cell, grid), 7.0);
    }
}
