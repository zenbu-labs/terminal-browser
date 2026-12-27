use std::collections::HashMap;


use pixel_core::{
    Align, Axis, ScrollAlign, BlendMode, Border, BorderSide, Color, Dimension, Edges, Engine, FlexDirection, Gutter,
    HighlightArea, ImageProps, InputProps, Inset, InsetValue, Justify, LineCap, LineJoin,
    CutAt, Ellipsis, Filter, Layout, LinearGradient, Mask, MenuMode, NodeId, Paint, StopAt,
    Overflow, Position, Props, ScrollAnchor, ScrollFollow, ScrollbarStyle, SelectionMode, ShapeProps, ShapeStroke,
    SlotKind, Style, TextLink, TextSpan, Tree, parse_path_data,
};
use serde::Deserialize;

pub struct IdMap {
    to_node: HashMap<u32, NodeId>,
    to_ext: HashMap<NodeId, u32>,
}

impl IdMap {
    pub fn new(root: NodeId) -> Self {
        let mut map = Self {
            to_node: HashMap::new(),
            to_ext: HashMap::new(),
        };
        map.insert(0, root);
        map
    }

    fn insert(&mut self, ext: u32, node: NodeId) {
        self.to_node.insert(ext, node);
        self.to_ext.insert(node, ext);
    }

    fn forget(&mut self, ext: u32) {
        if let Some(node) = self.to_node.remove(&ext) {
            self.to_ext.remove(&node);
        }
    }

    pub fn node(&self, ext: u32) -> Option<NodeId> {
        self.to_node.get(&ext).copied()
    }

    fn live(&self, tree: &Tree, ext: u32) -> Option<NodeId> {
        let node = self.node(ext).filter(|&node| tree.contains(node));
        if node.is_none() {
            pixel_core::logging::debug("ops", format!("ignored an op on node {ext}, which is not in the tree"));
        }
        node
    }

    fn forget_subtree(&mut self, tree: &Tree, node: NodeId) {
        let mut stack = vec![node];
        while let Some(node) = stack.pop() {
            if let Some(ext) = self.to_ext.remove(&node) {
                self.to_node.remove(&ext);
            }
            stack.extend_from_slice(tree.children(node));
        }
    }

    pub fn ext(&self, node: NodeId) -> Option<u32> {
        self.to_ext.get(&node).copied()
    }

    pub fn exts(&self, path: &[NodeId]) -> Vec<u32> {
        path.iter().filter_map(|&node| self.ext(node)).collect()
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Op {
    Create {
        id: u32,
        props: PropsDto,
    },
    InsertBefore {
        parent: u32,
        child: u32,
        before: Option<u32>,
    },
    Remove {
        id: u32,
    },
    Forget {
        id: u32,
    },
    Update {
        id: u32,
        props: PropsDto,
    },
    Clear {
        id: u32,
    },
    Focus {
        id: Option<u32>,
    },
    Blur {
        id: u32,
    },
    ScrollIntoView {
        id: u32,
        #[serde(default)]
        align: AlignDto,
        #[serde(default)]
        smooth: bool,
        #[serde(default)]
        reveal: bool,
    },
    ScrollTo {
        id: u32,
        offset: f32,
        #[serde(default)]
        smooth: bool,
        #[serde(default)]
        reveal: bool,
        #[serde(default)]
        axis: AxisDto,
    },
    ScrollBy {
        id: u32,
        delta: f32,
        #[serde(default)]
        reveal: bool,
        #[serde(default)]
        axis: AxisDto,
    },
    SetClearColor {
        color: Color,
    },
    SetSplit {
        fraction: Option<f32>,
    },
    AddView {},
    SetPane {
        #[serde(default = "default_pane_slot")]
        slot: usize,
        view: usize,
    },
    SetInspectMode {
        on: bool,
        #[serde(default)]
        view: usize,
    },
    SetMenuMode {
        mode: MenuModeOp,
    },
    ChooseMenuItem {
        key: Option<String>,
    },
    SetFocusClick {
        on: bool,
    },
    SetUnfocusedHover {
        on: Option<bool>,
    },
    SetCopyOnSelect {
        on: bool,
    },
    SetShaderFps {
        fps: f32,
    },
    Highlight {
        view: usize,
        id: Option<u32>,
        #[serde(default)]
        area: Option<String>,
    },
    QueryLayout {
        #[serde(default)]
        ids: Option<Vec<u32>>,
    },
    RequestIdle {
        request: u64,
    },
    ReleasePaint {},
    ProfileStart {},
    ProfileStop {},
    SetLogCapture {
        on: bool,
    },
    SetLogFile {
        #[serde(default)]
        path: Option<String>,
    },
    SetCpuThrottle {
        rate: f32,
    },
    #[serde(rename_all = "camelCase")]
    SetRender {
        #[serde(default)]
        max_fps: Option<f32>,
    },
    RegisterFont {
        request: u64,
        family: String,
        path: String,
        #[serde(default)]
        weight: Option<u16>,
        #[serde(default)]
        italic: bool,
    },
    SetTitle {
        text: String,
    },
    ReportResume {
        body: String,
    },
    SetStatus {
        #[serde(default)]
        id: Option<String>,
        state: String,
        #[serde(default)]
        kind: Option<String>,
        #[serde(default)]
        progress: Option<u8>,
        #[serde(default)]
        app: Option<String>,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        msg: Option<String>,
    },
    BackendMessage {
        message: serde_json::Value,
    },
    InputSplice {
        id: u32,
        start: usize,
        end: usize,
        text: String,
    },
    InputSelectAll {
        id: u32,
    },
    InsertMark {
        id: u32,
        mark: u64,
        #[serde(default)]
        offset: Option<usize>,
    },
    RemoveMark {
        id: u32,
        mark: u64,
    },
    RichClipboard {
        token: u64,
        marks: Vec<RichClipMarkDto>,
    },
    ResolveEvent {
        token: u64,
        prevented: bool,
    },
    AckKey {
        token: u64,
    },
    AckChange {
        token: u64,
    },
    Shown {},
    RequestClipboardImage {},
    SetClipboard {
        text: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RichClipMarkDto {
    index: usize,
    data: String,
}

fn register_font(engine: &mut Engine, request: u64, family: &str, path: &str, weight: u16, italic: bool) -> String {
    let loaded = std::fs::read(path).map_err(|e| e.to_string()).and_then(|bytes| {
        let font = pixel_core::fontdue::Font::from_bytes(bytes.as_slice(), pixel_core::fontdue::FontSettings::default()).map_err(str::to_string)?;
        pixel_core::kerning::remember(&bytes, &font);
        Ok(font)
    });
    match loaded {
        Ok(font) => {
            engine.add_font_face(family, weight, italic, font, path);
            serde_json::json!({ "type": "fontRegistered", "request": request })
        }
        Err(error) => serde_json::json!({ "type": "fontRegistered", "request": request, "path": path, "error": error }),
    }
    .to_string()
}

fn default_pane_slot() -> usize {
    1
}

#[derive(Deserialize)]
struct Envelope<'a> {
    #[serde(default)]
    view: usize,
    #[serde(default)]
    seq: Option<u64>,
    // we want to use slices instead of Value trees since batches can hold tens of thousands of ops 
    #[serde(borrow)]
    ops: Vec<&'a serde_json::value::RawValue>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum FamilyDto {
    One(String),
    Stack(Vec<String>),
}

#[derive(Deserialize)]
#[serde(untagged)]
enum WeightDto {
    Number(f64),
    Named(String),
}

fn split_families(list: &str) -> Vec<String> {
    list.split(',').map(|name| name.trim().trim_matches(|c| c == '"' || c == '\'').to_string()).filter(|name| !name.is_empty()).collect()
}

impl WeightDto {
    fn value(self) -> u16 {
        match self {
            WeightDto::Number(weight) => weight.round().clamp(1.0, 1000.0) as u16,
            WeightDto::Named(name) if name == "bold" => pixel_core::fonts::BOLD,
            WeightDto::Named(_) => pixel_core::fonts::REGULAR,
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct PropsDto {
    style: StyleDto,
    text: Option<String>,
    key: Option<String>,
    clickable: bool,
    modal: bool,
    hidden: bool,
    input: Option<InputDto>,
    image: Option<ImageDto>,
    surface: Option<u32>,
    slot: Option<String>,
    mark: Option<u64>,
    marks: Vec<MarkInitDto>,
    content_height: Option<f32>,
    shape: Option<ShapeDto>,
    scroll_events: bool,
    stick_events: bool,
    wheel_events: bool,
    pointer_events: bool,
    hover_events: bool,
    outside_click_events: bool,
    context_menu_events: bool,
    link_menu_only: bool,
    link_drag_only: bool,
    drag_events: bool,
    selection_events: bool,
    move_events: bool,
    key_events: bool,
    mouse_down_events: bool,
    wheel_cancel: bool,
    key_cancel: bool,
    cancel_keys: Vec<String>,
    mouse_down_cancel: bool,
    spans: Vec<SpanDto>,
    shaders: Vec<SpanShaderDto>,
    shader: Option<ShaderDto>,
}

#[derive(Deserialize)]
struct ShaderDto {
    id: String,
    program: u32,
    #[serde(default)]
    params: Vec<serde_json::Value>,
    #[serde(default)]
    time: Option<f32>,
    #[serde(default)]
    fps: Option<f32>,
    #[serde(default)]
    overflow: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    margin: Option<f32>,
}

#[derive(Deserialize)]
struct SpanShaderDto {
    start: usize,
    end: usize,
    #[serde(flatten)]
    shader: ShaderDto,
}

impl ShaderDto {
    fn into_props(self) -> Option<pixel_core::shader::ShaderProps> {
        use pixel_core::shader::{ShaderProps, ShaderValue, shader_program};
        let program = shader_program(self.program)?;
        let numbers = |v: &serde_json::Value| v.as_array().map(|a| a.iter().map(|n| n.as_f64().unwrap_or(0.0) as f32).collect::<Vec<_>>());
        let params = program
            .0
            .params()
            .iter()
            .enumerate()
            .map(|(k, param)| {
                let given = self.params.get(k);
                match (param.default, given) {
                    (ShaderValue::Num(_), Some(v)) if v.is_number() => ShaderValue::Num(v.as_f64().unwrap_or(0.0) as f32),
                    (ShaderValue::Vec2(_), Some(v)) => match numbers(v).as_deref() {
                        Some(&[x, y]) => ShaderValue::Vec2([x, y]),
                        _ => param.default,
                    },
                    (ShaderValue::Color(_), Some(v)) => match numbers(v).as_deref() {
                        Some(&[r, g, b, a]) => ShaderValue::Color([r / 255.0, g / 255.0, b / 255.0, a / 255.0]),
                        _ => param.default,
                    },
                    _ => param.default,
                }
            })
            .collect();
        Some(ShaderProps { id: self.id, program, params, time: self.time, fps: self.fps.filter(|f| f.is_finite()).map(|f| f.max(0.0)), unclipped: self.overflow.as_deref() == Some("visible"), source: if self.source.as_deref() == Some("cells") { pixel_core::shader::ShaderSource::Cells } else { pixel_core::shader::ShaderSource::Ink }, margin: self.margin.filter(|m| m.is_finite()).unwrap_or(0.0) })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StrokeDto {
    width: f32,
    color: Color,
    #[serde(default)]
    cap: Option<String>,
    #[serde(default)]
    join: Option<String>,
    #[serde(default)]
    dash: Vec<f32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShapeDto {
    d: String,
    #[serde(default)]
    stroke: Option<StrokeDto>,
    #[serde(default)]
    fill: Option<Color>,
    #[serde(default)]
    view_box: Option<f32>,
    #[serde(default)]
    glyph: Option<String>,
}

impl ShapeDto {
    fn into_props(self) -> ShapeProps {
        ShapeProps {
            cmds: parse_path_data(&self.d),
            view_box: self.view_box,
            glyph: self.glyph,
            fill: self.fill,
            stroke: self.stroke.map(|stroke| ShapeStroke {
                width: stroke.width,
                color: stroke.color,
                cap: match stroke.cap.as_deref() {
                    Some("butt") => LineCap::Butt,
                    Some("square") => LineCap::Square,
                    _ => LineCap::Round,
                },
                join: match stroke.join.as_deref() {
                    Some("miter") => LineJoin::Miter,
                    Some("bevel") => LineJoin::Bevel,
                    _ => LineJoin::Round,
                },
                dash: stroke.dash,
            }),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpanDto {
    start: usize,
    end: usize,
    color: Color,
    #[serde(default)]
    background: Option<Color>,
    #[serde(default)]
    bold: bool,
    #[serde(default)]
    italic: bool,
    #[serde(default)]
    underline: bool,
    #[serde(default)]
    strikethrough: bool,
    #[serde(default)]
    link: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImageDto {
    src: String,
    #[serde(default)]
    confirmed_equal_to: Vec<String>,
    #[serde(default)]
    glyph: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct InputDto {
    initial: String,
    value: Option<String>,
    seen_change: u64,
    marks: Vec<MarkInitDto>,
    caret_color: Option<Color>,
    caret_shape: CaretShapeDto,
    selection_color: Option<Color>,
    auto_focus: bool,
    submit: bool,
    lines: bool,
    pastes: bool,
    paste_cancel: bool,
    gutter: Option<GutterDto>,
    active_line: Option<Color>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
enum CaretShapeDto {
    #[default]
    Bar,
    Block,
    Underscore,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GutterDto {
    color: Color,
    active_color: Color,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MarkInitDto {
    id: u64,
    offset: usize,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum DimensionDto {
    Px(f32),
    Named(String),
}

#[derive(Deserialize)]
#[serde(untagged)]
enum EdgesDto {
    All(f32),
    Sides {
        #[serde(default)]
        left: f32,
        #[serde(default)]
        right: f32,
        #[serde(default)]
        top: f32,
        #[serde(default)]
        bottom: f32,
    },
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct InsetDto {
    left: Option<DimensionDto>,
    top: Option<DimensionDto>,
    right: Option<DimensionDto>,
    bottom: Option<DimensionDto>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum BorderDto {
    Uniform {
        width: f32,
        color: Color,
    },
    Sides {
        #[serde(default)]
        top: Option<(f32, Color)>,
        #[serde(default)]
        right: Option<(f32, Color)>,
        #[serde(default)]
        bottom: Option<(f32, Color)>,
        #[serde(default)]
        left: Option<(f32, Color)>,
    },
}

impl BorderDto {
    fn into_border(self) -> Border {
        let side = |s: Option<(f32, Color)>| s.map(|(width, color)| BorderSide { width, color });
        match self {
            BorderDto::Uniform { width, color } => Border::all(width, color),
            BorderDto::Sides {
                top,
                right,
                bottom,
                left,
            } => Border {
                top: side(top),
                right: side(right),
                bottom: side(bottom),
                left: side(left),
            },
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ScrollbarDto {
    width: Option<f32>,
    hover_width: Option<f32>,
    margin: Option<f32>,
    min_thumb: Option<f32>,
    radius: Option<f32>,
    thumb_color: Option<Color>,
    thumb_hover_color: Option<Color>,
    track_color: Option<Color>,
}

impl ScrollbarDto {
    fn into_style(self, rem: f32) -> ScrollbarStyle {
        let defaults = ScrollbarStyle::for_rem(rem);
        ScrollbarStyle {
            width: self.width.unwrap_or(defaults.width),
            hover_width: self.hover_width.unwrap_or(defaults.hover_width),
            margin: self.margin.unwrap_or(defaults.margin),
            min_thumb: self.min_thumb.unwrap_or(defaults.min_thumb),
            radius: self.radius,
            thumb_color: self.thumb_color.unwrap_or(defaults.thumb_color),
            thumb_hover_color: self.thumb_hover_color.unwrap_or(defaults.thumb_hover_color),
            track_color: self.track_color.unwrap_or(defaults.track_color),
        }
    }
}

#[derive(Deserialize)]
struct GradientStopDto {
    at: f32,
    color: Color,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum PaintDto {
    Solid(Color),
    Gradient {
        from: (f32, f32),
        to: (f32, f32),
        stops: Vec<GradientStopDto>,
    },
}

impl PaintDto {
    fn into_paint(self) -> Paint {
        match self {
            PaintDto::Solid(color) => Paint::Solid(color),
            PaintDto::Gradient { from, to, stops } => Paint::Gradient(LinearGradient {
                from,
                to,
                stops: stops.into_iter().map(|s| (s.at, s.color)).collect(),
            }),
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum StopAtDto {
    Fraction(f32),
    Named(String),
}

#[derive(Deserialize)]
struct MaskStopDto {
    at: StopAtDto,
    alpha: f32,
}

#[derive(Deserialize)]
struct MaskDto {
    from: (f32, f32),
    to: (f32, f32),
    stops: Vec<MaskStopDto>,
}

impl MaskDto {
    fn into_mask(self) -> Mask {
        let at = |at: StopAtDto| match at {
            StopAtDto::Fraction(f) => StopAt::Fraction(f),
            StopAtDto::Named(s) => s.strip_suffix("px").and_then(|px| px.parse().ok()).map_or(StopAt::Fraction(0.0), StopAt::Px),
        };
        Mask { from: self.from, to: self.to, stops: self.stops.into_iter().map(|s| (at(s.at), s.alpha)).collect() }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum EllipsisDto {
    On(bool),
    Cut {
        #[serde(default)]
        marker: Option<String>,
        #[serde(default)]
        range: Option<(usize, usize)>,
        #[serde(default)]
        at: Option<String>,
    },
}

impl EllipsisDto {
    fn into_ellipsis(self) -> Option<Ellipsis> {
        match self {
            Self::On(on) => on.then(Ellipsis::default),
            Self::Cut { marker, range, at } => Some(Ellipsis {
                marker,
                range: range.map(|(start, end)| start..end),
                at: match at.as_deref() {
                    Some("start") => CutAt::Start,
                    Some("middle") => CutAt::Middle,
                    _ => CutAt::End,
                },
            }),
        }
    }
}

#[derive(Deserialize)]
struct FilterDto {
    blur: Option<f32>,
}

impl FilterDto {
    fn into_filter(self) -> Option<Filter> {
        self.blur.filter(|r| r.is_finite() && *r > 0.0).map(Filter::Blur)
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum CornerRadiusDto {
    Uniform(f32),
    #[serde(rename_all = "camelCase")]
    PerCorner {
        #[serde(default)]
        top_left: f32,
        #[serde(default)]
        top_right: f32,
        #[serde(default)]
        bottom_right: f32,
        #[serde(default)]
        bottom_left: f32,
    },
}

impl CornerRadiusDto {
    fn into_radii(self) -> [f32; 4] {
        match self {
            Self::Uniform(v) => [v; 4],
            Self::PerCorner {
                top_left,
                top_right,
                bottom_right,
                bottom_left,
            } => [top_left, top_right, bottom_right, bottom_left],
        }
    }
}

fn blend_mode(name: &str) -> BlendMode {
    match name {
        "copy" => BlendMode::Source,
        "source-in" => BlendMode::SourceIn,
        "source-out" => BlendMode::SourceOut,
        "source-atop" => BlendMode::SourceAtop,
        "destination-over" => BlendMode::DestinationOver,
        "destination-in" => BlendMode::DestinationIn,
        "destination-out" => BlendMode::DestinationOut,
        "destination-atop" => BlendMode::DestinationAtop,
        "xor" => BlendMode::Xor,
        "lighter" => BlendMode::Plus,
        "multiply" => BlendMode::Multiply,
        "screen" => BlendMode::Screen,
        "overlay" => BlendMode::Overlay,
        "darken" => BlendMode::Darken,
        "lighten" => BlendMode::Lighten,
        "color-dodge" => BlendMode::ColorDodge,
        "color-burn" => BlendMode::ColorBurn,
        "hard-light" => BlendMode::HardLight,
        "soft-light" => BlendMode::SoftLight,
        "difference" => BlendMode::Difference,
        "exclusion" => BlendMode::Exclusion,
        "hue" => BlendMode::Hue,
        "saturation" => BlendMode::Saturation,
        "color" => BlendMode::Color,
        "luminosity" => BlendMode::Luminosity,
        _ => BlendMode::SourceOver,
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct StyleDto {
    flex_direction: Option<String>,
    flex_wrap: Option<String>,
    flex_grow: Option<f32>,
    flex_shrink: Option<f32>,
    flex_basis: Option<DimensionDto>,
    width: Option<DimensionDto>,
    height: Option<DimensionDto>,
    min_width: Option<DimensionDto>,
    max_width: Option<DimensionDto>,
    max_height: Option<DimensionDto>,
    aspect_ratio: Option<f32>,
    padding: Option<EdgesDto>,
    margin: Option<EdgesDto>,
    gap: Option<f32>,
    position: Option<String>,
    z_index: Option<f64>,
    inset: Option<InsetDto>,
    overflow: Option<String>,
    overflow_x: Option<String>,
    layout: Option<String>,
    scroll_anchor: Option<String>,
    scroll_follow: Option<f32>,
    justify_content: Option<String>,
    align_items: Option<String>,
    background: Option<PaintDto>,
    background_blend: Option<String>,
    mask: Option<MaskDto>,
    backdrop_filter: Option<Vec<FilterDto>>,
    corner_radius: Option<CornerRadiusDto>,
    border: Option<BorderDto>,
    color: Option<Color>,
    font_size: Option<f32>,
    font_family: Option<FamilyDto>,
    font_weight: Option<WeightDto>,
    font_style: Option<String>,
    hover_background: Option<Color>,
    hover_color: Option<Color>,
    scrollbar: Option<ScrollbarDto>,
    wrap: Option<bool>,
    ellipsis: Option<EllipsisDto>,
    opaque: Option<bool>,
    selectable: Option<bool>,
    selection_color: Option<Color>,
    selection_mode: Option<String>,
    pointer_shape: Option<String>,
    pointer_events: Option<String>,
    pinch_zoom: Option<f32>,
}

fn dimension(dto: Option<DimensionDto>) -> Dimension {
    match dto {
        None => Dimension::Auto,
        Some(DimensionDto::Px(v)) => Dimension::Px(v),
        Some(DimensionDto::Named(s)) => match s.strip_suffix('%') {
            Some(pct) => pct
                .parse::<f32>()
                .map_or(Dimension::Auto, |v| Dimension::Percent(v / 100.0)),
            None => Dimension::Auto,
        },
    }
}

fn inset_value(dto: Option<DimensionDto>) -> Option<InsetValue> {
    match dto? {
        DimensionDto::Px(v) => Some(InsetValue::Px(v)),
        DimensionDto::Named(s) => {
            let pct = s.strip_suffix('%')?.parse::<f32>().ok()?;
            Some(InsetValue::Percent(pct / 100.0))
        }
    }
}

fn edges(dto: Option<EdgesDto>) -> Edges {
    match dto {
        None => Edges::default(),
        Some(EdgesDto::All(v)) => Edges::all(v),
        Some(EdgesDto::Sides {
            left,
            right,
            top,
            bottom,
        }) => Edges {
            left,
            right,
            top,
            bottom,
        },
    }
}

fn overflow(value: Option<&str>) -> Overflow {
    match value {
        Some("hidden") => Overflow::Hidden,
        Some("scroll") => Overflow::Scroll,
        _ => Overflow::Visible,
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum MenuModeOp {
    Off,
    Draw,
    Delegate,
}

impl From<MenuModeOp> for MenuMode {
    fn from(mode: MenuModeOp) -> Self {
        match mode {
            MenuModeOp::Off => MenuMode::Off,
            MenuModeOp::Draw => MenuMode::Draw,
            MenuModeOp::Delegate => MenuMode::Delegate,
        }
    }
}

#[derive(Debug, Default, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum AlignDto {
    #[default]
    Start,
    Nearest,
}

#[derive(Debug, Default, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum AxisDto {
    X,
    #[default]
    Y,
}

impl From<AlignDto> for ScrollAlign {
    fn from(align: AlignDto) -> Self {
        match align {
            AlignDto::Start => ScrollAlign::Start,
            AlignDto::Nearest => ScrollAlign::Nearest,
        }
    }
}

impl From<AxisDto> for Axis {
    fn from(axis: AxisDto) -> Self {
        match axis {
            AxisDto::X => Axis::X,
            AxisDto::Y => Axis::Y,
        }
    }
}

impl StyleDto {
    fn into_style(self, rem: f32, fonts: &mut pixel_core::fonts::FontRegistry) -> Style {
        Style {
            flex_direction: match self.flex_direction.as_deref() {
                Some("column") => FlexDirection::Column,
                _ => FlexDirection::Row,
            },
            flex_wrap: self.flex_wrap.as_deref() == Some("wrap"),
            flex_grow: self.flex_grow.unwrap_or(0.0),
            flex_shrink: self.flex_shrink.unwrap_or(1.0),
            flex_basis: dimension(self.flex_basis),
            width: dimension(self.width),
            height: dimension(self.height),
            min_width: dimension(self.min_width),
            max_width: dimension(self.max_width),
            max_height: dimension(self.max_height),
            aspect_ratio: self.aspect_ratio.filter(|ratio| ratio.is_finite() && *ratio > 0.0),
            padding: edges(self.padding),
            margin: edges(self.margin),
            gap: self.gap.unwrap_or(0.0),
            position: match self.position.as_deref() {
                Some("absolute") => Position::Absolute,
                Some("sticky") => Position::Sticky,
                _ => Position::Flow,
            },
            z_index: self.z_index.filter(|z| z.is_finite()).map_or(0, |z| z as i32),
            inset: self.inset.map_or(Inset::default(), |i| Inset {
                left: inset_value(i.left),
                top: inset_value(i.top),
                right: inset_value(i.right),
                bottom: inset_value(i.bottom),
            }),
            overflow: overflow(self.overflow.as_deref()),
            overflow_x: overflow(self.overflow_x.as_deref()),
            layout: match self.layout.as_deref() {
                Some("list") => Layout::List,
                _ => Layout::Flex,
            },
            scroll_anchor: match self.scroll_anchor.as_deref() {
                Some("end") => ScrollAnchor::End,
                _ => ScrollAnchor::Auto,
            },
            scroll_follow: self.scroll_follow.map_or(ScrollFollow::Snap, |ms| ScrollFollow::Smooth(ms.max(1.0) / 1000.0)),
            justify_content: self.justify_content.as_deref().and_then(|j| match j {
                "start" => Some(Justify::Start),
                "center" => Some(Justify::Center),
                "end" => Some(Justify::End),
                "space-between" => Some(Justify::SpaceBetween),
                _ => None,
            }),
            align_items: self.align_items.as_deref().and_then(|a| match a {
                "start" => Some(Align::Start),
                "center" => Some(Align::Center),
                "end" => Some(Align::End),
                "stretch" => Some(Align::Stretch),
                _ => None,
            }),
            background: self.background.map(PaintDto::into_paint),
            background_blend: self.background_blend.as_deref().map_or(BlendMode::SourceOver, blend_mode),
            mask: self.mask.map(MaskDto::into_mask),
            backdrop_filter: self.backdrop_filter.unwrap_or_default().into_iter().filter_map(FilterDto::into_filter).collect(),
            corner_radius: self.corner_radius.map_or([0.0; 4], CornerRadiusDto::into_radii),
            border: self.border.map(BorderDto::into_border),
            color: self.color,
            font_size: self.font_size,
            font_family: self.font_family.map(|family| match family {
                FamilyDto::One(list) => fonts.families(&split_families(&list)),
                FamilyDto::Stack(names) => fonts.families(&names),
            }),
            font_weight: self.font_weight.map(WeightDto::value),
            font_italic: self.font_style.map(|style| style == "italic"),
            hover_background: self.hover_background,
            hover_color: self.hover_color,
            scrollbar: self.scrollbar.map(|s| s.into_style(rem)),
            wrap: self.wrap.unwrap_or(true),
            opaque: self.opaque.unwrap_or(false),
            ellipsis: self.ellipsis.and_then(EllipsisDto::into_ellipsis),
            selectable: self.selectable,
            selection_color: self.selection_color,
            selection_mode: match self.selection_mode.as_deref() {
                Some("unified") => SelectionMode::Unified,
                _ => SelectionMode::Text,
            },
            pointer_shape: self.pointer_shape,
            hit_testable: self.pointer_events.map(|value| value != "none"),
            pinch_zoom: self.pinch_zoom.filter(|max| max.is_finite() && *max > 1.0),
        }
    }
}

impl PropsDto {
    fn into_props(self, rem: f32, fonts: &mut pixel_core::fonts::FontRegistry) -> Props {
        Props {
            style: self.style.into_style(rem, fonts),
            text: self.text,
            key: self.key,
            clickable: self.clickable,
            modal: self.modal,
            hidden: self.hidden,
            input: self.input.map(|i| {
                let defaults = InputProps::default();
                InputProps {
                    initial: i.initial,
                    value: i.value,
                    seen_change: i.seen_change,
                    marks: i.marks.iter().map(|m| (m.id, m.offset)).collect(),
                    caret_color: i.caret_color.unwrap_or(defaults.caret_color),
                    caret_shape: match i.caret_shape {
                        CaretShapeDto::Bar => pixel_core::CaretShape::Bar,
                        CaretShapeDto::Block => pixel_core::CaretShape::Block,
                        CaretShapeDto::Underscore => pixel_core::CaretShape::Underscore,
                    },
                    selection_color: i.selection_color.unwrap_or(defaults.selection_color),
                    auto_focus: i.auto_focus,
                    submit: i.submit,
                    lines: i.lines,
                    pastes: i.pastes,
                    paste_cancel: i.paste_cancel,
                    gutter: i.gutter.map(|g| Gutter {
                        color: g.color,
                        active_color: g.active_color,
                    }),
                    active_line: i.active_line,
                }
            }),
            image: self.image.map(|i| ImageProps {
                src: i.src,
                equal_to: i.confirmed_equal_to,
                glyph: i.glyph,
            }),
            surface: self.surface,
            slot: match self.slot.as_deref() {
                Some("placeholder") => Some(SlotKind::Placeholder),
                Some("error") => Some(SlotKind::Error),
                _ => None,
            },
            mark: self.mark,
            marks: self.marks.iter().map(|m| (m.id, m.offset)).collect(),
            content_height: self.content_height,
            shape: self.shape.map(ShapeDto::into_props),
            scroll_events: self.scroll_events,
            stick_events: self.stick_events,
            wheel_events: self.wheel_events,
            pointer_events: self.pointer_events,
            hover_events: self.hover_events,
            outside_click_events: self.outside_click_events,
            context_menu_events: self.context_menu_events,
            link_menu_only: self.link_menu_only,
            link_drag_only: self.link_drag_only,
            drag_events: self.drag_events,
            selection_events: self.selection_events,
            move_events: self.move_events,
            key_events: self.key_events,
            mouse_down_events: self.mouse_down_events,
            wheel_cancel: self.wheel_cancel,
            key_cancel: self.key_cancel,
            cancel_keys: self.cancel_keys,
            mouse_down_cancel: self.mouse_down_cancel,
            links: self
                .spans
                .iter()
                .filter_map(|s| Some(TextLink { start: s.start, end: s.end, target: s.link.clone()? }))
                .collect(),
            spans: self
                .spans
                .into_iter()
                .map(|s| TextSpan {
                    start: s.start,
                    end: s.end,
                    color: s.color,
                    background: s.background,
                    bold: s.bold,
                    italic: s.italic,
                    underline: s.underline,
                    strikethrough: s.strikethrough,
                })
                .collect(),
            shaders: self
                .shaders
                .into_iter()
                .filter_map(|s| Some(pixel_core::shader::SpanShader { start: s.start, end: s.end, shader: s.shader.into_props()? }))
                .collect(),
            shader: self.shader.and_then(ShaderDto::into_props),
        }
    }
}

pub struct OpOutcome {
    pub replies: Vec<String>,
    pub layout_queries: Vec<LayoutQuery>,
    pub idle_requests: Vec<u64>,
    pub error: Option<String>,
}

pub struct LayoutQuery {
    pub view: usize,
    pub only: Option<Vec<u32>>,
}

pub fn measured_rects(engine: &Engine, ids: &[IdMap], query: &LayoutQuery) -> Vec<(u32, [f32; 4])> {
    let Some(tree) = engine.comp.views.get(query.view).map(|view| &view.tree) else {
        return Vec::new();
    };
    let map = &ids[query.view];
    let rect = |ext: u32| tree.rect(map.node(ext)?).map(|rect| (ext, [rect.x, rect.y, rect.w, rect.h]));
    query.only.iter().flatten().filter_map(|&ext| rect(ext)).collect()
}

pub fn answer_layout_query(engine: &mut Engine, ids: &[IdMap], query: &LayoutQuery) -> String {
    engine.flush_view_layout(query.view);
    layout_json(engine, &ids[query.view], query.view, query.only.as_deref())
}

pub trait HostOps {
    fn apply(&mut self, engine: &mut Engine, op: &serde_json::value::RawValue, replies: &mut Vec<String>) -> bool;
}

pub struct NoHostOps;

impl HostOps for NoHostOps {
    fn apply(&mut self, _: &mut Engine, _: &serde_json::value::RawValue, _: &mut Vec<String>) -> bool {
        false
    }
}

pub fn apply_ops(engine: &mut Engine, ids: &mut Vec<IdMap>, json: &str, host: &mut dyn HostOps) -> OpOutcome {
    let envelope: Envelope<'_> = match serde_json::from_str(json) {
        Ok(envelope) => envelope,
        Err(e) => {
            return OpOutcome {
                replies: Vec::new(),
                layout_queries: Vec::new(),
                idle_requests: Vec::new(),
                error: Some(e.to_string()),
            };
        }
    };
    let view = envelope.view.min(ids.len() - 1);
    let mut errors = Vec::new();
    let mut replies = Vec::new();
    let mut layout_queries = Vec::new();
    let mut idle_requests = Vec::new();
    pixel_core::profiler::span_arg("ops.apply", envelope.seq, || {
        for raw in envelope.ops {
            let op: Op = match serde_json::from_str(raw.get()) {
                Ok(op) => op,
                Err(e) => {
                    if !host.apply(engine, raw, &mut replies) {
                        errors.push(e.to_string());
                    }
                    continue;
                }
            };
            match op {
                Op::RequestIdle { request } => idle_requests.push(request),
                op => apply_op(engine, ids, view, op, &mut replies, &mut layout_queries),
            }
        }
    });
    let error = if errors.is_empty() {
        None
    } else {
        Some(errors.join("; "))
    };
    OpOutcome { replies, layout_queries, idle_requests, error }
}

fn apply_op(
    engine: &mut Engine,
    ids: &mut Vec<IdMap>,
    view: usize,
    op: Op,
    replies: &mut Vec<String>,
    layout_queries: &mut Vec<LayoutQuery>,
) {
    if let Op::AddView {} = op {
        let new_view = engine.add_view();
        let root = engine.comp.views[new_view].tree.root();
        ids.push(IdMap::new(root));
        let reply = serde_json::json!({ "type": "viewCreated", "view": new_view });
        replies.push(reply.to_string());
        return;
    }
    if let Op::RegisterFont { request, family, path, weight, italic } = op {
        replies.push(register_font(engine, request, &family, &path, weight.unwrap_or(pixel_core::fonts::REGULAR), italic));
        return;
    }
    let base_px = engine.base_px;
    let map = &mut ids[view];
    let Some(tree) = engine.comp.views.get_mut(view).map(|v| &mut v.tree) else {
        return;
    };
    match op {
        Op::Create { .. }
        | Op::InsertBefore { .. }
        | Op::Remove { .. }
        | Op::Forget { .. }
        | Op::Update { .. }
        | Op::Clear { .. } => apply_tree_op(tree, map, op, base_px, &mut engine.fonts),
        Op::Focus { id } => {
            let node = id.and_then(|id| map.live(tree, id));
            engine.set_focus(view, node);
        }
        Op::Blur { id } => {
            if let Some(node) = map.live(tree, id) {
                engine.blur(view, node);
            }
        }
        Op::ScrollTo { id, offset, smooth, reveal, axis } => {
            if let Some(node) = map.live(tree, id) {
                engine.scroll_to(view, node, axis.into(), offset, smooth, reveal);
            }
        }
        Op::ScrollBy { id, delta, reveal, axis } => {
            if let Some(node) = map.live(tree, id) {
                engine.scroll_by(view, node, axis.into(), delta, reveal);
            }
        }
        Op::ScrollIntoView { id, align, smooth, reveal } => {
            if let Some(node) = map.live(tree, id) {
                engine.scroll_into_view(view, node, align.into(), smooth, reveal);
            }
        }
        Op::SetClearColor { color } => engine.set_clear_color(view, color),
        Op::SetSplit { fraction } => engine.set_split(fraction),
        Op::AddView {} => unreachable!("handled before the per-view bindings"),
        Op::SetPane { slot, view } => engine.set_pane(slot, view),
        Op::SetInspectMode { on, view } => {
            engine.set_inspect_view(view);
            engine.set_inspect_mode(on);
        }
        Op::SetMenuMode { mode } => engine.set_menu_mode(mode.into()),
        Op::ChooseMenuItem { key } => {
            let _ = engine.choose_menu_item(key.as_deref());
        }
        Op::SetFocusClick { on } => engine.set_focus_click(on),
        Op::SetUnfocusedHover { on } => engine.set_unfocused_hover(on),
        Op::SetCopyOnSelect { on } => engine.set_copy_on_select(on),
        Op::SetShaderFps { fps } => engine.set_shader_fps(fps),
        Op::Highlight {
            view: target_view,
            id,
            area,
        } => {
            let area = match area.as_deref() {
                Some("content") => HighlightArea::Content,
                Some("padding") => HighlightArea::Padding,
                Some("border") => HighlightArea::Border,
                Some("margin") => HighlightArea::Margin,
                _ => HighlightArea::All,
            };
            let target = id.and_then(|id| {
                ids.get(target_view)
                    .and_then(|m| m.node(id))
                    .map(|node| (target_view, node, area))
            });
            engine.set_highlight(target);
        }
        Op::QueryLayout { ids: only } => layout_queries.push(LayoutQuery { view, only }),
        Op::ReleasePaint {} => engine.release_paint(),
        Op::ProfileStart {} => engine.profile_start(),
        Op::ProfileStop {} => engine.profile_stop(),
        Op::SetLogCapture { on } => engine.set_log_capture(on),
        Op::SetLogFile { path } => engine.set_log_file(path.map(std::path::PathBuf::from)),
        Op::SetCpuThrottle { rate } => engine.set_cpu_throttle(rate),
        Op::SetRender { max_fps } => {
            if let Some(fps) = max_fps {
                engine.set_max_fps(fps);
            }
        }
        Op::RegisterFont { .. } => unreachable!("handled before the per-view bindings"),
        Op::RequestIdle { .. } => unreachable!("collected while applying the batch"),
        Op::SetTitle { text } => engine.set_title(&text),
        Op::ReportResume { body } => engine.report_resume(&body),
        Op::SetStatus { id, state, kind, progress, app, title, msg } => {
            engine.set_status(&pixel_core::ProgramStatus { id, state, kind, progress, app, title, msg })
        }
        Op::BackendMessage { message } => engine.backend.message(message),
        Op::InputSplice {
            id,
            start,
            end,
            text,
        } => {
            if let Some(node) = map.live(tree, id) {
                engine.splice_input(view, node, start, end, &text);
            }
        }
        Op::InputSelectAll { id } => {
            if let Some(node) = map.live(tree, id) {
                engine.select_all_input(view, node);
            }
        }
        Op::InsertMark { id, mark, offset } => {
            if let Some(node) = map.live(tree, id) {
                engine.insert_input_mark(view, node, mark, offset);
            }
        }
        Op::RemoveMark { id, mark } => {
            if let Some(node) = map.live(tree, id) {
                engine.remove_input_mark(view, node, mark);
            }
        }
        Op::RichClipboard { token, marks } => {
            engine.attach_rich_clipboard(
                token,
                marks.into_iter().map(|m| (m.index, m.data)).collect(),
            );
        }
        Op::ResolveEvent { token, prevented } => engine.resolve_event(token, prevented),
        Op::AckKey { token } => engine.ack_key(token),
        Op::AckChange { token } => engine.ack_change(token),
        Op::Shown {} => engine.shown(),
        Op::RequestClipboardImage {} => engine.request_clipboard_image(view),
        Op::SetClipboard { text } => engine.set_clipboard(&text),
    }
}

fn apply_tree_op(
    tree: &mut Tree,
    map: &mut IdMap,
    op: Op,
    base_px: f32,
    fonts: &mut pixel_core::fonts::FontRegistry,
) {
    match op {
        Op::Create { id, props } => {
            let node = tree.create(props.into_props(base_px, fonts));
            map.insert(id, node);
        }
        Op::InsertBefore {
            parent,
            child,
            before,
        } => {
            let (Some(parent), Some(child)) = (map.live(tree, parent), map.live(tree, child)) else {
                return;
            };
            let before = before.and_then(|b| map.live(tree, b));
            tree.insert_before(parent, child, before);
        }
        Op::Remove { id } => {
            if let Some(node) = map.live(tree, id) {
                map.forget_subtree(tree, node);
                tree.remove(node);
            }
            map.forget(id);
        }
        Op::Forget { id } => map.forget(id),
        Op::Update { id, props } => {
            if let Some(node) = map.live(tree, id) {
                let props = props.into_props(base_px, fonts);
                tree.update(node, props);
            }
        }
        Op::Clear { id } => {
            if let Some(node) = map.live(tree, id) {
                for &child in tree.children(node) {
                    map.forget_subtree(tree, child);
                }
                tree.remove_children(node);
            }
        }
        _ => unreachable!("only tree ops reach apply_tree_op"),
    }
}

fn layout_json(engine: &Engine, ids: &IdMap, view: usize, only: Option<&[u32]>) -> String {
    use serde_json::json;
    let mut nodes = Vec::new();
    if let Some(tree) = engine.comp.views.get(view).map(|v| &v.tree) {
        let describe = |id: NodeId| -> Option<serde_json::Value> {
            let ext = ids.ext(id)?;
            let rect = tree.rect(id)?;
            let visible = tree.visible_rect(id).unwrap_or(rect);
            let mut node = json!({
                "id": ext,
                "x": rect.x,
                "y": rect.y,
                "w": rect.w,
                "h": rect.h,
                "vw": visible.w,
                "vh": visible.h,
            });
            if let Some(state) = tree.scroll_state(id, Axis::Y) {
                let max = tree.scroll_max(id, Axis::Y);
                if max > 0.0 {
                    node["scroll"] = json!(state.position);
                    node["scrollMax"] = json!(max);
                }
            }
            if let Some(state) = tree.scroll_state(id, Axis::X) {
                let max = tree.scroll_max(id, Axis::X);
                if max > 0.0 {
                    node["scrollX"] = json!(state.position);
                    node["scrollMaxX"] = json!(max);
                }
            }
            if let Some(text) = tree.text_of(id) {
                node["text"] = json!(text.chars().take(120).collect::<String>());
            }
            if let Some(metrics) = tree.box_metrics(id) {
                let edges = |e: Edges| json!({ "l": e.left, "t": e.top, "r": e.right, "b": e.bottom });
                if metrics.padding != Edges::default() {
                    node["padding"] = edges(metrics.padding);
                }
                if metrics.border != Edges::default() {
                    node["border"] = edges(metrics.border);
                }
                if metrics.margin != Edges::default() {
                    node["margin"] = edges(metrics.margin);
                }
            }
            Some(node)
        };
        match only {
            Some(only) => nodes.extend(only.iter().filter_map(|&ext| ids.node(ext)).filter_map(describe)),
            None => {
                let mut stack = vec![tree.root()];
                while let Some(id) = stack.pop() {
                    stack.extend_from_slice(tree.children(id));
                    nodes.extend(describe(id));
                }
            }
        }
    }
    let stats = engine.stats;
    let size = engine.comp.views.get(view).map_or((0, 0), |v| v.size);
    json!({
        "type": "layout",
        "view": view,
        "width": size.0,
        "height": size.1,
        "split": engine.comp.split,
        "stats": { "frameMs": stats.frame_ms, "fps": stats.fps },
        "partial": only.is_some(),
        "nodes": nodes,
    })
    .to_string()
}

#[cfg(test)]
mod set_render_tests {
    use super::Op;

    #[test]
    fn set_render_reads_camel_cased_fields_and_leaves_missing_ones_unset() {
        let op: Op = serde_json::from_str(r#"{"op":"setRender","maxFps":60}"#).unwrap();
        let Op::SetRender { max_fps } = op else {
            panic!("parsed as another op");
        };
        assert_eq!(max_fps, Some(60.0));
        let op: Op = serde_json::from_str(r#"{"op":"setRender"}"#).unwrap();
        assert!(matches!(op, Op::SetRender { max_fps: None }));
        let full = r#"{"view":0,"seq":1,"ops":[{"op":"setRender","maxFps":120}]}"#;
        let envelope: super::Envelope<'_> = serde_json::from_str(full).unwrap();
        for raw in envelope.ops {
            let op: Op = serde_json::from_str(raw.get()).unwrap();
            assert!(matches!(op, Op::SetRender { max_fps: Some(120.0), .. }));
        }
    }
}

#[cfg(test)]
mod removed_subtree_tests {
    use super::{IdMap, Op, apply_tree_op};
    use pixel_core::fonts::FontRegistry;
    use pixel_core::{Tree, fontdue};

    #[test]
    fn ops_on_nodes_inside_a_removed_subtree_are_ignored() {
        let mut tree = Tree::new((200.0, 200.0));
        let mut map = IdMap::new(tree.root());
        let face = || {
            let bytes = include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf");
            fontdue::Font::from_bytes(&bytes[..], fontdue::FontSettings::default()).unwrap()
        };
        let mut fonts = FontRegistry::new(face(), face());
        let ops = [
            r#"{"op":"create","id":10,"props":{"style":{"width":100,"height":100}}}"#,
            r#"{"op":"create","id":11,"props":{"style":{"width":50,"height":50}}}"#,
            r#"{"op":"create","id":12,"props":{"style":{"width":20,"height":20}}}"#,
            r#"{"op":"insertBefore","parent":11,"child":12}"#,
            r#"{"op":"insertBefore","parent":10,"child":11}"#,
            r#"{"op":"insertBefore","parent":0,"child":10}"#,
            r#"{"op":"remove","id":10}"#,
            r#"{"op":"update","id":11,"props":{"style":{"width":60,"height":60}}}"#,
            r#"{"op":"update","id":12,"props":{"style":{"width":30,"height":30}}}"#,
            r#"{"op":"clear","id":11}"#,
            r#"{"op":"insertBefore","parent":0,"child":12}"#,
            r#"{"op":"remove","id":11}"#,
        ];
        for raw in ops {
            let op: Op = serde_json::from_str(raw).unwrap();
            apply_tree_op(&mut tree, &mut map, op, 16.0, &mut fonts);
        }
        assert_eq!(map.node(11), None);
        assert_eq!(map.node(12), None);
        assert!(tree.children(tree.root()).is_empty());
    }
}

#[cfg(test)]
mod blur_tests {
    use std::io;
    use std::time::Duration;

    use pixel_core::backend::{Frame, HostInfo, Metrics};
    use pixel_core::{Backend, Engine, EngineConfig, Event, HostColors, Waker};

    use super::{IdMap, NoHostOps, apply_ops};

    struct Quiet;

    impl Backend for Quiet {
        fn start(&mut self) -> io::Result<HostInfo> {
            Ok(HostInfo { metrics: Metrics { window: (400, 200), cell: (10, 20) }, colors: HostColors::default(), device: pixel_core::Device::default() })
        }
        fn waker(&mut self) -> io::Result<Waker> {
            Ok(Waker::new(|| {}))
        }
        fn poll(&mut self, _: Option<Duration>) -> io::Result<Option<Event>> {
            Ok(None)
        }
        fn present(&mut self, _: Frame<'_>) -> io::Result<usize> {
            Ok(0)
        }
    }

    #[test]
    fn blurring_an_input_takes_focus_only_from_itself() {
        let mut engine = Engine::new(EngineConfig { fonts: crate::default_fonts(), cell_metrics_font: 0, backend: Box::new(Quiet) }).unwrap();
        let mut ids: Vec<IdMap> = vec![IdMap::new(engine.comp.views[0].tree.root())];
        let mut run = |engine: &mut Engine, ops: &str| {
            let outcome = apply_ops(engine, &mut ids, &format!(r#"{{"view":0,"ops":[{ops}]}}"#), &mut NoHostOps);
            assert!(outcome.error.is_none(), "{:?}", outcome.error);
        };
        let input = r#"{"style":{"width":100,"height":20},"input":{}}"#;
        run(&mut engine, &format!(r#"{{"op":"create","id":1,"props":{input}}},{{"op":"insertBefore","parent":0,"child":1}},{{"op":"create","id":2,"props":{input}}},{{"op":"insertBefore","parent":0,"child":2}}"#));
        run(&mut engine, r#"{"op":"focus","id":2}"#);
        let palette = engine.comp.views[0].tree.focus();
        assert!(palette.is_some());

        run(&mut engine, r#"{"op":"blur","id":1}"#);
        assert_eq!(engine.comp.views[0].tree.focus(), palette, "blurring the prompt leaves the palette focused");

        run(&mut engine, r#"{"op":"blur","id":2}"#);
        assert_eq!(engine.comp.views[0].tree.focus(), None);
    }
}

#[cfg(test)]
mod paste_tests {
    use std::collections::VecDeque;
    use std::io;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use pixel_core::backend::{ClipboardImage, Frame, HostInfo, Metrics, SystemClipboard};
    use pixel_core::{Backend, ChangeSource, Engine, EngineConfig, EngineEvent, Event, HostColors, Key, KeyEvent, Mods, Waker};

    use super::{IdMap, NoHostOps, apply_ops};

    struct Scripted(Arc<Mutex<VecDeque<Event>>>, Option<Arc<dyn SystemClipboard>>);

    impl Backend for Scripted {
        fn start(&mut self) -> io::Result<HostInfo> {
            Ok(HostInfo { metrics: Metrics { window: (400, 200), cell: (10, 20) }, colors: HostColors::default(), device: pixel_core::Device::default() })
        }
        fn waker(&mut self) -> io::Result<Waker> {
            Ok(Waker::new(|| {}))
        }
        fn poll(&mut self, _: Option<Duration>) -> io::Result<Option<Event>> {
            Ok(self.0.lock().unwrap().pop_front())
        }
        fn present(&mut self, _: Frame<'_>) -> io::Result<usize> {
            Ok(0)
        }
        fn system_clipboard(&self) -> Option<Arc<dyn SystemClipboard>> {
            self.1.clone()
        }
    }

    struct RedPixel;

    impl SystemClipboard for RedPixel {
        fn files(&self) -> Vec<std::path::PathBuf> {
            Vec::new()
        }
        fn image(&self) -> Option<ClipboardImage> {
            Some(ClipboardImage { width: 1, height: 1, rgba: vec![255, 0, 0, 255] })
        }
    }

    struct Prompt {
        engine: Engine,
        ids: Vec<IdMap>,
        host: Arc<Mutex<VecDeque<Event>>>,
    }

    impl Prompt {
        fn new(handles_pastes: bool) -> Self {
            Self::with_clipboard(handles_pastes, None)
        }

        fn with_clipboard(handles_pastes: bool, clipboard: Option<Arc<dyn SystemClipboard>>) -> Self {
            let host = Arc::new(Mutex::new(VecDeque::new()));
            let engine = Engine::new(EngineConfig { fonts: crate::default_fonts(), cell_metrics_font: 0, backend: Box::new(Scripted(host.clone(), clipboard)) }).unwrap();
            let ids = vec![IdMap::new(engine.comp.views[0].tree.root())];
            let mut prompt = Self { engine, ids, host };
            prompt.ops(&format!(r#"{{"op":"create","id":1,"props":{{"style":{{"width":300,"height":20}},"input":{{"pastes":{handles_pastes},"pasteCancel":{handles_pastes}}}}}}},{{"op":"insertBefore","parent":0,"child":1}},{{"op":"focus","id":1}}"#));
            prompt
        }

        fn ops(&mut self, ops: &str) {
            let outcome = apply_ops(&mut self.engine, &mut self.ids, &format!(r#"{{"view":0,"ops":[{ops}]}}"#), &mut NoHostOps);
            assert!(outcome.error.is_none(), "{:?}", outcome.error);
        }

        fn send(&mut self, events: Vec<Event>) -> Vec<EngineEvent> {
            self.host.lock().unwrap().extend(events);
            self.pump()
        }

        fn pump(&mut self) -> Vec<EngineEvent> {
            let mut out = Vec::new();
            for _ in 0..4 {
                out.extend(self.engine.pump(Some(Duration::ZERO)).unwrap());
            }
            out
        }

        fn text(&self) -> String {
            let node = self.ids[0].node(1).unwrap();
            self.engine.comp.views[0].tree.text_of(node).unwrap_or_default().to_string()
        }
    }

    fn typed(c: char) -> Event {
        Event::Key(KeyEvent::plain(Key::Char(c)))
    }

    fn right_click() -> Event {
        Event::Mouse(pixel_core::Mouse { kind: pixel_core::MouseKind::Down, button: pixel_core::MouseButton::Right, mods: Mods::default(), x: 10, y: 10 })
    }

    fn handed_off_items(events: &[EngineEvent]) -> Vec<(String, bool)> {
        events
            .iter()
            .find_map(|event| match event {
                EngineEvent::Menu { entries, .. } => Some(
                    entries
                        .iter()
                        .filter_map(|entry| match entry {
                            pixel_core::MenuEntry::Item(item) => Some((item.key.clone(), item.enabled)),
                            pixel_core::MenuEntry::Separator => None,
                        })
                        .collect(),
                ),
                _ => None,
            })
            .expect("a menu handed to the app")
    }

    #[test]
    fn a_handed_off_menu_keeps_a_backward_selection_backward() {
        let mut prompt = Prompt::new(false);
        let arrow = |key, shift| Event::Key(KeyEvent { mods: Mods { shift, ..Mods::default() }, ..KeyEvent::plain(key) });
        prompt.send("abcde".chars().map(typed).collect());
        prompt.send(vec![arrow(Key::Left, false), arrow(Key::Left, true), arrow(Key::Left, true)]);
        prompt.ops(r#"{"op":"setMenuMode","mode":"delegate"}"#);
        handed_off_items(&prompt.send(vec![right_click()]));
        prompt.ops(r#"{"op":"chooseMenuItem","key":"menu:copy"}"#);
        prompt.pump();

        prompt.send(vec![arrow(Key::Right, true)]);
        let node = prompt.ids[0].node(1).unwrap();
        assert_eq!(prompt.engine.comp.views[0].tree.input(node).unwrap().selection(), Some(3..4));
    }

    #[test]
    fn a_handed_off_menu_runs_the_chosen_item_on_the_input() {
        let mut prompt = Prompt::new(false);
        prompt.send(vec![typed('h'), typed('i')]);
        prompt.ops(r#"{"op":"setMenuMode","mode":"delegate"}"#);

        let items = handed_off_items(&prompt.send(vec![right_click()]));
        assert!(items.contains(&("menu:cut".into(), false)), "{items:?}");
        assert!(items.contains(&("menu:select-all".into(), true)), "{items:?}");
        assert!(prompt.engine.comp.views[0].tree.find(pixel_core::CONTEXT_MENU_KEY).is_none(), "the engine draws nothing");
        prompt.ops(r#"{"op":"chooseMenuItem","key":"menu:select-all"}"#);
        prompt.pump();

        let items = handed_off_items(&prompt.send(vec![right_click()]));
        assert!(items.contains(&("menu:cut".into(), true)), "{items:?}");
        let press = |kind| Event::Mouse(pixel_core::Mouse { kind, button: pixel_core::MouseButton::Left, mods: Mods::default(), x: 10, y: 10 });
        prompt.send(vec![press(pixel_core::MouseKind::Down), press(pixel_core::MouseKind::Up)]);
        prompt.ops(r#"{"op":"chooseMenuItem","key":"menu:cut"}"#);
        prompt.pump();
        assert_eq!(prompt.text(), "", "the selection from when the menu opened is cut, even after a click collapsed it");

        prompt.ops(r#"{"op":"chooseMenuItem","key":"menu:undo"}"#);
        prompt.pump();
        assert_eq!(prompt.text(), "", "a choice after the menu was used does nothing");
    }

    fn paste_token(events: &[EngineEvent]) -> Option<u64> {
        events.iter().find_map(|event| match event {
            EngineEvent::Paste { token, .. } => *token,
            _ => None,
        })
    }

    fn changes(events: &[EngineEvent]) -> Vec<(String, u64)> {
        events
            .iter()
            .filter_map(|event| match event {
                EngineEvent::Change { text, change, .. } => Some((text.clone(), *change)),
                _ => None,
            })
            .collect()
    }

    fn type_and_ack(prompt: &mut Prompt, text: &str) -> Vec<(String, u64)> {
        let mut seen = Vec::new();
        for c in text.chars() {
            let events = prompt.send(vec![typed(c)]);
            for event in &events {
                if let EngineEvent::Key { token: Some(token), .. } = event {
                    prompt.ops(&format!(r#"{{"op":"ackKey","token":{token}}}"#));
                }
            }
            seen.extend(changes(&events));
            seen.extend(changes(&prompt.pump()));
        }
        seen
    }

    fn set_value(prompt: &mut Prompt, value: &str, seen: u64) {
        prompt.ops(&format!(r#"{{"op":"update","id":1,"props":{{"style":{{"width":300,"height":20}},"input":{{"value":"{value}","seenChange":{seen}}}}}}}"#));
        prompt.pump();
    }

    #[test]
    fn a_value_worked_out_before_the_latest_edits_does_not_undo_them() {
        let mut prompt = Prompt::new(false);
        let seen = type_and_ack(&mut prompt, "abc");
        assert_eq!(seen.iter().map(|(text, _)| text.as_str()).collect::<Vec<_>>(), ["a", "ab", "abc"]);
        set_value(&mut prompt, "a", seen[0].1);
        assert_eq!(prompt.text(), "abc");
        set_value(&mut prompt, "ABC", seen[2].1);
        assert_eq!(prompt.text(), "ABC");
    }

    #[test]
    fn without_a_handler_a_paste_lands_immediately() {
        let mut prompt = Prompt::new(false);
        let events = prompt.send(vec![Event::Paste("hello".into())]);
        assert_eq!(prompt.text(), "hello");
        assert!(events.iter().any(|event| matches!(event, EngineEvent::Change { source: ChangeSource::Paste, .. })));
        assert_eq!(paste_token(&events), None);
    }

    #[test]
    fn a_held_paste_lands_before_the_keys_typed_after_it() {
        let mut prompt = Prompt::new(true);
        let events = prompt.send(vec![Event::Paste("hello".into()), typed('!')]);
        let token = paste_token(&events).expect("the app is asked about the paste");
        assert_eq!(prompt.text(), "", "nothing lands until the app answers");
        prompt.ops(&format!(r#"{{"op":"resolveEvent","token":{token},"prevented":false}}"#));
        prompt.pump();
        assert_eq!(prompt.text(), "hello!");
    }

    #[test]
    fn a_prevented_paste_never_lands_but_later_keys_do() {
        let mut prompt = Prompt::new(true);
        let events = prompt.send(vec![Event::Paste("/not/inserted.mp4".into()), typed('x')]);
        let token = paste_token(&events).unwrap();
        prompt.ops(&format!(r#"{{"op":"resolveEvent","token":{token},"prevented":true}}"#));
        prompt.pump();
        assert_eq!(prompt.text(), "x");
    }

    #[test]
    fn a_stale_answer_is_ignored() {
        let mut prompt = Prompt::new(true);
        let token = paste_token(&prompt.send(vec![Event::Paste("one".into())])).unwrap();
        prompt.ops(&format!(r#"{{"op":"resolveEvent","token":{token},"prevented":false}}"#));
        let second = paste_token(&prompt.send(vec![Event::Paste(" two".into())])).unwrap();
        prompt.ops(&format!(r#"{{"op":"resolveEvent","token":{token},"prevented":false}}"#));
        prompt.pump();
        assert_eq!(prompt.text(), "one");
        prompt.ops(&format!(r#"{{"op":"resolveEvent","token":{second},"prevented":true}}"#));
        prompt.pump();
        assert_eq!(prompt.text(), "one");
    }

    #[test]
    fn an_unanswered_paste_lands_after_the_deadline() {
        let mut prompt = Prompt::new(true);
        prompt.send(vec![Event::Paste("late".into())]);
        std::thread::sleep(Duration::from_millis(1100));
        prompt.pump();
        assert_eq!(prompt.text(), "late");
    }

    #[test]
    fn a_pasted_file_path_is_reported_alongside_the_text() {
        let file = std::env::temp_dir().join(format!("pixel-paste-event-{}.mp4", std::process::id()));
        std::fs::write(&file, "frames").unwrap();
        let mut prompt = Prompt::new(true);
        let events = prompt.send(vec![Event::Paste(file.to_string_lossy().replace(' ', "\\ "))]);
        let path = events.iter().find_map(|event| match event {
            EngineEvent::Paste { path, .. } => path.clone(),
            _ => None,
        });
        assert_eq!(path.as_deref(), Some(file.to_string_lossy().as_ref()));
    }

    #[test]
    fn an_empty_paste_pastes_the_clipboard_image_into_the_focused_input() {
        let mut prompt = Prompt::with_clipboard(true, Some(Arc::new(RedPixel)));
        let mut events = prompt.send(vec![Event::Paste(String::new())]);
        assert_eq!(paste_token(&events), None, "an empty paste has no text for the app to answer about");
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let image = loop {
            if let Some(image) = events.iter().find_map(|event| match event {
                EngineEvent::PasteImage { width, height, .. } => Some((*width, *height)),
                _ => None,
            }) {
                break image;
            }
            assert!(std::time::Instant::now() < deadline, "the clipboard image never arrived");
            std::thread::sleep(Duration::from_millis(10));
            events = prompt.pump();
        };
        assert_eq!(image, (1, 1));
        assert_eq!(prompt.text(), "");
    }

    struct CopiedFile(Vec<std::path::PathBuf>);

    impl SystemClipboard for CopiedFile {
        fn files(&self) -> Vec<std::path::PathBuf> {
            self.0.clone()
        }
        fn image(&self) -> Option<ClipboardImage> {
            None
        }
    }

    fn copied_file(dir: &str, name: &str, contents: &[u8]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pixel-copied-{}-{dir}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(name);
        std::fs::write(&file, contents).unwrap();
        file
    }

    fn copied_video(dir: &str) -> std::path::PathBuf {
        copied_file(dir, "my clip.mp4", b"frames")
    }

    const ONE_PIXEL_PNG: &[u8] = &[137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 100, 96, 248, 95, 15, 0, 2, 135, 1, 128, 235, 71, 186, 146, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130];

    fn pasted_paths(events: &[EngineEvent]) -> Vec<String> {
        events.iter().filter_map(|event| match event {
            EngineEvent::Paste { path, .. } => path.clone(),
            _ => None,
        }).collect()
    }

    fn pasted_path(events: &[EngineEvent]) -> Option<String> {
        events.iter().find_map(|event| match event {
            EngineEvent::Paste { path, .. } => path.clone(),
            _ => None,
        })
    }

    #[test]
    fn an_empty_paste_with_a_copied_video_pastes_its_path() {
        let file = copied_video("empty");
        let mut prompt = Prompt::with_clipboard(true, Some(Arc::new(CopiedFile(vec![file.clone()]))));
        let events = prompt.send(vec![Event::Paste(String::new())]);
        assert_eq!(pasted_path(&events).as_deref(), Some(file.to_string_lossy().as_ref()));
    }

    #[test]
    fn a_paste_of_the_copied_video_name_pastes_its_path() {
        let file = copied_video("named");
        let mut prompt = Prompt::with_clipboard(true, Some(Arc::new(CopiedFile(vec![file.clone()]))));
        let events = prompt.send(vec![Event::Paste("my clip.mp4".into())]);
        assert_eq!(pasted_path(&events).as_deref(), Some(file.to_string_lossy().as_ref()));
    }

    #[test]
    fn ctrl_v_with_a_copied_video_pastes_its_path() {
        let file = copied_video("ctrl-v");
        let mut prompt = Prompt::with_clipboard(true, Some(Arc::new(CopiedFile(vec![file.clone()]))));
        let ctrl_v = Event::Key(KeyEvent { mods: Mods { ctrl: true, ..Mods::default() }, text: None, ..KeyEvent::plain(Key::Char('v')) });
        let events = prompt.send(vec![ctrl_v]);
        assert_eq!(pasted_path(&events).as_deref(), Some(file.to_string_lossy().as_ref()));
    }

    #[test]
    fn other_text_pastes_as_typed_while_a_file_is_copied() {
        let file = copied_video("other");
        let mut prompt = Prompt::with_clipboard(false, Some(Arc::new(CopiedFile(vec![file]))));
        prompt.send(vec![Event::Paste("hello".into())]);
        assert_eq!(prompt.text(), "hello");
    }

    #[test]
    fn two_copied_videos_paste_one_path_each() {
        let first = copied_video("two-first");
        let second = copied_video("two-second");
        let mut prompt = Prompt::with_clipboard(true, Some(Arc::new(CopiedFile(vec![first.clone(), second.clone()]))));
        let mut events = prompt.send(vec![Event::Paste(String::new())]);
        let mut paths = Vec::new();
        while let Some(token) = paste_token(&events) {
            paths.extend(pasted_paths(&events));
            prompt.ops(&format!(r#"{{"op":"resolveEvent","token":{token},"prevented":false}}"#));
            events = prompt.pump();
        }
        assert_eq!(paths, [first.to_string_lossy(), second.to_string_lossy()]);
        let escaped = |file: &std::path::Path| file.to_string_lossy().replace(' ', "\\ ");
        assert_eq!(prompt.text(), format!("{} {}", escaped(&first), escaped(&second)));
    }

    #[test]
    fn a_copied_image_without_an_extension_is_read_as_an_image() {
        let file = copied_file("no-extension", "Screenshot", ONE_PIXEL_PNG);
        let mut prompt = Prompt::with_clipboard(true, Some(Arc::new(CopiedFile(vec![file]))));
        let mut events = prompt.send(vec![Event::Paste(String::new())]);
        assert!(pasted_paths(&events).is_empty(), "an image is not pasted as a path");
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !events.iter().any(|event| matches!(event, EngineEvent::PasteImage { .. })) {
            assert!(std::time::Instant::now() < deadline, "the copied image never arrived");
            std::thread::sleep(Duration::from_millis(10));
            events = prompt.pump();
        }
    }

    #[test]
    fn a_copied_named_pipe_pastes_its_path_without_opening_it() {
        let dir = std::env::temp_dir().join(format!("pixel-copied-{}-pipe", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pipe = dir.join("build-output");
        let _ = std::fs::remove_file(&pipe);
        assert!(std::process::Command::new("mkfifo").arg(&pipe).status().unwrap().success());
        let mut prompt = Prompt::with_clipboard(false, Some(Arc::new(CopiedFile(vec![pipe.clone()]))));
        prompt.send(vec![Event::Paste(String::new())]);
        assert_eq!(prompt.text(), pipe.to_string_lossy());
    }

    #[test]
    fn clipboard_text_from_the_terminal_pastes_as_text_even_when_it_names_a_copied_file() {
        let file = copied_file("reply", "broken.png", b"not an image");
        let mut prompt = Prompt::with_clipboard(false, Some(Arc::new(CopiedFile(vec![file]))));
        prompt.send(vec![Event::ClipboardText("broken.png".into())]);
        assert_eq!(prompt.text(), "broken.png");
    }
}

#[cfg(test)]
mod key_ack_tests {
    use std::collections::VecDeque;
    use std::io;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use pixel_core::backend::{Frame, HostInfo, Metrics};
    use pixel_core::{
        Backend, Engine, EngineConfig, EngineEvent, Event, HostColors, KEY_ACK_TIMEOUT, Key, KeyEvent, KeyKind, Mods,
        Mouse, MouseButton, MouseKind, NodeId, Waker,
    };

    use super::{IdMap, NoHostOps, apply_ops};

    struct Scripted(Arc<Mutex<VecDeque<Event>>>);

    impl Backend for Scripted {
        fn start(&mut self) -> io::Result<HostInfo> {
            Ok(HostInfo { metrics: Metrics { window: (400, 200), cell: (10, 20) }, colors: HostColors::default(), device: pixel_core::Device::default() })
        }
        fn waker(&mut self) -> io::Result<Waker> {
            Ok(Waker::new(|| {}))
        }
        fn poll(&mut self, _: Option<Duration>) -> io::Result<Option<Event>> {
            Ok(self.0.lock().unwrap().pop_front())
        }
        fn present(&mut self, _: Frame<'_>) -> io::Result<usize> {
            Ok(0)
        }
    }

    struct Page {
        engine: Engine,
        ids: Vec<IdMap>,
        host: Arc<Mutex<VecDeque<Event>>>,
    }

    impl Page {
        fn with_unfocused_input() -> Self {
            let host = Arc::new(Mutex::new(VecDeque::new()));
            let engine = Engine::new(EngineConfig { fonts: crate::default_fonts(), cell_metrics_font: 0, backend: Box::new(Scripted(host.clone())) }).unwrap();
            let ids = vec![IdMap::new(engine.comp.views[0].tree.root())];
            let mut page = Self { engine, ids, host };
            page.ops(r#"{"op":"create","id":1,"props":{"style":{"width":300,"height":20},"input":{}}},{"op":"insertBefore","parent":0,"child":1}"#);
            page
        }

        fn ops(&mut self, ops: &str) {
            let outcome = apply_ops(&mut self.engine, &mut self.ids, &format!(r#"{{"view":0,"ops":[{ops}]}}"#), &mut NoHostOps);
            assert!(outcome.error.is_none(), "{:?}", outcome.error);
        }

        fn focus_and_ack(&mut self, token: u64) {
            self.ops(&format!(r#"{{"op":"focus","id":1}},{{"op":"ackKey","token":{token}}}"#));
        }

        fn send(&mut self, events: Vec<Event>) -> Vec<EngineEvent> {
            self.host.lock().unwrap().extend(events);
            self.pump()
        }

        fn pump(&mut self) -> Vec<EngineEvent> {
            let mut out = Vec::new();
            for _ in 0..4 {
                out.extend(self.engine.pump(Some(Duration::ZERO)).unwrap());
            }
            out
        }

        fn text(&self) -> String {
            let node = self.ids[0].node(1).unwrap();
            self.engine.comp.views[0].tree.text_of(node).unwrap_or_default().to_string()
        }

        fn unread_input(&self) -> usize {
            self.host.lock().unwrap().len()
        }
    }

    fn typed(c: char) -> Event {
        Event::Key(KeyEvent::plain(Key::Char(c)))
    }

    fn ctrl(c: char) -> Event {
        Event::Key(KeyEvent { mods: Mods { ctrl: true, ..Mods::default() }, text: None, ..KeyEvent::plain(Key::Char(c)) })
    }

    fn released(c: char) -> Event {
        Event::Key(KeyEvent { kind: KeyKind::Release, ..KeyEvent::plain(Key::Char(c)) })
    }

    fn forwarded(events: &[EngineEvent]) -> Vec<(char, Option<u64>)> {
        events
            .iter()
            .filter_map(|event| match event {
                EngineEvent::Key { event: KeyEvent { key: Key::Char(c), .. }, token, .. } => Some((*c, *token)),
                _ => None,
            })
            .collect()
    }

    fn chars(events: &[EngineEvent]) -> Vec<char> {
        forwarded(events).into_iter().map(|(c, _)| c).collect()
    }

    #[test]
    fn keys_typed_while_the_app_handles_a_key_wait_and_land_in_the_input_it_focuses() {
        let mut page = Page::with_unfocused_input();
        let events = page.send(vec![ctrl('l'), typed('a'), typed('b')]);
        let [('l', Some(token))] = forwarded(&events)[..] else {
            panic!("only ctrl+l reaches the app, with a token to ack: {events:?}");
        };
        assert_eq!(page.unread_input(), 0, "held keys are read off the terminal, not left pending");
        assert_eq!(page.text(), "");

        let events = page.send(vec![typed('c')]);
        assert!(forwarded(&events).is_empty(), "nothing is forwarded while the ack is pending");

        page.focus_and_ack(token);
        let events = page.pump();
        assert!(forwarded(&events).is_empty(), "the held keys go to the newly focused input, not to the app");
        assert_eq!(page.text(), "abc");
    }

    #[test]
    fn pastes_wait_behind_a_pending_key_too() {
        let mut page = Page::with_unfocused_input();
        let events = page.send(vec![ctrl('l'), Event::Paste("pasted".into()), typed('!')]);
        let [('l', Some(token))] = forwarded(&events)[..] else {
            panic!("expected ctrl+l with a token: {events:?}");
        };
        assert!(!events.iter().any(|event| matches!(event, EngineEvent::Paste { .. })), "the paste waits for the ack");
        page.focus_and_ack(token);
        page.pump();
        assert_eq!(page.text(), "pasted!");
    }

    #[test]
    fn an_ack_for_another_key_does_not_release_the_hold() {
        let mut page = Page::with_unfocused_input();
        let events = page.send(vec![ctrl('l'), typed('a')]);
        let [('l', Some(token))] = forwarded(&events)[..] else {
            panic!("expected ctrl+l with a token: {events:?}");
        };
        page.focus_and_ack(token + 1);
        page.pump();
        assert_eq!(page.text(), "");
        page.ops(&format!(r#"{{"op":"ackKey","token":{token}}}"#));
        page.pump();
        assert_eq!(page.text(), "a");
    }

    #[test]
    fn keys_the_engine_handles_itself_and_key_releases_need_no_ack() {
        let mut page = Page::with_unfocused_input();
        page.ops(r#"{"op":"focus","id":1}"#);
        let events = page.send(vec![typed('a'), released('a'), typed('b')]);
        assert_eq!(forwarded(&events), vec![('a', None)], "only the release reaches the app, without a token");
        assert_eq!(page.text(), "ab");
    }

    #[test]
    fn an_unacked_key_releases_held_input_after_the_timeout() {
        let mut page = Page::with_unfocused_input();
        let events = page.send(vec![ctrl('l'), typed('a')]);
        assert_eq!(chars(&events), vec!['l'], "'a' waits for the ack");

        std::thread::sleep(KEY_ACK_TIMEOUT);
        assert_eq!(chars(&page.pump()), vec!['a']);
    }

    fn click(kind: MouseKind) -> Event {
        Event::Mouse(Mouse { kind, button: MouseButton::Left, mods: Mods::default(), x: 200, y: 100 })
    }

    fn replace_input_with_pointer_view(page: &mut Page, token: u64) -> NodeId {
        page.ops(&format!(
            r#"{{"op":"remove","id":1}},{{"op":"create","id":2,"props":{{"style":{{"width":400,"height":200}},"pointerEvents":true}}}},{{"op":"insertBefore","parent":0,"child":2}},{{"op":"ackKey","token":{token}}}"#
        ));
        page.ids[0].node(2).unwrap()
    }

    fn pointed_at(events: &[EngineEvent], target: NodeId) -> Vec<MouseKind> {
        events
            .iter()
            .filter_map(|event| match event {
                EngineEvent::Pointer { path, kind, .. } if path.first() == Some(&target) => Some(*kind),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_click_behind_a_key_the_app_is_slow_to_handle_waits_for_the_view_it_renders() {
        let mut page = Page::with_unfocused_input();
        let events = page.send(vec![ctrl('w')]);
        let [('w', Some(token))] = forwarded(&events)[..] else {
            panic!("expected ctrl+w with a token: {events:?}");
        };
        std::thread::sleep(Duration::from_millis(300));
        let events = page.send(vec![click(MouseKind::Down), click(MouseKind::Up)]);
        assert!(!events.iter().any(|event| matches!(event, EngineEvent::Pointer { .. })), "{events:?}");
        let target = replace_input_with_pointer_view(&mut page, token);
        assert_eq!(pointed_at(&page.pump(), target), vec![MouseKind::Down, MouseKind::Up]);
    }

    #[test]
    fn a_click_right_after_a_key_reaches_the_view_the_key_put_under_the_pointer() {
        let mut page = Page::with_unfocused_input();
        let events = page.send(vec![ctrl('w')]);
        let [('w', Some(token))] = forwarded(&events)[..] else {
            panic!("expected ctrl+w with a token: {events:?}");
        };
        let target = replace_input_with_pointer_view(&mut page, token);
        let events = page.send(vec![click(MouseKind::Down), click(MouseKind::Up)]);
        assert_eq!(pointed_at(&events, target), vec![MouseKind::Down, MouseKind::Up], "{events:?}");
    }

    #[test]
    fn keys_typed_right_after_a_click_wait_for_the_app_to_handle_the_click() {
        let mut page = Page::with_unfocused_input();
        page.ops(r#"{"op":"create","id":2,"props":{"style":{"width":400,"height":180},"clickable":true}},{"op":"insertBefore","parent":0,"child":2},{"op":"focus","id":1}"#);
        page.send(vec![typed('a'), typed('b')]);
        assert_eq!(page.text(), "ab");
        let events = page.send(vec![click(MouseKind::Down), click(MouseKind::Up), typed('z')]);
        let token = events
            .iter()
            .find_map(|event| match event {
                EngineEvent::Click { token, .. } => Some(*token),
                _ => None,
            })
            .unwrap_or_else(|| panic!("the click reaches the app with a token: {events:?}"));
        assert_eq!(page.text(), "ab", "the key waits for the click to be handled");
        page.ops(&format!(r#"{{"op":"focus","id":1}},{{"op":"inputSplice","id":1,"start":0,"end":0,"text":""}},{{"op":"ackKey","token":{token}}}"#));
        page.pump();
        assert_eq!(page.text(), "zab", "the key lands where the click handler put the caret");
    }

    #[test]
    fn after_a_timeout_keys_stop_waiting_until_the_app_acks_again() {
        let mut page = Page::with_unfocused_input();
        page.send(vec![ctrl('l')]);
        std::thread::sleep(KEY_ACK_TIMEOUT + Duration::from_millis(20));
        page.pump();

        let events = page.send(vec![typed('x'), typed('y')]);
        assert_eq!(chars(&events), vec!['x', 'y'], "an unresponsive app no longer stalls input");

        let Some((_, Some(late))) = forwarded(&events).last().copied() else {
            panic!("forwarded keys still carry tokens");
        };
        page.ops(&format!(r#"{{"op":"ackKey","token":{late}}}"#));
        let events = page.send(vec![typed('z'), typed('w')]);
        assert_eq!(chars(&events), vec!['z'], "once the app acks again, keys wait for it");
    }
}

#[cfg(test)]
mod change_ack_tests {
    use std::collections::VecDeque;
    use std::io;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use pixel_core::backend::{Frame, HostInfo, Metrics};
    use pixel_core::{Backend, CHANGE_ACK_TIMEOUT, Engine, EngineConfig, EngineEvent, Event, HostColors, Key, KeyEvent, Waker};

    use super::{IdMap, NoHostOps, apply_ops};

    struct Counted(Arc<Mutex<VecDeque<Event>>>, Arc<AtomicUsize>);

    impl Backend for Counted {
        fn start(&mut self) -> io::Result<HostInfo> {
            Ok(HostInfo { metrics: Metrics { window: (400, 200), cell: (10, 20) }, colors: HostColors::default(), device: pixel_core::Device::default() })
        }
        fn waker(&mut self) -> io::Result<Waker> {
            Ok(Waker::new(|| {}))
        }
        fn poll(&mut self, _: Option<Duration>) -> io::Result<Option<Event>> {
            Ok(self.0.lock().unwrap().pop_front())
        }
        fn present(&mut self, _: Frame<'_>) -> io::Result<usize> {
            self.1.fetch_add(1, Ordering::Relaxed);
            Ok(0)
        }
    }

    struct Field {
        engine: Engine,
        ids: Vec<IdMap>,
        host: Arc<Mutex<VecDeque<Event>>>,
        presents: Arc<AtomicUsize>,
    }

    impl Field {
        fn focused() -> Self {
            let host = Arc::new(Mutex::new(VecDeque::new()));
            let presents = Arc::new(AtomicUsize::new(0));
            let backend = Counted(host.clone(), presents.clone());
            let engine = Engine::new(EngineConfig { fonts: crate::default_fonts(), cell_metrics_font: 0, backend: Box::new(backend) }).unwrap();
            let ids = vec![IdMap::new(engine.comp.views[0].tree.root())];
            let mut field = Self { engine, ids, host, presents };
            field.ops(r#"{"op":"create","id":1,"props":{"style":{"width":300,"height":20},"input":{}}},{"op":"insertBefore","parent":0,"child":1},{"op":"focus","id":1}"#);
            field.pump();
            field
        }

        fn ops(&mut self, ops: &str) {
            let outcome = apply_ops(&mut self.engine, &mut self.ids, &format!(r#"{{"view":0,"ops":[{ops}]}}"#), &mut NoHostOps);
            assert!(outcome.error.is_none(), "{:?}", outcome.error);
        }

        fn ack(&mut self, token: u64) {
            self.ops(&format!(r#"{{"op":"ackChange","token":{token}}}"#));
        }

        fn pump(&mut self) -> Vec<EngineEvent> {
            let mut out = Vec::new();
            for _ in 0..4 {
                out.extend(self.engine.pump(Some(Duration::ZERO)).unwrap());
            }
            out
        }

        fn type_text(&mut self, text: &str) -> Vec<u64> {
            self.host.lock().unwrap().extend(text.chars().map(|c| Event::Key(KeyEvent::plain(Key::Char(c)))));
            self.pump()
                .iter()
                .filter_map(|event| match event {
                    EngineEvent::Change { token, .. } => Some(*token),
                    _ => None,
                })
                .collect()
        }

        fn painted_since(&self, before: usize) -> bool {
            self.presents.load(Ordering::Relaxed) > before
        }

        fn presents(&self) -> usize {
            self.presents.load(Ordering::Relaxed)
        }
    }

    #[test]
    fn a_typed_edit_is_painted_only_after_the_app_acks_its_change() {
        let mut field = Field::focused();
        let before = field.presents();
        let [token] = field.type_text("a")[..] else {
            panic!("typing sends one change");
        };
        assert!(!field.painted_since(before), "the edit waits for the app");

        field.ack(token);
        field.pump();
        assert!(field.painted_since(before));
    }

    #[test]
    fn only_the_ack_for_the_latest_change_releases_painting() {
        let mut field = Field::focused();
        let before = field.presents();
        let [first, latest] = field.type_text("ab")[..] else {
            panic!("two keys send two changes");
        };
        field.ack(first);
        field.pump();
        assert!(!field.painted_since(before), "an older change's ack leaves the hold in place");

        field.ack(latest);
        field.pump();
        assert!(field.painted_since(before));
    }

    #[test]
    fn an_unacked_change_is_painted_after_the_time_limit_and_later_changes_stop_waiting() {
        let mut field = Field::focused();
        let before = field.presents();
        field.type_text("a");
        assert!(!field.painted_since(before));

        std::thread::sleep(CHANGE_ACK_TIMEOUT);
        field.pump();
        assert!(field.painted_since(before), "a slow app never freezes typing");

        let before = field.presents();
        let [late] = field.type_text("b")[..] else {
            panic!("typing sends one change");
        };
        assert!(field.painted_since(before), "after a timeout, edits paint without waiting");

        field.ack(late);
        let before = field.presents();
        field.type_text("c");
        assert!(!field.painted_since(before), "once the app acks again, edits wait for it");
    }

    #[test]
    fn releasing_the_layout_hold_does_not_end_a_change_hold() {
        let mut field = Field::focused();
        let before = field.presents();
        let [token] = field.type_text("a")[..] else {
            panic!("typing sends one change");
        };
        field.ops(r#"{"op":"releasePaint"}"#);
        field.pump();
        assert!(!field.painted_since(before));

        field.ack(token);
        field.pump();
        assert!(field.painted_since(before));
    }

    #[test]
    fn acking_a_change_does_not_end_a_layout_hold() {
        let mut field = Field::focused();
        field.engine.hold_paint(Duration::from_secs(5));
        let before = field.presents();
        let [token] = field.type_text("a")[..] else {
            panic!("typing sends one change");
        };
        field.ack(token);
        field.pump();
        assert!(!field.painted_since(before));

        field.ops(r#"{"op":"releasePaint"}"#);
        field.pump();
        assert!(field.painted_since(before));
    }
}

#[cfg(test)]
mod effect_style_tests {
    use super::StyleDto;
    use pixel_core::{BlendMode, CutAt, Ellipsis, Filter, StopAt};

    #[test]
    fn mask_stops_read_fractions_and_pixel_distances_and_backdrop_filters_drop_empty_blurs() {
        let face = |bytes: &[u8]| fontdue::Font::from_bytes(bytes, fontdue::FontSettings::default()).unwrap();
        let mut fonts = pixel_core::fonts::FontRegistry::new(
            face(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")),
            face(include_bytes!("../../../assets/fonts/InterVariable.ttf")),
        );
        let json = r#"{"mask":{"from":[0,0],"to":[0,1],"stops":[{"at":0,"alpha":0},{"at":"48px","alpha":1}]},"backdropFilter":[{"blur":6},{"blur":0}]}"#;
        let style = serde_json::from_str::<StyleDto>(json).unwrap().into_style(16.0, &mut fonts);
        let mask = style.mask.unwrap();
        assert_eq!(mask.stops, vec![(StopAt::Fraction(0.0), 0.0), (StopAt::Px(48.0), 1.0)]);
        assert_eq!(style.backdrop_filter, vec![Filter::Blur(6.0)]);
        let mut blend = |json: &str| serde_json::from_str::<StyleDto>(json).unwrap().into_style(16.0, &mut fonts).background_blend;
        assert_eq!(blend(r#"{"backgroundBlend":"copy"}"#), BlendMode::Source);
        assert_eq!(blend(r#"{"backgroundBlend":"destination-out"}"#), BlendMode::DestinationOut);
        assert_eq!(blend("{}"), BlendMode::SourceOver);
        let mut ellipsis = |json: &str| serde_json::from_str::<StyleDto>(json).unwrap().into_style(16.0, &mut fonts).ellipsis;
        assert_eq!(ellipsis(r#"{"ellipsis":false}"#), None);
        assert_eq!(ellipsis(r#"{"ellipsis":true}"#), Some(Ellipsis::default()));
        assert_eq!(
            ellipsis(r#"{"ellipsis":{"marker":"...","range":[5,40],"at":"middle"}}"#),
            Some(Ellipsis { marker: Some("...".into()), range: Some(5..40), at: CutAt::Middle })
        );
    }
}

#[cfg(test)]
mod frame_damage_tests {
    use std::collections::VecDeque;
    use std::io;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use pixel_core::backend::{Frame, HostInfo, Metrics};
    use pixel_core::scene::Damage;
    use pixel_core::{Backend, Engine, EngineConfig, Event, HostColors, Waker};

    use super::{IdMap, NoHostOps, apply_ops};

    struct Recording(Arc<Mutex<Vec<Option<u64>>>>, Arc<Mutex<VecDeque<Event>>>);

    impl Backend for Recording {
        fn start(&mut self) -> io::Result<HostInfo> {
            Ok(HostInfo { metrics: Metrics { window: (400, 200), cell: (10, 20) }, colors: HostColors::default(), device: pixel_core::Device::default() })
        }
        fn waker(&mut self) -> io::Result<Waker> {
            Ok(Waker::new(|| {}))
        }
        fn poll(&mut self, _: Option<Duration>) -> io::Result<Option<Event>> {
            Ok(self.1.lock().unwrap().pop_front())
        }
        fn present(&mut self, frame: Frame<'_>) -> io::Result<usize> {
            let painted = match frame.views[0].damage {
                Damage::None => Some(0),
                Damage::Whole => None,
                Damage::Parts(parts) => Some(parts.iter().map(|r| r.area()).sum()),
            };
            self.0.lock().unwrap().push(painted);
            Ok(0)
        }
    }

    #[test]
    fn a_small_change_after_the_first_frame_damages_only_what_changed() {
        let frames = Arc::new(Mutex::new(Vec::new()));
        let backend = Box::new(Recording(frames.clone(), Default::default()));
        let mut engine = Engine::new(EngineConfig { fonts: crate::default_fonts(), cell_metrics_font: 0, backend }).unwrap();
        let mut ids: Vec<IdMap> = vec![IdMap::new(engine.comp.views[0].tree.root())];
        let mut run = |engine: &mut Engine, ops: &str| {
            let outcome = apply_ops(engine, &mut ids, &format!(r#"{{"view":0,"ops":[{ops}]}}"#), &mut NoHostOps);
            assert!(outcome.error.is_none(), "{:?}", outcome.error);
            engine.pump(Some(Duration::ZERO)).unwrap();
        };
        run(&mut engine, r#"{"op":"create","id":1,"props":{"text":"hello","style":{"width":100,"height":20}}},{"op":"insertBefore","parent":0,"child":1}"#);
        assert_eq!(frames.lock().unwrap().last(), Some(&None), "the first frame is drawn whole");
        run(&mut engine, r#"{"op":"update","id":1,"props":{"text":"help!","style":{"width":100,"height":20}}}"#);
        let painted = frames.lock().unwrap().last().copied().flatten().expect("a text change is not a whole repaint");
        assert!(painted > 0 && painted < 400 * 200 / 10, "painted {painted}px for one word");
    }

    #[test]
    fn changes_made_while_hidden_reach_the_terminal_as_one_partial_frame_on_return() {
        let frames = Arc::new(Mutex::new(Vec::new()));
        let events = Arc::new(Mutex::new(VecDeque::new()));
        let backend = Box::new(Recording(frames.clone(), events.clone()));
        let mut engine = Engine::new(EngineConfig { fonts: crate::default_fonts(), cell_metrics_font: 0, backend }).unwrap();
        let mut ids: Vec<IdMap> = vec![IdMap::new(engine.comp.views[0].tree.root())];
        let mut run = |engine: &mut Engine, ops: &str| {
            let outcome = apply_ops(engine, &mut ids, &format!(r#"{{"view":0,"ops":[{ops}]}}"#), &mut NoHostOps);
            assert!(outcome.error.is_none(), "{:?}", outcome.error);
            engine.pump(Some(Duration::ZERO)).unwrap();
        };
        run(&mut engine, r#"{"op":"create","id":1,"props":{"text":"hello","style":{"width":100,"height":20}}},{"op":"insertBefore","parent":0,"child":1}"#);
        let shown = frames.lock().unwrap().len();

        events.lock().unwrap().push_back(Event::Visible(false));
        run(&mut engine, "");
        run(&mut engine, r#"{"op":"update","id":1,"props":{"text":"help!","style":{"width":100,"height":20}}}"#);
        run(&mut engine, r#"{"op":"update","id":1,"props":{"text":"howdy","style":{"width":100,"height":20}}}"#);
        assert_eq!(frames.lock().unwrap().len(), shown, "nothing is presented while hidden");
        assert!(engine.idle(), "a hidden engine has nothing it is about to paint");

        events.lock().unwrap().push_back(Event::Visible(true));
        run(&mut engine, "");
        assert_eq!(frames.lock().unwrap().len(), shown, "nothing is presented until the app has caught up");
        run(&mut engine, r#"{"op":"shown"}"#);
        run(&mut engine, "");
        let frames = frames.lock().unwrap();
        assert_eq!(frames.len(), shown + 1, "the return is a single frame");
        let painted = frames.last().copied().flatten().expect("returning is not a whole repaint");
        assert!(painted > 0 && painted < 400 * 200 / 10, "painted {painted}px for one word");
    }

    #[test]
    fn a_shown_terminal_paints_on_its_own_when_the_app_never_catches_up() {
        let frames = Arc::new(Mutex::new(Vec::new()));
        let events = Arc::new(Mutex::new(VecDeque::new()));
        let backend = Box::new(Recording(frames.clone(), events.clone()));
        let mut engine = Engine::new(EngineConfig { fonts: crate::default_fonts(), cell_metrics_font: 0, backend }).unwrap();
        let mut ids: Vec<IdMap> = vec![IdMap::new(engine.comp.views[0].tree.root())];
        let mut run = |engine: &mut Engine, ops: &str| {
            let outcome = apply_ops(engine, &mut ids, &format!(r#"{{"view":0,"ops":[{ops}]}}"#), &mut NoHostOps);
            assert!(outcome.error.is_none(), "{:?}", outcome.error);
            engine.pump(Some(Duration::ZERO)).unwrap();
        };
        run(&mut engine, r#"{"op":"create","id":1,"props":{"text":"hello","style":{"width":100,"height":20}}},{"op":"insertBefore","parent":0,"child":1}"#);
        events.lock().unwrap().push_back(Event::Visible(false));
        run(&mut engine, "");
        run(&mut engine, r#"{"op":"update","id":1,"props":{"text":"howdy","style":{"width":100,"height":20}}}"#);
        let shown = frames.lock().unwrap().len();

        events.lock().unwrap().push_back(Event::Visible(true));
        run(&mut engine, "");
        assert_eq!(frames.lock().unwrap().len(), shown);
        std::thread::sleep(Duration::from_millis(200));
        run(&mut engine, "");
        assert_eq!(frames.lock().unwrap().len(), shown + 1, "the held frame goes out once the hold runs out");
    }
}
