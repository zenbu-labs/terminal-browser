use std::time::{Duration, Instant};

use super::{Engine, EngineEvent};
use crate::fonts::FontRegistry;
use crate::input::Mods;
use crate::scroll::{Axis, ScrollAlign, ScrollProfile};
use crate::tree::{Invalidation, NodeId, PxRect, Tree};

const PINCH_WHEEL_SCALE: f32 = 100.0;
const GESTURE_GAP: Duration = Duration::from_millis(150);
const LATCH_MOVE_PX: f32 = 2.0;
const RAIL_RATIO: f32 = 2.0;
const RAIL_DECIDE_PX: f32 = 12.0;

#[derive(Debug, Default)]
pub(super) struct Rails {
    lock: Option<Option<Axis>>,
    travel: (f32, f32),
    last: Option<Instant>,
}

impl Rails {
    pub(super) fn steer(&mut self, step: (f32, f32), now: Instant) -> (f32, f32) {
        // Swipes are never perfectly straight: a gesture that clearly leans one way keeps
        // only that axis, so a vertical swipe does not nudge a sideways scroller under it.
        if self.last.is_none_or(|at| now.duration_since(at) > GESTURE_GAP) {
            *self = Rails::default();
        }
        self.last = Some(now);
        let lean = |x: f32, y: f32| {
            if y > x * RAIL_RATIO {
                Some(Axis::Y)
            } else if x > y * RAIL_RATIO {
                Some(Axis::X)
            } else {
                None
            }
        };
        let axis = match self.lock {
            Some(locked) => locked,
            None => {
                self.travel.0 += step.0.abs();
                self.travel.1 += step.1.abs();
                if self.travel.0 + self.travel.1 >= RAIL_DECIDE_PX {
                    self.lock = Some(lean(self.travel.0, self.travel.1));
                }
                lean(step.0.abs(), step.1.abs())
            }
        };
        match axis {
            Some(Axis::Y) => (0.0, step.1),
            Some(Axis::X) => (step.0, 0.0),
            None => step,
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct Latch {
    targets: Vec<(Axis, usize, Option<NodeId>)>,
    last: Option<(Instant, Option<(f32, f32)>)>,
}

impl Latch {
    pub(super) fn target(&mut self, tree: &Tree, view: usize, point: Option<(f32, f32)>, local: (f32, f32), axis: Axis, now: Instant) -> Option<NodeId> {
        let paused = |at: Instant| now.duration_since(at) > GESTURE_GAP;
        let moved = |from: Option<(f32, f32)>| match (from, point) {
            (Some(from), Some(point)) => (point.0 - from.0).abs() > LATCH_MOVE_PX || (point.1 - from.1).abs() > LATCH_MOVE_PX,
            _ => false,
        };
        if self.last.is_none_or(|(at, from)| paused(at) || moved(from)) {
            self.targets.clear();
        }
        self.last = Some((now, point));
        if let Some(&(_, started, node)) = self.targets.iter().find(|&&(a, _, _)| a == axis) {
            return node.filter(|&node| started == view && tree.scrolls(node, axis));
        }
        let node = tree.scroller_at(local.0, local.1, axis);
        self.targets.push((axis, view, node));
        node
    }
}

pub(super) fn sideways(step: (f32, f32), mods: Mods) -> (f32, f32) {
    if mods.shift && step.0 == 0.0 { (step.1, 0.0) } else { step }
}

fn along(axis: Axis, point: (f32, f32)) -> f32 {
    match axis {
        Axis::X => point.0,
        Axis::Y => point.1,
    }
}

fn along_rect(axis: Axis, rect: PxRect) -> (f32, f32) {
    match axis {
        Axis::X => (rect.x, rect.w),
        Axis::Y => (rect.y, rect.h),
    }
}

fn scrolling(tree: &Tree, id: NodeId, axis: Axis) -> bool {
    tree.scrolls(id, axis) && tree.scroll_state(id, axis).is_some_and(|s| !s.settled())
}

fn scroll_room(tree: &Tree, id: NodeId, axis: Axis) -> (f32, f32) {
    let at = tree.scroll_state(id, axis).map_or(0.0, |state| state.target);
    (at.max(0.0), (tree.scroll_max(id, axis) - at).max(0.0))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Moved {
    Scroll,
    Pan,
}

#[derive(Debug, Clone, Copy)]
struct Panned {
    zoomed: NodeId,
    inside: f32,
    rest: f32,
    scrolls_first: Option<NodeId>,
}

impl Engine {
    pub(super) fn animating(&self) -> bool {
        let scrolling = self.comp.active_views().into_iter().any(|view| {
            let tree = &self.comp.views[view].tree;
            tree.scroll_nodes()
                .iter()
                .any(|&id| Axis::BOTH.iter().any(|&axis| scrolling(tree, id, axis)))
        });
        scrolling
            || self.shaders_running()
            || self.select_scrolling()
            || self.panning()
            || self.bars_animating()
            || self.backend.animating()
            || self.backend.pending_present()
    }

    fn panning(&self) -> bool {
        self.comp.active_views().into_iter().any(|view| self.comp.views[view].tree.panning())
    }

    pub(super) fn moving(&self) -> bool {
        self.panning() || self.comp.active_views().into_iter().any(|view| {
            let tree = &self.comp.views[view].tree;
            tree.scroll_nodes().iter().any(|&id| {
                Axis::BOTH.iter().any(|&axis| {
                    let opacity = tree.bar_opacity(id, axis);
                    (opacity > 0.0 && opacity < 1.0) || scrolling(tree, id, axis)
                })
            })
        }) || self.backend.animating()
    }

    pub(super) fn bar_at(&self, view: usize, point: (f32, f32)) -> Option<(NodeId, Axis)> {
        let tree = &self.comp.views[view].tree;
        tree.scrollers_topmost_first().into_iter().filter(|&id| !tree.inert(id)).find_map(|id| {
            Axis::BOTH.into_iter().find(|&axis| {
                tree.bar_opacity(id, axis) > 0.1
                    && tree
                        .scrollbar_rects(id, axis)
                        .is_some_and(|r| {
                            let (x, y) = tree.inside(id, point);
                            r.zone.contains(x, y) && tree.over(id, point)
                        })
            }).map(|axis| (id, axis))
        })
    }

    pub(super) fn begin_bar_drag(&mut self, view: usize, point: (f32, f32)) -> bool {
        let Some((id, axis)) = self.bar_at(view, point) else {
            return false;
        };
        let Some(rects) = self.comp.views[view].tree.scrollbar_rects(id, axis) else {
            return false;
        };
        let (thumb_start, thumb_len) = along_rect(axis, rects.thumb);
        let at = along(axis, self.comp.views[view].tree.inside(id, point));
        let grab = if at >= thumb_start && at < thumb_start + thumb_len {
            at - thumb_start
        } else {
            let center_grab = thumb_len / 2.0;
            self.drag_bar_to(view, id, axis, at - center_grab);
            center_grab
        };
        self.bar_drag = Some((view, id, axis, grab));
        self.touch_bar(view, id, axis);
        true
    }

    pub(super) fn drag_bar_with(&mut self, view: usize, point: (f32, f32)) {
        if let Some((_, id, axis, grab)) = self.bar_drag {
            let at = along(axis, self.comp.views[view].tree.inside(id, point));
            self.drag_bar_to(view, id, axis, at - grab);
        }
    }

    fn drag_bar_to(&mut self, view: usize, id: NodeId, axis: Axis, thumb_start: f32) {
        let Some(position) = self.comp.views[view].tree.scroll_pos_for_thumb(id, axis, thumb_start) else {
            return;
        };
        let tree = &mut self.comp.views[view].tree;
        if let Some(state) = tree.scroll_state_mut(id, axis)
            && state.position != position
        {
            state.position = position;
            state.set_target(position);
            tree.invalidate(id, Invalidation::Place);
            tree.touch_bar(id, axis);
        }
    }

    fn touch_bar(&mut self, view: usize, id: NodeId, axis: Axis) {
        self.comp.views[view].tree.touch_bar(id, axis);
    }

    pub(super) fn step_bars(&mut self, dt: f32) {
        let now = Instant::now();
        for view in self.comp.active_views() {
            for id in self.comp.views[view].tree.scroll_nodes() {
                for axis in Axis::BOTH {
                    let engaged = self.bar_hover == Some((view, id, axis))
                        || self.bar_drag.map(|(v, d, a, _)| (v, d, a)) == Some((view, id, axis));
                    let tree = &mut self.comp.views[view].tree;
                    tree.step_bar(id, axis, engaged, dt, now);
                }
            }
        }
    }

    fn bars_animating(&self) -> bool {
        let now = Instant::now();
        self.comp.active_views().into_iter().any(|view| {
            let tree = &self.comp.views[view].tree;
            tree.scroll_nodes()
                .iter()
                .any(|&id| tree.bar_animating(id, now))
        })
    }

    pub(super) fn rows_pending(&self) -> bool {
        self.comp.active_views().into_iter().any(|view| self.comp.views[view].tree.rows_pending())
    }

    pub(super) fn catch_up_rows(&mut self, busy: bool) {
        let until = if busy {
            self.frame_slot + self.frame_interval().saturating_sub(super::ROW_CATCH_UP_MARGIN)
        } else {
            Instant::now() + super::ROW_CATCH_UP_BUDGET
        };
        if until <= Instant::now() {
            return;
        }
        for view in self.comp.active_views() {
            let tree = &mut self.comp.views[view].tree;
            if tree.rows_pending() {
                tree.catch_up_rows(&self.fonts, until);
            }
        }
    }

    pub(super) fn give_spare_time(&mut self, busy: bool) {
        let until = if busy {
            self.frame_slot + self.frame_interval().saturating_sub(super::ROW_CATCH_UP_MARGIN)
        } else {
            Instant::now() + super::ROW_CATCH_UP_BUDGET
        };
        if until > Instant::now() {
            self.backend.spare(&self.fonts, until);
        }
    }

    pub(super) fn emit_scroll_events(&mut self, out: &mut Vec<EngineEvent>) {
        for view in self.comp.active_views() {
            let tree = &mut self.comp.views[view].tree;
            for (node, stuck) in tree.take_stick_changes() {
                let key = tree.key_of(node).map(str::to_string);
                out.push(EngineEvent::Stick { view, node, key, stuck });
            }
        }
        for view in self.comp.active_views() {
            for id in self.comp.views[view].tree.scroll_nodes() {
                let tree = &mut self.comp.views[view].tree;
                let Some(emit) = tree.take_scroll_emit(id) else {
                    continue;
                };
                out.push(EngineEvent::Scroll {
                    view,
                    node: id,
                    key: emit.key,
                    offset: emit.offset,
                    max: emit.max,
                    offset_x: emit.offset_x,
                    max_x: emit.max_x,
                    following: emit.following,
                });
            }
        }
    }

    pub fn scroll_into_view(&mut self, view: usize, id: NodeId, align: ScrollAlign, smooth: bool, reveal: bool) {
        self.scroll_requests.push((view, ScrollRequest::IntoView(id, align), smooth, reveal));
    }

    pub fn scroll_to(&mut self, view: usize, id: NodeId, axis: Axis, offset: f32, smooth: bool, reveal: bool) {
        self.scroll_requests.push((view, ScrollRequest::To(id, axis, offset), smooth, reveal));
    }

    pub fn scroll_by(&mut self, view: usize, id: NodeId, axis: Axis, delta: f32, reveal: bool) {
        self.scroll_requests.push((view, ScrollRequest::By(id, axis, delta), false, reveal));
    }

    pub(super) fn apply_scroll_requests(&mut self) {
        for (view, request, smooth, reveal) in std::mem::take(&mut self.scroll_requests) {
            if view >= self.comp.views.len() {
                continue;
            }
            let fonts = &mut self.fonts;
            let base_px = self.base_px;
            let tree = &mut self.comp.views[view].tree;
            tree.flush_layout(fonts, base_px);
            match request {
                ScrollRequest::IntoView(id, align) => {
                    scroll_into_view(tree, fonts, base_px, id, align, smooth, reveal);
                    tree.flush_layout(fonts, base_px);
                    pan_into_view(tree, id, align, base_px * 0.5);
                }
                ScrollRequest::To(id, axis, offset) => scroll_to(tree, fonts, base_px, id, axis, offset, smooth, reveal),
                ScrollRequest::By(id, axis, delta) => scroll_by(tree, id, axis, delta, reveal),
            }
        }
    }

    pub(super) fn pinch(&mut self, at: Option<(f32, f32)>, magnification: f32, out: &mut Vec<EngineEvent>) {
        self.flush_active_layouts();
        let point = self.pointer_or_center(at);
        let view = self.comp.view_at(point.0);
        self.mark_scroll(view);
        self.aim(point);
        let local = self.comp.to_local(view, point);
        let zooms = self.dispatch_wheel(
            crate::backend::Event::Pinch { at, magnification },
            view,
            local,
            0.0,
            -magnification * PINCH_WHEEL_SCALE,
            true,
            Mods {
                ctrl: true,
                ..Mods::default()
            },
            out,
        );
        if zooms {
            self.zoom(view, point, 1.0 + magnification);
        }
    }

    pub(super) fn zoom(&mut self, view: usize, point: (f32, f32), factor: f32) -> bool {
        let at = self.comp.in_view(view, point);
        let local = self.comp.to_local(view, point);
        let tree = &mut self.comp.views[view].tree;
        let Some(zoomable) = tree.zoomable_at(local) else { return false };
        tree.zoom_about(zoomable, at, factor);
        true
    }

    pub(super) fn wheel_steps(
        &mut self,
        at: Option<(f32, f32)>,
        steps: &[(f32, f32)],
        mods: Mods,
        out: &mut Vec<EngineEvent>,
    ) {
        if steps.is_empty() {
            return;
        }
        self.flush_active_layouts();
        let point = self.pointer_or_center(at);
        let view = self.comp.view_at(point.0);
        self.mark_scroll(view);
        self.aim(point);
        let local = self.comp.to_local(view, point);
        let delta = steps.iter().fold((0.0, 0.0), |sum, step| (sum.0 + step.0, sum.1 + step.1));
        let event = crate::backend::Event::Wheel { at, steps: steps.to_vec(), mods };
        if !self.dispatch_wheel(event, view, local, delta.0, delta.1, true, mods, out) {
            return;
        }
        if mods.ctrl && delta.1 != 0.0 && self.zoom(view, point, (-delta.1 / PINCH_WHEEL_SCALE).exp()) {
            return;
        }
        let now = Instant::now();
        let steps: Vec<(f32, f32)> = steps.iter().map(|&step| self.rails.steer(sideways(step, mods), now)).collect();
        for axis in Axis::BOTH {
            let deltas: Vec<f32> = steps.iter().map(|&step| along(axis, step)).filter(|&d| d != 0.0).collect();
            if deltas.is_empty() {
                continue;
            }
            let node = self.latch.target(&self.comp.views[view].tree, view, None, local, axis, now);
            let deltas = match self.panned_first(view, node, axis) {
                Some(plan) => vec![self.pan_first(view, plan, axis, deltas.iter().sum())],
                None => deltas,
            };
            let Some(node) = node else { continue };
            let tree = &mut self.comp.views[view].tree;
            let max = tree.scroll_max(node, axis);
            let mut moved = false;
            if let Some(started) = &mut self.unconfirmed_scroll
                && !started.iter().any(|&(v, n, a, m, _)| (v, n, a, m) == (view, node, axis, Moved::Scroll))
                && let Some(state) = tree.scroll_state(node, axis)
            {
                started.push((view, node, axis, Moved::Scroll, state.position));
            }
            if let Some(state) = tree.scroll_state_mut(node, axis) {
                for delta in deltas {
                    let next = (state.position + delta).clamp(0.0, max);
                    if next != state.position {
                        state.position = next;
                        moved = true;
                    }
                    state.set_target(next);
                }
            }
            if moved {
                tree.invalidate(node, Invalidation::Place);
            }
            tree.touch_bar(node, axis);
        }
    }

    fn panned_first(&self, view: usize, scroller: Option<NodeId>, axis: Axis) -> Option<Panned> {
        let tree = &self.comp.views[view].tree;
        let zoomed = tree.aimed_box()?;
        let inside = tree.lens_inside(zoomed).scale;
        let Some(node) = scroller else {
            return Some(Panned { zoomed, inside, rest: 1.0, scrolls_first: None });
        };
        if tree.within(zoomed, node) && node != zoomed {
            return Some(Panned { zoomed, inside, rest: inside / tree.lens_of(node).scale, scrolls_first: None });
        }
        if !tree.within(node, zoomed) {
            return None;
        }
        let size = |rect: PxRect| along_rect(axis, rect).1;
        let fits = node != zoomed && tree.rect(node).is_some_and(|rect| size(rect) <= size(tree.window_of(zoomed)));
        Some(Panned { zoomed, inside, rest: 1.0, scrolls_first: fits.then_some(node) })
    }

    fn pan_first(&mut self, view: usize, plan: Panned, axis: Axis, delta: f32) -> f32 {
        let tree = &mut self.comp.views[view].tree;
        let (at, _) = tree.pan_room(plan.zoomed, axis);
        if let Some(started) = &mut self.unconfirmed_scroll
            && !started.iter().any(|&(v, n, a, m, _)| (v, n, a, m) == (view, plan.zoomed, axis, Moved::Pan))
        {
            started.push((view, plan.zoomed, axis, Moved::Pan, at));
        }
        let delta = delta / plan.inside;
        match plan.scrolls_first {
            Some(node) => {
                let (back, ahead) = scroll_room(tree, node, axis);
                let scrolled = delta.clamp(-back, ahead);
                tree.pan_by(plan.zoomed, axis, delta - scrolled);
                scrolled
            }
            None => tree.pan_by(plan.zoomed, axis, delta) * plan.rest,
        }
    }

    pub(super) fn undo_unconfirmed_scroll(&mut self) {
        let Some(started) = self.unconfirmed_scroll.take() else { return };
        for (view, node, axis, moved, position) in started {
            let Some(tree) = self.comp.views.get_mut(view).map(|v| &mut v.tree) else { continue };
            if moved == Moved::Pan {
                if tree.get(node).is_some() {
                    let (at, _) = tree.pan_room(node, axis);
                    tree.pan_by(node, axis, position - at);
                }
                continue;
            }
            let max = tree.scroll_max(node, axis);
            if let Some(state) = tree.scroll_state_mut(node, axis) {
                let back = position.clamp(0.0, max);
                state.position = back;
                state.set_target(back);
                tree.invalidate(node, Invalidation::Place);
            }
        }
    }

    pub(super) fn wheel_tick(&mut self, view: usize, point: (f32, f32), local: (f32, f32), axis: Axis, delta: f32) {
        let node = self.latch.target(&self.comp.views[view].tree, view, Some(point), local, axis, Instant::now());
        let profile = self.profile.clone();
        let plan = self.panned_first(view, node, axis);
        let tree = &mut self.comp.views[view].tree;
        let delta = match plan {
            Some(plan) => {
                let delta = delta / plan.inside;
                let scrolls_first = plan.scrolls_first.is_some_and(|node| {
                    let (back, ahead) = scroll_room(tree, node, axis);
                    if delta < 0.0 { back > 0.0 } else { ahead > 0.0 }
                });
                if !scrolls_first && tree.tick_pan(plan.zoomed, axis, profile.as_ref(), delta) {
                    return;
                }
                delta * plan.rest
            }
            None => delta,
        };
        if let Some(node) = node {
            tick_scroll(tree, node, axis, profile.as_ref(), delta);
        }
    }

    fn pointer_or_center(&self, at: Option<(f32, f32)>) -> (f32, f32) {
        at.or(self.cursor).unwrap_or((
            self.comp.window.0 as f32 / 2.0,
            self.comp.window.1 as f32 / 2.0,
        ))
    }

    pub(super) fn step_scrolls(&mut self, dt: f32) {
        let profile = self.profile.clone();
        for view in self.comp.active_views() {
            let tree = &mut self.comp.views[view].tree;
            tree.step_pans(profile.as_ref(), dt);
            for id in tree.scroll_nodes() {
                for axis in Axis::BOTH {
                    if !tree.scrolls(id, axis) {
                        continue;
                    }
                    let max = tree.scroll_max(id, axis);
                    if let Some(state) = tree.scroll_state_mut(id, axis)
                        && state.step(profile.as_ref(), dt, max)
                    {
                        let reveal = state.reveal;
                        tree.invalidate(id, Invalidation::Place);
                        if reveal {
                            tree.touch_bar(id, axis);
                        }
                    }
                }
            }
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) enum ScrollRequest {
    IntoView(NodeId, ScrollAlign),
    To(NodeId, Axis, f32),
    By(NodeId, Axis, f32),
}

fn scroll_into_view(tree: &mut Tree, fonts: &mut FontRegistry, base_px: f32, id: NodeId, align: ScrollAlign, smooth: bool, reveal: bool) {
    let mut row = id;
    while let Some(list) = tree.parent(row) {
        if tree.measure_rows_around(list, row, fonts) {
            tree.flush_layout(fonts, base_px);
        }
        row = list;
    }
    for axis in Axis::BOTH {
        let Some((ancestor, at)) = scroll_ancestor_offset(tree, id, axis) else { continue };
        let offset = match align {
            ScrollAlign::Start => at - base_px * 0.5,
            ScrollAlign::Nearest => {
                let (view, size) = (along(axis, tree.laid_out_size(ancestor)), along(axis, tree.laid_out_size(id)));
                let from = tree.scroll_state(ancestor, axis).map_or(0.0, |state| state.target);
                if at < from || size > view { at } else { from.max(at + size - view) }
            }
        };
        set_scroll(tree, ancestor, axis, offset, smooth, reveal);
        if smooth && axis == Axis::Y && matches!(align, ScrollAlign::Start) && let Some(state) = tree.scroll_state_mut(ancestor, axis) {
            state.seek = Some((id, base_px * 0.5));
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn scroll_to(tree: &mut Tree, fonts: &mut FontRegistry, base_px: f32, id: NodeId, axis: Axis, offset: f32, smooth: bool, reveal: bool) {
    let to_end = axis == Axis::Y && offset >= tree.scroll_max(id, axis);
    if to_end
        && let Some(last) = tree.last_row(id)
        && tree.measure_rows_around(id, last, fonts)
    {
        tree.flush_layout(fonts, base_px);
    }
    let offset = if to_end { tree.scroll_max(id, axis) } else { offset };
    set_scroll(tree, id, axis, offset, smooth, reveal);
    if to_end && let Some(zoomed) = tree.zoom_box_of(id) {
        tree.pan_by(zoomed, axis, f32::MAX);
    }
}

fn pan_into_view(tree: &mut Tree, id: NodeId, align: ScrollAlign, margin: f32) {
    let mut inner = id;
    while let Some(zoomed) = tree.parent(inner).and_then(|parent| tree.zoom_box_of(parent)) {
        let Some(rect) = tree.rect(id) else { return };
        for axis in Axis::BOTH {
            let still_to_scroll: f32 = tree
                .ancestry(id)
                .into_iter()
                .skip(1)
                .take_while(|&at| at != zoomed)
                .filter(|&at| tree.scrolls(at, axis))
                .filter_map(|at| tree.scroll_state(at, axis).map(|state| state.target - state.position))
                .sum();
            let (start, size) = along_rect(axis, rect);
            let start = start - still_to_scroll;
            let (from, shown) = along_rect(axis, tree.window_of(zoomed));
            let delta = match (axis, align) {
                (Axis::Y, ScrollAlign::Start) => start - margin / tree.lens_inside(zoomed).scale - from,
                _ if start < from || size > shown => if axis == Axis::X && size > shown { 0.0 } else { start - from },
                _ => (start + size - from - shown).max(0.0),
            };
            tree.pan_by(zoomed, axis, delta);
        }
        inner = zoomed;
    }
}

fn scroll_ancestor_offset(tree: &Tree, id: NodeId, axis: Axis) -> Option<(NodeId, f32)> {
    let mut current = tree.parent(id);
    while let Some(ancestor) = current {
        current = tree.parent(ancestor);
        if tree.scrolls(ancestor, axis) && tree.scroll_max(ancestor, axis) > 0.0 {
            let at = match axis {
                Axis::Y => tree.content_y(id, ancestor)?,
                Axis::X => tree.content_x(id, ancestor)?,
            };
            return Some((ancestor, at));
        }
    }
    None
}

fn tick_scroll(tree: &mut Tree, id: NodeId, axis: Axis, profile: &dyn ScrollProfile, delta: f32) {
    let max = tree.scroll_max(id, axis);
    if let Some(state) = tree.scroll_state_mut(id, axis) {
        let before = state.position;
        state.tick(profile, delta, max);
        if state.position != before {
            tree.invalidate(id, Invalidation::Place);
        }
    }
}

fn scroll_by(tree: &mut Tree, id: NodeId, axis: Axis, delta: f32, reveal: bool) {
    let delta = match tree.zoom_box_of(id) {
        Some(zoomed) => tree.pan_by(zoomed, axis, delta),
        None => delta,
    };
    if let Some(position) = tree.scroll_state(id, axis).map(|state| state.position) {
        set_scroll(tree, id, axis, position + delta, false, reveal);
    }
}

fn set_scroll(tree: &mut Tree, id: NodeId, axis: Axis, offset: f32, smooth: bool, reveal: bool) {
    let offset = offset.clamp(0.0, tree.scroll_max(id, axis));
    let view = tree.rect(id).map_or(0.0, |r| along_rect(axis, r).1);
    if let Some(state) = tree.scroll_state_mut(id, axis) {
        let moves = state.position != offset || state.target != offset;
        state.reveal = reveal;
        if smooth {
            if (offset - state.position).abs() > view {
                state.position = offset - view.copysign(offset - state.position);
                tree.invalidate(id, Invalidation::Place);
            }
            let Some(state) = tree.scroll_state_mut(id, axis) else { return };
            state.set_target(offset);
        } else {
            state.position = offset;
            state.set_target(offset);
            tree.invalidate(id, Invalidation::Place);
        }
        if reveal && moves {
            tree.touch_bar(id, axis);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desc::Desc;
    use crate::style::{Dimension, Inset, Layout, Overflow, Position, Style};

    fn uneven_list(heights: &[f32]) -> (Tree, FontRegistry, NodeId) {
        let mut tree = Tree::new((40.0, 100.0));
        let row = |(i, &height): (usize, &f32)| Desc { style: Style { height: Dimension::Px(height), ..Style::default() }, key: Some(format!("row{i}")), ..Desc::default() };
        tree.reconcile(Desc {
            children: vec![Desc {
                style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, gap: 3.0, ..Style::default() },
                key: Some("list".into()),
                children: heights.iter().enumerate().map(row).collect(),
                ..Desc::default()
            }],
            ..Desc::default()
        });
        let mut fonts = FontRegistry::bundled();
        tree.flush_layout(&mut fonts, 16.0);
        let list = tree.find("list").unwrap();
        (tree, fonts, list)
    }

    fn uneven_heights() -> Vec<f32> {
        (0..200).map(|i| if i < 100 { 10.0 } else { 20.0 + (i * 37 % 70) as f32 }).collect()
    }

    fn shown_at(tree: &Tree, list: NodeId, row: usize) -> (f32, f32) {
        let id = tree.find(&format!("row{row}")).unwrap();
        let top = tree.content_y(id, list).unwrap() - tree.scroll_state(list, Axis::Y).unwrap().position;
        (top, top + tree.rect(id).unwrap().h)
    }

    #[test]
    fn a_glide_to_a_node_lands_on_it_when_content_between_grows_on_the_way() {
        let row = |page: f32| {
            let part = |key: &str, height: f32| Desc { style: Style { height: Dimension::Px(height), flex_shrink: 0.0, ..Style::default() }, key: Some(key.into()), text: Some("words".into()), ..Desc::default() };
            let mut children = vec![part("before", 60.0), part("wanted", 20.0), part("page", page)];
            children.extend((0..30).map(|i| part(&format!("line{i}"), 20.0)));
            Desc {
                children: vec![Desc {
                    style: Style { width: Dimension::Px(200.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, ..Style::default() },
                    key: Some("list".into()),
                    children: vec![Desc { style: Style { flex_direction: crate::style::FlexDirection::Column, ..Style::default() }, key: Some("row".into()), children, ..Desc::default() }],
                    ..Desc::default()
                }],
                ..Desc::default()
            }
        };
        let mut tree = Tree::new((200.0, 100.0));
        tree.reconcile(row(20.0));
        let mut fonts = FontRegistry::bundled();
        tree.flush_layout(&mut fonts, 16.0);
        let (list, wanted) = (tree.find("list").unwrap(), tree.find("wanted").unwrap());
        set_scroll(&mut tree, list, Axis::Y, 120.0, false, false);
        tree.flush_layout(&mut fonts, 16.0);
        scroll_into_view(&mut tree, &mut fonts, 16.0, wanted, ScrollAlign::Start, true, false);
        tree.reconcile(row(700.0));
        tree.flush_layout(&mut fonts, 16.0);
        let state = tree.scroll_state(list, Axis::Y).unwrap();
        assert_eq!((state.position, state.target), (800.0, 52.0), "the screen holds still and the glide still heads for the node");
    }

    fn measure_everything(tree: &mut Tree, fonts: &mut FontRegistry) {
        while tree.rows_pending() {
            tree.catch_up_rows(fonts, Instant::now() + Duration::from_millis(50));
            tree.flush_layout(fonts, 16.0);
        }
    }

    #[test]
    fn scrolling_past_the_end_of_a_list_with_unmeasured_rows_lands_on_the_last_row() {
        let (mut tree, mut fonts, list) = uneven_list(&uneven_heights());
        assert!(tree.rows_pending());
        scroll_to(&mut tree, &mut fonts, 16.0, list, Axis::Y, 1e9, false, false);
        tree.flush_layout(&mut fonts, 16.0);
        assert_eq!(shown_at(&tree, list, 199).1, 100.0);
        measure_everything(&mut tree, &mut fonts);
        assert_eq!(shown_at(&tree, list, 199).1, 100.0, "measuring the other rows does not move it");
    }

    #[test]
    fn scrolling_a_row_into_view_lands_on_it_before_the_rows_above_are_measured() {
        for row in [0, 1, 40, 99, 100, 101, 150, 198, 199] {
            for align in [ScrollAlign::Start, ScrollAlign::Nearest] {
                let (mut tree, mut fonts, list) = uneven_list(&uneven_heights());
                let id = tree.find(&format!("row{row}")).unwrap();
                scroll_into_view(&mut tree, &mut fonts, 16.0, id, align, false, false);
                tree.flush_layout(&mut fonts, 16.0);
                let (top, bottom) = shown_at(&tree, list, row);
                assert!(top >= -0.01 && bottom <= 100.01, "row {row} {align:?} shown at {top}..{bottom}");
                measure_everything(&mut tree, &mut fonts);
                let (after, _) = shown_at(&tree, list, row);
                assert!((after - top).abs() < 0.01, "row {row} {align:?} moved from {top} to {after}");
            }
        }
    }

    #[test]
    fn the_nearest_alignment_moves_only_as_far_as_needed() {
        let (mut tree, mut fonts, list) = uneven_list(&[20.0; 50]);
        let mut reveal = |tree: &mut Tree, row: usize| {
            let id = tree.find(&format!("row{row}")).unwrap();
            scroll_into_view(tree, &mut fonts, 16.0, id, ScrollAlign::Nearest, false, false);
            tree.flush_layout(&mut fonts, 16.0);
            tree.scroll_state(list, Axis::Y).unwrap().position
        };
        assert_eq!(reveal(&mut tree, 10), 150.0, "a row below lands at the bottom");
        assert_eq!(reveal(&mut tree, 8), 150.0, "a visible row does not scroll");
        assert_eq!(reveal(&mut tree, 2), 46.0, "a row above lands at the top");
    }

    #[test]
    fn a_smooth_scroll_to_a_far_target_starts_a_viewport_away_from_it() {
        let mut tree = crate::tree::Tree::new((40.0, 100.0));
        let row = |i: usize| Desc { style: Style { height: Dimension::Px(20.0), ..Style::default() }, key: Some(format!("row{i}")), ..Desc::default() };
        tree.reconcile(Desc {
            children: vec![Desc {
                style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, ..Style::default() },
                key: Some("list".into()),
                children: (0..100).map(row).collect(),
                ..Desc::default()
            }],
            ..Desc::default()
        });
        let mut fonts = crate::fonts::FontRegistry::bundled();
        tree.flush_layout(&mut fonts, 16.0);
        let list = tree.find("list").unwrap();
        set_scroll(&mut tree, list, Axis::Y, 1900.0, true, false);
        let state = tree.scroll_state(list, Axis::Y).unwrap();
        assert_eq!((state.position, state.target), (1800.0, 1900.0));
        set_scroll(&mut tree, list, Axis::Y, 1850.0, true, false);
        assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 1800.0, "near targets animate the whole way");
    }

    #[test]
    fn a_scroll_box_reports_its_extent_changing_under_a_still_offset() {
        let mut tree = crate::tree::Tree::new((40.0, 100.0));
        let row = |i: usize| Desc { style: Style { height: Dimension::Px(20.0), flex_shrink: 0.0, ..Style::default() }, key: Some(format!("row{i}")), ..Desc::default() };
        let rows = |count: usize| Desc {
            children: vec![Desc {
                style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, flex_direction: crate::style::FlexDirection::Column, ..Style::default() },
                key: Some("box".into()),
                scroll_events: true,
                children: (0..count).map(row).collect(),
                ..Desc::default()
            }],
            ..Desc::default()
        };
        let mut fonts = crate::fonts::FontRegistry::bundled();
        tree.reconcile(rows(3));
        tree.flush_layout(&mut fonts, 16.0);
        let scroller = tree.find("box").unwrap();
        assert!(tree.take_scroll_emit(scroller).is_none(), "content that fits reports nothing");
        tree.reconcile(rows(8));
        tree.flush_layout(&mut fonts, 16.0);
        let grown = tree.take_scroll_emit(scroller).expect("growing past the viewport is reported");
        assert_eq!((grown.offset, grown.max), (0.0, 60.0));
        assert!(tree.take_scroll_emit(scroller).is_none(), "an unchanged extent is reported once");
        tree.reconcile(rows(3));
        tree.flush_layout(&mut fonts, 16.0);
        let shrunk = tree.take_scroll_emit(scroller).expect("shrinking back inside the viewport is reported");
        assert_eq!((shrunk.offset, shrunk.max), (0.0, 0.0));
    }

    #[test]
    fn a_wheel_tick_that_lands_the_running_animation_records_the_new_offset() {
        let mut tree = crate::tree::Tree::new((40.0, 100.0));
        let row = |i: usize| Desc { style: Style { height: Dimension::Px(20.0), flex_shrink: 0.0, ..Style::default() }, key: Some(format!("row{i}")), ..Desc::default() };
        tree.reconcile(Desc {
            children: vec![Desc {
                style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, flex_direction: crate::style::FlexDirection::Column, ..Style::default() },
                key: Some("box".into()),
                children: (0..20).map(row).collect(),
                ..Desc::default()
            }],
            ..Desc::default()
        });
        let mut fonts = crate::fonts::FontRegistry::bundled();
        tree.flush_layout(&mut fonts, 16.0);
        let scroller = tree.find("box").unwrap();
        let max = tree.scroll_max(scroller, Axis::Y);
        tree.scroll_state_mut(scroller, Axis::Y).unwrap().set_target(max);
        tree.touch_bar(scroller, Axis::Y);
        while tree.step_bar(scroller, Axis::Y, true, 0.05, Instant::now()) {}
        assert!(tree.bar_opacity(scroller, Axis::Y) > 0.0);
        let scene = crate::record::record_changes(&mut tree, &fonts, &crate::scene::Scene::default(), true).scene;
        let notch = crate::scroll::profiles::Notch { rows: 3.0, tau: 0.05 };
        tick_scroll(&mut tree, scroller, Axis::Y, &notch, 20.0);
        assert_eq!(tree.scroll_state(scroller, Axis::Y).unwrap().position, max, "the tick lands the running animation at its target");
        tree.flush_layout(&mut fonts, 16.0);
        let kept = crate::record::record_changes(&mut tree, &fonts, &scene, false).scene;
        assert!(kept == crate::record::record_scene(&tree, &fonts), "the landed offset is recorded");
    }

    #[test]
    fn scrolls_by_add_up_from_where_the_list_is() {
        let mut tree = crate::tree::Tree::new((40.0, 100.0));
        let row = |i: usize| Desc { style: Style { height: Dimension::Px(20.0), ..Style::default() }, key: Some(format!("row{i}")), ..Desc::default() };
        tree.reconcile(Desc {
            children: vec![Desc {
                style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, ..Style::default() },
                key: Some("list".into()),
                children: (0..10).map(row).collect(),
                ..Desc::default()
            }],
            ..Desc::default()
        });
        let mut fonts = crate::fonts::FontRegistry::bundled();
        tree.flush_layout(&mut fonts, 16.0);
        let list = tree.find("list").unwrap();
        set_scroll(&mut tree, list, Axis::Y, 30.0, false, false);
        scroll_by(&mut tree, list, Axis::Y, 25.0, false);
        scroll_by(&mut tree, list, Axis::Y, 25.0, false);
        assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 80.0);
        scroll_by(&mut tree, list, Axis::Y, 500.0, false);
        assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 100.0, "stops at the end");
    }

    #[test]
    fn scrolling_into_view_reaches_sideways_scrollers_too() {
        let mut tree = crate::tree::Tree::new((100.0, 50.0));
        let cell = |i: usize| Desc { style: Style { width: Dimension::Px(40.0), height: Dimension::Px(20.0), flex_shrink: 0.0, ..Style::default() }, key: Some(format!("cell{i}")), ..Desc::default() };
        tree.reconcile(Desc {
            children: vec![Desc {
                style: Style { width: Dimension::Px(100.0), overflow_x: Overflow::Scroll, ..Style::default() },
                key: Some("strip".into()),
                children: (0..10).map(cell).collect(),
                ..Desc::default()
            }],
            ..Desc::default()
        });
        let mut fonts = crate::fonts::FontRegistry::bundled();
        tree.flush_layout(&mut fonts, 16.0);
        let strip = tree.find("strip").unwrap();
        assert_eq!(tree.scroll_max(strip, Axis::X), 300.0);
        let target = tree.find("cell6").unwrap();
        assert_eq!(scroll_ancestor_offset(&tree, target, Axis::X), Some((strip, 240.0)));
        assert_eq!(scroll_ancestor_offset(&tree, target, Axis::Y), None, "nothing scrolls down here");
        set_scroll(&mut tree, strip, Axis::X, 200.0, false, false);
        tree.flush_layout(&mut fonts, 16.0);
        assert_eq!(tree.rect(target).unwrap().x, 40.0);
        scroll_by(&mut tree, strip, Axis::X, 500.0, false);
        assert_eq!(tree.scroll_state(strip, Axis::X).unwrap().position, 300.0, "stops at the end");
    }

    #[test]
    fn rails_keep_a_leaning_gesture_on_its_axis_and_let_a_diagonal_one_through() {
        let now = Instant::now();
        let mut rails = Rails::default();
        assert_eq!(rails.steer((1.0, 5.0), now), (0.0, 5.0));
        assert_eq!(rails.steer((4.0, 10.0), now), (0.0, 10.0), "locked once the gesture has a direction");
        let later = now + GESTURE_GAP * 2;
        assert_eq!(rails.steer((8.0, 8.0), later), (8.0, 8.0), "a new gesture decides again");
        assert_eq!(rails.steer((1.0, 9.0), later), (1.0, 9.0), "a diagonal gesture moves both ways");
    }

    #[test]
    fn a_gesture_keeps_scrolling_what_it_started_over() {
        let list = |key: &str, overlay: bool| Desc {
            style: Style {
                width: Dimension::Px(40.0),
                height: Dimension::Px(100.0),
                overflow: Overflow::Scroll,
                position: if overlay { Position::Absolute } else { Position::Flow },
                inset: if overlay { Inset::top_left(0.0, 0.0) } else { Inset::default() },
                ..Style::default()
            },
            key: Some(key.into()),
            children: vec![Desc { style: Style { height: Dimension::Px(400.0), ..Style::default() }, ..Desc::default() }],
            ..Desc::default()
        };
        let page = |children: Vec<Desc>| Desc { children, ..Desc::default() };
        let mut tree = crate::tree::Tree::new((40.0, 100.0));
        let mut fonts = crate::fonts::FontRegistry::bundled();
        tree.reconcile(page(vec![list("transcript", false)]));
        tree.flush_layout(&mut fonts, 16.0);
        let transcript = tree.find("transcript").unwrap();
        let now = Instant::now();
        let mut latch = Latch::default();
        assert_eq!(latch.target(&tree, 0, None, (20.0, 50.0), Axis::Y, now), Some(transcript));

        tree.reconcile(page(vec![list("transcript", false), list("menu", true)]));
        tree.flush_layout(&mut fonts, 16.0);
        let menu = tree.find("menu").unwrap();
        assert_eq!(tree.scroller_at(20.0, 50.0, Axis::Y), Some(menu), "the menu opened under the pointer");
        let momentum = now + GESTURE_GAP / 2;
        assert_eq!(latch.target(&tree, 0, None, (20.0, 50.0), Axis::Y, momentum), Some(transcript), "momentum stays on the transcript");
        assert_eq!(latch.target(&tree, 0, None, (20.0, 50.0), Axis::Y, momentum), Some(transcript));

        let next = momentum + GESTURE_GAP * 2;
        assert_eq!(latch.target(&tree, 0, None, (20.0, 50.0), Axis::Y, next), Some(menu), "a new gesture scrolls the menu");

        tree.reconcile(page(vec![list("transcript", false)]));
        tree.flush_layout(&mut fonts, 16.0);
        assert_eq!(latch.target(&tree, 0, None, (20.0, 50.0), Axis::Y, next), None, "the menu closed mid-gesture");
        assert_eq!(latch.target(&tree, 1, None, (20.0, 50.0), Axis::Y, next + GESTURE_GAP * 2), Some(transcript));
        assert_eq!(latch.target(&tree, 0, None, (20.0, 50.0), Axis::Y, next + GESTURE_GAP * 2), None, "another view mid-gesture");
    }

    #[test]
    fn moving_the_pointer_ends_a_wheel_gesture_but_not_trackpad_momentum() {
        let pane = |key: &str| Desc {
            style: Style { width: Dimension::Px(50.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, ..Style::default() },
            key: Some(key.into()),
            children: vec![Desc { style: Style { height: Dimension::Px(400.0), ..Style::default() }, ..Desc::default() }],
            ..Desc::default()
        };
        let mut tree = crate::tree::Tree::new((100.0, 100.0));
        tree.reconcile(Desc { style: Style { flex_direction: crate::style::FlexDirection::Row, ..Style::default() }, children: vec![pane("list"), pane("details")], ..Desc::default() });
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
        let (list, details) = (tree.find("list").unwrap(), tree.find("details").unwrap());
        let now = Instant::now();
        let mut latch = Latch::default();
        assert_eq!(latch.target(&tree, 0, Some((25.0, 50.0)), (25.0, 50.0), Axis::Y, now), Some(list));
        assert_eq!(latch.target(&tree, 0, Some((26.0, 51.0)), (26.0, 51.0), Axis::Y, now), Some(list), "a pointer that barely moves keeps the gesture");
        assert_eq!(latch.target(&tree, 0, Some((75.0, 50.0)), (75.0, 50.0), Axis::Y, now), Some(details), "the wheel follows the pointer to the other pane");
        let mut momentum = Latch::default();
        assert_eq!(momentum.target(&tree, 0, None, (25.0, 50.0), Axis::Y, now), Some(list));
        assert_eq!(momentum.target(&tree, 0, None, (75.0, 50.0), Axis::Y, now), Some(list), "trackpad momentum stays put until a new swipe begins");
    }

    #[test]
    fn shift_turns_only_a_straight_wheel_sideways() {
        let shift = Mods { shift: true, ..Mods::default() };
        assert_eq!(sideways((0.0, 12.0), shift), (12.0, 0.0));
        assert_eq!(sideways((3.0, 12.0), shift), (3.0, 12.0));
        assert_eq!(sideways((0.0, 12.0), Mods::default()), (0.0, 12.0));
    }

    #[test]
    fn only_revealing_scrolls_that_move_show_the_bar() {
        let mut tree = crate::tree::Tree::new((40.0, 100.0));
        let row = |i: usize| Desc { style: Style { height: Dimension::Px(20.0), ..Style::default() }, key: Some(format!("row{i}")), ..Desc::default() };
        tree.reconcile(Desc {
            children: vec![Desc {
                style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, ..Style::default() },
                key: Some("list".into()),
                children: (0..20).map(row).collect(),
                ..Desc::default()
            }],
            ..Desc::default()
        });
        let mut fonts = crate::fonts::FontRegistry::bundled();
        tree.flush_layout(&mut fonts, 16.0);
        let list = tree.find("list").unwrap();
        let shown = |tree: &crate::tree::Tree| tree.get(list).unwrap().bar.last_move.is_some();
        set_scroll(&mut tree, list, Axis::Y, 300.0, false, false);
        scroll_by(&mut tree, list, Axis::Y, -40.0, false);
        set_scroll(&mut tree, list, Axis::Y, 0.0, false, false);
        assert!(!shown(&tree));
        set_scroll(&mut tree, list, Axis::Y, 0.0, false, true);
        assert!(!shown(&tree), "a scroll that goes nowhere");
        scroll_by(&mut tree, list, Axis::Y, 60.0, true);
        assert!(shown(&tree));
    }
}
