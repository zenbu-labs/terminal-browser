#![allow(dead_code)]

use pixel_shader::{BlockInput, BlockOutput, Cell, EmitOutput, ErrorKind, Pixels, Program, Source, Value};

pub fn compile(source: &str) -> Program {
    Program::compile(source).unwrap_or_else(|e| panic!("{e}\n{source}"))
}

pub fn fails(source: &str) -> (ErrorKind, u32, u32) {
    let e = Program::compile(source).expect_err(source);
    (e.kind, e.line, e.col)
}

pub fn cells(n: usize) -> Vec<Cell> {
    (0..n).map(|k| Cell { x: k as f32 * 8.0, y: 0.0, w: 8.0, h: 16.0 }).collect()
}

pub struct Run<'a> {
    pub t: f32,
    pub size: [f32; 2],
    pub font: f32,
    pub origin: [f32; 2],
    pub view: [f32; 2],
    pub cells: &'a [Cell],
    pub params: Vec<Value>,
    pub pixels: Option<Pixels<'a>>,
}

impl Run<'_> {
    pub fn emit(&self, program: &Program, i: u32) -> EmitOutput {
        let source = Source { t: self.t, size: self.size, font: self.font, origin: self.origin, view: self.view, cells: self.cells, params: &self.params, pixels: self.pixels };
        program.frame(&source).emit(i).unwrap()
    }

    pub fn block(&self, program: &Program, input: BlockInput) -> BlockOutput {
        let source = Source { t: self.t, size: self.size, font: self.font, origin: self.origin, view: self.view, cells: self.cells, params: &self.params, pixels: self.pixels };
        program.frame(&source).block(&input).unwrap()
    }
}

pub fn run(t: f32) -> Run<'static> {
    Run { t, size: [80.0, 16.0], font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: vec![], pixels: None }
}

pub fn emit_with(prelude: &str, body: &str, t: f32) -> EmitOutput {
    let program = compile(&format!("pxs 1\n{prelude}\nemit 1 {{\n{body}\n}}"));
    let params = program.defaults();
    Run { params, ..run(t) }.emit(&program, 0)
}

pub fn num(expr: &str) -> f32 {
    emit_with("", &format!("side = {expr}"), 0.0).side
}

pub fn num_at(expr: &str, t: f32) -> f32 {
    emit_with("", &format!("side = {expr}"), t).side
}

pub fn vec(expr: &str) -> [f32; 2] {
    emit_with("", &format!("pos = {expr}"), 0.0).pos
}

pub fn color(expr: &str) -> [f32; 4] {
    emit_with("", &format!("color = {expr}"), 0.0).color
}

pub fn block_input(col: u32, row: u32) -> BlockInput {
    BlockInput { col, row, src: [1.0, 1.0, 1.0, 1.0], char: 0 }
}

pub fn bits_of(values: &[f32]) -> Vec<u32> {
    values.iter().map(|v| v.to_bits()).collect()
}

pub fn fnv(hash: &mut u64, values: &[f32]) {
    for v in values {
        for byte in v.to_bits().to_le_bytes() {
            *hash ^= byte as u64;
            *hash = hash.wrapping_mul(0x100000001b3);
        }
    }
}
