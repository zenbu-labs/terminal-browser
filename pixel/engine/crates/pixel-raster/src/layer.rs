use std::collections::HashSet;
use std::sync::Arc;

use pixel_core::fonts::Font;
use pixel_core::scene::{Item, LayerKind, Op, Scroll};
use pixel_core::surfaces::Rect;
use pixel_core::{Axis, Color, PxRect};

use crate::canvas::{Canvas, Overlay, Pixels, ScrollLayer};
use crate::draw::{Skip, paint_scene, paint_subtree};

const MIN_HEIGHT: f32 = 64.0;

pub struct LayerPlan<'a> {
    list: &'a Item,
    scroll: Scroll,
    pub area: Rect,
    pub origin_y: i64,
    drawn: Vec<Drawn<'a>>,
    skip: HashSet<u64>,
    above: Vec<Rect>,
    later: Option<HashSet<u64>>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ReuseKey {
    list: u64,
    later: Option<Vec<u64>>,
    above: Vec<Rect>,
    clear: Color,
}

struct Drawn<'a> {
    item: &'a Item,
    clip: Option<PxRect>,
    rects: Vec<Rect>,
    inside_list: bool,
}

pub struct LayerCanvases {
    content: Canvas,
    overlays: Canvas,
}

impl LayerCanvases {
    pub fn new(width: u32, height: u32) -> Self {
        Self { content: Canvas::new(width, height), overlays: Canvas::new(width, height) }
    }

    pub fn size(&self) -> (u32, u32) {
        (self.content.width, self.content.height)
    }
}

impl LayerPlan<'_> {
    pub(crate) fn drawn_the_same(&self, before: &Item, now: &Item) -> bool {
        self.later.as_ref().is_some_and(|later| same_except(before, now, later))
    }

    pub(crate) fn reuse_key(&self, clear: Color) -> ReuseKey {
        let later = self.later.as_ref().map(|later| {
            let mut later: Vec<u64> = later.iter().copied().collect();
            later.sort_unstable();
            later
        });
        ReuseKey { list: self.list.node, later, above: self.above.clone(), clear }
    }

    pub(crate) fn overlay_rects(&self) -> Vec<Rect> {
        merge(self.drawn.iter().flat_map(|d| d.rects.iter().copied()).collect())
    }
}

struct List<'a> {
    item: &'a Item,
    visible: PxRect,
    scroll: Scroll,
    inside: Vec<u64>,
}

pub fn scroll_layers(root: &Item) -> Vec<LayerPlan<'_>> {
    let mut running = false;
    root.shader_runs(&mut |run| running |= run.running());
    if running {
        return Vec::new();
    }
    let mut lists = Vec::new();
    find_lists(root, Some(root.bounds), &mut Vec::new(), &mut lists);
    let mut biggest_first: Vec<usize> = (0..lists.len()).collect();
    biggest_first.sort_by(|&a, &b| area(lists[b].visible).total_cmp(&area(lists[a].visible)).then(b.cmp(&a)));
    let mut chosen: Vec<(usize, Rect)> = Vec::new();
    for at in biggest_first {
        let list = &lists[at];
        if list.visible.h < MIN_HEIGHT || list.visible.w <= 0.0 {
            continue;
        }
        let nested = chosen.iter().any(|&(other, _)| list.inside.contains(&lists[other].item.node) || lists[other].inside.contains(&list.item.node));
        if nested || hidden_under_solid(root, list.item, list.visible) {
            continue;
        }
        if let Some(area) = inner_pixels(list.visible) {
            chosen.push((at, area));
        }
    }
    chosen.sort_by_key(|&(at, _)| at);
    loop {
        let plans = plans_for(root, &lists, &chosen);
        if plans.iter().any(|plan| plan.drawn.iter().any(|d| crate::effects::has_backdrop(d.item))) {
            return Vec::new();
        }
        let mut narrowed = false;
        for (plan, (_, area)) in plans.iter().zip(&mut chosen) {
            let mut blended = Vec::new();
            for drawn in &plan.drawn {
                blend_rects(drawn.item, drawn.clip, *area, &mut blended);
            }
            if blended.is_empty() {
                continue;
            }
            let Some(between) = rows_between(*area, &blended) else { return Vec::new() };
            *area = between;
            narrowed = true;
        }
        if !narrowed {
            return plans;
        }
    }
}

fn plans_for<'a>(root: &'a Item, lists: &[List<'a>], chosen: &[(usize, Rect)]) -> Vec<LayerPlan<'a>> {
    (0..chosen.len())
        .map(|i| {
            let (at, area) = chosen[i];
            let List { item: list, scroll, .. } = lists[at];
            let later = &chosen[i + 1..];
            let above = later.iter().map(|&(_, a)| a).filter(|a| a.intersects(area)).collect();
            let own_layer_covers = |&(at, layer): &(usize, Rect)| whole(lists[at].visible) && inner_pixels(lists[at].visible).is_some_and(|shown| shown == layer || !shown.intersects(area));
            let later = later.iter().all(own_layer_covers).then(|| later.iter().map(|&(at, _)| lists[at].item.node).collect());
            let mut plan = LayerPlan { list, scroll, area, origin_y: (list.bounds.y - scroll.offset).round() as i64 + scroll.anchored, drawn: Vec::new(), skip: HashSet::new(), above, later };
            let mut after = false;
            collect(root, None, &mut after, &mut plan);
            plan
        })
        .collect()
}

fn blend_rects(item: &Item, clip: Option<PxRect>, area: Rect, out: &mut Vec<Rect>) {
    for op in &item.ops {
        if let Op::Blend { rect, .. } = op {
            let reach = clip.map_or(*rect, |c| rect.intersect(c));
            out.extend(Some(reach).filter(|r| r.w > 0.0 && r.h > 0.0).and_then(|r| outer_pixels(r, area)));
        }
    }
    let inner = child_clip(item, clip);
    for child in &item.children {
        blend_rects(child, inner, area, out);
    }
}

fn rows_between(area: Rect, bands: &[Rect]) -> Option<Rect> {
    let (mut top, mut bottom) = (area.y, area.y + area.h);
    let mut bands = bands.to_vec();
    bands.sort_by_key(|band| band.y);
    for band in &bands {
        if band.y <= top {
            top = top.max(band.y + band.h);
        }
    }
    bands.sort_by_key(|band| std::cmp::Reverse(band.y + band.h));
    for band in &bands {
        if band.y + band.h >= bottom {
            bottom = bottom.min(band.y);
        }
    }
    let clear = bands.iter().all(|band| band.y >= bottom || band.y + band.h <= top);
    (clear && bottom > top && (bottom - top) as f32 >= MIN_HEIGHT).then(|| Rect { y: top, h: bottom - top, ..area })
}

fn whole(r: PxRect) -> bool {
    [r.x, r.y, r.w, r.h].iter().all(|v| v.fract() == 0.0)
}

fn same_except(before: &Item, now: &Item, lists: &HashSet<u64>) -> bool {
    let media = |ops: &[Op]| ops.iter().any(|op| matches!(op, Op::Image(_) | Op::Surface(_)));
    let shown = |item: &Item| item.layer;
    if before.node != now.node || before.bounds != now.bounds || before.clips != now.clips || before.opaque != now.opaque || before.radius != now.radius || before.fills != now.fills || before.mask != now.mask || before.backdrop != now.backdrop {
        return false;
    }
    if now.surface.is_some() || before.surface.is_some() || media(&now.ops) || before.ops != now.ops {
        return false;
    }
    if lists.contains(&now.node) {
        return true;
    }
    shown(before) == shown(now)
        && !media(&now.inner)
        && !media(&now.after)
        && before.inner == now.inner
        && before.after == now.after
        && before.children.len() == now.children.len()
        && before.children.iter().zip(&now.children).all(|(b, n)| same_except(b, n, lists))
}

fn area(r: PxRect) -> f32 {
    r.w * r.h
}

fn find_lists<'a>(item: &'a Item, clip: Option<PxRect>, inside: &mut Vec<u64>, out: &mut Vec<List<'a>>) {
    if item.mask.is_some() {
        return;
    }
    let list = item.scroll().filter(|s| s.list);
    if let Some(scroll) = list {
        out.push(List { item, visible: clip.map_or(item.bounds, |c| item.bounds.intersect(c)), scroll: *scroll, inside: inside.clone() });
        inside.push(item.node);
    }
    let child_clip = child_clip(item, clip);
    for child in &item.children {
        find_lists(child, child_clip, inside, out);
    }
    if list.is_some() {
        inside.pop();
    }
}

fn hidden_under_solid(root: &Item, list: &Item, visible: PxRect) -> bool {
    let mut shown = vec![visible];
    let mut after = false;
    uncover(root, list, None, &mut after, &mut shown);
    shown.iter().all(|r| r.w < 1.0 || r.h < 1.0)
}

fn uncover(item: &Item, list: &Item, clip: Option<PxRect>, after: &mut bool, shown: &mut Vec<PxRect>) {
    if shown.is_empty() {
        return;
    }
    if *after && item.fills.solid {
        let inset = item.radius.iter().copied().fold(0.0, f32::max);
        let b = item.bounds;
        for solid in [PxRect { x: b.x + inset, w: b.w - 2.0 * inset, ..b }, PxRect { y: b.y + inset, h: b.h - 2.0 * inset, ..b }] {
            let solid = clip.map_or(solid, |c| solid.intersect(c));
            if solid.w > 0.0 && solid.h > 0.0 {
                *shown = crate::opaque::without(std::mem::take(shown), solid);
            }
        }
    }
    if item.node == list.node {
        *after = true;
        return;
    }
    let inner = child_clip(item, clip);
    for child in &item.children {
        uncover(child, list, inner, after, shown);
    }
}

fn child_clip(item: &Item, clip: Option<PxRect>) -> Option<PxRect> {
    if item.clips { Some(clip.map_or(item.bounds, |c| c.intersect(item.bounds))) } else { clip }
}

fn collect<'a>(item: &'a Item, clip: Option<PxRect>, after: &mut bool, plan: &mut LayerPlan<'a>) {
    if *after {
        let rects: Vec<Rect> = reach(item, clip).and_then(|r| outer_pixels(r, plan.area)).into_iter().collect();
        if !rects.is_empty() {
            plan.skip.insert(item.node);
            plan.drawn.push(Drawn { item, clip, rects, inside_list: false });
        }
        return;
    }
    let inner = child_clip(item, clip);
    if item.node == plan.list.node {
        stuck(item, inner, &mut Vec::new(), plan);
        *after = true;
        return;
    }
    for child in &item.children {
        collect(child, inner, after, plan);
    }
}

fn stuck<'a>(item: &'a Item, clip: Option<PxRect>, later: &mut Vec<&'a [Arc<Item>]>, plan: &mut LayerPlan<'a>) {
    for (i, child) in item.children.iter().enumerate() {
        later.push(&item.children[i + 1..]);
        if matches!(child.layer, Some(LayerKind::Sticky { stuck: true })) {
            let reach = reach(child, clip);
            let covered = reach.is_some_and(|r| later.iter().flat_map(|items| items.iter()).any(|l| l.extent.intersects(r)));
            let rects: Vec<Rect> = reach.and_then(|r| outer_pixels(r, plan.area)).into_iter().collect();
            if !rects.is_empty() && !covered {
                plan.skip.insert(child.node);
                plan.drawn.push(Drawn { item: child, clip, rects, inside_list: true });
            }
        } else {
            stuck(child, clip, later, plan);
        }
        later.pop();
    }
}

fn reach(item: &Item, clip: Option<PxRect>) -> Option<PxRect> {
    let reach = clip.map_or(item.extent, |c| item.extent.intersect(c));
    (reach.w > 0.0 && reach.h > 0.0).then_some(reach)
}

pub struct Unchanged<'a> {
    pub previous: Option<&'a ScrollLayer>,
    pub damage: &'a [Rect],
    pub overlay_damage: &'a [Rect],
}

impl Unchanged<'_> {
    fn under(&self, rect: Rect) -> Option<Pixels> {
        self.kept(rect).then(|| self.previous?.under.iter().find(|u| u.rect == rect).cloned()).flatten()
    }

    fn overlay(&self, rect: Rect) -> Option<Overlay> {
        (!self.overlay_damage.iter().any(|d| d.intersects(rect))).then(|| self.previous?.overlays.iter().find(|o| o.pixels.rect == rect && !o.above).cloned()).flatten()
    }

    fn kept(&self, rect: Rect) -> bool {
        !self.damage.iter().any(|d| d.intersects(rect))
    }
}

pub fn render_layer(root: &Item, plan: &LayerPlan<'_>, canvases: &mut LayerCanvases, fonts: &[Font], host_surfaces: bool, clear: Color, unchanged: Unchanged<'_>) -> ScrollLayer {
    let area = plan.area;
    let bar = plan.scroll.bar.filter(|b| b.opacity > 0.0);
    let expanded = bar.is_some_and(|b| b.expand > 0.0);
    let mut rects = plan.overlay_rects();
    let thumb = bar.and_then(|b| {
        let x = b.thumb.x.floor();
        let y = b.thumb.y.floor();
        let rect = Rect {
            x: x.max(0.0) as u32,
            y: y.max(0.0) as u32,
            w: ((b.thumb.x + b.thumb.w).ceil() - x).max(0.0) as u32,
            h: ((b.thumb.y + b.thumb.h).ceil() - y).max(0.0) as u32,
        };
        let inside = rect.x >= area.x && rect.y >= area.y && rect.x + rect.w <= area.x + area.w && rect.y + rect.h <= area.y + area.h;
        (!expanded && inside && !rect.is_empty() && !rects.iter().any(|r| r.intersects(rect))).then_some(rect)
    });
    let bar_in_overlays = bar.is_some() && thumb.is_none();
    if bar_in_overlays && let Some(zone) = bar.and_then(|b| outer_pixels(b.zone, area)) {
        rects.push(zone);
        rects = merge(rects);
    }
    let skip = Skip { nodes: &plan.skip, bar_of: plan.list.node };
    let mut under = Vec::new();
    for rect in rects.iter().copied().chain(thumb) {
        if let Some(kept) = unchanged.under(rect) {
            under.push(kept);
            continue;
        }
        let content = &mut canvases.content;
        paint_scene(content, root, fonts, host_surfaces, &[rect], Some(clear), Some(&skip), None);
        under.push(content.raw_copy(rect));
    }
    let mut overlays = Vec::new();
    for rect in &rects {
        if let Some(kept) = unchanged.overlay(*rect) {
            overlays.push(kept);
            continue;
        }
        let canvas = &mut canvases.overlays;
        canvas.fill_rect(rect.x, rect.y, rect.w, rect.h, [0; 4]);
        canvas.push_clip(rect.x as f32, rect.y as f32, rect.w as f32, rect.h as f32);
        let (inside, after): (Vec<&Drawn<'_>>, Vec<&Drawn<'_>>) = plan.drawn.iter().partition(|d| d.inside_list);
        for drawn in inside {
            paint_drawn(drawn, canvas, fonts, host_surfaces);
        }
        if bar_in_overlays {
            for op in &plan.list.after {
                if let Op::Scrollbar(bar) = op {
                    crate::draw::scrollbar(canvas, bar);
                }
            }
        }
        for drawn in after {
            paint_drawn(drawn, canvas, fonts, host_surfaces);
        }
        for above in plan.above.iter().filter_map(|a| overlap(*a, *rect)) {
            canvas.fill_rect(above.x, above.y, above.w, above.h, [0; 4]);
        }
        canvas.pop_clip();
        overlays.push(Overlay { pixels: canvas.straight_copy(*rect), above: false });
    }
    if let Some(rect) = thumb {
        let bar = plan.list.after.iter().find_map(|op| match op {
            Op::Scrollbar(bar) if bar.axis == Axis::Y => Some(bar),
            _ => None,
        });
        let canvas = &mut canvases.overlays;
        canvas.fill_rect(rect.x, rect.y, rect.w, rect.h, [0; 4]);
        canvas.push_clip(rect.x as f32, rect.y as f32, rect.w as f32, rect.h as f32);
        if let Some(bar) = bar {
            let (r, color) = bar.thumb;
            canvas.fill_rounded_rect(r.x, r.y, r.w, r.h, bar.corners(r), color);
        }
        canvas.pop_clip();
        overlays.push(Overlay { pixels: canvas.straight_copy(rect), above: true });
    }
    ScrollLayer { unchanged: false, area, origin_y: plan.origin_y, serial: 0, moved: None, under, overlays }
}

fn paint_drawn(drawn: &Drawn<'_>, canvas: &mut Canvas, fonts: &[Font], host_surfaces: bool) {
    if let Some(clip) = drawn.clip {
        canvas.push_clip(clip.x, clip.y, clip.w, clip.h);
    }
    paint_subtree(canvas, drawn.item, fonts, host_surfaces);
    if drawn.clip.is_some() {
        canvas.pop_clip();
    }
}

fn merge(mut rects: Vec<Rect>) -> Vec<Rect> {
    let mut merged = true;
    while merged {
        merged = false;
        'outer: for i in 0..rects.len() {
            for j in i + 1..rects.len() {
                if touches(rects[i], rects[j]) {
                    let (a, b) = (rects[i], rects[j]);
                    let x = a.x.min(b.x);
                    let y = a.y.min(b.y);
                    let right = (a.x + a.w).max(b.x + b.w);
                    let bottom = (a.y + a.h).max(b.y + b.h);
                    rects[i] = Rect { x, y, w: right - x, h: bottom - y };
                    rects.swap_remove(j);
                    merged = true;
                    break 'outer;
                }
            }
        }
    }
    rects.sort_by_key(|r| (r.y, r.x));
    rects
}

fn overlap(a: Rect, b: Rect) -> Option<Rect> {
    let (x, y) = (a.x.max(b.x), a.y.max(b.y));
    let (right, bottom) = ((a.x + a.w).min(b.x + b.w), (a.y + a.h).min(b.y + b.h));
    (right > x && bottom > y).then(|| Rect { x, y, w: right - x, h: bottom - y })
}

fn touches(a: Rect, b: Rect) -> bool {
    a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
}

fn inner_pixels(r: PxRect) -> Option<Rect> {
    let (x, y) = (r.x.ceil().max(0.0), r.y.ceil().max(0.0));
    let (right, bottom) = ((r.x + r.w).floor(), (r.y + r.h).floor());
    (right > x && bottom > y).then_some(Rect { x: x as u32, y: y as u32, w: (right - x) as u32, h: (bottom - y) as u32 })
}

fn outer_pixels(r: PxRect, area: Rect) -> Option<Rect> {
    let x = r.x.floor().max(area.x as f32);
    let y = r.y.floor().max(area.y as f32);
    let right = (r.x + r.w).ceil().min((area.x + area.w) as f32);
    let bottom = (r.y + r.h).ceil().min((area.y + area.h) as f32);
    (right > x && bottom > y).then_some(Rect { x: x as u32, y: y as u32, w: (right - x) as u32, h: (bottom - y) as u32 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rects_that_do_not_touch_have_no_overlap() {
        let left = Rect { x: 0, y: 0, w: 10, h: 10 };
        let right = Rect { x: 20, y: 30, w: 5, h: 5 };
        assert_eq!(overlap(left, right), None);
        assert_eq!(overlap(right, left), None);
        assert_eq!(overlap(left, Rect { x: 5, y: 5, w: 10, h: 10 }), Some(Rect { x: 5, y: 5, w: 5, h: 5 }));
    }
}
