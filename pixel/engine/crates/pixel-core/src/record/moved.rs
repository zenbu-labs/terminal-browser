use std::collections::HashMap;
use std::sync::Arc;

use super::inside;
use crate::fonts::Font;
use crate::scene::{Item, LayerKind, Op, Shift};
use crate::surfaces::Rect;
use crate::tree::PxRect;

// How many ops ahead to look for a match when text lines scroll into or out of view.
const ALIGN: usize = 8;

pub(super) struct Moved {
    node: u64,
    area: PxRect,
    dy: f32,
    damage: Vec<PxRect>,
    over: Vec<PxRect>,
    overlays: Vec<u64>,
}

pub(super) fn children(fonts: &[Font], view: PxRect, old: &Item, new: &Item, clip: Option<PxRect>, old_clip: Option<PxRect>) -> Option<Moved> {
    if !matches!(new.layer, Some(LayerKind::Scroll(_))) || !new.clips || !old.clips || old.bounds != new.bounds || clip != old_clip {
        return None;
    }
    let area = inside(new, clip)?;
    let previous: HashMap<u64, (usize, &Arc<Item>)> = old.children.iter().enumerate().map(|(i, c)| (c.node, (i, c))).collect();
    let mut votes: Vec<(f32, usize)> = Vec::new();
    for child in &new.children {
        if let Some((_, was)) = previous.get(&child.node)
            && was.bounds.x == child.bounds.x
        {
            let dy = child.bounds.y - was.bounds.y;
            match votes.iter_mut().find(|v| v.0 == dy) {
                Some(vote) => vote.1 += 1,
                None => votes.push((dy, 1)),
            }
        }
    }
    let dy = votes.into_iter().max_by_key(|v| v.1)?.0;
    if dy == 0.0 || dy.fract() != 0.0 || dy.abs() >= area.h {
        return None;
    }
    let mut diff = Diff { fonts, dy, view, area, damage: Vec::new(), over: Vec::new(), overlays: Vec::new(), overlay: false };
    diff.children(old, new, Some(area), &mut Vec::new());
    Some(Moved { node: new.node, area, dy, damage: diff.damage, over: diff.over, overlays: diff.overlays })
}

impl Moved {
    // Copying a pixel costs about a third of painting one, measured while scrolling a long transcript.
    pub(super) fn cheaper_than(&self, plain: &[PxRect]) -> bool {
        let area = |r: &PxRect| f64::from(r.w) * f64::from(r.h);
        let whole = area(&self.area);
        let plain = plain.iter().map(area).sum::<f64>().min(whole);
        let moved = self.damage.iter().chain(&self.over).map(area).sum::<f64>() + f64::from(self.dy.abs() * self.area.w) + whole / 3.0;
        moved < plain
    }
}

struct Diff<'a> {
    fonts: &'a [Font],
    dy: f32,
    view: PxRect,
    area: PxRect,
    damage: Vec<PxRect>,
    over: Vec<PxRect>,
    overlays: Vec<u64>,
    overlay: bool,
}

impl Diff<'_> {
    fn new_rect(&mut self, rect: PxRect, clip: Option<PxRect>) {
        let rect = clip.map_or(rect, |c| rect.intersect(c));
        if !rect.is_empty() {
            if self.overlay { self.over.push(rect) } else { self.damage.push(rect) }
        }
    }

    fn old_rect(&mut self, rect: PxRect, clip: Option<PxRect>) {
        self.new_rect(rect.offset(0.0, self.dy), clip);
    }

    fn children<'n>(&mut self, old: &Item, new: &'n Item, clip: Option<PxRect>, later: &mut Vec<&'n [Arc<Item>]>) {
        let previous: HashMap<u64, (usize, &Arc<Item>)> = old.children.iter().enumerate().map(|(i, c)| (c.node, (i, c))).collect();
        let mut latest = 0;
        let mut kept = std::collections::HashSet::new();
        for (i, child) in new.children.iter().enumerate() {
            later.push(&new.children[i + 1..]);
            let stuck = !self.overlay && matches!(child.layer, Some(LayerKind::Sticky { stuck: true })) && reaches(child, clip, self.area) && !covered(child, clip, later);
            if stuck {
                self.overlays.push(child.node);
                self.overlay = true;
            }
            match previous.get(&child.node) {
                Some(&(index, was)) => {
                    if index < latest {
                        self.old_rect(was.extent, clip);
                        self.new_rect(child.extent, clip);
                    } else {
                        self.item(was, child, clip, later);
                    }
                    latest = latest.max(index);
                    kept.insert(child.node);
                }
                None => self.new_rect(child.extent, clip),
            }
            if stuck {
                self.overlay = false;
            }
            later.pop();
        }
        for gone in old.children.iter().filter(|c| !kept.contains(&c.node)) {
            self.old_rect(gone.extent, clip);
        }
    }

    fn item<'n>(&mut self, old: &Item, new: &'n Item, clip: Option<PxRect>, later: &mut Vec<&'n [Arc<Item>]>) {
        if !self.same_item(old, new) {
            self.old_rect(old.extent, clip);
            self.new_rect(new.extent, clip);
            return;
        }
        let inner = inside(new, clip);
        self.ops(&old.ops, &new.ops, clip);
        self.ops(&old.inner, &new.inner, inner);
        self.children(old, new, inner, later);
        self.ops(&old.after, &new.after, inner);
    }

    fn same_item(&self, a: &Item, b: &Item) -> bool {
        let dy = self.dy;
        let layer = match (&a.layer, &b.layer) {
            (Some(LayerKind::Scroll(x)), Some(LayerKind::Scroll(y))) => {
                let bars = match (x.bar, y.bar) {
                    (Some(p), Some(q)) => {
                        p.zone.offset(0.0, dy) == q.zone && p.thumb.offset(0.0, dy) == q.thumb && (p.opacity, p.expand, p.thumb_color, p.thumb_hover_color) == (q.opacity, q.expand, q.thumb_color, q.thumb_hover_color)
                    }
                    (None, None) => true,
                    _ => false,
                };
                bars && (x.offset, x.extent, x.anchored, x.list) == (y.offset, y.extent, y.anchored, y.list)
            }
            (Some(LayerKind::Surface), _) | (_, Some(LayerKind::Surface)) => false,
            (x, y) => x == y,
        };
        layer
            && a.node == b.node
            && a.bounds.offset(0.0, dy) == b.bounds
            && (a.clips, a.opaque, a.radius, a.fills) == (b.clips, b.opaque, b.radius, b.fills)
            && a.surface.is_none()
            && b.surface.is_none()
    }

    fn same_op(&self, a: &Op, b: &Op) -> bool {
        !matches!(a, Op::Surface(_)) && moved_op(a, self.dy) == *b
    }

    fn ops(&mut self, old: &[Op], new: &[Op], clip: Option<PxRect>) {
        let (mut i, mut j) = (0, 0);
        while i < old.len() && j < new.len() {
            if self.same_op(&old[i], &new[j]) {
                self.steady(&new[j], clip);
                i += 1;
                j += 1;
                continue;
            }
            if let Some((skip_old, skip_new)) = self.align(&old[i..], &new[j..]) {
                for op in &old[i..i + skip_old] {
                    self.old_rect(op.reach().unwrap_or_default(), clip);
                }
                for op in &new[j..j + skip_new] {
                    self.new_rect(op.reach().unwrap_or_default(), clip);
                }
                i += skip_old;
                j += skip_new;
                continue;
            }
            match (&old[i], &new[j]) {
                (Op::Text(_), Op::Text(b)) => {
                    let Op::Text(a) = moved_op(&old[i], self.dy) else { unreachable!() };
                    let rect = super::text_change(self.fonts, &a, b);
                    self.new_rect(rect, clip);
                }
                (a, b) => {
                    self.old_rect(a.reach().unwrap_or_default(), clip);
                    self.new_rect(b.reach().unwrap_or_default(), clip);
                }
            }
            i += 1;
            j += 1;
        }
        for op in &old[i..] {
            self.old_rect(op.reach().unwrap_or_default(), clip);
        }
        for op in &new[j..] {
            self.new_rect(op.reach().unwrap_or_default(), clip);
        }
    }

    fn align(&self, old: &[Op], new: &[Op]) -> Option<(usize, usize)> {
        for k in 1..=ALIGN {
            if k < old.len() && self.same_op(&old[k], &new[0]) {
                return Some((k, 0));
            }
            if k < new.len() && self.same_op(&old[0], &new[k]) {
                return Some((0, k));
            }
        }
        None
    }

    // An op crossing the canvas edge is clamped there, so its moved pixels may not match drawing it in place.
    fn steady(&mut self, op: &Op, clip: Option<PxRect>) {
        let Some(reach) = op.reach().filter(|_| !invisible(op)) else { return };
        let (top, bottom) = (self.view.y, self.view.y + self.view.h);
        let crosses = |r: PxRect| r.y < top || r.y + r.h > bottom;
        if crosses(reach) || crosses(reach.offset(0.0, -self.dy)) {
            self.new_rect(reach, clip);
        }
    }
}

fn invisible(op: &Op) -> bool {
    match op {
        Op::Rect { color, .. } | Op::Rule { color, .. } | Op::Selection { color, .. } | Op::Border { color, .. } => color[3] == 0,
        _ => false,
    }
}

fn moved_op(op: &Op, dy: f32) -> Op {
    let mut op = op.clone();
    let shift = |r: &mut PxRect| r.y += dy;
    match &mut op {
        Op::Rect { rect, .. } | Op::Gradient { rect, .. } | Op::Border { rect, .. } | Op::Rule { rect, .. } | Op::Selection { rect, .. } => shift(rect),
        Op::Text(text) => text.top += dy,
        Op::Image(image) => shift(&mut image.rect),
        Op::Surface(surface) => shift(&mut surface.rect),
        Op::Icon(icon) => shift(&mut icon.rect),
        Op::Caret(caret) => shift(&mut caret.rect),
        Op::Scrollbar(bar) => {
            shift(&mut bar.thumb.0);
            if let Some((track, _)) = &mut bar.track {
                shift(track);
            }
        }
        Op::Clip(rect) => shift(rect),
        Op::Unclip => {}
    }
    op
}

pub(super) fn finish(moved: Moved, root: &Item, other: Vec<PxRect>, view: PxRect) -> (Vec<PxRect>, Option<Shift>) {
    let Moved { node, area, dy, damage, over, mut overlays } = moved;
    let fallback = |mut other: Vec<PxRect>| {
        other.push(area);
        (other, None)
    };
    let x = area.x.ceil().max(view.x);
    let y = area.y.ceil().max(view.y);
    let right = (area.x + area.w).floor().min(view.x + view.w);
    let bottom = (area.y + area.h).floor().min(view.y + view.h);
    if right <= x || bottom - y <= dy.abs() {
        return fallback(other);
    }
    let inner = PxRect { x, y, w: right - x, h: bottom - y };
    let mut out = damage;
    let moved = |r: PxRect| r.intersect(inner).offset(0.0, dy).intersect(inner);
    for rect in other {
        let copy = moved(rect);
        if !copy.is_empty() {
            out.push(copy);
        }
        out.push(rect);
    }
    let rect = Rect { x: inner.x as u32, y: inner.y as u32, w: inner.w as u32, h: inner.h as u32 };
    let mut after = Vec::new();
    drawn_after(root, node, None, rect, &mut false, &mut after);
    let mut fixed = Fixed { list: node, area: inner, dy, out, over, after: &after, overlay: false };
    fixed.item(root, None);
    let (mut out, over) = (fixed.out, fixed.over);
    overlays.extend(after);
    overlays.sort_unstable();
    out.push(if dy < 0.0 { PxRect { y: inner.y + inner.h + dy, h: -dy, ..inner } } else { PxRect { h: dy, ..inner } });
    let fringe = [
        PxRect { h: inner.y - area.y, ..area },
        PxRect { y: inner.y + inner.h, h: area.y + area.h - inner.y - inner.h, ..area },
        PxRect { w: inner.x - area.x, ..area },
        PxRect { x: inner.x + inner.w, w: area.x + area.w - inner.x - inner.w, ..area },
    ];
    out.extend(fringe.into_iter().filter(|r| !r.is_empty()));
    let over = over.into_iter().map(|r| Rect::covering(r.outset(1.0))).collect();
    (out, Some(Shift { rect, dy: dy as i32, list: node, overlays, over }))
}

// Must pick the same items a scroll layer shows as overlays (`collect` in pixel-raster's layer.rs).
fn drawn_after(item: &Item, list: u64, clip: Option<PxRect>, area: Rect, after: &mut bool, out: &mut Vec<u64>) {
    if *after {
        if reaches(item, clip, area_px(area)) {
            out.push(item.node);
        }
        return;
    }
    let inner = inside(item, clip);
    if item.node == list {
        *after = true;
        return;
    }
    for child in &item.children {
        drawn_after(child, list, inner, area, after, out);
    }
}

fn area_px(area: Rect) -> PxRect {
    PxRect { x: area.x as f32, y: area.y as f32, w: area.w as f32, h: area.h as f32 }
}

// A covered sticky can't be shown as an overlay above the content.
fn covered(item: &Item, clip: Option<PxRect>, later: &[&[Arc<Item>]]) -> bool {
    let reach = clip.map_or(item.extent, |c| item.extent.intersect(c));
    later.iter().flat_map(|items| items.iter()).any(|l| l.extent.intersects(reach))
}

fn reaches(item: &Item, clip: Option<PxRect>, area: PxRect) -> bool {
    let reach = clip.map_or(item.extent, |c| item.extent.intersect(c));
    if reach.w <= 0.0 || reach.h <= 0.0 {
        return false;
    }
    let (x, y) = (reach.x.floor().max(area.x.ceil()), reach.y.floor().max(area.y.ceil()));
    let (right, bottom) = ((reach.x + reach.w).ceil().min((area.x + area.w).floor()), (reach.y + reach.h).ceil().min((area.y + area.h).floor()));
    right > x && bottom > y
}

struct Fixed<'a> {
    list: u64,
    area: PxRect,
    dy: f32,
    out: Vec<PxRect>,
    over: Vec<PxRect>,
    after: &'a [u64],
    overlay: bool,
}

impl Fixed<'_> {
    fn item(&mut self, item: &Item, clip: Option<PxRect>) {
        if !item.extent.intersects(self.area) {
            return;
        }
        let enters = !self.overlay && self.after.contains(&item.node);
        if enters {
            self.overlay = true;
        }
        self.walk(item, clip);
        if enters {
            self.overlay = false;
        }
    }

    fn walk(&mut self, item: &Item, clip: Option<PxRect>) {
        self.ops(&item.ops, clip);
        let inner = inside(item, clip);
        self.ops(&item.inner, inner);
        if item.node != self.list {
            for child in &item.children {
                self.item(child, inner);
            }
        }
        self.ops(&item.after, inner);
    }

    fn ops(&mut self, ops: &[Op], clip: Option<PxRect>) {
        let mut clipped = 0;
        for op in ops {
            match op {
                Op::Clip(_) => clipped += 1,
                Op::Unclip => clipped -= 1,
                _ => {}
            }
            let Some(reach) = op.reach().filter(|_| !invisible(op)) else { continue };
            let parts = if clipped == 0 && clip.is_none_or(|c| contains(c, self.area)) { varying(op, reach, self.dy) } else { vec![reach] };
            for part in parts {
                let part = part.intersect(self.area);
                if part.is_empty() {
                    continue;
                }
                let out = if self.overlay { &mut self.over } else { &mut self.out };
                out.push(part);
                let copy = part.offset(0.0, self.dy).intersect(self.area);
                if !copy.is_empty() {
                    out.push(copy);
                }
            }
        }
    }
}

fn contains(outer: PxRect, inner: PxRect) -> bool {
    outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h
}

// A flat fill or border looks the same in every row except near its top and bottom edges. Rows within
// `dy` of an edge get pixels moved in from beyond it, so the edge bands grow by the move.
fn varying(op: &Op, reach: PxRect, dy: f32) -> Vec<PxRect> {
    let bands = |rect: PxRect, edge: f32| {
        let outer = rect.outset(2.0);
        let band = (edge + 4.0 + dy.abs()).min(outer.h);
        vec![PxRect { h: band, ..outer }, PxRect { y: outer.y + outer.h - band, h: band, ..outer }]
    };
    let largest = |radius: &[f32; 4]| radius.iter().fold(0.0f32, |a, &b| a.max(b));
    match op {
        Op::Rect { rect, radius, .. } => bands(*rect, largest(radius)),
        Op::Rule { rect, .. } | Op::Selection { rect, .. } => bands(*rect, 0.0),
        Op::Border { rect, radius, width, .. } => bands(rect.outset(*width), largest(radius) + width * 2.0),
        _ => vec![reach],
    }
}
