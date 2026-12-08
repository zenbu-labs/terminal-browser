use std::collections::HashMap;

use crate::Cell;
use crate::math;
use crate::vm::{self, Op, Reg};

pub const LANES: usize = 64;
pub type Lane = [f32; LANES];

#[derive(Clone, Debug)]
pub struct Wide {
    pub code: Vec<Op>,
    pub width: usize,
    pub shared: Vec<(Reg, Reg)>,
    pub inputs: Vec<Option<Reg>>,
    pub out: Vec<Reg>,
}

fn map(op: Op, mut f: impl FnMut(Reg) -> Reg) -> Op {
    match op {
        Op::Mov(d, a) => Op::Mov(f(d), f(a)),
        Op::Select(d, c, a, b) => Op::Select(f(d), f(c), f(a), f(b)),
        Op::Add(d, a, b) => Op::Add(f(d), f(a), f(b)),
        Op::Sub(d, a, b) => Op::Sub(f(d), f(a), f(b)),
        Op::Mul(d, a, b) => Op::Mul(f(d), f(a), f(b)),
        Op::Div(d, a, b) => Op::Div(f(d), f(a), f(b)),
        Op::Neg(d, a) => Op::Neg(f(d), f(a)),
        Op::Not(d, a) => Op::Not(f(d), f(a)),
        Op::Lt(d, a, b) => Op::Lt(f(d), f(a), f(b)),
        Op::Le(d, a, b) => Op::Le(f(d), f(a), f(b)),
        Op::Eq(d, a, b) => Op::Eq(f(d), f(a), f(b)),
        Op::Ne(d, a, b) => Op::Ne(f(d), f(a), f(b)),
        Op::And(d, a, b) => Op::And(f(d), f(a), f(b)),
        Op::Or(d, a, b) => Op::Or(f(d), f(a), f(b)),
        Op::Abs(d, a) => Op::Abs(f(d), f(a)),
        Op::Floor(d, a) => Op::Floor(f(d), f(a)),
        Op::Round(d, a) => Op::Round(f(d), f(a)),
        Op::Sqrt(d, a) => Op::Sqrt(f(d), f(a)),
        Op::Sin(d, a) => Op::Sin(f(d), f(a)),
        Op::Cos(d, a) => Op::Cos(f(d), f(a)),
        Op::Min(d, a, b) => Op::Min(f(d), f(a), f(b)),
        Op::Max(d, a, b) => Op::Max(f(d), f(a), f(b)),
        Op::Mod(d, a, b) => Op::Mod(f(d), f(a), f(b)),
        Op::Hash(d, a, b, c) => Op::Hash(f(d), f(a), f(b), f(c)),
        Op::Hsl(d, h, s, l) => {
            let d = f(d);
            for k in 1..4 {
                f(op_dest(op) + k);
            }
            Op::Hsl(d, f(h), f(s), f(l))
        }
        Op::Cell(d, k) => {
            let d = f(d);
            f(op_dest(op) + 1);
            Op::Cell(d, f(k))
        }
        Op::BlockSize(d, a) => Op::BlockSize(f(d), f(a)),
        Op::Sample(d, x, y) => {
            let d = f(d);
            for k in 1..4 {
                f(op_dest(op) + k);
            }
            Op::Sample(d, f(x), f(y))
        }
        Op::Smooth(d, x, y) => {
            let d = f(d);
            for k in 1..4 {
                f(op_dest(op) + k);
            }
            Op::Smooth(d, f(x), f(y))
        }
        Op::JumpUnless(..) | Op::Jump(_) => unreachable!("stage code has no jumps"),
    }
}

fn op_dest(op: Op) -> Reg {
    match op {
        Op::Mov(d, ..)
        | Op::Select(d, ..)
        | Op::Add(d, ..)
        | Op::Sub(d, ..)
        | Op::Mul(d, ..)
        | Op::Div(d, ..)
        | Op::Neg(d, ..)
        | Op::Not(d, ..)
        | Op::Lt(d, ..)
        | Op::Le(d, ..)
        | Op::Eq(d, ..)
        | Op::Ne(d, ..)
        | Op::And(d, ..)
        | Op::Or(d, ..)
        | Op::Abs(d, ..)
        | Op::Floor(d, ..)
        | Op::Round(d, ..)
        | Op::Sqrt(d, ..)
        | Op::Sin(d, ..)
        | Op::Cos(d, ..)
        | Op::Min(d, ..)
        | Op::Max(d, ..)
        | Op::Mod(d, ..)
        | Op::Hash(d, ..)
        | Op::Hsl(d, ..)
        | Op::Cell(d, ..)
        | Op::BlockSize(d, ..)
        | Op::Sample(d, ..)
        | Op::Smooth(d, ..) => d,
        Op::JumpUnless(..) | Op::Jump(_) => unreachable!("stage code has no jumps"),
    }
}

fn dest_count(op: Op) -> Reg {
    match op {
        Op::Hsl(..) | Op::Sample(..) | Op::Smooth(..) => 4,
        Op::Cell(..) => 2,
        _ => 1,
    }
}

pub fn widen(code: &[Op], out: &[Reg], inputs: &[Reg]) -> Wide {
    let mut written = std::collections::HashSet::new();
    for &op in code {
        let d = op_dest(op);
        for k in 0..dest_count(op) {
            written.insert(d + k);
        }
    }
    let mut index: HashMap<Reg, Reg> = HashMap::new();
    let mut shared = Vec::new();
    let mut wide_inputs = vec![None; inputs.len()];
    let mut place = |global: Reg, index: &mut HashMap<Reg, Reg>| -> Reg {
        if let Some(&local) = index.get(&global) {
            return local;
        }
        let local = index.len() as Reg;
        index.insert(global, local);
        if let Some(slot) = inputs.iter().position(|&r| r == global) {
            wide_inputs[slot] = Some(local);
        } else if !written.contains(&global) {
            shared.push((local, global));
        }
        local
    };
    let code = code.iter().map(|&op| map(op, |r| place(r, &mut index))).collect();
    let out = out.iter().map(|&r| place(r, &mut index)).collect();
    Wide { code, width: index.len(), shared, inputs: wide_inputs, out }
}

#[inline(always)]
fn unary(l: &mut [Lane], d: Reg, a: Reg, f: impl Fn(f32) -> f32) {
    let x = &l[a as usize];
    let mut o = [0.0; LANES];
    for k in 0..LANES {
        o[k] = f(x[k]);
    }
    l[d as usize] = o;
}

#[inline(always)]
fn binary(l: &mut [Lane], d: Reg, a: Reg, b: Reg, f: impl Fn(f32, f32) -> f32) {
    let (x, y) = (&l[a as usize], &l[b as usize]);
    let mut o = [0.0; LANES];
    for k in 0..LANES {
        o[k] = f(x[k], y[k]);
    }
    l[d as usize] = o;
}

#[inline(always)]
fn flag(b: bool) -> f32 {
    if b { 1.0 } else { 0.0 }
}

#[allow(clippy::needless_range_loop)]
pub fn run(code: &[Op], l: &mut [Lane], cells: &[Cell], size: [f32; 2], pixels: Option<&crate::Pixels<'_>>) {
    for &op in code {
        match op {
            Op::Mov(d, a) => l[d as usize] = l[a as usize],
            Op::Select(d, c, a, b) => {
                let (cond, x, y) = (&l[c as usize], &l[a as usize], &l[b as usize]);
                let mut o = [0.0; LANES];
                for k in 0..LANES {
                    let c = cond[k];
                    let keep = 0u32.wrapping_sub(u32::from(math::truth(c)));
                    o[k] = f32::from_bits((x[k].to_bits() & keep) | (y[k].to_bits() & !keep));
                }
                l[d as usize] = o;
            }
            Op::Add(d, a, b) => binary(l, d, a, b, |x, y| x + y),
            Op::Sub(d, a, b) => binary(l, d, a, b, |x, y| x - y),
            Op::Mul(d, a, b) => binary(l, d, a, b, |x, y| x * y),
            Op::Div(d, a, b) => binary(l, d, a, b, |x, y| x / y),
            Op::Neg(d, a) => unary(l, d, a, |x| -x),
            Op::Not(d, a) => unary(l, d, a, |x| flag(!math::truth(x))),
            Op::Lt(d, a, b) => binary(l, d, a, b, |x, y| flag(x < y)),
            Op::Le(d, a, b) => binary(l, d, a, b, |x, y| flag(x <= y)),
            Op::Eq(d, a, b) => binary(l, d, a, b, |x, y| flag(x == y)),
            Op::Ne(d, a, b) => binary(l, d, a, b, |x, y| flag(x != y)),
            Op::And(d, a, b) => binary(l, d, a, b, |x, y| flag(math::truth(x) & math::truth(y))),
            Op::Or(d, a, b) => binary(l, d, a, b, |x, y| flag(math::truth(x) | math::truth(y))),
            Op::Abs(d, a) => unary(l, d, a, f32::abs),
            Op::Floor(d, a) => unary(l, d, a, f32::floor),
            Op::Round(d, a) => unary(l, d, a, f32::round),
            Op::Sqrt(d, a) => unary(l, d, a, f32::sqrt),
            Op::Sin(d, a) => unary(l, d, a, math::sin),
            Op::Cos(d, a) => unary(l, d, a, math::cos),
            Op::Min(d, a, b) => binary(l, d, a, b, math::min),
            Op::Max(d, a, b) => binary(l, d, a, b, math::max),
            Op::Mod(d, a, b) => binary(l, d, a, b, math::modulo),
            Op::Hash(d, a, b, c) => {
                let mut o = [0.0; LANES];
                for (k, v) in o.iter_mut().enumerate() {
                    *v = math::hash(l[a as usize][k], l[b as usize][k], l[c as usize][k]);
                }
                l[d as usize] = o;
            }
            Op::Hsl(d, h, s, v) => {
                for k in 0..LANES {
                    let c = math::hsl(l[h as usize][k], l[s as usize][k], l[v as usize][k]);
                    for (channel, value) in c.into_iter().enumerate() {
                        l[d as usize + channel][k] = value;
                    }
                }
            }
            Op::Cell(d, i) => {
                for k in 0..LANES {
                    let p = vm::cell(l[i as usize][k], cells, size);
                    l[d as usize][k] = p[0];
                    l[d as usize + 1][k] = p[1];
                }
            }
            Op::BlockSize(d, a) => unary(l, d, a, vm::block_size),
            Op::Sample(d, x, y) | Op::Smooth(d, x, y) => {
                let smooth = matches!(op, Op::Smooth(..));
                let (xs, ys) = (l[x as usize], l[y as usize]);
                let [r, g, b, a] = &mut l[d as usize..d as usize + 4] else { unreachable!("sample writes four registers") };
                match pixels {
                    Some(p) if smooth => {
                        for k in 0..LANES {
                            [r[k], g[k], b[k], a[k]] = p.smooth(xs[k], ys[k], size);
                        }
                    }
                    Some(p) => {
                        for k in 0..LANES {
                            [r[k], g[k], b[k], a[k]] = p.sample(xs[k], ys[k], size);
                        }
                    }
                    None => [r, g, b, a].into_iter().for_each(|lane| *lane = [0.0; LANES]),
                }
            }
            Op::JumpUnless(..) | Op::Jump(_) => unreachable!("stage code has no jumps"),
        }
    }
}
