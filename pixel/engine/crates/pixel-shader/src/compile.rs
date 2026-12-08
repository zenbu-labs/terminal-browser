use std::collections::HashMap;

use crate::error::{CompileError, ErrorKind, Pos, Result};
use crate::parse::{Expr, ExprKind, Item, Named, Row, Stmt};
use crate::vm::{self, Op, Reg};
use crate::{Param, Program, Sprite, Stage, Type};

use crate::vm::REGS;
pub const MAX_CODE: usize = 8192;
pub const MAX_PARAMS: usize = 32;
pub const MAX_SPRITES: usize = 16;
pub const MAX_EMIT: f32 = 1024.0;
pub const MAX_SPRITE_SIDE: usize = 32;
pub const MAX_FRAMES: usize = 16;
const BRANCHLESS: usize = 24;
const SCRATCH: Reg = (REGS - 1) as Reg;

pub const BUILTINS: [&str; 21] = [
    "abs", "floor", "round", "fract", "min", "max", "clamp", "mix", "mod", "snap", "sqrt", "sin", "cos", "len", "vec2", "hsl", "hash", "rand", "cell", "sample", "smooth",
];
const BLOCK_OUTPUTS: [(&str, Type); 4] = [("pos", Type::Vec2), ("tint", Type::Color), ("solid", Type::Num), ("alpha", Type::Num)];
const EMIT_OUTPUTS: [(&str, Type); 7] = [
    ("pos", Type::Vec2),
    ("side", Type::Num),
    ("color", Type::Color),
    ("alpha", Type::Num),
    ("shape", Type::Num),
    ("frame", Type::Num),
    ("tint", Type::Color),
];

#[derive(Clone, Copy, Debug)]
struct Val {
    ty: Type,
    regs: [Reg; 4],
    timed: bool,
    varying: bool,
}

impl Val {
    fn new(ty: Type, regs: &[Reg], timed: bool) -> Val {
        let mut all = [0; 4];
        all[..regs.len()].copy_from_slice(regs);
        Val { ty, regs: all, timed, varying: false }
    }

    fn varying(self) -> Val {
        Val { varying: true, ..self }
    }

    fn regs(&self) -> &[Reg] {
        &self.regs[..self.ty.width()]
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Section {
    Top,
    Blocks,
    Emit,
}

#[derive(Clone, Copy, Debug)]
enum Name {
    Val(Val),
    Input(Section, Val),
    Output,
}

struct Compiler {
    init: Box<vm::Regs>,
    konst: Vec<bool>,
    hoist: Vec<Op>,
    hoisting: bool,
    consts: HashMap<u32, Reg>,
    const_floor: usize,
    next: usize,
    top_end: usize,
    high: usize,
    code: Vec<Op>,
    names: HashMap<String, Name>,
    section: Section,
    reads_t: bool,
}

fn relocate(op: Op, offset: u32) -> Op {
    match op {
        Op::Jump(to) => Op::Jump(to + offset),
        Op::JumpUnless(r, to) => Op::JumpUnless(r, to + offset),
        op => op,
    }
}

fn type_name(ty: Type) -> &'static str {
    match ty {
        Type::Num => "num",
        Type::Vec2 => "vec2",
        Type::Color => "color",
    }
}

pub fn compile(items: Vec<Item>) -> Result<Program> {
    let mut c = Compiler {
        init: Box::new([0.0; REGS]),
        konst: vec![false; REGS],
        hoist: Vec::new(),
        hoisting: false,
        consts: HashMap::new(),
        const_floor: SCRATCH as usize,
        next: vm::FIRST_FREE as usize,
        top_end: 0,
        high: 0,
        code: Vec::new(),
        names: HashMap::new(),
        section: Section::Top,
        reads_t: false,
    };
    c.init[vm::BLOCK as usize] = 1.0;
    c.predefine(items.iter().any(|item| matches!(item, Item::Setting(s) if s.name == "block")));

    let mut params = Vec::new();
    let mut sprites = Vec::new();
    let mut settings: Vec<&str> = Vec::new();
    let mut has_dur = false;
    let mut has_picture = false;
    let mut stages: Vec<(&Item, Section, HashMap<String, Name>)> = Vec::new();
    for item in &items {
        match item {
            Item::Param { name, pos, default } => {
                if params.len() == MAX_PARAMS {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::TooLarge, *pos, format!("a program has at most {MAX_PARAMS} params")));
                }
                let ty = default.ty();
                let regs: Vec<Reg> = (0..ty.width()).map(|_| c.alloc()).collect::<Result<_>>()?;
                c.define(name, *pos, Name::Val(Val::new(ty, &regs, false)))?;
                params.push(Param { name: name.clone(), default: *default, reg: regs[0] });
            }
            Item::Let(named) => {
                let val = c.expr(&named.expr)?;
                c.define(&named.name, named.pos, Name::Val(val))?;
            }
            Item::Setting(Named { name, pos, expr }) => {
                if settings.contains(&name.as_str()) {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::Redefined, *pos, format!("'{name}' is already set")));
                }
                settings.push(name);
                let val = c.expr(expr)?;
                if let Some(target) = picture_output(name) {
                    if val.ty != Type::Vec2 {
                        // fixme: placeholder copy
                        return Err(CompileError::new(ErrorKind::TypeMismatch, expr.pos, format!("'{name}' must be a vec2, not a {}", type_name(val.ty))));
                    }
                    c.push(Op::Mov(target, val.regs[0]), *pos)?;
                    c.push(Op::Mov(target + 1, val.regs[1]), *pos)?;
                    has_picture = true;
                    continue;
                }
                if val.ty != Type::Num {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::TypeMismatch, expr.pos, format!("'{name}' must be a num, not a {}", type_name(val.ty))));
                }
                if val.timed {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::DependsOnTime, *pos, format!("'{name}' cannot depend on t, origin or view")));
                }
                let (target, op) = if name == "block" { (vm::BLOCK, Op::BlockSize(vm::BLOCK, val.regs[0])) } else { (vm::DUR, Op::Mov(vm::DUR, val.regs[0])) };
                c.push(op, *pos)?;
                has_dur |= name == "dur";
                c.names.insert(name.clone(), Name::Val(Val::new(Type::Num, &[target], false)));
            }
            Item::Sprite { name, pos, palette, frames } => {
                if sprites.len() == MAX_SPRITES {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::TooLarge, *pos, format!("a program has at most {MAX_SPRITES} sprites")));
                }
                let sprite = c.sprite(name, palette, frames)?;
                sprites.push(sprite);
                let id = c.constant(sprites.len() as f32)?;
                c.define(name, *pos, Name::Val(Val::new(Type::Num, &[id], false)))?;
            }
            Item::Blocks { pos, .. } | Item::Emit { pos, .. } => {
                let section = if matches!(item, Item::Blocks { .. }) { Section::Blocks } else { Section::Emit };
                if stages.iter().any(|(_, s, _)| *s == section) {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::Redefined, *pos, "a program has at most one stage of each kind"));
                }
                stages.push((item, section, c.names.clone()));
            }
        }
    }
    c.top_end = c.next;
    c.high = c.next;
    let top = std::mem::take(&mut c.code);

    let mut blocks = None;
    let mut emit = None;
    let mut emit_count = 0;
    for (item, section, visible) in stages {
        c.names = visible;
        match item {
            Item::Blocks { body, .. } => blocks = Some(c.stage(Section::Blocks, body)?),
            Item::Emit { count, count_text, count_pos, body, .. } => {
                if count_text.contains('.') || *count < 1.0 || *count > MAX_EMIT {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::BadCount, *count_pos, format!("the emit count must be a whole number from 1 to {MAX_EMIT}")));
                }
                emit_count = *count as u32;
                emit = Some(c.stage(section, body)?);
            }
            _ => unreachable!(),
        }
    }
    let offset = top.len() as u32;
    let mut top = top;
    top.extend(c.hoist.iter().map(|&op| relocate(op, offset)));
    if top.len() > MAX_CODE {
        // fixme: placeholder copy
        return Err(CompileError::new(ErrorKind::TooLarge, Pos { line: 1, col: 1 }, format!("the top level compiles to more than {MAX_CODE} instructions")));
    }
    let animated = has_dur || c.reads_t;
    Ok(Program { init: c.init, top, blocks, emit, emit_count, params, sprites, has_dur, animated, has_picture })
}

fn picture_output(name: &str) -> Option<Reg> {
    match name {
        "scale" => Some(vm::SCALE),
        "pivot" => Some(vm::PIVOT),
        "band" => Some(vm::BAND),
        "across" => Some(vm::ACROSS),
        _ => None,
    }
}

impl Compiler {
    fn predefine(&mut self, block_is_set: bool) {
        let mut put = |name: &str, n: Name| {
            self.names.insert(name.into(), n);
        };
        put("t", Name::Val(Val::new(Type::Num, &[vm::T], true)));
        put("n", Name::Val(Val::new(Type::Num, &[vm::N], false)));
        put("size", Name::Val(Val::new(Type::Vec2, &[vm::SIZE, vm::SIZE + 1], false)));
        put("font", Name::Val(Val::new(Type::Num, &[vm::FONT], false)));
        put("origin", Name::Val(Val::new(Type::Vec2, &[vm::ORIGIN, vm::ORIGIN + 1], true)));
        put("view", Name::Val(Val::new(Type::Vec2, &[vm::VIEW, vm::VIEW + 1], true)));
        if !block_is_set {
            put("block", Name::Val(Val::new(Type::Num, &[vm::BLOCK], false)));
        }
        put("home", Name::Input(Section::Blocks, Val::new(Type::Vec2, &[vm::HOME, vm::HOME + 1], false).varying()));
        put("src", Name::Input(Section::Blocks, Val::new(Type::Color, &[vm::SRC, vm::SRC + 1, vm::SRC + 2, vm::SRC + 3], false).varying()));
        put("index", Name::Input(Section::Blocks, Val::new(Type::Num, &[vm::INDEX], false).varying()));
        put("char", Name::Input(Section::Blocks, Val::new(Type::Num, &[vm::CHAR], false).varying()));
        put("i", Name::Input(Section::Emit, Val::new(Type::Num, &[vm::I], false).varying()));
        for (name, _) in BLOCK_OUTPUTS.iter().chain(EMIT_OUTPUTS.iter()) {
            put(name, Name::Output);
        }
        for name in ["scale", "pivot", "band", "across"] {
            put(name, Name::Output);
        }
        let pi = self.constant(std::f32::consts::PI).unwrap();
        self.names.insert("pi".into(), Name::Val(Val::new(Type::Num, &[pi], false)));
    }

    fn define(&mut self, name: &str, pos: Pos, value: Name) -> Result<()> {
        if self.names.contains_key(name) || BUILTINS.contains(&name) || name == "block" || name == "dur" {
            // fixme: placeholder copy
            return Err(CompileError::new(ErrorKind::Redefined, pos, format!("'{name}' is already defined")));
        }
        self.names.insert(name.into(), value);
        Ok(())
    }

    fn too_many_registers(pos: Pos) -> CompileError {
        // fixme: placeholder copy
        CompileError::new(ErrorKind::TooLarge, pos, format!("program needs more than {REGS} registers"))
    }

    fn alloc(&mut self) -> Result<Reg> {
        if self.hoisting {
            return self.alloc_low_priority();
        }
        if self.next >= self.const_floor {
            return Err(Self::too_many_registers(Pos::default()));
        }
        self.next += 1;
        self.high = self.high.max(self.next);
        Ok((self.next - 1) as Reg)
    }

    fn alloc_run(&mut self, count: usize) -> Result<Reg> {
        if !self.hoisting {
            let first = self.alloc()?;
            for _ in 1..count {
                self.alloc()?;
            }
            return Ok(first);
        }
        if self.const_floor < self.high.max(self.next) + count {
            return Err(Self::too_many_registers(Pos::default()));
        }
        self.const_floor -= count;
        Ok(self.const_floor as Reg)
    }

    fn alloc_low_priority(&mut self) -> Result<Reg> {
        if self.const_floor <= self.high.max(self.next) {
            return Err(Self::too_many_registers(Pos::default()));
        }
        self.const_floor -= 1;
        Ok(self.const_floor as Reg)
    }

    fn constant(&mut self, value: f32) -> Result<Reg> {
        if let Some(&reg) = self.consts.get(&value.to_bits()) {
            return Ok(reg);
        }
        let reg = self.alloc_low_priority()?;
        self.init[reg as usize] = value;
        self.konst[reg as usize] = true;
        self.consts.insert(value.to_bits(), reg);
        Ok(reg)
    }

    fn is_const(&self, reg: Reg) -> bool {
        self.konst[reg as usize]
    }

    fn push(&mut self, op: Op, pos: Pos) -> Result<()> {
        if self.code.len() >= MAX_CODE {
            // fixme: placeholder copy
            return Err(CompileError::new(ErrorKind::TooLarge, pos, format!("a section compiles to more than {MAX_CODE} instructions")));
        }
        self.code.push(op);
        Ok(())
    }

    fn splice(&mut self, ops: Vec<Op>, pos: Pos) -> Result<()> {
        let offset = self.code.len() as u32;
        for op in ops {
            self.push(relocate(op, offset), pos)?;
        }
        Ok(())
    }

    fn op(&mut self, make: impl Fn(Reg) -> Op, inputs: &[Reg], pos: Pos) -> Result<Reg> {
        if inputs.iter().all(|&r| self.is_const(r)) {
            vm::run(&[make(SCRATCH)], &mut self.init, &[]);
            let value = self.init[SCRATCH as usize];
            return self.constant(value);
        }
        let d = self.alloc().map_err(|_| Self::too_many_registers(pos))?;
        self.push(make(d), pos)?;
        Ok(d)
    }

    fn stage(&mut self, section: Section, body: &[Stmt]) -> Result<Stage> {
        self.section = section;
        self.next = self.top_end;
        let outputs: &[(&str, Type)] = if section == Section::Blocks { &BLOCK_OUTPUTS } else { &EMIT_OUTPUTS };
        let mut assigned: Vec<Option<Val>> = vec![None; outputs.len()];
        let mut locals = Vec::new();
        for stmt in body {
            match stmt {
                Stmt::Let(named) => {
                    let varying = !self.uniform(&named.expr);
                    let val = Val { varying, ..self.expr(&named.expr)? };
                    self.define(&named.name, named.pos, Name::Val(val))?;
                    locals.push(named.name.clone());
                }
                Stmt::Assign(Named { name, pos, expr }) => {
                    let Some(slot) = outputs.iter().position(|(o, _)| o == name) else {
                        // fixme: placeholder copy
                        return Err(CompileError::new(ErrorKind::NotAllowedHere, *pos, format!("'{name}' is not an output of this stage")));
                    };
                    if assigned[slot].is_some() {
                        // fixme: placeholder copy
                        return Err(CompileError::new(ErrorKind::Redefined, *pos, format!("'{name}' is already assigned")));
                    }
                    let val = self.expr(expr)?;
                    if val.ty != outputs[slot].1 {
                        // fixme: placeholder copy
                        return Err(CompileError::new(ErrorKind::TypeMismatch, expr.pos, format!("'{name}' must be a {}, not a {}", type_name(outputs[slot].1), type_name(val.ty))));
                    }
                    assigned[slot] = Some(val);
                }
            }
        }
        for name in locals {
            self.names.remove(&name);
        }
        let zero = self.constant(0.0)?;
        let one = self.constant(1.0)?;
        let mut out = Vec::new();
        for ((name, _), val) in outputs.iter().zip(assigned) {
            match val {
                Some(val) => out.extend_from_slice(val.regs()),
                None => {
                    let defaults: Vec<Reg> = match (section, *name) {
                        (Section::Blocks, "pos") => vec![vm::HOME, vm::HOME + 1],
                        (_, "tint") => vec![zero; 4],
                        (_, "color") => vec![one; 4],
                        (_, "alpha") => vec![one],
                        (_, "side") => vec![vm::BLOCK],
                        (_, "pos") => vec![zero; 2],
                        _ => vec![zero],
                    };
                    out.extend(defaults);
                }
            }
        }
        let inputs = [vm::HOME, vm::HOME + 1, vm::SRC, vm::SRC + 1, vm::SRC + 2, vm::SRC + 3, vm::INDEX, vm::CHAR, vm::COL, vm::ROW, vm::I];
        Ok(Stage { wide: crate::lanes::widen(&std::mem::take(&mut self.code), &out, &inputs) })
    }

    fn sprite(&mut self, name: &str, palette: &[Named], frames: &[Vec<Row>]) -> Result<Sprite> {
        let bad = |pos: Pos, message: String| CompileError::new(ErrorKind::BadSprite, pos, message);
        let mut keys: Vec<u8> = Vec::new();
        let mut colors = Vec::new();
        for entry in palette {
            let key = entry.name.as_bytes();
            if key.len() != 1 || !key[0].is_ascii_alphabetic() {
                // fixme: placeholder copy
                return Err(bad(entry.pos, format!("palette key '{}' must be a single letter", entry.name)));
            }
            if keys.contains(&key[0]) {
                // fixme: placeholder copy
                return Err(bad(entry.pos, format!("palette key '{}' is used twice", entry.name)));
            }
            let val = self.expr(&entry.expr)?;
            if val.ty != Type::Color {
                // fixme: placeholder copy
                return Err(bad(entry.pos, format!("palette entry '{}' must be a color", entry.name)));
            }
            keys.push(key[0]);
            colors.push([val.regs[0], val.regs[1], val.regs[2], val.regs[3]]);
        }
        let width = frames[0][0].text.len();
        let height = frames[0].len();
        if frames.len() > MAX_FRAMES {
            // fixme: placeholder copy
            return Err(bad(frames[MAX_FRAMES][0].pos, format!("a sprite has at most {MAX_FRAMES} frames")));
        }
        let mut pixels = Vec::new();
        for frame in frames {
            if frame.len() != height {
                // fixme: placeholder copy
                return Err(bad(frame[0].pos, format!("every frame of '{name}' must have {height} rows")));
            }
            if height > MAX_SPRITE_SIDE {
                // fixme: placeholder copy
                return Err(bad(frame[MAX_SPRITE_SIDE].pos, format!("a sprite has at most {MAX_SPRITE_SIDE} rows")));
            }
            let mut indexes = Vec::with_capacity(width * height);
            for row in frame {
                if row.text.is_empty() {
                    // fixme: placeholder copy
                    return Err(bad(row.pos, "a sprite row cannot be empty".into()));
                }
                if row.text.len() != width {
                    // fixme: placeholder copy
                    return Err(bad(row.pos, format!("every row of '{name}' must be {width} characters long")));
                }
                if width > MAX_SPRITE_SIDE {
                    // fixme: placeholder copy
                    return Err(bad(row.pos, format!("a sprite has at most {MAX_SPRITE_SIDE} columns")));
                }
                for ch in row.text.bytes() {
                    if ch == b'.' {
                        indexes.push(0);
                    } else if let Some(k) = keys.iter().position(|&key| key == ch) {
                        indexes.push(k as u8 + 1);
                    } else {
                        // fixme: placeholder copy
                        return Err(bad(row.pos, format!("'{}' is not in the palette of '{name}'", ch as char)));
                    }
                }
            }
            pixels.push(indexes);
        }
        Ok(Sprite { name: name.into(), width, height, frames: pixels, palette: colors })
    }

    fn expr(&mut self, e: &Expr) -> Result<Val> {
        let leaf = matches!(e.kind, ExprKind::Num(_) | ExprKind::Color(_) | ExprKind::Name(_));
        if self.section == Section::Top || self.hoisting || leaf || !self.uniform(e) {
            return self.expr_here(e);
        }
        self.hoisting = true;
        let stage_code = std::mem::replace(&mut self.code, std::mem::take(&mut self.hoist));
        let result = self.expr_here(e);
        self.hoist = std::mem::replace(&mut self.code, stage_code);
        self.hoisting = false;
        result
    }

    fn uniform(&self, e: &Expr) -> bool {
        match &e.kind {
            ExprKind::Num(_) | ExprKind::Color(_) => true,
            ExprKind::Name(name) => matches!(self.names.get(name), Some(Name::Val(v)) if !v.varying),
            ExprKind::Call(name, args) => !matches!(name.as_str(), "rand" | "sample" | "smooth") && args.iter().all(|a| self.uniform(a)),
            ExprKind::Unary(_, a) | ExprKind::Field(a, _) => self.uniform(a),
            ExprKind::Binary(_, a, b) => self.uniform(a) && self.uniform(b),
            ExprKind::If(c, a, b) => self.uniform(c) && self.uniform(a) && self.uniform(b),
        }
    }

    fn expr_here(&mut self, e: &Expr) -> Result<Val> {
        match &e.kind {
            ExprKind::Num(v) => Ok(Val::new(Type::Num, &[self.constant(*v)?], false)),
            ExprKind::Color(c) => {
                let regs = c.iter().map(|&v| self.constant(v)).collect::<Result<Vec<_>>>()?;
                Ok(Val::new(Type::Color, &regs, false))
            }
            ExprKind::Name(name) => self.name(name, e.pos),
            ExprKind::Field(inner, field) => {
                let val = self.expr(inner)?;
                let index = match (val.ty, field.as_str()) {
                    (Type::Vec2, "x") | (Type::Color, "r") => 0,
                    (Type::Vec2, "y") | (Type::Color, "g") => 1,
                    (Type::Color, "b") => 2,
                    (Type::Color, "a") => 3,
                    // fixme: placeholder copy
                    _ => return Err(CompileError::new(ErrorKind::TypeMismatch, e.pos, format!("a {} has no field '{field}'", type_name(val.ty)))),
                };
                Ok(Val::new(Type::Num, &[val.regs[index]], val.timed))
            }
            ExprKind::Unary(op, inner) => {
                let val = self.expr(inner)?;
                let ok = val.ty == Type::Num || (*op == "-" && val.ty == Type::Vec2);
                if !ok {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::TypeMismatch, e.pos, format!("'{op}' does not apply to a {}", type_name(val.ty))));
                }
                let make = if *op == "-" { Op::Neg } else { Op::Not };
                self.map(val, |a| (move |d| make(d, a), vec![a]), e.pos)
            }
            ExprKind::Binary(op, left, right) => {
                let a = self.expr(left)?;
                let b = self.expr(right)?;
                self.binary(op, a, b, e.pos)
            }
            ExprKind::If(cond, then, otherwise) => self.if_expr(cond, then, otherwise, e.pos),
            ExprKind::Call(name, args) => self.call(name, args, e.pos),
        }
    }

    fn name(&mut self, name: &str, pos: Pos) -> Result<Val> {
        self.reads_t |= name == "t";
        match self.names.get(name) {
            Some(Name::Val(val)) => Ok(*val),
            Some(Name::Input(section, val)) if *section == self.section => Ok(*val),
            // fixme: placeholder copy
            Some(Name::Input(..)) => Err(CompileError::new(ErrorKind::NotAllowedHere, pos, format!("'{name}' is only available in its stage"))),
            // fixme: placeholder copy
            Some(Name::Output) => Err(CompileError::new(ErrorKind::NotAllowedHere, pos, format!("'{name}' is an output and cannot be read"))),
            // fixme: placeholder copy
            None if name == "block" || name == "dur" => Err(CompileError::new(ErrorKind::UnknownName, pos, format!("'{name}' is used before it is set"))),
            // fixme: placeholder copy
            None => Err(CompileError::new(ErrorKind::UnknownName, pos, format!("unknown name '{name}'"))),
        }
    }

    fn map<F, M>(&mut self, val: Val, mut each: F, pos: Pos) -> Result<Val>
    where
        F: FnMut(Reg) -> (M, Vec<Reg>),
        M: Fn(Reg) -> Op,
    {
        let mut regs = Vec::new();
        for &r in val.regs() {
            let (make, inputs) = each(r);
            regs.push(self.op(make, &inputs, pos)?);
        }
        Ok(Val::new(val.ty, &regs, val.timed))
    }

    fn zip(&mut self, a: Val, b: Val, make: fn(Reg, Reg, Reg) -> Op, pos: Pos) -> Result<Val> {
        let ty = if a.ty == Type::Vec2 || b.ty == Type::Vec2 { Type::Vec2 } else { Type::Num };
        let mut regs = Vec::new();
        for k in 0..ty.width() {
            let x = a.regs[if a.ty == Type::Num { 0 } else { k }];
            let y = b.regs[if b.ty == Type::Num { 0 } else { k }];
            regs.push(self.op(|d| make(d, x, y), &[x, y], pos)?);
        }
        Ok(Val::new(ty, &regs, a.timed || b.timed))
    }

    fn binary(&mut self, op: &str, a: Val, b: Val, pos: Pos) -> Result<Val> {
        let mismatch = || {
            // fixme: placeholder copy
            CompileError::new(ErrorKind::TypeMismatch, pos, format!("'{op}' does not apply to {} and {}", type_name(a.ty), type_name(b.ty)))
        };
        let arithmetic = matches!(op, "+" | "-" | "*" | "/");
        let fits = if arithmetic { a.ty != Type::Color && b.ty != Type::Color } else { a.ty == Type::Num && b.ty == Type::Num };
        if !fits {
            return Err(mismatch());
        }
        let (make, swap): (fn(Reg, Reg, Reg) -> Op, bool) = match op {
            "+" => (Op::Add, false),
            "-" => (Op::Sub, false),
            "*" => (Op::Mul, false),
            "/" => (Op::Div, false),
            "<" => (Op::Lt, false),
            ">" => (Op::Lt, true),
            "<=" => (Op::Le, false),
            ">=" => (Op::Le, true),
            "==" => (Op::Eq, false),
            "!=" => (Op::Ne, false),
            "&&" => (Op::And, false),
            _ => (Op::Or, false),
        };
        if swap { self.zip(b, a, make, pos) } else { self.zip(a, b, make, pos) }
    }

    fn if_expr(&mut self, cond: &Expr, then: &Expr, otherwise: &Expr, pos: Pos) -> Result<Val> {
        let c = self.expr(cond)?;
        if c.ty != Type::Num {
            // fixme: placeholder copy
            return Err(CompileError::new(ErrorKind::TypeMismatch, cond.pos, format!("a condition must be a num, not a {}", type_name(c.ty))));
        }
        let c_reg = c.regs[0];
        let branch_mismatch = |a: Type, b: Type| {
            // fixme: placeholder copy
            CompileError::new(ErrorKind::TypeMismatch, pos, format!("the branches of 'if' must have the same type, not {} and {}", type_name(a), type_name(b)))
        };
        if self.is_const(c_reg) {
            let taken = crate::math::truth(self.init[c_reg as usize]);
            let before = self.code.len();
            let a = self.expr(then)?;
            if !taken {
                self.code.truncate(before);
            }
            let after_then = self.code.len();
            let b = self.expr(otherwise)?;
            if taken {
                self.code.truncate(after_then);
            }
            if a.ty != b.ty {
                return Err(branch_mismatch(a.ty, b.ty));
            }
            let chosen = if taken { a } else { b };
            return Ok(Val { timed: chosen.timed || c.timed, ..chosen });
        }
        let outer = std::mem::take(&mut self.code);
        let a = self.expr(then);
        let then_code = std::mem::take(&mut self.code);
        let b = self.expr(otherwise);
        let else_code = std::mem::replace(&mut self.code, outer);
        let (a, b) = (a?, b?);
        if a.ty != b.ty {
            return Err(branch_mismatch(a.ty, b.ty));
        }
        let result: Vec<Reg> = (0..a.ty.width()).map(|_| self.alloc()).collect::<Result<_>>()?;
        if (self.section != Section::Top && !self.hoisting) || then_code.len() + else_code.len() <= BRANCHLESS {
            self.splice(then_code, pos)?;
            self.splice(else_code, pos)?;
            for (k, &r) in result.iter().enumerate() {
                self.push(Op::Select(r, c_reg, a.regs[k], b.regs[k]), pos)?;
            }
        } else {
            let jump_else = self.code.len();
            self.push(Op::JumpUnless(c_reg, 0), pos)?;
            self.splice(then_code, pos)?;
            for (k, &r) in result.iter().enumerate() {
                self.push(Op::Mov(r, a.regs[k]), pos)?;
            }
            let jump_end = self.code.len();
            self.push(Op::Jump(0), pos)?;
            self.code[jump_else] = Op::JumpUnless(c_reg, self.code.len() as u32);
            self.splice(else_code, pos)?;
            for (k, &r) in result.iter().enumerate() {
                self.push(Op::Mov(r, b.regs[k]), pos)?;
            }
            self.code[jump_end] = Op::Jump(self.code.len() as u32);
        }
        Ok(Val::new(a.ty, &result, c.timed || a.timed || b.timed))
    }

    fn call(&mut self, name: &str, args: &[Expr], pos: Pos) -> Result<Val> {
        if matches!(name, "rand" | "sample" | "smooth") && self.section == Section::Top {
            // fixme: placeholder copy
            return Err(CompileError::new(ErrorKind::NotAllowedHere, pos, format!("'{name}' is only available in a stage")));
        }
        if !BUILTINS.contains(&name) {
            // fixme: placeholder copy
            return Err(CompileError::new(ErrorKind::BadCall, pos, format!("unknown function '{name}'")));
        }
        let vals = args.iter().map(|a| self.expr(a)).collect::<Result<Vec<_>>>()?;
        let types: Vec<Type> = vals.iter().map(|v| v.ty).collect();
        let timed = vals.iter().any(|v| v.timed);
        let bad = || {
            let got = types.iter().map(|&t| type_name(t)).collect::<Vec<_>>().join(", ");
            // fixme: placeholder copy
            CompileError::new(ErrorKind::BadCall, pos, format!("'{name}' does not take ({got})"))
        };
        use Type::{Color, Num, Vec2};
        let generic = |n: usize| types.len() == n && (types[0] == Num || types[0] == Vec2) && types.iter().all(|&t| t == types[0]);
        let unary = |c: &mut Compiler, make: fn(Reg, Reg) -> Op| c.map(vals[0], |a| (move |d| make(d, a), vec![a]), pos);
        let result = match name {
            "abs" | "floor" | "round" | "fract" if generic(1) => match name {
                "abs" => unary(self, Op::Abs)?,
                "floor" => unary(self, Op::Floor)?,
                "round" => unary(self, Op::Round)?,
                _ => {
                    let floor = unary(self, Op::Floor)?;
                    self.zip(vals[0], floor, Op::Sub, pos)?
                }
            },
            "min" | "max" | "mod" if generic(2) => {
                let make = match name {
                    "min" => Op::Min,
                    "max" => Op::Max,
                    _ => Op::Mod,
                };
                self.zip(vals[0], vals[1], make, pos)?
            }
            "clamp" if generic(3) => {
                let low = self.zip(vals[0], vals[1], Op::Max, pos)?;
                self.zip(low, vals[2], Op::Min, pos)?
            }
            "mix" if types.len() == 3 && types[0] == types[1] && types[2] == Num => {
                let ty = types[0];
                let mut regs = Vec::new();
                for k in 0..ty.width() {
                    let (a, b, t) = (vals[0].regs[k], vals[1].regs[k], vals[2].regs[0]);
                    let diff = self.op(|d| Op::Sub(d, b, a), &[b, a], pos)?;
                    let scaled = self.op(|d| Op::Mul(d, diff, t), &[diff, t], pos)?;
                    regs.push(self.op(|d| Op::Add(d, a, scaled), &[a, scaled], pos)?);
                }
                Val::new(ty, &regs, timed)
            }
            "snap" if types.len() == 2 && (types[0] == Num || types[0] == Vec2) && types[1] == Num => {
                let divided = self.zip(vals[0], vals[1], Op::Div, pos)?;
                let floored = self.map(divided, |a| (move |d| Op::Floor(d, a), vec![a]), pos)?;
                self.zip(floored, vals[1], Op::Mul, pos)?
            }
            "sqrt" | "sin" | "cos" if types == [Num] => match name {
                "sqrt" => unary(self, Op::Sqrt)?,
                "sin" => unary(self, Op::Sin)?,
                _ => unary(self, Op::Cos)?,
            },
            "len" if types == [Vec2] => {
                let [x, y, ..] = vals[0].regs;
                let xx = self.op(|d| Op::Mul(d, x, x), &[x], pos)?;
                let yy = self.op(|d| Op::Mul(d, y, y), &[y], pos)?;
                let sum = self.op(|d| Op::Add(d, xx, yy), &[xx, yy], pos)?;
                let root = self.op(|d| Op::Sqrt(d, sum), &[sum], pos)?;
                Val::new(Num, &[root], timed)
            }
            "vec2" if types == [Num, Num] => Val::new(Vec2, &[vals[0].regs[0], vals[1].regs[0]], timed),
            "hsl" if types == [Num, Num, Num] => {
                let d = self.alloc_run(4)?;
                self.push(Op::Hsl(d, vals[0].regs[0], vals[1].regs[0], vals[2].regs[0]), pos)?;
                Val::new(Color, &[d, d + 1, d + 2, d + 3], timed)
            }
            "hash" if (1..=3).contains(&types.len()) && types.iter().all(|&t| t == Num) => {
                let zero = self.constant(0.0)?;
                let arg = |k: usize| vals.get(k).map_or(zero, |v| v.regs[0]);
                let (a, b, c) = (arg(0), arg(1), arg(2));
                let r = self.op(|d| Op::Hash(d, a, b, c), &[a, b, c], pos)?;
                Val::new(Num, &[r], timed)
            }
            "rand" if types == [Num] => {
                let k = vals[0].regs[0];
                let zero = self.constant(0.0)?;
                let d = self.alloc()?;
                let op = if self.section == Section::Blocks { Op::Hash(d, vm::COL, vm::ROW, k) } else { Op::Hash(d, vm::I, k, zero) };
                self.push(op, pos)?;
                Val::new(Num, &[d], timed)
            }
            "sample" | "smooth" if types == [Vec2] => {
                let d = self.alloc_run(4)?;
                let (x, y) = (vals[0].regs[0], vals[0].regs[1]);
                self.push(if name == "smooth" { Op::Smooth(d, x, y) } else { Op::Sample(d, x, y) }, pos)?;
                Val::new(Color, &[d, d + 1, d + 2, d + 3], timed)
            }
            "cell" if types == [Num] => {
                let d = self.alloc_run(2)?;
                self.push(Op::Cell(d, vals[0].regs[0]), pos)?;
                Val::new(Vec2, &[d, d + 1], timed)
            }
            _ => return Err(bad()),
        };
        Ok(Val { timed, ..result })
    }
}
