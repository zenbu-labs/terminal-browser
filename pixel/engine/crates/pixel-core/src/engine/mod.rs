mod change_ack;
mod clipboard;
mod compositor;
mod doc;
mod embed;
mod frame;
mod input;
mod key_ack;
mod keys;
mod overlay;
mod defaults;
mod paste;
mod pointer;
mod scroll;
mod shaders;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod zoom_tests;

use std::io;
use std::time::{Duration, Instant};

use clipboard::ClipboardFlows;
use compositor::Compositor;
use pointer::DragTarget;

pub use change_ack::CHANGE_ACK_TIMEOUT;
pub use key_ack::KEY_ACK_TIMEOUT;
pub use overlay::HighlightArea;

use crate::backend::{Backend, HostColors, Metrics};
use crate::logging;
use crate::menu::{MenuController, MenuEntry, MenuMode};
use crate::profiler::ProfileData;
use crate::scroll::ScrollProfile;
use crate::style::Color;
use crate::backend::Event;
use crate::input::{KeyEvent, Mods, Mouse, MouseButton, MouseKind};
use crate::throttle::CpuThrottle;
use crate::tree::{NodeId, PxRect};



pub struct EngineConfig {
    pub fonts: crate::fonts::FontRegistry,
    pub cell_metrics_font: usize,
    pub backend: Box<dyn Backend>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarkRef {
    pub id: u64,
    pub offset: usize,
    pub data: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeSource {
    Type,
    Paste,
    Edit,
}

impl ChangeSource {
    pub fn as_str(self) -> &'static str {
        match self {
            ChangeSource::Type => "type",
            ChangeSource::Paste => "paste",
            ChangeSource::Edit => "edit",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum EngineEvent {
    HostClosed,
    Message(serde_json::Value),
    Visible {
        visible: bool,
    },
    Click {
        view: usize,
        path: Vec<NodeId>,
        x: f32,
        y: f32,
        offset: Option<usize>,
        character: Option<usize>,
        token: u64,
    },
    ClickOutside {
        view: usize,
        node: NodeId,
        key: Option<String>,
        x: f32,
        y: f32,
    },
    RightClick {
        offset: Option<usize>,
        view: usize,
        path: Vec<NodeId>,
        x: f32,
        y: f32,
    },
    Change {
        view: usize,
        node: NodeId,
        key: Option<String>,
        text: String,
        marks: Vec<MarkRef>,
        cursor: usize,
        caret: PxRect,
        selection: Option<std::ops::Range<usize>>,
        source: ChangeSource,
        change: u64,
        token: u64,
    },
    Caret {
        view: usize,
        node: NodeId,
        key: Option<String>,
        cursor: usize,
        caret: PxRect,
        selection: Option<std::ops::Range<usize>>,
    },
    Lines {
        view: usize,
        node: NodeId,
        key: Option<String>,
        lines: Vec<std::ops::Range<usize>>,
    },
    ShaderEnd {
        view: usize,
        node: NodeId,
        key: Option<String>,
        shader: String,
    },
    Submit {
        view: usize,
        node: NodeId,
        key: Option<String>,
        text: String,
        marks: Vec<MarkRef>,
    },
    Scroll {
        view: usize,
        node: NodeId,
        key: Option<String>,
        offset: f32,
        max: f32,
        offset_x: f32,
        max_x: f32,
        following: bool,
    },
    Stick {
        view: usize,
        node: NodeId,
        key: Option<String>,
        stuck: bool,
    },
    Resize {
        view: usize,
        width: u32,
        height: u32,
        cell: (u32, u32),
        base_px: f32,
        line_height: f32,
        display_scale: f32,
    },
    Colors {
        colors: HostColors,
    },
    Menu {
        view: usize,
        entries: Vec<MenuEntry>,
        x: f32,
        y: f32,
    },
    Inspect {
        view: usize,
        node: NodeId,
        key: Option<String>,
        x: f32,
        y: f32,
    },
    Key {
        view: usize,
        event: KeyEvent,
        token: Option<u64>,
    },
    NodeKey {
        view: usize,
        path: Vec<NodeId>,
        event: KeyEvent,
        token: Option<u64>,
    },
    Paste {
        view: usize,
        node: Option<NodeId>,
        key: Option<String>,
        token: Option<u64>,
        text: String,
        path: Option<String>,
    },
    Focus {
        focused: bool,
    },
    PasteImage {
        view: usize,
        node: NodeId,
        key: Option<String>,
        path: String,
        width: u32,
        height: u32,
        source: crate::clipboard_image::PasteSource,
    },
    SerializeMarks {
        view: usize,
        token: u64,
        marks: Vec<(NodeId, u64, usize)>,
    },
    Wheel {
        view: usize,
        path: Vec<NodeId>,
        token: Option<u64>,
        x: f32,
        y: f32,
        delta_x: f32,
        delta_y: f32,
        precise: bool,
        mods: Mods,
    },
    MouseMove {
        view: usize,
        path: Vec<NodeId>,
        offset: Option<usize>,
        x: f32,
        y: f32,
    },
    MouseDown {
        view: usize,
        path: Vec<NodeId>,
        token: Option<u64>,
        button: MouseButton,
        mods: Mods,
        x: f32,
        y: f32,
    },
    Pointer {
        view: usize,
        path: Vec<NodeId>,
        kind: MouseKind,
        button: MouseButton,
        mods: crate::input::Mods,
        x: f32,
        y: f32,
    },
    HoverEnter {
        view: usize,
        node: NodeId,
        key: Option<String>,
    },
    HoverLeave {
        view: usize,
        node: NodeId,
        key: Option<String>,
    },
    Drag {
        view: usize,
        path: Vec<NodeId>,
        phase: DragPhase,
        x: f32,
        y: f32,
        mods: Mods,
        offset: Option<usize>,
    },
    Selection {
        view: usize,
        node: NodeId,
        key: Option<String>,
        text: String,
        rect: PxRect,
        parts: Vec<(String, usize, usize)>,
    },
    Copy {
        view: usize,
        path: Vec<NodeId>,
        text: String,
        parts: Vec<CopyPart>,
    },
    Log(logging::LogEntry),
    Profile(ProfileData),
}

#[derive(Debug, Clone, Copy, Default)]
pub struct FrameStats {
    pub frame_ms: f32,
    pub fps: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DragPhase {
    Start,
    Move,
    End,
}

pub struct Engine {
    pub backend: Box<dyn Backend>,
    pub comp: Compositor,
    pub fonts: crate::fonts::FontRegistry,
    cell_metrics_font: usize,
    pub cell: (u32, u32),
    pub base_px: f32,
    pub display_scale: f32,
    pub colors: HostColors,
    pub device: crate::device::Device,
    cursor: Option<(f32, f32)>,
    hover: Option<(usize, Vec<NodeId>)>,
    focus_view: usize,
    active_view: usize,
    host_focused: bool,
    host_visible: bool,
    reveal_hold: Option<Instant>,
    scale_check: Option<(Instant, f32)>,
    opened: bool,
    pub profile: std::sync::Arc<dyn ScrollProfile>,
    menu_mode: MenuMode,
    copy_on_select: bool,
    shader_fps: f32,
    menu: MenuController,
    inspect_mode: bool,
    inspect_view: usize,
    inspect_hover: Option<NodeId>,
    highlight: Option<(usize, NodeId, HighlightArea)>,
    hover_checked_at: Option<(usize, u64)>,
    pointer_shape: Option<String>,
    emit_logs: bool,
    log_cursor: u64,
    drag: Option<(usize, DragTarget)>,
    pending_click: Option<(usize, NodeId)>,
    pointer_capture: Option<(usize, Vec<NodeId>)>,
    key_passthrough: bool,
    last_selection: Option<(
        usize,
        NodeId,
        crate::selection::DocPos,
        crate::selection::DocPos,
        u32,
    )>,
    bar_hover: Option<(usize, NodeId, crate::scroll::Axis)>,
    bar_drag: Option<(usize, NodeId, crate::scroll::Axis, f32)>,
    select_scroll_since: Option<Instant>,
    rails: scroll::Rails,
    latch: scroll::Latch,
    unconfirmed_scroll: Option<Vec<(usize, NodeId, crate::scroll::Axis, scroll::Moved, f32)>>,
    reveal: bool,
    pub cpu_throttle: CpuThrottle,
    throttle_registered: bool,
    scroll_burst: u32,
    last_scroll_mark: Option<Instant>,
    clipboard: ClipboardFlows,
    defaults: defaults::Defaults,
    key_ack: key_ack::KeyAck,
    change_ack: change_ack::ChangeAck,
    held_input: std::collections::VecDeque<Event>,
    focus_click: Option<(Instant, (f32, f32))>,
    focus_click_enabled: bool,
    unfocused_hover: Option<bool>,
    last_pointer_activity: Option<Instant>,
    hover_started: Option<Instant>,
    last_pointer_click: Option<Instant>,
    next_pasted_mark: u64,
    pending: Vec<EngineEvent>,
    last_step: Instant,
    last_frame: Instant,
    last_input: Instant,
    frame_slot: Instant,
    present_after: Duration,
    ready_times: std::collections::VecDeque<Duration>,
    last_frame_bytes: usize,
    frame_deferred: bool,
    max_fps: f32,
    frame_due: Option<Instant>,
    paint_held_until: Option<Instant>,
    scroll_requests: Vec<(usize, scroll::ScrollRequest, bool, bool)>,
    pub stats: FrameStats,
    pub presented: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

const FOCUS_CLICK_POINTER_WINDOW: Duration = Duration::from_millis(1000);
const FOCUS_CLICK_DELAY: Duration = Duration::from_millis(75);
// focus follows mouse focuses the pane the moment the pointer enters it, aiming then clicking takes longer
const FOCUS_CLICK_MIN_HOVER: Duration = Duration::from_millis(150);
const PRECISE_WAIT_TAIL: Duration = Duration::from_micros(1500);
const PRECISE_WAIT_STEP: Duration = Duration::from_micros(250);
const ROW_CATCH_UP_POLL: Duration = Duration::from_millis(8);
const REVEAL_HOLD: Duration = Duration::from_millis(150);
const SCALE_SETTLE: Duration = Duration::from_millis(1000);
const ROW_CATCH_UP_BUDGET: Duration = Duration::from_millis(4);
const ROW_CATCH_UP_MARGIN: Duration = Duration::from_millis(3);

impl Engine {
    pub fn new(config: EngineConfig) -> io::Result<Self> {
        assert!(!config.fonts.is_empty());
        let max_fps = frame::DEFAULT_MAX_FPS;
        let mut backend = config.backend;
        let info = backend.start()?;
        let Metrics { window, cell } = info.metrics;
        let colors = info.colors;
        let mut fonts = config.fonts;
        fonts.set_text_metrics(info.device.text.clone());
        let base_px = px_for_cell(&fonts[config.cell_metrics_font], cell, &info.device);
        let display_scale = closest_scale(&backend.display_scales(), px_for_line(&fonts[config.cell_metrics_font], cell.1 as f32));
        fonts.set_pixels_per_point(display_scale);
        logging::info(
            "engine",
            format!(
                "started {}x{}px, cell {}x{}, base {base_px:.1}px",
                window.0, window.1, cell.0, cell.1
            ),
        );
        let mut engine = Self {
            backend,
            comp: Compositor::new(window),
            fonts,
            cell_metrics_font: config.cell_metrics_font,
            cell,
            base_px,
            display_scale,
            colors,
            device: info.device.clone(),
            cursor: None,
            focus_view: 0,
            active_view: 0,
            host_focused: true,
            host_visible: true,
            reveal_hold: None,
            scale_check: None,
            opened: false,
            profile: info.device.scroll.clone(),
            menu_mode: MenuMode::Off,
            copy_on_select: false,
            shader_fps: 0.0,
            menu: MenuController::default(),
            inspect_mode: false,
            inspect_view: 0,
            hover: None,
            inspect_hover: None,
            highlight: None,
            hover_checked_at: None,
            pointer_shape: None,
            emit_logs: false,
            log_cursor: 0,
            drag: None,
            pending_click: None,
            pointer_capture: None,
            key_passthrough: false,
            last_selection: None,
            bar_hover: None,
            bar_drag: None,
            select_scroll_since: None,
            rails: scroll::Rails::default(),
            latch: scroll::Latch::default(),
            unconfirmed_scroll: None,
            reveal: false,
            cpu_throttle: CpuThrottle::new(),
            throttle_registered: false,
            scroll_burst: 0,
            last_scroll_mark: None,
            clipboard: ClipboardFlows::new(),
            defaults: defaults::Defaults::default(),
            key_ack: key_ack::KeyAck::default(),
            change_ack: change_ack::ChangeAck::default(),
            held_input: std::collections::VecDeque::new(),
            focus_click: None,
            focus_click_enabled: false,
            unfocused_hover: None,
            last_pointer_activity: None,
            hover_started: None,
            last_pointer_click: None,
            next_pasted_mark: 1 << 48,
            pending: Vec::new(),
            last_step: Instant::now(),
            last_frame: Instant::now(),
            last_input: Instant::now(),
            frame_slot: Instant::now(),
            present_after: frame::PRESENT_AFTER_MAX,
            ready_times: std::collections::VecDeque::new(),
            last_frame_bytes: 0,
            frame_deferred: false,
            max_fps,
            frame_due: None,
            paint_held_until: None,
            scroll_requests: Vec::new(),
            stats: FrameStats::default(),
            presented: Default::default(),
        };
        for view in &mut engine.comp.views {
            view.tree.set_lattice(engine.device.lattice);
        }
        Ok(engine)
    }

    pub fn add_font_face(&mut self, family: &str, weight: u16, italic: bool, face: crate::face::FontFace, source: &str) {
        if !self.fonts.add_face(family, weight, italic, face, source) {
            return;
        }
        for view in &mut self.comp.views {
            view.tree.mark_layout();
        }
    }

    pub fn add_view(&mut self) -> usize {
        let view = self.comp.add_view();
        self.comp.views[view].tree.set_lattice(self.device.lattice);
        logging::info("engine", format!("view {view} created"));
        view
    }

    pub fn set_pane(&mut self, slot: usize, view: usize) {
        if self.comp.set_pane(slot, view) {
            logging::info("engine", format!("pane {slot} shows view {view}"));
            let resized = self.comp.apply_layout(true);
            self.push_resizes(resized);
        }
    }

    pub fn set_inspect_view(&mut self, view: usize) {
        if view < self.comp.views.len() {
            self.inspect_view = view;
        }
    }

    pub fn set_clear_color(&mut self, view: usize, color: Color) {
        let Some(v) = self.comp.views.get_mut(view) else {
            return;
        };
        if v.clear_color != color {
            v.clear_color = color;
            v.tree.invalidate_all();
        }
    }

    pub fn set_menu_mode(&mut self, mode: MenuMode) {
        self.menu_mode = mode;
        if mode != MenuMode::Draw {
            self.close_menu();
        }
        if mode != MenuMode::Delegate {
            self.menu.dismiss_delegated();
        }
    }

    pub fn set_focus_click(&mut self, enabled: bool) {
        self.focus_click_enabled = enabled;
        if !enabled {
            self.focus_click = None;
        }
        self.drop_ignored_hover();
    }

    pub fn set_unfocused_hover(&mut self, enabled: Option<bool>) {
        self.unfocused_hover = enabled;
        self.drop_ignored_hover();
    }

    fn drop_ignored_hover(&mut self) {
        if self.hover_ignored() {
            let mut out = std::mem::take(&mut self.pending);
            self.clear_hover(&mut out);
            self.pending = out;
        }
    }

    pub fn set_copy_on_select(&mut self, enabled: bool) {
        self.copy_on_select = enabled;
    }

    pub fn set_shader_fps(&mut self, fps: f32) {
        self.shader_fps = if fps.is_finite() { fps.max(0.0) } else { 0.0 };
    }

    pub fn set_inspect_mode(&mut self, enabled: bool) {
        if self.inspect_mode != enabled {
            self.inspect_mode = enabled;
            self.inspect_hover = None;
            self.comp.dirty = true;
        }
    }

    pub fn set_highlight(&mut self, target: Option<(usize, NodeId, HighlightArea)>) {
        if self.highlight != target {
            self.highlight = target;
            self.comp.dirty = true;
        }
    }

    pub fn set_split(&mut self, split: Option<f32>) {
        if !self.comp.set_split(split) {
            return;
        }
        logging::info(
            "engine",
            match self.comp.split {
                Some(f) => format!("split screen at {:.0}%", f * 100.0),
                None => "split screen closed".into(),
            },
        );
        let resized = self.comp.apply_layout(false);
        self.push_resizes(resized);
    }

    fn cell_font(&self) -> &crate::fonts::Font {
        &self.fonts[self.cell_metrics_font.min(self.fonts.len() - 1)]
    }

    pub fn line_height(&self) -> f32 {
        if draws_pixels(&self.device) { self.cell_font().primary().line_metrics(self.base_px).new_line_size } else { self.cell.1 as f32 }
    }

    fn push_resizes(&mut self, resized: Vec<(usize, (u32, u32))>) {
        let line_height = self.line_height();
        for (view, size) in resized {
            self.pending.push(EngineEvent::Resize {
                view,
                width: size.0,
                height: size.1,
                cell: self.cell,
                base_px: self.base_px,
                line_height,
                display_scale: self.display_scale,
            });
        }
    }

    pub fn profile_start(&mut self) {
        if !crate::profiler::is_recording() {
            logging::info("profiler", "recording started");
            crate::profiler::start();
        }
    }

    pub fn profile_stop(&mut self) {
        if let Some(data) = self.stop_recording() {
            self.pending.push(EngineEvent::Profile(data));
        }
    }

    pub fn profile_stop_to_file(&mut self) -> io::Result<Option<std::path::PathBuf>> {
        self.stop_recording().map(|data| crate::profiler::write_report(&data)).transpose()
    }

    fn stop_recording(&mut self) -> Option<ProfileData> {
        crate::image_cache::emit_pending_waits();
        let data = crate::profiler::stop()?;
        logging::info("profiler", format!("recording stopped, {} spans", data.spans.len()));
        Some(data)
    }

    pub fn set_cpu_throttle(&mut self, rate: f32) {
        if !CpuThrottle::supported() && rate > 1.0 {
            logging::warn("engine", "cpu throttle is only supported on macOS");
            return;
        }
        self.cpu_throttle.set_rate(rate);
        let applied = self.cpu_throttle.rate();
        logging::info("engine", format!("cpu throttle {applied}x"));
        crate::profiler::mark("throttle", 0, || format!("cpu throttle {applied}x"));
    }

    pub fn flush_view_layout(&mut self, view: usize) {
        let base_px = self.base_px;
        let fonts = &mut self.fonts;
        if let Some(v) = self.comp.views.get_mut(view) {
            v.tree.flush_layout(fonts, base_px);
        }
    }

    fn flush_active_layouts(&mut self) {
        for view in self.comp.active_views() {
            self.flush_view_layout(view);
        }
    }

    pub fn set_focus(&mut self, view: usize, id: Option<NodeId>) {
        if view >= self.comp.views.len() {
            return;
        }
        for (i, v) in self.comp.views.iter_mut().enumerate() {
            if i != view {
                v.tree.set_focus(None);
            }
        }
        self.comp.views[view].tree.set_focus(id);
        if id.is_some() {
            self.key_passthrough = false;
        }
        self.focus_view = view;
    }

    fn focused(&self) -> Option<(usize, NodeId)> {
        self.comp.views[self.focus_view]
            .tree
            .focus()
            .map(|id| (self.focus_view, id))
    }

    pub fn blur(&mut self, view: usize, id: NodeId) {
        if self.focused() == Some((view, id)) {
            self.set_focus(view, None);
        }
    }

    fn live_focus(&self) -> Option<(usize, NodeId)> {
        self.focused().filter(|&(view, id)| !self.comp.views[view].tree.inert(id))
    }

    fn paint_then_wait(
        &mut self,
        out: &mut Vec<EngineEvent>,
        wait: Option<Duration>,
    ) -> io::Result<Option<Event>> {
        self.frame()?;
        self.sync_pointer_shape();
        self.emit_scroll_events(out);
        self.emit_input_lines(out);
        let out_empty = out.is_empty() && self.pending.is_empty();
        let mut first_wait = if !self.host_visible {
            if out_empty { wait } else { Some(Duration::ZERO) }
        } else if self.frame_deferred && let Some(due) = self.frame_due {
            Some(due.saturating_duration_since(Instant::now()).max(Duration::from_millis(1)))
        } else if self.animating() || self.frame_deferred {
            Some(self.until_next_animation_frame())
        } else if !out_empty {
            Some(Duration::ZERO)
        } else {
            wait
        };
        let deadlines = [
            self.clipboard.typed_paste_deadline(),
            self.defaults.deadline(),
            self.key_ack.deadline(),
            self.change_ack.deadline(),
            self.focus_click.as_ref().map(|(deadline, _)| *deadline),
            self.backend.deadline(),
            self.reveal_hold,
            self.scale_check.map(|(deadline, _)| deadline),
            self.next_image_check(),
        ];
        for deadline in deadlines.into_iter().flatten() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            first_wait = Some(first_wait.map_or(remaining, |w| w.min(remaining)));
        }
        if self.rows_pending() {
            first_wait = Some(first_wait.map_or(ROW_CATCH_UP_POLL, |w| w.min(ROW_CATCH_UP_POLL)));
        }
        match first_wait {
            Some(wait) => self.wait_precisely(wait),
            None => self.backend.poll(None),
        }
    }

    fn wait_precisely(&mut self, wait: Duration) -> io::Result<Option<Event>> {
        let deadline = Instant::now() + wait;
        let coarse_end = deadline - wait.min(PRECISE_WAIT_TAIL);
        if let Some(event) = self.backend.poll(Some(coarse_end.saturating_duration_since(Instant::now())))? {
            return Ok(Some(event));
        }
        if Instant::now() + PRECISE_WAIT_STEP < coarse_end {
            return Ok(None);
        }
        while let Some(left) = deadline.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()) {
            if let Some(event) = self.backend.poll(Some(Duration::ZERO))? {
                return Ok(Some(event));
            }
            std::thread::sleep(left.min(PRECISE_WAIT_STEP));
        }
        Ok(None)
    }

    pub fn pump(&mut self, wait: Option<Duration>) -> io::Result<Vec<EngineEvent>> {
        if !self.throttle_registered {
            self.throttle_registered = true;
            self.cpu_throttle.register_current_thread();
            crate::throttle::prefer_current_thread();
            if let Ok(waker) = self.backend.waker() {
                crate::image_cache::set_waker(move || waker.wake());
            }
        }

        self.drain_images();
        let mut out = Vec::new();
        out.append(&mut self.pending);
        if !out.is_empty() {
            self.drain_logs(&mut out);
            return Ok(out);
        }
        self.poll_metrics(&mut out)?;
        let mut event = self.backend.poll(Some(Duration::ZERO))?;
        let input_pending = event.is_some();
        if !input_pending {
            event = self.paint_then_wait(&mut out, wait)?;
        }
        while let Some(current) = event {
            self.handle_event(current, &mut out)?;
            event = self.backend.poll(Some(Duration::ZERO))?;
        }
        self.expire_default(&mut out)?;
        self.expire_key_ack(&mut out)?;
        self.expire_change_ack();
        self.expire_scale_check(&mut out);
        if let Some((deadline, point)) = self.focus_click
            && Instant::now() >= deadline
        {
            self.focus_click = None;
            for kind in [MouseKind::Down, MouseKind::Up] {
                self.handle_mouse(
                    Mouse {
                        kind,
                        button: MouseButton::Left,
                        mods: Mods::default(),
                        x: point.0 as i32,
                        y: point.1 as i32,
                    },
                    &mut out,
                )?;
            }
        }
        self.poll_metrics(&mut out)?;
        let now = Instant::now();
        let dt = now.duration_since(self.last_step).as_secs_f32().min(0.05);
        self.last_step = now;
        self.step_scrolls(dt);
        self.step_select_scroll(dt);
        self.step_bars(dt);
        if self.reveal {
            self.reveal = false;
            self.reveal_caret();
        }
        self.emit_scroll_events(&mut out);
        self.emit_input_lines(&mut out);
        self.drain_images();
        self.replay_held_input(&mut out)?;
        out.append(&mut self.pending);
        if !input_pending || self.frame_slot.elapsed() >= self.paint_interval_with_input_pending() {
            self.frame()?;
        }
        self.rehover_after_layout();
        if self.rows_pending() {
            self.catch_up_rows(input_pending || self.animating());
        }
        self.give_spare_time(input_pending || self.animating());
        self.sync_pointer_shape();
        self.drain_logs(&mut out);
        Ok(out)
    }

    pub fn drain_images(&mut self) {
        let drained = crate::image_cache::drain_completed();
        if drained.landed || drained.redraw {
            for view in &mut self.comp.views {
                view.tree.invalidate_images(drained.landed);
            }
        }
        for (view, node, image) in self
            .clipboard
            .resolve_pastes(self.backend.as_mut(), drained.pastes)
        {
            let mut out = std::mem::take(&mut self.pending);
            self.push_paste_image(view, node, image, &mut out);
            self.pending = out;
        }
    }

    pub fn set_log_capture(&mut self, on: bool) {
        logging::keep_in_memory(on);
        self.emit_logs = on;
    }

    pub fn set_log_file(&mut self, path: Option<std::path::PathBuf>) {
        logging::write_to_file(path);
    }

    fn drain_logs(&mut self, out: &mut Vec<EngineEvent>) {
        if !self.emit_logs {
            return;
        }
        let entries = logging::entries_after(self.log_cursor);
        if let Some(last) = entries.last() {
            self.log_cursor = last.seq + 1;
        }
        out.extend(entries.into_iter().map(EngineEvent::Log));
    }

    fn apply_colors(&mut self, colors: HostColors, out: &mut Vec<EngineEvent>) {
        if colors == self.colors {
            return;
        }
        self.colors = colors;
        logging::info(
            "engine",
            format!("colors changed, background {:?}", colors.background),
        );
        for view in &mut self.comp.views {
            view.tree.invalidate_all();
        }
        self.comp.dirty = true;
        out.push(EngineEvent::Colors { colors });
    }

    fn apply_device(&mut self, device: crate::device::Device) {
        if device == self.device {
            return;
        }
        logging::info("engine", format!("device {} lattice {:?}", device.name, device.lattice));
        self.fonts.set_text_metrics(device.text.clone());
        self.profile = device.scroll.clone();
        for view in &mut self.comp.views {
            view.tree.set_lattice(device.lattice);
            view.tree.mark_layout();
        }
        self.device = device;
        self.comp.dirty = true;
    }

    fn poll_metrics(&mut self, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        if let Some(metrics) = self.backend.poll_metrics()? {
            self.apply_metrics(metrics);
        }
        out.append(&mut self.pending);
        Ok(())
    }

    fn apply_metrics(&mut self, metrics: Metrics) {
        let Metrics { window, cell } = metrics;
        if window == self.comp.window && cell == self.cell {
            return;
        }
        let base_px = px_for_cell(self.cell_font(), cell, &self.device);
        logging::info(
            "engine",
            format!(
                "resize {}x{} cell {}x{} base {:.1}px -> {}x{} cell {}x{} base {base_px:.1}px",
                self.comp.window.0,
                self.comp.window.1,
                self.cell.0,
                self.cell.1,
                self.base_px,
                window.0,
                window.1,
                cell.0,
                cell.1,
            ),
        );
        crate::profiler::mark("resize", 0, || {
            format!("resize {}x{} cell {}x{}", window.0, window.1, cell.0, cell.1)
        });
        let base_changed = (base_px - self.base_px).abs() > 0.01;
        if cell != self.cell {
            self.scale_check = None;
            let from = Metrics { window: self.comp.window, cell: self.cell };
            let moved = moved_scale(&self.backend.all_display_scales(), self.display_scale, from, metrics);
            let scale = if moved != self.display_scale {
                let found = self.backend.display_scales();
                if found != [moved] {
                    logging::info("engine", format!("window lookup found {found:?} after a move to {moved}, checking again once the window settles"));
                    self.scale_check = Some((Instant::now() + SCALE_SETTLE, self.display_scale));
                }
                moved
            } else {
                let scales = self.backend.display_scales();
                if scales.contains(&self.display_scale) { self.display_scale } else { closest_scale(&scales, px_for_line(self.cell_font(), cell.1 as f32)) }
            };
            if scale != self.display_scale {
                let reason = if scale == moved { "window and cells scaled together" } else { "window lookup" };
                logging::info("engine", format!("display scale {} -> {scale} ({reason})", self.display_scale));
            }
            self.display_scale = scale;
        }
        self.comp.window = window;
        self.cell = cell;
        self.base_px = base_px;
        if self.fonts.set_pixels_per_point(self.display_scale) {
            for view in &mut self.comp.views {
                view.tree.mark_layout();
            }
        }
        let resized = self.comp.apply_layout(base_changed);
        self.push_resizes(resized);
    }
    fn expire_scale_check(&mut self, out: &mut Vec<EngineEvent>) {
        let Some((deadline, before)) = self.scale_check else {
            return;
        };
        if Instant::now() < deadline {
            return;
        }
        self.scale_check = None;
        let found = self.backend.display_scales();
        if found != [before] {
            return;
        }
        logging::info("engine", format!("display scale {} -> {before} (window lookup after the window settled)", self.display_scale));
        self.display_scale = before;
        if self.fonts.set_pixels_per_point(before) {
            for view in &mut self.comp.views {
                view.tree.mark_layout();
            }
        }
        let resized = self.comp.apply_layout(true);
        self.push_resizes(resized);
        out.append(&mut self.pending);
    }

    fn handle_event(&mut self, event: Event, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        if matches!(event, Event::Key(_) | Event::Mouse(_) | Event::Paste(_) | Event::ClipboardText(_) | Event::Wheel { .. }) {
            self.last_input = Instant::now();
        }
        if self.holds(&event) {
            self.held_input.push_back(event);
            return Ok(());
        }
        match event {
            Event::Closed => out.push(EngineEvent::HostClosed),
            Event::Message(message) => out.push(EngineEvent::Message(message)),
            Event::Wheel { at, steps, mods } => self.wheel_steps(at, &steps, mods, out),
            Event::WheelUnconfirmed => {
                self.unconfirmed_scroll.get_or_insert_with(Vec::new);
            }
            Event::WheelConfirmed => self.unconfirmed_scroll = None,
            Event::WheelBegan => {
                self.latch = scroll::Latch::default();
                self.rails = scroll::Rails::default();
            }
            Event::WheelRejected => self.undo_unconfirmed_scroll(),
            Event::Pinch { at, magnification } => self.pinch(at, magnification, out),
            Event::Resize(metrics) => self.apply_metrics(metrics),
            Event::Redraw => self.comp.dirty = true,
            Event::Key(key) => crate::profiler::span("input.key", || self.handle_key(key, out))?,
            Event::Paste(text) => {
                crate::profiler::mark("paste", self.active_view as u32, || {
                    format!("paste ({} chars)", text.chars().count())
                });
                self.bracketed_paste(text, out)?;
            }
            Event::ClipboardText(text) if !text.is_empty() => self.paste(text, out)?,
            Event::ClipboardText(_) => {}
            Event::Focus(focused) => {
                let gained = focused && !self.host_focused;
                let hover_was_ignored = self.hover_ignored();
                self.host_focused = focused;
                if !focused {
                    self.focus_click = None;
                    self.hover_started = None;
                    if self.hover_ignored() {
                        self.clear_hover(out);
                    }
                } else if gained && let Some(point) = self.cursor {
                    if focus_click_arms(
                        self.focus_click_enabled,
                        self.hover_started,
                        self.last_pointer_activity,
                        self.last_pointer_click,
                        Instant::now(),
                    ) {
                        self.focus_click = Some((Instant::now() + FOCUS_CLICK_DELAY, point));
                    }
                    if hover_was_ignored {
                        self.route_mouse(
                            Mouse {
                                kind: MouseKind::Move,
                                button: MouseButton::None,
                                mods: Mods::default(),
                                x: point.0 as i32,
                                y: point.1 as i32,
                            },
                            out,
                        )?;
                    }
                }
                out.push(EngineEvent::Focus { focused });
            }
            Event::Mouse(mouse) => crate::profiler::span("input.mouse", || self.handle_mouse(mouse, out))?,
            Event::ClipboardData { items, ok } => {
                if let Some(text) = self.clipboard.handle_clipboard_data(self.backend.as_mut(), items, ok)
                    && !text.is_empty()
                {
                    self.paste(text, out)?;
                }
                self.replay_held_input(out)?;
            }
            Event::ClipboardPaste { mimes, password, primary } => {
                let (view, node) = self
                    .live_focus()
                    .unwrap_or_else(|| (self.active_view, self.comp.views[self.active_view].tree.root()));
                self.clipboard
                    .paste_from_terminal(self.backend.as_mut(), view, node, &mimes, password.as_deref(), primary);
            }
            Event::Colors(colors) => self.apply_colors(colors, out),
            Event::Device(device) => self.apply_device(device),
            Event::Visible(visible) => {
                if visible != self.host_visible {
                    self.host_visible = visible;
                    self.reveal_hold = visible.then(|| Instant::now() + REVEAL_HOLD);
                    logging::info("engine", if visible { "host visible, painting resumed" } else { "host hidden, painting paused" });
                    crate::profiler::mark("visibility", 0, || if visible { "visible".into() } else { "hidden".into() });
                }
                out.push(EngineEvent::Visible { visible });
            }
        }
        self.emit_selection_change(out);
        Ok(())
    }

    fn holds(&self, event: &Event) -> bool {
        let input = matches!(event, Event::Key(_) | Event::Mouse(_) | Event::Paste(_) | Event::ClipboardText(_));
        let wheel = matches!(event, Event::Wheel { .. } | Event::Pinch { .. });
        (self.key_ack.is_awaiting() && input)
            || (self.defaults.is_held() && (input || wheel))
            || (self.clipboard.holds_input() && input)
    }

    fn replay_held_input(&mut self, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        while !self.defaults.is_held()
            && !self.key_ack.is_awaiting()
            && !self.clipboard.holds_input()
            && let Some(event) = self.held_input.pop_front()
        {
            self.handle_event(event, out)?;
        }
        Ok(())
    }

    pub fn set_clipboard(&mut self, text: &str) {
        if let Err(error) = self.backend.write_clipboard(text) {
            logging::warn("engine", format!("clipboard write failed: {error}"));
        }
    }

    pub fn set_title(&mut self, text: &str) {
        if let Err(error) = self.backend.set_title(text) {
            logging::warn("engine", format!("title write failed: {error}"));
        }
    }

    pub fn report_resume(&mut self, body: &str) {
        if let Err(error) = self.backend.report_resume(body) {
            logging::warn("engine", format!("resume report write failed: {error}"));
        }
    }

    pub fn set_status(&mut self, status: &crate::backend::ProgramStatus) {
        if let Err(error) = self.backend.set_status(status) {
            logging::warn("engine", format!("status write failed: {error}"));
        }
    }

    pub fn request_clipboard_image(&mut self, view: usize) {
        let root = self.comp.views[view].tree.root();
        self.clipboard.request_paste(self.backend.as_ref(), view, root);
    }

    fn begin_rich_capture(
        &mut self,
        view: usize,
        text: String,
        marks: Vec<(NodeId, crate::text_input::Mark)>,
    ) -> io::Result<()> {
        let event = self
            .clipboard
            .begin_rich_capture(self.backend.as_mut(), view, text, marks)?;
        self.pending.extend(event);
        Ok(())
    }

    // Reports the text as written to the clipboard, without inline mark placeholders; parts keep the node's own offsets.
    fn push_copy(&mut self, view: usize, from: NodeId, text: String, ranges: Vec<(NodeId, std::ops::Range<usize>)>) {
        let text = text.chars().filter(|&c| c != crate::text_input::MARK_CHAR).collect();
        let fonts = &mut self.fonts;
        let base_px = self.base_px;
        self.comp.views[view].tree.flush_layout(fonts, base_px);
        let tree = &self.comp.views[view].tree;
        let parts = ranges
            .into_iter()
            .filter_map(|(id, range)| {
                let key = tree.key_of(id)?.to_string();
                let rects = tree.range_rects(id, range.clone(), &self.fonts);
                Some(CopyPart { key, start: range.start, end: range.end, rects })
            })
            .collect();
        let path = std::iter::successors(Some(from), |&id| tree.parent(id)).collect();
        self.pending.push(EngineEvent::Copy { view, path, text, parts });
    }

    pub fn attach_rich_clipboard(&mut self, token: u64, marks: Vec<(usize, String)>) {
        self.clipboard.attach_rich(self.backend.as_mut(), token, marks);
    }

}


// A text node's share of a copy: its key, the copied byte range, and one rect per line it covers in view pixels.
#[derive(Debug, Clone, PartialEq)]
pub struct CopyPart {
    pub key: String,
    pub start: usize,
    pub end: usize,
    pub rects: Vec<PxRect>,
}

fn closest_scale(scales: &[f32], base_px: f32) -> f32 {
    let distance = |scale: f32| (base_px / 14.0 / scale).ln().abs();
    scales.iter().copied().min_by(|a, b| distance(*a).total_cmp(&distance(*b))).unwrap_or(1.0)
}

fn moved_scale(scales: &[f32], scale: f32, from: Metrics, to: Metrics) -> f32 {
    let ratio = |from: u32, to: u32| to as f32 / from.max(1) as f32;
    let near = |value: f32, target: f32, tolerance: f32| (value - target).abs() <= target * tolerance;
    let grown = ratio(from.window.0, to.window.0);
    if !near(ratio(from.window.1, to.window.1), grown, 0.05) || !near(ratio(from.cell.1, to.cell.1), grown, 0.1) {
        return scale;
    }
    scales.iter().copied().find(|&other| near(other, scale * grown, 0.05)).unwrap_or(scale)
}

pub fn px_for_cell(font: &crate::fonts::Font, cell: (u32, u32), device: &crate::Device) -> f32 {
    let (width, height) = (cell.0 as f32, cell.1 as f32);
    let line = match font.cell_advance(100.0) {
        Some(advance) if draws_pixels(device) => {
            let line_at = |width: f32| font.primary().line_metrics(width * 100.0 / advance).new_line_size;
            let shortest = line_at(width - 0.5).ceil();
            height.clamp(shortest, line_at(width + 0.5).floor().max(shortest))
        }
        _ => height,
    };
    px_for_line(font, line)
}

fn px_for_line(font: &crate::fonts::Font, line: f32) -> f32 {
    (line * 100.0 / font.primary().line_metrics(100.0).new_line_size).clamp(6.0, 512.0)
}

fn draws_pixels(device: &crate::Device) -> bool {
    device.lattice == (1.0, 1.0)
}

fn focus_click_arms(
    enabled: bool,
    hover_started: Option<Instant>,
    last_pointer_activity: Option<Instant>,
    last_pointer_click: Option<Instant>,
    now: Instant,
) -> bool {
    enabled
        && hover_started.is_some_and(|at| now.duration_since(at) >= FOCUS_CLICK_MIN_HOVER)
        && last_pointer_activity
            .is_some_and(|at| now.duration_since(at) <= FOCUS_CLICK_POINTER_WINDOW)
        && last_pointer_click
            .is_none_or(|click| now.duration_since(click) > FOCUS_CLICK_POINTER_WINDOW)
}

