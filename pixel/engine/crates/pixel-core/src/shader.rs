use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub use pixel_shader::{BlockInput, BlockOutput, EmitOutput, Frame as ShaderFrame, Pixels as ShaderPixels, Cell as ShaderCell, CompileError, ErrorKind as ShaderErrorKind, Program, Type as ShaderType, Value as ShaderValue, Picture};

#[derive(Clone, Debug)]
pub struct ShaderProgram(pub Arc<Program>);

impl PartialEq for ShaderProgram {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

// What a span shader reads: the glyphs of its text alone, or everything drawn in its cells (background, selection
// highlight and glyphs), which its output then replaces.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ShaderSource {
    #[default]
    Ink,
    Cells,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ShaderProps {
    pub id: String,
    pub program: ShaderProgram,
    pub params: Vec<ShaderValue>,
    pub time: Option<f32>,
    pub fps: Option<f32>,
    pub unclipped: bool,
    pub source: ShaderSource,
    pub margin: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SpanShader {
    pub start: usize,
    pub end: usize,
    pub shader: ShaderProps,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ShaderClock {
    pub start: Instant,
    pub ended: bool,
}

#[derive(Default)]
struct Registry {
    programs: Vec<ShaderProgram>,
    by_source: HashMap<String, u32>,
}

static REGISTRY: Mutex<Option<Registry>> = Mutex::new(None);

pub fn compile_shader(source: &str) -> Result<u32, CompileError> {
    let mut registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
    let registry = registry.get_or_insert_with(Registry::default);
    if let Some(&handle) = registry.by_source.get(source) {
        return Ok(handle);
    }
    let program = Program::compile(source)?;
    let handle = registry.programs.len() as u32;
    registry.programs.push(ShaderProgram(Arc::new(program)));
    registry.by_source.insert(source.to_string(), handle);
    Ok(handle)
}

pub fn shader_program(handle: u32) -> Option<ShaderProgram> {
    let registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
    registry.as_ref()?.programs.get(handle as usize).cloned()
}

impl ShaderProps {
    pub fn new(id: impl Into<String>, program: ShaderProgram) -> Self {
        let params = program.0.defaults();
        ShaderProps { id: id.into(), program, params, time: None, fps: None, unclipped: false, source: ShaderSource::Ink, margin: 0.0 }
    }

    pub fn grown(mut self, margin: f32) -> Self {
        self.margin = margin;
        self
    }

    pub fn param(mut self, name: &str, value: ShaderValue) -> Self {
        if let Some(at) = self.program.0.params().iter().position(|p| p.name == name && p.default.ty() == value.ty()) {
            self.params[at] = value;
        }
        self
    }

    pub fn reading_cells(mut self) -> Self {
        self.source = ShaderSource::Cells;
        self
    }

    pub fn unclipped(mut self) -> Self {
        self.unclipped = true;
        self
    }

    pub fn at(mut self, time: f32) -> Self {
        self.time = Some(time);
        self
    }
}

pub(crate) fn sync_clocks(clocks: &mut HashMap<String, ShaderClock>, ids: impl Iterator<Item = String>, now: Instant) {
    let ids: Vec<String> = ids.collect();
    clocks.retain(|id, _| ids.contains(id));
    for id in ids {
        clocks.entry(id).or_insert(ShaderClock { start: now, ended: false });
    }
}
