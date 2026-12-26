use std::collections::{HashMap, HashSet};

use pixel_core::PxRect;
use pixel_core::fonts::Font;
use pixel_core::scene::{Item, Op, ShaderRun};
use pixel_core::shader::{ShaderCell, ShaderPixels, ShaderSource};
use pixel_core::shader::Picture;
use pixel_core::surfaces::Rect;
use pixel_core::shader::{BlockInput, BlockOutput, EmitOutput};

use crate::canvas::Canvas;
use crate::draw::Painter;

// Below this many pixels a picture is drawn on one thread; above it, bands of rows are drawn on several.
const PARALLEL_PICTURE_PIXELS: usize = 64 * 1024;

#[derive(PartialEq)]
enum Source {
    Ops(Vec<Op>),
    Item(Box<Item>),
    Scene,
}

pub(crate) struct Pass<'a> {
    pub root: &'a Item,
    pub fonts: &'a [Font],
    pub host_surfaces: bool,
    pub size: (u32, u32),
    pub clear: pixel_core::Color,
    // What changed in the view this frame; `None` when everything may have.
    pub changed: Option<&'a [Rect]>,
}

#[derive(PartialEq)]
enum Prim {
    Tile { x: i32, y: i32, block: usize, tint: [f32; 4], solid: f32, alpha: f32 },
    Square { x: i32, y: i32, side: i32, color: [u8; 3], coverage: u8 },
    Pixel { x: i32, y: i32, color: [u8; 3], coverage: u8 },
}

// Everything besides the source pixels that a frame of a program reads. While these and the source stay the same, the
// last frame's output is still right.
#[derive(PartialEq)]
struct Inputs {
    program: usize,
    params: Vec<pixel_core::shader::ShaderValue>,
    t: Option<u32>,
    view: (u32, u32),
    region: (i32, i32, u32, u32),
    font: u32,
    cells: Vec<ShaderCell>,
}

// The scene as drawn under a span that reads its cells: premultiplied pixels kept only inside its cells, and which
// capture pixels those cells cover.
#[derive(PartialEq)]
struct Drawn {
    pixels: Vec<u8>,
    inside: Vec<bool>,
}

pub(crate) struct Entry {
    source: Source,
    region: (i32, i32, u32, u32),
    block: u32,
    capture: (i32, i32, u32, u32),
    pixels: Vec<u8>,
    drawn: Option<Drawn>,
    inputs: Option<Inputs>,
    clear: [u8; 4],
    picture: Option<(Picture, Vec<u8>, bool)>,
    premultiplied: Vec<u32>,
    outputs: Vec<BlockOutput>,
    emits: Vec<EmitOutput>,
    blocks: Vec<BlockInput>,
    pub(crate) has_blocks: bool,
    unclipped: bool,
    prims: Option<Vec<Prim>>,
    bounds: Option<Rect>,
    seen: bool,
}

#[derive(Default)]
pub(crate) struct Shaders {
    entries: HashMap<u64, Entry>,
    path: Vec<u64>,
    leading: HashSet<u64>,
    scratch: Option<Canvas>,
    view_scratch: Option<Canvas>,
    outputs: Vec<BlockOutput>,
    emitted: Vec<EmitOutput>,
}

fn visible(alpha: f32, pos: [f32; 2]) -> bool {
    alpha > 0.0 && pos[0].is_finite() && pos[1].is_finite()
}

fn unit(v: f32) -> f32 {
    if v.is_nan() { 0.0 } else { v.clamp(0.0, 1.0) }
}

fn byte(v: f32) -> u8 {
    (unit(v) * 255.0 + 0.5) as u8
}

fn union(a: Option<Rect>, b: Option<Rect>) -> Option<Rect> {
    match (a, b) {
        (Some(a), Some(b)) => {
            let (x0, y0) = (a.x.min(b.x), a.y.min(b.y));
            let (x1, y1) = ((a.x + a.w).max(b.x + b.w), (a.y + a.h).max(b.y + b.h));
            Some(Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
        }
        (a, b) => a.or(b),
    }
}

// One pixel of a drawn block: its source pixel `px` (or the block's colour where that is clear) tinted and covered as
// the block's output says.
const BYTE_UNIT: [f32; 256] = {
    let mut table = [0.0; 256];
    let mut v = 0;
    while v < 256 {
        table[v] = v as f32 / 255.0;
        v += 1;
    }
    table
};

#[inline(always)]
fn tile_pixel(px: [u8; 4], src: [f32; 4], out: &BlockOutput) -> Option<([u8; 3], u8)> {
    let (mix, solid, alpha) = (unit(out.tint[3]), unit(out.solid), unit(out.alpha));
    let (base, pa) = match px[3] {
        0 => ([src[0], src[1], src[2]], 0.0),
        a => ([BYTE_UNIT[px[0] as usize], BYTE_UNIT[px[1] as usize], BYTE_UNIT[px[2] as usize]], BYTE_UNIT[a as usize]),
    };
    let coverage = byte((pa + (1.0 - pa) * solid) * alpha);
    (coverage > 0).then(|| ([0, 1, 2].map(|c| byte(base[c] + (out.tint[c] - base[c]) * mix)), coverage))
}

// A premultiplied picture pixel as straight colour, the way a source pixel reads.
fn straight(px: [u8; 4]) -> [u8; 4] {
    let a = u32::from(px[3]);
    if a == 0 || a == 255 {
        return if a == 0 { [0; 4] } else { px };
    }
    let s = |c: u8| ((u32::from(c) * 255 + a / 2) / a).min(255) as u8;
    [s(px[0]), s(px[1]), s(px[2]), px[3]]
}

fn premultiplied(color: pixel_core::Color) -> [u8; 4] {
    let alpha = u32::from(color[3]);
    let [r, g, b] = [0, 1, 2].map(|c| ((u32::from(color[c]) * alpha + 127) / 255) as u8);
    [r, g, b, color[3]]
}

#[inline(always)]
fn grow(bounds: &mut Option<(i32, i32, i32, i32)>, x: i32, y: i32, w: i32, h: i32) {
    *bounds = Some(match *bounds {
        None => (x, y, x + w, y + h),
        Some((x0, y0, x1, y1)) => (x0.min(x), y0.min(y), x1.max(x + w), y1.max(y + h)),
    });
}

fn clipped(bounds: (i32, i32, i32, i32), clip: PxRect) -> Option<Rect> {
    let x0 = bounds.0.max(clip.x.floor() as i32).max(0);
    let y0 = bounds.1.max(clip.y.floor() as i32).max(0);
    let x1 = bounds.2.min((clip.x + clip.w).ceil() as i32);
    let y1 = bounds.3.min((clip.y + clip.h).ceil() as i32);
    (x1 > x0 && y1 > y0).then(|| Rect { x: x0 as u32, y: y0 as u32, w: (x1 - x0) as u32, h: (y1 - y0) as u32 })
}

// Finds the character a block belongs to: the cell holding the point, else the nearest cell on the same line.
// Points are asked for left to right along a row, so each line keeps a cursor that only moves right.
struct Owners<'a> {
    cells: &'a [ShaderCell],
    lines: Vec<(f32, f32, Vec<usize>)>,
}

impl<'a> Owners<'a> {
    fn of(cells: &'a [ShaderCell]) -> Self {
        let mut lines: Vec<(f32, f32, Vec<usize>)> = Vec::new();
        for (k, c) in cells.iter().enumerate() {
            match lines.iter_mut().find(|(y, h, _)| *y == c.y && *h == c.h) {
                Some((_, _, members)) => members.push(k),
                None => lines.push((c.y, c.h, vec![k])),
            }
        }
        for (_, _, members) in &mut lines {
            members.sort_by(|&a, &b| cells[a].x.total_cmp(&cells[b].x));
        }
        Self { cells, lines }
    }

    fn row(&self, y: f32) -> &[usize] {
        self.lines.iter().find(|(top, h, _)| y >= *top && y < top + h).map_or(&[], |(_, _, members)| members)
    }

    fn owner(&self, members: &[usize], cursor: &mut usize, x: f32) -> i32 {
        let cells = self.cells;
        while *cursor < members.len() && cells[members[*cursor]].x + cells[members[*cursor]].w <= x {
            *cursor += 1;
        }
        let at = *cursor;
        if let Some(&k) = members.get(at)
            && x >= cells[k].x
        {
            return k as i32;
        }
        let distance = |k: usize| (cells[k].x + cells[k].w / 2.0 - x).abs();
        members[at.saturating_sub(1)..(at + 1).min(members.len())].iter().copied().min_by(|&a, &b| distance(a).total_cmp(&distance(b))).map_or(-1, |k| k as i32)
    }
}

impl Entry {
    // Whether a point in region coordinates is inside the span's own cells, for a source read from the drawn scene.
    #[inline(always)]
    fn in_cells(&self, x: i32, y: i32) -> bool {
        let Some(Drawn { inside, .. }) = &self.drawn else { return false };
        let (cx, cy, cw, ch) = self.capture;
        let (x, y) = (x - cx, y - cy);
        x >= 0 && y >= 0 && x < cw as i32 && y < ch as i32 && inside[(y as u32 * cw + x as u32) as usize]
    }

    #[inline(always)]
    fn covers(&self, x: i32, y: i32) -> bool {
        let Some(Drawn { inside, .. }) = &self.drawn.as_ref().filter(|_| !self.unclipped) else { return true };
        let (cx, cy, cw, ch) = self.capture;
        let (x, y) = (x - cx, y - cy);
        x >= 0 && y >= 0 && x < cw as i32 && y < ch as i32 && inside[(y as u32 * cw + x as u32) as usize]
    }

    #[inline(always)]
    fn pixel(&self, x: i32, y: i32) -> [u8; 4] {
        let (cx, cy, cw, ch) = self.capture;
        let (x, y) = (x - cx, y - cy);
        if x < 0 || y < 0 || x >= cw as i32 || y >= ch as i32 {
            return [0; 4];
        }
        let o = ((y as u32 * cw + x as u32) * 4) as usize;
        match &self.picture {
            Some((_, picture, _)) => straight([picture[o], picture[o + 1], picture[o + 2], picture[o + 3]]),
            None => [self.pixels[o], self.pixels[o + 1], self.pixels[o + 2], self.pixels[o + 3]],
        }
    }
}

// The part of the region kept as source pixels, in region coordinates: everything up to one window size past each
// edge of the window, starting on the block grid. It bounds memory for huge regions.
fn capture_of(region: (i32, i32, u32, u32), block: u32, size: (u32, u32)) -> (i32, i32, u32, u32) {
    let (rx, ry, w, h) = region;
    let b = block.max(1) as i32;
    let (vw, vh) = (size.0 as i32, size.1 as i32);
    let start = |at: i32, from: i32| at + ((from - at).max(0) / b) * b;
    let (x0, y0) = (start(rx, -vw), start(ry, -vh));
    let (x1, y1) = ((rx + w as i32).min(2 * vw), (ry + h as i32).min(2 * vh));
    (x0 - rx, y0 - ry, (x1 - x0).max(0) as u32, (y1 - y0).max(0) as u32)
}

// The part of the region on screen, in region coordinates. A source read from the drawn scene only exists there.
fn capture_in_view(region: (i32, i32, u32, u32), size: (u32, u32)) -> (i32, i32, u32, u32) {
    let (rx, ry, w, h) = region;
    let (x0, y0) = (rx.max(0), ry.max(0));
    let (x1, y1) = ((rx + w as i32).min(size.0 as i32), (ry + h as i32).min(size.1 as i32));
    (x0 - rx, y0 - ry, (x1 - x0).max(0) as u32, (y1 - y0).max(0) as u32)
}

// A source read from the drawn scene has a block at every position of its region, clear ones included, so a program
// can gather into places that had nothing drawn; other sources only have blocks where they have ink.
fn blocks_of(pixels: &[u8], region: (i32, i32, u32, u32), capture: (i32, i32, u32, u32), block: u32, cells: &[ShaderCell], every: bool) -> Vec<BlockInput> {
    blocks_in(pixels, |px| px, region, capture, block, cells, every, |_, cols| cols)
}

// The block columns of a row whose `home · across` is in the picture's band, found by bisection because that value only
// grows (or only shrinks) along a row.
fn band_cols(picture: &Picture, row_y: f32, b: u32, cols: std::ops::Range<u32>) -> std::ops::Range<u32> {
    let [ax, ay] = picture.across;
    let [lo, hi] = picture.band;
    let v = |c: u32| (c * b) as f32 * ax + row_y * ay;
    let first = |pred: &dyn Fn(u32) -> bool| {
        let (mut a, mut z) = (cols.start, cols.end);
        while a < z {
            let mid = a + (z - a) / 2;
            if pred(mid) { z = mid } else { a = mid + 1 }
        }
        a
    };
    let (start, end) = if ax > 0.0 {
        (first(&|c| v(c) >= lo), first(&|c| v(c).partial_cmp(&hi).is_none_or(|o| o != std::cmp::Ordering::Less)))
    } else if ax < 0.0 {
        (first(&|c| v(c) < hi), first(&|c| v(c).partial_cmp(&lo).is_none_or(|o| o == std::cmp::Ordering::Less)))
    } else if picture.in_band([(cols.start * b) as f32, row_y]) {
        (cols.start, cols.end)
    } else {
        (cols.start, cols.start)
    };
    start..end.max(start)
}

#[allow(clippy::too_many_arguments)]
fn blocks_in(pixels: &[u8], read: fn([u8; 4]) -> [u8; 4], region: (i32, i32, u32, u32), capture: (i32, i32, u32, u32), block: u32, cells: &[ShaderCell], every: bool, cols_of: impl Fn(u32, std::ops::Range<u32>) -> std::ops::Range<u32>) -> Vec<BlockInput> {
    let (_, _, w, h) = region;
    let (cw, ch) = (capture.2, capture.3);
    let at = |x: u32, y: u32| -> [u8; 4] {
        let (x, y) = (x as i32 - capture.0, y as i32 - capture.1);
        if x < 0 || y < 0 || x >= cw as i32 || y >= ch as i32 {
            return [0; 4];
        }
        let o = ((y as u32 * cw + x as u32) * 4) as usize;
        read([pixels[o], pixels[o + 1], pixels[o + 2], pixels[o + 3]])
    };
    let owners = Owners::of(cells);
    let b = block.max(1);
    let mut blocks = Vec::new();
    let (first_col, first_row) = (capture.0 as u32 / b, capture.1 as u32 / b);
    for row in first_row..(capture.1 as u32 + ch).min(h).div_ceil(b) {
        let members = owners.row((row * b) as f32 + b as f32 / 2.0);
        let mut cursor = 0;
        for col in cols_of(row, first_col..(capture.0 as u32 + cw).min(w).div_ceil(b)) {
            let src = if b == 1 {
                let px = at(col, row);
                (every || px[3] > 0).then(|| [0, 1, 2, 3].map(|c| f32::from(px[c]) / 255.0))
            } else {
                let (mut sum, mut r, mut g, mut bl) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
                for y in row * b..(row * b + b).min(h) {
                    for x in col * b..(col * b + b).min(w) {
                        let px = at(x, y);
                        let a = f32::from(px[3]) / 255.0;
                        if a > 0.0 {
                            sum += a;
                            r += a * (f32::from(px[0]) / 255.0);
                            g += a * (f32::from(px[1]) / 255.0);
                            bl += a * (f32::from(px[2]) / 255.0);
                        }
                    }
                }
                if sum > 0.0 { Some([r / sum, g / sum, bl / sum, sum / (b * b) as f32]) } else { every.then_some([0.0; 4]) }
            };
            if let Some(src) = src {
                let char = owners.owner(members, &mut cursor, (col * b) as f32 + b as f32 / 2.0);
                blocks.push(BlockInput { col, row, src, char });
            }
        }
    }
    blocks
}

fn moved_rect(r: PxRect, dx: f32, dy: f32) -> PxRect {
    PxRect { x: r.x + dx, y: r.y + dy, ..r }
}

fn moved_op(op: &Op, dx: f32, dy: f32) -> Op {
    let mut op = op.clone();
    let shift = |r: &mut PxRect| *r = moved_rect(*r, dx, dy);
    match &mut op {
        Op::Rect { rect, .. } | Op::Gradient { rect, .. } | Op::Blend { rect, .. } | Op::Border { rect, .. } | Op::Rule { rect, .. } | Op::Selection { rect, .. } | Op::Clip(rect) => shift(rect),
        Op::Text(text) => {
            text.x += dx;
            text.top += dy;
        }
        Op::Image(image) => shift(&mut image.rect),
        Op::Surface(surface) => shift(&mut surface.rect),
        Op::Icon(icon) => shift(&mut icon.rect),
        Op::Caret(caret) => shift(&mut caret.rect),
        Op::Scrollbar(bar) => {
            shift(&mut bar.thumb.0);
            if let Some((track, _)) = &mut bar.track {
                shift(track);
            }
        }
        Op::Unclip => {}
        Op::Shader(run) => {
            shift(&mut run.region);
            run.source = run.source.iter().map(|op| moved_op(op, dx, dy)).collect();
        }
    }
    op
}

pub(crate) fn moved_item(item: &Item, dx: f32, dy: f32) -> Item {
    shifted_item(item, dx, dy, false)
}

pub(crate) fn shifted_item(item: &Item, dx: f32, dy: f32, keep_shaders: bool) -> Item {
    let ops = |ops: &[Op]| ops.iter().map(|op| moved_op(op, dx, dy)).collect();
    Item {
        bounds: moved_rect(item.bounds, dx, dy),
        extent: moved_rect(item.extent, dx, dy),
        ops: ops(&item.ops),
        inner: ops(&item.inner),
        after: ops(&item.after),
        children: item.children.iter().map(|child| std::sync::Arc::new(shifted_item(child, dx, dy, keep_shaders))).collect(),
        shader: if keep_shaders {
            item.shader.as_ref().map(|run| {
                let mut run = run.clone();
                run.region = moved_rect(run.region, dx, dy);
                run.source = run.source.iter().map(|op| moved_op(op, dx, dy)).collect();
                run
            })
        } else {
            None
        },
        ..item.clone()
    }
}

impl Shaders {
    pub(crate) fn leads_to_output(&self, node: u64) -> bool {
        self.leading.contains(&node)
    }

    pub(crate) fn live(&self, key: u64) -> Option<&Entry> {
        self.entries.get(&key).filter(|e| e.prims.is_some())
    }

    pub(crate) fn prepare(&mut self, pass: &Pass<'_>) -> Vec<Rect> {
        for entry in self.entries.values_mut() {
            entry.seen = false;
        }
        self.leading.clear();
        self.path.clear();
        let mut damage = Vec::new();
        let view = PxRect { x: 0.0, y: 0.0, w: pass.size.0 as f32, h: pass.size.1 as f32 };
        self.walk(pass.root, view, pass, &mut damage);
        self.entries.retain(|_, entry| {
            if !entry.seen {
                damage.extend(entry.bounds);
            }
            entry.seen
        });
        damage
    }

    fn walk(&mut self, item: &Item, clip: PxRect, pass: &Pass<'_>, damage: &mut Vec<Rect>) {
        self.path.push(item.node);
        self.walk_inside(item, clip, pass, damage);
        self.path.pop();
    }

    fn walk_inside(&mut self, item: &Item, clip: PxRect, pass: &Pass<'_>, damage: &mut Vec<Rect>) {
        if let Some(run) = &item.shader {
            let source = Source::Item(Box::new(Item { shader: None, ..item.clone() }));
            self.run(run, source, clip, pass, damage);
        }
        let inner = if item.clips { clip.intersect(item.bounds) } else { clip };
        self.ops(&item.ops, clip, pass, damage);
        self.ops(&item.inner, inner, pass, damage);
        for child in &item.children {
            self.walk(child, inner, pass, damage);
        }
        self.ops(&item.after, inner, pass, damage);
    }

    fn ops(&mut self, ops: &[Op], base: PxRect, pass: &Pass<'_>, damage: &mut Vec<Rect>) {
        let mut stack = vec![base];
        for op in ops {
            match op {
                Op::Clip(rect) => stack.push(stack.last().copied().unwrap_or(base).intersect(*rect)),
                Op::Unclip => {
                    if stack.len() > 1 {
                        stack.pop();
                    }
                }
                Op::Shader(run) => {
                    let at = stack.last().copied().unwrap_or(base);
                    let source = if run.reads == ShaderSource::Cells { Source::Scene } else { Source::Ops(run.source.clone()) };
                    self.run(run, source, at, pass, damage);
                }
                _ => {}
            }
        }
    }

    fn run(&mut self, run: &ShaderRun, source: Source, clip: PxRect, pass: &Pass<'_>, damage: &mut Vec<Rect>) {
        let size = pass.size;
        let block = run.frame().block_size();
        let [ox, oy] = run.origin();
        let region = (ox as i32, oy as i32, run.region.w.max(0.0) as u32, run.region.h.max(0.0) as u32);
        let scene = source == Source::Scene;
        let capture = if scene { capture_in_view(region, size) } else { capture_of(region, block, size) };
        let placed = self.entries.get(&run.key).is_some_and(|e| e.source == source && e.region == region && e.block == block && e.capture == capture);
        let view_capture = Rect { x: (region.0 + capture.0).max(0) as u32, y: (region.1 + capture.1).max(0) as u32, w: capture.2, h: capture.3 };
        let under_changed = pass.changed.is_none_or(|changed| changed.iter().any(|r| r.intersects(view_capture)));
        let drawn = (scene && (!placed || under_changed)).then(|| self.render_scene(run, region, capture, pass));
        let stale = !placed || drawn.as_ref().is_some_and(|drawn| self.entries.get(&run.key).is_none_or(|e| e.drawn.as_ref() != Some(drawn)));
        if stale {
            let (pixels, blocks) = self.render(&source, run, region, capture, block, pass, drawn.as_ref());
            let previous = self.entries.remove(&run.key).and_then(|e| e.bounds);
            self.entries.insert(run.key, Entry { source, region, block, capture, pixels, drawn, inputs: None, clear: premultiplied(pass.clear), picture: None, premultiplied: Vec::new(), outputs: Vec::new(), emits: Vec::new(), blocks, has_blocks: false, unclipped: false, prims: None, bounds: previous, seen: true });
        }
        let entry = self.entries.get_mut(&run.key).expect("entry was just made");
        let inputs = Inputs {
            program: std::sync::Arc::as_ptr(&run.program.0) as usize,
            params: run.params.clone(),
            t: run.program.0.is_animated().then(|| run.t.to_bits()),
            view: size,
            region,
            font: run.font.to_bits(),
            cells: run.cells.clone(),
        };
        if !stale && !run.ended && entry.prims.is_some() && entry.unclipped == run.unclipped && entry.inputs.as_ref() == Some(&inputs) {
            entry.seen = true;
            self.leading.extend(self.path.iter().copied());
            return;
        }
        entry.inputs = Some(inputs);
        let pixels = ShaderPixels { rgba: &entry.pixels, x: entry.capture.0, y: entry.capture.1, width: entry.capture.2, height: entry.capture.3 };
        let mut frame = run.frame_over(Some(pixels), [size.0 as f32, size.1 as f32]);
        entry.seen = true;
        entry.unclipped = run.unclipped;
        entry.has_blocks = run.program.0.has_blocks() || run.program.0.has_picture();
        let stage = run.program.0.has_blocks();
        if !run.ended {
            self.leading.extend(self.path.iter().copied());
        }
        let running = !run.ended && !frame.ended() && region.2 > 0 && region.3 > 0;
        let mut bounds = None;
        let full = (region.0, region.1, region.2 as i32, region.3 as i32);
        let old = entry.prims.take();
        let picture = if running { frame.picture() } else { None };
        let old_picture = entry.picture.take();
        if let Some(picture) = picture {
            let mut drawn = old_picture.as_ref().map_or_else(Vec::new, |(_, buffer, _)| Vec::with_capacity(buffer.len()));
            let source = ShaderPixels { rgba: &entry.pixels, x: entry.capture.0, y: entry.capture.1, width: entry.capture.2, height: entry.capture.3 };
            if entry.premultiplied.len() != (entry.capture.2 as usize + 1) * entry.capture.3 as usize {
                entry.premultiplied = source.premultiplied();
            }
            let premultiplied = &entry.premultiplied;
            let (cw, ch) = (entry.capture.2 as usize, entry.capture.3 as usize);
            drawn.resize(cw * ch * 4, 0);
            let (size, area) = ([region.2 as f32, region.3 as f32], entry.capture);
            pixel_core::parallel::row_bands(&mut drawn, cw * 4, ch, cw, PARALLEL_PICTURE_PIXELS, |rows, first, count| source.draw_picture_rows(premultiplied, &picture, size, area, first as u32..(first + count) as u32, rows), |_, _| ());
            entry.blocks = if stage { blocks_in(&drawn, straight, region, entry.capture, block, &run.cells, true, |row, cols| band_cols(&picture, (row * block.max(1)) as f32, block.max(1), cols)) } else { Vec::new() };
            entry.picture = Some((picture, drawn, stage));
        }
        let same_picture = match (&old_picture, &entry.picture) {
            (Some((a, x, _)), Some((b, y, _))) => a == b && x == y,
            (None, None) => true,
            _ => false,
        };
        if running {
            self.outputs.clear();
            if stage {
                frame.blocks(&entry.blocks, &mut self.outputs);
            }
            self.emitted.clear();
            frame.emits(&mut self.emitted);
            if !stale && old.is_some() && same_picture && self.outputs == entry.outputs && self.emitted == entry.emits {
                entry.prims = old;
                return;
            }
            let mut prims = Vec::with_capacity(old.as_ref().map_or(0, Vec::len));
            if entry.picture.is_some() {
                grow(&mut bounds, full.0, full.1, full.2, full.3);
            }
            if stage {
                prims.reserve(self.outputs.len());
                for (k, out) in self.outputs.iter().enumerate() {
                    if !visible(out.alpha, out.pos) {
                        continue;
                    }
                    let (x, y) = (region.0 + out.pos[0].floor() as i32, region.1 + out.pos[1].floor() as i32);
                    if block == 1 {
                        if !entry.covers(x - region.0, y - region.1) {
                            continue;
                        }
                        let input = &entry.blocks[k];
                        if let Some((color, coverage)) = tile_pixel(entry.pixel(input.col as i32, input.row as i32), input.src, out) {
                            grow(&mut bounds, x, y, 1, 1);
                            prims.push(Prim::Pixel { x, y, color, coverage });
                        }
                        continue;
                    }
                    grow(&mut bounds, x, y, block as i32, block as i32);
                    prims.push(Prim::Tile { x, y, block: k, tint: out.tint, solid: out.solid, alpha: out.alpha });
                }
            } else {
                grow(&mut bounds, full.0, full.1, full.2, full.3);
            }
            let sprites = run.program.0.sprites();
            for out in &self.emitted {
                if !visible(out.alpha, out.pos) {
                    continue;
                }
                let side = (out.side + 0.5).floor().min(256.0);
                if side.is_nan() || side <= 0.0 {
                    continue;
                }
                let side = side as i32;
                let (x, y) = (region.0 + out.pos[0].floor() as i32, region.1 + out.pos[1].floor() as i32);
                let shape = out.shape.trunc();
                if shape >= 1.0 && shape <= sprites.len() as f32 {
                    let index = shape as usize - 1;
                    let sprite = &sprites[index];
                    let frames = sprite.frames.len() as f32;
                    let pick = if out.frame.is_finite() { out.frame.trunc().rem_euclid(frames) as usize } else { 0 };
                    for (at, &entry_index) in sprite.frames[pick.min(sprite.frames.len() - 1)].iter().enumerate() {
                        if entry_index == 0 {
                            continue;
                        }
                        let paint = frame.palette(index, entry_index as usize - 1);
                        let mix = unit(out.tint[3]);
                        let color = [0, 1, 2].map(|c| byte(paint[c] + (out.tint[c] - paint[c]) * mix));
                        let coverage = byte(unit(paint[3]) * unit(out.alpha));
                        if coverage == 0 {
                            continue;
                        }
                        let (px, py) = (x + (at % sprite.width) as i32 * side, y + (at / sprite.width) as i32 * side);
                        grow(&mut bounds, px, py, side, side);
                        prims.push(Prim::Square { x: px, y: py, side, color, coverage });
                    }
                } else {
                    let coverage = byte(unit(out.color[3]) * unit(out.alpha));
                    if coverage == 0 {
                        continue;
                    }
                    grow(&mut bounds, x, y, side, side);
                    prims.push(Prim::Square { x, y, side, color: [0, 1, 2].map(|c| byte(out.color[c])), coverage });
                }
            }
            entry.prims = Some(prims);
            std::mem::swap(&mut entry.outputs, &mut self.outputs);
            std::mem::swap(&mut entry.emits, &mut self.emitted);
        } else {
            entry.prims = None;
            grow(&mut bounds, full.0, full.1, full.2, full.3);
        }
        let view = PxRect { x: 0.0, y: 0.0, w: size.0 as f32, h: size.1 as f32 };
        let clip = if run.unclipped { view } else { clip.intersect(view) };
        let clip = if entry.drawn.is_some() && !run.unclipped { clip.intersect(run.region) } else { clip };
        let now = bounds.and_then(|b| clipped(b, clip));
        let repeated = !stale && old.is_some() && same_picture && old == entry.prims && now == entry.bounds;
        if !repeated && let Some(rect) = union(entry.bounds, now) {
            damage.push(rect);
        }
        entry.bounds = now;
    }

    // Paints the source shifted so the capture starts at the scratch canvas's corner, so content outside the window is
    // captured too. A source that reads its cells comes already drawn.
    #[allow(clippy::too_many_arguments)]
    fn render(&mut self, source: &Source, run: &ShaderRun, region: (i32, i32, u32, u32), capture: (i32, i32, u32, u32), block: u32, pass: &Pass<'_>, drawn: Option<&Drawn>) -> (Vec<u8>, Vec<BlockInput>) {
        let (cw, ch) = (capture.2, capture.3);
        let (x0, y0) = (region.0 + capture.0, region.1 + capture.1);
        if cw == 0 || ch == 0 {
            return (Vec::new(), Vec::new());
        }
        let mut pixels = match (source, drawn) {
            (Source::Scene, Some(drawn)) => drawn.pixels.clone(),
            (Source::Ops(_) | Source::Item(_) | Source::Scene, _) => {
                let scratch = self.scratch.get_or_insert_with(|| Canvas::new(cw, ch));
                if (scratch.width, scratch.height) != (cw, ch) {
                    *scratch = Canvas::new(cw, ch);
                } else {
                    scratch.clear_area(0, 0, cw, ch);
                }
                let (dx, dy) = (-x0 as f32, -y0 as f32);
                let mut painter = Painter { canvas: scratch, fonts: pass.fonts, host_surfaces: pass.host_surfaces, occluders: Vec::new(), only: None, shaders: None, halt: None, halted: false };
                match source {
                    Source::Ops(ops) => ops.iter().for_each(|op| painter.op(&moved_op(op, dx, dy))),
                    Source::Item(item) => painter.item(&moved_item(item, dx, dy), None),
                    Source::Scene => {}
                }
                scratch.pixels.clone()
            }
        };
        for px in pixels.chunks_exact_mut(4) {
            let a = u32::from(px[3]);
            if a == 255 {
                continue;
            }
            for c in &mut px[..3] {
                *c = if a == 0 { 0 } else { ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8 };
            }
        }
        let blocks = if run.program.0.has_picture() { Vec::new() } else { blocks_of(&pixels, region, capture, block, &run.cells, *source == Source::Scene) };
        (pixels, blocks)
    }

    // Paints the whole scene into a view-sized canvas over the capture, stopping right after the span's own text, then
    // keeps only the pixels inside the span's cells.
    fn render_scene(&mut self, run: &ShaderRun, region: (i32, i32, u32, u32), capture: (i32, i32, u32, u32), pass: &Pass<'_>) -> Drawn {
        let (cw, ch) = (capture.2, capture.3);
        let (x0, y0) = (region.0 + capture.0, region.1 + capture.1);
        if cw == 0 || ch == 0 {
            return Drawn { pixels: Vec::new(), inside: Vec::new() };
        }
        let mut canvas = self.view_scratch.take().filter(|c| (c.width, c.height) == pass.size).unwrap_or_else(|| Canvas::new(pass.size.0, pass.size.1));
        canvas.clear_area(x0, y0, cw, ch);
        canvas.push_clip(x0 as f32, y0 as f32, cw as f32, ch as f32);
        let only = PxRect { x: x0 as f32, y: y0 as f32, w: cw as f32, h: ch as f32 };
        let mut painter = Painter { canvas: &mut canvas, fonts: pass.fonts, host_surfaces: pass.host_surfaces, occluders: Vec::new(), only: Some(only), shaders: Some(&*self), halt: Some(run.key), halted: false };
        painter.item(pass.root, None);
        canvas.reset_clips();
        let mut inside = vec![false; (cw * ch) as usize];
        let edge = |v: f32, from: i32, limit: u32| ((v + 0.5).floor() as i32 - from).clamp(0, limit as i32) as u32;
        for cell in run.cells.iter().chain(&run.breaks) {
            let (cx0, cx1) = (edge(cell.x, capture.0, cw), edge(cell.x + cell.w, capture.0, cw));
            for y in edge(cell.y, capture.1, ch)..edge(cell.y + cell.h, capture.1, ch) {
                inside[(y * cw + cx0) as usize..(y * cw + cx1.max(cx0)) as usize].fill(true);
            }
        }
        let mut pixels = vec![0u8; (cw * ch * 4) as usize];
        for y in 0..ch {
            let from = (((y0 as u32 + y) * canvas.width + x0 as u32) * 4) as usize;
            let row = (y * cw) as usize;
            for (x, _) in inside[row..row + cw as usize].iter().enumerate().filter(|(_, inside)| **inside) {
                let (at, i) = ((row + x) * 4, from + x * 4);
                pixels[at..at + 4].copy_from_slice(&canvas.pixels[i..i + 4]);
            }
        }
        self.view_scratch = Some(canvas);
        Drawn { pixels, inside }
    }

    pub(crate) fn composite(&self, entry: &Entry, canvas: &mut Canvas) {
        if entry.unclipped {
            canvas.outermost_clip(|canvas| self.draw(entry, canvas));
        } else {
            self.draw(entry, canvas);
        }
    }

    fn draw(&self, entry: &Entry, canvas: &mut Canvas) {
        let Some(prims) = &entry.prims else { return };
        if entry.drawn.is_some() {
            let (x0, y0, w, h) = entry.region;
            if !entry.unclipped {
                canvas.push_clip(x0 as f32, y0 as f32, w as f32, h as f32);
            }
            self.draw_picture(entry, canvas);
            self.draw_prims(entry, prims, canvas);
            if !entry.unclipped {
                canvas.pop_clip();
            }
            return;
        }
        self.draw_picture(entry, canvas);
        self.draw_prims(entry, prims, canvas);
    }

    // Draws the picture pixel by pixel, leaving out the blocks the blocks stage drew itself, a band of rows per thread.
    fn draw_picture(&self, entry: &Entry, canvas: &mut Canvas) {
        let Some((picture, drawn, stage)) = &entry.picture else { return };
        let (cx, cy, cw, ch) = entry.capture;
        let b = entry.block.max(1);
        let (rx, ry) = (entry.region.0 + cx, entry.region.1 + cy);
        let inside = entry.drawn.as_ref().map(|d| &d.inside[..]);
        let cols = cx.max(0) as u32 / b..(cx.max(0) as u32 + cw).div_ceil(b);
        let (clip_x0, clip_y0, clip_x1, clip_y1) = canvas.clip_bounds();
        let (top, bottom) = (ry.max(clip_y0 as i32), (ry + ch as i32).min(clip_y1 as i32));
        let (left, right) = ((clip_x0 as i32 - rx).max(0), (clip_x1 as i32 - rx).min(cw as i32));
        if top >= bottom || left >= right || rx + left < 0 {
            return;
        }
        let stride = canvas.width as usize * 4;
        let rows = &mut canvas.pixels[top as usize * stride..bottom as usize * stride];
        let first_x = (rx + left) as usize * 4;
        pixel_core::parallel::row_bands(rows, stride, (bottom - top) as usize, (right - left) as usize, PARALLEL_PICTURE_PIXELS, |band, first, count| {
            for r in 0..count {
                let y = (top - ry) as u32 + (first + r) as u32;
                let row = (cy.max(0) as u32 + y) / b;
                let skip = if *stage {
                    let band = band_cols(picture, (row * b) as f32, b, cols.clone());
                    let px = |c: u32| ((c * b) as i32 - cx).clamp(0, cw as i32) as usize;
                    px(band.start).saturating_sub(left as usize)..px(band.end).saturating_sub(left as usize)
                } else {
                    0..0
                };
                let line = &drawn[(y * cw * 4) as usize + left as usize * 4..((y + 1) * cw * 4) as usize];
                let mask = inside.map(|m| &m[(y * cw) as usize + left as usize..((y + 1) * cw) as usize]);
                let dst = &mut band[r * stride + first_x..r * stride + first_x + (right - left) as usize * 4];
                crate::canvas::blend_picture_row(dst, line, 0..(right - left) as usize, skip, mask, entry.clear);
            }
        }, |_, _| ());
    }

    fn draw_prims(&self, entry: &Entry, prims: &[Prim], canvas: &mut Canvas) {
        let (_, _, w, h) = entry.region;
        let b = entry.block as i32;
        for prim in prims {
            match *prim {
                Prim::Tile { x, y, block, tint, solid, alpha } => {
                    let input = &entry.blocks[block];
                    let out = BlockOutput { pos: [0.0; 2], tint, solid, alpha };
                    for dy in 0..b {
                        for dx in 0..b {
                            let (sx, sy) = (input.col as i32 * b + dx, input.row as i32 * b + dy);
                            if !entry.covers(x + dx - entry.region.0, y + dy - entry.region.1) {
                                continue;
                            }
                            let px = if sx < w as i32 && sy < h as i32 { entry.pixel(sx, sy) } else { [0; 4] };
                            if let Some((color, coverage)) = tile_pixel(px, input.src, &out) {
                                if entry.in_cells(x + dx - entry.region.0, y + dy - entry.region.1) {
                                    canvas.set_pixel(x + dx, y + dy, entry.clear);
                                }
                                canvas.cover_pixel(x + dx, y + dy, color, coverage);
                            }
                        }
                    }
                }
                Prim::Pixel { x, y, color, coverage } => {
                    if entry.in_cells(x - entry.region.0, y - entry.region.1) {
                        canvas.set_pixel(x, y, entry.clear);
                    }
                    canvas.cover_pixel(x, y, color, coverage);
                }
                Prim::Square { x, y, side, color, coverage } => {
                    for dy in 0..side {
                        for dx in 0..side {
                            canvas.cover_pixel(x + dx, y + dy, color, coverage);
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn band_columns_are_the_blocks_whose_home_is_in_the_band() {
        for across in [[1.0, 0.8], [-1.0, 0.3], [0.0, 1.0], [0.37, -2.0], [f32::NAN, 1.0]] {
            for band in [[10.0, 25.5], [-40.0, -3.0], [f32::NEG_INFINITY, 7.0], [3.0, 3.0], [f32::NAN, 9.0]] {
                let picture = Picture { scale: [1.0, 1.0], pivot: [0.0, 0.0], band, across };
                for b in [1u32, 3] {
                    for row in 0..12u32 {
                        let got = band_cols(&picture, (row * b) as f32, b, 2..40);
                        let want: Vec<u32> = (2..40).filter(|&c| picture.in_band([(c * b) as f32, (row * b) as f32])).collect();
                        assert_eq!(got.collect::<Vec<_>>(), want, "across {across:?} band {band:?} block {b} row {row}");
                    }
                }
            }
        }
    }
}
