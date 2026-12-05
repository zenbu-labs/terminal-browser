use std::io;
use std::time::{Duration, Instant};

use super::{DragPhase, Engine, EngineEvent};
use crate::menu::MenuClick;
use crate::input::{Mods, Mouse, MouseButton, MouseKind};
use crate::scroll::Axis;
use crate::tree::{HitTarget, NodeId};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DragTarget {
    Input(NodeId),
    Text { scroller: Option<NodeId>, moved: bool },
    Node(NodeId),
}

// How long after a scroll a relayout still counts as the pointer's own scrolling, momentum included, so the hover follows.
const WHEEL_HOVER: Duration = Duration::from_millis(300);

impl Engine {
    pub(super) fn handle_mouse(
        &mut self,
        mouse: Mouse,
        out: &mut Vec<EngineEvent>,
    ) -> io::Result<()> {
        let point = (mouse.x as f32, mouse.y as f32);
        // A paused hover stays off through a move report that didn't go anywhere, and comes back on a real move or a click.
        if self.hover_paused.is_some() && matches!(mouse.kind, MouseKind::Down | MouseKind::Up | MouseKind::Move) {
            if mouse.kind == MouseKind::Move && self.hover_paused == Some(point) {
                return Ok(());
            }
            self.cursor = Some(point);
            self.resume_hover(point, out);
        }
        self.cursor = Some(point);
        let now = Instant::now();
        self.last_pointer_activity = Some(now);
        if matches!(mouse.kind, MouseKind::Down | MouseKind::Up) {
            self.focus_click = None;
            self.last_pointer_click = Some(now);
        }
        if matches!(
            mouse.kind,
            MouseKind::Down | MouseKind::Up | MouseKind::Cancel | MouseKind::Move
        ) && self.forward_pointer(mouse, point, out)
        {
            return Ok(());
        }
        if mouse.kind == MouseKind::Down {
            self.key_passthrough = false;
        }
        match mouse.kind {
            MouseKind::Down if mouse.button == MouseButton::Left => {
                self.pending_click = None;
                self.mark_pointer("click", point);
                if self.handle_menu_click(point, out)? {
                    return Ok(());
                }
                if self.comp.on_divider(point.0) {
                    crate::profiler::mark("drag", 0, || "divider drag".into());
                    self.comp.divider_drag = true;
                    self.comp.dirty = true;
                    return Ok(());
                }
                let view = self.comp.view_at(point.0);
                let local = self.comp.to_local(view, point);
                self.active_view = view;
                if let Some((focus_view, _)) = self.focused()
                    && focus_view != view
                {
                    self.comp.views[focus_view].tree.set_focus(None);
                }
                if self.inspect_mode && view == self.inspect_view {
                    self.finish_inspect(local, out);
                    return Ok(());
                }
                for node in self.comp.views[view]
                    .tree
                    .outside_click_targets(local.0, local.1)
                {
                    out.push(EngineEvent::ClickOutside {
                        view,
                        node,
                        key: self.comp.views[view].tree.key_of(node).map(str::to_string),
                        x: local.0,
                        y: local.1,
                    });
                }
                if self.begin_bar_drag(view, local) {
                    return Ok(());
                }
                let drag_node = self.comp.views[view]
                    .tree
                    .hit_drag(local.0, local.1)
                    .filter(|&id| {
                        let tree = &self.comp.views[view].tree;
                        let covered = match tree.hit_target(local.0, local.1) {
                            Some(HitTarget::Input(t)) | Some(HitTarget::Click(t)) => tree.drawn_after(t, id),
                            _ => false,
                        };
                        !covered
                    });
                if let Some(id) = drag_node {
                    self.drag = Some((view, DragTarget::Node(id)));
                    out.push(EngineEvent::Drag {
                        view,
                        node: id,
                        key: self.comp.views[view].tree.key_of(id).map(str::to_string),
                        phase: DragPhase::Start,
                        x: local.0,
                        y: local.1,
                        mods: mouse.mods,
                    });
                    return Ok(());
                }
                let node = match self.comp.views[view].tree.hit_target(local.0, local.1) {
                    Some(HitTarget::Input(id)) => {
                        self.clear_doc_selections(None);
                        self.set_focus(view, Some(id));
                        self.drag = Some((view, DragTarget::Input(id)));
                        self.forward_mouse(view, id, &mouse, out)?;
                        Some(id)
                    }
                    Some(HitTarget::Click(id)) => {
                        self.begin_text_selection(view, local);
                        Some(id)
                    }
                    Some(HitTarget::Text(_)) => {
                        self.begin_text_selection(view, local);
                        None
                    }
                    None => {
                        self.begin_text_selection(view, local);
                        None
                    }
                };
                self.pending_click = node.map(|node| (view, node));
            }
            MouseKind::Down if mouse.button == MouseButton::Right => {
                self.pending_click = None;
                self.mark_pointer("right-click", point);
                self.close_menu();
                if self.comp.on_divider(point.0) {
                    return Ok(());
                }
                let view = self.comp.view_at(point.0);
                let local = self.comp.to_local(view, point);
                self.active_view = view;
                let tree = &self.comp.views[view].tree;
                let node = tree.hit_context_menu(local.0, local.1);
                let key = node.and_then(|id| tree.key_of(id)).map(str::to_string);
                if node.is_none() && self.default_menu && !tree.surface_at(local.0, local.1) {
                    self.open_menu(view, local);
                }
                out.push(EngineEvent::RightClick {
                    view,
                    node,
                    key,
                    x: local.0,
                    y: local.1,
                });
            }
            MouseKind::Move => {
                if self.comp.divider_drag {
                    let resized = self.comp.drag_divider(point.0);
                    self.push_resizes(resized);
                    return Ok(());
                }
                let divider_hover = self.comp.on_divider(point.0);
                self.comp.set_divider_hover(divider_hover);
                if let Some((view, ..)) = self.bar_drag {
                    let local = self.comp.to_local(view, point);
                    self.drag_bar_with(view, local);
                    return Ok(());
                }
                let view = self.comp.view_at(point.0);
                let local = self.comp.to_local(view, point);
                if self.inspect_mode {
                    let over = (view == self.inspect_view)
                        .then(|| self.comp.views[view].tree.hit_any(local.0, local.1))
                        .flatten();
                    if over != self.inspect_hover {
                        self.inspect_hover = over;
                        self.comp.dirty = true;
                    }
                }
                self.track_bar_hover(view, local);
                self.track_hover(view, local);
                self.update_hover_target(view, local, out);
                if let Some(id) = self.comp.views[view].tree.hit_move(local.0, local.1) {
                    out.push(EngineEvent::MouseMove {
                        view,
                        node: id,
                        key: self.comp.views[view].tree.key_of(id).map(str::to_string),
                        x: local.0,
                        y: local.1,
                    });
                }
                if let Some((view, target)) = self.drag {
                    let local = self.comp.to_local(view, point);
                    match target {
                        DragTarget::Input(id) => {
                            let translated = Mouse {
                                x: local.0.max(0.0) as i32,
                                y: local.1.max(0.0) as i32,
                                ..mouse
                            };
                            self.forward_mouse(view, id, &translated, out)?;
                        }
                        DragTarget::Text { scroller, .. } => {
                            self.drag = Some((view, DragTarget::Text { scroller, moved: true }));
                            let point = self.select_point(view, scroller, local);
                            let fonts = &self.fonts;
                            self.comp.views[view].tree.doc_select_drag(point, fonts);
                        }
                        DragTarget::Node(id) => {
                            out.push(EngineEvent::Drag {
                                view,
                                node: id,
                                key: self.comp.views[view].tree.key_of(id).map(str::to_string),
                                phase: DragPhase::Move,
                                x: local.0,
                                y: local.1,
                                mods: mouse.mods,
                            });
                        }
                    }
                }
            }
            MouseKind::Up | MouseKind::Cancel => {
                self.comp.divider_drag = false;
                self.bar_drag = None;
                if mouse.button == MouseButton::Left
                    && let Some((click_view, click_node)) = self.pending_click.take()
                    && mouse.kind == MouseKind::Up
                {
                    let view = self.comp.view_at(point.0);
                    let local = self.comp.to_local(view, point);
                    let released_over = matches!(
                        self.comp.views[view].tree.hit_target(local.0, local.1),
                        Some(HitTarget::Input(id)) | Some(HitTarget::Click(id))
                            if id == click_node
                    );
                    if view == click_view && released_over {
                        out.push(EngineEvent::Click {
                            view,
                            node: click_node,
                            key: self.comp.views[view]
                                .tree
                                .key_of(click_node)
                                .map(str::to_string),
                            x: local.0,
                            y: local.1,
                            offset: self.comp.views[view].tree.offset_at_point(
                                click_node,
                                local,
                                &self.fonts,
                            ),
                        });
                    }
                }
                if let Some((view, target)) = self.drag.take() {
                    match target {
                        DragTarget::Input(id) => {
                            let local = self.comp.to_local(view, point);
                            let translated = Mouse {
                                kind: MouseKind::Up,
                                x: local.0.max(0.0) as i32,
                                y: local.1.max(0.0) as i32,
                                ..mouse
                            };
                            self.forward_mouse(view, id, &translated, out)?;
                        }
                        DragTarget::Text { .. } => self.comp.views[view].tree.doc_select_up(),
                        DragTarget::Node(id) => {
                            let local = self.comp.to_local(view, point);
                            out.push(EngineEvent::Drag {
                                view,
                                node: id,
                                key: self.comp.views[view].tree.key_of(id).map(str::to_string),
                                phase: DragPhase::End,
                                x: local.0,
                                y: local.1,
                                mods: mouse.mods,
                            });
                        }
                    }
                }
            }
            MouseKind::ScrollUp | MouseKind::ScrollDown | MouseKind::ScrollLeft | MouseKind::ScrollRight => {
                let view = self.comp.view_at(point.0);
                self.mark_scroll(view);
                let local = self.comp.to_local(view, point);
                let line = self.cell.1 as f32;
                let step = match mouse.kind {
                    MouseKind::ScrollUp => (0.0, -line),
                    MouseKind::ScrollDown => (0.0, line),
                    MouseKind::ScrollLeft => (-line, 0.0),
                    _ => (line, 0.0),
                };
                if self.emit_wheel(view, local, step.0, step.1, false, mouse.mods, out) {
                    return Ok(());
                }
                let step = super::scroll::sideways(step, mouse.mods);
                if step.0 != 0.0 {
                    self.wheel_tick(view, local, Axis::X, step.0);
                }
                if step.1 != 0.0 {
                    self.wheel_tick(view, local, Axis::Y, step.1);
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn sync_pointer_shape(&mut self) {
        let Some(point) = self.cursor else {
            return;
        };
        if self.drag.is_some()
            || self.pointer_capture.is_some()
            || self.bar_drag.is_some()
            || self.comp.divider_drag
        {
            return;
        }
        let shape = if self.comp.on_divider(point.0) {
            "ew-resize"
        } else {
            let view = self.comp.view_at(point.0);
            let local = self.comp.to_local(view, point);
            self.comp.views[view].tree.pointer_shape_at(local.0, local.1)
        };
        if self.pointer_shape.as_deref() == Some(shape) {
            return;
        }
        let shape = shape.to_string();
        if self.backend.set_pointer_shape(&shape).is_ok() {
            self.pointer_shape = Some(shape);
        }
    }

    pub(super) fn update_hover_target(
        &mut self,
        view: usize,
        local: (f32, f32),
        out: &mut Vec<EngineEvent>,
    ) {
        let hover_target = self.comp.views[view]
            .tree
            .hit_hover(local.0, local.1)
            .map(|id| (view, id));
        if hover_target == self.hover_target {
            return;
        }
        if let Some((v, node)) = self.hover_target {
            out.push(EngineEvent::HoverLeave {
                view: v,
                node,
                key: self.comp.views[v].tree.key_of(node).map(str::to_string),
            });
        }
        if let Some((v, node)) = hover_target {
            out.push(EngineEvent::HoverEnter {
                view: v,
                node,
                key: self.comp.views[v].tree.key_of(node).map(str::to_string),
            });
        }
        self.hover_target = hover_target;
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn emit_wheel(
        &mut self,
        view: usize,
        local: (f32, f32),
        delta_x: f32,
        delta_y: f32,
        precise: bool,
        mods: Mods,
        out: &mut Vec<EngineEvent>,
    ) -> bool {
        let tree = &self.comp.views[view].tree;
        let Some(node) = tree.hit_wheel(local.0, local.1) else {
            return false;
        };
        let rect = tree.rect(node).unwrap_or(crate::tree::PxRect::ZERO);
        out.push(EngineEvent::Wheel {
            view,
            node,
            key: tree.key_of(node).map(str::to_string),
            x: local.0 - rect.x,
            y: local.1 - rect.y,
            delta_x,
            delta_y,
            precise,
            mods,
        });
        !(tree.scrolls(node, Axis::X) || tree.scrolls(node, Axis::Y))
    }

    fn mark_pointer(&mut self, name: &'static str, point: (f32, f32)) {
        if !crate::profiler::is_recording() {
            return;
        }
        let view = self.comp.view_at(point.0);
        let local = self.comp.to_local(view, point);
        let target = self.comp.views[view]
            .tree
            .hit_click(local.0, local.1)
            .and_then(|id| self.comp.views[view].tree.key_of(id))
            .map(str::to_string);
        let label = match target {
            Some(key) => format!("{name} #{key}"),
            None => format!("{name} {},{}", local.0 as i32, local.1 as i32),
        };
        crate::profiler::mark(name, view as u32, || label);
    }

    pub(super) fn mark_scroll(&mut self, view: usize) {
        self.last_wheel = Some(Instant::now());
        if !crate::profiler::is_recording() {
            return;
        }
        let now = Instant::now();
        let burst = self
            .last_scroll_mark
            .is_some_and(|at| now.duration_since(at).as_millis() < 350);
        self.scroll_burst = if burst { self.scroll_burst + 1 } else { 1 };
        self.last_scroll_mark = Some(now);
        crate::profiler::mark_or_extend(
            "scroll",
            view as u32,
            || format!("scroll x{}", self.scroll_burst),
            350.0,
        );
    }

    fn open_menu(&mut self, view: usize, at: (f32, f32)) {
        let size = self.comp.views[view].size;
        let style = crate::menu::MenuStyle::from_colors(&self.colors);
        let focus = self.menu.open(
            &mut self.comp.views[view].tree,
            view,
            at,
            (size.0 as f32, size.1 as f32),
            self.base_px,
            &self.fonts[0],
            view == self.inspect_view,
            &style,
        );
        if let Some(id) = focus {
            self.set_focus(view, Some(id));
        }
    }

    pub(super) fn close_menu(&mut self) {
        if let Some(view) = self.menu.view() {
            self.menu.close(&mut self.comp.views[view].tree);
        }
    }

    fn handle_menu_click(
        &mut self,
        point: (f32, f32),
        out: &mut Vec<EngineEvent>,
    ) -> io::Result<bool> {
        let Some(view) = self.menu.view() else {
            return Ok(false);
        };
        if self.comp.view_at(point.0) != view {
            self.close_menu();
            return Ok(true);
        }
        let local = self.comp.to_local(view, point);
        match self.menu.click(&mut self.comp.views[view].tree, local) {
            MenuClick::KeepOpen | MenuClick::Dismissed => {}
            MenuClick::Action(action) => self.apply_input_action(action, out)?,
            MenuClick::Devtools { target, at } => {
                if let Some(node) = target {
                    out.push(EngineEvent::Inspect {
                        view,
                        node,
                        key: self.comp.views[view].tree.key_of(node).map(str::to_string),
                        x: at.0,
                        y: at.1,
                    });
                }
            }
        }
        Ok(true)
    }

    pub(super) fn rehover_after_layout(&mut self) {
        let Some(point) = self.cursor else { return };
        if self.hover_paused.is_some() || self.drag.is_some() || self.bar_drag.is_some() || self.comp.divider_drag {
            return;
        }
        let view = self.comp.view_at(point.0);
        let placed = (view, self.comp.views[view].tree.placements());
        if self.hover_checked_at == Some(placed) {
            return;
        }
        self.hover_checked_at = Some(placed);
        let local = self.comp.to_local(view, point);
        // The pointer's own scrolling moves content under it, and the hover follows that like a pointer move. Anything else
        // that moves content under a still pointer (a message landing, output streaming in) must not light what arrived
        // there: what was hovered lets go, and nothing lights until the pointer moves.
        let scrolling = self.last_wheel.is_some_and(|at| at.elapsed() < WHEEL_HOVER);
        let mut out = std::mem::take(&mut self.pending);
        if scrolling {
            self.track_hover(view, local);
            self.update_hover_target(view, local, &mut out);
        } else {
            let tree = &self.comp.views[view].tree;
            let hover = tree.hover_at(local.0, local.1).map(|id| (view, id));
            let target = tree.hit_hover(local.0, local.1).map(|id| (view, id));
            if hover != self.hover || target != self.hover_target {
                self.pause_hover(&mut out);
            }
        }
        self.pending = out;
    }

    // Takes the hover away until the pointer moves: what was lit lets go, and its hover target hears it leave.
    pub(super) fn pause_hover(&mut self, out: &mut Vec<EngineEvent>) {
        let Some(point) = self.cursor else {
            return;
        };
        if self.hover_paused.is_some() {
            return;
        }
        self.hover_paused = Some(point);
        if let Some((view, _)) = self.hover.take() {
            self.comp.views[view].tree.mark_paint();
        }
        if let Some((view, ..)) = self.bar_hover.take() {
            self.comp.views[view].tree.mark_paint();
        }
        if let Some((view, node)) = self.hover_target.take() {
            out.push(EngineEvent::HoverLeave {
                view,
                node,
                key: self.comp.views[view].tree.key_of(node).map(str::to_string),
            });
        }
    }

    fn resume_hover(&mut self, point: (f32, f32), out: &mut Vec<EngineEvent>) {
        self.hover_paused = None;
        let view = self.comp.view_at(point.0);
        let local = self.comp.to_local(view, point);
        self.track_hover(view, local);
        self.update_hover_target(view, local, out);
    }

    pub(super) fn track_bar_hover(&mut self, view: usize, local: (f32, f32)) {
        let bar_hover = self.bar_at(view, local).map(|(id, axis)| (view, id, axis));
        if bar_hover != self.bar_hover {
            if let Some((old, ..)) = self.bar_hover {
                self.comp.views[old].tree.mark_paint();
            }
            self.bar_hover = bar_hover;
            self.comp.views[view].tree.mark_paint();
        }
    }

    pub(super) fn track_hover(&mut self, view: usize, local: (f32, f32)) {
        let hover = self.comp.views[view]
            .tree
            .hover_at(local.0, local.1)
            .map(|id| (view, id));
        if hover == self.hover {
            return;
        }
        if let Some((old, _)) = self.hover {
            self.comp.views[old].tree.mark_paint();
        }
        if let Some((new, _)) = hover {
            self.comp.views[new].tree.mark_paint();
        }
        self.hover = hover;
    }
}
