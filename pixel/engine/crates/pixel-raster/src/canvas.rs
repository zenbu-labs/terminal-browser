use pixel_core::surfaces::{OpaqueArea, Rect};
use crate::glyphs::{self as system_fonts, Glyph};
use pixel_core::{MARK_CHAR, Mark, mark_advance_at, rounded_rect_path};
use pixel_core::text_metrics::{char_advance, columns, draws_itself, grid_advance};
#[cfg(test)]
use pixel_core::text_metrics::measure_text;

#[derive(Clone, Copy)]
pub struct PixelFrame<'a> {
    pub canvas: &'a Canvas,
    pub premultiplied: bool,
    pub changed: &'a [Rect],
    pub opaque: &'a [OpaqueArea],
    pub ui_over_surfaces: &'a [Rect],
    pub layers: &'a [ScrollLayer],
    pub surfaces: Option<&'a pixel_core::surfaces::SurfaceLayout>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScrollLayer {
    pub unchanged: bool,
    pub area: Rect,
    pub origin_y: i64,
    pub serial: u64,
    pub moved: Option<Moved>,
    pub under: Vec<Pixels>,
    pub overlays: Vec<Overlay>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Moved {
    pub dy: i32,
    pub changed: Vec<Rect>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pixels {
    pub rect: Rect,
    pub rgba: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Overlay {
    pub pixels: Pixels,
    pub above: bool,
}

type GlyphKey = (usize, char, u32);

fn glyph_key(font: &pixel_core::fonts::Font, ch: char, px: f32) -> GlyphKey {
    (font.id(), ch, px.to_bits())
}

fn quarter_pixel(x: f32) -> (i32, u8) {
    let quarters = (x * 4.0).round() as i32;
    (quarters.div_euclid(4), quarters.rem_euclid(4) as u8)
}

fn shifted_glyph(font: &pixel_core::fonts::Font, ch: char, px: f32, glyph: &Glyph, fraction: f32) -> Glyph {
    let redrawn = draws_itself(font, ch).then(|| font.rasterize_shifted(ch, px, fraction)).flatten();
    match redrawn {
        Some((metrics, pixels)) => Glyph { metrics, pixels, color: false },
        None => shift_glyph(glyph, fraction),
    }
}

// Moves a glyph's coverage right by `fraction` of a pixel, spreading each column over the two pixels it now spans.
fn shift_glyph(glyph: &Glyph, fraction: f32) -> Glyph {
    let (width, height) = (glyph.metrics.width, glyph.metrics.height);
    let mut pixels = vec![0u8; (width + 1) * height];
    for row in 0..height {
        for col in 0..=width {
            let here = if col < width { f32::from(glyph.pixels[row * width + col]) } else { 0.0 };
            let left = if col > 0 { f32::from(glyph.pixels[row * width + col - 1]) } else { 0.0 };
            pixels[row * (width + 1) + col] = (here * (1.0 - fraction) + left * fraction).round() as u8;
        }
    }
    let mut metrics = glyph.metrics;
    metrics.width = width + 1;
    Glyph { metrics, pixels, color: false }
}

fn rasterize_glyph(font: &pixel_core::fonts::Font, ch: char, px: f32) -> Glyph {
    if ch == '\t' {
        return rasterize_glyph(font, ' ', px);
    }
    if ch.is_control() {
        return Glyph { metrics: fontdue::Metrics::default(), pixels: Vec::new(), color: false };
    }
    if draws_itself(font, ch) {
        let (metrics, pixels) = font.rasterize(ch, px);
        return Glyph { metrics, pixels, color: false };
    }
    let cell = grid_advance(font, px);
    let span = cell.map(|cell| cell * columns(ch) as f32);
    let mut glyph = borrowed_glyph(font, ch, px);
    if let (Some(span), Some(drawn)) = (span, &glyph)
        && span > 0.0
        && drawn.metrics.width as f32 > span
    {
        glyph = borrowed_glyph(font, ch, px * span / drawn.metrics.width as f32);
    }
    let mut glyph = glyph.unwrap_or_else(|| {
        if columns(ch) == 0 {
            return Glyph { metrics: fontdue::Metrics::default(), pixels: Vec::new(), color: false };
        }
        let (metrics, pixels) = font.rasterize(ch, px);
        Glyph { metrics, pixels, color: false }
    });
    if let (Some(cell), Some(span)) = (cell, span) {
        fit_to_cells(&mut glyph.metrics, cell, span);
    }
    glyph
}

fn borrowed_glyph(font: &pixel_core::fonts::Font, ch: char, px: f32) -> Option<Glyph> {
    if let Some(face) = font.fallback_for(ch) {
        let (metrics, pixels) = face.rasterize(ch, px);
        return Some(Glyph { metrics, pixels, color: false });
    }
    system_fonts::rasterize(ch, px)
}

fn fit_to_cells(metrics: &mut fontdue::Metrics, cell: f32, span: f32) {
    metrics.xmin = if span == 0.0 {
        (-(cell + metrics.width as f32) / 2.0).round() as i32
    } else {
        metrics.xmin + ((span - metrics.advance_width) / 2.0).round() as i32
    };
    metrics.advance_width = span;
}

const ZOOMED_GLYPH_BYTES: usize = 16 << 20;

#[derive(Default)]
struct ZoomedGlyphs {
    glyphs: std::collections::HashMap<(GlyphKey, u8), std::rc::Rc<Glyph>>,
    bytes: usize,
}

impl ZoomedGlyphs {
    fn get(&mut self, font: &pixel_core::fonts::Font, ch: char, px: f32, quarter: u8) -> std::rc::Rc<Glyph> {
        let key = (glyph_key(font, ch, px), quarter);
        if let Some(glyph) = self.glyphs.get(&key) {
            return glyph.clone();
        }
        let glyph = match quarter {
            0 => std::rc::Rc::new(rasterize_glyph(font, ch, px)),
            _ => {
                let whole = self.get(font, ch, px, 0);
                if whole.color { whole } else { std::rc::Rc::new(shift_glyph(&whole, f32::from(quarter) / 4.0)) }
            }
        };
        if self.bytes > ZOOMED_GLYPH_BYTES {
            *self = Self::default();
        }
        self.bytes += glyph.pixels.len() + std::mem::size_of::<Glyph>();
        self.glyphs.insert(key, glyph.clone());
        glyph
    }
}

type GlyphCache = std::collections::HashMap<GlyphKey, Glyph>;
std::thread_local! {
    static GLYPH_CACHE: std::cell::RefCell<GlyphCache> = std::cell::RefCell::new(GlyphCache::new());
    static ZOOMED_GLYPHS: std::cell::RefCell<ZoomedGlyphs> = std::cell::RefCell::new(ZoomedGlyphs::default());
    static SHIFTED_GLYPHS: std::cell::RefCell<std::collections::HashMap<(GlyphKey, u8), std::rc::Rc<Glyph>>> = std::cell::RefCell::new(std::collections::HashMap::new());
    static SIZES_SEEN: std::cell::RefCell<std::collections::HashSet<(usize, u32)>> = std::cell::RefCell::new(std::collections::HashSet::new());
    static TO_WARM: std::cell::RefCell<Vec<(usize, f32, char)>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn note_size(font: &pixel_core::fonts::Font, px: f32) {
    if SIZES_SEEN.with_borrow_mut(|seen| seen.insert((font.id(), px.to_bits()))) {
        TO_WARM.with_borrow_mut(|queue| queue.push((font.id(), px, ' ')));
    }
}

pub(crate) fn glyphs_to_warm() -> bool {
    TO_WARM.with_borrow(|queue| !queue.is_empty())
}

pub(crate) fn warm_glyphs(fonts: &[pixel_core::fonts::Font], until: std::time::Instant) {
    while std::time::Instant::now() < until {
        let Some((id, px, ch)) = TO_WARM.with_borrow(|queue| queue.last().copied()) else { return };
        let Some(font) = fonts.iter().find(|f| f.id() == id) else {
            TO_WARM.with_borrow_mut(|queue| queue.pop());
            continue;
        };
        GLYPH_CACHE.with_borrow_mut(|cache| {
            cache.entry(glyph_key(font, ch, px)).or_insert_with(|| rasterize_glyph(font, ch, px));
        });
        TO_WARM.with_borrow_mut(|queue| match char::from_u32(ch as u32 + 1).filter(|next| *next <= '~') {
            Some(next) => {
                if let Some(last) = queue.last_mut() {
                    last.2 = next;
                }
            }
            None => {
                queue.pop();
            }
        });
    }
}

#[derive(Clone, Copy)]
struct RoundedBlit {
    radius: [f32; 4],
    width: i64,
    height: i64,
}

impl RoundedBlit {
    fn new(radius: [f32; 4], width: i64, height: i64) -> Self {
        let cap = (width as f32 / 2.0).min(height as f32 / 2.0);
        let radius = radius.map(|r| if r < 0.5 { 0.0 } else { r.min(cap) });
        Self {
            radius,
            width,
            height,
        }
    }

    fn corner_coverage(r: f32, px: f32, py: f32) -> f32 {
        if r <= 0.0 || px >= r || py >= r {
            return 1.0;
        }
        let d = ((r - px) * (r - px) + (r - py) * (r - py)).sqrt();
        (r - d + 0.5).clamp(0.0, 1.0)
    }

    fn coverage(&self, col: i64, row: i64) -> f32 {
        let left = col as f32 + 0.5;
        let right = (self.width - 1 - col) as f32 + 0.5;
        let top = row as f32 + 0.5;
        let bottom = (self.height - 1 - row) as f32 + 0.5;
        Self::corner_coverage(self.radius[0], left, top)
            .min(Self::corner_coverage(self.radius[1], right, top))
            .min(Self::corner_coverage(self.radius[2], right, bottom))
            .min(Self::corner_coverage(self.radius[3], left, bottom))
    }

    fn spans(&self, row: i64, first_col: i64, last_col: i64) -> [(i64, i64); 3] {
        let top = row as f32 + 0.5;
        let bottom = (self.height - 1 - row) as f32 + 0.5;
        let reach = |r: f32, dy: f32| {
            if r > 0.0 && dy < r {
                r.ceil() as i64 + 1
            } else {
                0
            }
        };
        let left = reach(self.radius[0], top)
            .max(reach(self.radius[3], bottom))
            .min(self.width);
        let right = reach(self.radius[1], top)
            .max(reach(self.radius[2], bottom))
            .min(self.width - left);
        let full_from = left.clamp(first_col, last_col);
        let full_to = (self.width - right).clamp(full_from, last_col);
        [
            (first_col, full_from),
            (full_from, full_to),
            (full_to, last_col),
        ]
    }

    fn row(
        &self,
        row: i64,
        first_col: i64,
        dst: &mut [u8],
        src: &[u8],
        mut full: impl FnMut(&mut [u8], &[u8]),
        mut partial: impl FnMut(&mut [u8], &[u8], u32),
    ) {
        let last_col = first_col + src.len() as i64 / 4;
        let [left, middle, right] = self.spans(row, first_col, last_col);
        for (from, to) in [left, right] {
            for col in from..to {
                let coverage = (self.coverage(col, row) * 255.0 + 0.5) as u32;
                if coverage == 0 {
                    continue;
                }
                let at = (col - first_col) as usize * 4;
                partial(&mut dst[at..at + 4], &src[at..at + 4], coverage);
            }
        }
        let (from, to) = (
            (middle.0 - first_col) as usize * 4,
            (middle.1 - first_col) as usize * 4,
        );
        if to > from {
            full(&mut dst[from..to], &src[from..to]);
        }
    }
}

fn lerp_pixel(dst: &mut [u8], src: &[u8], coverage: u32) {
    for (d, &s) in dst.iter_mut().zip(src) {
        *d = ((u32::from(s) * coverage + u32::from(*d) * (255 - coverage) + 127) / 255) as u8;
    }
}

fn blend_covered_pixel(dst: &mut [u8], src: &[u8], coverage: u32) {
    let covered =
        [src[0], src[1], src[2], src[3]].map(|v| ((u32::from(v) * coverage + 127) / 255) as u8);
    blend_pixel(dst, &covered, covered[3]);
}

#[derive(Default)]
pub(crate) struct CanvasStats {
    pub boxes: std::cell::Cell<u64>,
    pub boxes_clipped_out: std::cell::Cell<u64>,
    pub paths: std::cell::Cell<u64>,
    pub paths_clipped: std::cell::Cell<u64>,
}

std::thread_local! {
    static STATS: CanvasStats = CanvasStats::default();
}

fn tally(pick: impl Fn(&CanvasStats) -> &std::cell::Cell<u64>) {
    STATS.with(|s| {
        let cell = pick(s);
        cell.set(cell.get() + 1);
    });
}

pub(crate) fn take_canvas_stats() -> (u64, u64, u64, u64) {
    STATS.with(|s| {
        (
            s.boxes.take(),
            s.boxes_clipped_out.take(),
            s.paths.take(),
            s.paths_clipped.take(),
        )
    })
}

fn pixel_span(start: f32, end: f32) -> (u32, u32) {
    let first = start.round().max(0.0) as u32;
    let last = end.round().max(0.0) as u32;
    (first, last.saturating_sub(first))
}

fn subtract_rect(
    (fx1, fy1, fx2, fy2): (u32, u32, u32, u32),
    (hx1, hy1, hx2, hy2): (u32, u32, u32, u32),
    out: &mut Vec<(u32, u32, u32, u32)>,
) {
    if hx2 <= fx1 || hx1 >= fx2 || hy2 <= fy1 || hy1 >= fy2 {
        out.push((fx1, fy1, fx2, fy2));
        return;
    }
    if fy1 < hy1 {
        out.push((fx1, fy1, fx2, hy1));
    }
    if hy2 < fy2 {
        out.push((fx1, hy2, fx2, fy2));
    }
    let my1 = fy1.max(hy1);
    let my2 = fy2.min(hy2);
    if fx1 < hx1 {
        out.push((fx1, my1, hx1, my2));
    }
    if hx2 < fx2 {
        out.push((hx2, my1, fx2, my2));
    }
}

fn solid_paint(color: [u8; 4]) -> tiny_skia::Paint<'static> {
    let mut paint = tiny_skia::Paint::default();
    paint.set_color_rgba8(color[0], color[1], color[2], color[3]);
    paint.anti_alias = true;
    paint
}

fn gradient_paint(x: f32, y: f32, w: f32, h: f32, gradient: &pixel_core::LinearGradient) -> Option<tiny_skia::Paint<'static>> {
    let point = |(fx, fy): (f32, f32)| tiny_skia::Point::from_xy(x + fx * w, y + fy * h);
    let stops = gradient
        .stops
        .iter()
        .map(|&(at, c)| tiny_skia::GradientStop::new(at.clamp(0.0, 1.0), tiny_skia::Color::from_rgba8(c[0], c[1], c[2], c[3])))
        .collect();
    let shader = tiny_skia::LinearGradient::new(point(gradient.from), point(gradient.to), stops, tiny_skia::SpreadMode::Pad, tiny_skia::Transform::identity())?;
    let mut paint = tiny_skia::Paint::default();
    paint.shader = shader;
    paint.anti_alias = true;
    Some(paint)
}

fn blend_pixel(dst: &mut [u8], src: &[u8], alpha: u8) {
    let inv = 255 - u32::from(alpha);
    for (d, &s) in dst.iter_mut().zip(src) {
        *d = (u32::from(s) + (u32::from(*d) * inv + 127) / 255).min(255) as u8;
    }
}

fn blend_row(dst: &mut [u8], src: &[u8]) {
    if src.chunks_exact(4).all(|s| s[3] == 255) {
        dst.copy_from_slice(src);
        return;
    }
    for (dst, s) in dst.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
        match s[3] {
            255 => dst.copy_from_slice(s),
            0 => {}
            alpha => blend_pixel(dst, s, alpha),
        }
    }
}

pub struct Canvas {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
    clip_stack: Vec<(u32, u32, u32, u32)>,
    occluders: Vec<(u32, (f32, f32, f32, f32))>,
    next_occluder: u32,
    scratch: Vec<u8>,
}

impl Default for Canvas {
    fn default() -> Self {
        Self::new(0, 0)
    }
}

impl Canvas {
    pub fn new(width: u32, height: u32) -> Self {
        Self {
            width,
            height,
            pixels: vec![0; (width * height * 4) as usize],
            clip_stack: Vec::new(),
            occluders: Vec::new(),
            next_occluder: 0,
            scratch: Vec::new(),
        }
    }

    pub fn from_rgba(pixels: Vec<u8>, width: u32, height: u32) -> Self {
        debug_assert_eq!(pixels.len(), (width * height * 4) as usize);
        Self {
            width,
            height,
            pixels,
            clip_stack: Vec::new(),
            occluders: Vec::new(),
            next_occluder: 0,
            scratch: Vec::new(),
        }
    }

    pub fn push_clip(&mut self, x: f32, y: f32, w: f32, h: f32) {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        let x1 = (x.round().max(0.0) as u32).clamp(cx1, cx2);
        let y1 = (y.round().max(0.0) as u32).clamp(cy1, cy2);
        let x2 = ((x + w).round().max(0.0) as u32).clamp(x1, cx2);
        let y2 = ((y + h).round().max(0.0) as u32).clamp(y1, cy2);
        self.clip_stack.push((x1, y1, x2, y2));
    }

    // Runs `draw` clipped only by the outermost clip, the area being repainted.
    pub(crate) fn outermost_clip(&mut self, draw: impl FnOnce(&mut Canvas)) {
        let inner = self.clip_stack.split_off(self.clip_stack.len().min(1));
        draw(self);
        self.clip_stack.extend(inner);
    }

    pub fn pop_clip(&mut self) {
        self.clip_stack.pop();
    }

    pub(crate) fn set_pixel(&mut self, x: i32, y: i32, premultiplied: [u8; 4]) {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        if x < cx1 as i32 || y < cy1 as i32 || x >= cx2 as i32 || y >= cy2 as i32 {
            return;
        }
        let i = ((y as u32 * self.width + x as u32) * 4) as usize;
        self.pixels[i..i + 4].copy_from_slice(&premultiplied);
    }

    pub(crate) fn reset_clips(&mut self) {
        self.clip_stack.clear();
    }

    pub fn add_occluder(&mut self, x: f32, y: f32, w: f32, h: f32) -> u32 {
        let token = self.next_occluder;
        self.next_occluder += 1;
        self.occluders.push((token, (x, y, w, h)));
        token
    }

    pub fn remove_occluder(&mut self, token: u32) {
        self.occluders.retain(|(t, _)| *t != token);
    }

    pub fn clear_occluders(&mut self) {
        self.occluders.clear();
    }

    fn occluded(&self, x: f32, y: f32, w: f32, h: f32) -> bool {
        let inside = self
            .occluders
            .iter()
            .any(|&(_, (ox, oy, ow, oh))| x >= ox && y >= oy && x + w <= ox + ow && y + h <= oy + oh);
        if inside {
            tally(|s| &s.boxes_clipped_out);
        }
        inside
    }

    pub(crate) fn clear_area(&mut self, x: i32, y: i32, w: u32, h: u32) {
        let x0 = x.clamp(0, self.width as i32) as u32;
        let x1 = (x + w as i32).clamp(0, self.width as i32) as u32;
        for row in y.max(0)..(y + h as i32).min(self.height as i32) {
            let start = ((row as u32 * self.width + x0) * 4) as usize;
            let end = ((row as u32 * self.width + x1) * 4) as usize;
            self.pixels[start..end].fill(0);
        }
    }

    // Lays `color` over the pixel like a glyph pixel with that coverage.
    #[inline(always)]
    pub(crate) fn cover_pixel(&mut self, x: i32, y: i32, color: [u8; 3], coverage: u8) {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        if x < cx1 as i32 || y < cy1 as i32 || x >= cx2 as i32 || y >= cy2 as i32 {
            return;
        }
        let i = ((y as u32 * self.width + x as u32) * 4) as usize;
        let c = u32::from(coverage);
        for (dst, src) in self.pixels[i..i + 4].iter_mut().zip([color[0], color[1], color[2], 255]) {
            *dst = ((u32::from(*dst) * (255 - c) + u32::from(src) * c) / 255) as u8;
        }
    }

    pub(crate) fn clip_bounds(&self) -> (u32, u32, u32, u32) {
        self.clip_stack
            .last()
            .copied()
            .unwrap_or((0, 0, self.width, self.height))
    }

    pub(crate) fn shift_rows(&mut self, rect: Rect, dy: i32) {
        let rect = rect.clamped(self.width, self.height);
        let stride = self.width as usize * 4;
        let (left, right) = (rect.x as usize * 4, (rect.x + rect.w) as usize * 4);
        let (top, rows) = (rect.y as usize, rect.h as usize);
        if (stride - (right - left)) * 8 > stride {
            pixel_core::parallel::move_rows(&mut self.pixels, stride, left..right, top..top + rows, dy as isize, 1 << 20);
            return;
        }
        let mut beside = Vec::with_capacity(rows * (stride - (right - left)));
        for y in top..top + rows {
            beside.extend_from_slice(&self.pixels[y * stride..y * stride + left]);
            beside.extend_from_slice(&self.pixels[y * stride + right..(y + 1) * stride]);
        }
        pixel_core::parallel::move_rows(&mut self.pixels, stride, 0..stride, top..top + rows, dy as isize, 1 << 20);
        let mut at = 0;
        for y in top..top + rows {
            self.pixels[y * stride..y * stride + left].copy_from_slice(&beside[at..at + left]);
            at += left;
            self.pixels[y * stride + right..(y + 1) * stride].copy_from_slice(&beside[at..at + stride - right]);
            at += stride - right;
        }
    }

    pub(crate) fn raw_copy(&self, rect: Rect) -> Pixels {
        let stride = self.width as usize * 4;
        let row_len = rect.w as usize * 4;
        let mut rgba = Vec::with_capacity(row_len * rect.h as usize);
        for row in rect.y..rect.y + rect.h {
            let start = row as usize * stride + rect.x as usize * 4;
            rgba.extend_from_slice(&self.pixels[start..start + row_len]);
        }
        Pixels { rect, rgba }
    }

    pub(crate) fn straight_copy(&self, rect: Rect) -> Pixels {
        let stride = self.width as usize * 4;
        let row_len = rect.w as usize * 4;
        let mut rgba = Vec::with_capacity(row_len * rect.h as usize);
        for row in rect.y..rect.y + rect.h {
            let start = row as usize * stride + rect.x as usize * 4;
            rgba.extend_from_slice(&self.pixels[start..start + row_len]);
        }
        for px in rgba.chunks_exact_mut(4) {
            let a = u32::from(px[3]);
            if a != 0 && a != 255 {
                for c in &mut px[..3] {
                    *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
                }
            }
        }
        Pixels { rect, rgba }
    }

    pub fn fill(&mut self, color: [u8; 4]) {
        if self.pixels.is_empty() {
            return;
        }
        self.pixels[..4].copy_from_slice(&color);
        let mut filled = 4;
        while filled < self.pixels.len() {
            let (done, rest) = self.pixels.split_at_mut(filled);
            let n = done.len().min(rest.len());
            rest[..n].copy_from_slice(&done[..n]);
            filled += n;
        }
    }

    pub fn fill_rect(&mut self, x: u32, y: u32, w: u32, h: u32, color: [u8; 4]) {
        for (fx1, fy1, fx2, fy2) in self.rect_fragments(x, y, w, h) {
            self.fill_rows(fx1, fy1, fx2, fy2, color);
        }
    }

    fn blend_rect(&mut self, x: u32, y: u32, w: u32, h: u32, color: [u8; 4]) {
        let alpha = color[3];
        let premultiplied = [
            ((u32::from(color[0]) * u32::from(alpha) + 127) / 255) as u8,
            ((u32::from(color[1]) * u32::from(alpha) + 127) / 255) as u8,
            ((u32::from(color[2]) * u32::from(alpha) + 127) / 255) as u8,
            alpha,
        ];
        for (fx1, fy1, fx2, fy2) in self.rect_fragments(x, y, w, h) {
            let row_len = ((fx2 - fx1) * 4) as usize;
            for row in fy1..fy2 {
                let start = ((row * self.width + fx1) * 4) as usize;
                for px in self.pixels[start..start + row_len].chunks_exact_mut(4) {
                    blend_pixel(px, &premultiplied, alpha);
                }
            }
        }
    }

    fn rect_fragments(&mut self, x: u32, y: u32, w: u32, h: u32) -> Vec<(u32, u32, u32, u32)> {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        let x1 = x.clamp(cx1, cx2);
        let y1 = y.clamp(cy1, cy2);
        let x2 = x.saturating_add(w).clamp(x1, cx2);
        let y2 = y.saturating_add(h).clamp(y1, cy2);
        if x2 <= x1 || y2 <= y1 {
            return Vec::new();
        }

        let mut fragments = vec![(x1, y1, x2, y2)];
        if !self.occluders.is_empty() {
            let mut split = Vec::new();
            for &(_, (ox, oy, ow, oh)) in &self.occluders {
                let hole = (
                    ox.ceil().max(0.0) as u32,
                    oy.ceil().max(0.0) as u32,
                    (ox + ow).floor().max(0.0) as u32,
                    (oy + oh).floor().max(0.0) as u32,
                );
                for fragment in fragments.drain(..) {
                    subtract_rect(fragment, hole, &mut split);
                }
                std::mem::swap(&mut fragments, &mut split);
            }
            if fragments != [(x1, y1, x2, y2)] {
                tally(|s| &s.boxes_clipped_out);
            }
        }
        fragments
    }

    fn fill_rows(&mut self, x1: u32, y1: u32, x2: u32, y2: u32, color: [u8; 4]) {
        let first = ((y1 * self.width + x1) * 4) as usize;
        let row_len = ((x2 - x1) * 4) as usize;
        for px in self.pixels[first..first + row_len].chunks_exact_mut(4) {
            px.copy_from_slice(&color);
        }
        let template = self.pixels[first..first + row_len].to_vec();
        for row in y1 + 1..y2 {
            let start = ((row * self.width + x1) * 4) as usize;
            self.pixels[start..start + row_len].copy_from_slice(&template);
        }
    }

    pub fn draw_text(
        &mut self,
        font: &pixel_core::fonts::Font,
        text: &str,
        x: i32,
        baseline: i32,
        px: f32,
        color: [u8; 4],
    ) {
        self.draw_text_sheared(font, text, x, baseline, px, color, 0.0);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn draw_text_sheared(
        &mut self,
        font: &pixel_core::fonts::Font,
        text: &str,
        x: i32,
        baseline: i32,
        px: f32,
        color: [u8; 4],
        shear: f32,
    ) {
        self.draw_marked_sheared(
            font,
            text,
            0..text.len(),
            x,
            baseline,
            px,
            color,
            &[],
            shear,
        );
    }

    // Draws `face`'s glyphs on `layout`'s advances, each centered in its cell, so a bold or italic face keeps the
    // geometry text was laid out, selected and hit-tested with.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn draw_fitted(
        &mut self,
        face: &pixel_core::fonts::Font,
        layout: &pixel_core::fonts::Font,
        text: &str,
        x: f32,
        baseline: i32,
        px: f32,
        color: [u8; 4],
        shear: f32,
        marks: &[Mark],
    ) {
        let mut pen_x = x;
        for (i, ch) in text.char_indices() {
            let advance = pixel_core::text_metrics::advance_at(layout, text, ch, i, text.len(), px, marks);
            if ch == MARK_CHAR {
                pen_x += advance;
                continue;
            }
            let glyph_x = pen_x + (char_advance(layout, ch, i, px, marks) - char_advance(face, ch, i, px, marks)) / 2.0;
            let mut buf = [0u8; 4];
            self.draw_glyphs(face, ch.encode_utf8(&mut buf), 0..ch.len_utf8(), glyph_x, baseline, px, color, &[], shear);
            pen_x += advance;
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn draw_marked_sheared(
        &mut self,
        font: &pixel_core::fonts::Font,
        text: &str,
        range: std::ops::Range<usize>,
        x: i32,
        baseline: i32,
        px: f32,
        color: [u8; 4],
        marks: &[Mark],
        shear: f32,
    ) {
        self.draw_glyphs(font, text, range, x as f32, baseline, px, color, marks, shear);
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn draw_glyphs(
        &mut self,
        font: &pixel_core::fonts::Font,
        text: &str,
        range: std::ops::Range<usize>,
        x: f32,
        baseline: i32,
        px: f32,
        color: [u8; 4],
        marks: &[Mark],
        shear: f32,
    ) {
        let mut pen_x = x;
        let on_grid = pixel_core::text_metrics::monospace_advance(font, px).is_some();
        GLYPH_CACHE.with_borrow_mut(|cache| {
            for (i, ch) in text[range.clone()].char_indices() {
                if ch == MARK_CHAR {
                    pen_x += mark_advance_at(marks, range.start + i);
                    continue;
                }
                let key = glyph_key(font, ch, px);
                let glyph = cache.entry(key).or_insert_with(|| {
                    note_size(font, px);
                    rasterize_glyph(font, ch, px)
                });
                let next = text.get(range.start + i + ch.len_utf8()..range.end).and_then(|rest| rest.chars().next());
                let kern = pixel_core::text_metrics::kern_after(font, ch, next, px);
                let (whole, quarter) = if on_grid { (pen_x.round() as i32, 0) } else { quarter_pixel(pen_x) };
                let shifted;
                let glyph: &Glyph = if glyph.color || quarter == 0 {
                    glyph
                } else {
                    shifted = SHIFTED_GLYPHS.with_borrow_mut(|shifted| shifted.entry((key, quarter)).or_insert_with(|| std::rc::Rc::new(shifted_glyph(font, ch, px, glyph, f32::from(quarter) / 4.0))).clone());
                    &shifted
                };
                let metrics = glyph.metrics;
                let glyph_x = if glyph.color { pen_x.round() as i32 + metrics.xmin } else { whole + metrics.xmin };
                // ymin is the bottom edge's offset from the baseline (positive = up),
                // so the bitmap's top row sits at baseline - height - ymin.
                let glyph_y = baseline - metrics.height as i32 - metrics.ymin;
                if glyph.color {
                    self.blend_color(glyph_x, glyph_y, metrics.width, &glyph.pixels, color[3]);
                } else {
                    self.blend_mask(
                        glyph_x,
                        glyph_y,
                        metrics.width,
                        metrics.height,
                        &glyph.pixels,
                        color,
                        baseline,
                        shear,
                    );
                }
                pen_x += pixel_core::text_metrics::char_advance(font, ch, range.start + i, px, marks) + kern;
            }
        });
    }

    pub(crate) fn draw_zoomed(&mut self, face: &pixel_core::fonts::Font, layout: &pixel_core::fonts::Font, t: &pixel_core::scene::Text, baseline: i32, dx: f32, shear: f32) {
        let (px, zoom, size) = (t.px, t.zoom, t.size());
        let fitted = matches!(t.style, pixel_core::scene::TextStyle::Span { .. });
        let spacing = if fitted { layout } else { face };
        let (left, top, right, bottom) = self.clip_bounds();
        let (left, top, right, bottom) = (left as f32 - size * 2.0, top as f32 - size * 2.0, right as f32 + size * 2.0, bottom as f32 + size * 2.0);
        if (baseline as f32) < top || baseline as f32 > bottom {
            return;
        }
        let mut pen = t.x + dx;
        ZOOMED_GLYPHS.with_borrow_mut(|glyphs| {
            for (i, ch) in t.text.char_indices() {
                if pen > right {
                    break;
                }
                let advance = pixel_core::text_metrics::advance_at(spacing, &t.text, ch, i, t.text.len(), px, &t.marks) * zoom;
                if ch != MARK_CHAR && pen + advance >= left {
                    let centered = if fitted { (char_advance(layout, ch, i, px, &t.marks) - char_advance(face, ch, i, px, &t.marks)) * zoom / 2.0 } else { 0.0 };
                    let (whole, quarter) = quarter_pixel(pen + centered);
                    let glyph = glyphs.get(face, ch, size, quarter);
                    let metrics = glyph.metrics;
                    let y = baseline - metrics.height as i32 - metrics.ymin;
                    if glyph.color {
                        self.blend_color((pen + centered).round() as i32 + metrics.xmin, y, metrics.width, &glyph.pixels, t.color[3]);
                    } else {
                        self.blend_mask(whole + metrics.xmin, y, metrics.width, metrics.height, &glyph.pixels, t.color, baseline, shear);
                    }
                }
                pen += advance;
            }
        });
    }

    #[allow(clippy::too_many_arguments)]
    fn blend_mask(
        &mut self,
        x: i32,
        y: i32,
        w: usize,
        h: usize,
        mask: &[u8],
        color: [u8; 4],
        baseline: i32,
        shear: f32,
    ) {
        if shear == 0.0 {
            self.blend_rows(x, y, w, h, mask, color);
            return;
        }
        let mut sheared = vec![0u8; w + 1];
        for row in 0..h {
            let py = y + row as i32;
            let offset = (baseline - py) as f32 * shear;
            let whole = offset.floor();
            let frac = offset - whole;
            for (i, out) in sheared.iter_mut().enumerate() {
                let right = if i < w {
                    f32::from(mask[row * w + i]) * (1.0 - frac)
                } else {
                    0.0
                };
                let left = if i > 0 {
                    f32::from(mask[row * w + i - 1]) * frac
                } else {
                    0.0
                };
                *out = (right + left).round() as u8;
            }
            self.blend_rows(x + whole as i32, py, w + 1, 1, &sheared, color);
        }
    }

    fn blend_color(&mut self, x: i32, y: i32, w: usize, pixels: &[u8], opacity: u8) {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        for (row, src_row) in pixels.chunks_exact(w * 4).enumerate() {
            let py = y + row as i32;
            if py < cy1 as i32 || py >= cy2 as i32 {
                continue;
            }
            for (col, src) in src_row.chunks_exact(4).enumerate() {
                let px = x + col as i32;
                if px < cx1 as i32 || px >= cx2 as i32 || src[3] == 0 {
                    continue;
                }
                let faded: [u8; 4] =
                    std::array::from_fn(|k| ((u32::from(src[k]) * u32::from(opacity) + 127) / 255) as u8);
                let i = ((py as u32 * self.width + px as u32) * 4) as usize;
                blend_pixel(&mut self.pixels[i..i + 4], &faded, faded[3]);
            }
        }
    }

    fn blend_rows(&mut self, x: i32, y: i32, w: usize, h: usize, mask: &[u8], color: [u8; 4]) {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        let opaque = color[3] == 255;
        let alpha = u32::from(color[3]);
        let premultiplied = [
            ((u32::from(color[0]) * alpha + 127) / 255) as u8,
            ((u32::from(color[1]) * alpha + 127) / 255) as u8,
            ((u32::from(color[2]) * alpha + 127) / 255) as u8,
            color[3],
        ];
        for row in 0..h {
            let py = y + row as i32;
            if py < cy1 as i32 || py >= cy2 as i32 {
                continue;
            }
            for col in 0..w {
                let px = x + col as i32;
                if px < cx1 as i32 || px >= cx2 as i32 {
                    continue;
                }
                let coverage = u32::from(mask[row * w + col]);
                if coverage == 0 {
                    continue;
                }
                let i = ((py as u32 * self.width + px as u32) * 4) as usize;
                if !opaque {
                    blend_covered_pixel(&mut self.pixels[i..i + 4], &premultiplied, coverage);
                    continue;
                }
                for (dst, &src) in self.pixels[i..i + 4].iter_mut().zip(&color) {
                    *dst = ((u32::from(*dst) * (255 - coverage) + u32::from(src) * coverage) / 255)
                        as u8;
                }
            }
        }
    }
}

impl Canvas {
    fn clipped_out(&self, x: f32, y: f32, w: f32, h: f32) -> bool {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        tally(|s| &s.boxes);
        let out = x + w <= cx1 as f32 || y + h <= cy1 as f32 || x >= cx2 as f32 || y >= cy2 as f32;
        if out {
            tally(|s| &s.boxes_clipped_out);
        }
        out
    }

    #[allow(clippy::too_many_arguments)]
    fn fill_large_rounded_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: [f32; 4],
        max_radius: f32,
        color: [u8; 4],
    ) -> bool {
        let strip = (max_radius.ceil() * 2.0).max(2.0);
        let whole_pixels = [x, y, w, h].iter().all(|v| (v - v.round()).abs() < 0.01);
        if color[3] != 255 || !whole_pixels || w * h < 65536.0 {
            return false;
        }
        if h < strip * 2.0 + 2.0 {
           
            if w < strip * 2.0 + 2.0 {
                return false;
            }
            if let Some(path) =
                rounded_rect_path(x, y, strip, h, [radius[0], 0.0, 0.0, radius[3]])
            {
                self.paint_path(&path, color, None);
            }
            if let Some(path) =
                rounded_rect_path(x + w - strip, y, strip, h, [0.0, radius[1], radius[2], 0.0])
            {
                self.paint_path(&path, color, None);
            }
            let mx1 = (x + strip).round().max(0.0) as u32;
            let mx2 = (x + w - strip).round().max(0.0) as u32;
            let (y1, rows) = pixel_span(y, y + h);
            self.fill_rect(mx1, y1, mx2.saturating_sub(mx1), rows, color);
            return true;
        }
        let top = y + strip;
        let bottom = y + h - strip;
      
        let corner = strip.min(w / 2.0);
        if let Some(path) = rounded_rect_path(x, y, corner * 2.0, strip, [radius[0], 0.0, 0.0, 0.0])
        {
            self.paint_path(&path, color, None);
        }
        if let Some(path) = rounded_rect_path(
            x + w - corner * 2.0,
            y,
            corner * 2.0,
            strip,
            [0.0, radius[1], 0.0, 0.0],
        ) {
            self.paint_path(&path, color, None);
        }
        if let Some(path) = rounded_rect_path(
            x + w - corner * 2.0,
            bottom,
            corner * 2.0,
            strip,
            [0.0, 0.0, radius[2], 0.0],
        ) {
            self.paint_path(&path, color, None);
        }
        if let Some(path) =
            rounded_rect_path(x, bottom, corner * 2.0, strip, [0.0, 0.0, 0.0, radius[3]])
        {
            self.paint_path(&path, color, None);
        }
        let x1 = x.round().max(0.0) as u32;
        let x2 = (x + w).round().max(0.0) as u32;
        let cx1 = (x + corner * 2.0).round().max(0.0) as u32;
        let cx2 = (x + w - corner * 2.0).round().max(0.0) as u32;
        if cx2 > cx1 {
            let (y1, rows) = pixel_span(y, top);
            self.fill_rect(cx1, y1, cx2 - cx1, rows, color);
            let (y1, rows) = pixel_span(bottom, y + h);
            self.fill_rect(cx1, y1, cx2 - cx1, rows, color);
        }
        let (y1, rows) = pixel_span(top, bottom);
        self.fill_rect(x1, y1, x2.saturating_sub(x1), rows, color);
        true
    }

    pub fn fill_rounded_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: [f32; 4],
        color: [u8; 4],
    ) {
        if w <= 0.0 || h <= 0.0 || self.clipped_out(x, y, w, h) || self.occluded(x, y, w, h) {
            return;
        }
        if color[3] == 0 {
            return;
        }
        let max_radius = radius.iter().fold(0.0f32, |a, &r| a.max(r));
        if self.fill_large_rounded_rect(x, y, w, h, radius, max_radius, color) {
            return;
        }
        if max_radius.min(w / 2.0).min(h / 2.0) < 0.5 {
            let x1 = x.round().max(0.0) as u32;
            let y1 = y.round().max(0.0) as u32;
            let x2 = (x + w).round().max(0.0) as u32;
            let y2 = (y + h).round().max(0.0) as u32;
            let (rw, rh) = (x2.saturating_sub(x1), y2.saturating_sub(y1));
            if color[3] == 255 {
                self.fill_rect(x1, y1, rw, rh, color);
            } else {
                self.blend_rect(x1, y1, rw, rh, color);
            }
            return;
        }
        if let Some(path) = rounded_rect_path(x, y, w, h, radius) {
            self.paint_path(&path, color, None);
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn stroke_rounded_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: [f32; 4],
        width: f32,
        color: [u8; 4],
    ) {
        if self.clipped_out(x - width, y - width, w + width * 2.0, h + width * 2.0) {
            return;
        }
 
        let corner = radius
            .iter()
            .fold(width * 2.0, |a, &r| a.max(r + width))
            .ceil()
            + 1.0;
        if w * h >= 65536.0 && w > corner * 2.0 + 2.0 && h > corner * 2.0 + 2.0 {
            let inset = width / 2.0;
            let [r0, r1, r2, r3] = radius.map(|r| (r - inset).max(0.0));
            let (left, top, right, bottom) = (x + inset, y + inset, x + w - inset, y + h - inset);
            let span = corner * 2.0;
            let corners = [
                ((x, y), (left, top), [r0, 0.0, 0.0, 0.0]),
                ((x + w - corner, y), (right - span, top), [0.0, r1, 0.0, 0.0]),
                ((x + w - corner, y + h - corner), (right - span, bottom - span), [0.0, 0.0, r2, 0.0]),
                ((x, y + h - corner), (left, bottom - span), [0.0, 0.0, 0.0, r3]),
            ];
            for ((cx, cy), (px, py), radius) in corners {
                if let Some(path) = rounded_rect_path(px, py, span, span, radius) {
                    self.push_clip(cx, cy, corner, corner);
                    self.paint_path(&path, color, Some(width));
                    self.pop_clip();
                }
            }
            let edge = width.max(1.0);
            self.blend_fill(x + corner, y, w - corner * 2.0, edge, color);
            self.blend_fill(x + corner, y + h - edge, w - corner * 2.0, edge, color);
            self.blend_fill(x, y + corner, edge, h - corner * 2.0, color);
            self.blend_fill(x + w - edge, y + corner, edge, h - corner * 2.0, color);
            return;
        }
        let inset = width / 2.0;
        if let Some(path) = rounded_rect_path(
            x + inset,
            y + inset,
            w - width,
            h - width,
            radius.map(|r| (r - inset).max(0.0)),
        ) {
            self.paint_path(&path, color, Some(width));
        }
    }

    pub fn fill_rounded_rect_gradient(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: [f32; 4],
        gradient: &pixel_core::LinearGradient,
    ) {
        if w <= 0.0 || h <= 0.0 || gradient.stops.is_empty() {
            return;
        }
        if self.clipped_out(x, y, w, h) || self.occluded(x, y, w, h) {
            return;
        }
        let (Some(paint), Some(path)) = (gradient_paint(x, y, w, h, gradient), rounded_rect_path(x, y, w, h, radius)) else {
            return;
        };
        self.paint_path_with(&path, paint, None);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn fill_rounded_rect_blended(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: [f32; 4],
        fill: &pixel_core::Paint,
        mode: pixel_core::BlendMode,
    ) {
        if w <= 0.0 || h <= 0.0 || self.clipped_out(x, y, w, h) || self.occluded(x, y, w, h) {
            return;
        }
        let square = radius.iter().all(|r| *r < 0.5) && [x, y, w, h].iter().all(|v| (v - v.round()).abs() < 0.01);
        if let (pixel_core::Paint::Solid(color), pixel_core::BlendMode::Source, true) = (fill, mode, square) {
            let alpha = u32::from(color[3]);
            let premultiplied = [
                ((u32::from(color[0]) * alpha + 127) / 255) as u8,
                ((u32::from(color[1]) * alpha + 127) / 255) as u8,
                ((u32::from(color[2]) * alpha + 127) / 255) as u8,
                color[3],
            ];
            let (x1, y1) = (x.round().max(0.0) as u32, y.round().max(0.0) as u32);
            let (x2, y2) = ((x + w).round().max(0.0) as u32, (y + h).round().max(0.0) as u32);
            return self.fill_rect(x1, y1, x2.saturating_sub(x1), y2.saturating_sub(y1), premultiplied);
        }
        let paint = match fill {
            pixel_core::Paint::Solid(color) => Some(solid_paint(*color)),
            pixel_core::Paint::Gradient(gradient) => gradient_paint(x, y, w, h, gradient),
        };
        let (Some(mut paint), Some(path)) = (paint, rounded_rect_path(x, y, w, h, radius)) else {
            return;
        };
        paint.blend_mode = mode;
        self.paint_path_with(&path, paint, None);
    }

    fn blend_fill(&mut self, x: f32, y: f32, w: f32, h: f32, color: [u8; 4]) {
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let x1 = x.round().max(0.0) as u32;
        let y1 = y.round().max(0.0) as u32;
        let x2 = (x + w).round().max(0.0) as u32;
        let y2 = (y + h).round().max(0.0) as u32;
        if color[3] == 255 {
            self.fill_rect(x1, y1, x2.saturating_sub(x1), y2.saturating_sub(y1), color);
            return;
        }
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        let x1 = x1.clamp(cx1, cx2);
        let y1 = y1.clamp(cy1, cy2);
        let x2 = x2.clamp(x1, cx2);
        let y2 = y2.clamp(y1, cy2);
        if x2 <= x1 || y2 <= y1 || color[3] == 0 {
            return;
        }
        let alpha = u32::from(color[3]);
        let premultiplied = [
            ((u32::from(color[0]) * alpha + 127) / 255) as u8,
            ((u32::from(color[1]) * alpha + 127) / 255) as u8,
            ((u32::from(color[2]) * alpha + 127) / 255) as u8,
            color[3],
        ];
        for row in y1..y2 {
            let start = ((row * self.width + x1) * 4) as usize;
            let len = ((x2 - x1) * 4) as usize;
            for px in self.pixels[start..start + len].chunks_exact_mut(4) {
                blend_pixel(px, &premultiplied, color[3]);
            }
        }
    }
    pub fn blit_image(&mut self, x: f32, y: f32, image: tiny_skia::PixmapRef<'_>) {
        self.blit_image_rounded(x, y, image, [0.0; 4]);
    }

    pub fn blit_image_rounded(
        &mut self,
        x: f32,
        y: f32,
        image: tiny_skia::PixmapRef<'_>,
        radius: [f32; 4],
    ) {
        self.blit_image_rounded_hint(x, y, image, radius, false);
    }

    pub fn blit_image_rounded_hint(
        &mut self,
        x: f32,
        y: f32,
        image: tiny_skia::PixmapRef<'_>,
        radius: [f32; 4],
        opaque: bool,
    ) {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        let x0 = x.round() as i64;
        let y0 = y.round() as i64;
        let x1 = x0.max(cx1 as i64);
        let y1 = y0.max(cy1 as i64);
        let x2 = (x0 + i64::from(image.width())).min(cx2 as i64);
        let y2 = (y0 + i64::from(image.height())).min(cy2 as i64);
        if x2 <= x1 || y2 <= y1 {
            return;
        }
        let src = image.data();
        let src_stride = image.width() as usize * 4;
        let rounded = RoundedBlit::new(radius, i64::from(image.width()), i64::from(image.height()));
        let dst_stride = self.width as usize * 4;
        let rows = (y2 - y1) as usize;
        let col0 = (x1 - x0) as usize * 4;
        let col1 = (x2 - x0) as usize * 4;
        let run_rows = |dst_rows: &mut [u8], first_row: i64, count: usize| {
            for r in 0..count {
                let row = first_row + r as i64;
                let src_off = (row - y0) as usize * src_stride;
                let src_row = &src[src_off + col0..src_off + col1];
                let dst_off = r * dst_stride + x1 as usize * 4;
                let dst_row = &mut dst_rows[dst_off..dst_off + src_row.len()];
                rounded.row(
                    row - y0,
                    x1 - x0,
                    dst_row,
                    src_row,
                    |dst, src| {
                        if opaque {
                            dst.copy_from_slice(src);
                        } else {
                            blend_row(dst, src);
                        }
                    },
                    |dst, px, coverage| {
                        if opaque {
                            lerp_pixel(dst, px, coverage);
                        } else {
                            blend_covered_pixel(dst, px, coverage);
                        }
                    },
                );
            }
        };
        let dst_from = y1 as usize * dst_stride;
        let dst_region = &mut self.pixels[dst_from..y2 as usize * dst_stride];
        pixel_core::parallel::row_bands(
            dst_region,
            dst_stride,
            rows,
            (x2 - x1) as usize,
            1 << 20,
            |band, first, count| run_rows(band, y1 + first as i64, count),
            |(), ()| (),
        );
    }

    #[allow(clippy::too_many_arguments)]
    pub fn blit_bgra_rounded_hint(
        &mut self,
        x: f32,
        y: f32,
        src: &[u8],
        src_w: u32,
        src_h: u32,
        radius: [f32; 4],
    ) {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        let x0 = x.round() as i64;
        let y0 = y.round() as i64;
        let x1 = x0.max(cx1 as i64);
        let y1 = y0.max(cy1 as i64);
        let x2 = (x0 + i64::from(src_w)).min(cx2 as i64);
        let y2 = (y0 + i64::from(src_h)).min(cy2 as i64);
        if x2 <= x1 || y2 <= y1 || src.len() < src_w as usize * src_h as usize * 4 {
            return;
        }
        let src_stride = src_w as usize * 4;
        let rounded = RoundedBlit::new(radius, i64::from(src_w), i64::from(src_h));
        let dst_stride = self.width as usize * 4;
        let rows = (y2 - y1) as usize;
        let col0 = (x1 - x0) as usize * 4;
        let col1 = (x2 - x0) as usize * 4;
        let swizzle = |px: &[u8]| [px[2], px[1], px[0], px[3]];
        let run_rows = |dst_rows: &mut [u8], first_row: i64, count: usize| {
            for r in 0..count {
                let row = first_row + r as i64;
                let src_off = (row - y0) as usize * src_stride;
                let src_row = &src[src_off + col0..src_off + col1];
                let dst_off = r * dst_stride + x1 as usize * 4;
                let dst_row = &mut dst_rows[dst_off..dst_off + src_row.len()];
                rounded.row(
                    row - y0,
                    x1 - x0,
                    dst_row,
                    src_row,
                    |dst, src| {
                        for (dst, px) in dst.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
                            dst.copy_from_slice(&swizzle(px));
                        }
                    },
                    |dst, px, coverage| lerp_pixel(dst, &swizzle(px), coverage),
                );
            }
        };
        let dst_from = y1 as usize * dst_stride;
        let dst_region = &mut self.pixels[dst_from..y2 as usize * dst_stride];
        pixel_core::parallel::row_bands(
            dst_region,
            dst_stride,
            rows,
            (x2 - x1) as usize,
            1 << 20,
            |band, first, count| run_rows(band, y1 + first as i64, count),
            |(), ()| (),
        );
    }

    pub fn blit_opaque_rgba(&mut self, x: f32, y: f32, src: &[u8], src_w: u32, src_h: u32) {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        let x0 = x.round() as i64;
        let y0 = y.round() as i64;
        let x1 = x0.max(cx1 as i64);
        let y1 = y0.max(cy1 as i64);
        let x2 = (x0 + i64::from(src_w)).min(cx2 as i64);
        let y2 = (y0 + i64::from(src_h)).min(cy2 as i64);
        if x2 <= x1 || y2 <= y1 {
            return;
        }
        let src_stride = src_w as usize * 4;
        let dst_stride = self.width as usize * 4;
        let bytes = (x2 - x1) as usize * 4;
        let col0 = (x1 - x0) as usize * 4;
        for row in y1..y2 {
            let src_off = (row - y0) as usize * src_stride + col0;
            let dst_off = row as usize * dst_stride + x1 as usize * 4;
            self.pixels[dst_off..dst_off + bytes].copy_from_slice(&src[src_off..src_off + bytes]);
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn blit_scaled_rgba(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        src: &[u8],
        src_w: u32,
        src_h: u32,
    ) {
        self.blit_scaled_rgba_rounded(x, y, w, h, src, src_w, src_h, [0.0; 4]);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn blit_scaled_rgba_rounded(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        src: &[u8],
        src_w: u32,
        src_h: u32,
        radius: [f32; 4],
    ) {
        self.blit_scaled::<false>(x, y, w, h, src, src_w, src_h, radius);
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn blit_scaled<const BGRA: bool>(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        src: &[u8],
        src_w: u32,
        src_h: u32,
        radius: [f32; 4],
    ) {
        if src_w == 0 || src_h == 0 || src.len() < src_w as usize * src_h as usize * 4 {
            return;
        }
        let dst_w = w.round().max(0.0) as u32;
        let dst_h = h.round().max(0.0) as u32;
        if dst_w == 0 || dst_h == 0 {
            return;
        }
        if !BGRA && (dst_w, dst_h) == (src_w, src_h) {
            if let Some(image) = tiny_skia::PixmapRef::from_bytes(src, src_w, src_h) {
                self.blit_image_rounded(x, y, image, radius);
            }
            return;
        }
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        let x0 = x.round() as i64;
        let y0 = y.round() as i64;
        let x1 = x0.max(cx1 as i64);
        let y1 = y0.max(cy1 as i64);
        let x2 = (x0 + i64::from(dst_w)).min(cx2 as i64);
        let y2 = (y0 + i64::from(dst_h)).min(cy2 as i64);
        if x2 <= x1 || y2 <= y1 {
            return;
        }
        pixel_core::profiler::count("surface.resampled", || 1);
        let src_stride = src_w as usize * 4;
        let dst_stride = self.width as usize * 4;
        let weight = |i: i64, origin: i64, dst_extent: u32, max: u32| {
            let pos = (((i - origin) as f32 + 0.5) * max as f32 / dst_extent as f32 - 0.5)
                .clamp(0.0, (max - 1) as f32);
            let lo = pos as usize;
            (lo, ((pos - lo as f32) * 256.0) as u32)
        };
        let columns: Vec<(usize, u32)> = (x1..x2)
            .map(|col| {
                let (lo, f) = weight(col, x0, dst_w, src_w);
                (lo * 4, f)
            })
            .collect();
        let row_bytes = columns.len() * 4;
        let hsample = |src_row: &[u8], out: &mut [u8]| {
            for (&(at, f), dst) in columns.iter().zip(out.chunks_exact_mut(4)) {
                let a = &src_row[at..at + 4];
                let b = if at + 8 <= src_row.len() {
                    &src_row[at + 4..at + 8]
                } else {
                    a
                };
                for c in 0..4 {
                    dst[c] = ((u32::from(a[c]) * (256 - f) + u32::from(b[c]) * f + 128) >> 8) as u8;
                }
                if BGRA {
                    dst.swap(0, 2);
                }
            }
        };
        let mut top = (usize::MAX, vec![0u8; row_bytes]);
        let mut bottom = (usize::MAX, vec![0u8; row_bytes]);
        let mut sampled = vec![0u8; row_bytes];
        let rounded = RoundedBlit::new(radius, i64::from(dst_w), i64::from(dst_h));
        for row in y1..y2 {
            let (sy0, fy) = weight(row, y0, dst_h, src_h);
            let sy1 = (sy0 + 1).min(src_h as usize - 1);
            if top.0 != sy0 {
                if bottom.0 == sy0 {
                    std::mem::swap(&mut top, &mut bottom);
                } else {
                    hsample(&src[sy0 * src_stride..][..src_stride], &mut top.1);
                    top.0 = sy0;
                }
            }
            if fy != 0 && bottom.0 != sy1 {
                hsample(&src[sy1 * src_stride..][..src_stride], &mut bottom.1);
                bottom.0 = sy1;
            }
            for ((s, a), b) in sampled
                .chunks_exact_mut(4)
                .zip(top.1.chunks_exact(4))
                .zip(bottom.1.chunks_exact(4))
            {
                for c in 0..4 {
                    s[c] = ((u32::from(a[c]) * (256 - fy) + u32::from(b[c]) * fy + 128) >> 8) as u8;
                }
            }
            let dst_off = row as usize * dst_stride + x1 as usize * 4;
            let dst_row = &mut self.pixels[dst_off..dst_off + row_bytes];
            rounded.row(
                row - y0,
                x1 - x0,
                dst_row,
                &sampled,
                blend_row,
                blend_covered_pixel,
            );
        }
    }

    pub fn stroke_path(
        &mut self,
        path: &tiny_skia::Path,
        color: [u8; 4],
        stroke: tiny_skia::Stroke,
    ) {
        self.paint_path_stroked(path, color, Some(stroke));
    }

    pub fn fill_path(&mut self, path: &tiny_skia::Path, color: [u8; 4]) {
        self.paint_path(path, color, None);
    }

    fn paint_path(&mut self, path: &tiny_skia::Path, color: [u8; 4], stroke_width: Option<f32>) {
        self.paint_path_stroked(
            path,
            color,
            stroke_width.map(|width| tiny_skia::Stroke {
                width,
                ..tiny_skia::Stroke::default()
            }),
        );
    }

    fn paint_path_stroked(
        &mut self,
        path: &tiny_skia::Path,
        color: [u8; 4],
        stroke: Option<tiny_skia::Stroke>,
    ) {
        self.paint_path_with(path, solid_paint(color), stroke);
    }

    fn paint_path_with(
        &mut self,
        path: &tiny_skia::Path,
        paint: tiny_skia::Paint<'static>,
        stroke: Option<tiny_skia::Stroke>,
    ) {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        if cx1 == cx2 || cy1 == cy2 {
            return;
        }
        let pad = stroke.as_ref().map_or(0.0, stroke_reach) + 1.0;
        let bounds = path.bounds();
        if bounds.right() + pad <= cx1 as f32
            || bounds.bottom() + pad <= cy1 as f32
            || bounds.left() - pad >= cx2 as f32
            || bounds.top() - pad >= cy2 as f32
        {
            return;
        }
        tally(|s| &s.paths);
        if bounds.left() - pad < cx1 as f32 || bounds.top() - pad < cy1 as f32 || bounds.right() + pad > cx2 as f32 || bounds.bottom() + pad > cy2 as f32 {
            tally(|s| &s.paths_clipped);
        }
        self.paint_path_region(path, paint, stroke, (cx1, cy1, cx2, cy2), pad);
    }

    fn paint_path_region(
        &mut self,
        path: &tiny_skia::Path,
        paint: tiny_skia::Paint<'static>,
        stroke: Option<tiny_skia::Stroke>,
        clip: (u32, u32, u32, u32),
        pad: f32,
    ) {
        let bounds = path.bounds();
        let (cx1, cy1, cx2, cy2) = clip;
        let x1 = (bounds.left() - pad).floor().max(0.0) as u32;
        let y1 = (bounds.top() - pad).floor().max(0.0) as u32;
        let x2 = ((bounds.right() + pad).ceil().max(0.0) as u32).min(self.width);
        let y2 = ((bounds.bottom() + pad).ceil().max(0.0) as u32).min(self.height);
        let (kx1, ky1, kx2, ky2) = (x1.max(cx1), y1.max(cy1), x2.min(cx2), y2.min(cy2));
        if kx2 <= kx1 || ky2 <= ky1 {
            return;
        }
        let (w, h) = (x2 - x1, y2 - y1);
        let row_bytes = w as usize * 4;
        let at = |row: u32, col: u32| ((row as usize) * self.width as usize + col as usize) * 4;
        let mut scratch = std::mem::take(&mut self.scratch);
        scratch.clear();
        for row in y1..y2 {
            scratch.extend_from_slice(&self.pixels[at(row, x1)..at(row, x1) + row_bytes]);
        }
        if let Some(mut pixmap) = tiny_skia::PixmapMut::from_bytes(&mut scratch, w, h) {
            let shift = tiny_skia::Transform::from_translate(-(x1 as f32), -(y1 as f32));
            match stroke {
                None => pixmap.fill_path(path, &paint, tiny_skia::FillRule::Winding, shift, None),
                Some(stroke) => pixmap.stroke_path(path, &paint, &stroke, shift, None),
            }
            let keep = (kx2 - kx1) as usize * 4;
            for row in ky1..ky2 {
                let from = (row - y1) as usize * row_bytes + (kx1 - x1) as usize * 4;
                self.pixels[at(row, kx1)..at(row, kx1) + keep].copy_from_slice(&scratch[from..from + keep]);
            }
        }
        self.scratch = scratch;
    }
}


// Lays one row of a shader's premultiplied picture over `dst`, the canvas pixels from the picture's first column,
// keeping to `columns` and leaving out the pixels in `skip`. A pixel `inside` marks is set back to `clear` first, so the
// picture replaces it.
pub(crate) fn blend_picture_row(dst: &mut [u8], line: &[u8], columns: std::ops::Range<usize>, skip: std::ops::Range<usize>, inside: Option<&[bool]>, clear: [u8; 4]) {
    let (from, to) = (columns.start, columns.end.min(line.len() / 4));
    for part in [from..skip.start.clamp(from, to), skip.end.clamp(from, to)..to] {
        let dst = &mut dst[part.start * 4..part.end * 4];
        let src = &line[part.start * 4..part.end * 4];
        let mask = inside.map(|m| &m[part.clone()]);
        for (k, (d, s)) in dst.chunks_exact_mut(4).zip(src.chunks_exact(4)).enumerate() {
            let a = u32::from(s[3]);
            if a == 255 {
                d.copy_from_slice(s);
                continue;
            }
            if mask.is_some_and(|m| m[k]) {
                d.copy_from_slice(&clear);
            }
            if a == 0 && s[..3] == [0, 0, 0] {
                continue;
            }
            for (dc, sc) in d.iter_mut().zip(s) {
                *dc = (u32::from(*sc) + (u32::from(*dc) * (255 - a) + 127) / 255).min(255) as u8;
            }
        }
    }
}

fn stroke_reach(stroke: &tiny_skia::Stroke) -> f32 {
    let miter = if stroke.line_join == tiny_skia::LineJoin::Miter { stroke.miter_limit.max(1.0) } else { 1.0 };
    let cap = if stroke.line_cap == tiny_skia::LineCap::Square { std::f32::consts::SQRT_2 } else { 1.0 };
    stroke.width / 2.0 * miter.max(cap)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ink_center(canvas: &Canvas) -> f32 {
        let (mut sum, mut weight) = (0.0f32, 0.0f32);
        for (i, px) in canvas.pixels.chunks_exact(4).enumerate() {
            let ink = f32::from(px[0]);
            sum += ink * (i as u32 % canvas.width) as f32;
            weight += ink;
        }
        sum / weight
    }

    #[test]
    fn a_monospace_character_is_a_whole_number_of_pixels_wide_and_draws_the_same_in_every_cell() {
        let font = pixel_core::fonts::Font::single(fontdue::Font::from_bytes(&include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")[..], fontdue::FontSettings::default()).unwrap());
        for px in [13.0, 17.3, 25.7576] {
            let cell = pixel_core::text_metrics::measure_text(&font, "e", px);
            assert_eq!(cell, cell.round(), "{px}px gives a {cell}px cell");
            assert_eq!(pixel_core::text_metrics::measure_text(&font, "eeee", px), cell * 4.0);
            let mut canvas = Canvas::new(200, 60);
            canvas.draw_glyphs(&font, "eeee", 0..4, 10.3, 40, px, [255, 255, 255, 255], &[], 0.0);
            let cell_pixels = |n: u32| -> Vec<u8> {
                let x0 = 10 + n * cell as u32;
                (0..60).flat_map(|y| (x0..x0 + cell as u32).map(move |x| (x, y))).map(|(x, y)| canvas.pixels[((y * 200 + x) * 4) as usize]).collect()
            };
            for n in 1..4 {
                assert_eq!(cell_pixels(n), cell_pixels(0), "cell {n} at {px}px");
            }
        }
    }

    #[test]
    fn a_glyph_moves_by_the_fraction_of_a_pixel_its_pen_moves() {
        let font = pixel_core::fonts::Font::single(fontdue::Font::from_bytes(&include_bytes!("../../../assets/fonts/InterVariable.ttf")[..], fontdue::FontSettings::default()).unwrap());
        let drawn_at = |x: f32| {
            let mut canvas = Canvas::new(40, 40);
            canvas.draw_glyphs(&font, "l", 0..1, x, 30, 24.0, [255, 255, 255, 255], &[], 0.0);
            ink_center(&canvas)
        };
        let whole = drawn_at(10.0);
        assert!((drawn_at(10.5) - whole - 0.5).abs() < 0.1);
        assert!((drawn_at(10.25) - whole - 0.25).abs() < 0.1);
        assert!((drawn_at(11.0) - whole - 1.0).abs() < 0.01);
    }

    #[test]
    fn a_tab_draws_as_blank_space_and_other_control_characters_draw_nothing() {
        let font = pixel_core::fonts::Font::single(
            fontdue::Font::from_bytes(&include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")[..], fontdue::FontSettings::default()).unwrap(),
        );
        let px = 16.0;
        assert_eq!(pixel_core::text_metrics::measure_text(&font, "a\tb", px), pixel_core::text_metrics::measure_text(&font, "a b", px));
        assert_eq!(pixel_core::text_metrics::measure_text(&font, "\r\x1b", px), 0.0);
        assert_eq!(rasterize_glyph(&font, '\t', px).metrics.advance_width, rasterize_glyph(&font, ' ', px).metrics.advance_width);
        for ch in ['\t', '\r', '\x1b'] {
            let mut canvas = Canvas::new(40, 30);
            canvas.fill([0, 0, 0, 255]);
            canvas.draw_text(&font, &ch.to_string(), 4, 20, px, [255, 255, 255, 255]);
            assert!(canvas.pixels.chunks_exact(4).all(|p| p[0] == 0), "{ch:?} painted pixels");
        }
    }

    #[test]
    fn large_fills_hanging_off_the_top_end_at_their_own_bottom_edge() {
        for (width, height, rect_h, radius) in [(1000, 100, 74.0, 0.0), (1000, 100, 74.0, 4.0), (7000, 40, 10.0, 4.0)] {
            let mut canvas = Canvas::new(width, height);
            let above = rect_h - 5.0;
            canvas.fill_rounded_rect(0.0, -above, width as f32, rect_h, [radius; 4], [9, 9, 9, 255]);
            let row_painted = |y: u32| canvas.pixels[((y * width + width / 2) * 4) as usize] == 9;
            assert!(row_painted(4), "{rect_h}px tall, radius {radius}: the last row on screen is filled");
            assert!(!row_painted(5), "{rect_h}px tall, radius {radius}: nothing below the rect is filled");
        }
    }

    #[test]
    fn fills_inside_an_occluder_are_skipped_until_it_is_withdrawn() {
        let mut canvas = Canvas::new(10, 10);
        canvas.fill([0, 0, 0, 255]);
        let token = canvas.add_occluder(2.0, 2.0, 6.0, 6.0);

        canvas.fill_rounded_rect(3.0, 3.0, 2.0, 2.0, [0.0; 4], [255, 0, 0, 255]);
        assert_eq!(canvas.pixels[(3 * 10 + 3) * 4], 0, "fill inside the occluder must be skipped");

        canvas.fill_rounded_rect(0.0, 0.0, 2.0, 2.0, [0.0; 4], [255, 0, 0, 255]);
        assert_eq!(canvas.pixels[0], 255, "fill outside the occluder must paint");

        canvas.fill_rounded_rect(1.0, 1.0, 4.0, 4.0, [0.0; 4], [0, 255, 0, 255]);
        assert_eq!(
            canvas.pixels[(1 * 10 + 1) * 4 + 1],
            255,
            "fill straddling the occluder edge must paint"
        );

        canvas.remove_occluder(token);
        canvas.fill_rounded_rect(3.0, 3.0, 2.0, 2.0, [0.0; 4], [0, 0, 255, 255]);
        assert_eq!(
            canvas.pixels[((3 * 10 + 3) * 4) + 2],
            255,
            "after withdrawal the same fill must paint, as a modal above the surface would"
        );
    }

    #[test]
    fn a_fill_straddling_an_occluder_paints_only_the_uncovered_bands() {
        let mut canvas = Canvas::new(10, 10);
        canvas.fill([0, 0, 0, 255]);
        canvas.add_occluder(2.0, 2.0, 6.0, 6.0);
        canvas.fill_rect(0, 0, 10, 10, [255, 0, 0, 255]);

        assert_eq!(canvas.pixels[0], 255, "outside the occluder the fill paints");
        assert_eq!(canvas.pixels[(9 * 10 + 9) * 4], 255, "all four bands paint");
        assert_eq!(
            canvas.pixels[(5 * 10 + 5) * 4],
            0,
            "under the occluder nothing paints"
        );
        assert_eq!(canvas.pixels[(2 * 10 + 1) * 4], 255, "the band edge is exact");
        assert_eq!(canvas.pixels[(2 * 10 + 2) * 4], 0, "the hole edge is exact");
    }

    #[test]
    fn zoom_samples_the_same_visible_region_from_bgra_and_rgba() {
        let mut image = Canvas::new(3, 2);
        let mut video = Canvas::new(3, 2);
        let rgba = [255, 0, 0, 255, 0, 0, 255, 255];
        let bgra = [0, 0, 255, 255, 255, 0, 0, 255];
        image.blit_scaled_rgba(-32768.0, -16384.0, 65536.0, 32768.0, &rgba, 2, 1);
        video.blit_scaled::<true>(-32768.0, -16384.0, 65536.0, 32768.0, &bgra, 2, 1, [0.0; 4]);
        assert_eq!(image.pixels, video.pixels);
        assert_eq!(&image.pixels[..4], &[128, 0, 128, 255]);
        video.blit_scaled::<true>(-65533.0, 0.0, 65536.0, 2.0, &bgra, 2, 1, [0.0; 4]);
        assert_eq!(&video.pixels[..4], &[0, 0, 255, 255]);
    }

    #[test]
    fn scaled_blit_interpolates_instead_of_dropping_pixels() {
        let mut canvas = Canvas::new(3, 1);
        canvas.fill([0, 0, 0, 255]);
        let src: Vec<u8> = [[0u8, 0, 0, 255], [255, 255, 255, 255]].concat();
        canvas.blit_scaled_rgba(0.0, 0.0, 3.0, 1.0, &src, 2, 1);
        let middle = canvas.pixels[4];
        assert!(
            middle > 60 && middle < 200,
            "upscale midpoint should be a blend, got {middle}"
        );

        let mut down = Canvas::new(3, 1);
        down.fill([0, 0, 0, 255]);
        let ramp: Vec<u8> = (0..4).flat_map(|i| [i * 80, i * 80, i * 80, 255]).collect();
        down.blit_scaled_rgba(0.0, 0.0, 3.0, 1.0, &ramp, 4, 1);
        assert!(
            down.pixels[0] < down.pixels[4] && down.pixels[4] < down.pixels[8],
            "downscale must keep the gradient, got {:?}",
            [down.pixels[0], down.pixels[4], down.pixels[8]]
        );
    }

    #[test]
    fn blend_fill_treats_style_colours_as_straight_alpha() {
        let mut canvas = Canvas::new(2, 1);
        canvas.fill([0, 0, 0, 255]);
        canvas.blend_fill(0.0, 0.0, 2.0, 1.0, [0, 0, 255, 128]);
        let px = &canvas.pixels[0..4];
        assert!(
            px[2] >= 127 && px[2] <= 129,
            "half alpha blue over black should be half blue, got {px:?}"
        );
        assert_eq!(px[0], 0);
    }

    #[test]
    fn fill_rect_clamps_to_bounds() {
        let mut canvas = Canvas::new(4, 4);
        canvas.fill_rect(2, 2, 100, 100, [1, 2, 3, 4]);
        assert_eq!(&canvas.pixels[((3 * 4 + 3) * 4) as usize..], &[1, 2, 3, 4]);
        assert_eq!(&canvas.pixels[0..4], &[0, 0, 0, 0]);
    }

    #[test]
    fn blend_mask_full_coverage_replaces_half_blends() {
        let mut canvas = Canvas::new(2, 1);
        canvas.fill([0, 0, 0, 255]);
        canvas.blend_mask(0, 0, 2, 1, &[255, 128], [200, 100, 50, 255], 0, 0.0);
        assert_eq!(&canvas.pixels[0..4], &[200, 100, 50, 255]);
        let half = &canvas.pixels[4..8];
        assert_eq!(half[0], (200 * 128 / 255) as u8);
        assert_eq!(half[3], 255);
    }

    #[test]
    fn translucent_text_keeps_an_opaque_background_opaque() {
        let mut canvas = Canvas::new(2, 1);
        canvas.fill([20, 20, 20, 255]);
        canvas.blend_mask(0, 0, 2, 1, &[255, 128], [200, 100, 50, 178], 0, 0.0);
        let full = &canvas.pixels[0..4];
        assert_eq!(full[3], 255);
        assert!(full[0].abs_diff((200 * 178 / 255 + 20 * (255 - 178) / 255) as u8) <= 1);
        let edge = &canvas.pixels[4..8];
        assert_eq!(edge[3], 255);
        assert!(edge[0] > 20 && edge[0] < full[0]);
    }

    #[test]
    fn clip_restricts_all_drawing_and_pops_back_off() {
        let mut canvas = Canvas::new(4, 1);
        canvas.push_clip(1.0, 0.0, 2.0, 1.0);
        canvas.fill_rect(0, 0, 4, 1, [7, 7, 7, 255]);
        assert_eq!(&canvas.pixels[4..8], &[7, 7, 7, 255]);
        canvas.blend_mask(0, 0, 4, 1, &[255; 4], [9, 9, 9, 255], 0, 0.0);
        assert_eq!(&canvas.pixels[4..8], &[9, 9, 9, 255]);
        canvas.fill_rounded_rect(0.0, 0.0, 4.0, 1.0, [0.0; 4], [8, 8, 8, 255]);
        assert_eq!(&canvas.pixels[4..8], &[8, 8, 8, 255]);
        assert_eq!(
            &canvas.pixels[0..4],
            &[0, 0, 0, 0],
            "left of clip untouched"
        );
        assert_eq!(
            &canvas.pixels[12..16],
            &[0, 0, 0, 0],
            "right of clip untouched"
        );

        canvas.pop_clip();
        canvas.fill_rect(0, 0, 4, 1, [7, 7, 7, 255]);
        assert_eq!(&canvas.pixels[0..4], &[7, 7, 7, 255]);
    }

    #[test]
    fn nested_clips_intersect() {
        let mut canvas = Canvas::new(4, 1);
        canvas.push_clip(0.0, 0.0, 3.0, 1.0);
        canvas.push_clip(2.0, 0.0, 2.0, 1.0);
        canvas.fill_rect(0, 0, 4, 1, [7, 7, 7, 255]);
        assert_eq!(&canvas.pixels[4..8], &[0, 0, 0, 0]);
        assert_eq!(&canvas.pixels[8..12], &[7, 7, 7, 255]);
        assert_eq!(&canvas.pixels[12..16], &[0, 0, 0, 0]);
    }

    #[test]
    fn rounded_paths_are_clipped_at_the_edge_and_still_paint_inside_the_clip() {
        let mut canvas = Canvas::new(16, 8);
        let px = |canvas: &Canvas, x: u32, y: u32| canvas.pixels[((y * 16 + x) * 4) as usize..][..4].to_vec();
        canvas.push_clip(0.0, 0.0, 8.0, 8.0);
        canvas.fill_rounded_rect(0.0, 0.0, 16.0, 8.0, [2.0; 4], [8, 8, 8, 255]);
        assert_eq!(px(&canvas, 4, 4), [8, 8, 8, 255], "inside clip painted");
        assert_eq!(px(&canvas, 12, 4), [0, 0, 0, 0], "beyond clip untouched");

        canvas.pop_clip();
        canvas.push_clip(0.0, 0.0, 8.0, 8.0);
        canvas.fill_rounded_rect(0.0, 0.0, 16.0, 8.0, [2.0; 4], [5, 5, 5, 255]);
        assert_eq!(px(&canvas, 4, 4), [5, 5, 5, 255], "second fill clipped the same");
        assert_eq!(px(&canvas, 12, 4), [0, 0, 0, 0], "beyond clip still untouched");

        canvas.pop_clip();
        canvas.push_clip(0.0, 0.0, 16.0, 8.0);
        canvas.fill_rounded_rect(4.0, 2.0, 8.0, 4.0, [1.5; 4], [8, 8, 8, 255]);
        assert_eq!(px(&canvas, 8, 4), [8, 8, 8, 255], "a path wholly inside the clip paints");
        assert_eq!(px(&canvas, 13, 4), [0, 0, 0, 0], "outside the rect untouched");
    }

    #[test]
    fn per_corner_radius_rounds_only_bottom_corners() {
        let mut canvas = Canvas::new(12, 12);

        canvas.fill_rounded_rect(0.0, 0.0, 12.0, 12.0, [0.0, 0.0, 6.0, 6.0], [9, 9, 9, 255]);
        let px = |x: u32, y: u32| &canvas.pixels[((y * 12 + x) * 4) as usize..][..4];
        assert_eq!(px(0, 0), &[9, 9, 9, 255], "top-left square");
        assert_eq!(px(11, 0), &[9, 9, 9, 255], "top-right square");
        assert_eq!(px(0, 11), &[0, 0, 0, 0], "bottom-left rounded away");
        assert_eq!(px(11, 11), &[0, 0, 0, 0], "bottom-right rounded away");
    }

    #[test]
    fn rounded_blits_anti_alias_their_corners() {
        let side = 20;
        let mut canvas = Canvas::new(side, side);
        let source = vec![255u8; (side * side * 4) as usize];
        canvas.blit_bgra_rounded_hint(0.0, 0.0, &source, side, side, [8.0; 4]);
        let red = |x: u32, y: u32| canvas.pixels[((y * side + x) * 4) as usize];
        assert_eq!(red(0, 0), 0, "outside the arc stays clear");
        assert_eq!(red(3, 3), 255, "inside the arc copies the source");
        assert_eq!(red(10, 0), 255, "the straight edge is untouched");
        assert!(0 < red(2, 2) && red(2, 2) < 255, "the arc edge is partial: {}", red(2, 2));
        assert_eq!(red(2, 2), red(17, 17), "corners mirror each other");
        assert_eq!(red(2, 2), red(17, 2), "corners mirror each other");

        let mut canvas = Canvas::new(side, side);
        let image = tiny_skia::PixmapRef::from_bytes(&source, side, side).unwrap();
        canvas.blit_image_rounded(0.0, 0.0, image, [8.0; 4]);
        let blended = canvas.pixels[((2 * side + 2) * 4) as usize];
        assert!(0 < blended && blended < 255, "blend path covers partially: {blended}");

        let mut canvas = Canvas::new(side, side);
        canvas.blit_scaled_rgba_rounded(0.0, 0.0, 20.0, 20.0, &source, 10, 10, [8.0; 4]);
        let scaled = canvas.pixels[((2 * side + 2) * 4) as usize];
        assert!(0 < scaled && scaled < 255, "scaled path covers partially: {scaled}");
        assert_eq!(canvas.pixels[((10 * side + 10) * 4) as usize], 255);
    }

    #[test]
    fn blit_image_copies_opaque_blends_alpha_and_respects_clip() {
        let mut source = tiny_skia::Pixmap::new(3, 1).unwrap();
        source.pixels_mut()[0] = tiny_skia::ColorU8::from_rgba(200, 0, 0, 255).premultiply();
        source.pixels_mut()[1] = tiny_skia::ColorU8::from_rgba(0, 200, 0, 128).premultiply();
        source.pixels_mut()[2] = tiny_skia::ColorU8::from_rgba(0, 0, 200, 255).premultiply();

        let mut canvas = Canvas::new(4, 1);
        canvas.fill([0, 0, 100, 255]);
        canvas.push_clip(0.0, 0.0, 3.0, 1.0);
        canvas.blit_image(1.0, 0.0, source.as_ref());
        canvas.pop_clip();

        assert_eq!(&canvas.pixels[0..4], &[0, 0, 100, 255], "left untouched");
        assert_eq!(&canvas.pixels[4..8], &[200, 0, 0, 255], "opaque copied");
        let blended = &canvas.pixels[8..12];
        assert!(blended[1] > 90, "semi-transparent green blended in");
        assert!(blended[2] > 40, "background blue survives under alpha");
        assert_eq!(
            &canvas.pixels[12..16],
            &[0, 0, 100, 255],
            "clip stops the last source pixel"
        );
    }

    #[test]
    fn blend_mask_clips_out_of_bounds_positions() {
        let mut canvas = Canvas::new(2, 2);
        canvas.blend_mask(-1, -1, 3, 3, &[255; 9], [10, 20, 30, 255], 0, 0.0);
        assert_eq!(&canvas.pixels[0..4], &[10, 20, 30, 255]);
    }

    #[test]
    fn gradient_fill_fades_along_its_axis_and_respects_the_silhouette() {
        let mut canvas = Canvas::new(100, 100);
        canvas.fill([255, 255, 255, 255]);
        let gradient = pixel_core::LinearGradient {
            from: (0.0, 0.0),
            to: (1.0, 0.0),
            stops: vec![(0.0, [93, 156, 255, 200]), (1.0, [93, 156, 255, 0])],
        };
        canvas.fill_rounded_rect_gradient(10.0, 10.0, 60.0, 60.0, [12.0; 4], &gradient);
        // over white, the red channel dips where the blue lands
        let red = |x: u32, y: u32| canvas.pixels[((y * 100 + x) * 4) as usize];
        assert!(red(11, 40) < 200, "start edge barely tinted: {}", red(11, 40));
        assert!(red(11, 40) < red(30, 40), "{} !< {}", red(11, 40), red(30, 40));
        assert!(red(30, 40) < red(60, 40), "{} !< {}", red(30, 40), red(60, 40));
        assert_eq!(red(80, 40), 255, "painted outside the rect");
        assert_eq!(red(11, 11), 255, "painted outside the rounded corner");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_copied_fill_replaces_what_is_beneath_with_its_own_translucent_color() {
        let mut canvas = Canvas::new(20, 20);
        canvas.fill([200, 0, 0, 255]);
        canvas.fill_rounded_rect_blended(5.0, 5.0, 10.0, 10.0, [0.0; 4], &pixel_core::Paint::Solid([0, 0, 255, 128]), pixel_core::BlendMode::Source);
        let at = |x: usize, y: usize| canvas.pixels[(y * 20 + x) * 4..][..4].to_vec();
        assert_eq!(at(10, 10), [0, 0, 128, 128], "the fill's own colour and alpha, premultiplied");
        assert_eq!(at(2, 2), [200, 0, 0, 255], "pixels outside the fill are untouched");
        let mut rounded = Canvas::new(20, 20);
        rounded.fill([200, 0, 0, 255]);
        rounded.fill_rounded_rect_blended(5.0, 5.0, 10.0, 10.0, [4.0; 4], &pixel_core::Paint::Solid([0, 0, 255, 128]), pixel_core::BlendMode::Source);
        let at = |x: usize, y: usize| rounded.pixels[(y * 20 + x) * 4..][..4].to_vec();
        assert_eq!(at(10, 10), [0, 0, 128, 128]);
        assert_eq!(at(5, 5), [200, 0, 0, 255], "the corner outside the rounded shape keeps what was beneath");
    }

    #[test]
    fn a_copied_rounded_fill_cut_through_its_corner_matches_the_same_rows_of_an_uncut_one() {
        let draw = |clip: Option<(f32, f32, f32, f32)>| {
            let mut canvas = Canvas::new(100, 80);
            canvas.fill([30, 30, 30, 255]);
            if let Some((x, y, w, h)) = clip {
                canvas.push_clip(x, y, w, h);
            }
            canvas.fill_rounded_rect_blended(10.0, 10.0, 70.0, 60.0, [12.0; 4], &pixel_core::Paint::Solid([230, 230, 230, 40]), pixel_core::BlendMode::Source);
            canvas
        };
        let uncut = draw(None);
        let cut = draw(Some((0.0, 13.0, 100.0, 20.0)));
        let rows = 13 * 100 * 4..33 * 100 * 4;
        assert_eq!(cut.pixels[rows.clone()], uncut.pixels[rows]);
    }

    #[test]
    fn borrowed_glyphs_follow_the_cell_grid() {
        let font = pixel_core::fonts::Font::single(fontdue::Font::from_bytes(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf").as_slice(), fontdue::FontSettings::default()).unwrap());
        let cell = measure_text(&font, "a", 20.0);
        assert_eq!(measure_text(&font, "ᗜ", 20.0), cell);
        assert_eq!(measure_text(&font, "漢", 20.0), cell * 2.0);
        assert_eq!(measure_text(&font, "🙂", 20.0), cell * 2.0);
        assert_eq!(measure_text(&font, "o\u{361}", 20.0), cell);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn emoji_draw_in_colour_regardless_of_text_colour() {
        let font = pixel_core::fonts::Font::single(fontdue::Font::from_bytes(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf").as_slice(), fontdue::FontSettings::default()).unwrap());
        let mut canvas = Canvas::new(40, 40);
        canvas.draw_text(&font, "🙂", 4, 30, 24.0, [255, 255, 255, 255]);
        let yellowish = canvas.pixels.chunks_exact(4).any(|p| p[0] > 150 && p[1] > 100 && p[2] < 80);
        assert!(yellowish, "emoji drew without its own colours");
    }
}
