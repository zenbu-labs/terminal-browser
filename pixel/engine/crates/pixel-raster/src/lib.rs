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
    painted: Vec<Rect>,
}

#[derive(Default)]
pub struct Raster {
    views: Vec<ViewPixels>,
    frame: Canvas,
    changed: Vec<Rect>,
    painted: Vec<Rect>,
    direct: Option<usize>,
    opaque: Vec<OpaqueArea>,
    ui_over_surfaces: Vec<Rect>,
    layers_of: Option<usize>,
    surface_layout: Option<SurfaceLayout>,
    last_divider: Option<(u32, bool)>,
    overlaid: bool,
    serial: u64,
}

impl Raster {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn render(&mut self, frame: &Frame<'_>, options: RasterOptions) -> PixelFrame<'_> {
        let mut painted = Vec::new();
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
            let surface_shifts = if whole { &[][..] } else { view.surface_shifts };
            let mut overlays = Vec::new();
            for shifted in surface_shifts {
                pixel_core::profiler::span("paint.shift", || pixels.canvas.shift_rows(shifted.rect, shifted.dy));
                let mut fixed = Vec::new();
                collect_overlays(&view.scene.root, shifted.rect, &mut fixed);
                for rect in fixed {
                    let rect = pixel_core::surfaces::Rect::covering(rect);
                    overlays.push(rect);
                    let moved = pixel_core::surfaces::Rect { y: rect.y.saturating_add_signed(shifted.dy), ..rect };
                    let top = moved.y.max(shifted.rect.y);
                    let end = (moved.y + moved.h).min(shifted.rect.y + shifted.rect.h);
                    if end > top {
                        overlays.push(pixel_core::surfaces::Rect { y: top, h: end - top, ..moved });
                    }
                }
            }
            parts.extend(overlays.into_iter().map(|rect| rect.clamped(view.size.0, view.size.1)).filter(|rect| !rect.is_empty()));
            let root = &view.scene.root;
            if !whole {
                parts = effects::widen_to_backdrops(root, parts, view.size);
            }
            pixel_core::profiler::count("paint.px", || parts.iter().map(|p| p.area()).sum());
            draw::paint_scene(&mut pixels.canvas, root, frame.fonts, options.host_surfaces, &parts, Some(view.clear), None, Some(&pixels.shaders));
            if verify::enabled() {
                verify::check(view.view, &pixels.canvas, root, frame.fonts, options.host_surfaces, view.clear, &parts, shift, &pixels.shaders);
            }
            let changed: Vec<Rect> = parts.iter().copied().chain(shift.map(|s| s.rect)).chain(surface_shifts.iter().map(|s| s.rect)).collect();
            let opaque = opaque_areas(root);
            pixels.opaque = opaque.areas;
            pixels.ui_over_surfaces = opaque.ui_over_surfaces;
            let presented = shown_alone == Some(view.view);
            let plans = if options.scroll_layer && presented { scroll_layers(root) } else { Vec::new() };
            let rendered_for = std::mem::take(&mut pixels.rendered_for);
            let drawn_from = pixels.drawn_from.take();
            let mut previous: Vec<Option<ScrollLayer>> = std::mem::take(&mut pixels.layers).into_iter().map(Some).collect();
            let serial = self.serial;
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
            pixels.rendered_for = plans.iter().map(|plan| plan.reuse_key(view.clear)).collect();
            pixels.drawn_from = (!plans.is_empty()).then(|| root.clone());
            painted.push(Painted { view: view.view, parts: changed, painted: parts });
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
            painted: &self.painted,
            opaque: &self.opaque,
            ui_over_surfaces: &self.ui_over_surfaces,
            layers: self.layers_of.map_or(&[], |view| &self.views[view].layers),
            surfaces: self.surface_layout.as_ref(),
        }
    }

    pub fn warm_glyphs(fonts: &[Font], until: std::time::Instant) {
        if canvas::glyphs_to_warm() {
            canvas::warm_glyphs(fonts, until);
        }
    }

    fn shown_alone(&self, frame: &Frame<'_>, whole_frame: bool, direct: bool) -> Option<usize> {
        let resized = (self.frame.width, self.frame.height) != frame.window;
        match frame.views {
            [only] if only.origin_x == 0 && only.size == frame.window && !resized && !whole_frame && direct => Some(only.view),
            _ => None,
        }
    }

    fn compose(&mut self, frame: &Frame<'_>, painted: &[Painted], whole_frame: bool, direct: bool) {
        let window = frame.window;
        let resized = (self.frame.width, self.frame.height) != window;
        if resized {
            self.frame = Canvas::new(window.0, window.1);
        }
        let everything = resized || whole_frame;
        let alone = match frame.views {
            [only] => only.origin_x == 0 && only.size == window && !everything && direct,
            _ => false,
        };
        self.direct = alone.then(|| frame.views[0].view);
        self.changed.clear();
        self.painted.clear();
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
        let (width, height) = (self.frame.width, self.frame.height);
        if everything {
            let whole = Rect::sized(width, height);
            self.changed.push(whole);
            self.painted.push(whole);
            return;
        }
        for p in painted {
            let origin = frame.views.iter().find(|v| v.view == p.view).map_or(0, |v| v.origin_x);
            let moved = |part: &Rect| Rect { x: part.x + origin, ..*part }.clamped(width, height);
            self.changed.extend(p.parts.iter().map(moved).filter(|r| !r.is_empty()));
            self.painted.extend(p.painted.iter().map(moved).filter(|r| !r.is_empty()));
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
                let moved = Rect { x: area.rect.x + origin, ..area.rect }.clamped(self.frame.width, self.frame.height);
                if !moved.is_empty() {
                    self.opaque.push(OpaqueArea { surface: area.surface, rect: moved });
                }
            }
            for rect in &pixels.ui_over_surfaces {
                let moved = Rect { x: rect.x + origin, ..*rect }.clamped(self.frame.width, self.frame.height);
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

fn contains_node(item: &Item, node: u64) -> bool {
    item.node == node || item.children.iter().any(|child| contains_node(child, node))
}

fn target_surface(item: &Item, shift: Rect) -> Option<u64> {
    if item.surface.is_some() {
        return pixel_core::surfaces::Rect::covering(item.bounds).contains(shift).then_some(item.node);
    }
    item.children.iter().find_map(|child| target_surface(child, shift))
}

fn op_rects(op: &pixel_core::scene::Op, out: &mut Vec<pixel_core::PxRect>) {
    if let pixel_core::scene::Op::Border { rect, radius, width, .. } = op {
        let pad = *width + 2.0;
        let outer = rect.outset(pad);
        let top = outer.y + pad + *width;
        let bottom = outer.y + outer.h - pad - *width;
        let left = outer.x + pad + *width;
        let right = outer.x + outer.w - pad - *width;
        out.extend([
            pixel_core::PxRect { h: top - outer.y, ..outer },
            pixel_core::PxRect { y: bottom, h: outer.y + outer.h - bottom, ..outer },
            pixel_core::PxRect { y: top, h: (bottom - top).max(0.0), w: left - outer.x, ..outer },
            pixel_core::PxRect { x: right, y: top, w: outer.x + outer.w - right, h: (bottom - top).max(0.0), ..outer },
        ]);
        let corners = [
            (outer.x, outer.y, radius[0]),
            (outer.x + outer.w, outer.y, radius[1]),
            (outer.x + outer.w, outer.y + outer.h, radius[2]),
            (outer.x, outer.y + outer.h, radius[3]),
        ];
        for (x, y, r) in corners {
            let side = (r + *width + 2.0).min(outer.w).min(outer.h);
            if side <= 0.0 {
                continue;
            }
            let x = if x + side > outer.x + outer.w { x - side } else { x };
            let y = if y + side > outer.y + outer.h { y - side } else { y };
            out.push(pixel_core::PxRect { x, y, w: side, h: side });
        }
        return;
    }
    if let Some(reach) = op.reach() {
        out.push(reach);
    }
}

fn collect_painted(item: &Item, shift: Rect, out: &mut Vec<pixel_core::PxRect>) {
    let mut rects = Vec::new();
    for op in item.ops.iter().chain(&item.inner).chain(&item.after) {
        op_rects(op, &mut rects);
    }
    for rect in rects {
        let cut = pixel_core::PxRect {
            x: rect.x.max(shift.x as f32),
            y: rect.y.max(shift.y as f32),
            w: (rect.x + rect.w).min((shift.x + shift.w) as f32) - rect.x.max(shift.x as f32),
            h: (rect.y + rect.h).min((shift.y + shift.h) as f32) - rect.y.max(shift.y as f32),
        };
        if cut.w > 0.0 && cut.h > 0.0 {
            out.push(cut);
        }
    }
    for child in &item.children {
        collect_painted(child, shift, out);
    }
}

fn collect_overlays(item: &Item, shift: Rect, out: &mut Vec<pixel_core::PxRect>) {
    if item.surface.is_some() {
        let bounds = pixel_core::surfaces::Rect::covering(item.bounds);
        if !bounds.contains(shift) && bounds.intersects(shift) {
            out.push(item.bounds);
        }
        return;
    }
    match target_surface(item, shift) {
        Some(target) if contains_node(item, target) => {
            if item.node == target {
                return;
            }
            for child in &item.children {
                collect_overlays(child, shift, out);
            }
        }
        _ => collect_painted(item, shift, out),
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
    pub(crate) fn fonts() -> pixel_core::fonts::FontRegistry {
        let face = |bytes: &'static [u8]| pixel_core::face::FontFace::parse(bytes).unwrap();
        pixel_core::fonts::FontRegistry::new(
            face(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")),
            face(include_bytes!("../../../assets/fonts/InterVariable.ttf")),
        )
    }
}
