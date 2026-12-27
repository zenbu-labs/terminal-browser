use std::borrow::Cow;

use skrifa::charmap::MappingIndex;
use skrifa::instance::{Location, Size};
use skrifa::outline::DrawSettings;
use skrifa::raw::TableProvider;
use skrifa::{FontRef, GlyphId, MetadataProvider, Tag};

use crate::coverage::Outline;
use crate::kerning::Kerning;

const SIZE_AXIS: Tag = Tag::new(b"opsz");
const WEIGHT_AXIS: Tag = Tag::new(b"wght");

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Metrics {
    pub xmin: i32,
    pub ymin: i32,
    pub width: usize,
    pub height: usize,
    pub advance_width: f32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct LineMetrics {
    pub ascent: f32,
    pub descent: f32,
    pub line_gap: f32,
    pub new_line_size: f32,
}

pub struct FontFace {
    data: Cow<'static, [u8]>,
    index: u32,
    charmap: MappingIndex,
    units_per_em: f32,
    line: LineMetrics,
    cell: Option<f32>,
    location: Location,
    sizes: Option<Sizes>,
    spacing: Vec<(f32, f32)>,
    kerning: Kerning,
}

struct Sizes {
    weight: f32,
    min: f32,
    max: f32,
}

impl FontFace {
    pub fn parse(data: impl Into<Cow<'static, [u8]>>) -> Result<Self, String> {
        Self::parse_at(data, 0)
    }

    pub fn parse_at(data: impl Into<Cow<'static, [u8]>>, index: u32) -> Result<Self, String> {
        let data = data.into();
        let font = FontRef::from_index(&data, index).map_err(|error| error.to_string())?;
        let units_per_em = f32::from(font.head().map_err(|error| error.to_string())?.units_per_em());
        let mut face = Self { charmap: MappingIndex::new(&font), units_per_em, line: LineMetrics::default(), cell: None, location: Location::default(), sizes: None, spacing: Vec::new(), kerning: Kerning::of(&font), index, data };
        face.measure();
        Ok(face)
    }

    pub fn system(data: &'static [u8], weight: u16) -> Option<Self> {
        let mut face = Self::parse(data).ok()?;
        let font = FontRef::from_index(data, 0).ok()?;
        let axes = font.axes();
        let weight = f32::from(weight);
        axes.get_by_tag(WEIGHT_AXIS)?;
        face.location = axes.location([(WEIGHT_AXIS, weight)]);
        face.sizes = axes.get_by_tag(SIZE_AXIS).map(|axis| Sizes { weight, min: axis.min_value(), max: axis.max_value() });
        face.spacing = spacing(&font).unwrap_or_default();
        face.measure();
        Some(face)
    }

    fn measure(&mut self) {
        let font = self.font();
        let metrics = font.metrics(Size::unscaled(), &self.location);
        let advance = |ch| self.units(&font, &self.location, self.glyph_index(ch));
        let narrow = advance('i');
        let cell = (narrow > 0.0 && narrow == advance('M')).then_some(narrow);
        self.line = LineMetrics { ascent: metrics.ascent, descent: metrics.descent, line_gap: metrics.leading, new_line_size: metrics.ascent - metrics.descent + metrics.leading };
        self.cell = cell;
    }

    pub fn font(&self) -> FontRef<'_> {
        FontRef::from_index(&self.data, self.index).expect("the font was parsed before")
    }

    pub fn follows_size(&self) -> bool {
        self.sizes.is_some() || !self.spacing.is_empty()
    }

    pub fn glyph_index(&self, ch: char) -> u32 {
        self.charmap.charmap(&self.font()).map(ch).map_or(0, GlyphId::to_u32)
    }

    pub fn line_metrics(&self, px: f32) -> LineMetrics {
        let scale = px / self.units_per_em;
        LineMetrics { ascent: self.line.ascent * scale, descent: self.line.descent * scale, line_gap: self.line.line_gap * scale, new_line_size: self.line.new_line_size * scale }
    }

    pub fn cell_advance(&self, px: f32, points: f32) -> Option<f32> {
        self.cell.map(|units| (units + self.spacing_at(points)) * px / self.units_per_em)
    }

    pub fn advance(&self, ch: char, px: f32, points: f32) -> f32 {
        let units = self.units(&self.font(), &self.location_at(points), self.glyph_index(ch));
        (units + self.spacing_at(points)) * px / self.units_per_em
    }

    pub fn kern(&self, left: char, right: char, px: f32, points: f32) -> f32 {
        let (left, right) = (self.glyph_index(left), self.glyph_index(right));
        if left == 0 || right == 0 || self.kerning.is_empty() {
            return 0.0;
        }
        self.kerning.between(&self.font(), &self.location_at(points), GlyphId::new(left), GlyphId::new(right)) * px / self.units_per_em
    }

    pub fn rasterize(&self, ch: char, px: f32, points: f32, shift: f32) -> (Metrics, Vec<u8>) {
        let font = self.font();
        let id = GlyphId::new(self.glyph_index(ch));
        let location = self.location_at(points);
        let advance_width = (self.units(&font, &location, id.to_u32()) + self.spacing_at(points)) * px / self.units_per_em;
        let mut outline = Outline::new(px / self.units_per_em, shift);
        let drawn = font.outline_glyphs().get(id).is_some_and(|glyph| glyph.draw(DrawSettings::unhinted(Size::unscaled(), &*location), &mut outline).is_ok());
        let (metrics, pixels) = drawn.then(|| outline.rasterize()).flatten().unwrap_or_default();
        (Metrics { advance_width, ..metrics }, pixels)
    }

    fn units(&self, font: &FontRef<'_>, location: &Location, glyph: u32) -> f32 {
        font.glyph_metrics(Size::unscaled(), location).advance_width(GlyphId::new(glyph)).unwrap_or(0.0)
    }

    fn location_at(&self, points: f32) -> Cow<'_, Location> {
        match &self.sizes {
            Some(sizes) => Cow::Owned(self.font().axes().location([(WEIGHT_AXIS, sizes.weight), (SIZE_AXIS, points.clamp(sizes.min, sizes.max))])),
            None => Cow::Borrowed(&self.location),
        }
    }

    fn spacing_at(&self, points: f32) -> f32 {
        match self.spacing.iter().position(|&(at, _)| at >= points) {
            None => self.spacing.last().map_or(0.0, |&(_, units)| units),
            Some(0) => self.spacing[0].1,
            Some(i) => {
                let ((a, ua), (b, ub)) = (self.spacing[i - 1], self.spacing[i]);
                ua + (ub - ua) * (points - a) / (b - a)
            }
        }
    }
}

fn spacing(font: &FontRef<'_>) -> Option<Vec<(f32, f32)>> {
    let table = font.trak().ok()?;
    let data = table.offset_data();
    let horizontal = table.horiz()?.ok()?;
    let normal = horizontal.track_table().iter().find(|track| track.track().to_f64() == 0.0)?;
    let sizes = horizontal.size_table(data)?;
    let values = normal.per_size_values(data, horizontal.n_sizes())?;
    Some(sizes.iter().zip(values).map(|(size, units)| (size.get().to_f64() as f32, f32::from(units.get()))).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const INTER: &[u8] = include_bytes!("../../../assets/fonts/InterVariable.ttf");
    const MONO: &[u8] = include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf");

    fn ink(face: &FontFace, ch: char, px: f32, points: f32) -> f32 {
        face.rasterize(ch, px, points, 0.0).1.iter().map(|&a| f32::from(a) / 255.0).sum()
    }

    #[test]
    fn a_weight_changes_the_letters_and_their_widths() {
        let regular = FontFace::system(INTER, 400).unwrap();
        let bold = FontFace::system(INTER, 700).unwrap();
        assert_eq!(regular.glyph_index('a'), bold.glyph_index('a'));
        assert!(ink(&bold, 'o', 32.0, 16.0) > ink(&regular, 'o', 32.0, 16.0) * 1.1);
        assert!(bold.advance('o', 16.0, 16.0) > regular.advance('o', 16.0, 16.0));
    }

    #[test]
    fn every_point_size_gets_its_own_design() {
        let face = FontFace::system(INTER, 400).unwrap();
        let width = |points: f32| "window between".chars().map(|ch| face.advance(ch, 100.0, points)).sum::<f32>();
        assert!(width(14.0) > width(18.0) && width(18.0) > width(19.0) && width(19.0) > width(32.0));
        assert_eq!(width(32.0), width(48.0));
    }

    #[test]
    fn kerning_follows_the_weight_and_optical_size() {
        let to = |weight: u16, points: f32| {
            let face = FontFace::system(INTER, weight).unwrap();
            face.kern('T', 'o', face.units_per_em, points)
        };
        assert_eq!(to(400, 14.0), -160.0);
        assert!((to(700, 32.0) + 251.0).abs() <= 2.0, "{}", to(700, 32.0));
    }

    #[test]
    fn spacing_interpolates_between_listed_sizes() {
        let mut face = FontFace::parse(INTER).unwrap();
        face.spacing = vec![(10.0, 20.0), (20.0, -20.0)];
        assert_eq!(face.spacing_at(15.0), 0.0);
        assert_eq!(face.spacing_at(5.0), 20.0);
        assert_eq!(face.spacing_at(40.0), -20.0);
    }

    #[test]
    fn shifting_a_letter_moves_its_ink_without_losing_any() {
        let face = FontFace::parse(MONO).unwrap();
        let center = |shift: f32| {
            let (metrics, pixels) = face.rasterize('l', 32.0, 16.0, shift);
            let total: f32 = pixels.iter().map(|&a| f32::from(a)).sum();
            let moment: f32 = pixels.iter().enumerate().map(|(i, &a)| f32::from(a) * ((i % metrics.width) as f32 + 0.5 + metrics.xmin as f32)).sum();
            (total / 255.0, moment / total)
        };
        let ((still, at), (moved, to)) = (center(0.0), center(0.5));
        assert!((still - moved).abs() < still * 0.01, "{still} {moved}");
        assert!((to - at - 0.5).abs() < 0.02, "{at} {to}");
    }

    #[test]
    fn a_monospace_font_reports_its_cell() {
        let mono = FontFace::parse(MONO).unwrap();
        assert_eq!(mono.cell_advance(20.0, 20.0), Some(mono.advance('W', 20.0, 20.0)));
        assert_eq!(FontFace::parse(INTER).unwrap().cell_advance(20.0, 20.0), None);
    }

    #[test]
    fn bytes_that_are_not_a_font_are_an_error() {
        assert!(FontFace::parse(b"not a font".as_slice()).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_system_font_uses_its_text_design_at_body_sizes() {
        let Ok(bytes) = std::fs::read("/System/Library/Fonts/SFNS.ttf") else { return };
        let face = FontFace::system(Box::leak(bytes.into_boxed_slice()), 400).unwrap();
        let width = |points: f32| "window between".chars().map(|ch| face.units(&face.font(), &face.location_at(points), face.glyph_index(ch))).sum::<f32>();
        assert!(width(15.0) > width(48.0) * 1.03);
        assert!(face.spacing_at(14.0) < 0.0 && face.spacing_at(9.0) > 0.0);
        assert!(ink(&face, 'a', 32.0, 17.0) > 0.0);
    }
}
