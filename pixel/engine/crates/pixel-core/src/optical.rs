use std::sync::OnceLock;

use ttf_parser::{GlyphId, Tag};

const OPSZ: Tag = Tag::from_bytes(b"opsz");
const WGHT: Tag = Tag::from_bytes(b"wght");
const TRAK: Tag = Tag::from_bytes(b"trak");

const SIZES: [f32; 8] = [12.0, 14.0, 17.0, 20.0, 24.0, 28.0, 36.0, 48.0];

pub fn pixels_per_point(base_px: f32) -> f32 {
    (base_px / 14.0).round().clamp(1.0, 2.0)
}

struct Sized {
    font: fontdue::Font,
    face: ttf_parser::Face<'static>,
}

pub struct OpticalFace {
    data: &'static [u8],
    index: u32,
    weight: f32,
    opsz: Option<(f32, f32)>,
    sizes: [OnceLock<Option<Sized>>; SIZES.len()],
    tracking: Vec<(f32, f32)>,
    units_per_em: f32,
}

impl OpticalFace {
    pub fn new(data: &'static [u8], index: u32, weight: u16) -> Option<Self> {
        let face = ttf_parser::Face::parse(data, index).ok()?;
        let axes: Vec<_> = face.variation_axes().into_iter().collect();
        if axes.is_empty() || face.tables().glyf.is_none() {
            return None;
        }
        let opsz = axes.iter().find(|axis| axis.tag == OPSZ).map(|axis| (axis.min_value, axis.max_value));
        let weight = axes.iter().find(|axis| axis.tag == WGHT).map_or(f32::from(weight), |axis| f32::from(weight).clamp(axis.min_value, axis.max_value));
        Some(Self { data, index, weight, opsz, sizes: Default::default(), tracking: tracking(&face), units_per_em: f32::from(face.units_per_em()) })
    }

    pub fn body(&self) -> Option<&fontdue::Font> {
        self.at_points(17.0)
    }

    pub fn at_points(&self, size: f32) -> Option<&fontdue::Font> {
        self.sized(size).map(|sized| &sized.font)
    }

    fn sized(&self, size: f32) -> Option<&Sized> {
        let slot = if self.opsz.is_some() { nearest(size) } else { 0 };
        self.sizes[slot].get_or_init(|| self.build(SIZES[slot])).as_ref()
    }

    pub fn rasterize_shifted(&self, ch: char, px: f32, size: f32, shift: f32) -> Option<(fontdue::Metrics, Vec<u8>)> {
        let sized = self.sized(size)?;
        let advance_width = sized.font.metrics(ch, px).advance_width;
        let id = sized.face.glyph_index(ch)?;
        let drawn = crate::coverage::Outline::of(&sized.face, id, px, shift).and_then(|outline| outline.rasterize());
        let (metrics, pixels) = drawn.unwrap_or_default();
        Some((fontdue::Metrics { advance_width, ..metrics }, pixels))
    }

    pub fn tracking(&self, px: f32, size: f32) -> f32 {
        self.tracking_units(size) * px / self.units_per_em
    }

    fn tracking_units(&self, size: f32) -> f32 {
        match self.tracking.iter().position(|&(at, _)| at >= size) {
            None => self.tracking.last().map_or(0.0, |&(_, units)| units),
            Some(0) => self.tracking[0].1,
            Some(i) => {
                let ((a, ua), (b, ub)) = (self.tracking[i - 1], self.tracking[i]);
                ua + (ub - ua) * (size - a) / (b - a)
            }
        }
    }

    fn build(&self, size: f32) -> Option<Sized> {
        let mut face = ttf_parser::Face::parse(self.data, self.index).ok()?;
        let axes: Vec<(Tag, f32)> = std::iter::once((WGHT, self.weight)).chain(self.opsz.map(|(min, max)| (OPSZ, size.clamp(min, max)))).collect();
        for &(axis, value) in &axes {
            face.set_variation(axis, value);
        }
        let bytes = instance(&face)?;
        let font = fontdue::Font::from_bytes(bytes.as_slice(), fontdue::FontSettings::default()).ok()?;
        crate::kerning::remember_instance(self.data, self.index, axes, &font);
        Some(Sized { font, face })
    }
}

fn nearest(points: f32) -> usize {
    (0..SIZES.len()).min_by(|&a, &b| (SIZES[a] - points).abs().total_cmp(&(SIZES[b] - points).abs())).unwrap_or(0)
}

fn tracking(face: &ttf_parser::Face<'_>) -> Vec<(f32, f32)> {
    let Some(table) = face.raw_face().table(TRAK).and_then(ttf_parser::trak::Table::parse) else { return Vec::new() };
    let data = table.horizontal;
    let Some(normal) = data.tracks.into_iter().find(|track| track.value == 0.0) else { return Vec::new() };
    data.sizes.into_iter().zip(normal.values).map(|(size, units)| (size.0, f32::from(units))).collect()
}

struct Contours {
    points: Vec<(i16, i16, bool)>,
    ends: Vec<u16>,
    start: usize,
}

impl Contours {
    fn push(&mut self, x: f32, y: f32, on: bool) {
        self.points.push((x.round() as i16, y.round() as i16, on));
    }

    fn end(&mut self) {
        if self.points.len() > self.start + 1 && self.points[self.start] == *self.points.last().unwrap() {
            self.points.pop();
        }
        if self.points.len() > self.start {
            self.ends.push((self.points.len() - 1) as u16);
        }
        self.start = self.points.len();
    }
}

impl ttf_parser::OutlineBuilder for Contours {
    fn move_to(&mut self, x: f32, y: f32) {
        if self.points.len() > self.start {
            self.end();
        }
        self.push(x, y, true);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.push(x, y, true);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.push(x1, y1, false);
        self.push(x, y, true);
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let (px, py) = self.points.last().map_or((0.0, 0.0), |&(x, y, _)| (f32::from(x), f32::from(y)));
        self.push((3.0 * (x1 + x2) - px - x) / 4.0, (3.0 * (y1 + y2) - py - y) / 4.0, false);
        self.push(x, y, true);
    }
    fn close(&mut self) {
        self.end();
    }
}

fn glyph(face: &ttf_parser::Face<'_>, id: GlyphId, out: &mut Vec<u8>) -> i16 {
    let mut contours = Contours { points: Vec::new(), ends: Vec::new(), start: 0 };
    face.outline_glyph(id, &mut contours);
    contours.end();
    if contours.points.is_empty() {
        return 0;
    }
    let xs = contours.points.iter().map(|p| p.0);
    let ys = contours.points.iter().map(|p| p.1);
    let (x_min, x_max) = (xs.clone().min().unwrap(), xs.max().unwrap());
    let (y_min, y_max) = (ys.clone().min().unwrap(), ys.max().unwrap());
    for value in [contours.ends.len() as i16, x_min, y_min, x_max, y_max] {
        out.extend_from_slice(&value.to_be_bytes());
    }
    for end in &contours.ends {
        out.extend_from_slice(&end.to_be_bytes());
    }
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend(contours.points.iter().map(|p| u8::from(p.2)));
    for axis in [0, 1] {
        let mut last = 0i16;
        for p in &contours.points {
            let value = if axis == 0 { p.0 } else { p.1 };
            out.extend_from_slice(&value.wrapping_sub(last).to_be_bytes());
            last = value;
        }
    }
    while !out.len().is_multiple_of(4) {
        out.push(0);
    }
    x_min
}

fn instance(face: &ttf_parser::Face<'_>) -> Option<Vec<u8>> {
    let raw = face.raw_face();
    let count = face.number_of_glyphs();
    let (mut glyf, mut loca, mut hmtx) = (Vec::new(), Vec::new(), Vec::new());
    for id in 0..count {
        loca.extend_from_slice(&(glyf.len() as u32).to_be_bytes());
        let lsb = glyph(face, GlyphId(id), &mut glyf);
        hmtx.extend_from_slice(&face.glyph_hor_advance(GlyphId(id)).unwrap_or(0).to_be_bytes());
        hmtx.extend_from_slice(&lsb.to_be_bytes());
    }
    loca.extend_from_slice(&(glyf.len() as u32).to_be_bytes());

    let mut head = raw.table(Tag::from_bytes(b"head"))?.to_vec();
    head.get_mut(8..12)?.fill(0);
    head.get_mut(50..52)?.copy_from_slice(&1i16.to_be_bytes());
    let mut hhea = raw.table(Tag::from_bytes(b"hhea"))?.to_vec();
    hhea.get_mut(4..6)?.copy_from_slice(&face.ascender().to_be_bytes());
    hhea.get_mut(6..8)?.copy_from_slice(&face.descender().to_be_bytes());
    hhea.get_mut(8..10)?.copy_from_slice(&face.line_gap().to_be_bytes());
    hhea.get_mut(34..36)?.copy_from_slice(&count.to_be_bytes());

    let mut tables: Vec<([u8; 4], Vec<u8>)> = vec![(*b"glyf", glyf), (*b"head", head), (*b"hhea", hhea), (*b"hmtx", hmtx), (*b"loca", loca)];
    for tag in [b"cmap", b"maxp", b"name", b"post", b"OS/2", b"GSUB"] {
        if let Some(data) = raw.table(Tag::from_bytes(tag)) {
            tables.push((*tag, data.to_vec()));
        }
    }
    tables.sort_by_key(|(tag, _)| *tag);
    Some(sfnt(&tables))
}

fn sfnt(tables: &[([u8; 4], Vec<u8>)]) -> Vec<u8> {
    let count = tables.len() as u16;
    let power = 1u16 << (15 - count.leading_zeros());
    let mut out = Vec::new();
    out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    for value in [count, power * 16, power.trailing_zeros() as u16, count * 16 - power * 16] {
        out.extend_from_slice(&value.to_be_bytes());
    }
    let mut offset = 12 + 16 * tables.len();
    for (tag, data) in tables {
        out.extend_from_slice(tag);
        out.extend_from_slice(&checksum(data).to_be_bytes());
        out.extend_from_slice(&(offset as u32).to_be_bytes());
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        offset += data.len().next_multiple_of(4);
    }
    for (_, data) in tables {
        out.extend_from_slice(data);
        out.resize(out.len().next_multiple_of(4), 0);
    }
    out
}

fn checksum(data: &[u8]) -> u32 {
    data.chunks(4).fold(0u32, |sum, chunk| {
        let mut word = [0u8; 4];
        word[..chunk.len()].copy_from_slice(chunk);
        sum.wrapping_add(u32::from_be_bytes(word))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const INTER: &[u8] = include_bytes!("../../../assets/fonts/InterVariable.ttf");

    #[test]
    fn an_instance_keeps_every_glyph_and_follows_the_weight_axis() {
        let regular = OpticalFace::new(INTER, 0, 400).unwrap();
        let bold = OpticalFace::new(INTER, 0, 700).unwrap();
        let (regular, bold) = (regular.at_points(16.0).unwrap(), bold.at_points(16.0).unwrap());
        assert_eq!(regular.lookup_glyph_index('a'), bold.lookup_glyph_index('a'));
        let ink = |font: &fontdue::Font| font.rasterize('o', 32.0).1.iter().map(|&a| u32::from(a)).sum::<u32>();
        assert!(ink(bold) > ink(regular) * 11 / 10, "bold should carry more ink than regular");
        assert!(bold.metrics('o', 16.0).advance_width > regular.metrics('o', 16.0).advance_width);
    }

    #[test]
    fn kerning_follows_the_weight_and_optical_size() {
        let to = |weight: u16, size: f32| {
            let face = OpticalFace::new(INTER, 0, weight).unwrap();
            let font = face.at_points(size).unwrap();
            crate::kerning::kern(font, font.lookup_glyph_index('T'), font.lookup_glyph_index('o'), face.units_per_em)
        };
        assert_eq!(to(400, 14.0), -160.0);
        assert!((to(700, 48.0) + 251.0).abs() <= 2.0, "{}", to(700, 48.0));
    }

    #[test]
    fn tracking_interpolates_between_listed_sizes() {
        let face = OpticalFace { data: INTER, index: 0, weight: 400.0, opsz: None, sizes: Default::default(), tracking: vec![(10.0, 20.0), (20.0, -20.0)], units_per_em: 1000.0 };
        assert_eq!(face.tracking_units(15.0), 0.0);
        assert_eq!(face.tracking_units(5.0), 20.0);
        assert_eq!(face.tracking_units(40.0), -20.0);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_system_font_uses_its_text_design_at_body_sizes() {
        let Ok(bytes) = std::fs::read("/System/Library/Fonts/SFNS.ttf") else { return };
        let face = OpticalFace::new(Box::leak(bytes.into_boxed_slice()), 0, 400).unwrap();
        let width = |size: f32| "window between".chars().map(|ch| face.at_points(size).unwrap().metrics(ch, 100.0).advance_width).sum::<f32>();
        assert!(width(15.0) > width(48.0) * 1.03, "text sizes should set wider than display sizes");
        assert!(face.tracking_units(16.0) < 0.0);
        let ink = face.at_points(17.0).unwrap().rasterize('a', 32.0).1.iter().filter(|&&a| a > 0).count();
        assert!(ink > 50, "every glyph keeps its outline, even ones with many variation tuples");
        let stem = |shift: f32| {
            let (metrics, pixels) = face.rasterize_shifted('l', 28.0, 14.0, shift).unwrap();
            let row = &pixels[metrics.width * metrics.height / 2..][..metrics.width];
            (row.iter().filter(|&&a| a == 255).count(), row.iter().map(|&a| u32::from(a)).sum::<u32>())
        };
        let (solid, ink) = stem(0.0);
        for shift in [0.25, 0.5, 0.75] {
            let (shifted_solid, shifted_ink) = stem(shift);
            assert!(shifted_solid + 1 >= solid, "a stem drawn a fraction of a pixel over stays as solid ({shifted_solid} vs {solid} full pixels at {shift})");
            assert!(shifted_ink.abs_diff(ink) <= 255 / 4, "a stem keeps its ink when it moves ({shifted_ink} vs {ink})");
        }
    }
}
