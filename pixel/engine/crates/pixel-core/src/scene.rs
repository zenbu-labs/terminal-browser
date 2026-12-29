use std::sync::Arc;

use crate::image_cache::ImageStatus;
use crate::scroll::Axis;
use crate::shape::ShapeProps;
use crate::style::{BlendMode, Color, Filter, LinearGradient, Mask, Paint};
use crate::text_input::{CaretShape, Mark};
use crate::tree::PxRect;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Scene {
    pub root: Arc<Item>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Item {
    pub node: u64,
    pub bounds: PxRect,
    pub extent: PxRect,
    pub clips: bool,
    pub zoom: Option<crate::zoom::Zoom>,
    pub opaque: bool,
    pub radius: [f32; 4],
    pub fills: Fills,
    pub surface: Option<u32>,
    pub layer: Option<LayerKind>,
    pub mask: Option<Mask>,
    pub backdrop: Vec<Filter>,
    pub ops: Vec<Op>,
    pub inner: Vec<Op>,
    pub children: Vec<Arc<Item>>,
    pub after: Vec<Op>,
    pub shader: Option<Box<ShaderRun>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShaderRun {
    pub key: u64,
    pub node: u64,
    pub id: String,
    pub program: crate::shader::ShaderProgram,
    pub params: Vec<crate::shader::ShaderValue>,
    pub region: PxRect,
    pub cells: Vec<crate::shader::ShaderCell>,
    // The slot after each line break the span covers, where the selection highlight extends past the line's text.
    pub breaks: Vec<crate::shader::ShaderCell>,
    pub font: f32,
    pub t: f32,
    pub start: Option<std::time::Instant>,
    pub fps: Option<f32>,
    pub ended: bool,
    pub unclipped: bool,
    pub reads: crate::shader::ShaderSource,
    pub source: Vec<Op>,
}

impl ShaderRun {
    pub fn frame(&self) -> pixel_shader::Frame<'_> {
        self.frame_over(None, [0.0; 2])
    }

    // The region's top-left pixel in the view, as the host draws it: block outputs land at this plus their `pos`.
    pub fn origin(&self) -> [f32; 2] {
        [self.region.x.floor(), self.region.y.floor()]
    }

    pub fn frame_over<'a>(&'a self, pixels: Option<pixel_shader::Pixels<'a>>, view: [f32; 2]) -> pixel_shader::Frame<'a> {
        self.program.0.frame(&pixel_shader::Source { t: self.t, size: [self.region.w, self.region.h], font: self.font, origin: self.origin(), view, cells: &self.cells, params: &self.params, pixels })
    }

    pub fn running(&self) -> bool {
        !self.ended && !self.frame().ended()
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Fills {
    pub content: bool,
    pub solid: bool,
    pub hover: bool,
    pub border: bool,
    pub sides: [f32; 4],
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LayerKind {
    Scroll(Scroll),
    Sticky { stuck: bool },
    Surface,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Scroll {
    pub offset: f32,
    pub extent: f32,
    pub anchored: i64,
    pub list: bool,
    pub bar: Option<BarState>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BarState {
    pub zone: PxRect,
    pub thumb: PxRect,
    pub opacity: f32,
    pub expand: f32,
    pub thumb_color: Color,
    pub thumb_hover_color: Color,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Op {
    Rect { rect: PxRect, radius: [f32; 4], color: Color },
    Gradient { rect: PxRect, radius: [f32; 4], gradient: LinearGradient },
    Blend { rect: PxRect, radius: [f32; 4], paint: Paint, mode: BlendMode },
    Border { rect: PxRect, radius: [f32; 4], width: f32, color: Color },
    Rule { rect: PxRect, color: Color },
    Text(Text),
    Image(Image),
    Surface(Surface),
    Icon(Icon),
    Caret(Caret),
    Selection { rect: PxRect, color: Color },
    Scrollbar(Scrollbar),
    Clip(PxRect),
    Unclip,
    Shader(Box<ShaderRun>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextStyle {
    Run,
    Span { underline: bool, strikethrough: bool },
    Label,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Text {
    pub text: String,
    pub font: usize,
    pub face: usize,
    pub px: f32,
    pub zoom: f32,
    pub x: f32,
    pub top: f32,
    pub ascent: f32,
    pub width: f32,
    pub color: Color,
    pub bold: bool,
    pub italic: bool,
    pub style: TextStyle,
    pub marks: Vec<Mark>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Image {
    pub rect: PxRect,
    pub radius: [f32; 4],
    pub src: String,
    pub equal_to: Vec<String>,
    pub status: ImageStatus,
    pub revision: u64,
    pub broken_icon: bool,
    pub px: f32,
    pub color: Color,
    pub glyph: Option<String>,
    pub zoomed: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Surface {
    pub rect: PxRect,
    pub radius: [f32; 4],
    pub surface: u32,
    pub empty: bool,
    pub opaque: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Icon {
    pub rect: PxRect,
    pub path: ShapeProps,
    pub glyph: Option<String>,
    pub zoom: f32,
}

impl Icon {
    pub fn scale(&self) -> f32 {
        match self.path.view_box {
            Some(view_box) if view_box > 0.0 => self.rect.w.min(self.rect.h) / view_box,
            _ => self.zoom,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Caret {
    pub rect: PxRect,
    pub shape: CaretShape,
    pub color: Color,
    pub under: Option<char>,
    pub font: usize,
    pub px: f32,
    pub ascent: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Scrollbar {
    pub axis: Axis,
    pub track: Option<(PxRect, Color)>,
    pub thumb: (PxRect, Color),
    pub radius: Option<f32>,
}

impl Scrollbar {
    pub fn corners(&self, rect: PxRect) -> [f32; 4] {
        let pill = rect.w.min(rect.h) / 2.0;
        [self.radius.map_or(pill, |r| r.min(pill)); 4]
    }
}

impl Scene {
    pub fn layers(&self) -> Vec<&Item> {
        let mut out = Vec::new();
        self.root.collect_layers(&mut out);
        out
    }

    pub fn find(&self, node: u64) -> Option<&Item> {
        self.root.find(node)
    }
}

impl Item {
    fn collect_layers<'a>(&'a self, out: &mut Vec<&'a Item>) {
        if self.layer.is_some() {
            out.push(self);
        }
        for child in &self.children {
            child.collect_layers(out);
        }
    }

    pub fn find(&self, node: u64) -> Option<&Item> {
        if self.node == node {
            return Some(self);
        }
        self.children.iter().find_map(|child| child.find(node))
    }

    pub fn has_shaders(&self) -> bool {
        let mut found = false;
        self.shader_runs(&mut |_| found = true);
        found
    }

    // Copies only the shared items on the way to a shader, so the rest stay shared.
    pub fn shader_runs_mut(&mut self, each: &mut impl FnMut(&mut ShaderRun)) {
        if let Some(run) = &mut self.shader {
            each(run);
        }
        for op in self.ops.iter_mut().chain(self.inner.iter_mut()).chain(self.after.iter_mut()) {
            if let Op::Shader(run) = op {
                each(run);
            }
        }
        for child in &mut self.children {
            if child.has_shaders() {
                Arc::make_mut(child).shader_runs_mut(each);
            }
        }
    }

    pub fn shader_runs<'a>(&'a self, each: &mut impl FnMut(&'a ShaderRun)) {
        if let Some(run) = &self.shader {
            each(run);
        }
        for op in self.ops.iter().chain(self.inner.iter()).chain(self.after.iter()) {
            if let Op::Shader(run) = op {
                each(run);
            }
        }
        for child in &self.children {
            child.shader_runs(each);
        }
    }

    pub fn scroll(&self) -> Option<&Scroll> {
        match &self.layer {
            Some(LayerKind::Scroll(scroll)) => Some(scroll),
            _ => None,
        }
    }
}

impl Text {
    pub fn size(&self) -> f32 {
        self.px * self.zoom
    }

    pub fn reach(&self) -> PxRect {
        let px = self.size();
        PxRect { x: self.x - px * 0.5, y: self.top - px * 0.5, w: self.width + px * 1.5, h: self.ascent + px * 1.5 }
    }
}

impl Op {
    pub fn reach(&self) -> Option<PxRect> {
        let rect = match self {
            Op::Rect { rect, .. } | Op::Gradient { rect, .. } | Op::Blend { rect, .. } | Op::Rule { rect, .. } | Op::Selection { rect, .. } => *rect,
            Op::Border { rect, width, .. } => rect.outset(*width),
            Op::Text(text) => text.reach(),
            Op::Image(image) => image.rect,
            Op::Surface(surface) => surface.rect,
            Op::Icon(icon) => {
                let scale = icon.scale();
                let path = crate::build_path(&icon.path.cmds).map(|path| path.bounds()).map(|b| PxRect {
                    x: icon.rect.x + b.left() * scale,
                    y: icon.rect.y + b.top() * scale,
                    w: b.width() * scale,
                    h: b.height() * scale,
                });
                path.map_or(icon.rect, |path| path.union(icon.rect)).outset(icon.path.stroke.as_ref().map_or(1.0, |stroke| stroke.width * scale * 2.0))
            }
            Op::Caret(caret) => caret.rect.outset(caret.px * 0.5),
            Op::Scrollbar(bar) => bar.track.map_or(bar.thumb.0, |(track, _)| track.union(bar.thumb.0)),
            Op::Clip(_) | Op::Unclip => return None,
            Op::Shader(run) => run.source.iter().filter_map(Op::reach).fold(run.region, PxRect::union),
        };
        let rect = rect.outset(2.0);
        (!rect.is_empty()).then_some(rect)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Divider {
    pub x: u32,
    pub width: u32,
    pub engaged: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Damage<'a> {
    None,
    Whole,
    Parts(&'a [crate::surfaces::Rect]),
}

#[derive(Debug, Clone, Copy)]
pub struct ViewFrame<'a> {
    pub view: usize,
    pub origin_x: u32,
    pub size: (u32, u32),
    pub clear: Color,
    pub scene: &'a Scene,
    pub damage: Damage<'a>,
    pub shift: Option<&'a Shift>,
    pub surface_shifts: &'a [crate::surfaces::SurfaceShift],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shift {
    pub rect: crate::surfaces::Rect,
    pub dy: i32,
    pub list: u64,
    pub overlays: Vec<u64>,
    pub over: Vec<crate::surfaces::Rect>,
}

#[derive(Clone, Copy)]
pub struct Frame<'a> {
    pub window: (u32, u32),
    pub fonts: &'a [crate::fonts::Font],
    pub views: &'a [ViewFrame<'a>],
    pub divider: Option<Divider>,
    pub overlay: &'a [Op],
    pub relayout: bool,
    pub input: Option<(usize, u64)>,
}

impl Frame<'_> {
    pub fn input_start(&self) -> Option<PxRect> {
        let (view, node) = self.input?;
        let view = self.views.iter().find(|each| each.view == view)?;
        Some(view.scene.root.input_start(node)?.offset(view.origin_x as f32, 0.0))
    }
}

impl Item {
    fn input_start(&self, node: u64) -> Option<PxRect> {
        if self.node != node {
            return self.children.iter().find_map(|child| child.input_start(node));
        }
        self.ops.iter().chain(&self.inner).chain(&self.after).find_map(|op| match op {
            Op::Caret(Caret { rect, .. }) | Op::Selection { rect, .. } => {
                let field = self.bounds;
                let right = (field.x + field.w - rect.w).max(field.x);
                let bottom = (field.y + field.h - rect.h).max(field.y);
                Some(PxRect { x: rect.x.min(right).max(field.x), y: rect.y.min(bottom).max(field.y), ..*rect })
            }
            _ => None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(radius: Option<f32>) -> Scrollbar {
        Scrollbar { axis: Axis::Y, track: None, thumb: (PxRect { x: 0.0, y: 0.0, w: 6.0, h: 40.0 }, [0; 4]), radius }
    }

    #[test]
    fn text_goes_in_at_the_caret_or_at_the_start_of_the_selection() {
        let caret = |x| Op::Caret(Caret { rect: PxRect { x, y: 5.0, w: 2.0, h: 20.0 }, shape: CaretShape::Bar, color: [0; 4], under: None, font: 0, px: 16.0, ascent: 12.0 });
        let selected = |x| Op::Selection { rect: PxRect { x, y: 5.0, w: 30.0, h: 20.0 }, color: [0; 4] };
        let start = |ops: Vec<Op>, input| {
            let field = Item { node: 7, bounds: PxRect { x: 10.0, y: 0.0, w: 300.0, h: 40.0 }, ops, ..Item::default() };
            let page = Item { node: 1, ops: vec![selected(500.0)], children: vec![Arc::new(field)], ..Item::default() };
            let scene = Scene { root: Arc::new(page) };
            let views = [ViewFrame { view: 0, origin_x: 100, size: (800, 600), clear: [0; 4], scene: &scene, damage: Damage::Whole, shift: None, surface_shifts: &[] }];
            let frame = Frame { window: (900, 600), fonts: &[], views: &views, divider: None, overlay: &[], relayout: false, input };
            frame.input_start().map(|rect| rect.x)
        };
        assert_eq!(start(vec![caret(40.0)], Some((0, 7))), Some(140.0));
        assert_eq!(start(vec![selected(20.0), selected(60.0)], Some((0, 7))), Some(120.0));
        assert_eq!(start(vec![selected(-90.0)], Some((0, 7))), Some(110.0), "a selection that starts out of view");
        assert_eq!(start(vec![caret(40.0)], None), None);
    }

    #[test]
    fn scrollbar_corners_are_round_by_default_and_follow_the_radius_when_set() {
        let thumb = bar(None).thumb.0;
        assert_eq!(bar(None).corners(thumb), [3.0; 4]);
        assert_eq!(bar(Some(0.0)).corners(thumb), [0.0; 4]);
        assert_eq!(bar(Some(1.5)).corners(thumb), [1.5; 4]);
        assert_eq!(bar(Some(100.0)).corners(thumb), [3.0; 4]);
    }
}
