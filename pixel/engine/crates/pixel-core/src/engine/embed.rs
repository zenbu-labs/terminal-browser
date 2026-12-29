use std::io;

use super::{Engine, EngineEvent};
use crate::surfaces::Rect;
use crate::input::{Mouse, MouseButton, MouseKind};
use crate::tree::PxRect;

pub(super) fn offset(rect: Rect, abs: PxRect, visible: PxRect) -> Rect {
    let moved = PxRect {
        x: abs.x + rect.x as f32,
        y: abs.y + rect.y as f32,
        w: rect.w as f32,
        h: rect.h as f32,
    };
    let shown = moved.intersect(visible);
    if shown.is_empty() { Rect::default() } else { Rect::covering(shown) }
}

impl Engine {
    pub fn ingest_surface(
        &mut self,
        surface: u32,
        width: u32,
        height: u32,
        bgra: &[u8],
        stride: usize,
        damage: Option<&[Rect]>,
        scroll_tree: Option<std::sync::Arc<crate::surfaces::ScrollTree>>,
    ) -> io::Result<usize> {
        let row_bytes = width as usize * 4;
        if width == 0 || height == 0 || stride < row_bytes || bgra.len() < stride * height as usize {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "surface dimensions do not match its pixels",
            ));
        }
        let incoming: u64 = damage.map_or(u64::from(width) * u64::from(height), |rects| {
            rects.iter().map(|r| r.clamped(width, height).area()).sum()
        });
        crate::profiler::count("surface.damage_px", || incoming);
        let cpu = crate::profiler::cpu_us();
        let first = crate::surfaces::with(surface, |_| ()).is_none();
        let update = crate::profiler::span("surface.convert", || {
            crate::surfaces::write_with_scroll(surface, width, height, damage, bgra, stride, scroll_tree)
        });
        let changed = update.changed;
        if let Some((thread_before, _)) = cpu
            && let Some((thread_after, _)) = crate::profiler::cpu_us()
        {
            crate::profiler::count("cpu.convert_thread_us", || thread_after - thread_before);
        }
        crate::profiler::count("surface.rows", || changed.iter().map(|r| u64::from(r.h)).sum());
        crate::profiler::count("surface.changed_px", || changed.iter().map(|r| r.area()).sum());
        if first {
            for view in &mut self.comp.views {
                view.tree.invalidate_surface(surface);
            }
        }
        self.damage_surface_views(surface, &changed, update.shift, (width, height));
        Ok(row_bytes * height as usize)
    }

    pub fn surface_draw_size(&self, surface: u32) -> Option<(u32, u32)> {
        self.comp
            .active_views()
            .into_iter()
            .flat_map(|view| self.comp.views[view].tree.surface_rects(surface))
            .filter(|(_, visible)| visible.w > 0.0 && visible.h > 0.0)
            .map(|(abs, _)| (abs.w.round() as u32, abs.h.round() as u32))
            .filter(|&(w, h)| w > 0 && h > 0)
            .max_by_key(|&(w, h)| u64::from(w) * u64::from(h))
    }

    pub fn delete_surface(&mut self, surface: u32) -> io::Result<()> {
        crate::surfaces::remove(surface);
        for view in &mut self.comp.views {
            view.tree.invalidate_surface(surface);
        }
        Ok(())
    }

    fn damage_surface_views(&mut self, surface: u32, parts: &[Rect], shift: Option<crate::surfaces::SurfaceShift>, size: (u32, u32)) {
        let (surface_w, surface_h) = size;
        for view in self.comp.active_views() {
            let view_size = self.comp.views[view].size;
            let pending = self.comp.views[view].has_surface_shift(surface);
            let busy = !self.comp.views[view].damage_parts.is_empty()
                || !self.comp.views[view].surface_shifts.is_empty()
                || self.comp.views[view].tree.dirty();
            let tree = &self.comp.views[view].tree;
            let mut mapped: Vec<Rect> = Vec::new();
            let mut whole_node = false;
            let mut shift_rects: Vec<crate::surfaces::SurfaceShift> = Vec::new();
            let zoomed = tree.any_zoomed();
            let stale = busy && shift.is_some();
            let (top_radius, bottom_radius) = tree.surface_corner_radius(surface);
            for (abs, visible) in tree.surface_rects(surface) {
                let aligned = abs.w == surface_w as f32
                    && abs.h == surface_h as f32
                    && abs.x.fract() == 0.0
                    && abs.y.fract() == 0.0
                    && visible.x.fract() == 0.0
                    && visible.y.fract() == 0.0
                    && visible.w.fract() == 0.0
                    && visible.h.fract() == 0.0;
                if abs.w.round() as u32 != surface_w || abs.h.round() as u32 != surface_h {
                    whole_node = true;
                    continue;
                }
                let whole_rect = offset(Rect::sized(surface_w, surface_h), abs, visible).clamped(view_size.0, view_size.1);
                if pending && !whole_rect.is_empty() {
                    mapped.push(whole_rect);
                }
                if shift.is_some() && (zoomed || stale) {
                    whole_node = true;
                }
                if let Some(s) = shift
                    && !pending
                    && !zoomed
                    && !stale
                {
                    if !aligned {
                        whole_node = true;
                    } else if !whole_rect.is_empty() {
                        shift_rects.push(crate::surfaces::SurfaceShift { rect: whole_rect, dy: s.dy });
                        let top = (top_radius.ceil() as u32).min(whole_rect.h);
                        let bottom = (bottom_radius.ceil() as u32).min(whole_rect.h);
                        if top > 0 {
                            mapped.push(Rect { h: top, ..whole_rect });
                            let moved = Rect { y: whole_rect.y.saturating_add_signed(s.dy), h: top, ..whole_rect };
                            let clipped = Rect { x: moved.x, y: moved.y.max(whole_rect.y), w: moved.w, h: 0 };
                            let end = (moved.y + moved.h).min(whole_rect.y + whole_rect.h);
                            if end > clipped.y {
                                mapped.push(Rect { h: end - clipped.y, ..clipped });
                            }
                        }
                        if bottom > 0 {
                            mapped.push(Rect { y: whole_rect.y + whole_rect.h - bottom, h: bottom, ..whole_rect });
                            let moved_y = whole_rect.y + whole_rect.h - bottom;
                            let moved_y = moved_y.saturating_add_signed(s.dy);
                            let top = moved_y.max(whole_rect.y);
                            let end = (moved_y + bottom).min(whole_rect.y + whole_rect.h);
                            if end > top {
                                mapped.push(Rect { y: top, h: end - top, ..whole_rect });
                            }
                        }
                    }
                }
                for &part in parts {
                    let rect = offset(part, abs, visible).clamped(view_size.0, view_size.1);
                    if !rect.is_empty() {
                        mapped.push(rect);
                    }
                }
            }
            let view = &mut self.comp.views[view];
            if pending || (shift.is_some() && shift_rects.is_empty()) {
                view.clear_surface_shifts(surface);
            }
            if whole_node || pending {
                view.tree.mark_surface_changed(surface);
                view.tree.invalidate_surface(surface);
            }
            for rect in mapped {
                view.add_damage(rect);
            }
            if !whole_node && !pending {
                for shift in shift_rects {
                    view.surface_shifts.push((surface, shift));
                }
            }
        }
    }

    pub(super) fn forward_pointer(
        &mut self,
        mouse: Mouse,
        point: (f32, f32),
        out: &mut Vec<EngineEvent>,
    ) -> bool {
        if self.drag.is_some() {
            return false;
        }
        let (mouse, point) = match mouse.kind {
            MouseKind::Cancel => (Mouse { kind: MouseKind::Up, x: -1, y: -1, ..mouse }, (-1.0, -1.0)),
            _ => (mouse, point),
        };
        let pointer_path = |engine: &Self, view: usize| {
            let local = engine.comp.to_local(view, point);
            let tree = &engine.comp.views[view].tree;
            tree.path_where(&tree.hit_path(local.0, local.1), |n| n.pointer_events)
        };
        let (view, path) = match mouse.kind {
            MouseKind::Down => {
                let view = self.comp.view_at(point.0);
                let path = pointer_path(self, view);
                if path.is_empty() {
                    return false;
                }
                self.active_view = view;
                self.set_focus(view, None);
                self.key_passthrough = true;
                self.pointer_capture = Some((view, path.clone()));
                (view, path)
            }
            MouseKind::Move => match self.pointer_capture.clone() {
                Some(target) => target,
                None => {
                    let view = self.comp.view_at(point.0);
                    let local = self.comp.to_local(view, point);
                    self.track_bar_hover(view, local);
                    self.update_hover(view, local, out);
                    let path = pointer_path(self, view);
                    if path.is_empty() {
                        return false;
                    }
                    (view, path)
                }
            },
            MouseKind::Up => match self.pointer_capture.take() {
                Some(target) => target,
                None => {
                    let view = self.comp.view_at(point.0);
                    let path = pointer_path(self, view);
                    if path.is_empty() {
                        return false;
                    }
                    (view, path)
                }
            },
            _ => return false,
        };
        let local = self.comp.to_local(view, point);
        out.push(EngineEvent::Pointer {
            view,
            path,
            kind: mouse.kind,
            button: mouse.button,
            mods: mouse.mods,
            x: local.0,
            y: local.1,
        });
        if mouse.kind == MouseKind::Down && mouse.button == MouseButton::Left {
            self.click_outside(view, point, out);
        }
        true
    }
}
