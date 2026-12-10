use std::collections::VecDeque;
use std::time::{Duration, Instant};

use pixel_core::backend::Event;
use pixel_core::logging;
use pixel_core::{Mods, Mouse, MouseKind};

use super::{NativeScroll, TrackpadHelper};
use super::Waker;
use super::hover::HoverOracle;
use super::pairing::{Mark, NativePairing};

const PINCH_HOVER_WINDOW: Duration = Duration::from_millis(2000);

pub type Pane = ((f32, f32), (f32, f32));

pub struct NativeInput {
    native: Option<NativeScroll>,
    use_native: bool,
    native_delivering: bool,
    pairing: NativePairing,
    hover_oracle: HoverOracle,
}

impl Default for NativeInput {
    fn default() -> Self {
        Self {
            native: None,
            use_native: false,
            native_delivering: false,
            pairing: NativePairing::new(),
            hover_oracle: HoverOracle::new(),
        }
    }
}

impl NativeInput {
    pub fn start(&mut self, setting: &TrackpadHelper, waker: Option<Waker>) {
        self.native = NativeScroll::spawn(setting, waker);
        self.use_native = self.native.is_some();
    }

    pub fn stop(&mut self) {
        self.native = None;
        self.use_native = false;
    }

    pub fn active(&self) -> bool {
        self.use_native
    }

    pub fn invalidate(&mut self) {
        self.hover_oracle.invalidate();
    }

    fn ingest_native(&mut self, (pane, pad): Pane, pixel_mouse: bool) {
        let Some(native) = &mut self.native else {
            return;
        };
        let events = native.drain();
        let scale = native.scale;
        if native.dead() {
            logging::warn(
                "engine",
                "native scroll helper exited; falling back to wheel ticks",
            );
            self.native = None;
            self.pairing.reset();
            self.hover_oracle.invalidate();
            return;
        }
        if !self.use_native {
            return;
        }
        let now = Instant::now();
        self.pairing
            .ingest(events, scale, now, &mut self.hover_oracle, pane, pad);
        if let Some(native) = &mut self.native {
            native.request_positions(pixel_mouse);
        }
    }

    pub fn drain_native(
        &mut self,
        extent: Pane,
        pixel_mouse: bool,
        pointer: Option<(f32, f32)>,
        last_pointer_activity: Option<Instant>,
        queued: &mut VecDeque<Event>,
    ) {
        self.ingest_native(extent, pixel_mouse);
        let (mut zoom, scrolls) = self.pairing.take();
        let unsure_zoom = self.pairing.take_unsure_zoom();
        if last_pointer_activity.is_some_and(|at| at.elapsed() < PINCH_HOVER_WINDOW) {
            zoom *= unsure_zoom;
        }
        let magnification = zoom - 1.0;
        if magnification != 0.0 {
            queued.push_back(Event::Pinch { at: pointer, magnification });
        }
        let mut marks: Vec<(usize, Option<Mark>)> = self.pairing.take_marks().into_iter().map(|(at, mark)| (at, Some(mark))).collect();
        marks.extend(self.pairing.take_swipes().into_iter().map(|at| (at, None)));
        marks.sort_by_key(|&(at, _)| at);
        if !scrolls.is_empty() && !self.native_delivering {
            self.native_delivering = true;
            logging::info("engine", "native scroll delivering");
        }
        let wheel = |steps: &[(f32, f32)], queued: &mut VecDeque<Event>| {
            if !steps.is_empty() {
                queued.push_back(Event::Wheel {
                    at: pointer,
                    steps: steps.iter().map(|&(dx, dy)| (-dx, -dy)).collect(),
                    mods: Mods::default(),
                });
            }
        };
        let mut from = 0;
        for (at, mark) in marks {
            let at = at.min(scrolls.len());
            wheel(&scrolls[from..at], queued);
            from = at;
            queued.push_back(match mark {
                Some(Mark::Unconfirmed) => Event::WheelUnconfirmed,
                Some(Mark::Confirmed) => Event::WheelConfirmed,
                Some(Mark::Rejected) => Event::WheelRejected,
                None => Event::WheelBegan,
            });
        }
        wheel(&scrolls[from..], queued);
    }

    pub fn wake_due(&self) -> Option<Instant> {
        let rearm = self.native.as_ref().and_then(NativeScroll::rearm_due);
        [self.pairing.settle_due(), rearm].into_iter().flatten().min()
    }

    pub fn swallows(&mut self, mouse: &Mouse, extent: Pane, pixel_mouse: bool) -> bool {
        if !(self.use_native && self.native.is_some()) {
            return false;
        }
        let point = (mouse.x as f32, mouse.y as f32);
        let now = Instant::now();
        let scrolling = matches!(
            mouse.kind,
            MouseKind::ScrollUp | MouseKind::ScrollDown | MouseKind::ScrollLeft | MouseKind::ScrollRight
        );
        self.pairing.on_pointer_report();
        self.ingest_native(extent, pixel_mouse);
        let located = pixel_mouse.then_some(point);
        if scrolling && mouse.mods == Mods::default() {
            if self.pairing.on_wheel_tick(located, now, &mut self.hover_oracle) {
                return true;
            }
        } else if scrolling {
            self.pairing.on_modified_wheel_report();
        } else if let Some(located) = located {
            self.hover_oracle.note_local(located, now);
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native::{NativeEvent, PHASE_BEGAN};

    const PANE: Pane = ((800.0, 600.0), (16.0, 32.0));

    fn located() -> NativeInput {
        let mut input = NativeInput::default();
        let now = Instant::now();
        for _ in 0..3 {
            input.hover_oracle.note_cursor((500.0, 500.0), now);
            input.hover_oracle.note_local((400.0, 300.0), now);
        }
        input
    }

    fn feed(input: &mut NativeInput, events: Vec<NativeEvent>) {
        let ((width, height), pad) = PANE;
        input.pairing.ingest(
            events,
            1.0,
            Instant::now(),
            &mut input.hover_oracle,
            (width, height),
            pad,
        );
    }

    fn pinches(input: &mut NativeInput) -> usize {
        let mut queued = VecDeque::new();
        input.drain_native(PANE, true, None, None, &mut queued);
        queued
            .iter()
            .filter(|event| matches!(event, Event::Pinch { .. }))
            .count()
    }

    fn pinch(point: (f32, f32)) -> NativeEvent {
        NativeEvent::Zoom {
            magnification: 0.1,
            point: Some(point),
        }
    }

    fn scroll(delta_y: f32, phase: u32) -> NativeEvent {
        NativeEvent::Scroll {
            delta_x: 0.0,
            delta_y,
            precise: true,
            phase,
            point: Some((500.0, 500.0)),
        }
    }

    #[test]
    fn scrolls_reach_the_engine_between_their_marks_and_swipe_starts_in_order() {
        let mut input = located();
        feed(&mut input, vec![scroll(10.0, PHASE_BEGAN), scroll(10.0, 0), scroll(5.0, PHASE_BEGAN)]);
        let mut queued = VecDeque::new();
        input.drain_native(PANE, true, None, None, &mut queued);
        let kinds: Vec<String> = queued
            .iter()
            .map(|event| match event {
                Event::Wheel { steps, .. } => format!("wheel {}", steps.len()),
                other => format!("{other:?}"),
            })
            .collect();
        assert_eq!(kinds, ["WheelUnconfirmed", "WheelBegan", "wheel 2", "WheelRejected", "WheelUnconfirmed", "WheelBegan", "wheel 1"]);
    }

    // a pinch never produces a wheel report, so it stays gated by geometry alone
    #[test]
    fn a_pinch_over_a_located_pane_zooms_without_waiting_for_a_tick() {
        let mut input = located();
        feed(&mut input, vec![pinch((500.0, 500.0))]);
        assert_eq!(pinches(&mut input), 1);

        feed(&mut input, vec![pinch((1400.0, 500.0))]);
        assert_eq!(pinches(&mut input), 0, "the pointer is elsewhere");
    }

    #[test]
    fn a_pinch_is_judged_where_it_happened_not_where_the_pointer_went_next() {
        let mut input = located();
        feed(&mut input, vec![pinch((1400.0, 500.0)), NativeEvent::Cursor { point: (500.0, 500.0) }]);
        assert_eq!(pinches(&mut input), 0, "it ended over the pane, but the pinch was elsewhere");

        feed(&mut input, vec![
            NativeEvent::Window { rect: Some((450.0, 450.0, 100.0, 100.0)) },
            pinch((500.0, 500.0)),
            NativeEvent::Window { rect: None },
        ]);
        assert_eq!(pinches(&mut input), 0, "another window was on top when it happened");
    }

    #[test]
    fn a_pinch_right_after_an_unconfirmed_scroll_still_zooms() {
        let mut input = located();
        feed(&mut input, vec![scroll(30.0, PHASE_BEGAN), scroll(30.0, 0)]);
        feed(&mut input, vec![pinch((500.0, 500.0))]);
        assert_eq!(pinches(&mut input), 1);
    }
}
