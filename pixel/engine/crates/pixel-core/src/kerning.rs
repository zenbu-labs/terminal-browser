use skrifa::instance::Location;
use skrifa::raw::TableProvider;
use skrifa::raw::tables::gpos::{PairPos, PositionSubtables, ValueRecord};
use skrifa::raw::tables::kern::SubtableKind;
use skrifa::raw::tables::layout::DeviceOrVariationIndex;
use skrifa::raw::tables::variations::DeltaSetIndex;
use skrifa::{FontRef, GlyphId, Tag};

const KERN: Tag = Tag::new(b"kern");

pub enum Kerning {
    None,
    Lookups(Vec<u16>),
    Table,
}

impl Kerning {
    pub fn of(font: &FontRef<'_>) -> Self {
        let mut lookups = lookups(font).unwrap_or_default();
        lookups.sort_unstable();
        lookups.dedup();
        match lookups.is_empty() {
            false => Self::Lookups(lookups),
            true if font.kern().is_ok() => Self::Table,
            true => Self::None,
        }
    }

    pub fn is_empty(&self) -> bool {
        matches!(self, Self::None)
    }

    pub fn between(&self, font: &FontRef<'_>, location: &Location, left: GlyphId, right: GlyphId) -> f32 {
        match self {
            Self::None => 0.0,
            Self::Lookups(lookups) => lookups.iter().filter_map(|&index| lookup(font, location, index, left, right)).sum(),
            Self::Table => table(font, left, right).unwrap_or(0) as f32,
        }
    }
}

fn lookups(font: &FontRef<'_>) -> Option<Vec<u16>> {
    let features = font.gpos().ok()?.feature_list().ok()?;
    let kern = features.feature_records().iter().filter(|record| record.feature_tag() == KERN);
    Some(kern.filter_map(|record| record.feature(features.offset_data()).ok()).flat_map(|feature| feature.lookup_list_indices().iter().map(|index| index.get())).collect())
}

fn lookup(font: &FontRef<'_>, location: &Location, index: u16, left: GlyphId, right: GlyphId) -> Option<f32> {
    let lookup = font.gpos().ok()?.lookup_list().ok()?.lookups().get(usize::from(index)).ok()?;
    let PositionSubtables::Pair(pairs) = lookup.subtables().ok()? else { return None };
    pairs.iter().flatten().find_map(|pair| adjustment(font, location, &pair, left, right))
}

fn adjustment(font: &FontRef<'_>, location: &Location, pair: &PairPos<'_>, left: GlyphId, right: GlyphId) -> Option<f32> {
    match pair {
        PairPos::Format1(pair) => {
            let index = pair.coverage().ok()?.get(left)?;
            let set = pair.pair_sets().get(index as usize).ok()?;
            let record = set.find_pair_value_record(right.try_into().ok()?)?;
            Some(x_advance(font, location, record.value_record1()))
        }
        PairPos::Format2(pair) => {
            pair.coverage().ok()?.get(left)?;
            let (first, second) = (pair.class_def1().ok()?.get(left), pair.class_def2().ok()?.get(right));
            let [first, _] = pair.class_value_records().get(first.try_into().ok()?, second.try_into().ok()?)?;
            Some(x_advance(font, location, &first))
        }
        _ => None,
    }
}

fn x_advance(font: &FontRef<'_>, location: &Location, value: &ValueRecord<'_>) -> f32 {
    let delta = || {
        let Ok(DeviceOrVariationIndex::VariationIndex(at)) = value.x_advance_device()? else { return None };
        let store = font.gdef().ok()?.item_var_store()?.ok()?;
        store.compute_delta(DeltaSetIndex { outer: at.delta_set_outer_index(), inner: at.delta_set_inner_index() }, location.coords())
    };
    f32::from(value.x_advance().unwrap_or(0)) + delta().map_or(0.0, |delta| delta.to_f64() as f32)
}

fn table(font: &FontRef<'_>, left: GlyphId, right: GlyphId) -> Option<i32> {
    font.kern().ok()?.subtables().flatten().filter(|table| table.is_horizontal() && !table.is_variable()).find_map(|table| match table.kind().ok()? {
        SubtableKind::Format0(pairs) => pairs.kerning(left, right),
        SubtableKind::Format2(classes) => classes.kerning(left, right),
        SubtableKind::Format3(classes) => classes.kerning(left, right),
        SubtableKind::Format1(_) => None,
    })
}

#[cfg(test)]
mod tests {
    use crate::fonts::Font;
    use crate::text_metrics::measure_text;

    fn font(bytes: &'static [u8]) -> Font {
        Font::single(crate::face::FontFace::parse(bytes).unwrap())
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
