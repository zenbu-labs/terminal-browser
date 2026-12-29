use std::collections::HashSet;

use pixel_core::fonts::Font;
use pixel_core::image_cache::{ImageStatus, with_scaled_image};
use pixel_core::scene::{Caret, Icon, Image, Item, Op, Scrollbar, Surface, Text, TextStyle};
use pixel_core::surfaces::Rect;
use pixel_core::{CaretShape, Color, PxRect, caret_thickness};

use crate::canvas::Canvas;

const ITALIC_SHEAR: f32 = 0.22;

pub(crate) struct Skip<'a> {
    pub nodes: &'a HashSet<u64>,
    pub bar_of: u64,
}

pub(crate) struct Painter<'a> {
    pub canvas: &'a mut Canvas,
    pub fonts: &'a [Font],
    pub host_surfaces: bool,
    pub occluders: Vec<(u64, u32)>,
    pub only: Option<PxRect>,
    pub shaders: Option<&'a crate::shader::Shaders>,
    pub halt: Option<u64>,
    pub halted: bool,
}

pub(crate) fn baseline_of(t: &Text) -> i32 {
    (t.top + t.ascent) as i32
}

pub(crate) fn draw_glyphs(canvas: &mut Canvas, fonts: &[Font], t: &Text, baseline: i32) {
    let font = &fonts[t.font.min(fonts.len() - 1)];
    let face = &fonts[t.face.min(fonts.len() - 1)];
    let shear = if face.synthetic_italic { ITALIC_SHEAR } else { 0.0 };
    let passes = std::iter::once(0).chain(face.synthetic_bold.then(|| (t.size() / 24.0).max(1.0) as i32));
    if t.zoom != 1.0 {
        let plain = t.style == TextStyle::Label;
        let (face, passes) = if plain { (font, None) } else { (face, face.synthetic_bold.then(|| (t.size() / 24.0).max(1.0) as i32)) };
        for dx in std::iter::once(0).chain(passes) {
            canvas.draw_zoomed(face, font, t, baseline, dx as f32, if plain { 0.0 } else { shear });
        }
        return;
    }
    match t.style {
        TextStyle::Label => canvas.draw_glyphs(font, &t.text, 0..t.text.len(), t.x, baseline, t.px, t.color, &[], 0.0),
        TextStyle::Run => {
            for dx in passes {
                canvas.draw_glyphs(face, &t.text, 0..t.text.len(), t.x + dx as f32, baseline, t.px, t.color, &t.marks, shear);
            }
        }
        TextStyle::Span { .. } => {
            for dx in passes {
                canvas.draw_fitted(face, font, &t.text, t.x + dx as f32, baseline, t.px, t.color, shear, &t.marks);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn paint_scene(
    canvas: &mut Canvas,
    root: &Item,
    fonts: &[Font],
    host_surfaces: bool,
    parts: &[Rect],
    clear: Option<Color>,
    skip: Option<&Skip<'_>>,
    shaders: Option<&crate::shader::Shaders>,
) {
    pixel_core::profiler::span("tree.paint", || {
        let occluders = crate::opaque::surface_occluders(root);
        let clear = clear.map(|color| {
            let alpha = u32::from(color[3]);
            [
                ((u32::from(color[0]) * alpha + 127) / 255) as u8,
                ((u32::from(color[1]) * alpha + 127) / 255) as u8,
                ((u32::from(color[2]) * alpha + 127) / 255) as u8,
                color[3],
            ]
        });
        for part in parts {
            canvas.push_clip(part.x as f32, part.y as f32, part.w as f32, part.h as f32);
            let occluders = occluders.iter().map(|(node, area)| (*node, canvas.add_occluder(area.x, area.y, area.w, area.h))).collect();
            if let Some(color) = clear {
                pixel_core::profiler::span("canvas.clear", || canvas.fill_rect(part.x, part.y, part.w, part.h, color));
            }
            let only = PxRect { x: part.x as f32, y: part.y as f32, w: part.w as f32, h: part.h as f32 };
            let mut painter = Painter { canvas: &mut *canvas, fonts, host_surfaces, occluders, only: Some(only), shaders, halt: None, halted: false };
            painter.item(root, skip);
            painter.canvas.clear_occluders();
            canvas.pop_clip();
        }
        let (boxes, skipped, paths, clipped) = crate::canvas::take_canvas_stats();
        pixel_core::profiler::count("paint.boxes", || boxes);
        pixel_core::profiler::count("paint.boxes.skipped", || skipped);
        pixel_core::profiler::count("paint.paths", || paths);
        pixel_core::profiler::count("paint.paths.clipped", || clipped);
    });
}

pub(crate) fn paint_subtree(canvas: &mut Canvas, item: &Item, fonts: &[Font], host_surfaces: bool) {
    let mut painter = Painter { canvas, fonts, host_surfaces, occluders: Vec::new(), only: None, shaders: None, halt: None, halted: false };
    painter.item(item, None);
    painter.canvas.clear_occluders();
}

impl Painter<'_> {
    pub(crate) fn item(&mut self, item: &Item, skip: Option<&Skip<'_>>) {
        if self.halted {
            return;
        }
        if self.only.is_some_and(|only| !item.extent.intersects(only)) && self.shaders.is_none_or(|s| !s.leads_to_output(item.node)) {
            return;
        }
        if let Some(run) = &item.shader
            && let Some(shaders) = self.shaders
            && let Some(entry) = shaders.live(run.key)
        {
            if !entry.has_blocks {
                self.plain_item(item, skip);
            }
            shaders.composite(entry, self.canvas);
            return;
        }
        self.plain_item(item, skip);
    }

    fn plain_item(&mut self, item: &Item, skip: Option<&Skip<'_>>) {
        if item.mask.is_none() && item.backdrop.is_empty() {
            return self.contents(item, skip);
        }
        let region = self.canvas.region_in_clip(item.bounds);
        let before = region.filter(|_| item.mask.is_some()).map(|r| self.canvas.raw_copy(r));
        if let Some(region) = region {
            for filter in &item.backdrop {
                self.canvas.apply_filter(region, *filter);
            }
        }
        self.contents(item, skip);
        if let (Some(mask), Some(before)) = (&item.mask, before) {
            let b = item.bounds;
            self.canvas.mask_region(&before, &mask.sampler(b.x, b.y, b.w, b.h));
        }
    }

    fn contents(&mut self, item: &Item, skip: Option<&Skip<'_>>) {
        for op in &item.ops {
            if matches!(op, Op::Surface(_))
                && let Some(at) = self.occluders.iter().position(|(n, _)| *n == item.node)
            {
                let (_, token) = self.occluders.swap_remove(at);
                self.canvas.remove_occluder(token);
            }
            self.op(op);
        }
        if item.clips {
            let r = item.bounds;
            self.canvas.push_clip(r.x, r.y, r.w, r.h);
        }
        for op in &item.inner {
            self.op(op);
        }
        for child in &item.children {
            if skip.is_some_and(|s| s.nodes.contains(&child.node)) {
                continue;
            }
            self.item(child, skip);
        }
        if skip.is_none_or(|s| s.bar_of != item.node) {
            for op in &item.after {
                self.op(op);
            }
        }
        if item.clips {
            self.canvas.pop_clip();
        }
    }

    pub(crate) fn op(&mut self, op: &Op) {
        if self.halted {
            return;
        }
        let canvas = &mut *self.canvas;
        match op {
            Op::Rect { rect, radius, color } => canvas.fill_rounded_rect(rect.x, rect.y, rect.w, rect.h, *radius, *color),
            Op::Rule { rect, color } | Op::Selection { rect, color } => {
                canvas.fill_rounded_rect(rect.x, rect.y, rect.w, rect.h, [0.0; 4], *color)
            }
            Op::Gradient { rect, radius, gradient } => canvas.fill_rounded_rect_gradient(rect.x, rect.y, rect.w, rect.h, *radius, gradient),
            Op::Blend { rect, radius, paint, mode } => canvas.fill_rounded_rect_blended(rect.x, rect.y, rect.w, rect.h, *radius, paint, *mode),
            Op::Border { rect, radius, width, color } => canvas.stroke_rounded_rect(rect.x, rect.y, rect.w, rect.h, *radius, *width, *color),
            Op::Text(text) => self.text(text),
            Op::Caret(caret) => self.caret(caret),
            Op::Surface(surface) => self.surface(surface),
            Op::Image(image) => self.image(image),
            Op::Icon(icon) => self.icon(icon),
            Op::Scrollbar(bar) => scrollbar(canvas, bar),
            Op::Clip(rect) => canvas.push_clip(rect.x, rect.y, rect.w, rect.h),
            Op::Unclip => canvas.pop_clip(),
            Op::Shader(run) => self.shader(run),
        }
    }

    fn shader(&mut self, run: &pixel_core::scene::ShaderRun) {
        if self.halt == Some(run.key) {
            for op in &run.source {
                self.op(op);
            }
            self.halted = true;
            return;
        }
        let entry = self.shaders.and_then(|s| s.live(run.key).map(|e| (s, e)));
        if entry.is_none_or(|(_, e)| !e.has_blocks) {
            for op in &run.source {
                self.op(op);
            }
        }
        if let Some((shaders, entry)) = entry {
            shaders.composite(entry, self.canvas);
        }
    }

    fn text(&mut self, t: &Text) {
        draw_glyphs(self.canvas, self.fonts, t, baseline_of(t));
        if let TextStyle::Span { underline, strikethrough } = t.style {
            let thickness = (t.size() / 14.0).max(1.0);
            if underline {
                self.canvas.fill_rounded_rect(t.x, t.top + t.ascent + thickness, t.width, thickness, [0.0; 4], t.color);
            }
            if strikethrough {
                self.canvas.fill_rounded_rect(t.x, t.top + t.ascent - t.size() * 0.28, t.width, thickness, [0.0; 4], t.color);
            }
        }
    }

    fn caret(&mut self, c: &Caret) {
        let r = c.rect;
        match c.shape {
            CaretShape::Bar => self.canvas.fill_rounded_rect(r.x, r.y, r.w, r.h, [1.5; 4], c.color),
            CaretShape::Underscore => {
                let thickness = caret_thickness(c.px) / 2.0;
                self.canvas.fill_rounded_rect(r.x, r.y + r.h - thickness, r.w, thickness, [0.0; 4], c.color)
            }
            CaretShape::Block => {
                self.canvas.fill_rounded_rect(r.x, r.y, r.w, r.h, [0.0; 4], c.color);
                if let Some(under) = c.under
                    && c.color[3] > 0
                {
                    let font = &self.fonts[c.font.min(self.fonts.len() - 1)];
                    self.canvas.draw_text(font, under.encode_utf8(&mut [0; 4]), r.x.round() as i32, (r.y + c.ascent) as i32, c.px, ink_on(c.color));
                }
            }
        }
    }

    fn surface(&mut self, s: &Surface) {
        let rect = s.rect;
        if self.host_surfaces && s.empty {
            let hole = pixel_core::surfaces::Rect::covering(rect);
            self.canvas.fill_rect(hole.x, hole.y, hole.w, hole.h, [0, 0, 0, 0]);
        }
        let canvas = &mut *self.canvas;
        pixel_core::profiler::span("paint.surface", || {
            pixel_core::surfaces::with(s.surface, |pixels| {
                let unscaled = (rect.w.round().max(0.0) as u32, rect.h.round().max(0.0) as u32) == (pixels.width, pixels.height);
                if unscaled {
                    canvas.blit_bgra_rounded_hint(rect.x, rect.y, &pixels.pixels, pixels.width, pixels.height, s.radius, s.opaque);
                } else {
                    canvas.blit_scaled::<true>(rect.x, rect.y, rect.w, rect.h, &pixels.pixels, pixels.width, pixels.height, s.radius);
                }
            });
        });
    }

    fn image(&mut self, i: &Image) {
        let rect = i.rect;
        match i.status {
            ImageStatus::Ready => {
                let canvas = &mut *self.canvas;
                if i.zoomed || rect.w > canvas.width as f32 || rect.h > canvas.height as f32 {
                    pixel_core::image_cache::with_image(&i.src, &i.equal_to, |source| {
                        canvas.blit_scaled_rgba_rounded(rect.x, rect.y, rect.w, rect.h, source.data(), source.width(), source.height(), i.radius);
                    });
                    return;
                }
                with_scaled_image(&i.src, rect.w.round().max(0.0) as u32, rect.h.round().max(0.0) as u32, i.radius, &i.equal_to, |pixmap| {
                    canvas.blit_image(rect.x, rect.y, pixmap)
                });
            }
            ImageStatus::Failed if i.broken_icon => broken_image(self.canvas, rect, i.px, i.color),
            ImageStatus::Failed | ImageStatus::Pending => {}
        }
    }

    fn icon(&mut self, icon: &Icon) {
        let rect = icon.rect;
        let props = &icon.path;
        let scale = icon.scale();
        if scale <= 0.0 {
            return;
        }
        let to_screen = tiny_skia::Transform::from_row(scale, 0.0, 0.0, scale, rect.x, rect.y);
        let on_screen = |cmds: &[pixel_core::PathCmd]| pixel_core::build_path(cmds).and_then(|path| path.transform(to_screen));
        if let Some(fill) = props.fill
            && let Some(path) = on_screen(&props.cmds)
        {
            self.canvas.fill_path(&path, fill);
        }
        let Some(stroke) = &props.stroke else { return };
        let skia = pixel_core::skia_stroke(stroke, scale);
        let Some(dash) = skia.dash.clone() else {
            if let Some(path) = on_screen(&props.cmds) {
                self.canvas.stroke_path(&path, stroke.color, skia);
            }
            return;
        };
        let (lines, dots) = pixel_core::split_dots(&props.cmds);
        let mut builder = tiny_skia::PathBuilder::new();
        for part in [on_screen(&lines).and_then(|path| path.dash(&dash, 1.0)), on_screen(&dots)].into_iter().flatten() {
            builder.push_path(&part);
        }
        if let Some(path) = builder.finish() {
            self.canvas.stroke_path(&path, stroke.color, tiny_skia::Stroke { dash: None, ..skia });
        }
    }
}

pub(crate) fn scrollbar(canvas: &mut Canvas, bar: &Scrollbar) {
    if let Some((track, color)) = bar.track {
        canvas.fill_rounded_rect(track.x, track.y, track.w, track.h, bar.corners(track), color);
    }
    let (thumb, color) = bar.thumb;
    canvas.fill_rounded_rect(thumb.x, thumb.y, thumb.w, thumb.h, bar.corners(thumb), color);
}

fn ink_on(color: Color) -> Color {
    let [r, g, b, a] = color;
    let luma = 0.299 * f32::from(r) + 0.587 * f32::from(g) + 0.114 * f32::from(b);
    if luma > 150.0 { [0, 0, 0, a] } else { [255, 255, 255, a] }
}

fn broken_image(canvas: &mut Canvas, rect: PxRect, px: f32, color: Color) {
    let side = (px * 1.5).min(rect.w * 0.6).min(rect.h * 0.6);
    if side < 4.0 {
        return;
    }
    let muted = [color[0], color[1], color[2], 90];
    let x = rect.x + (rect.w - side) / 2.0;
    let y = rect.y + (rect.h - side) / 2.0;
    let stroke = (side / 12.0).max(1.0);
    canvas.stroke_rounded_rect(x, y, side, side, [side * 0.18; 4], stroke, muted);
    let dot = side * 0.18;
    canvas.fill_rounded_rect(x + side * 0.3 - dot / 2.0, y + side * 0.34 - dot / 2.0, dot, dot, [dot; 4], muted);
}
