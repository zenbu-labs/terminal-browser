pub type Color = [u8; 4];

pub use tiny_skia::BlendMode;

pub const DEFAULT_SELECTION_COLOR: Color = [90, 90, 140, 255];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SelectionMode {
    #[default]
    Text,
    Unified,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum Dimension {
    #[default]
    Auto,
    Px(f32),
    Percent(f32),
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Edges {
    pub left: f32,
    pub right: f32,
    pub top: f32,
    pub bottom: f32,
}

impl Edges {
    pub fn all(v: f32) -> Self {
        Self {
            left: v,
            right: v,
            top: v,
            bottom: v,
        }
    }

    pub fn symmetric(horizontal: f32, vertical: f32) -> Self {
        Self {
            left: horizontal,
            right: horizontal,
            top: vertical,
            bottom: vertical,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FlexDirection {
    #[default]
    Row,
    Column,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Justify {
    Start,
    Center,
    End,
    SpaceBetween,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Align {
    Start,
    Center,
    End,
    Stretch,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Overflow {
    #[default]
    Visible,
    Hidden,
    Scroll,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Position {
    #[default]
    Flow,
    Absolute,
    Sticky,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Layout {
    #[default]
    Flex,
    List,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ScrollAnchor {
    #[default]
    Auto,
    End,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum ScrollFollow {
    #[default]
    Snap,
    Smooth(f32),
}

/**
 * hm, not sure if we want an explicit inset api
 */
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum InsetValue {
    Px(f32),
    Percent(f32),
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Inset {
    pub left: Option<InsetValue>,
    pub top: Option<InsetValue>,
    pub right: Option<InsetValue>,
    pub bottom: Option<InsetValue>,
}

impl Inset {
    pub fn top_left(x: f32, y: f32) -> Self {
        Self {
            left: Some(InsetValue::Px(x)),
            top: Some(InsetValue::Px(y)),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BorderSide {
    pub width: f32,
    pub color: Color,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Border {
    pub top: Option<BorderSide>,
    pub right: Option<BorderSide>,
    pub bottom: Option<BorderSide>,
    pub left: Option<BorderSide>,
}

impl Border {
    pub fn all(width: f32, color: Color) -> Self {
        let side = Some(BorderSide { width, color });
        Self {
            top: side,
            right: side,
            bottom: side,
            left: side,
        }
    }

    pub fn hairline(color: Color) -> Self {
        Self::all(1.0, color)
    }

    pub(crate) fn uniform(&self) -> Option<BorderSide> {
        let side = self.top?;
        (self.right == Some(side) && self.bottom == Some(side) && self.left == Some(side))
            .then_some(side)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollbarStyle {
    pub width: f32,
    pub hover_width: f32,
    pub margin: f32,
    pub min_thumb: f32,
    pub radius: Option<f32>,
    pub thumb_color: Color,
    pub thumb_hover_color: Color,
    pub track_color: Color,
}

impl ScrollbarStyle {
    pub fn for_rem(rem: f32) -> Self {
        Self {
            width: (rem * 0.3).max(3.0),
            hover_width: (rem * 0.55).max(6.0),
            margin: (rem * 0.15).max(2.0),
            min_thumb: rem * 1.5,
            radius: None,
            thumb_color: [150, 150, 150, 140],
            thumb_hover_color: [175, 175, 175, 210],
            track_color: [128, 128, 128, 40],
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct LinearGradient {
    pub from: (f32, f32),
    pub to: (f32, f32),
    pub stops: Vec<(f32, Color)>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum StopAt {
    Fraction(f32),
    Px(f32),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Mask {
    pub from: (f32, f32),
    pub to: (f32, f32),
    pub stops: Vec<(StopAt, f32)>,
}

impl Mask {
    pub fn sampler(&self, x: f32, y: f32, w: f32, h: f32) -> MaskSampler {
        let from = (x + self.from.0 * w, y + self.from.1 * h);
        let axis = ((self.to.0 - self.from.0) * w, (self.to.1 - self.from.1) * h);
        let length = (axis.0 * axis.0 + axis.1 * axis.1).sqrt();
        let mut stops: Vec<(f32, f32)> = self
            .stops
            .iter()
            .map(|&(at, alpha)| {
                let at = match at {
                    StopAt::Fraction(f) => f,
                    StopAt::Px(px) if length > 0.0 => px / length,
                    StopAt::Px(_) => 0.0,
                };
                (at, alpha.clamp(0.0, 1.0))
            })
            .collect();
        stops.sort_by(|a, b| a.0.total_cmp(&b.0));
        MaskSampler { from, axis, length_sq: length * length, stops }
    }
}

pub struct MaskSampler {
    from: (f32, f32),
    axis: (f32, f32),
    length_sq: f32,
    stops: Vec<(f32, f32)>,
}

impl MaskSampler {
    pub fn at(&self, x: f32, y: f32) -> f32 {
        let (Some(first), Some(last)) = (self.stops.first(), self.stops.last()) else { return 1.0 };
        let t = if self.length_sq > 0.0 { ((x - self.from.0) * self.axis.0 + (y - self.from.1) * self.axis.1) / self.length_sq } else { 0.0 };
        if t <= first.0 {
            return first.1;
        }
        if t >= last.0 {
            return last.1;
        }
        let next = self.stops.iter().position(|s| s.0 > t).unwrap_or(self.stops.len() - 1);
        let (a, b) = (self.stops[next - 1], self.stops[next]);
        let span = b.0 - a.0;
        if span <= 0.0 { b.1 } else { a.1 + (b.1 - a.1) * (t - a.0) / span }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CutAt {
    Start,
    Middle,
    #[default]
    End,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Ellipsis {
    pub marker: Option<String>,
    pub range: Option<std::ops::Range<usize>>,
    pub at: CutAt,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Filter {
    Blur(f32),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Paint {
    Solid(Color),
    Gradient(LinearGradient),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Style {
    pub flex_direction: FlexDirection,
    pub flex_wrap: bool,
    pub flex_grow: f32,
    pub flex_shrink: f32,
    pub flex_basis: Dimension,
    pub width: Dimension,
    pub height: Dimension,
    pub min_width: Dimension,
    pub max_width: Dimension,
    pub max_height: Dimension,
    pub aspect_ratio: Option<f32>,
    pub padding: Edges,
    pub margin: Edges,
    pub gap: f32,
    pub position: Position,
    pub z_index: i32,
    pub inset: Inset,
    pub overflow: Overflow,
    pub overflow_x: Overflow,
    pub layout: Layout,
    pub scroll_anchor: ScrollAnchor,
    pub scroll_follow: ScrollFollow,
    pub justify_content: Option<Justify>,
    pub align_items: Option<Align>,
    pub background: Option<Paint>,
    pub background_blend: BlendMode,
    pub mask: Option<Mask>,
    pub backdrop_filter: Vec<Filter>,
    pub corner_radius: [f32; 4], // i dont love this, maybe deconstruct into sepearte api's
    pub border: Option<Border>,
    pub color: Option<Color>,
    pub font_size: Option<f32>,
    pub font_family: Option<usize>,
    pub font_weight: Option<u16>,
    pub font_italic: Option<bool>,
    pub hover_background: Option<Color>, // seems weird but is not that bad of a representation
    pub hover_color: Option<Color>,
    pub scrollbar: Option<ScrollbarStyle>,
    pub wrap: bool,
    pub ellipsis: Option<Ellipsis>,
    pub selectable: Option<bool>,
    pub opaque: bool,
    pub selection_color: Option<Color>,
    pub selection_mode: SelectionMode,
    pub pointer_shape: Option<String>,
    pub hit_testable: Option<bool>,
    pub pinch_zoom: Option<f32>,
}

impl Default for Style {
    fn default() -> Self {
        Self {
            flex_direction: FlexDirection::default(),
            flex_wrap: false,
            flex_grow: 0.0,
            flex_shrink: 1.0,
            flex_basis: Dimension::default(),
            width: Dimension::default(),
            height: Dimension::default(),
            min_width: Dimension::default(),
            max_width: Dimension::default(),
            max_height: Dimension::default(),
            aspect_ratio: None,
            padding: Edges::default(),
            margin: Edges::default(),
            gap: 0.0,
            position: Position::default(),
            z_index: 0,
            inset: Inset::default(),
            overflow: Overflow::default(),
            overflow_x: Overflow::default(),
            layout: Layout::default(),
            scroll_anchor: ScrollAnchor::default(),
            scroll_follow: ScrollFollow::default(),
            justify_content: None,
            align_items: None,
            background: None,
            background_blend: BlendMode::SourceOver,
            mask: None,
            backdrop_filter: Vec::new(),
            corner_radius: [0.0; 4],
            border: None,
            color: None,
            font_size: None,
            font_family: None,
            font_weight: None,
            font_italic: None,
            hover_background: None,
            hover_color: None,
            scrollbar: None,
            wrap: true,
            ellipsis: None,
            opaque: false,
            selectable: None,
            selection_color: None,
            selection_mode: SelectionMode::default(),
            pointer_shape: None,
            hit_testable: None,
            pinch_zoom: None,
        }
    }
}
