use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ttf_parser::gpos::{Device, PairAdjustment, PositioningSubtable, ValueRecord};
use ttf_parser::{GlyphId, Tag};

struct Pairs {
    data: Cow<'static, [u8]>,
    index: u32,
    axes: Vec<(Tag, f32)>,
    lookups: Vec<u16>,
    units_per_em: f32,
    found: Mutex<HashMap<(u16, u16), i16>>,
}

static FONTS: Mutex<Option<HashMap<usize, Option<Arc<Pairs>>>>> = Mutex::new(None);

const KERN: Tag = Tag::from_bytes(b"kern");

pub fn remember(bytes: &[u8], font: &fontdue::Font) {
    insert(font, || pairs_in(Cow::Owned(bytes.to_vec()), 0, Vec::new()));
}

pub fn remember_instance(bytes: &'static [u8], index: u32, axes: Vec<(Tag, f32)>, font: &fontdue::Font) {
    insert(font, || pairs_in(Cow::Borrowed(bytes), index, axes));
}

fn insert(font: &fontdue::Font, pairs: impl FnOnce() -> Option<Arc<Pairs>>) {
    let mut fonts = FONTS.lock().unwrap();
    fonts.get_or_insert_with(HashMap::new).entry(font.file_hash()).or_insert_with(pairs);
}

fn pairs_in(data: Cow<'static, [u8]>, index: u32, axes: Vec<(Tag, f32)>) -> Option<Arc<Pairs>> {
    let face = ttf_parser::Face::parse(&data, index).ok()?;
    let mut lookups: Vec<u16> = face
        .tables()
        .gpos
        .map(|gpos| gpos.features.into_iter().filter(|feature| feature.tag == KERN).flat_map(|feature| feature.lookup_indices.into_iter()).collect())
        .unwrap_or_default();
    lookups.sort_unstable();
    lookups.dedup();
    if lookups.is_empty() && face.tables().kern.is_none() {
        return None;
    }
    let units_per_em = f32::from(face.units_per_em());
    Some(Arc::new(Pairs { data, index, axes, lookups, units_per_em, found: Mutex::new(HashMap::new()) }))
}

pub fn kern(font: &fontdue::Font, left: u16, right: u16, px: f32) -> f32 {
    if left == 0 || right == 0 {
        return 0.0;
    }
    let pairs = {
        let fonts = FONTS.lock().unwrap();
        match fonts.as_ref().and_then(|fonts| fonts.get(&font.file_hash())) {
            Some(Some(pairs)) => pairs.clone(),
            _ => return 0.0,
        }
    };
    let units = pairs.units(left, right);
    f32::from(units) * px / pairs.units_per_em
}

impl Pairs {
    fn units(&self, left: u16, right: u16) -> i16 {
        if let Some(&units) = self.found.lock().unwrap().get(&(left, right)) {
            return units;
        }
        let units = self.look_up(GlyphId(left), GlyphId(right));
        self.found.lock().unwrap().insert((left, right), units);
        units
    }

    fn look_up(&self, left: GlyphId, right: GlyphId) -> i16 {
        let Ok(mut face) = ttf_parser::Face::parse(&self.data, self.index) else { return 0 };
        for &(axis, value) in &self.axes {
            face.set_variation(axis, value);
        }
        if let Some(gpos) = face.tables().gpos {
            let mut total = 0i16;
            for &index in &self.lookups {
                let Some(lookup) = gpos.lookups.get(index) else { continue };
                for subtable in lookup.subtables.into_iter::<PositioningSubtable<'_>>() {
                    let PositioningSubtable::Pair(pair) = subtable else { continue };
                    if let Some(units) = pair_adjustment(&face, &pair, left, right) {
                        total = total.saturating_add(units);
                        break;
                    }
                }
            }
            if !self.lookups.is_empty() {
                return total;
            }
        }
        face.tables()
            .kern
            .and_then(|kern| kern.subtables.into_iter().filter(|table| table.horizontal && !table.variable).find_map(|table| table.glyphs_kerning(left, right)))
            .unwrap_or(0)
    }
}

fn pair_adjustment(face: &ttf_parser::Face<'_>, pair: &PairAdjustment<'_>, left: GlyphId, right: GlyphId) -> Option<i16> {
    match pair {
        PairAdjustment::Format1 { coverage, sets } => {
            let index = coverage.get(left)?;
            sets.get(index)?.get(right).map(|(first, _)| x_advance(face, &first))
        }
        PairAdjustment::Format2 { coverage, classes, matrix } => {
            coverage.get(left)?;
            matrix.get((classes.0.get(left), classes.1.get(right))).map(|(first, _)| x_advance(face, &first))
        }
    }
}

fn x_advance(face: &ttf_parser::Face<'_>, value: &ValueRecord<'_>) -> i16 {
    let delta = match value.x_advance_device {
        Some(Device::Variation(at)) => face.tables().gdef.and_then(|gdef| gdef.glyph_variation_delta(at.outer_index, at.inner_index, face.variation_coordinates())),
        _ => None,
    };
    (f32::from(value.x_advance) + delta.unwrap_or(0.0)).round() as i16
}

#[cfg(test)]
mod tests {
    use crate::fonts::Font;
    use crate::text_metrics::measure_text;

    fn font(bytes: &[u8]) -> Font {
        let face = fontdue::Font::from_bytes(bytes, fontdue::FontSettings::default()).unwrap();
        super::remember(bytes, &face);
        Font::single(face)
    }

    #[test]
    fn a_proportional_font_draws_its_kerned_pairs_closer_together() {
        let inter = font(include_bytes!("../../../assets/fonts/InterVariable.ttf"));
        let px = 32.0;
        for pair in ["AV", "To", "Yo", "We"] {
            let apart: f32 = pair.chars().map(|ch| measure_text(&inter, &ch.to_string(), px)).sum();
            assert!(measure_text(&inter, pair, px) < apart - 0.5, "{pair} is not kerned");
        }
        assert!((measure_text(&inter, "nn", px) - measure_text(&inter, "n", px) * 2.0).abs() < 0.001);
    }

    #[test]
    fn a_monospace_font_keeps_every_character_on_its_cell() {
        let mono = font(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf"));
        let px = 32.0;
        assert!((measure_text(&mono, "AVATAR", px) - measure_text(&mono, "A", px) * 6.0).abs() < 0.001);
    }

    #[test]
    fn a_caret_lands_where_the_kerned_text_puts_each_character() {
        let inter = font(include_bytes!("../../../assets/fonts/InterVariable.ttf"));
        let px = 32.0;
        let text = "AVATAR";
        for (i, _) in text.char_indices().skip(1) {
            let x = measure_text(&inter, &text[..i], px) + 0.5;
            assert_eq!(crate::text_input::point_to_char(text, x, 1.0, &inter, px, None, &[]).start, i);
        }
    }

    #[test]
    fn a_long_word_wraps_into_lines_that_each_fit() {
        let inter = font(include_bytes!("../../../assets/fonts/InterVariable.ttf"));
        let (px, width) = (64.0, 80.0);
        let text = "AVAVAVAV";
        for line in crate::wrap::wrap_lines(text, &inter, px, Some(width), &[]) {
            assert!(measure_text(&inter, &text[line.clone()], px) <= width, "{:?} does not fit", &text[line]);
        }
    }

    #[test]
    fn a_kept_prefix_is_not_kerned_against_the_text_cut_after_it() {
        let inter = font(include_bytes!("../../../assets/fonts/InterVariable.ttf"));
        let px = 64.0;
        let text = "m_jaaaa";
        assert_eq!(crate::text_metrics::measure_marked(&inter, text, 0..2, px, &[]), measure_text(&inter, "m_", px));
    }

    #[test]
    fn a_position_inside_a_line_keeps_the_kerning_before_it() {
        let inter = font(include_bytes!("../../../assets/fonts/InterVariable.ttf"));
        let px = 64.0;
        let before_v = crate::text_metrics::measure_within(&inter, "AV", 0..1, 2, px, &[]);
        assert!(before_v < measure_text(&inter, "A", px) - 0.5);
    }

    #[test]
    fn wrapping_moves_a_word_down_only_when_it_does_not_fit_on_the_line() {
        let inter = font(include_bytes!("../../../assets/fonts/InterVariable.ttf"));
        let px = 32.0;
        let text = "AVATAR To Ty We Yo kerning, changing \"Away\" P. Tov";
        let width_of = |range: std::ops::Range<usize>| crate::text_metrics::measure_marked(&inter, text, range, px, &[]);
        for width in (120..900).step_by(7).map(|w| w as f32) {
            let lines = crate::wrap::wrap_lines(text, &inter, px, Some(width), &[]);
            for pair in lines.windows(2) {
                let (line, next) = (&pair[0], &pair[1]);
                let next_word = next.start + text[next.start..].find(' ').unwrap_or(text.len() - next.start);
                let kept = line.start + text[line.clone()].trim_end_matches(' ').len();
                assert!(width_of(line.start..kept) <= width, "{:?} overflows {width}", &text[line.clone()]);
                if text[line.clone()].ends_with(' ') && width_of(next.start..next_word) <= width {
                    assert!(width_of(line.start..next_word) > width, "{:?} could also fit {:?} at {width}", &text[line.clone()], &text[next.start..next_word]);
                }
            }
        }
    }
}
