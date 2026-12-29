use std::collections::VecDeque;
use std::time::{Duration, Instant};

use pixel_core::backend::Event;
use pixel_core::logging;
use pixel_core::{Mods, Mouse, MouseKind};

use super::{NativeScroll, TrackpadHelper};
use super::Waker;
use super::hover::{HoverOracle, apart};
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
        self.queue_pinch(pointer, last_pointer_activity, queued);
        let scrolls = self.pairing.take_scrolls();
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

    fn queue_pinch(&mut self, pointer: Option<(f32, f32)>, last_pointer_activity: Option<Instant>, queued: &mut VecDeque<Event>) {
        let (mut zoom, unsure_zoom) = self.pairing.take_zoom();
        if last_pointer_activity.is_some_and(|at| at.elapsed() < PINCH_HOVER_WINDOW) {
            zoom *= unsure_zoom;
        }
        let magnification = zoom - 1.0;
        if magnification != 0.0 {
            queued.push_back(Event::Pinch { at: pointer, magnification });
        }
    }

    pub fn wake_due(&self) -> Option<Instant> {
        let rearm = self.native.as_ref().and_then(NativeScroll::rearm_due);
        [self.pairing.settle_due(), rearm].into_iter().flatten().min()
    }

    pub fn shown(&mut self, shown: bool, extent: Pane, pixel_mouse: bool) {
        self.ingest_native(extent, pixel_mouse);
        if shown {
            self.pairing.on_shown();
        } else {
            self.pairing.on_maybe_hidden();
        }
    }

    pub fn swallows(
        &mut self,
        mouse: &Mouse,
        extent: Pane,
        pixel_mouse: bool,
        previous_pointer: Option<(f32, f32)>,
        last_pointer_activity: Option<Instant>,
        queued: &mut VecDeque<Event>,
    ) -> bool {
        if !(self.use_native && self.native.is_some()) {
            return false;
        }
        self.note_report(mouse, extent, pixel_mouse, previous_pointer, last_pointer_activity, queued)
    }

    fn note_report(
        &mut self,
        mouse: &Mouse,
        extent: Pane,
        pixel_mouse: bool,
        previous_pointer: Option<(f32, f32)>,
        last_pointer_activity: Option<Instant>,
        queued: &mut VecDeque<Event>,
    ) -> bool {
        let point = (mouse.x as f32, mouse.y as f32);
        let now = Instant::now();
        let scrolling = matches!(
            mouse.kind,
            MouseKind::ScrollUp | MouseKind::ScrollDown | MouseKind::ScrollLeft | MouseKind::ScrollRight
        );
        self.pairing.on_pointer_report();
        self.ingest_native(extent, pixel_mouse);
        if let (Some(pinched), Some(previous)) = (self.pairing.zoomed_at(), previous_pointer)
            && apart(pinched, previous) < apart(pinched, point)
        {
            self.queue_pinch(previous_pointer, last_pointer_activity, queued);
        }
        self.pairing.on_pointer_report();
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
    use pixel_core::MouseButton;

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

    fn on_screen() -> NativeInput {
        let mut input = located();
        input.pairing.on_pointer_report();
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

    #[test]
    fn a_pinch_over_a_located_pane_zooms_without_waiting_for_a_tick() {
        let mut input = on_screen();
        feed(&mut input, vec![pinch((500.0, 500.0))]);
        assert_eq!(pinches(&mut input), 1);

        feed(&mut input, vec![pinch((1400.0, 500.0))]);
        assert_eq!(pinches(&mut input), 0, "the pointer is elsewhere");
    }

    #[test]
    fn a_pinch_is_judged_where_it_happened_not_where_the_pointer_went_next() {
        let mut input = on_screen();
        feed(&mut input, vec![pinch((1400.0, 500.0)), NativeEvent::Cursor { point: (500.0, 500.0), at: Instant::now() }]);
        assert_eq!(pinches(&mut input), 0, "it ended over the pane, but the pinch was elsewhere");

        feed(&mut input, vec![
            NativeEvent::Window { rect: Some((450.0, 450.0, 100.0, 100.0)) },
            pinch((500.0, 500.0)),
            NativeEvent::Window { rect: None },
        ]);
        assert_eq!(pinches(&mut input), 0, "another window was on top when it happened");
    }

    #[test]
    fn a_pinch_that_arrives_with_the_next_move_zooms_where_the_pointer_was() {
        let mut input = on_screen();
        feed(&mut input, vec![pinch((500.0, 500.0))]);
        let moved = Mouse { kind: MouseKind::Move, button: MouseButton::None, mods: Mods::default(), x: 700, y: 300 };
        let mut queued = VecDeque::new();
        assert!(!input.note_report(&moved, PANE, true, Some((400.0, 300.0)), None, &mut queued));
        assert!(matches!(queued.pop_front(), Some(Event::Pinch { at: Some((400.0, 300.0)), .. })));
        assert_eq!(pinches(&mut input), 0, "it zooms once");
    }

    #[test]
    fn a_pinch_after_a_move_that_arrive_together_zooms_where_the_pointer_went() {
        let mut input = on_screen();
        feed(&mut input, vec![NativeEvent::Cursor { point: (800.0, 500.0), at: Instant::now() }, pinch((800.0, 500.0))]);
        let moved = Mouse { kind: MouseKind::Move, button: MouseButton::None, mods: Mods::default(), x: 700, y: 300 };
        let mut queued = VecDeque::new();
        assert!(!input.note_report(&moved, PANE, true, Some((400.0, 300.0)), None, &mut queued));
        assert!(queued.is_empty(), "the pinch waits for the move it followed");
        input.drain_native(PANE, true, Some((700.0, 300.0)), None, &mut queued);
        assert!(matches!(queued.pop_front(), Some(Event::Pinch { at: Some((700.0, 300.0)), .. })));
    }

    #[test]
    fn a_discarded_pinch_does_not_move_the_one_before_it() {
        let mut input = on_screen();
        feed(&mut input, vec![pinch((840.0, 500.0)), pinch((950.0, 500.0))]);
        let moved = Mouse { kind: MouseKind::Move, button: MouseButton::None, mods: Mods::default(), x: 780, y: 300 };
        let mut queued = VecDeque::new();
        assert!(!input.note_report(&moved, PANE, true, Some((740.0, 300.0)), None, &mut queued));
        let Some(Event::Pinch { at, magnification }) = queued.pop_front() else { panic!("the first pinch zooms before the move") };
        assert_eq!(at, Some((740.0, 300.0)));
        assert!((magnification - 0.1).abs() < 1e-5, "only the pinch over the pane counts");
    }

    #[test]
    fn a_pinch_waits_for_proof_that_a_pane_that_may_be_hidden_is_shown() {
        let mut input = on_screen();
        input.shown(false, PANE, true);
        feed(&mut input, vec![pinch((500.0, 500.0))]);
        assert_eq!(pinches(&mut input), 0, "it may be a background tab");

        input.shown(true, PANE, true);
        feed(&mut input, vec![pinch((500.0, 500.0))]);
        assert_eq!(pinches(&mut input), 1, "it is on screen again");

        input.shown(false, PANE, true);
        input.pairing.on_pointer_report();
        feed(&mut input, vec![pinch((500.0, 500.0))]);
        assert_eq!(pinches(&mut input), 1, "an unfocused split the pointer moves over is on screen");
    }

    #[test]
    fn a_sleeping_pane_that_missed_pointer_moves_ignores_the_pinch_that_wakes_it() {
        let mut input = on_screen();
        let at = Instant::now() - Duration::from_secs(1);
        let mut events: Vec<_> = (0..3).map(|i| NativeEvent::Cursor { point: (500.0 + i as f32 * 10.0, 500.0), at }).collect();
        events.push(pinch((500.0, 500.0)));
        feed(&mut input, events);
        assert_eq!(pinches(&mut input), 0);
    }

    #[test]
    fn a_pinch_right_after_an_unconfirmed_scroll_still_zooms() {
        let mut input = on_screen();
        feed(&mut input, vec![scroll(30.0, PHASE_BEGAN), scroll(30.0, 0)]);
        feed(&mut input, vec![pinch((500.0, 500.0))]);
        assert_eq!(pinches(&mut input), 1);
    }
}
