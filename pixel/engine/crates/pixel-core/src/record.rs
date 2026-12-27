use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::ops::Range;
use std::sync::Arc;

mod moved;

use crate::fonts::Font;
use crate::scene::{BarState, Caret, Fills, Icon, Image, Item, LayerKind, Op, Scene, Scroll, Scrollbar, ShaderRun, Shift, Surface, Text, TextStyle};
use crate::scroll::Axis;
use crate::style::{BlendMode, Color, Layout, Paint, Position};
use crate::text_input::{Mark, caret_char, caret_point, caret_width};
use crate::shader::{ShaderCell, ShaderClock, ShaderProps, ShaderSource, SpanShader};
use crate::text_metrics::{advance_at, measure_marked, measure_text, measure_within};
use crate::tree::{NodeId, PaintedSelection, PxRect, SlotKind, TextSpan, Tree};
use crate::wrap::wrap_lines;

type Blocks = Vec<(NodeId, Vec<PxRect>, Color)>;

struct Recorder<'a> {
    tree: &'a Tree,
    fonts: &'a [Font],
    hovered: &'a [NodeId],
    blocks: &'a Blocks,
    redo: Option<HashSet<NodeId>>,
    damage: Vec<PxRect>,
    view: PxRect,
    moved: Option<moved::Moved>,
    root_stacks: Option<NodeId>,
}

pub struct Recorded {
    pub scene: Scene,
    pub damage: Option<Vec<PxRect>>,
    pub shift: Option<Shift>,
}

pub fn record_scene(tree: &Tree, fonts: &[Font]) -> Scene {
    assert!(!fonts.is_empty());
    crate::profiler::span("tree.scene", || {
        let blocks = tree.doc_selection_blocks(fonts);
        let mut recorder = Recorder { tree, fonts, hovered: tree.hovered(), blocks: &blocks, redo: None, damage: Vec::new(), view: PxRect::ZERO, moved: None, root_stacks: None };
        Scene { root: recorder.item(tree.root(), None, None, None, None).unwrap_or_default() }
    })
}

pub fn record_node(tree: &Tree, fonts: &[Font], id: NodeId) -> Option<Arc<Item>> {
    assert!(!fonts.is_empty());
    let blocks = Blocks::new();
    let mut recorder = Recorder { tree, fonts, hovered: &[], blocks: &blocks, redo: None, damage: Vec::new(), view: PxRect::ZERO, moved: None, root_stacks: Some(id) };
    recorder.item(id, None, None, None, None)
}

pub fn record_changes(tree: &mut Tree, fonts: &[Font], previous: &Scene, whole: bool) -> Recorded {
    assert!(!fonts.is_empty());
    let repaint = tree.take_repaint();
    let ranges = tree.doc_selection_ranges();
    let blocks = tree.doc_selection_blocks(fonts);
    let painted = std::mem::replace(&mut tree.painted_selection, PaintedSelection { ranges, blocks });
    let tree = &*tree;
    if whole || repaint.all {
        return Recorded { scene: record_scene(tree, fonts), damage: None, shift: None };
    }
    crate::profiler::span("tree.scene", || {
        let mut dirty = repaint.nodes;
        let now = &tree.painted_selection;
        let before: HashMap<NodeId, &Range<usize>> = painted.ranges.iter().map(|(id, range)| (*id, range)).collect();
        let after: HashMap<NodeId, &Range<usize>> = now.ranges.iter().map(|(id, range)| (*id, range)).collect();
        for id in before.keys().chain(after.keys()) {
            if before.get(id) != after.get(id) {
                dirty.insert(*id);
            }
        }
        for block in now.blocks.iter().chain(&painted.blocks) {
            if !now.blocks.contains(block) || !painted.blocks.contains(block) {
                subtree(tree, block.0, &mut dirty);
            }
        }
        crate::profiler::count("scene.dirty", || dirty.len() as u64);
        let mut recorder = Recorder {
            tree,
            fonts,
            hovered: tree.hovered(),
            blocks: &now.blocks,
            redo: Some(with_ancestors(tree, dirty)),
            damage: Vec::new(),
            view: tree.get(tree.root()).map_or(PxRect::ZERO, |n| n.abs),
            moved: None,
            root_stacks: None,
        };
        let root = recorder.item(tree.root(), None, Some(&previous.root), None, None).unwrap_or_default();
        let (damage, shift) = match recorder.moved.take() {
            Some(moved) => moved::finish(moved, &root, recorder.damage, recorder.view),
            None => (recorder.damage, None),
        };
        Recorded { scene: Scene { root }, damage: Some(damage), shift }
    })
}

fn subtree(tree: &Tree, id: NodeId, out: &mut HashSet<NodeId>) {
    out.insert(id);
    for &child in tree.children(id) {
        subtree(tree, child, out);
    }
}

fn with_ancestors(tree: &Tree, dirty: HashSet<NodeId>) -> HashSet<NodeId> {
    let mut out = HashSet::with_capacity(dirty.len() * 4);
    for id in dirty {
        let mut current = Some(id);
        while let Some(at) = current {
            if !out.insert(at) {
                break;
            }
            current = tree.parent(at);
        }
    }
    out
}

fn rect_of(x: f32, y: f32, w: f32, h: f32) -> PxRect {
    PxRect { x, y, w, h }
}

fn bands(out: &mut Vec<Op>, bands: &[PxRect], clip: PxRect, color: Color) {
    for band in bands {
        let band = band.intersect(clip);
        if band.w > 0.0 && band.h > 0.0 {
            out.push(Op::Selection { rect: band, color });
        }
    }
}

fn reach(ops: &[Op]) -> PxRect {
    ops.iter().filter_map(Op::reach).fold(PxRect::ZERO, PxRect::union)
}

fn inside(item: &Item, clip: Option<PxRect>) -> Option<PxRect> {
    if item.clips { Some(clip.map_or(item.bounds, |c| c.intersect(item.bounds))) } else { clip }
}

fn own_reach(item: &Item) -> PxRect {
    let inner = reach(&item.inner).union(reach(&item.after));
    reach(&item.ops).union(if item.clips { inner.intersect(item.bounds) } else { inner })
}

fn extent(item: &Item) -> PxRect {
    let inner = item.children.iter().map(|c| c.extent).fold(reach(&item.inner).union(reach(&item.after)), PxRect::union);
    let inner = if item.zoom.is_some() { item.bounds } else { inner };
    let own = reach(&item.ops).union(if item.clips { inner.intersect(item.bounds) } else { inner });
    if item.backdrop.is_empty() { own } else { own.union(item.bounds) }
}

fn text_change(fonts: &[Font], a: &Text, b: &Text) -> PxRect {
    let same_run = (a.x, a.top, a.px, a.ascent, a.font, a.face, a.color, a.style) == (b.x, b.top, b.px, b.ascent, b.font, b.face, b.color, b.style);
    if !same_run || !a.marks.is_empty() || !b.marks.is_empty() || a.style != TextStyle::Run {
        return a.reach().union(b.reach());
    }
    let common = a.text.char_indices().zip(b.text.chars()).take_while(|((_, x), y)| x == y).last().map_or(0, |((i, c), _)| i + c.len_utf8());
    let font = &fonts[a.face.min(fonts.len() - 1)];
    let from = a.x + measure_text(font, &a.text[..common], a.px) - a.px * 0.5;
    let to = (a.x + a.width).max(b.x + b.width) + a.px;
    PxRect { x: from, y: a.top - a.px * 0.5, w: to - from, h: a.ascent + a.px * 1.5 }
}

impl Recorder<'_> {
    fn damage(&mut self, rect: PxRect, clip: Option<PxRect>) {
        let rect = clip.map_or(rect, |c| rect.intersect(c));
        if !rect.is_empty() {
            self.damage.push(rect);
        }
    }

    fn item(&mut self, id: NodeId, enclosing: Option<usize>, old: Option<&Arc<Item>>, clip: Option<PxRect>, old_clip: Option<PxRect>) -> Option<Arc<Item>> {
        if let (Some(old), Some(redo)) = (old, &self.redo)
            && !redo.contains(&id)
        {
            return Some(old.clone());
        }
        let (mut item, enclosing) = self.own(id, enclosing)?;
        let child_clip = inside(&item, clip);
        let old_child_clip = old.map_or(old_clip, |old| inside(old, old_clip));
        let previous: HashMap<u64, (usize, &Arc<Item>)> =
            old.map(|old| old.children.iter().enumerate().map(|(i, c)| (c.node, (i, c))).collect()).unwrap_or_default();
        let mut kept = HashSet::new();
        let mut latest = 0;
        let mark = self.damage.len();
        let tree = self.tree;
        for child in tree.recorded_children(id, self.root_stacks == Some(id)) {
            if tree.get(child).is_some_and(|n| {
                n.offscreen || (n.slot.is_some() && !n.slot_visible) || (n.mark.is_some() && !n.mark_visible)
            }) {
                continue;
            }
            let before = previous.get(&child.to_bits()).copied();
            let Some(recorded) = self.item(child, enclosing, before.map(|(_, c)| c), child_clip, old_child_clip) else {
                continue;
            };
            match before {
                Some((index, was)) => {
                    if index < latest {
                        self.damage(was.extent, old_child_clip);
                        self.damage(recorded.extent, child_clip);
                    }
                    latest = latest.max(index);
                    kept.insert(recorded.node);
                }
                None if old.is_some() => self.damage(recorded.extent, child_clip),
                None => {}
            }
            item.children.push(recorded);
        }
        carry_marks(tree, id, &mut item);
        for axis in Axis::BOTH {
            if let Some(bar) = scrollbar(tree, id, axis) {
                item.after.push(Op::Scrollbar(bar));
            }
        }
        item.extent = extent(&item);
        if let Some(old) = old {
            let moved = if self.moved.is_none() { moved::children(self.fonts, self.view, old, &item, clip, old_clip) } else { None };
            if let Some(moved) = moved.filter(|m| m.cheaper_than(&self.damage[mark..])) {
                self.damage.truncate(mark);
                self.moved = Some(moved);
            } else {
                for gone in old.children.iter().filter(|c| !kept.contains(&c.node)) {
                    self.damage(gone.extent, old_child_clip);
                }
            }
            self.compare(old, &item, clip, old_clip);
        }
        Some(Arc::new(item))
    }

    fn compare(&mut self, old: &Item, new: &Item, clip: Option<PxRect>, old_clip: Option<PxRect>) {
        if old.clips != new.clips || clip != old_clip || (new.clips && old.bounds != new.bounds) {
            self.damage(own_reach(old), old_clip);
            self.damage(own_reach(new), clip);
            if old.clips {
                self.damage(old.bounds, old_clip);
            }
            if new.clips {
                self.damage(new.bounds, clip);
            }
            return;
        }
        if old.shader != new.shader {
            self.damage(old.extent.union(old.bounds), old_clip);
            self.damage(new.extent.union(new.bounds), clip);
        }
        if old.mask != new.mask || old.backdrop != new.backdrop {
            self.damage(old.extent, old_clip);
            self.damage(new.extent, clip);
            return;
        }
        let inner = inside(new, clip);
        self.compare_ops(&old.ops, &new.ops, clip);
        self.compare_ops(&old.inner, &new.inner, inner);
        self.compare_ops(&old.after, &new.after, inner);
    }

    fn compare_ops(&mut self, old: &[Op], new: &[Op], clip: Option<PxRect>) {
        let clipping = |op: &&Op| matches!(op, Op::Clip(_) | Op::Unclip);
        if old.iter().filter(clipping).ne(new.iter().filter(clipping)) {
            for op in old.iter().chain(new) {
                self.damage(op.reach().unwrap_or_default(), clip);
            }
            return;
        }
        let start = old.iter().zip(new).take_while(|(a, b)| a == b).count();
        let end = old[start..].iter().rev().zip(new[start..].iter().rev()).take_while(|(a, b)| a == b).count();
        let (old, new) = (&old[start..old.len() - end], &new[start..new.len() - end]);
        if old.len() == new.len() {
            for (a, b) in old.iter().zip(new).filter(|(a, b)| a != b) {
                match (a, b) {
                    (Op::Text(a), Op::Text(b)) => {
                        let rect = text_change(self.fonts, a, b);
                        self.damage(rect, clip);
                    }
                    _ => {
                        self.damage(a.reach().unwrap_or_default(), clip);
                        self.damage(b.reach().unwrap_or_default(), clip);
                    }
                }
            }
            return;
        }
        for op in old.iter().chain(new) {
            self.damage(op.reach().unwrap_or_default(), clip);
        }
    }

    fn own(&self, id: NodeId, enclosing: Option<usize>) -> Option<(Item, Option<usize>)> {
        let tree = self.tree;
        let node = tree.get(id)?;
        if node.hidden {
            return None;
        }
        let rect = node.abs;
        let visible = node.visible;
        let hovered = self.hovered.contains(&id);
        let mut item = Item {
            node: id.to_bits(),
            bounds: rect,
            clips: node.clips(tree.cells()),
            zoom: node.zoomed(),
            opaque: node.style.opaque,
            radius: node.style.corner_radius,
            fills: fills(tree, id),
            surface: node.surface,
            mask: node.style.mask.clone(),
            backdrop: node.style.backdrop_filter.clone(),
            layer: layer(tree, id),
            ..Item::default()
        };
        if item.mask.is_some() {
            item.opaque = false;
            item.fills.solid = false;
        }
        if let Some(shape) = &node.shape {
            if node.visible.w > 0.0 && node.visible.h > 0.0 {
                item.ops.push(Op::Icon(Icon { rect, path: shape.clone(), glyph: shape.glyph.clone(), zoom: 1.0 }));
            }
            return Some((item, enclosing));
        }

        let background = match (hovered, node.style.hover_background) {
            (true, Some(bg)) => Some(Paint::Solid(bg)),
            _ => node.style.background.clone(),
        };
        let radius = node.style.corner_radius;
        let blend = node.style.background_blend;
        match (&background, thin(tree, id)) {
            (Some(paint), _) if blend != BlendMode::SourceOver => item.ops.push(Op::Blend { rect, radius, paint: paint.clone(), mode: blend }),
            (Some(Paint::Solid(bg)), Some(line)) => item.ops.push(Op::Rule { rect: line, color: *bg }),
            (Some(Paint::Solid(bg)), None) => item.ops.push(Op::Rect { rect, radius, color: *bg }),
            (Some(Paint::Gradient(gradient)), _) => item.ops.push(Op::Gradient { rect, radius, gradient: gradient.clone() }),
            (None, _) => {}
        }
        if let Some(border) = node.style.border {
            match border.uniform() {
                Some(side) => item.ops.push(Op::Border { rect, radius, width: side.width, color: side.color }),
                None => {
                    if let Some(s) = border.top {
                        item.ops.push(Op::Rule { rect: rect_of(rect.x, rect.y, rect.w, s.width), color: s.color });
                    }
                    if let Some(s) = border.bottom {
                        item.ops.push(Op::Rule { rect: rect_of(rect.x, rect.y + rect.h - s.width, rect.w, s.width), color: s.color });
                    }
                    if let Some(s) = border.left {
                        item.ops.push(Op::Rule { rect: rect_of(rect.x, rect.y, s.width, rect.h), color: s.color });
                    }
                    if let Some(s) = border.right {
                        item.ops.push(Op::Rule { rect: rect_of(rect.x + rect.w - s.width, rect.y, s.width, rect.h), color: s.color });
                    }
                }
            }
        }
        if let Some(surface) = node.surface {
            let empty = node.children.is_empty() && crate::surfaces::with(surface, |_| ()).is_none();
            item.ops.push(Op::Surface(Surface { rect, radius, surface, empty }));
        }
        let animating = node.surface.is_some_and(|surface| crate::surfaces::with(surface, |_| ()).is_some());
        if let Some(image) = node.image.as_ref().filter(|_| !animating) {
            let broken_icon = !node.children.iter().any(|&child| tree.get(child).is_some_and(|n| n.slot == Some(SlotKind::Error)));
            item.ops.push(Op::Image(Image {
                rect,
                radius,
                src: image.src.clone(),
                equal_to: image.equal_to.clone(),
                status: if visible.w > 0.0 && visible.h > 0.0 {
                    crate::image_cache::drawn_status(&image.src, &image.equal_to, rect.w.round() as u32, rect.h.round() as u32)
                } else {
                    crate::image_cache::status(&image.src, &image.equal_to)
                },
                revision: crate::image_cache::revision(&image.src, &image.equal_to),
                broken_icon,
                px: node.resolved.px,
                color: node.resolved.color,
                glyph: image.glyph.clone(),
                zoomed: false,
            }));
        }
        if let Some(index) = enclosing
            && (background.is_some() || node.style.border.is_some())
        {
            let (_, outer, color) = &self.blocks[index];
            bands(&mut item.ops, outer, visible, *color);
        }

        let block = self.blocks.iter().position(|(container, _, _)| *container == id);
        if let Some(index) = block {
            let (_, own, color) = &self.blocks[index];
            bands(&mut item.inner, own, visible, *color);
        }
        let enclosing = block.or(enclosing);
        self.text(id, hovered, enclosing.is_some(), &mut item.inner);
        if let Some(shader) = &node.shader {
            let (x0, y0) = (rect.x.floor(), rect.y.floor());
            let region = rect_of(x0, y0, (rect.x + rect.w).ceil() - x0, (rect.y + rect.h).ceil() - y0);
            item.shader = Some(Box::new(shader_run(id, &node.clocks, shader, region, Vec::new(), node.resolved.px, Vec::new())));
        }

        Some((item, enclosing))
    }

    fn text(&self, id: NodeId, hovered: bool, in_block: bool, out: &mut Vec<Op>) {
        let tree = self.tree;
        let fonts = self.fonts;
        let Some(node) = tree.get(id) else { return };
        let Some(text) = &node.text else { return };
        let rect = node.abs;
        let visible = node.visible;
        let clips_children = node.clips(tree.cells());
        let px = node.resolved.px;
        let font_index = node.resolved.font.min(fonts.len() - 1);
        let font = &fonts[font_index];
        let Some(line_metrics) = font.horizontal_line_metrics(px) else { return };
        let color = match (hovered, node.style.hover_color) {
            (true, Some(c)) => c,
            _ => node.resolved.color,
        };
        let padding = tree
            .taffy
            .layout(node.taffy)
            .map(|l| (l.padding.left + l.border.left, l.padding.top + l.border.top, l.padding.right + l.border.right, l.padding.bottom + l.border.bottom))
            .unwrap_or((0.0, 0.0, 0.0, 0.0));
        let scroll_x = node.input.as_ref().map_or(0.0, |state| state.input.scroll_x());
        let clips_text = node.input.is_some() && !node.style.wrap && !clips_children;
        if clips_text {
            out.push(Op::Clip(rect));
        }
        let base_x = rect.x + padding.0;
        let origin = (base_x - scroll_x, rect.y + padding.1 + node.text_offset_y);
        let wrap = tree.drawn_wrap_width(id);
        let marks = node.marks();
        let lines = wrap_lines(text, font, px, wrap, marks);
        let line_h = line_metrics.new_line_size;
        let ascent = line_metrics.ascent;
        let focused = tree.focus() == Some(id) && !tree.inert(id);
        let caret_line = node.input.as_ref().and_then(|state| {
            (state.gutter.is_some() || state.active_line.is_some()).then(|| {
                let cursor = state.input.cursor();
                crate::selection::line_start(text, cursor)..crate::selection::line_end(text, cursor)
            })
        });
        let shown = |i: usize| {
            let top = origin.1 + line_h * i as f32;
            !(top + 2.0 * line_h < visible.y || top - line_h > visible.y + visible.h)
        };
        if let Some(state) = &node.input
            && let (Some(active), Some(logical)) = (state.active_line, &caret_line)
            && focused
            && state.input.selection().is_none()
        {
            for (i, line) in lines.iter().enumerate() {
                if line.start > logical.end {
                    break;
                }
                if line.start < logical.start {
                    continue;
                }
                let top = origin.1 + line_h * i as f32;
                if top + line_h < visible.y || top > visible.y + visible.h {
                    continue;
                }
                out.push(Op::Rect { rect: rect_of(rect.x, top, rect.w, line_h), radius: [0.0; 4], color: active });
            }
        }
        if node.spans.iter().any(|s| s.background.is_some()) {
            for (i, line) in lines.iter().enumerate() {
                let top = origin.1 + line_h * i as f32;
                if top + 2.0 * line_h < visible.y {
                    continue;
                }
                if top - line_h > visible.y + visible.h {
                    break;
                }
                for span in &node.spans {
                    let Some(bg) = span.background else { continue };
                    let start = span.start.max(line.start);
                    let end = span.end.min(line.end);
                    if start >= end {
                        continue;
                    }
                    if text.get(line.start..start).is_none() || text.get(start..end).is_none() {
                        continue;
                    }
                    let x = origin.0 + measure_within(font, text, line.start..start, line.end, px, marks);
                    let w = measure_within(font, text, start..end, line.end, px, marks);
                    out.push(Op::Rect { rect: rect_of(x, top, w, line_h), radius: [0.0; 4], color: bg });
                }
            }
        }
        let selection = match &node.input {
            Some(state) => state.input.selection().map(|s| (s, state.selection_color)),
            None if !in_block => tree.doc_selection_range(id).map(|s| (s, node.resolved.selection_color)),
            None => None,
        };
        if let Some((selection, color)) = selection {
            selection_rects(out, text, &lines, &selection, origin, font, px, line_h, visible, color, marks);
        }
        let run = |text: String, x: f32, top: f32, face: usize, width: f32, color: Color, style: TextStyle, marks: Vec<Mark>| {
            Op::Text(Text {
                text,
                font: font_index,
                face,
                px,
                zoom: 1.0,
                x,
                top,
                ascent,
                width,
                color,
                bold: fonts[face].bold,
                italic: fonts[face].italic,
                style,
                marks,
            })
        };
        let runs = TextRuns::of(tree, id, fonts, origin.0, color);
        let shaders: Vec<(&SpanShader, Range<usize>)> = node
            .shaders
            .iter()
            .map(|s| (s, s.start.min(text.len())..s.end.min(text.len())))
            .filter(|(_, range)| text.is_char_boundary(range.start) && text.is_char_boundary(range.end))
            .collect();
        let owner = |at: usize| shaders.iter().position(|(_, range)| range.contains(&at));
        let mut sources: Vec<Vec<Op>> = vec![Vec::new(); shaders.len()];
        for (i, line) in lines.iter().enumerate() {
            let top = origin.1 + line_h * i as f32;
            if top + 2.0 * line_h < visible.y {
                continue;
            }
            if top - line_h > visible.y + visible.h {
                break;
            }
            for run in runs.iter().flat_map(|runs| runs.line(line.clone(), top)) {
                match run.source.and_then(owner) {
                    Some(k) => sources[k].push(Op::Text(run.text)),
                    None => out.push(Op::Text(run.text)),
                }
            }
        }
        if let Some(runs) = &runs {
            for ((shader, range), source) in shaders.iter().zip(sources) {
                let (cells, breaks) = shader_cells(runs, &lines, range.clone(), origin.1, line_h, font, px);
                let ink = if shader.shader.source == ShaderSource::Cells { 0.0 } else { (px * 0.25).ceil() };
                let margin = ink + shader.shader.margin.max(0.0).ceil();
                let region = cell_region(cells.iter().chain(&breaks), margin).unwrap_or(rect_of(origin.0.floor(), origin.1.floor(), 0.0, 0.0));
                let local = |cells: Vec<ShaderCell>| cells.iter().map(|c| ShaderCell { x: c.x - region.x, y: c.y - region.y, w: c.w, h: c.h }).collect();
                let run = ShaderRun { breaks: local(breaks), ..shader_run(id, &node.clocks, &shader.shader, region, local(cells), px, source) };
                out.push(Op::Shader(Box::new(run)));
            }
        }
        if let Some(state) = &node.input
            && let Some(gutter) = state.gutter
        {
            let gutter_right = base_x - px * 0.75;
            let mut logical = 0usize;
            for (i, line) in lines.iter().enumerate() {
                let starts_logical = line.start == 0 || text.as_bytes().get(line.start - 1) == Some(&b'\n');
                if starts_logical && i > 0 {
                    logical += 1;
                }
                if !starts_logical {
                    continue;
                }
                let top = origin.1 + line_h * i as f32;
                if top + line_h < visible.y {
                    continue;
                }
                if top > visible.y + visible.h {
                    break;
                }
                let active = focused && caret_line.as_ref().is_some_and(|r| line.start >= r.start && line.start <= r.end);
                let label = (logical + 1).to_string();
                let w = measure_text(font, &label, px);
                let color = if active { gutter.active_color } else { gutter.color };
                out.push(run(label, gutter_right - w, top, font_index, w, color, TextStyle::Label, Vec::new()));
            }
        }
        let _ = shown;
        if let Some(state) = &node.input
            && state.input.selection().is_none()
            && tree.focus() == Some(id)
            && !tree.inert(id)
        {
            let cursor = state.input.cursor();
            let shape = state.caret_shape;
            let height = rect.h - padding.1 - padding.3 - node.text_offset_y;
            let (x, y) = caret_point(shape, text, cursor, font, px, wrap, height, marks);
            out.push(Op::Caret(Caret {
                rect: rect_of(origin.0 + x, origin.1 + y, caret_width(shape, text, cursor, font, px, marks), line_h),
                shape,
                color: state.caret_color,
                under: caret_char(text, cursor),
                font: font_index,
                px,
                ascent,
            }));
        }
        if clips_text {
            out.push(Op::Unclip);
        }
    }
}

fn layer(tree: &Tree, id: NodeId) -> Option<LayerKind> {
    let node = tree.get(id)?;
    if node.scrolls(Axis::Y) {
        let bar = tree.scrollbar_rects(id, Axis::Y).zip(tree.scrollbar_style(id)).map(|(rects, style)| BarState {
            zone: rects.zone,
            thumb: rects.thumb,
            opacity: node.bar.opacity,
            expand: node.bar.expand,
            thumb_color: style.thumb_color,
            thumb_hover_color: style.thumb_hover_color,
        });
        Some(LayerKind::Scroll(Scroll {
            offset: node.scroll.shown(),
            extent: node.scroll_max + node.abs.h,
            anchored: node.scroll.anchored,
            list: node.style.layout == Layout::List,
            bar,
        }))
    } else if node.style.position == Position::Sticky {
        Some(LayerKind::Sticky { stuck: node.stuck })
    } else if node.surface.is_some() {
        Some(LayerKind::Surface)
    } else {
        None
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct LineRun {
    pub(crate) source: Option<usize>,
    pub(crate) text: Text,
}

pub(crate) struct TextRuns<'a> {
    text: &'a str,
    fonts: &'a [Font],
    font_index: usize,
    px: f32,
    ascent: f32,
    marks: &'a [Mark],
    spans: &'a [TextSpan],
    ellipsis: Option<(&'a crate::style::Ellipsis, f32)>,
    x: f32,
    color: Color,
    cuts: Vec<usize>,
}

impl<'a> TextRuns<'a> {
    pub(crate) fn of(tree: &'a Tree, id: NodeId, fonts: &'a [Font], x: f32, color: Color) -> Option<Self> {
        let node = tree.get(id)?;
        let text = node.text.as_deref()?;
        let font_index = node.resolved.font.min(fonts.len().checked_sub(1)?);
        let px = node.resolved.px;
        let ascent = fonts[font_index].horizontal_line_metrics(px)?.ascent;
        let marks = node.marks();
        let room = tree
            .taffy
            .layout(node.taffy)
            .map_or(node.abs.w, |l| node.abs.w - l.padding.left - l.border.left - l.padding.right - l.border.right)
            .max(0.0);
        let ellipsis = node
            .style
            .ellipsis
            .as_ref()
            .filter(|_| !node.style.wrap && marks.is_empty() && node.input.is_none())
            .map(|ellipsis| (ellipsis, room));
        let cuts = node.shaders.iter().flat_map(|s| [s.start, s.end]).filter(|&at| text.is_char_boundary(at.min(text.len()))).collect();
        Some(TextRuns { text, fonts, font_index, px, ascent, marks, spans: &node.spans, ellipsis, x, color, cuts })
    }

    // Shader ranges start and end their own runs, whichever style spans cover them.
    fn cut(&self, range: Range<usize>) -> Vec<Range<usize>> {
        let mut at: Vec<usize> = self.cuts.iter().copied().filter(|&c| c > range.start && c < range.end).collect();
        at.sort_unstable();
        at.dedup();
        let mut pieces = Vec::new();
        let mut from = range.start;
        for c in at {
            pieces.push(from..c);
            from = c;
        }
        pieces.push(from..range.end);
        pieces
    }

    // Each run's `source` is the byte offset in the node's text where the run's text starts; the ellipsis marker has none.
    pub(crate) fn line(&self, line: Range<usize>, top: f32) -> Vec<LineRun> {
        let (text, font, px, marks) = (self.text, &self.fonts[self.font_index], self.px, self.marks);
        let run = |source: Option<usize>, string: String, x: f32, face: usize, width: f32, color: Color, style: TextStyle, marks: Vec<Mark>| LineRun {
            source,
            text: Text {
                text: string,
                font: self.font_index,
                face,
                px,
                zoom: 1.0,
                x,
                top,
                ascent: self.ascent,
                width,
                color,
                bold: self.fonts[face].bold,
                italic: self.fonts[face].italic,
                style,
                marks,
            },
        };
        let cut = self.ellipsis.and_then(|(ellipsis, room)| crate::wrap::cut_line(text, line.clone(), ellipsis, font, px, room));
        let pieces: Vec<(Range<usize>, Option<&str>)> = match &cut {
            Some(cut) => vec![(line.start..cut.from, None), (cut.from..cut.from, Some(cut.marker.as_str())), (cut.to..line.end, None)],
            None if self.spans.is_empty() && !self.cuts.iter().any(|&at| at > line.start && at < line.end) => {
                let shown = rebased(marks, line.clone());
                let width = measure_marked(font, &text[line.clone()], 0..line.len(), px, &shown);
                return vec![run(Some(line.start), text[line.clone()].to_string(), self.x, self.font_index, width, self.color, TextStyle::Run, shown)];
            }
            None => vec![(line.clone(), None)],
        };
        let mut x = self.x.trunc();
        let mut out = Vec::new();
        for (piece, marker) in pieces {
            let segments: Vec<(Option<usize>, String, TextSpan, f32, Vec<Mark>)> = match marker {
                Some(marker) => {
                    let at = piece.start.saturating_sub(1).max(line.start)..piece.start.max(line.start + 1).min(line.end);
                    let span = split_by_spans(at, self.spans, self.color).first().map_or(TextSpan { color: self.color, ..TextSpan::default() }, |(_, span)| *span);
                    vec![(None, marker.to_string(), span, measure_text(font, marker, px), Vec::new())]
                }
                None => split_by_spans(piece.clone(), self.spans, self.color)
                    .into_iter()
                    .flat_map(|(range, span)| self.cut(range).into_iter().map(move |piece| (piece, span)))
                    .filter_map(|(range, span)| {
                        let segment = text.get(range.clone())?.to_string();
                        Some((Some(range.start), segment, span, measure_within(font, text, range.clone(), piece.end, px, marks), rebased(marks, range)))
                    })
                    .collect(),
            };
            for (source, segment, span, width, segment_marks) in segments {
                let face = font.variant(span.bold, span.italic).min(self.fonts.len() - 1);
                let style = TextStyle::Span { underline: span.underline, strikethrough: span.strikethrough };
                out.push(run(source, segment, x, face, width, span.color, style, segment_marks));
                x += width;
            }
        }
        out
    }
}

// A mark widget inside a span shader's range draws into that shader's source, so the effect moves it with the text around it.
fn carry_marks(tree: &Tree, id: NodeId, item: &mut Item) {
    let Some(node) = tree.get(id) else { return };
    if node.shaders.is_empty() || node.marks().is_empty() {
        return;
    }
    let owner = |child: &Arc<Item>| {
        let mark = tree.get(NodeId::from_bits(child.node))?.mark?;
        let offset = node.marks().iter().find(|m| m.id == mark)?.offset;
        let shader = node.shaders.iter().find(|s| (s.start..s.end).contains(&offset))?;
        Some(shader.shader.id.clone())
    };
    let mut carried: Vec<(String, Arc<Item>)> = Vec::new();
    item.children.retain(|child| match owner(child) {
        Some(shader) => {
            carried.push((shader, child.clone()));
            false
        }
        None => true,
    });
    for (shader, child) in carried {
        let run = item.inner.iter_mut().find_map(|op| match op {
            Op::Shader(run) if run.id == shader && plain(&child) && painted(&child).is_none_or(|paint| fits(run, paint)) => Some(run),
            _ => None,
        });
        match run {
            Some(run) => flatten(&child, &mut run.source),
            None => item.children.push(child),
        }
    }
}

// Only widgets drawn by their ops alone, with no mask, layer, surface, backdrop, blend or shader of their own, flatten without losing anything.
fn plain(item: &Item) -> bool {
    let ops_plain = item.ops.iter().chain(&item.inner).chain(&item.after).all(|op| !matches!(op, Op::Shader(_) | Op::Blend { .. }));
    ops_plain && item.mask.is_none() && item.shader.is_none() && item.layer.is_none() && item.surface.is_none() && item.backdrop.is_empty() && item.children.iter().all(|child| plain(child))
}

// What a widget paints, with each glyph run taken as its advance and line rather than its damage reach, cut by the boxes that clip it.
fn painted(item: &Item) -> Option<PxRect> {
    let union = |a: Option<PxRect>, b: PxRect| Some(a.map_or(b, |a| a.union(b)));
    let ink = |op: &Op| match op {
        Op::Text(text) => Some(PxRect { x: text.x, y: text.top, w: text.width, h: text.ascent + text.px * 0.25 }),
        Op::Rect { rect, .. } | Op::Gradient { rect, .. } | Op::Blend { rect, .. } | Op::Rule { rect, .. } | Op::Selection { rect, .. } | Op::Border { rect, .. } => Some(*rect),
        Op::Image(image) => Some(image.rect),
        Op::Icon(icon) => {
            let scale = icon.path.view_box.filter(|&v| v > 0.0).map_or(1.0, |v| icon.rect.w.min(icon.rect.h) / v);
            let path = crate::build_path(&icon.path.cmds).map(|path| path.bounds()).map(|b| PxRect { x: icon.rect.x + b.left() * scale, y: icon.rect.y + b.top() * scale, w: b.width() * scale, h: b.height() * scale });
            Some(path.unwrap_or(icon.rect).outset(icon.path.stroke.width * scale))
        }
        op => op.reach(),
    };
    let own = item.ops.iter().filter_map(ink).fold(None, union);
    let within = item.inner.iter().chain(&item.after).filter_map(ink).chain(item.children.iter().filter_map(|child| painted(child))).fold(None, union);
    let within = if item.clips { within.map(|r| r.intersect(item.bounds)).filter(|r| !r.is_empty()) } else { within };
    match (own, within) {
        (Some(a), Some(b)) => Some(a.union(b)),
        (a, b) => a.or(b),
    }
}

// A cells source keeps only the pixels inside the span's cells and an ink source those inside its region, so a widget painting past them would be cropped.
fn fits(run: &ShaderRun, boxes: PxRect) -> bool {
    let slack = 0.5;
    let inside = |x: f32, y: f32, w: f32, h: f32| boxes.x >= x - slack && boxes.y >= y - slack && boxes.x + boxes.w <= x + w + slack && boxes.y + boxes.h <= y + h + slack;
    match run.reads {
        crate::shader::ShaderSource::Cells => run.cells.iter().chain(&run.breaks).any(|cell| inside(run.region.x + cell.x, run.region.y + cell.y, cell.w, cell.h)),
        _ => inside(run.region.x, run.region.y, run.region.w, run.region.h),
    }
}

fn flatten(item: &Item, out: &mut Vec<Op>) {
    out.extend(item.ops.iter().cloned());
    if item.clips {
        out.push(Op::Clip(item.bounds));
    }
    out.extend(item.inner.iter().cloned());
    for child in &item.children {
        flatten(child, out);
    }
    if item.clips {
        out.push(Op::Unclip);
    }
    out.extend(item.after.iter().cloned());
}

fn shader_run(id: NodeId, clocks: &HashMap<String, ShaderClock>, props: &ShaderProps, region: PxRect, cells: Vec<ShaderCell>, font: f32, source: Vec<Op>) -> ShaderRun {
    let clock = clocks.get(&props.id);
    let start = clock.filter(|_| props.time.is_none()).map(|c| c.start);
    let t = props.time.unwrap_or_else(|| start.map_or(0.0, |s| s.elapsed().as_secs_f32() * 1000.0));
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (id.to_bits(), &props.id).hash(&mut hasher);
    ShaderRun {
        key: hasher.finish(),
        node: id.to_bits(),
        id: props.id.clone(),
        program: props.program.clone(),
        params: props.params.clone(),
        region,
        cells,
        breaks: Vec::new(),
        font,
        t,
        start,
        fps: props.fps,
        ended: start.is_some() && clock.is_some_and(|c| c.ended),
        unclipped: props.unclipped,
        reads: props.source,
        source,
    }
}

fn shader_cells(runs: &TextRuns<'_>, lines: &[Range<usize>], range: Range<usize>, top: f32, line_h: f32, font: &Font, px: f32) -> (Vec<ShaderCell>, Vec<ShaderCell>) {
    let (mut cells, mut breaks) = (Vec::new(), Vec::new());
    for (i, line) in lines.iter().enumerate() {
        if line.start >= range.end || line.end <= range.start {
            continue;
        }
        let row = top + line_h * i as f32;
        let line_runs = runs.line(line.clone(), row);
        let line_end = line_runs.last().map(|run| run.text.x + run.text.width);
        for run in line_runs {
            let Some(source) = run.source else { continue };
            let t = &run.text;
            let mut pen = match t.style {
                TextStyle::Run => t.x.trunc(),
                _ => t.x,
            };
            for (offset, ch) in t.text.char_indices() {
                let advance = advance_at(font, &t.text, ch, offset, t.text.len(), px, &t.marks);
                if range.contains(&(source + offset)) && ch != '\n' {
                    cells.push(ShaderCell { x: pen, y: row, w: advance, h: line_h });
                }
                pen += advance;
            }
        }
        if let Some(x) = line_end
            && range.contains(&line.end)
            && runs.text[line.end..].starts_with('\n')
        {
            breaks.push(ShaderCell { x, y: row, w: measure_text(font, " ", px), h: line_h });
        }
    }
    (cells, breaks)
}

fn cell_region<'a>(cells: impl IntoIterator<Item = &'a ShaderCell>, margin: f32) -> Option<PxRect> {
    let mut cells = cells.into_iter().peekable();
    let first = *cells.peek()?;
    let (mut x0, mut y0, mut x1, mut y1) = (first.x, first.y, first.x + first.w, first.y + first.h);
    for c in cells {
        x0 = x0.min(c.x);
        y0 = y0.min(c.y);
        x1 = x1.max(c.x + c.w);
        y1 = y1.max(c.y + c.h);
    }
    let (x0, y0) = ((x0 - margin).floor(), (y0 - margin).floor());
    Some(rect_of(x0, y0, (x1 + margin).ceil() - x0, (y1 + margin).ceil() - y0))
}

fn rebased(marks: &[Mark], line: Range<usize>) -> Vec<Mark> {
    marks
        .iter()
        .filter(|m| line.contains(&m.offset))
        .map(|m| Mark { offset: m.offset - line.start, ..m.clone() })
        .collect()
}

fn fills(tree: &Tree, id: NodeId) -> Fills {
    let Some(node) = tree.get(id) else { return Fills::default() };
    let blend = node.style.background_blend;
    let content = match &node.style.background {
        Some(_) if blend != BlendMode::SourceOver => true,
        Some(Paint::Solid(color)) => color[3] > 0,
        Some(Paint::Gradient(_)) => true,
        None => false,
    } || !node.style.backdrop_filter.is_empty()
        || node.surface.is_some()
        || node.text.is_some()
        || !node.spans.is_empty()
        || node.image.is_some()
        || node.shape.is_some()
        || node.input.is_some();
    let side = |s: Option<crate::style::BorderSide>| s.filter(|s| s.width > 0.0 && s.color[3] > 0).map_or(0.0, |s| s.width);
    let sides = node.style.border.map_or([0.0; 4], |b| [side(b.top), side(b.right), side(b.bottom), side(b.left)]);
    let solid = matches!(node.style.background, Some(Paint::Solid(color)) if color[3] == 255) && matches!(blend, BlendMode::SourceOver | BlendMode::Source);
    Fills { content, solid, hover: node.style.hover_background.is_some(), border: node.style.border.is_some(), sides }
}

fn thin(tree: &Tree, id: NodeId) -> Option<PxRect> {
    let node = tree.get(id)?;
    let (unit_x, unit_y) = tree.lattice();
    let mut line = node.abs;
    let mut narrowed = false;
    if let crate::style::Dimension::Px(h) = node.style.height
        && h > 0.0
        && h < unit_y / 2.0
    {
        line.y += (line.h - h) / 2.0;
        line.h = h;
        narrowed = true;
    }
    if let crate::style::Dimension::Px(w) = node.style.width
        && w > 0.0
        && w < unit_x / 2.0
    {
        line.x += (line.w - w) / 2.0;
        line.w = w;
        narrowed = true;
    }
    (narrowed && (unit_x, unit_y) != (1.0, 1.0)).then_some(line)
}

fn scrollbar(tree: &Tree, id: NodeId, axis: Axis) -> Option<Scrollbar> {
    let node = tree.get(id)?;
    let state = node.bar_on(axis);
    let opacity = state.opacity;
    if opacity <= 0.0 {
        return None;
    }
    let rects = tree.scrollbar_rects(id, axis)?;
    let bar = tree.scrollbar_style(id)?;
    let expand = state.expand;
    let track = (expand > 0.0).then(|| (rects.track, fade(bar.track_color, opacity * expand)));
    let thumb = fade(lerp_color(bar.thumb_color, bar.thumb_hover_color, expand), opacity);
    Some(Scrollbar { axis, track, thumb: (rects.thumb, thumb), radius: bar.radius })
}

pub fn fade(color: Color, factor: f32) -> Color {
    [color[0], color[1], color[2], (color[3] as f32 * factor.clamp(0.0, 1.0)) as u8]
}

pub fn lerp_color(from: Color, to: Color, t: f32) -> Color {
    let ch = |a: u8, b: u8| (a as f32 + (b as f32 - a as f32) * t) as u8;
    [ch(from[0], to[0]), ch(from[1], to[1]), ch(from[2], to[2]), ch(from[3], to[3])]
}

fn split_by_spans(line: Range<usize>, spans: &[TextSpan], fallback: Color) -> Vec<(Range<usize>, TextSpan)> {
    let plain = |color| TextSpan { color, ..TextSpan::default() };
    let mut out = Vec::new();
    let mut at = line.start;
    for span in spans {
        if at >= line.end {
            break;
        }
        let start = span.start.max(at);
        let end = span.end.min(line.end);
        if start >= end {
            continue;
        }
        if start > at {
            out.push((at..start, plain(fallback)));
        }
        out.push((start..end, *span));
        at = end;
    }
    if at < line.end {
        out.push((at..line.end, plain(fallback)));
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn selection_rects(
    out: &mut Vec<Op>,
    text: &str,
    lines: &[Range<usize>],
    selection: &Range<usize>,
    origin: (f32, f32),
    font: &Font,
    px: f32,
    line_h: f32,
    visible: PxRect,
    color: Color,
    marks: &[Mark],
) {
    let newline_w = measure_text(font, " ", px);
    for (i, line) in lines.iter().enumerate() {
        if line.start > selection.end {
            break;
        }
        let top = origin.1 + line_h * i as f32;
        if top > visible.y + visible.h {
            break;
        }
        let overlaps = selection.start <= line.end && selection.end > line.start;
        if overlaps && top + line_h >= visible.y {
            let from = selection.start.max(line.start);
            let to = selection.end.min(line.end);
            let x1 = measure_within(font, text, line.start..from, line.end, px, marks);
            let mut x2 = measure_within(font, text, line.start..to, line.end, px, marks);
            if selection.end > line.end && text[line.end..].starts_with('\n') {
                x2 += newline_w;
            }
            out.push(Op::Selection { rect: rect_of(origin.0 + x1, top, (x2 - x1).max(1.0), line_h), color });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: Color = [255, 0, 0, 255];
    const FALLBACK: Color = [9, 9, 9, 255];

    fn span(start: usize, end: usize) -> TextSpan {
        TextSpan { start, end, color: RED, ..TextSpan::default() }
    }

    fn colors(out: &[(Range<usize>, TextSpan)]) -> Vec<(Range<usize>, Color)> {
        out.iter().map(|(r, s)| (r.clone(), s.color)).collect()
    }

    #[test]
    fn spans_split_a_line_with_fallback_gaps() {
        let out = split_by_spans(0..10, &[], FALLBACK);
        assert_eq!(colors(&out), vec![(0..10, FALLBACK)]);
        let out = split_by_spans(0..10, &[span(2, 4), span(6, 8)], FALLBACK);
        assert_eq!(colors(&out), vec![(0..2, FALLBACK), (2..4, RED), (4..6, FALLBACK), (6..8, RED), (8..10, FALLBACK)]);
    }

    #[test]
    fn spans_clamp_to_the_line_and_ignore_outside_ranges() {
        let out = split_by_spans(5..10, &[span(0, 3), span(4, 7), span(9, 20)], FALLBACK);
        assert_eq!(colors(&out), vec![(5..7, RED), (7..9, FALLBACK), (9..10, RED)]);
    }

    #[test]
    fn overlapping_spans_keep_earlier_coverage() {
        let out = split_by_spans(0..10, &[span(0, 5), span(3, 8)], FALLBACK);
        assert_eq!(colors(&out), vec![(0..5, RED), (5..8, RED), (8..10, FALLBACK)]);
    }
}
