mod compile;
mod error;
mod lanes;
mod lex;
mod math;
mod parse;
mod vm;

pub use error::{CompileError, ErrorKind};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Type {
    Num,
    Vec2,
    Color,
}

impl Type {
    pub fn width(self) -> usize {
        match self {
            Type::Num => 1,
            Type::Vec2 => 2,
            Type::Color => 4,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Value {
    Num(f32),
    Vec2([f32; 2]),
    Color([f32; 4]),
}

impl Value {
    pub fn ty(&self) -> Type {
        match self {
            Value::Num(_) => Type::Num,
            Value::Vec2(_) => Type::Vec2,
            Value::Color(_) => Type::Color,
        }
    }

    fn numbers(&self) -> &[f32] {
        match self {
            Value::Num(v) => std::slice::from_ref(v),
            Value::Vec2(v) => v,
            Value::Color(v) => v,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Param {
    pub name: String,
    pub default: Value,
    reg: u16,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Sprite {
    pub name: String,
    pub width: usize,
    pub height: usize,
    // fixme: placeholder copy
    /// One entry per pixel, row by row: 0 is transparent, k is palette entry k - 1.
    pub frames: Vec<Vec<u8>>,
    palette: Vec<[u16; 4]>,
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Cell {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Clone, Debug)]
struct Stage {
    wide: lanes::Wide,
}

#[derive(Clone, Debug)]
pub struct Program {
    init: Box<vm::Regs>,
    top: Vec<vm::Op>,
    blocks: Option<Stage>,
    emit: Option<Stage>,
    emit_count: u32,
    params: Vec<Param>,
    sprites: Vec<Sprite>,
    has_dur: bool,
    animated: bool,
    has_picture: bool,
}

pub struct Source<'a> {
    pub t: f32,
    pub size: [f32; 2],
    pub font: f32,
    // fixme: placeholder copy
    /// Where the region's top-left pixel is in the view, and the view's size, both in device pixels.
    pub origin: [f32; 2],
    pub view: [f32; 2],
    pub cells: &'a [Cell],
    // fixme: placeholder copy
    /// One value per param, in declaration order; see `Program::params`.
    pub params: &'a [Value],
    pub pixels: Option<Pixels<'a>>,
}

// The source as straight 8-bit RGBA rows, placed at `x`, `y` in region coordinates. Pixels outside it read as transparent.
#[derive(Clone, Copy, Debug)]
pub struct Pixels<'a> {
    pub rgba: &'a [u8],
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

const BYTE_UNIT: [f32; 256] = {
    let mut table = [0.0; 256];
    let mut v = 0;
    while v < 256 {
        table[v] = v as f32 / 255.0;
        v += 1;
    }
    table
};

// Where a picture column reads its two source pixels in a row (the row's trailing clear pixel for one `sample` reads as
// transparent), and the right one's weight in 256ths.
#[derive(Clone, Copy)]
struct Column {
    left: u32,
    right: u32,
    fx: u32,
}

const EVEN: u32 = 0x00FF_00FF;

// Mixes each column's two premultiplied pixels into four 16-bit sums, kept as red and blue in one word and green and
// alpha in the other; a sum is at most 255 * 256, so neither half spills into the other.
fn filter_row(columns: &[Column], row: &[u32], out: &mut [[u32; 2]]) {
    for (h, c) in out.iter_mut().zip(columns) {
        let (p0, p1) = (row[c.left as usize], row[c.right as usize]);
        let (w0, w1) = (256 - c.fx, c.fx);
        *h = [(p0 & EVEN) * w0 + (p1 & EVEN) * w1, ((p0 >> 8) & EVEN) * w0 + ((p1 >> 8) & EVEN) * w1];
    }
}

fn blend_rows(top: &[[u32; 2]], bottom: &[[u32; 2]], fy: u16, line: &mut [u8]) {
    let (wt, wb) = (u32::from(256 - fy), u32::from(fy));
    let mix = |t: u32, b: u32| ((t * wt + b * wb + 32768) >> 16) as u8;
    for ((px, t), b) in line.chunks_exact_mut(4).zip(top).zip(bottom) {
        px[0] = mix(t[0] & 0xFFFF, b[0] & 0xFFFF);
        px[1] = mix(t[1] & 0xFFFF, b[1] & 0xFFFF);
        px[2] = mix(t[0] >> 16, b[0] >> 16);
        px[3] = mix(t[1] >> 16, b[1] >> 16);
    }
}


impl Pixels<'_> {
    #[inline(always)]
    pub(crate) fn sample(&self, x: f32, y: f32, size: [f32; 2]) -> [f32; 4] {
        let (x, y) = (x.floor(), y.floor());
        if !(x >= 0.0 && y >= 0.0 && x < size[0] && y < size[1]) {
            return [0.0; 4];
        }
        let (x, y) = (x as i64 - i64::from(self.x), y as i64 - i64::from(self.y));
        if x < 0 || y < 0 || x >= i64::from(self.width) || y >= i64::from(self.height) {
            return [0.0; 4];
        }
        let at = ((y as usize * self.width as usize) + x as usize) * 4;
        let Some(px) = self.rgba.get(at..at + 4) else { return [0.0; 4] };
        if px[3] == 0 {
            return [0.0; 4];
        }
        [0, 1, 2, 3].map(|c| BYTE_UNIT[px[c] as usize])
    }

    // fixme: placeholder copy
    /// Draws `picture` over the area `(x, y, w, h)` of a region of `size` into `out`: one premultiplied RGBA pixel per
    /// picture pixel, mixed from the four source pixels around its source point as SPEC.md section 9.4 sets out.
    pub fn draw_picture(&self, picture: &Picture, size: [f32; 2], area: (i32, i32, u32, u32), out: &mut Vec<u8>) {
        let (_, _, w, h) = area;
        out.clear();
        out.resize(w as usize * h as usize * 4, 0);
        self.draw_picture_rows(&self.premultiplied(), picture, size, area, 0..h, out);
    }

    // fixme: placeholder copy
    /// Every pixel premultiplied to bytes as a picture mixes it, packed little-endian RGBA, row by row with one clear
    /// pixel after each row; kept by a host while its source stays the same.
    pub fn premultiplied(&self) -> Vec<u32> {
        let w = self.width as usize;
        let mut out = Vec::with_capacity((w + 1) * self.height as usize);
        for y in 0..self.height as usize {
            for px in self.rgba[y * w * 4..(y + 1) * w * 4].chunks_exact(4) {
                let a = u32::from(px[3]);
                let m = |c: u8| ((u32::from(c) * a + 127) / 255) as u8;
                out.push(u32::from_le_bytes([m(px[0]), m(px[1]), m(px[2]), px[3]]));
            }
            out.push(0);
        }
        out
    }

    // fixme: placeholder copy
    /// The rows `rows` of what `draw_picture` draws, into `out`, which holds just those rows. Bands of rows can be
    /// drawn apart and give the same bytes.
    pub fn draw_picture_rows(&self, premultiplied: &[u32], picture: &Picture, size: [f32; 2], area: (i32, i32, u32, u32), rows: std::ops::Range<u32>, out: &mut [u8]) {
        let (ax, ay, w, _) = area;
        out.fill(0);
        if w == 0 || rows.is_empty() {
            return;
        }
        let inside = |x: i32| (x as f32) >= 0.0 && (x as f32) < size[0] && x >= self.x && x < self.x + self.width as i32;
        let clear = self.width;
        let columns: Vec<Column> = (0..w)
            .map(|j| match picture.weight(picture.source_point((ax + j as i32) as f32, 0)) {
                Some((x0, fx)) => {
                    let at = |x: i32| if inside(x) { (x - self.x) as u32 } else { clear };
                    Column { left: at(x0), right: at(x0 + 1), fx: u32::from(fx) }
                }
                None => Column { left: clear, right: clear, fx: 0 },
            })
            .collect();
        let mut cached: [(i32, Vec<[u32; 2]>); 2] = [(i32::MIN, vec![[0; 2]; w as usize]), (i32::MIN, vec![[0; 2]; w as usize])];
        let filtered = |sy: i32, rows: &mut [(i32, Vec<[u32; 2]>); 2], keep: Option<usize>| -> usize {
            if let Some(slot) = rows.iter().position(|(row, _)| *row == sy) {
                return slot;
            }
            let slot = if keep == Some(0) { 1 } else { 0 };
            let y = sy - self.y;
            let row_inside = (sy as f32) >= 0.0 && (sy as f32) < size[1] && y >= 0 && y < self.height as i32;
            if row_inside {
                let stride = self.width as usize + 1;
                filter_row(&columns, &premultiplied[y as usize * stride..(y as usize + 1) * stride], &mut rows[slot].1);
            } else {
                rows[slot].1.fill([0; 2]);
            }
            rows[slot].0 = sy;
            slot
        };
        for (n, i) in rows.enumerate() {
            let Some((y0, fy)) = picture.weight(picture.source_point((ay + i as i32) as f32, 1)) else { continue };
            let top = filtered(y0, &mut cached, None);
            let bottom = filtered(y0 + 1, &mut cached, Some(top));
            let line = &mut out[n * w as usize * 4..(n + 1) * w as usize * 4];
            blend_rows(&cached[top].1, &cached[bottom].1, fy, line);
        }
    }

    pub(crate) fn smooth(&self, x: f32, y: f32, size: [f32; 2]) -> [f32; 4] {
        if !x.is_finite() || !y.is_finite() {
            return [0.0; 4];
        }
        let (qx, qy) = (x - 0.5, y - 0.5);
        let (x0, y0) = (qx.floor(), qy.floor());
        let (fx, fy) = (qx - x0, qy - y0);
        let premultiplied = |px: f32, py: f32| {
            let [r, g, b, a] = self.sample(px, py, size);
            [r * a, g * a, b * a, a]
        };
        let (p00, p10) = (premultiplied(x0, y0), premultiplied(x0 + 1.0, y0));
        let (p01, p11) = (premultiplied(x0, y0 + 1.0), premultiplied(x0 + 1.0, y0 + 1.0));
        let c: [f32; 4] = std::array::from_fn(|i| {
            let top = p00[i] + (p10[i] - p00[i]) * fx;
            let bottom = p01[i] + (p11[i] - p01[i]) * fx;
            top + (bottom - top) * fy
        });
        if c[3] <= 0.0 {
            return [0.0; 4];
        }
        [(c[0] / c[3]).min(1.0), (c[1] / c[3]).min(1.0), (c[2] / c[3]).min(1.0), c[3].min(1.0)]
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BlockInput {
    pub col: u32,
    pub row: u32,
    pub src: [f32; 4],
    pub char: i32,
}

// fixme: placeholder copy
/// A frame's picture: the source scaled by `scale` about `pivot`, with the blocks stage run only where `home · across` is in `band`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Picture {
    pub scale: [f32; 2],
    pub pivot: [f32; 2],
    pub band: [f32; 2],
    pub across: [f32; 2],
}

impl Picture {
    // fixme: placeholder copy
    /// Whether the block whose top-left corner is `home` runs the blocks stage.
    pub fn in_band(&self, home: [f32; 2]) -> bool {
        let v = home[0] * self.across[0] + home[1] * self.across[1];
        v >= self.band[0] && v < self.band[1]
    }

    // fixme: placeholder copy
    /// The first of the two source pixels a source point falls between, and the second one's weight in 256ths, or
    /// `None` when the point is not finite.
    pub fn weight(&self, p: f32) -> Option<(i32, u16)> {
        if !p.is_finite() {
            return None;
        }
        let q = p - 0.5;
        let x0 = q.floor();
        Some((x0 as i32, ((q - x0) * 256.0) as u16))
    }

    // fixme: placeholder copy
    /// The point the picture's pixel at column `x` (or row, with `axis` 1) reads, as `smooth` would be given it.
    pub fn source_point(&self, at: f32, axis: usize) -> f32 {
        self.pivot[axis] + (at + 0.5 - self.pivot[axis]) / self.scale[axis]
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BlockOutput {
    pub pos: [f32; 2],
    pub tint: [f32; 4],
    pub solid: f32,
    pub alpha: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EmitOutput {
    pub pos: [f32; 2],
    pub side: f32,
    pub color: [f32; 4],
    pub alpha: f32,
    pub shape: f32,
    pub frame: f32,
    pub tint: [f32; 4],
}

impl Program {
    pub fn compile(source: &str) -> Result<Program, CompileError> {
        let tokens = lex::lex(source)?;
        let items = parse::parse(tokens)?;
        compile::compile(items)
    }

    pub fn params(&self) -> &[Param] {
        &self.params
    }

    pub fn defaults(&self) -> Vec<Value> {
        self.params.iter().map(|p| p.default).collect()
    }

    pub fn has_blocks(&self) -> bool {
        self.blocks.is_some()
    }

    // fixme: placeholder copy
    /// Whether the program sets `scale`, `pivot`, `band` or `across`, and so draws a picture of its source.
    pub fn has_picture(&self) -> bool {
        self.has_picture
    }

    pub fn emit_count(&self) -> u32 {
        if self.emit.is_some() { self.emit_count } else { 0 }
    }

    pub fn sprites(&self) -> &[Sprite] {
        &self.sprites
    }

    // fixme: placeholder copy
    /// Whether the output can change while nothing but `t` does: the program reads `t` or has a `dur`.
    pub fn is_animated(&self) -> bool {
        self.animated
    }

    pub fn has_duration(&self) -> bool {
        self.has_dur
    }

    // fixme: placeholder copy
    /// Evaluates the top level for one frame. `source.params` must hold one value of the right type per param.
    pub fn frame<'a>(&'a self, source: &Source<'a>) -> Frame<'a> {
        let mut regs = self.init.clone();
        regs[vm::T as usize] = source.t;
        regs[vm::N as usize] = source.cells.len() as f32;
        regs[vm::SIZE as usize] = source.size[0];
        regs[vm::SIZE as usize + 1] = source.size[1];
        regs[vm::FONT as usize] = source.font;
        regs[vm::ORIGIN as usize..vm::ORIGIN as usize + 2].copy_from_slice(&source.origin);
        regs[vm::VIEW as usize..vm::VIEW as usize + 2].copy_from_slice(&source.view);
        regs[vm::SCALE as usize..vm::SCALE as usize + 2].copy_from_slice(&[1.0, 1.0]);
        regs[vm::PIVOT as usize..vm::PIVOT as usize + 2].copy_from_slice(&[source.size[0] / 2.0, source.size[1] / 2.0]);
        regs[vm::BAND as usize..vm::BAND as usize + 2].copy_from_slice(&[f32::NEG_INFINITY, f32::INFINITY]);
        regs[vm::ACROSS as usize..vm::ACROSS as usize + 2].copy_from_slice(&[1.0, 0.0]);
        for (param, value) in self.params.iter().zip(source.params) {
            debug_assert_eq!(param.default.ty(), value.ty());
            let at = param.reg as usize;
            let numbers = value.numbers();
            regs[at..at + numbers.len()].copy_from_slice(numbers);
        }
        vm::run(&self.top, &mut regs, source.cells);
        let block = regs[vm::BLOCK as usize];
        let cols = (source.size[0] / block).ceil().max(0.0) as u32;
        Frame { program: self, regs, cells: source.cells, pixels: source.pixels, cols, block_lanes: Vec::new(), emit_lanes: Vec::new() }
    }
}

pub struct Frame<'a> {
    program: &'a Program,
    regs: Box<vm::Regs>,
    cells: &'a [Cell],
    pixels: Option<Pixels<'a>>,
    cols: u32,
    block_lanes: Vec<lanes::Lane>,
    emit_lanes: Vec<lanes::Lane>,
}

fn prepare(stage: &Stage, regs: &vm::Regs, lanes: &mut Vec<lanes::Lane>) {
    if lanes.is_empty() {
        lanes.resize(stage.wide.width, [0.0; lanes::LANES]);
        for &(local, global) in &stage.wide.shared {
            lanes[local as usize] = [regs[global as usize]; lanes::LANES];
        }
    }
}

#[allow(clippy::needless_range_loop)]
impl Frame<'_> {
    pub fn block_size(&self) -> u32 {
        self.regs[vm::BLOCK as usize] as u32
    }

    pub fn duration(&self) -> Option<f32> {
        self.program.has_dur.then(|| self.regs[vm::DUR as usize])
    }

    // fixme: placeholder copy
    /// The picture this frame draws when the program sets `scale`, `pivot`, `band` or `across`.
    pub fn picture(&self) -> Option<Picture> {
        let pair = |at: vm::Reg| [self.regs[at as usize], self.regs[at as usize + 1]];
        self.program.has_picture.then(|| Picture { scale: pair(vm::SCALE), pivot: pair(vm::PIVOT), band: pair(vm::BAND), across: pair(vm::ACROSS) })
    }

    pub fn ended(&self) -> bool {
        match self.duration() {
            Some(dur) => dur.is_nan() || dur <= 0.0 || self.regs[vm::T as usize] >= dur,
            None => false,
        }
    }

    pub fn palette(&self, sprite: usize, entry: usize) -> [f32; 4] {
        let regs = self.program.sprites[sprite].palette[entry];
        regs.map(|r| self.regs[r as usize])
    }

    pub fn blocks(&mut self, inputs: &[BlockInput], out: &mut Vec<BlockOutput>) {
        let Some(stage) = self.program.blocks.as_ref() else { return };
        prepare(stage, &self.regs, &mut self.block_lanes);
        let block = self.regs[vm::BLOCK as usize];
        let size = [self.regs[vm::SIZE as usize], self.regs[vm::SIZE as usize + 1]];
        let lanes = &mut self.block_lanes;
        let cols = self.cols;
        out.reserve(inputs.len());
        for chunk in inputs.chunks(lanes::LANES) {
            for (slot, local) in stage.wide.inputs.iter().enumerate() {
                let Some(local) = *local else { continue };
                let lane = &mut lanes[local as usize];
                let fill = |lane: &mut lanes::Lane, f: &dyn Fn(&BlockInput) -> f32| chunk.iter().zip(lane.iter_mut()).for_each(|(input, v)| *v = f(input));
                match slot {
                    0 => fill(lane, &|input| input.col as f32 * block),
                    1 => fill(lane, &|input| input.row as f32 * block),
                    2..=5 => fill(lane, &|input| input.src[slot - 2]),
                    6 => fill(lane, &|input| (input.row * cols + input.col) as f32),
                    7 => fill(lane, &|input| input.char as f32),
                    8 => fill(lane, &|input| input.col as f32),
                    _ => fill(lane, &|input| input.row as f32),
                }
            }
            lanes::run(&stage.wide.code, lanes, self.cells, size, self.pixels.as_ref());
            let o: [&lanes::Lane; 8] = std::array::from_fn(|n| &lanes[stage.wide.out[n] as usize]);
            out.extend((0..chunk.len()).map(|k| BlockOutput { pos: [o[0][k], o[1][k]], tint: [o[2][k], o[3][k], o[4][k], o[5][k]], solid: o[6][k], alpha: o[7][k] }));
        }
    }

    pub fn block(&mut self, input: &BlockInput) -> Option<BlockOutput> {
        let mut out = Vec::with_capacity(1);
        self.blocks(std::slice::from_ref(input), &mut out);
        out.pop()
    }

    pub fn emits(&mut self, out: &mut Vec<EmitOutput>) {
        let Some(stage) = self.program.emit.as_ref() else { return };
        prepare(stage, &self.regs, &mut self.emit_lanes);
        let size = [self.regs[vm::SIZE as usize], self.regs[vm::SIZE as usize + 1]];
        let lanes = &mut self.emit_lanes;
        let count = self.program.emit_count as usize;
        for start in (0..count).step_by(lanes::LANES) {
            let n = (count - start).min(lanes::LANES);
            if let Some(local) = stage.wide.inputs[10] {
                for (k, lane) in lanes[local as usize][..n].iter_mut().enumerate() {
                    *lane = (start + k) as f32;
                }
            }
            lanes::run(&stage.wide.code, lanes, self.cells, size, self.pixels.as_ref());
            let o = &stage.wide.out;
            for k in 0..n {
                let v = |m: usize| lanes[o[m] as usize][k];
                out.push(EmitOutput {
                    pos: [v(0), v(1)],
                    side: v(2),
                    color: [v(3), v(4), v(5), v(6)],
                    alpha: v(7),
                    shape: v(8),
                    frame: v(9),
                    tint: [v(10), v(11), v(12), v(13)],
                });
            }
        }
    }

    pub fn emit(&mut self, i: u32) -> Option<EmitOutput> {
        let mut all = Vec::new();
        self.emits(&mut all);
        all.into_iter().nth(i as usize)
    }
}
