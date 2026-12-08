use crate::Cell;
use crate::math;

pub type Reg = u16;

pub const T: Reg = 0;
pub const N: Reg = 1;
pub const SIZE: Reg = 2;
pub const FONT: Reg = 4;
pub const BLOCK: Reg = 5;
pub const DUR: Reg = 6;
pub const HOME: Reg = 7;
pub const SRC: Reg = 9;
pub const INDEX: Reg = 13;
pub const CHAR: Reg = 14;
pub const I: Reg = 15;
pub const COL: Reg = 16;
pub const ROW: Reg = 17;
pub const ORIGIN: Reg = 18;
pub const VIEW: Reg = 20;
pub const SCALE: Reg = 22;
pub const PIVOT: Reg = 24;
pub const BAND: Reg = 26;
pub const ACROSS: Reg = 28;
pub const FIRST_FREE: Reg = 30;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Op {
    Mov(Reg, Reg),
    Select(Reg, Reg, Reg, Reg),
    Add(Reg, Reg, Reg),
    Sub(Reg, Reg, Reg),
    Mul(Reg, Reg, Reg),
    Div(Reg, Reg, Reg),
    Neg(Reg, Reg),
    Not(Reg, Reg),
    Lt(Reg, Reg, Reg),
    Le(Reg, Reg, Reg),
    Eq(Reg, Reg, Reg),
    Ne(Reg, Reg, Reg),
    And(Reg, Reg, Reg),
    Or(Reg, Reg, Reg),
    Abs(Reg, Reg),
    Floor(Reg, Reg),
    Round(Reg, Reg),
    Sqrt(Reg, Reg),
    Sin(Reg, Reg),
    Cos(Reg, Reg),
    Min(Reg, Reg, Reg),
    Max(Reg, Reg, Reg),
    Mod(Reg, Reg, Reg),
    Hash(Reg, Reg, Reg, Reg),
    Hsl(Reg, Reg, Reg, Reg),
    Cell(Reg, Reg),
    Sample(Reg, Reg, Reg),
    Smooth(Reg, Reg, Reg),
    BlockSize(Reg, Reg),
    JumpUnless(Reg, u32),
    Jump(u32),
}

fn flag(b: bool) -> f32 {
    if b { 1.0 } else { 0.0 }
}

pub fn block_size(x: f32) -> f32 {
    if x.is_nan() { 1.0 } else { math::clamp(x.round(), 1.0, 64.0) }
}

pub fn cell(k: f32, cells: &[Cell], size: [f32; 2]) -> [f32; 2] {
    let n = cells.len();
    if n == 0 {
        return [size[0] / 2.0, size[1] / 2.0];
    }
    let j = if k.is_nan() { 0.0 } else { math::clamp(k.trunc(), 0.0, n as f32) } as usize;
    if j < n {
        let c = &cells[j];
        [c.x + c.w / 2.0, c.y + c.h / 2.0]
    } else {
        let c = &cells[n - 1];
        [c.x + c.w + c.w / 2.0, c.y + c.h / 2.0]
    }
}

pub const REGS: usize = 4096;
pub type Regs = [f32; REGS];

fn at(reg: Reg) -> usize {
    reg as usize & (REGS - 1)
}

pub fn run(code: &[Op], r: &mut Regs, cells: &[Cell]) {
    let mut pc = 0;
    while pc < code.len() {
        let op = code[pc];
        pc += 1;
        match op {
            Op::Mov(d, a) => r[at(d)] = r[at(a)],
            Op::Select(d, c, a, b) => r[at(d)] = if math::truth(r[at(c)]) { r[at(a)] } else { r[at(b)] },
            Op::Add(d, a, b) => r[at(d)] = r[at(a)] + r[at(b)],
            Op::Sub(d, a, b) => r[at(d)] = r[at(a)] - r[at(b)],
            Op::Mul(d, a, b) => r[at(d)] = r[at(a)] * r[at(b)],
            Op::Div(d, a, b) => r[at(d)] = r[at(a)] / r[at(b)],
            Op::Neg(d, a) => r[at(d)] = -r[at(a)],
            Op::Not(d, a) => r[at(d)] = flag(!math::truth(r[at(a)])),
            Op::Lt(d, a, b) => r[at(d)] = flag(r[at(a)] < r[at(b)]),
            Op::Le(d, a, b) => r[at(d)] = flag(r[at(a)] <= r[at(b)]),
            Op::Eq(d, a, b) => r[at(d)] = flag(r[at(a)] == r[at(b)]),
            Op::Ne(d, a, b) => r[at(d)] = flag(r[at(a)] != r[at(b)]),
            Op::And(d, a, b) => r[at(d)] = flag(math::truth(r[at(a)]) && math::truth(r[at(b)])),
            Op::Or(d, a, b) => r[at(d)] = flag(math::truth(r[at(a)]) || math::truth(r[at(b)])),
            Op::Abs(d, a) => r[at(d)] = r[at(a)].abs(),
            Op::Floor(d, a) => r[at(d)] = r[at(a)].floor(),
            Op::Round(d, a) => r[at(d)] = r[at(a)].round(),
            Op::Sqrt(d, a) => r[at(d)] = r[at(a)].sqrt(),
            Op::Sin(d, a) => r[at(d)] = math::sin(r[at(a)]),
            Op::Cos(d, a) => r[at(d)] = math::cos(r[at(a)]),
            Op::Min(d, a, b) => r[at(d)] = math::min(r[at(a)], r[at(b)]),
            Op::Max(d, a, b) => r[at(d)] = math::max(r[at(a)], r[at(b)]),
            Op::Mod(d, a, b) => r[at(d)] = math::modulo(r[at(a)], r[at(b)]),
            Op::Hash(d, a, b, c) => r[at(d)] = math::hash(r[at(a)], r[at(b)], r[at(c)]),
            Op::Hsl(d, h, s, l) => {
                let c = math::hsl(r[at(h)], r[at(s)], r[at(l)]);
                for (k, v) in c.into_iter().enumerate() {
                    r[at(d + k as Reg)] = v;
                }
            }
            Op::Cell(d, k) => {
                let size = [r[SIZE as usize], r[SIZE as usize + 1]];
                let v = cell(r[at(k)], cells, size);
                r[at(d)] = v[0];
                r[at(d + 1)] = v[1];
            }
            Op::BlockSize(d, a) => r[at(d)] = block_size(r[at(a)]),
            Op::Sample(..) | Op::Smooth(..) => unreachable!("sample and smooth only run in stages"),
            Op::JumpUnless(c, to) => {
                if !math::truth(r[at(c)]) {
                    pc = to as usize;
                }
            }
            Op::Jump(to) => pc = to as usize,
        }
    }
}
