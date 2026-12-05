use std::sync::atomic::{AtomicU64, Ordering};

use pixel_core::Color;
use pixel_core::fonts::Font;
use pixel_core::scene::{Item, Shift};
use pixel_core::surfaces::Rect;

use crate::canvas::Canvas;

static FRAMES: AtomicU64 = AtomicU64::new(0);

pub(crate) fn enabled() -> bool {
    pixel_core::verify::enabled()
}

// Paints the whole scene again from nothing and compares it with what drawing only the damage produced.
#[allow(clippy::too_many_arguments)]
pub(crate) fn check(view: usize, drawn: &Canvas, root: &Item, fonts: &[Font], host_surfaces: bool, clear: Color, damage: &[Rect], shift: Option<&Shift>) {
    let Some(settings) = pixel_core::verify::settings() else { return };
    let frame = FRAMES.fetch_add(1, Ordering::Relaxed);
    let mut fresh = Canvas::new(drawn.width, drawn.height);
    crate::draw::paint_scene(&mut fresh, root, fonts, host_surfaces, &[Rect::sized(drawn.width, drawn.height)], Some(clear), None);
    let mut wrong = 0u64;
    let mut bounds = Rect::default();
    for (i, (a, b)) in drawn.pixels.chunks_exact(4).zip(fresh.pixels.chunks_exact(4)).enumerate() {
        if a != b {
            wrong += 1;
            let (x, y) = (i as u32 % drawn.width, i as u32 / drawn.width);
            bounds = bounds.union(Rect { x, y, w: 1, h: 1 });
        }
    }
    let damaged: u64 = damage.iter().map(|r| r.area()).sum();
    let moved = shift.map_or(String::new(), |s| format!(" shift {} of {}px, painted {:?}", s.dy, s.rect.area(), damage));
    if wrong == 0 {
        pixel_core::verify::report(&format!("frame {frame} view {view} ok damage {damaged}px in {}{moved}", damage.len()), true);
        return;
    }
    pixel_core::verify::report(
        &format!("frame {frame} view {view} MISMATCH {wrong}px within {},{} {}x{} damage {:?}{moved}", bounds.x, bounds.y, bounds.w, bounds.h, damage),
        false,
    );
    if let Some(dir) = &settings.pictures {
        save(dir, frame, drawn, &fresh);
    }
}

fn save(dir: &std::path::Path, frame: u64, drawn: &Canvas, fresh: &Canvas) {
    let _ = std::fs::create_dir_all(dir);
    let diff: Vec<u8> = drawn
        .pixels
        .chunks_exact(4)
        .zip(fresh.pixels.chunks_exact(4))
        .flat_map(|(a, b)| if a == b { [a[0] / 4, a[1] / 4, a[2] / 4, 255] } else { [255, 0, 255, 255] })
        .collect();
    for (name, pixels) in [("drawn", &drawn.pixels), ("fresh", &fresh.pixels), ("diff", &diff)] {
        let _ = image::save_buffer(dir.join(format!("frame-{frame}-{name}.png")), pixels, drawn.width, drawn.height, image::ColorType::Rgba8);
    }
}

// What the terminal shows, layer by layer in stack order: the canvas in the layer's area with the content under its
// overlays put back, then its overlay images. Overlay edges go through straight alpha, so a level or two of rounding is allowed.
pub(crate) fn check_layers(view: usize, drawn: &Canvas, layers: &[crate::ScrollLayer], root: &Item, fonts: &[Font], host_surfaces: bool, clear: Color) {
    if layers.is_empty() {
        return;
    }
    let mut shown = drawn.pixels.clone();
    let stride = drawn.width as usize * 4;
    for layer in layers {
        let area = layer.area;
        for y in area.y as usize..(area.y + area.h) as usize {
            let at = y * stride + area.x as usize * 4;
            shown[at..at + area.w as usize * 4].copy_from_slice(&drawn.pixels[at..at + area.w as usize * 4]);
        }
        for under in &layer.under {
            let rect = under.rect;
            let row = rect.w as usize * 4;
            for y in 0..rect.h as usize {
                let at = (rect.y as usize + y) * stride + rect.x as usize * 4;
                shown[at..at + row].copy_from_slice(&under.rgba[y * row..(y + 1) * row]);
            }
        }
        for overlay in layer.overlays.iter().filter(|o| !o.above).chain(layer.overlays.iter().filter(|o| o.above)) {
            let rect = overlay.pixels.rect;
            for y in 0..rect.h {
                for x in 0..rect.w {
                    let from = ((y * rect.w + x) * 4) as usize;
                    let at = (rect.y + y) as usize * stride + (rect.x + x) as usize * 4;
                    let src = &overlay.pixels.rgba[from..from + 4];
                    let a = u32::from(src[3]);
                    for c in 0..4 {
                        let s = if c == 3 { 255 } else { u32::from(src[c]) };
                        shown[at + c] = ((s * a + u32::from(shown[at + c]) * (255 - a) + 127) / 255) as u8;
                    }
                }
            }
        }
    }
    let mut fresh = Canvas::new(drawn.width, drawn.height);
    crate::draw::paint_scene(&mut fresh, root, fonts, host_surfaces, &[Rect::sized(drawn.width, drawn.height)], Some(clear), None);
    let (mut wrong, mut bounds) = (0u64, Rect::default());
    for (i, (a, b)) in shown.chunks_exact(4).zip(fresh.pixels.chunks_exact(4)).enumerate() {
        if a.iter().zip(b).any(|(p, q)| p.abs_diff(*q) > 2) {
            wrong += 1;
            bounds = bounds.union(Rect { x: i as u32 % drawn.width, y: i as u32 / drawn.width, w: 1, h: 1 });
        }
    }
    if wrong > 0 {
        pixel_core::verify::report(&format!("view {view} layers MISMATCH shown with their overlays {wrong}px within {},{} {}x{}", bounds.x, bounds.y, bounds.w, bounds.h), false);
    }
}
