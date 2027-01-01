pub mod diff;
pub mod events;
pub mod highlight;
pub mod markdown;
mod mend;
pub mod ops;
pub mod shader;

use pixel_core::face::FontFace;
use pixel_core::fonts::{Face, REGULAR};
use pixel_core::{Engine, EngineEvent, HostColors};
use serde_json::json;

pub use events::event_json;
pub use ops::{HostOps, IdMap, NoHostOps, OpOutcome, answer_layout_query, apply_ops, measured_rects};

pub const PROTOCOL_VERSION: u32 = 1;

static UI_FONT_BYTES: &[u8] = include_bytes!("../../../assets/fonts/InterVariable.ttf");
static MONO_FONT_BYTES: &[u8] = include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf");

const SYSTEM_UI_FONT: &str = "/System/Library/Fonts/SFNS.ttf";
const SYSTEM_UI_ITALIC_FONT: &str = "/System/Library/Fonts/SFNSItalic.ttf";
const UI_WEIGHTS: [u16; 4] = [400, 500, 600, 700];

fn system_font(path: &str) -> Option<&'static [u8]> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    Some(Box::leak(std::fs::read(path).ok()?.into_boxed_slice()))
}

struct UiFace {
    weight: u16,
    italic: bool,
    face: Face,
}

struct DefaultFonts {
    mono: Face,
    ui: Vec<UiFace>,
}

fn ui_faces() -> Vec<UiFace> {
    let upright = system_font(SYSTEM_UI_FONT).filter(|bytes| FontFace::system(bytes, REGULAR).is_some());
    let italic = upright.and_then(|_| system_font(SYSTEM_UI_ITALIC_FONT));
    [(Some(upright.unwrap_or(UI_FONT_BYTES)), false), (italic, true)]
        .into_iter()
        .filter_map(|(bytes, italic)| Some((bytes?, italic)))
        .flat_map(|(bytes, italic)| UI_WEIGHTS.into_iter().filter_map(move |weight| Some(UiFace { weight, italic, face: Face::new(FontFace::system(bytes, weight)?) })))
        .collect()
}

static DEFAULT_FONTS: std::sync::OnceLock<DefaultFonts> = std::sync::OnceLock::new();

fn parsed_default_fonts() -> &'static DefaultFonts {
    DEFAULT_FONTS.get_or_init(|| DefaultFonts { mono: Face::new(FontFace::parse(MONO_FONT_BYTES).expect("bundled font parses")), ui: ui_faces() })
}

pub fn default_fonts() -> pixel_core::fonts::FontRegistry {
    let fonts = parsed_default_fonts();
    let (first, rest) = fonts.ui.split_first().expect("the bundled font has weights");
    let mut registry = pixel_core::fonts::FontRegistry::new(fonts.mono.clone(), first.face.clone());
    for ui in rest {
        registry.add_face(pixel_core::fonts::SANS_SERIF, ui.weight, ui.italic, ui.face.clone(), "system:sans-serif");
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
        "lineHeight": engine.line_height(),
        "displayScale": engine.display_scale,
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
