use super::{Invalidation, NodeId, PxRect, Tree};
use crate::scroll::{Axis, ScrollProfile};
use crate::zoom::Lens;

const NEARLY_UNZOOMED: f32 = 1.001;
const POINTER_GRAIN: f32 = 64.0;

impl Tree {
    pub(crate) fn cells(&self) -> bool {
        self.lattice != (1.0, 1.0)
    }

    pub fn any_zoomed(&self) -> bool {
        !self.zoomed.is_empty()
    }

    pub(crate) fn zoomed_boxes(&self) -> Vec<NodeId> {
        self.zoomed.iter().copied().collect()
    }

    pub fn zoom_of(&self, id: NodeId) -> Option<crate::zoom::Zoom> {
        self.get(id)?.zoomed()
    }

    pub(crate) fn zoom_box_of(&self, id: NodeId) -> Option<NodeId> {
        if self.zoomed.is_empty() {
            return None;
        }
        self.ancestry(id).into_iter().find(|&at| self.node(at).zoomed().is_some())
    }

    pub(crate) fn within(&self, id: NodeId, ancestor: NodeId) -> bool {
        self.ancestry(id).contains(&ancestor)
    }

    pub(crate) fn lens_of(&self, id: NodeId) -> Lens {
        self.get(id).and_then(|node| node.parent).and_then(|parent| self.zoom_box_of(parent)).map_or(Lens::NONE, |zoomed| self.lens_inside(zoomed))
    }

    pub(crate) fn lens_inside(&self, zoomed: NodeId) -> Lens {
        let Some(node) = self.get(zoomed) else { return Lens::NONE };
        let outer = self.lens_of(zoomed);
        node.zoomed().map_or(outer, |zoom| outer.over(zoom.onto(node.abs)))
    }

    fn aim_lens(&self) -> Lens {
        self.aimed_box().map_or(Lens::NONE, |zoomed| self.lens_inside(zoomed))
    }

    pub(crate) fn aimed_box(&self) -> Option<NodeId> {
        self.aim.and_then(|id| self.zoom_box_of(id))
    }

    pub fn aim(&mut self, point: (f32, f32)) {
        self.aim = None;
        if self.zoomed.is_empty() {
            return;
        }
        let hit = self.nodes_at(point.0, point.1).into_iter().find(|&id| self.node(id).resolved.hit_testable);
        self.aim = hit.and_then(|id| self.zoom_box_of(id));
    }

    pub(crate) fn aimed(&self, point: (f32, f32)) -> (f32, f32) {
        match self.aim_lens() {
            Lens::NONE => point,
            lens => lens.back(point),
        }
    }

    pub(crate) fn on_screen(&self, point: (f32, f32)) -> (f32, f32) {
        match self.aim_lens() {
            Lens::NONE => point,
            lens => {
                let (x, y) = lens.point(point);
                ((x * POINTER_GRAIN).round() / POINTER_GRAIN, (y * POINTER_GRAIN).round() / POINTER_GRAIN)
            }
        }
    }

    pub(crate) fn beside(&self, id: NodeId, point: (f32, f32)) -> (f32, f32) {
        self.through(point, |tree| tree.lens_of(id))
    }

    pub(crate) fn inside(&self, id: NodeId, point: (f32, f32)) -> (f32, f32) {
        self.through(point, |tree| tree.lens_inside(id))
    }

    fn through(&self, point: (f32, f32), lens: impl FnOnce(&Tree) -> Lens) -> (f32, f32) {
        if self.zoomed.is_empty() {
            return point;
        }
        let (from, to) = (self.aim_lens(), lens(self));
        if from == to { point } else { to.back(self.on_screen(point)) }
    }

    pub(crate) fn over(&self, id: NodeId, point: (f32, f32)) -> bool {
        let Some(node) = self.get(id) else { return false };
        let (x, y) = self.beside(id, point);
        if !node.visible.contains(x, y) {
            return false;
        }
        let around = if self.zoomed.is_empty() { None } else { node.parent.and_then(|parent| self.zoom_box_of(parent)) };
        around.is_none_or(|zoomed| self.over(zoomed, point))
    }

    pub(crate) fn screen_rect(&self, id: NodeId) -> Option<PxRect> {
        let node = self.get(id)?;
        let mut rect = self.lens_of(id).rect(node.visible);
        let mut around = node.parent.and_then(|parent| self.zoom_box_of(parent));
        while let Some(zoomed) = around {
            rect = rect.intersect(self.lens_of(zoomed).rect(self.node(zoomed).visible));
            around = self.node(zoomed).parent.and_then(|parent| self.zoom_box_of(parent));
        }
        Some(rect)
    }

    pub(crate) fn zoomable_at(&self, point: (f32, f32)) -> Option<NodeId> {
        if self.cells() {
            return None;
        }
        self.hit_path(point.0, point.1).into_iter().find(|&id| self.node(id).style.pinch_zoom.is_some_and(|max| max > 1.0))
    }

    pub fn zoom_about(&mut self, id: NodeId, point: (f32, f32), factor: f32) {
        let (x, y) = self.lens_of(id).back(point);
        let node = self.node(id);
        let max = node.style.pinch_zoom.unwrap_or(1.0).max(1.0);
        let (from, area) = (node.zoom, node.abs);
        let to = (from * factor).clamp(1.0, max);
        let to = if to < NEARLY_UNZOOMED || !to.is_finite() { 1.0 } else { to };
        if to == from {
            return;
        }
        let kept = |pan: f32, at: f32| pan + at / from - at / to;
        let (pan_x, pan_y) = (kept(node.pan_x.position, x - area.x), kept(node.pan.position, y - area.y));
        let node = self.node_mut(id);
        node.zoom = to;
        for (axis, pan) in [(Axis::X, pan_x), (Axis::Y, pan_y)] {
            let state = node.pan_on_mut(axis);
            state.position = pan;
            state.set_target(pan);
        }
        node.keep_pan_inside();
        self.zoom_changed(id, from);
    }

    pub(super) fn limit_zoom(&mut self, id: NodeId) {
        let cells = self.cells();
        let node = self.node_mut(id);
        let max = if cells { 1.0 } else { node.style.pinch_zoom.unwrap_or(1.0).max(1.0) };
        let from = node.zoom;
        if from <= max {
            return;
        }
        node.zoom = max;
        node.keep_pan_inside();
        self.zoom_changed(id, from);
    }

    fn zoom_changed(&mut self, id: NodeId, from: f32) {
        let zoomed = self.node(id).zoom > 1.0;
        if zoomed != (from > 1.0) {
            if zoomed {
                self.zoomed.insert(id);
            } else {
                self.zoomed.remove(&id);
            }
            self.touched.insert(id);
            self.invalidate(id, Invalidation::Place);
        }
        self.panned(id);
    }

    fn panned(&mut self, id: NodeId) {
        self.placements += 1;
        self.invalidate(id, Invalidation::Paint);
    }

    pub(crate) fn pan_by(&mut self, id: NodeId, axis: Axis, delta: f32) -> f32 {
        let node = self.node_mut(id);
        let max = node.pan_max(axis);
        let state = node.pan_on_mut(axis);
        let from = state.position;
        let to = (from + delta).clamp(0.0, max);
        state.position = to;
        state.set_target(to);
        if to != from {
            self.panned(id);
        }
        delta - (to - from)
    }

    pub(crate) fn tick_pan(&mut self, id: NodeId, axis: Axis, profile: &dyn ScrollProfile, delta: f32) -> bool {
        let node = self.node_mut(id);
        let max = node.pan_max(axis);
        let state = node.pan_on_mut(axis);
        let room = if delta < 0.0 { state.target > 0.0 } else { state.target < max };
        if room {
            state.tick(profile, delta, max);
            self.panned(id);
        }
        room
    }

    pub(crate) fn step_pans(&mut self, profile: &dyn ScrollProfile, dt: f32) {
        for id in self.zoomed_boxes() {
            for axis in Axis::BOTH {
                let node = self.node_mut(id);
                let max = node.pan_max(axis);
                if node.pan_on_mut(axis).step(profile, dt, max) {
                    self.panned(id);
                }
            }
        }
    }

    pub(crate) fn panning(&self) -> bool {
        self.zoomed.iter().any(|&id| Axis::BOTH.iter().any(|&axis| !self.node(id).pan_on(axis).settled()))
    }

    pub(crate) fn pan_room(&self, id: NodeId, axis: Axis) -> (f32, f32) {
        let node = self.node(id);
        let position = node.pan_on(axis).position;
        (position, (node.pan_max(axis) - position).max(0.0))
    }

    pub(crate) fn window_of(&self, id: NodeId) -> PxRect {
        let node = self.node(id);
        let zoom = node.zoomed().unwrap_or(crate::zoom::Zoom { scale: 1.0, x: 0.0, y: 0.0 });
        PxRect { x: node.abs.x + zoom.x, y: node.abs.y + zoom.y, w: node.abs.w / zoom.scale, h: node.abs.h / zoom.scale }
    }
}
