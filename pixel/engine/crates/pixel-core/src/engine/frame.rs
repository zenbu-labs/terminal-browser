use std::io;
use std::time::{Duration, Instant};

use super::{Engine, HighlightArea};
use crate::backend::ByteRateLimit;
use crate::logging;
use crate::scene::{Damage, Frame, Op, Shift, ViewFrame};
use crate::surfaces::Rect;

const PAINT_INTERVAL_WITH_INPUT_PENDING: Duration = Duration::from_millis(16);
const UNCAPPED_ANIMATION_STEP: Duration = Duration::from_millis(6);
pub(super) const PRESENT_AFTER_MAX: Duration = Duration::from_micros(7300);
const PRESENT_AFTER_MIN: Duration = Duration::from_micros(2500);
const PRESENT_MARGIN: Duration = Duration::from_millis(1);
const PRESENT_RELAX_PER_FRAME: Duration = Duration::from_micros(50);
const RECENT_FRAMES: usize = 120;
pub(super) const DEFAULT_MAX_FPS: f32 = 0.0;

const IMAGE_CHECK_INTERVAL: Duration = Duration::from_millis(16);

impl Engine {
    pub fn set_max_fps(&mut self, fps: f32) {
        self.max_fps = fps.max(0.0);
        logging::info("engine", format!("max fps {}", if self.max_fps > 0.0 { self.max_fps.to_string() } else { "uncapped".to_string() }));
    }

    pub(super) fn frame_interval(&self) -> Duration {
        if self.max_fps > 0.0 {
            Duration::from_secs_f32(1.0 / self.max_fps)
        } else {
            Duration::ZERO
        }
    }

    pub(super) fn paint_interval_with_input_pending(&self) -> Duration {
        let interval = self.frame_interval();
        if interval.is_zero() {
            PAINT_INTERVAL_WITH_INPUT_PENDING
        } else {
            interval.min(PAINT_INTERVAL_WITH_INPUT_PENDING)
        }
    }

    pub(super) fn until_next_animation_frame(&self) -> Duration {
        let interval = self.frame_interval();
        if interval.is_zero() {
            return UNCAPPED_ANIMATION_STEP;
        }
        (self.frame_slot + interval)
            .checked_duration_since(Instant::now())
            .filter(|wait| !wait.is_zero())
            .unwrap_or(interval)
    }

    fn next_frame_at(&self) -> Option<Instant> {
        let wait = transfer_wait(self.last_frame_bytes, self.backend.byte_rate_limit())
            .max(capped_transfer_wait(self.backend.last_image_bytes(), self.backend.image_rate_limit()));
        next_frame_at(self.frame_slot, self.frame_interval(), self.last_frame, wait)
            .max(self.paint_held_until)
            .max(self.change_ack.deadline())
    }

    pub fn hold_paint(&mut self, limit: Duration) {
        self.paint_held_until = Some(Instant::now() + limit);
    }

    pub fn release_paint(&mut self) {
        self.paint_held_until = None;
    }

    pub fn since_input(&self) -> Duration {
        self.last_input.elapsed()
    }

    pub fn idle(&self) -> bool {
        !self.host_visible || (!self.frame_deferred && !self.draws_something())
    }

    pub fn shown(&mut self) {
        if self.reveal_hold.take().is_some() {
            self.comp.dirty = true;
        }
    }

    pub(super) fn next_image_check(&self) -> Option<Instant> {
        let checking = self.host_visible && self.comp.active_views().iter().any(|&i| self.comp.views[i].tree.checking_images());
        (checking && !self.draws_something()).then(|| Instant::now() + IMAGE_CHECK_INTERVAL)
    }

    pub(super) fn draws_something(&self) -> bool {
        self.has_content()
            && (self.comp.dirty
                || self.backend.pending_present()
                || self.comp.active_views().iter().any(|&i| {
                    let view = &self.comp.views[i];
                    view.tree.dirty() || !view.damage_parts.is_empty() || view.shader_pass || view.scene_size != view.size
                }))
    }

    fn has_content(&self) -> bool {
        self.opened
            || self.comp.active_views().iter().any(|&i| {
                let tree = &self.comp.views[i].tree;
                !tree.children(tree.root()).is_empty()
            })
    }

    pub(super) fn frame(&mut self) -> io::Result<()> {
        self.apply_scroll_requests();
        self.tick_shaders();
        if !self.host_visible {
            return self.keep_presenter_tidy_while_hidden();
        }
        self.opened = self.has_content();
        if !self.opened {
            return Ok(());
        }
        if let Some(until) = self.reveal_hold {
            if Instant::now() < until {
                return Ok(());
            }
            self.reveal_hold = None;
        }
        if !self.draws_something() {
            for i in self.comp.active_views() {
                let tree = &mut self.comp.views[i].tree;
                if tree.checking_images() {
                    tree.refresh_changed_images();
                }
            }
        }
        let now = Instant::now();
        if let Some(due) = self.next_frame_at()
            && now < due
        {
            self.frame_deferred = self.draws_something();
            if self.frame_deferred {
                self.frame_due = Some(due);
                self.note_frame_wanted();
                return Ok(());
            }
        } else {
            self.frame_deferred = false;
        }
        self.frame_due = None;
        self.sync_hover();
        self.backend.before_frame()?;
        if !self.draws_something() {
            self.backend.idle()?;
        }
        let active = self.comp.active_views();
        let work: Vec<(usize, bool)> = active
            .iter()
            .filter_map(|&i| {
                let view = &self.comp.views[i];
                let resized = view.scene_size != view.size;
                (resized || view.tree.dirty() || !view.damage_parts.is_empty() || view.shader_pass).then_some((i, resized))
            })
            .collect();
        if self.backend.pending_present() {
            self.comp.dirty = true;
        }
        if work.is_empty() && !self.comp.dirty {
            return Ok(());
        }
        let cpu = crate::profiler::cpu_us();
        crate::image_cache::begin_frame(active.iter().flat_map(|&i| self.comp.views[i].tree.images_on_screen()));
        crate::profiler::span("frame", || -> io::Result<()> {
            let start = Instant::now();
            let interval = self.frame_interval();
            let slot = slot_for(self.frame_slot, interval, start);
            self.backend.schedule_present((!interval.is_zero()).then(|| slot + self.present_after));
            let mut damage: Vec<(usize, Option<Vec<Rect>>, Option<Shift>)> = Vec::new();
            for (i, resized) in work {
                let size = self.comp.views[i].size;
                if size.0 == 0 || size.1 == 0 {
                    continue;
                }
                crate::profiler::set_view(i as u32);
                let fonts = &mut self.fonts;
                let base_px = self.base_px;
                let view = &mut self.comp.views[i];
                let mut parts = std::mem::take(&mut view.damage_parts);
                let shader_pass = std::mem::take(&mut view.shader_pass);
                view.tree.flush_layout(fonts, base_px);
                view.tree.start_image_sweep();
                if view.tree.refresh_changed_images() {
                    view.tree.flush_layout(fonts, base_px);
                }
                for surface in view.tree.take_changed_surfaces() {
                    for (abs, visible) in view.tree.surface_rects(surface) {
                        let whole_node = Rect::sized(abs.w.max(0.0) as u32, abs.h.max(0.0) as u32);
                        parts.push(super::embed::offset(whole_node, abs, visible));
                    }
                }
                let mut everything = resized.then_some("resized");
                let mut shift = None;
                if resized || view.tree.dirty() {
                    let crate::record::Recorded { scene, damage: changed, shift: moved } = crate::record::record_changes(&mut view.tree, fonts, &view.scene, resized);
                    shift = moved.map(|mut shift| {
                        shift.over = shift.over.into_iter().map(|r| r.clamped(size.0, size.1)).filter(|r| !r.is_empty()).collect();
                        shift
                    });
                    if crate::verify::enabled() {
                        let drift = crate::verify::drifted(&crate::record::record_scene(&view.tree, fonts).root, &scene.root);
                        if let Some(drift) = drift {
                            crate::verify::report(&format!("view {i} MISMATCH kept a stale recording of {drift}"), false);
                        }
                    }
                    view.scene = scene;
                    view.scene_size = size;
                    view.shaders = view.scene.root.has_shaders();
                    view.scene.root.shader_runs(&mut |run| view.shaders_running |= !run.ended && run.program.0.is_animated());
                    match changed {
                        Some(changed) => parts.extend(changed.into_iter().map(|r| Rect::covering(r.outset(1.0)))),
                        None => everything = everything.or(Some("everything was invalidated")),
                    }
                }
                let window = crate::tree::PxRect { x: 0.0, y: 0.0, w: size.0 as f32, h: size.1 as f32 };
                view.zoomed.update(&view.scene, window, &mut parts, &mut shift, view.tree.any_zoomed());
                let parts: Vec<Rect> = parts.into_iter().map(|r| r.clamped(size.0, size.1)).filter(|r| !r.is_empty()).collect();
                let parts = crate::surfaces::merge_damage(parts);
                let area: u64 = parts.iter().map(|r| r.area()).sum();
                crate::profiler::count("damage.px", || area);
                if area * 10 > u64::from(size.0) * u64::from(size.1) * 9 {
                    everything = everything.or(Some("the damage covers most of the view"));
                }
                if let Some(why) = everything {
                    if crate::verify::enabled() {
                        crate::verify::report(&format!("view {i} whole: {why} ({area}px in {} rects)", parts.len()), true);
                    }
                    damage.push((i, None, None));
                } else if !parts.is_empty() || shader_pass {
                    if let Some(shift) = &shift {
                        crate::profiler::count("shift.px", || shift.rect.area());
                    }
                    damage.push((i, Some(parts), shift));
                }
            }
            self.comp.dirty |= !damage.is_empty();
            crate::profiler::set_view(0);
            if !self.comp.dirty {
                return Ok(());
            }
            let overlay = self.overlay_ops();
            let relayout = std::mem::take(&mut self.comp.relayout);
            let views: Vec<ViewFrame<'_>> = active
                .iter()
                .map(|&i| {
                    let view = &self.comp.views[i];
                    let (damage, shift) = match damage.iter().find(|(v, _, _)| *v == i) {
                        Some((_, None, _)) => (Damage::Whole, None),
                        Some((_, Some(parts), shift)) => (Damage::Parts(parts), shift.as_ref()),
                        None => (Damage::None, None),
                    };
                    ViewFrame { view: i, origin_x: view.origin_x, size: view.size, clear: view.clear_color, scene: view.zoomed.scene().unwrap_or(&view.scene), damage, shift }
                })
                .collect();
            let frame = Frame {
                window: self.comp.window,
                fonts: &self.fonts,
                views: &views,
                divider: self.comp.divider(),
                overlay: &overlay,
                relayout,
                input: self.focused().map(|(view, id)| (view, id.to_bits())),
            };
            let bytes = crate::profiler::span("draw", || self.backend.present(frame))?;
            self.comp.dirty = false;
            self.finish_frame(start, slot, bytes, cpu)
        })
    }

    fn keep_presenter_tidy_while_hidden(&mut self) -> io::Result<()> {
        self.frame_deferred = false;
        self.frame_due = None;
        self.backend.before_frame()?;
        self.backend.idle()
    }

    fn finish_frame(&mut self, start: Instant, slot: Instant, bytes: usize, cpu: Option<(u64, u64)>) -> io::Result<()> {
        crate::profiler::count("bytes", || bytes as u64);
        if bytes > 0 {
            self.presented.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        if let Some((thread_before, process_before)) = cpu
            && let Some((thread_after, process_after)) = crate::profiler::cpu_us()
        {
            crate::profiler::count("cpu.frame_thread_us", || thread_after - thread_before);
            crate::profiler::count("cpu.frame_process_us", || process_after - process_before);
        }
        self.last_frame_bytes = bytes;
        let gap = start.duration_since(self.last_frame).as_secs_f32();
        self.last_frame = start;
        self.frame_slot = slot;
        if let Some(ready) = self.backend.take_presented_at() {
            self.note_ready(ready.saturating_duration_since(slot));
        }
        let ema = |old: f32, new: f32| if old == 0.0 { new } else { old * 0.9 + new * 0.1 };
        self.stats.frame_ms = ema(self.stats.frame_ms, start.elapsed().as_secs_f32() * 1000.0);
        if gap < 0.25 {
            self.stats.fps = ema(self.stats.fps, 1.0 / gap);
        }
        if self.moving() {
            self.note_frame_wanted();
        }
        Ok(())
    }

    fn note_ready(&mut self, took: Duration) {
        if self.ready_times.len() == RECENT_FRAMES {
            self.ready_times.pop_front();
        }
        self.ready_times.push_back(took);
        let slowest = self.ready_times.iter().max().copied().unwrap_or_default();
        let target = (slowest + PRESENT_MARGIN).clamp(PRESENT_AFTER_MIN, PRESENT_AFTER_MAX);
        self.present_after = target.max(self.present_after.saturating_sub(PRESENT_RELAX_PER_FRAME));
    }

    fn note_frame_wanted(&self) {
        if let Some(now) = crate::profiler::now_ms() {
            crate::profiler::emit("frame.wanted", now, 0.0, None);
        }
    }

    pub(super) fn sync_hover(&mut self) {
        for i in self.comp.active_views() {
            let hovered = self.hover.as_ref().filter(|(view, _)| *view == i).map(|(_, path)| path.clone()).unwrap_or_default();
            self.comp.views[i].tree.set_hovered(hovered);
        }
    }

    fn overlay_ops(&self) -> Vec<Op> {
        let mut ops = Vec::new();
        if let Some((view, id, area)) = self.highlight {
            self.node_overlay(view, id, area, false, &mut ops);
        }
        if self.inspect_mode
            && let Some(id) = self.inspect_hover
        {
            self.node_overlay(self.inspect_view, id, HighlightArea::All, true, &mut ops);
        }
        ops
    }
}

fn capped_transfer_wait(bytes: usize, budget: Option<f32>) -> Duration {
    budget
        .filter(|rate| rate.is_finite() && *rate > 0.0)
        .and_then(|rate| Duration::try_from_secs_f32((bytes as f32 / rate).min(0.2)).ok())
        .unwrap_or(Duration::ZERO)
}

fn transfer_wait(bytes: usize, budget: Option<ByteRateLimit>) -> Duration {
    match budget {
        Some(ByteRateLimit::Auto(rate)) => capped_transfer_wait(bytes, Some(rate)),
        Some(ByteRateLimit::Explicit(rate)) if rate.is_finite() && rate > 0.0 => {
            Duration::try_from_secs_f32(bytes as f32 / rate).unwrap_or(Duration::MAX)
        }
        _ => Duration::ZERO,
    }
}

fn next_frame_at(slot: Instant, interval: Duration, last_start: Instant, transfer: Duration) -> Option<Instant> {
    let paced = (!interval.is_zero()).then(|| slot.checked_add(interval)).flatten();
    let transferred = (!transfer.is_zero()).then(|| last_start.checked_add(transfer)).flatten();
    paced.max(transferred)
}

fn slot_for(previous: Instant, interval: Duration, start: Instant) -> Instant {
    let next = previous + interval;
    if !interval.is_zero() && start >= next && start < next + interval { next } else { start }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_transfer_wait_between_one_and_two_intervals_is_kept_even_when_frames_snap_to_earlier_slots() {
        let interval = Duration::from_secs_f64(1.0 / 60.0);
        let transfer = Duration::from_millis(24);
        let origin = Instant::now();
        let (mut slot, mut start) = (origin, origin);
        let mut starts = vec![start];
        for _ in 0..10 {
            start = next_frame_at(slot, interval, start, transfer).unwrap();
            slot = slot_for(slot, interval, start);
            starts.push(start);
        }
        for pair in starts.windows(2) {
            assert!(pair[1] - pair[0] >= transfer, "frames {:?} apart", pair[1] - pair[0]);
        }
    }

    #[test]
    fn without_a_transfer_wait_frames_follow_the_slot_grid() {
        let interval = Duration::from_millis(10);
        let origin = Instant::now();
        assert_eq!(next_frame_at(origin, interval, origin + Duration::from_millis(3), Duration::ZERO), Some(origin + interval));
        assert_eq!(next_frame_at(origin, Duration::ZERO, origin, Duration::ZERO), None);
    }

    #[test]
    fn explicit_byte_rate_keeps_transfer_waits_over_200ms_while_auto_stays_capped() {
        let origin = Instant::now();
        let bytes = 300_000;
        let rate = 500_000.0;

        let explicit = transfer_wait(bytes, Some(ByteRateLimit::Explicit(rate)));
        assert!(explicit >= Duration::from_millis(600));
        assert!(explicit < Duration::from_millis(601));
        assert_eq!(next_frame_at(origin, Duration::ZERO, origin, explicit), Some(origin + explicit));

        let auto = transfer_wait(bytes, Some(ByteRateLimit::Auto(rate)));
        assert_eq!(auto, Duration::from_secs_f32(0.2));
        assert_eq!(next_frame_at(origin, Duration::ZERO, origin, auto), Some(origin + auto));

        assert_eq!(capped_transfer_wait(bytes, Some(rate)), Duration::from_secs_f32(0.2));
        assert_eq!(transfer_wait(bytes, Some(ByteRateLimit::Explicit(0.0))), Duration::ZERO);
        assert_eq!(transfer_wait(bytes, Some(ByteRateLimit::Explicit(f32::NAN))), Duration::ZERO);
        assert_eq!(next_frame_at(origin, Duration::ZERO, origin, Duration::MAX), None);
    }
}
