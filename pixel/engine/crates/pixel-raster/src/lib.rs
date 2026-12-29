mod canvas;
mod draw;
mod effects;
mod glyphs;
mod layer;
mod opaque;
mod shader;
#[cfg(test)]
mod tree_tests;
mod verify;

use pixel_core::Color;
use pixel_core::fonts::Font;
use pixel_core::scene::{Damage, Divider, Frame, Item};
use pixel_core::surfaces::{OpaqueArea, Rect, SurfaceCover, SurfaceLayout, SurfacePlacement};

pub use canvas::{Canvas, Moved, Overlay, Pixels, PixelFrame, ScrollLayer};
pub use layer::{LayerCanvases, Unchanged, render_layer, scroll_layers};
pub use opaque::{Opaque, opaque_areas, surface_covers};

const IDLE_LAYER_CANVASES_KEPT_FOR: std::time::Duration = std::time::Duration::from_secs(3);
const DIVIDER_BG: Color = [32, 33, 38, 255];
const DIVIDER_BG_ACTIVE: Color = [58, 96, 168, 255];
const DIVIDER_GRIP: Color = [118, 122, 132, 255];

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RasterOptions {
    pub scroll_layer: bool,
    pub direct: bool,
    pub host_surfaces: bool,
}

#[derive(Default)]
struct ViewPixels {
    canvas: Canvas,
    opaque: Vec<OpaqueArea>,
    ui_over_surfaces: Vec<Rect>,
    layers: Vec<ScrollLayer>,
    layer_canvases: Option<LayerCanvases>,
    drawn_from: Option<std::sync::Arc<Item>>,
    rendered_for: Vec<layer::ReuseKey>,
    shaders: shader::Shaders,
}

struct Painted {
    view: usize,
    parts: Vec<Rect>,
}

#[derive(Default)]
pub struct Raster {
    views: Vec<ViewPixels>,
    window: (u32, u32),
    frame: Canvas,
    changed: Vec<Rect>,
    direct: Option<usize>,
    opaque: Vec<OpaqueArea>,
    ui_over_surfaces: Vec<Rect>,
    layers_of: Option<usize>,
    surface_layout: Option<SurfaceLayout>,
    last_divider: Option<(u32, bool)>,
    overlaid: bool,
    serial: u64,
    layers_painted_at: Option<std::time::Instant>,
}

impl Raster {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn render(&mut self, frame: &Frame<'_>, options: RasterOptions) -> PixelFrame<'_> {
        let mut painted = Vec::new();
        self.release_idle_layer_canvases();
        self.serial += 1;
        let whole_frame = !frame.overlay.is_empty() || self.overlaid || frame.relayout;
        let shown_alone = self.shown_alone(frame, whole_frame, options.direct);
        for view in frame.views {
            if self.views.len() <= view.view {
                self.views.resize_with(view.view + 1, ViewPixels::default);
            }
            let (parts, whole) = match view.damage {
                Damage::None => continue,
                Damage::Whole => (vec![Rect::sized(view.size.0, view.size.1)], true),
                Damage::Parts(parts) => (parts.to_vec(), false),
            };
            pixel_core::profiler::set_view(view.view as u32);
            let pixels = &mut self.views[view.view];
            let resized = (pixels.canvas.width, pixels.canvas.height) != view.size;
            if resized {
                pixels.canvas = Canvas::new(view.size.0, view.size.1);
            }
            let (mut parts, whole) = if resized { (vec![Rect::sized(view.size.0, view.size.1)], true) } else { (parts, whole) };
            let effects = pixels.shaders.prepare(&shader::Pass { root: &view.scene.root, fonts: frame.fonts, host_surfaces: options.host_surfaces, size: view.size, clear: view.clear, changed: (!whole).then_some(&parts[..]) });
            let shift = view.shift.filter(|_| !whole);
            if !whole {
                let moved = shift.map_or(0, |s| s.dy);
                parts.extend(effects.iter().flat_map(|r| [*r, Rect { y: (i64::from(r.y) + moved as i64).max(0) as u32, ..*r }]).map(|r| r.clamped(view.size.0, view.size.1)).filter(|r| !r.is_empty()));
                drop_covered(&mut parts);
            }
            if let Some(shift) = shift {
                pixel_core::profiler::span("paint.shift", || pixels.canvas.shift_rows(shift.rect, shift.dy));
                parts.extend(shift.over.iter().copied());
            }
            let root = &view.scene.root;
            if !whole {
                parts = effects::widen_to_backdrops(root, parts, view.size);
            }
            pixel_core::profiler::count("paint.px", || parts.iter().map(|p| p.area()).sum());
            draw::paint_scene(&mut pixels.canvas, root, frame.fonts, options.host_surfaces, &parts, Some(view.clear), None, Some(&pixels.shaders));
            if verify::enabled() {
                verify::check(view.view, &pixels.canvas, root, frame.fonts, options.host_surfaces, view.clear, &parts, shift, &pixels.shaders);
            }
            let changed: Vec<Rect> = parts.iter().copied().chain(shift.map(|s| s.rect)).collect();
            let opaque = opaque_areas(root);
            pixels.opaque = opaque.areas;
            pixels.ui_over_surfaces = opaque.ui_over_surfaces;
            let presented = shown_alone == Some(view.view);
            let plans = if options.scroll_layer && presented { scroll_layers(root) } else { Vec::new() };
            let rendered_for = std::mem::take(&mut pixels.rendered_for);
            let drawn_from = pixels.drawn_from.take();
            let mut previous: Vec<Option<ScrollLayer>> = std::mem::take(&mut pixels.layers).into_iter().map(Some).collect();
            let serial = self.serial;
            let mut painted_layers = false;
            pixels.layers = plans
                .iter()
                .map(|plan| {
                    let key = plan.reuse_key(view.clear);
                    let at = rendered_for.iter().position(|was| *was == key);
                    let same = drawn_from.as_ref().zip(at).and_then(|(before, at)| {
                        previous.get_mut(at)?.take_if(|layer| layer.area == plan.area && plan.drawn_the_same(before, root))
                    });
                    let mut layer = match same {
                        Some(mut layer) => {
                            pixel_core::profiler::count("paint.layer.reused", || 1);
                            layer.unchanged = true;
                            layer
                        }
                        None => {
                            let kept = at.filter(|_| !whole).and_then(|at| previous.get_mut(at)?.take());
                            painted_layers = true;
                            pixel_core::profiler::span("paint.layer", || {
                                let canvases = pixels.layer_canvases.get_or_insert_with(|| LayerCanvases::new(view.size.0, view.size.1));
                                if canvases.size() != view.size {
                                    *canvases = LayerCanvases::new(view.size.0, view.size.1);
                                }
                                let unchanged = Unchanged { previous: kept.as_ref(), damage: &changed, overlay_damage: &parts };
                                render_layer(root, plan, canvases, frame.fonts, options.host_surfaces, view.clear, unchanged)
                            })
                        }
                    };
                    layer.serial = serial;
                    let area = layer.area;
                    layer.moved = shift.filter(|s| intersect(s.rect, area) == area).map(|s| Moved {
                        dy: s.dy,
                        changed: parts.iter().copied().chain(layer.under.iter().map(|u| u.rect)).chain(entered(s.rect, area, s.dy)).map(|p| intersect(p, area)).filter(|p| !p.is_empty()).collect(),
                    });
                    layer
                })
                .collect();
            if verify::enabled() {
                verify::check_layers(view.view, &pixels.canvas, &pixels.layers, root, frame.fonts, options.host_surfaces, view.clear);
            }
            if painted_layers {
                self.layers_painted_at = Some(std::time::Instant::now());
            }
            pixels.rendered_for = plans.iter().map(|plan| plan.reuse_key(view.clear)).collect();
            pixels.drawn_from = (!plans.is_empty()).then(|| root.clone());
            painted.push(Painted { view: view.view, parts: changed });
        }
        pixel_core::profiler::set_view(0);
        let overlays = !frame.overlay.is_empty();
        pixel_core::profiler::span("compose", || {
            let overlaid = std::mem::replace(&mut self.overlaid, overlays);
            self.compose(frame, &painted, overlays || overlaid || frame.relayout, options.direct);
            debug_assert_eq!(self.direct.is_some(), shown_alone.is_some());
            if overlays {
                let mut painter = draw::Painter { canvas: &mut self.frame, fonts: frame.fonts, host_surfaces: options.host_surfaces, occluders: Vec::new(), only: None, shaders: None, halt: None, halted: false };
                for op in frame.overlay {
                    painter.op(op);
                }
            }
        });
        if options.host_surfaces || options.scroll_layer {
            self.place_surfaces(frame);
        }
        self.last()
    }

    pub fn last(&self) -> PixelFrame<'_> {
        PixelFrame {
            canvas: self.direct.map_or(&self.frame, |view| &self.views[view].canvas),
            premultiplied: self.direct.is_some(),
            changed: &self.changed,
            opaque: &self.opaque,
            ui_over_surfaces: &self.ui_over_surfaces,
            layers: self.layers_of.map_or(&[], |view| &self.views[view].layers),
            surfaces: self.surface_layout.as_ref(),
        }
    }

    pub fn layer_canvases_release_at(&self) -> Option<std::time::Instant> {
        let held = self.views.iter().any(|view| view.layer_canvases.is_some());
        self.layers_painted_at.filter(|_| held).map(|at| at + IDLE_LAYER_CANVASES_KEPT_FOR)
    }

    pub fn release_idle_layer_canvases(&mut self) {
        if self.layer_canvases_release_at().is_some_and(|at| std::time::Instant::now() >= at) {
            for view in &mut self.views {
                view.layer_canvases = None;
            }
        }
    }

    pub fn warm_glyphs(fonts: &[Font], until: std::time::Instant) {
        if canvas::glyphs_to_warm() {
            canvas::warm_glyphs(fonts, until);
        }
    }

    fn shown_alone(&self, frame: &Frame<'_>, whole_frame: bool, direct: bool) -> Option<usize> {
        let resized = self.window != frame.window;
        match frame.views {
            [only] if only.origin_x == 0 && only.size == frame.window && !resized && !whole_frame && direct => Some(only.view),
            _ => None,
        }
    }

    fn compose(&mut self, frame: &Frame<'_>, painted: &[Painted], whole_frame: bool, direct: bool) {
        let window = frame.window;
        let resized = self.window != window;
        self.window = window;
        let mut everything = resized || whole_frame;
        let alone = match frame.views {
            [only] => only.origin_x == 0 && only.size == window && !everything && direct,
            _ => false,
        };
        self.direct = alone.then(|| frame.views[0].view);
        if alone {
            self.frame = Canvas::default();
        } else if (self.frame.width, self.frame.height) != window {
            self.frame = Canvas::new(window.0, window.1);
            everything = true;
        }
        self.changed.clear();
        let mut divider = None;
        if !alone {
            for view in frame.views {
                let size = view.size;
                let origin = view.origin_x;
                let straighten = view.clear[3] < 255 || effects::has_blend(&view.scene.root);
                let Some(pixels) = self.views.get(view.view) else { continue };
                if everything {
                    blit(&mut self.frame, &pixels.canvas, origin, Rect::sized(size.0, size.1), straighten);
                    continue;
                }
                let Some(p) = painted.iter().find(|p| p.view == view.view) else {
                    continue;
                };
                pixel_core::profiler::count("compose.px", || p.parts.iter().map(|r| r.area()).sum());
                for part in &p.parts {
                    blit(&mut self.frame, &pixels.canvas, origin, *part, straighten);
                }
            }
            divider = frame.divider.and_then(|d| self.draw_divider(d));
        }
        if frame.divider.is_none() {
            self.last_divider = None;
        }
        self.collect_opaque(frame);
        let (width, height) = window;
        if everything {
            self.changed.push(Rect::sized(width, height));
            return;
        }
        for p in painted {
            let origin = frame.views.iter().find(|v| v.view == p.view).map_or(0, |v| v.origin_x);
            let moved = |part: &Rect| Rect { x: part.x + origin, ..*part }.clamped(width, height);
            self.changed.extend(p.parts.iter().map(moved).filter(|r| !r.is_empty()));
        }
        self.changed.extend(divider);
    }

    fn collect_opaque(&mut self, frame: &Frame<'_>) {
        self.opaque.clear();
        self.ui_over_surfaces.clear();
        self.layers_of = match frame.views {
            [only] if self.direct == Some(only.view) && only.view < self.views.len() => Some(only.view),
            _ => None,
        };
        for view in frame.views {
            let Some(pixels) = self.views.get(view.view) else { continue };
            let origin = view.origin_x;
            for area in &pixels.opaque {
                let moved = Rect { x: area.rect.x + origin, ..area.rect }.clamped(self.window.0, self.window.1);
                if !moved.is_empty() {
                    self.opaque.push(OpaqueArea { surface: area.surface, rect: moved });
                }
            }
            for rect in &pixels.ui_over_surfaces {
                let moved = Rect { x: rect.x + origin, ..*rect }.clamped(self.window.0, self.window.1);
                if !moved.is_empty() {
                    self.ui_over_surfaces.push(moved);
                }
            }
        }
    }

    fn draw_divider(&mut self, divider: Divider) -> Option<Rect> {
        let Divider { x: dx, width, engaged } = divider;
        let bg = if engaged { DIVIDER_BG_ACTIVE } else { DIVIDER_BG };
        let height = self.frame.height;
        self.frame.fill_rect(dx, 0, width, height, bg);
        let cx = dx as f32 + width as f32 / 2.0;
        let cy = height as f32 / 2.0;
        for i in -1..=1i32 {
            self.frame.fill_rounded_rect(cx - 1.0, cy + (i as f32) * 7.0 - 1.0, 2.0, 2.0, [1.0; 4], DIVIDER_GRIP);
        }
        let changed = self.last_divider != Some((dx, engaged));
        self.last_divider = Some((dx, engaged));
        changed.then_some(Rect { x: dx, y: 0, w: width, h: height })
    }

    fn place_surfaces(&mut self, frame: &Frame<'_>) {
        let rect = |r: pixel_core::PxRect, origin: f32| [r.x + origin, r.y, r.w, r.h];
        let mut layout = SurfaceLayout::default();
        for view in frame.views {
            let origin = view.origin_x as f32;
            let mut found = Vec::new();
            surface_items(&view.scene.root, None, &mut found);
            if found.is_empty() {
                continue;
            }
            layout.placements.extend(found.iter().map(|(surface, abs, visible)| SurfacePlacement {
                surface: *surface,
                rect: rect(*abs, origin),
                visible: rect(*visible, origin),
                size: pixel_core::surfaces::with(*surface, |s| (s.width, s.height)).unwrap_or_default(),
                scroll_tree: pixel_core::surfaces::with(*surface, |s| s.scroll_tree.clone()).flatten(),
            }));
            layout.covers.extend(surface_covers(&view.scene.root).into_iter().map(|(surface, r, opaque)| SurfaceCover { surface, rect: rect(r, origin), opaque }));
        }
        self.surface_layout = Some(layout);
    }
}

fn surface_items(item: &Item, clip: Option<pixel_core::PxRect>, out: &mut Vec<(u32, pixel_core::PxRect, pixel_core::PxRect)>) {
    if let Some(surface) = item.surface {
        out.push((surface, item.bounds, clip.map_or(item.bounds, |c| item.bounds.intersect(c))));
    }
    let inner = if item.clips { Some(clip.map_or(item.bounds, |c| c.intersect(item.bounds))) } else { clip };
    for child in &item.children {
        surface_items(child, inner, out);
    }
}

fn entered(moved: Rect, area: Rect, dy: i32) -> Option<Rect> {
    let rows = dy.unsigned_abs().min(area.h);
    if moved == area || rows == 0 {
        return None;
    }
    let y = if dy > 0 { area.y } else { area.y + area.h - rows };
    Some(Rect { y, h: rows, ..area })
}

fn intersect(a: Rect, b: Rect) -> Rect {
    let x = a.x.max(b.x);
    let y = a.y.max(b.y);
    let right = (a.x + a.w).min(b.x + b.w);
    let bottom = (a.y + a.h).min(b.y + b.h);
    if right <= x || bottom <= y { Rect::default() } else { Rect { x, y, w: right - x, h: bottom - y } }
}

fn blit(dst: &mut Canvas, src: &Canvas, origin_x: u32, region: Rect, straighten: bool) {
    let region = region.clamped(src.width, src.height);
    let dst_x = origin_x + region.x;
    if region.is_empty() || dst_x >= dst.width || region.y >= dst.height {
        return;
    }
    let cols = (region.w.min(dst.width - dst_x)) as usize * 4;
    let rows = region.h.min(dst.height - region.y) as usize;
    let src_stride = src.width as usize * 4;
    let dst_stride = dst.width as usize * 4;
    let src_col = region.x as usize * 4;
    let dst_col = dst_x as usize * 4;
    let y0 = region.y as usize;
    let dst_rows = &mut dst.pixels[y0 * dst_stride..(y0 + rows) * dst_stride];
    pixel_core::parallel::row_bands(
        dst_rows,
        dst_stride,
        rows,
        cols / 4,
        1 << 20,
        |band, first, count| {
            for r in 0..count {
                let src_start = (y0 + first + r) * src_stride + src_col;
                let dst_start = r * dst_stride + dst_col;
                let row = &mut band[dst_start..dst_start + cols];
                row.copy_from_slice(&src.pixels[src_start..src_start + cols]);
                if straighten {
                    for px in row.chunks_exact_mut(4) {
                        let a = px[3];
                        if a != 0 && a != 255 {
                            for c in &mut px[..3] {
                                *c = ((u32::from(*c) * 255 + u32::from(a) / 2) / u32::from(a)).min(255) as u8;
                            }
                        }
                    }
                }
            }
        },
        |(), ()| (),
    );
}

fn drop_covered(parts: &mut Vec<Rect>) {
    let covers = |a: Rect, b: Rect| a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
    let mut i = 0;
    while i < parts.len() {
        let part = parts[i];
        if parts.iter().enumerate().any(|(j, &other)| j != i && covers(other, part) && (other != part || j < i)) {
            parts.remove(i);
        } else {
            i += 1;
        }
    }
}

pub const MAX_RENDER_SIDE: u32 = 8192;
const MAX_SHADED_PIXELS: u64 = 3840 * 2160;

fn has_shaders(item: &Item) -> bool {
    let spans = |ops: &[pixel_core::scene::Op]| ops.iter().any(|op| matches!(op, pixel_core::scene::Op::Shader(_)));
    item.shader.is_some() || spans(&item.ops) || spans(&item.inner) || spans(&item.after) || item.children.iter().any(|child| has_shaders(child))
}

pub fn has_pending_images(item: &Item) -> bool {
    let pending = |ops: &[pixel_core::scene::Op]| ops.iter().any(|op| matches!(op, pixel_core::scene::Op::Image(image) if image.status == pixel_core::image_cache::ImageStatus::Pending));
    pending(&item.ops) || pending(&item.inner) || pending(&item.after) || item.children.iter().any(|child| has_pending_images(child))
}

pub fn render_item(item: &Item, fonts: &[Font], area: pixel_core::PxRect) -> Option<image::RgbaImage> {
    let (x, y) = (area.x.floor(), area.y.floor());
    let width = (area.x + area.w - x).ceil() as u32;
    let height = (area.y + area.h - y).ceil() as u32;
    if width == 0 || height == 0 || width > MAX_RENDER_SIDE || height > MAX_RENDER_SIDE {
        return None;
    }
    if u64::from(width) * u64::from(height) > MAX_SHADED_PIXELS && has_shaders(item) {
        return None;
    }
    let placed = shader::shifted_item(item, -x, -y, true);
    let mut canvas = Canvas::new(width, height);
    let mut shaders = shader::Shaders::default();
    shaders.prepare(&shader::Pass { root: &placed, fonts, host_surfaces: false, size: (width, height), clear: [0, 0, 0, 0], changed: None });
    draw::paint_scene(&mut canvas, &placed, fonts, false, &[Rect::sized(width, height)], None, None, Some(&shaders));
    let mut pixels = canvas.pixels;
    for pixel in pixels.chunks_exact_mut(4) {
        let alpha = u32::from(pixel[3]);
        if alpha > 0 && alpha < 255 {
            for channel in &mut pixel[..3] {
                *channel = ((u32::from(*channel) * 255 + alpha / 2) / alpha).min(255) as u8;
            }
        }
    }
    image::RgbaImage::from_raw(width, height, pixels)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pixel_core::scene::{Scene, ViewFrame};

    fn render_once(raster: &mut Raster, fonts: &pixel_core::fonts::FontRegistry, scene: &Scene, damage: Damage<'_>, relayout: bool) -> Vec<u8> {
        let size = (40, 30);
        let views = [ViewFrame { view: 0, origin_x: 0, size, clear: [12, 14, 18, 255], scene, damage, shift: None }];
        let frame = Frame { window: size, fonts, views: &views, divider: None, overlay: &[], relayout, input: None };
        raster.render(&frame, RasterOptions { scroll_layer: true, direct: true, host_surfaces: false }).canvas.pixels.clone()
    }

    #[test]
    fn the_window_copy_is_let_go_while_frames_go_straight_from_the_view() {
        let (fonts, scene) = (fonts(), Scene::default());
        let mut raster = Raster::new();
        let first = render_once(&mut raster, &fonts, &scene, Damage::Whole, false);
        assert_eq!(raster.frame.pixels.len(), first.len(), "the first frame at a size is composed into the window copy");
        let direct = render_once(&mut raster, &fonts, &scene, Damage::Whole, false);
        assert!(raster.direct.is_some());
        assert!(raster.frame.pixels.is_empty());
        assert_eq!(direct, first);
        let composed = render_once(&mut raster, &fonts, &scene, Damage::None, true);
        assert!(raster.direct.is_none());
        assert_eq!(composed, first, "a composed frame after direct ones draws the whole view again");
        assert_eq!(raster.last().changed, &[Rect::sized(40, 30)]);
        render_once(&mut raster, &fonts, &scene, Damage::Whole, false);
        assert!(raster.frame.pixels.is_empty());
    }

    pub(crate) fn fonts() -> pixel_core::fonts::FontRegistry {
        let face = |bytes: &'static [u8]| pixel_core::face::FontFace::parse(bytes).unwrap();
        pixel_core::fonts::FontRegistry::new(
            face(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")),
            face(include_bytes!("../../../assets/fonts/InterVariable.ttf")),
        )
    }
}
