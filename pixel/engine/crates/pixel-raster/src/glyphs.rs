use pixel_core::face::{FontFace, Metrics};
use pixel_core::system_fonts::face_for;
use skrifa::bitmap::{BitmapData, Origin};
use skrifa::instance::Size;
use skrifa::{GlyphId, MetadataProvider};

pub(crate) struct Glyph {
    pub(crate) metrics: Metrics,
    pub(crate) pixels: Vec<u8>,
    pub(crate) color: bool,
}

impl Glyph {
    pub(crate) fn mask((metrics, pixels): (Metrics, Vec<u8>)) -> Self {
        Self { metrics, pixels, color: false }
    }
}

pub(crate) fn rasterize(ch: char, px: f32, shift: f32) -> Option<Glyph> {
    let face = face_for(ch)?;
    Some(color_glyph(face, ch, px).unwrap_or_else(|| Glyph::mask(face.rasterize(ch, px, px, shift))))
}

fn color_glyph(face: &FontFace, ch: char, px: f32) -> Option<Glyph> {
    let image = face.font().bitmap_strikes().glyph_for_size(Size::new(px.ceil()), GlyphId::new(face.glyph_index(ch)))?;
    let BitmapData::Png(png) = image.data else { return None };
    if image.ppem_y == 0.0 {
        return None;
    }
    let decoded = image::load_from_memory_with_format(png, image::ImageFormat::Png)
        .ok()?
        .to_rgba8();
    let scale = px / image.ppem_y;
    let width = ((decoded.width() as f32 * scale).round() as u32).max(1);
    let height = ((decoded.height() as f32 * scale).round() as u32).max(1);
    let resized = image::imageops::resize(
        &decoded,
        width,
        height,
        image::imageops::FilterType::Triangle,
    );
    let mut pixels = resized.into_raw();
    for pixel in pixels.chunks_exact_mut(4) {
        let alpha = u32::from(pixel[3]);
        for channel in &mut pixel[..3] {
            *channel = ((u32::from(*channel) * alpha + 127) / 255) as u8;
        }
    }
    let bottom = match image.placement_origin {
        Origin::TopLeft => image.inner_bearing_y - decoded.height() as f32,
        Origin::BottomLeft => image.inner_bearing_y,
    };
    Some(Glyph {
        metrics: Metrics {
            xmin: (image.inner_bearing_x * scale).round() as i32,
            ymin: (bottom * scale).round() as i32,
            width: width as usize,
            height: height as usize,
            advance_width: face.advance(ch, px, px),
        },
        pixels,
        color: true,
    })
}


#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn finds_system_fonts_for_scripts_the_bundled_fonts_lack() {
        for ch in ['٩', 'ᗜ', 'و', 'ไ', '漢', '한', 'ಠ'] {
            let glyph = rasterize(ch, 24.0, 0.0).unwrap_or_else(|| panic!("no system font for {ch}"));
            assert!(
                !glyph.color && glyph.pixels.iter().any(|&a| a > 0),
                "{ch} rendered blank"
            );
        }
    }

    #[test]
    fn emoji_come_back_as_colour_bitmaps() {
        let glyph = rasterize('🙂', 24.0, 0.0).unwrap();
        assert!(glyph.color);
        assert_eq!(
            glyph.pixels.len(),
            glyph.metrics.width * glyph.metrics.height * 4
        );
        assert!(glyph.metrics.width >= 18 && glyph.metrics.width <= 32);
    }
}
