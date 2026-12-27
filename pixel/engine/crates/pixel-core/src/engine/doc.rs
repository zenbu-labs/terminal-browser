use std::io;
use std::time::Instant;

use super::pointer::DragTarget;
use super::{Engine, EngineEvent};
use crate::selection::DocSelection;
use crate::input::KeyEvent;
use crate::scroll::Axis;
use crate::text_input::{Granularity, InputAction};
use crate::tree::{Invalidation, NodeId, PxRect};

const SELECT_SCROLL_ROWS: f32 = 4.0;
const SELECT_SCROLL_RAMP: f32 = 6.0;
const SELECT_SCROLL_MAX_ROWS: f32 = 120.0;
const SELECT_SCROLL_DOUBLING_SECS: f32 = 0.6;
const SELECT_SCROLL_MAX_BOOST: f32 = 8.0;

impl Engine {
    pub(super) fn apply_doc_action(&mut self, action: InputAction) -> io::Result<()> {
        let view = self.active_view;
        match action {
            InputAction::Copy => {
                if let Some(text) = self.comp.views[view].tree.doc_selected_text() {
                    self.backend.write_clipboard(&text)?;
                    self.push_doc_copy(view, text);
                }
            }
            InputAction::SelectAll => {
                self.comp.views[view].tree.doc_select_all();
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn copy_doc_selection(&mut self, view: usize) -> io::Result<bool> {
        let Some(rich) = self.comp.views[view].tree.doc_selected_rich() else {
            return Ok(false);
        };
        let marks = rich
            .marks
            .into_iter()
            .map(|(node, id, offset, data)| (node, crate::text_input::Mark { id, offset, advance: 0.0, data }))
            .collect();
        self.begin_rich_capture(view, rich.text.clone(), marks)?;
        self.push_doc_copy(view, rich.text);
        Ok(true)
    }

    // The copy goes to the innermost node holding every selected text, then up through its ancestors.
    fn push_doc_copy(&mut self, view: usize, text: String) {
        let tree = &self.comp.views[view].tree;
        let ancestors = |id: NodeId| std::iter::successors(Some(id), |&at| tree.parent(at)).collect::<Vec<_>>();
        let selected: Vec<NodeId> = tree.doc_selection_ranges().into_iter().map(|(id, _)| id).collect();
        let Some((&first, rest)) = selected.split_first() else { return };
        let mut holder = ancestors(first);
        for &id in rest {
            let theirs = ancestors(id);
            holder.retain(|at| theirs.contains(at));
        }
        let Some(&from) = holder.first() else { return };
        let ranges = tree.doc_selection_ranges();
        self.push_copy(view, from, text, ranges);
    }

    pub(super) fn emit_selection_change(&mut self, out: &mut Vec<EngineEvent>) {
        let mut current: Option<(usize, NodeId, DocSelection, u32)> = None;
        for view in 0..self.comp.views.len() {
            let tree = &self.comp.views[view].tree;
            let Some(sel) = tree.doc_selection() else {
                continue;
            };
            if sel.is_collapsed() {
                continue;
            }
            let Some(scope) = tree.doc_scope() else {
                continue;
            };
            let scroll = tree.scroll_state(scope, crate::scroll::Axis::Y).map_or(0, |s| s.position.to_bits());
            current = Some((view, scope, sel, scroll));
            break;
        }
        let sig = current
            .as_ref()
            .map(|&(view, scope, sel, scroll)| (view, scope, sel.anchor, sel.focus, scroll));
        if sig == self.last_selection {
            return;
        }
        if let Some((view, container, ..)) = self.last_selection
            && current.map(|c| (c.0, c.1)) != Some((view, container))
            && view < self.comp.views.len()
            && self.comp.views[view].tree.selection_events(container)
        {
            out.push(EngineEvent::Selection {
                view,
                node: container,
                key: self.comp.views[view]
                    .tree
                    .key_of(container)
                    .map(str::to_string),
                text: String::new(),
                rect: PxRect::ZERO,
                parts: Vec::new(),
            });
        }
        self.last_selection = sig;
        let Some((view, scope, ..)) = current else {
            return;
        };
        let tree = &self.comp.views[view].tree;
        if !tree.selection_events(scope) {
            return;
        }
        let key = tree.key_of(scope).map(str::to_string);
        let Some(snapshot) = tree.doc_selection_snapshot(&self.fonts) else {
            out.push(EngineEvent::Selection {
                view,
                node: scope,
                key,
                text: String::new(),
                rect: PxRect::ZERO,
                parts: Vec::new(),
            });
            return;
        };
        let origin = tree.rect(scope).unwrap_or(PxRect::ZERO);
        out.push(EngineEvent::Selection {
            view,
            node: scope,
            key,
            text: snapshot.text,
            rect: PxRect {
                x: snapshot.rect.x - origin.x,
                y: snapshot.rect.y - origin.y,
                w: snapshot.rect.w,
                h: snapshot.rect.h,
            },
            parts: snapshot
                .parts
                .into_iter()
                .map(|(key, range)| (key, range.start, range.end))
                .collect(),
        });
    }

    pub(super) fn handle_doc_key(&mut self, key: &KeyEvent) -> io::Result<bool> {
        use Granularity::{Char, Line, Word};
        let view = self.active_view;
        let tree = &self.comp.views[view].tree;
        if tree.doc_selection().is_some_and(|sel| tree.inert(sel.anchor.node)) {
            return Ok(false);
        }
        let m = key.mods;
        let combo = m.ctrl || m.sup;
        let horizontal = if m.alt {
            Word
        } else if m.sup {
            Line
        } else {
            Char
        };
        let handled = match key.key {
            crate::input::Key::Char('c') if combo => self.copy_doc_selection(view)?,
            crate::input::Key::Char('a') if m.sup => self.comp.views[view].tree.doc_select_all(),
            crate::input::Key::Escape => self.comp.views[view].tree.doc_collapse(),
            crate::input::Key::Left if m.shift => {
                self.comp.views[view].tree.doc_extend(true, horizontal)
            }
            crate::input::Key::Right if m.shift => {
                self.comp.views[view].tree.doc_extend(false, horizontal)
            }
            crate::input::Key::Home if m.shift => self.comp.views[view].tree.doc_extend(true, Line),
            crate::input::Key::End if m.shift => self.comp.views[view].tree.doc_extend(false, Line),
            crate::input::Key::Up if m.shift && m.sup => {
                self.comp.views[view].tree.doc_extend_edge(true)
            }
            crate::input::Key::Down if m.shift && m.sup => {
                self.comp.views[view].tree.doc_extend_edge(false)
            }
            crate::input::Key::Up if m.shift => {
                let fonts = &self.fonts;
                self.comp.views[view].tree.doc_extend_vertical(true, fonts)
            }
            crate::input::Key::Down if m.shift => {
                let fonts = &self.fonts;
                self.comp.views[view].tree.doc_extend_vertical(false, fonts)
            }
            _ => false,
        };
        Ok(handled)
    }

    pub(super) fn clear_doc_selections(&mut self, except: Option<usize>) {
        for (i, v) in self.comp.views.iter_mut().enumerate() {
            if except != Some(i) {
                v.tree.doc_collapse();
            }
        }
    }

    fn collapse_focused_input(&mut self) {
        if let Some((focus_view, focus)) = self.focused()
            && let Some(input) = self.comp.views[focus_view].tree.input_mut(focus)
            && input.collapse()
        {
            self.comp.views[focus_view].tree.invalidate(focus, crate::tree::Invalidation::Paint);
        }
    }

    pub(super) fn begin_text_selection(&mut self, view: usize, local: (f32, f32)) {
        self.clear_doc_selections(Some(view));
        let pointer = self.backend.pointer();
        let fonts = &self.fonts;
        let target = DragTarget::Text { edges: self.selection_edges(view, local), moved: false };
        if self.comp.views[view].tree.doc_select_down(local, pointer, fonts) {
            self.collapse_focused_input();
            self.drag = Some((view, target));
        } else if self.comp.views[view].tree.doc_select_down_near(local, pointer, fonts) {
            self.drag = Some((view, target));
        } else {
            self.comp.views[view].tree.doc_collapse();
        }
    }

    fn selection_edges(&self, view: usize, local: (f32, f32)) -> Vec<NodeId> {
        let tree = &self.comp.views[view].tree;
        let scroller = self.selection_scroller(view, local);
        let zoomed = tree.aimed_box().filter(|&zoomed| !scroller.is_some_and(|id| tree.within(id, zoomed)));
        zoomed.into_iter().chain(scroller).collect()
    }

    fn selection_scroller(&self, view: usize, local: (f32, f32)) -> Option<NodeId> {
        let tree = &self.comp.views[view].tree;
        tree.scrollers_topmost_first().into_iter().find(|&id| {
            !tree.inert(id)
                && tree.user_scrolls(id, Axis::Y)
                && tree.scroll_max(id, Axis::Y) > 0.0
                && tree.scroll_area(id).is_some_and(|area| {
                    let (x, y) = tree.beside(id, local);
                    area.rect.contains(x, y) && (!tree.any_zoomed() || tree.over(id, local))
                })
        })
    }

    fn select_overshoot(&self, view: usize, id: NodeId, at: (f32, f32)) -> (f32, f32) {
        let tree = &self.comp.views[view].tree;
        let area = tree.scroll_area(id).filter(|_| tree.user_scrolls(id, Axis::Y));
        let zoomed = tree.zoom_box_of(id);
        let Some(shown) = zoomed.and_then(|_| tree.screen_rect(id)).or(area.map(|area| area.rect)) else {
            return (0.0, 0.0);
        };
        let size = self.comp.views[view].size;
        let past = |at: f32, start: f32, len: f32, edge: f32, end: f32, (back, ahead): (bool, bool)| {
            let last = start + len;
            let first = if start <= 0.0 { start + edge } else { start };
            let last = if last >= end { last - edge } else { last };
            if at < first && back {
                at - first
            } else if at > last && ahead {
                at - last
            } else {
                0.0
            }
        };
        let room = |axis: Axis| zoomed.map_or((false, false), |id| {
            let (back, ahead) = tree.pan_room(id, axis);
            (back > 0.0, ahead > 0.0)
        });
        let (up, down) = room(Axis::Y);
        let y = past(at.1, shown.y, shown.h, self.cell.1 as f32, size.1 as f32, (up || area.is_some_and(|area| area.offset > 0.0), down || area.is_some_and(|area| area.offset < tree.scroll_max(id, Axis::Y))));
        let x = past(at.0, shown.x, shown.w, self.cell.0 as f32, size.0 as f32, room(Axis::X));
        (x, y)
    }

    fn first_overshoot(&self, view: usize, edges: &[NodeId], at: (f32, f32)) -> Option<(NodeId, (f32, f32))> {
        edges.iter().map(|&id| (id, self.select_overshoot(view, id, at))).find(|&(_, over)| over != (0.0, 0.0))
    }

    pub(super) fn select_point(&self, view: usize, edges: &[NodeId], local: (f32, f32)) -> (f32, f32) {
        let tree = &self.comp.views[view].tree;
        let at = tree.on_screen(local);
        let Some((_, over)) = self.first_overshoot(view, edges, at) else {
            return local;
        };
        let (x, y) = tree.aimed((at.0 - over.0, at.1 - over.1));
        if over.1 < 0.0 { (x, tree.below_stuck(x, y)) } else { (x, y) }
    }

    fn select_scroll_target(&self) -> Option<(usize, NodeId, (f32, f32))> {
        let (view, DragTarget::Text { edges, moved: true }) = self.drag.as_ref()? else {
            return None;
        };
        if !self.comp.views[*view].tree.doc_selecting() {
            return None;
        }
        let (id, over) = self.first_overshoot(*view, edges, self.comp.in_view(*view, self.cursor?))?;
        Some((*view, id, over))
    }

    pub(super) fn select_scrolling(&self) -> bool {
        self.select_scroll_target().is_some()
    }

    pub(super) fn step_select_scroll(&mut self, dt: f32) {
        let Some((view, scroller, over)) = self.select_scroll_target() else {
            self.select_scroll_since = None;
            return;
        };
        let held = self.select_scroll_since.get_or_insert_with(Instant::now).elapsed().as_secs_f32();
        let boost = 2f32.powf(held / SELECT_SCROLL_DOUBLING_SECS).min(SELECT_SCROLL_MAX_BOOST);
        let row = self.cell.1 as f32;
        let step = |over: f32| match over {
            0.0 => 0.0,
            _ => over.signum() * ((SELECT_SCROLL_ROWS + over.abs() / row * SELECT_SCROLL_RAMP) * boost).min(SELECT_SCROLL_MAX_ROWS) * row * dt,
        };
        let (step_x, mut step_y) = (step(over.0), step(over.1));
        let fonts = &mut self.fonts;
        let base_px = self.base_px;
        let tree = &mut self.comp.views[view].tree;
        if let Some(zoomed) = tree.zoom_box_of(scroller) {
            let scale = tree.lens_inside(zoomed).scale;
            tree.pan_by(zoomed, Axis::X, step_x / scale);
            step_y = tree.pan_by(zoomed, Axis::Y, step_y / scale);
        }
        if step_y != 0.0 && tree.user_scrolls(scroller, Axis::Y) {
            let max = tree.scroll_max(scroller, Axis::Y);
            if let Some(state) = tree.scroll_state_mut(scroller, Axis::Y) {
                let next = (state.position + step_y).clamp(0.0, max);
                state.position = next;
                state.set_target(next);
            }
            tree.invalidate(scroller, Invalidation::Place);
            tree.touch_bar(scroller, Axis::Y);
            tree.flush_layout(fonts, base_px);
        }
        let Some(cursor) = self.cursor else { return };
        let local = self.comp.to_local(view, cursor);
        let Some((_, DragTarget::Text { edges, .. })) = &self.drag else { return };
        let point = self.select_point(view, edges, local);
        self.comp.views[view].tree.doc_select_drag(point, &self.fonts);
    }
}
