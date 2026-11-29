
use std::time::{Duration, Instant};

use crate::scroll::Axis;
use crate::style::ScrollbarStyle;
use crate::tree::PxRect;

const HIDE_DELAY: Duration = Duration::from_millis(1000);

#[derive(Default)]
pub(crate) struct BarState {
    pub opacity: f32,
    pub expand: f32,
    pub last_move: Option<Instant>,
}

#[derive(Debug, Clone, Copy)]
pub struct ScrollbarRects {
    pub zone: PxRect,
    pub track: PxRect,
    pub thumb: PxRect,
}

pub(crate) fn step(
    bar: &mut BarState,
    engaged: bool,
    scroll_max: f32,
    dt: f32,
    now: Instant,
) -> bool {
    if engaged {
        bar.last_move = Some(now);
    }
    let recent = bar
        .last_move
        .is_some_and(|at| now.duration_since(at) < HIDE_DELAY);
    let show = scroll_max > 0.0 && (recent || engaged);
    let opacity = step_toward(bar.opacity, show, dt / 0.10, dt / 0.30);
    let expand = step_toward(bar.expand, engaged, dt / 0.10, dt / 0.10);
    let changed = opacity != bar.opacity || expand != bar.expand;
    bar.opacity = opacity;
    bar.expand = expand;
    changed
}

pub(crate) fn animating(bar: &BarState, now: Instant) -> bool {
    bar.opacity > 0.0
        || bar
            .last_move
            .is_some_and(|at| now.duration_since(at) < HIDE_DELAY)
}

fn step_toward(value: f32, up: bool, up_rate: f32, down_rate: f32) -> f32 {
    if up {
        (value + up_rate).min(1.0)
    } else {
        (value - down_rate).max(0.0)
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn rects(
    bar: &ScrollbarStyle,
    axis: Axis,
    visible: PxRect,
    viewport: f32,
    scroll_max: f32,
    position: f32,
    expand: f32,
    crossed: bool,
) -> Option<ScrollbarRects> {
    let visible = turn(axis, visible);
    let zone_w = bar.hover_width + 2.0 * bar.margin;
    let corner = if crossed { zone_w } else { 0.0 };
    let length = visible.h - corner;
    if length <= bar.margin * 2.0 || visible.w <= 0.0 {
        return None;
    }
    let width = bar.width + (bar.hover_width - bar.width) * expand;
    let track = PxRect {
        x: visible.x + visible.w - width - bar.margin,
        y: visible.y + bar.margin,
        w: width,
        h: length - 2.0 * bar.margin,
    };
    let content = scroll_max + viewport;
    let thumb_h = (track.h * viewport / content)
        .max(bar.min_thumb)
        .min(track.h);
    let range = track.h - thumb_h;
    let frac = (position / scroll_max).clamp(0.0, 1.0);
    let thumb = PxRect {
        x: track.x,
        y: track.y + frac * range,
        w: track.w,
        h: thumb_h,
    };
    let zone = PxRect {
        x: visible.x + visible.w - zone_w,
        y: visible.y,
        w: zone_w,
        h: length,
    };
    Some(ScrollbarRects { zone: turn(axis, zone), track: turn(axis, track), thumb: turn(axis, thumb) })
}

pub(crate) fn pos_for_thumb(rects: &ScrollbarRects, axis: Axis, scroll_max: f32, thumb_start: f32) -> f32 {
    let (track, thumb) = (turn(axis, rects.track), turn(axis, rects.thumb));
    let range = track.h - thumb.h;
    if range <= 0.0 {
        return 0.0;
    }
    let frac = ((thumb_start - track.y) / range).clamp(0.0, 1.0);
    frac * scroll_max
}

// The bar is laid out as if it ran down the right edge; a sideways bar is the same
// layout mirrored across the diagonal, which puts it along the bottom edge.
fn turn(axis: Axis, rect: PxRect) -> PxRect {
    match axis {
        Axis::Y => rect,
        Axis::X => PxRect { x: rect.y, y: rect.x, w: rect.h, h: rect.w },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn style() -> ScrollbarStyle {
        ScrollbarStyle::for_rem(16.0)
    }

    #[test]
    fn a_sideways_bar_runs_along_the_bottom_edge_and_mirrors_the_vertical_one() {
        let visible = PxRect { x: 10.0, y: 20.0, w: 200.0, h: 100.0 };
        let down = rects(&style(), Axis::Y, PxRect { x: 20.0, y: 10.0, w: 100.0, h: 200.0 }, 200.0, 200.0, 50.0, 0.0, false).unwrap();
        let across = rects(&style(), Axis::X, visible, 200.0, 200.0, 50.0, 0.0, false).unwrap();
        assert_eq!(across.thumb, turn(Axis::X, down.thumb));
        assert_eq!(across.track.y + across.track.h + style().margin, visible.y + visible.h, "hugs the bottom edge");
        assert_eq!(across.thumb.w, across.track.w / 2.0, "half the content is in view");
        assert_eq!(pos_for_thumb(&across, Axis::X, 200.0, across.thumb.x), 50.0);
    }

    #[test]
    fn two_bars_leave_the_corner_to_each_other() {
        let visible = PxRect { x: 0.0, y: 0.0, w: 200.0, h: 100.0 };
        let across = rects(&style(), Axis::X, visible, 200.0, 200.0, 0.0, 0.0, true).unwrap();
        let down = rects(&style(), Axis::Y, visible, 100.0, 100.0, 0.0, 0.0, true).unwrap();
        assert!(across.zone.x + across.zone.w <= down.zone.x);
        assert!(down.zone.y + down.zone.h <= across.zone.y);
    }
}
