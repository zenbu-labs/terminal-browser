use std::sync::Arc;

use crate::image_cache::ImageStatus;
use crate::scene::{Item, Op, Scene, ShaderRun, Shift};
use crate::style::{Filter, Mask, StopAt};
use crate::surfaces::Rect;
use crate::tree::PxRect;

const SHARPEST_IMAGE: u32 = 4;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Zoom {
    pub scale: f32,
    pub x: f32,
    pub y: f32,
}

impl Zoom {
    pub(crate) fn onto(&self, area: PxRect) -> Lens {
        Lens {
            scale: self.scale,
            x: (area.x - (area.x + self.x) * self.scale).round(),
            y: (area.y - (area.y + self.y) * self.scale).round(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Lens {
    pub scale: f32,
    pub x: f32,
    pub y: f32,
}

impl Lens {
    pub const NONE: Lens = Lens { scale: 1.0, x: 0.0, y: 0.0 };

    pub fn point(&self, (x, y): (f32, f32)) -> (f32, f32) {
        (x * self.scale + self.x, y * self.scale + self.y)
    }

    pub fn back(&self, (x, y): (f32, f32)) -> (f32, f32) {
        ((x - self.x) / self.scale, (y - self.y) / self.scale)
    }

    pub fn rect(&self, r: PxRect) -> PxRect {
        let (x, y) = self.point((r.x, r.y));
        PxRect { x, y, w: r.w * self.scale, h: r.h * self.scale }
    }

    pub fn over(&self, inner: Lens) -> Lens {
        let (x, y) = self.point((inner.x, inner.y));
        Lens { scale: self.scale * inner.scale, x, y }
    }
}

#[derive(Debug)]
struct Shown {
    node: u64,
    lens: Lens,
    area: PxRect,
    cut: bool,
    source: Arc<Item>,
    drawn: Arc<Item>,
}

#[derive(Debug, Default)]
pub struct Zoomed {
    scene: Option<Scene>,
    boxes: Vec<Shown>,
}

struct Walk<'a> {
    before: &'a [Shown],
    boxes: Vec<Shown>,
}

impl Zoomed {
    pub fn scene(&self) -> Option<&Scene> {
        self.scene.as_ref()
    }

    pub fn update(&mut self, scene: &Scene, view: PxRect, parts: &mut Vec<Rect>, shift: &mut Option<Shift>, any: bool) {
        if !any && self.boxes.is_empty() {
            return;
        }
        let before = std::mem::take(&mut self.boxes);
        let mut walk = Walk { before: &before, boxes: Vec::new() };
        self.scene = if any { walk.find(&scene.root, view, true).map(|root| Scene { root }) } else { None };
        let now = walk.boxes;
        let mut whole: Vec<PxRect> = Vec::new();
        for shown in &now {
            let was = before.iter().find(|b| b.node == shown.node);
            let same = was.is_some_and(|was| was.lens == shown.lens && was.area == shown.area);
            let still = was.is_some_and(|was| Arc::ptr_eq(&was.source, &shown.source)) && parts.is_empty();
            if !same || (shown.cut && !still) {
                whole.push(shown.area);
                whole.extend(was.map(|was| was.area));
                continue;
            }
            let mapped: Vec<Rect> = parts
                .iter()
                .map(|part| shown.lens.rect(PxRect { x: part.x as f32, y: part.y as f32, w: part.w as f32, h: part.h as f32 }).outset(1.0).intersect(shown.area))
                .filter(|part| !part.is_empty())
                .map(Rect::covering)
                .collect();
            parts.extend(mapped);
        }
        whole.extend(before.iter().filter(|was| !now.iter().any(|shown| shown.node == was.node)).map(|was| was.area));
        if let Some(moved) = shift.take_if(|shift| {
            let rect = PxRect { x: shift.rect.x as f32, y: shift.rect.y as f32, w: shift.rect.w as f32, h: shift.rect.h as f32 };
            before.iter().chain(&now).any(|shown| shown.area.intersects(rect))
        }) {
            parts.push(moved.rect);
            parts.extend(moved.over);
            whole.extend(now.iter().map(|shown| shown.area));
        }
        parts.extend(whole.into_iter().filter(|area| !area.is_empty()).map(|area| Rect::covering(area.outset(1.0))));
        self.boxes = now;
    }
}

impl Walk<'_> {
    fn find(&mut self, item: &Arc<Item>, clip: PxRect, uncut: bool) -> Option<Arc<Item>> {
        if item.zoom.is_some() {
            return Some(self.zoom(item, item, Lens::NONE, clip, uncut));
        }
        let inner = if item.clips { clip.intersect(item.bounds) } else { clip };
        let mut children: Option<Vec<Arc<Item>>> = None;
        for (i, child) in item.children.iter().enumerate() {
            if let Some(changed) = self.find(child, inner, uncut) {
                children.get_or_insert_with(|| item.children.clone())[i] = changed;
            }
        }
        children.map(|children| Arc::new(Item { children, ..(**item).clone() }))
    }

    fn zoom(&mut self, item: &Arc<Item>, own: &Item, outer: Lens, clip: PxRect, uncut: bool) -> Arc<Item> {
        let Some(zoom) = item.zoom else { unreachable!() };
        let lens = outer.over(zoom.onto(item.bounds));
        let bounds = outer.rect(item.bounds);
        let area = bounds.intersect(clip);
        let cut = !uncut || area != bounds;
        if outer == Lens::NONE
            && let Some(was) = self.before.iter().find(|was| was.node == item.node && was.lens == lens && was.area == area && Arc::ptr_eq(&was.source, item))
            && !holds_zoom(item)
        {
            self.boxes.push(Shown { node: item.node, lens, area, cut, source: item.clone(), drawn: was.drawn.clone() });
            return was.drawn.clone();
        }
        let children = item.children.iter().filter_map(|child| self.item(child, lens, area, !cut)).collect();
        let drawn = Arc::new(Item {
            zoom: None,
            layer: None,
            inner: ops(&item.inner, lens, area),
            after: ops(&item.after, lens, area),
            children,
            ..own.clone()
        });
        self.boxes.push(Shown { node: item.node, lens, area, cut, source: item.clone(), drawn: drawn.clone() });
        drawn
    }

    fn item(&mut self, item: &Arc<Item>, lens: Lens, clip: PxRect, uncut: bool) -> Option<Arc<Item>> {
        let extent = lens.rect(item.extent);
        if !extent.intersects(clip) && !item.has_shaders() {
            return None;
        }
        let bounds = lens.rect(item.bounds);
        let inner = if item.clips { clip.intersect(bounds) } else { clip };
        let mut own = Item {
            node: item.node,
            bounds,
            extent,
            zoom: None,
            clips: item.clips,
            opaque: item.opaque,
            radius: item.radius.map(|r| r * lens.scale),
            fills: crate::scene::Fills { sides: item.fills.sides.map(|side| side * lens.scale), ..item.fills },
            surface: item.surface,
            layer: None,
            mask: item.mask.as_ref().map(|mask| scaled_mask(mask, lens.scale)),
            backdrop: item.backdrop.iter().map(|&Filter::Blur(sigma)| Filter::Blur(sigma * lens.scale)).collect(),
            ops: ops(&item.ops, lens, clip),
            inner: Vec::new(),
            children: Vec::new(),
            after: Vec::new(),
            shader: item.shader.as_ref().map(|run| Box::new(shader(run, lens, clip))),
        };
        if item.zoom.is_some() {
            return Some(self.zoom(item, &own, lens, clip, uncut));
        }
        own.inner = ops(&item.inner, lens, inner);
        own.after = ops(&item.after, lens, inner);
        own.children = item.children.iter().filter_map(|child| self.item(child, lens, inner, uncut)).collect();
        Some(Arc::new(own))
    }
}

fn holds_zoom(item: &Item) -> bool {
    item.children.iter().any(|child| child.zoom.is_some() || holds_zoom(child))
}

fn scaled_mask(mask: &Mask, scale: f32) -> Mask {
    let at = |at: StopAt| match at {
        StopAt::Px(px) => StopAt::Px(px * scale),
        fraction => fraction,
    };
    Mask { stops: mask.stops.iter().map(|&(stop, alpha)| (at(stop), alpha)).collect(), ..mask.clone() }
}

fn ops(ops: &[Op], lens: Lens, clip: PxRect) -> Vec<Op> {
    ops.iter().map(|each| op(each, lens, clip)).collect()
}

fn op(op: &Op, lens: Lens, clip: PxRect) -> Op {
    let mut op = op.clone();
    let scale = lens.scale;
    let place = |r: &mut PxRect| *r = lens.rect(*r);
    let round = |radius: &mut [f32; 4]| *radius = radius.map(|r| r * scale);
    match &mut op {
        Op::Rect { rect, radius, .. } | Op::Gradient { rect, radius, .. } | Op::Blend { rect, radius, .. } => {
            place(rect);
            round(radius);
        }
        Op::Border { rect, radius, width, .. } => {
            place(rect);
            round(radius);
            *width *= scale;
        }
        Op::Rule { rect, .. } | Op::Selection { rect, .. } | Op::Clip(rect) => place(rect),
        Op::Unclip => {}
        Op::Text(text) => {
            (text.x, text.top) = lens.point((text.x, text.top));
            text.ascent *= scale;
            text.width *= scale;
            text.zoom *= scale;
        }
        Op::Image(image) => {
            place(&mut image.rect);
            round(&mut image.radius);
            image.px *= scale;
            image.zoomed = true;
            if image.status == ImageStatus::Ready && image.rect.intersects(clip) {
                let sharp = (scale.ceil() as u32).next_power_of_two().min(SHARPEST_IMAGE) as f32 / scale;
                image.status = crate::image_cache::drawn_status(&image.src, &image.equal_to, (image.rect.w * sharp).round() as u32, (image.rect.h * sharp).round() as u32);
            }
        }
        Op::Surface(surface) => {
            place(&mut surface.rect);
            round(&mut surface.radius);
        }
        Op::Icon(icon) => {
            place(&mut icon.rect);
            icon.zoom *= scale;
        }
        Op::Caret(caret) => {
            place(&mut caret.rect);
            caret.px *= scale;
            caret.ascent *= scale;
        }
        Op::Scrollbar(bar) => {
            place(&mut bar.thumb.0);
            if let Some((track, _)) = &mut bar.track {
                place(track);
            }
            bar.radius = bar.radius.map(|r| r * scale);
        }
        Op::Shader(run) => **run = shader(run, lens, clip),
    }
    op
}

fn shader(run: &ShaderRun, lens: Lens, clip: PxRect) -> ShaderRun {
    let from = run.origin();
    let region = lens.rect(run.region);
    let (x, y) = (region.x.floor(), region.y.floor());
    let region = PxRect { x, y, w: (region.x + region.w).ceil() - x, h: (region.y + region.h).ceil() - y };
    let cells = |cells: &[crate::shader::ShaderCell]| {
        cells
            .iter()
            .map(|cell| {
                let mut cell = *cell;
                let (left, top) = lens.point((from[0] + cell.x, from[1] + cell.y));
                (cell.x, cell.y, cell.w, cell.h) = (left - x, top - y, cell.w * lens.scale, cell.h * lens.scale);
                cell
            })
            .collect()
    };
    ShaderRun { region, cells: cells(&run.cells), breaks: cells(&run.breaks), font: run.font * lens.scale, source: ops(&run.source, lens, clip), ..run.clone() }
}
