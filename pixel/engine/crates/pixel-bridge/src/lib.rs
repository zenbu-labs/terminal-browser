pub mod diff;
pub mod events;
pub mod highlight;
pub mod markdown;
mod mend;
pub mod ops;
pub mod shader;

use pixel_core::optical::OpticalFace;
use pixel_core::{Engine, EngineEvent, HostColors, fontdue};
use serde_json::json;

pub use events::event_json;
pub use ops::{HostOps, IdMap, NoHostOps, OpOutcome, answer_layout_query, apply_ops, measured_rects};

pub const PROTOCOL_VERSION: u32 = 1;

static UI_FONT_BYTES: &[u8] = include_bytes!("../../../assets/fonts/InterVariable.ttf");
static MONO_FONT_BYTES: &[u8] = include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf");

const SYSTEM_UI_FONT: &str = "/System/Library/Fonts/SFNS.ttf";
const SYSTEM_UI_ITALIC_FONT: &str = "/System/Library/Fonts/SFNSItalic.ttf";
const UI_WEIGHTS: [u16; 4] = [400, 500, 600, 700];

fn load_font(bytes: &[u8]) -> fontdue::Font {
    let font = fontdue::Font::from_bytes(bytes, fontdue::FontSettings::default()).expect("bundled font parses");
    pixel_core::kerning::remember(bytes, &font);
    font
}

fn system_font(path: &str) -> Option<&'static [u8]> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    Some(Box::leak(std::fs::read(path).ok()?.into_boxed_slice()))
}

struct UiFace {
    weight: u16,
    italic: bool,
    optical: std::sync::Arc<OpticalFace>,
}

struct DefaultFonts {
    mono: fontdue::Font,
    body: pixel_core::fonts::Face,
    ui: Vec<UiFace>,
}

fn ui_faces() -> Vec<UiFace> {
    let upright = system_font(SYSTEM_UI_FONT).filter(|bytes| OpticalFace::new(bytes, 0, 400).is_some());
    let italic = upright.and_then(|_| system_font(SYSTEM_UI_ITALIC_FONT));
    [(Some(upright.unwrap_or(UI_FONT_BYTES)), false), (italic, true)]
        .into_iter()
        .filter_map(|(bytes, italic)| Some((bytes?, italic)))
        .flat_map(|(bytes, italic)| UI_WEIGHTS.into_iter().filter_map(move |weight| Some(UiFace { weight, italic, optical: std::sync::Arc::new(OpticalFace::new(bytes, 0, weight)?) })))
        .collect()
}

static DEFAULT_FONTS: std::sync::OnceLock<DefaultFonts> = std::sync::OnceLock::new();

fn parsed_default_fonts() -> &'static DefaultFonts {
    DEFAULT_FONTS.get_or_init(|| {
        let ui = ui_faces();
        let body = ui.first().and_then(|face| face.optical.body().cloned()).unwrap_or_else(|| load_font(UI_FONT_BYTES));
        DefaultFonts { mono: load_font(MONO_FONT_BYTES), body: std::sync::Arc::new(body), ui }
    })
}

pub fn default_fonts() -> pixel_core::fonts::FontRegistry {
    let fonts = parsed_default_fonts();
    let mut registry = pixel_core::fonts::FontRegistry::new(fonts.mono.clone(), (*fonts.body).clone());
    for face in &fonts.ui {
        registry.add_optical_face(pixel_core::fonts::SANS_SERIF, face.weight, face.italic, face.optical.clone(), fonts.body.clone(), "system:sans-serif");
    }
    registry
}

pub fn prepare_default_fonts() {
    parsed_default_fonts();
}

pub fn engine_info(engine: &Engine) -> serde_json::Value {
    let (width, height) = engine.comp.window;
    let (cell_w, cell_h) = engine.cell;
    let mut info = json!({
        "width": width,
        "height": height,
        "cellWidth": cell_w,
        "cellHeight": cell_h,
        "basePx": engine.base_px,
        "device": device_json(&engine.device),
        "colors": colors_json(&engine.colors),
        "protocol": PROTOCOL_VERSION,
        "backendApi": pixel_core::backend::API_VERSION,
    });
    info.as_object_mut().expect("info is an object").extend(engine.backend.describe());
    info
}

pub fn device_json(device: &pixel_core::Device) -> serde_json::Value {
    json!({
        "name": device.name,
        "lattice": [device.lattice.0, device.lattice.1],
        "colors": match device.colors {
            pixel_core::ColorDepth::TrueColor => "truecolor",
            pixel_core::ColorDepth::Indexed256 => "256",
            pixel_core::ColorDepth::Indexed16 => "16",
            pixel_core::ColorDepth::Monochrome => "mono",
        },
        "pointer": match device.pointer {
            pixel_core::Pointer::Precise => "precise",
            pixel_core::Pointer::Coarse => "coarse",
        },
    })
}

pub fn colors_json(colors: &HostColors) -> serde_json::Value {
    json!({
        "foreground": colors.foreground,
        "background": colors.background,
        "palette": colors.palette,
    })
}

pub struct Bridge {
    pub ids: Vec<IdMap>,
}

impl Bridge {
    pub fn new(engine: &Engine) -> Self {
        let ids = (0..engine.comp.views.len()).map(|view| IdMap::new(engine.comp.views[view].tree.root())).collect();
        Self { ids }
    }

    pub fn apply(&mut self, engine: &mut Engine, ops: &str, host: &mut dyn HostOps) -> OpOutcome {
        apply_ops(engine, &mut self.ids, ops, host)
    }

    pub fn event(&self, event: &EngineEvent, engine: &Engine) -> Option<String> {
        event_json(event, engine, &self.ids)
    }
}
