use std::io;
use std::time::Instant;

use super::{DragPhase, Engine, EngineEvent, FOCUS_CLICK_POINTER_WINDOW};
use crate::backend::Event;
use crate::menu::{MenuClick, MenuMode};
use crate::input::{Mods, Mouse, MouseButton, MouseKind};
use crate::scroll::Axis;
use crate::tree::{HitTarget, NodeId};

const FOCUS_CLICK_MAX_DRIFT_PX: f32 = 3.0;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum DragTarget {
    Input(NodeId),
    Text { edges: Vec<NodeId>, moved: bool },
    Node(Vec<NodeId>),
}

const WHEEL_ZOOM: f32 = 1.15;

impl Engine {
    pub(super) fn handle_mouse(
        &mut self,
        mouse: Mouse,
        out: &mut Vec<EngineEvent>,
    ) -> io::Result<()> {
        self.flush_active_layouts();
        let point = (mouse.x as f32, mouse.y as f32);
        self.cursor = Some(point);
        let now = Instant::now();
        if self
            .last_pointer_activity
            .is_none_or(|at| now.duration_since(at) > FOCUS_CLICK_POINTER_WINDOW)
        {
            self.hover_started = Some(now);
        }
        self.hover_started.get_or_insert(now);
        self.last_pointer_activity = Some(now);
        if matches!(mouse.kind, MouseKind::Down | MouseKind::Up) {
            self.focus_click = None;
            self.last_pointer_click = Some(now);
        }
        // A pointer still moving after focus arrived came in by hover, not by a swallowed click.
        if mouse.kind == MouseKind::Move
            && let Some((_, armed)) = self.focus_click
            && (point.0 - armed.0).hypot(point.1 - armed.1) > FOCUS_CLICK_MAX_DRIFT_PX
        {
            self.focus_click = None;
        }
        self.route_mouse(mouse, out)
    }

    pub(super) fn aim(&mut self, point: (f32, f32)) {
        if !self.pointer_held() {
            let view = self.comp.view_at(point.0);
            let at = self.comp.in_view(view, point);
            self.comp.views[view].tree.aim(at);
        }
    }

    pub(super) fn route_mouse(&mut self, mouse: Mouse, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        let point = (mouse.x as f32, mouse.y as f32);
        self.aim(point);
        if mouse.kind == MouseKind::Move && self.hover_ignored() {
            self.clear_hover(out);
            return Ok(());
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
                let at = self.comp.in_view(view, point);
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
                let press_defaults = match self.defaults.replaying() {
                    Some(prevented) => !prevented,
                    None => {
                        let tree = &self.comp.views[view].tree;
                        let path = tree.path_where(&tree.hit_path(local.0, local.1), |n| n.mouse_down_events);
                        if !path.is_empty() {
                            let cancel = !tree.path_where(&path, |n| n.mouse_down_cancel).is_empty();
                            let token = cancel.then(|| self.hold_default(Event::Mouse(mouse)));
                            out.push(EngineEvent::MouseDown {
                                view,
                                path,
                                token,
                                button: mouse.button,
                                mods: mouse.mods,
                                x: at.0,
                                y: at.1,
                            });
                            if token.is_some() {
                                return Ok(());
                            }
                        }
                        true
                    }
                };
                self.click_outside(view, point, out);
                if self.begin_bar_drag(view, local) {
                    return Ok(());
                }
                let tree = &self.comp.views[view].tree;
                let mut drag_path = tree.path_where(&tree.hit_path(local.0, local.1), |n| n.drag_events);
                let mut drag_offset = None;
                drag_path.retain(|&id| {
                    let Some(node) = tree.get(id) else { return false };
                    if !node.link_drag_only {
                        return true;
                    }
                    let hit = tree.character_at_point(id, local, &self.fonts);
                    let on_link = hit.is_some_and(|at| node.links.iter().any(|link| link.start <= at && at < link.end));
                    if on_link {
                        drag_offset = drag_offset.or(hit);
                    }
                    on_link
                });
                let covered = drag_path.first().is_some_and(|&id| match tree.hit_target(local.0, local.1) {
                    Some(HitTarget::Input(t)) | Some(HitTarget::Click(t)) => tree.drawn_after(t, id),
                    _ => false,
                });
                if !drag_path.is_empty() && !covered {
                    self.drag = Some((view, DragTarget::Node(drag_path.clone())));
                    out.push(EngineEvent::Drag {
                        view,
                        path: drag_path,
                        phase: DragPhase::Start,
                        x: at.0,
                        y: at.1,
                        mods: mouse.mods,
                        offset: drag_offset,
                    });
                    return Ok(());
                }
                let node = match self.comp.views[view].tree.hit_target(local.0, local.1) {
                    Some(HitTarget::Input(id)) => {
                        if press_defaults {
                            self.clear_doc_selections(None);
                            self.set_focus(view, Some(id));
                            self.drag = Some((view, DragTarget::Input(id)));
                            self.forward_mouse(view, id, &mouse, local, out)?;
                        }
                        Some(id)
                    }
                    Some(HitTarget::Click(id)) => {
                        if press_defaults {
                            self.begin_text_selection(view, local);
                        }
                        Some(id)
                    }
                    Some(HitTarget::Text(_)) | None => {
                        if press_defaults {
                            self.begin_text_selection(view, local);
                        }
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
                let at = self.comp.in_view(view, point);
                let local = self.comp.to_local(view, point);
                self.active_view = view;
                let tree = &self.comp.views[view].tree;
                let mut path = tree.path_where(&tree.hit_path(local.0, local.1), |n| n.context_menu_events);
                let mut offset = None;
                path.retain(|&id| {
                    let Some(node) = tree.get(id) else { return false };
                    let hit = tree.character_at_point(id, local, &self.fonts);
                    if node.link_menu_only && !hit.is_some_and(|at| {
                        node.links.iter().any(|link| link.start <= at && at < link.end)
                    }) {
                        return false;
                    }
                    offset = offset.or(hit);
                    true
                });
                if path.is_empty() && !tree.surface_at(local.0, local.1) {
                    match self.menu_mode {
                        MenuMode::Off => {}
                        MenuMode::Draw => self.open_menu(view, local, at),
                        MenuMode::Delegate => self.delegate_menu(view, local, at, out),
                    }
                }
                out.push(EngineEvent::RightClick {
                    offset,
                    view,
                    path,
                    x: at.0,
                    y: at.1,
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
                let at = self.comp.in_view(view, point);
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
                self.update_hover(view, local, out);
                let tree = &self.comp.views[view].tree;
                let hit = tree.hit_path(local.0, local.1);
                let path = tree.path_where(&hit, |n| n.move_events);
                if !path.is_empty() {
                    let offset = hit.iter().find_map(|&id| tree.character_at_point(id, local, &self.fonts));
                    out.push(EngineEvent::MouseMove {
                        view,
                        path,
                        offset,
                        x: at.0,
                        y: at.1,
                    });
                }
                if let Some((view, target)) = self.drag.clone() {
                    let at = self.comp.in_view(view, point);
                    let local = self.comp.to_local(view, point);
                    match target {
                        DragTarget::Input(id) => {
                            self.forward_mouse(view, id, &mouse, local, out)?;
                        }
                        DragTarget::Text { edges, .. } => {
                            let point = self.select_point(view, &edges, local);
                            self.drag = Some((view, DragTarget::Text { edges, moved: true }));
                            let fonts = &self.fonts;
                            self.comp.views[view].tree.doc_select_drag(point, fonts);
                        }
                        DragTarget::Node(path) => {
                            out.push(EngineEvent::Drag {
                                view,
                                path,
                                phase: DragPhase::Move,
                                x: at.0,
                                y: at.1,
                                mods: mouse.mods,
                                offset: None,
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
                    let at = self.comp.in_view(view, point);
                    let local = self.comp.to_local(view, point);
                    let released_over = matches!(
                        self.comp.views[view].tree.hit_target(local.0, local.1),
                        Some(HitTarget::Input(id)) | Some(HitTarget::Click(id))
                            if id == click_node
                    );
                    let tree = &self.comp.views[view].tree;
                    let path = tree.path_where(&tree.hit_path(local.0, local.1), |n| n.clickable);
                    if view == click_view && released_over && !path.is_empty() {
                        let offset = tree.offset_at_point(click_node, local, &self.fonts);
                        let character = tree.character_at_point(click_node, local, &self.fonts);
                        let token = self.await_ack();
                        out.push(EngineEvent::Click {
                            view,
                            path,
                            x: at.0,
                            y: at.1,
                            offset,
                            character,
                            token,
                        });
                    }
                }
                if let Some((view, target)) = self.drag.take() {
                    match target {
                        DragTarget::Input(id) => {
                            let local = self.comp.to_local(view, point);
                            self.forward_mouse(view, id, &Mouse { kind: MouseKind::Up, ..mouse }, local, out)?;
                            if self.copy_on_select
                                && let Some(input) = self.comp.views[view].tree.input_mut(id).filter(|input| input.selection().is_some())
                            {
                                let reply = input.apply(crate::text_input::InputAction::Copy);
                                self.finish_reply(view, id, reply, super::ChangeSource::Edit, out)?;
                            }
                        }
                        DragTarget::Text { .. } => {
                            self.comp.views[view].tree.doc_select_up();
                            if self.copy_on_select && self.comp.views[view].tree.doc_selection().is_some_and(|sel| !sel.is_collapsed()) {
                                self.copy_doc_selection(view)?;
                            }
                        }
                        DragTarget::Node(path) => {
                            let at = self.comp.in_view(view, point);
                            out.push(EngineEvent::Drag {
                                view,
                                path,
                                phase: DragPhase::End,
                                x: at.0,
                                y: at.1,
                                mods: mouse.mods,
                                offset: None,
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
                if !self.dispatch_wheel(Event::Mouse(mouse), view, local, step.0, step.1, false, mouse.mods, out) {
                    return Ok(());
                }
                if mouse.mods.ctrl && step.1 != 0.0 && self.zoom(view, point, WHEEL_ZOOM.powf(-step.1.signum())) {
                    return Ok(());
                }
                let step = super::scroll::sideways(step, mouse.mods);
                if step.0 != 0.0 {
                    self.wheel_tick(view, point, local, Axis::X, step.0);
                }
                if step.1 != 0.0 {
                    self.wheel_tick(view, point, local, Axis::Y, step.1);
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn hover_ignored(&self) -> bool {
        !self.host_focused
            && !self.unfocused_hover.unwrap_or(self.focus_click_enabled)
            && !self.pointer_held()
    }

    fn pointer_held(&self) -> bool {
        self.drag.is_some()
            || self.pointer_capture.is_some()
            || self.bar_drag.is_some()
            || self.comp.divider_drag
    }

    pub(super) fn clear_hover(&mut self, out: &mut Vec<EngineEvent>) {
        if let Some((view, hovered)) = self.hover.take() {
            self.leave_hover(view, &hovered, out);
            self.sync_hover();
        }
        if let Some((view, bar, _)) = self.bar_hover.take() {
            self.comp.views[view].tree.invalidate(bar, crate::tree::Invalidation::Paint);
        }
        self.comp.set_divider_hover(false);
        if self.inspect_hover.take().is_some() {
            self.comp.dirty = true;
        }
    }

    pub(super) fn sync_pointer_shape(&mut self) {
        let Some(point) = self.cursor else {
            return;
        };
        if self.pointer_held() {
            return;
        }
        let shape = if self.hover_ignored() {
            "default"
        } else if self.comp.on_divider(point.0) {
            "ew-resize"
        } else {
            let view = self.comp.view_at(point.0);
            self.aim(point);
            let local = self.comp.to_local(view, point);
            let tree = &self.comp.views[view].tree;
            if tree.over_link(local.0, local.1, &self.fonts) { "pointer" } else { tree.pointer_shape_at(local.0, local.1) }
        };
        if self.pointer_shape.as_deref() == Some(shape) {
            return;
        }
        let shape = shape.to_string();
        if self.backend.set_pointer_shape(&shape).is_ok() {
            self.pointer_shape = Some(shape);
        }
    }

    pub(super) fn click_outside(&self, view: usize, point: (f32, f32), out: &mut Vec<EngineEvent>) {
        let at = self.comp.in_view(view, point);
        let local = self.comp.to_local(view, point);
        let tree = &self.comp.views[view].tree;
        for node in tree.outside_click_targets(local.0, local.1) {
            out.push(EngineEvent::ClickOutside {
                view,
                node,
                key: tree.key_of(node).map(str::to_string),
                x: at.0,
                y: at.1,
            });
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn dispatch_wheel(
        &mut self,
        event: Event,
        view: usize,
        local: (f32, f32),
        delta_x: f32,
        delta_y: f32,
        precise: bool,
        mods: Mods,
        out: &mut Vec<EngineEvent>,
    ) -> bool {
        if let Some(prevented) = self.defaults.replaying() {
            return !prevented;
        }
        let tree = &self.comp.views[view].tree;
        let path = tree.path_where(&tree.hit_path(local.0, local.1), |n| n.wheel_events);
        if path.is_empty() {
            return true;
        }
        let cancel = !tree.path_where(&path, |n| n.wheel_cancel).is_empty();
        let token = cancel.then(|| self.hold_default(event));
        out.push(EngineEvent::Wheel {
            view,
            path,
            token,
            x: local.0,
            y: local.1,
            delta_x,
            delta_y,
            precise,
            mods,
        });
        token.is_none()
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

    fn open_menu(&mut self, view: usize, local: (f32, f32), at: (f32, f32)) {
        let size = self.comp.views[view].size;
        let style = crate::menu::MenuStyle::from_colors(&self.colors);
        let focus = self.menu.open(
            &mut self.comp.views[view].tree,
            view,
            local,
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

    fn delegate_menu(&mut self, view: usize, local: (f32, f32), at: (f32, f32), out: &mut Vec<EngineEvent>) {
        let include_inspect = view == self.inspect_view;
        let contents = self.menu.delegate(&self.comp.views[view].tree, view, local, include_inspect);
        if let Some(id) = contents.input {
            self.set_focus(view, Some(id));
        }
        if !contents.entries.is_empty() {
            out.push(EngineEvent::Menu {
                view,
                entries: contents.entries,
                x: at.0,
                y: at.1,
            });
        }
    }

    pub fn choose_menu_item(&mut self, key: Option<&str>) -> io::Result<()> {
        let Some(key) = key else {
            self.menu.dismiss_delegated();
            return Ok(());
        };
        let Some((menu, click)) = self.menu.take_delegated(key) else {
            return Ok(());
        };
        let mut out = Vec::new();
        match click {
            MenuClick::KeepOpen | MenuClick::Dismissed => {}
            MenuClick::Action(action) => match menu.input {
                Some(input) if self.comp.views[menu.view].tree.input(input).is_some() => {
                    self.set_focus(menu.view, Some(input));
                    let tree = &mut self.comp.views[menu.view].tree;
                    if let Some(saved) = menu.input_selection
                        && let Some(field) = tree.input_mut(input)
                        && field.text() == saved.text
                    {
                        field.set_cursor(saved.anchor, false);
                        field.set_cursor(saved.caret, true);
                        tree.invalidate(input, crate::tree::Invalidation::Paint);
                    }
                    self.apply_input_action(action, &mut out)?;
                }
                Some(_) => {}
                None => {
                    self.active_view = menu.view;
                    if let Some((saved, scope)) = menu.doc_selection {
                        self.comp.views[menu.view].tree.doc_restore(saved, scope);
                    }
                    self.apply_doc_action(action)?;
                }
            },
            MenuClick::Devtools { target, at } => {
                if let Some(node) = target {
                    out.push(EngineEvent::Inspect {
                        view: menu.view,
                        node,
                        key: self.comp.views[menu.view].tree.key_of(node).map(str::to_string),
                        x: at.0,
                        y: at.1,
                    });
                }
            }
        }
        self.pending.append(&mut out);
        Ok(())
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
        if self.drag.is_some() || self.bar_drag.is_some() || self.comp.divider_drag {
            return;
        }
        let view = self.comp.view_at(point.0);
        let placed = (view, self.comp.views[view].tree.placements());
        if self.hover_checked_at == Some(placed) {
            return;
        }
        self.hover_checked_at = Some(placed);
        self.aim(point);
        let local = self.comp.to_local(view, point);
        let under = self.comp.views[view].tree.hit_path(local.0, local.1);
        let Some((hovered_view, hovered)) = self.hover.take() else { return };
        let (kept, left): (Vec<NodeId>, Vec<NodeId>) = hovered
            .into_iter()
            .partition(|node| hovered_view == view && under.contains(node));
        let mut out = std::mem::take(&mut self.pending);
        self.leave_hover(hovered_view, &left, &mut out);
        self.pending = out;
        self.hover = (!kept.is_empty()).then_some((hovered_view, kept));
        self.sync_hover();
    }

    pub(super) fn update_hover(&mut self, view: usize, local: (f32, f32), out: &mut Vec<EngineEvent>) {
        let under = self.comp.views[view].tree.hit_path(local.0, local.1);
        let (hovered_view, hovered) = self.hover.take().unwrap_or((view, Vec::new()));
        let still = |node: &NodeId| hovered_view == view && under.contains(node);
        let left: Vec<NodeId> = hovered.iter().copied().filter(|node| !still(node)).collect();
        let entered: Vec<NodeId> = under
            .iter()
            .rev()
            .copied()
            .filter(|node| hovered_view != view || !hovered.contains(node))
            .collect();
        self.leave_hover(hovered_view, &left, out);
        let tree = &self.comp.views[view].tree;
        for node in tree.path_where(&entered, |n| n.hover_events) {
            out.push(EngineEvent::HoverEnter { view, node, key: tree.key_of(node).map(str::to_string) });
        }
        self.hover = (!under.is_empty()).then_some((view, under));
        self.sync_hover();
    }

    fn leave_hover(&mut self, view: usize, left: &[NodeId], out: &mut Vec<EngineEvent>) {
        let tree = &self.comp.views[view].tree;
        for node in tree.path_where(left, |n| n.hover_events) {
            out.push(EngineEvent::HoverLeave { view, node, key: tree.key_of(node).map(str::to_string) });
        }
    }

    pub(super) fn track_bar_hover(&mut self, view: usize, local: (f32, f32)) {
        let bar_hover = self.bar_at(view, local).map(|(id, axis)| (view, id, axis));
        if bar_hover != self.bar_hover {
            for (bar_view, bar, _) in self.bar_hover.into_iter().chain(bar_hover) {
                self.comp.views[bar_view].tree.invalidate(bar, crate::tree::Invalidation::Paint);
            }
            self.bar_hover = bar_hover;
        }
    }
}
