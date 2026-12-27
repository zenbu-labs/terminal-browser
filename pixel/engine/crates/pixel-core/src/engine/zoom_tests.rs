use super::tests::{add, engine, hover_events, move_to, press, pump, send, sized, token_of};
use super::{DragPhase, Engine, EngineEvent};
use crate::backend::Event;
use crate::input::{Mods, Mouse, MouseButton, MouseKind};
use crate::menu::MenuMode;
use crate::scroll::{Axis, ScrollAlign};
use crate::style::{Dimension, Inset, InsetValue, Overflow, Position, Style};
use crate::tree::{NodeId, Props, TextLink};
use crate::zoom::Zoom;

struct Page {
    engine: Engine,
    zoom: NodeId,
    list: NodeId,
    rows: Vec<NodeId>,
}

const ROW: f32 = 20.0;

fn page() -> Page {
    let mut engine = engine();
    let root = Style { flex_direction: crate::style::FlexDirection::Column, ..sized(200.0, 120.0) };
    let column = add(&mut engine, None, Props { style: root.clone(), ..Props::default() });
    let zoom = add(&mut engine, Some(column), Props { style: Style { pinch_zoom: Some(4.0), ..sized(200.0, 100.0) }, ..Props::default() });
    let list = add(&mut engine, Some(zoom), Props { style: Style { flex_direction: root.flex_direction, overflow: Overflow::Scroll, ..sized(200.0, 100.0) }, ..Props::default() });
    let rows = (0..20)
        .map(|i| add(&mut engine, Some(list), Props { key: Some(format!("row{i}")), style: sized(200.0, ROW), clickable: true, hover_events: true, ..Props::default() }))
        .collect();
    add(&mut engine, Some(column), Props { key: Some("bar".into()), style: sized(200.0, 20.0), clickable: true, hover_events: true, ..Props::default() });
    pump(&mut engine);
    Page { engine, zoom, list, rows }
}

impl Page {
    fn pinch(&mut self, at: (f32, f32), magnification: f32) -> Vec<EngineEvent> {
        send(&mut self.engine, Event::Pinch { at: Some(at), magnification })
    }

    fn zoom_to(&mut self, at: (f32, f32), scale: f32) {
        self.pinch(at, scale.ln());
        assert!((self.zoom().scale - scale).abs() < 1e-4);
    }

    fn zoom(&self) -> Zoom {
        self.engine.comp.views[0].tree.zoom_of(self.zoom).unwrap_or(Zoom { scale: 1.0, x: 0.0, y: 0.0 })
    }

    fn scrolled(&self) -> f32 {
        self.engine.comp.views[0].tree.scroll_state(self.list, Axis::Y).unwrap().position
    }

    fn swipe(&mut self, at: (f32, f32), dx: f32, dy: f32) {
        send(&mut self.engine, Event::WheelBegan);
        send(&mut self.engine, Event::Wheel { at: Some(at), steps: vec![(dx, dy)], mods: Mods::default() });
    }

    fn click(&mut self, x: i32, y: i32) -> Vec<(Vec<NodeId>, f32, f32)> {
        press(&mut self.engine, MouseKind::Down, x, y);
        press(&mut self.engine, MouseKind::Up, x, y)
            .into_iter()
            .filter_map(|event| match event {
                EngineEvent::Click { path, x, y, .. } => Some((path, x, y)),
                _ => None,
            })
            .collect()
    }

    fn row_at(&self, y: f32) -> NodeId {
        let zoom = self.zoom();
        self.rows[((self.scrolled() + zoom.y + y / zoom.scale) / ROW) as usize]
    }
}

fn close(a: f32, b: f32) -> bool {
    (a - b).abs() < 0.01
}

#[test]
fn a_pinch_keeps_the_content_under_the_pointer_where_it_is() {
    let mut page = page();
    let at = (150.0, 30.0);
    let under = |zoom: Zoom| (zoom.x + at.0 / zoom.scale, zoom.y + at.1 / zoom.scale);
    for magnification in [0.2, 0.3, 0.4, -0.3, 0.1] {
        page.pinch(at, magnification);
        let (x, y) = under(page.zoom());
        assert!(close(x, 150.0) && close(y, 30.0), "{:?} shows {x},{y}", page.zoom());
    }
}

#[test]
fn a_pinch_stops_at_the_limits_and_never_shows_past_the_edges() {
    let mut page = page();
    page.pinch((0.0, 0.0), 10.0);
    assert_eq!(page.zoom(), Zoom { scale: 4.0, x: 0.0, y: 0.0 });
    page.pinch((199.0, 99.0), -0.5);
    let zoom = page.zoom();
    assert!(zoom.x >= 0.0 && zoom.x + 200.0 / zoom.scale <= 200.001 && zoom.y >= 0.0 && zoom.y + 100.0 / zoom.scale <= 100.001, "{zoom:?}");
    page.pinch((100.0, 50.0), -10.0);
    assert!(!page.engine.comp.views[0].tree.any_zoomed());
    assert_eq!(page.zoom(), Zoom { scale: 1.0, x: 0.0, y: 0.0 });
}

#[test]
fn a_pinch_outside_the_box_or_without_the_style_does_nothing() {
    let mut page = page();
    page.pinch((100.0, 110.0), 0.5);
    assert_eq!(page.zoom().scale, 1.0);
    let plain = Props { style: sized(200.0, 100.0), ..Props::default() };
    page.engine.comp.views[0].tree.update(page.zoom, plain);
    page.pinch((100.0, 50.0), 0.5);
    assert_eq!(page.zoom().scale, 1.0);
}

#[test]
fn taking_the_style_away_puts_the_box_back_to_its_own_size() {
    let mut page = page();
    page.zoom_to((100.0, 50.0), 2.0);
    let plain = Props { style: sized(200.0, 100.0), ..Props::default() };
    page.engine.comp.views[0].tree.update(page.zoom, plain);
    pump(&mut page.engine);
    assert!(!page.engine.comp.views[0].tree.any_zoomed());
    assert!(page.engine.comp.views[0].zoomed.scene().is_none());
    assert_eq!(page.click(100, 50)[0].0, vec![page.rows[2]]);
}

#[test]
fn an_app_that_prevents_the_pinch_keeps_the_box_from_zooming() {
    let mut page = page();
    let style = Style { pinch_zoom: Some(4.0), ..sized(200.0, 100.0) };
    page.engine.comp.views[0].tree.update(page.zoom, Props { style, wheel_events: true, wheel_cancel: true, ..Props::default() });
    pump(&mut page.engine);
    let token = token_of(&page.pinch((100.0, 50.0), 0.5)).unwrap();
    page.engine.resolve_event(token, true);
    pump(&mut page.engine);
    assert_eq!(page.zoom().scale, 1.0);
    let token = token_of(&page.pinch((100.0, 50.0), 0.5)).unwrap();
    page.engine.resolve_event(token, false);
    pump(&mut page.engine);
    assert!(close(page.zoom().scale, 0.5f32.exp()));
}

#[test]
fn a_mouse_wheel_with_ctrl_held_zooms_and_does_not_scroll() {
    let mut page = page();
    let ctrl = Mods { ctrl: true, ..Mods::default() };
    let tick = |page: &mut Page, kind| {
        send(&mut page.engine, Event::Mouse(Mouse { kind, button: MouseButton::None, mods: ctrl, x: 100, y: 50 }));
    };
    tick(&mut page, MouseKind::ScrollUp);
    tick(&mut page, MouseKind::ScrollUp);
    assert!(close(page.zoom().scale, 1.15 * 1.15));
    tick(&mut page, MouseKind::ScrollDown);
    tick(&mut page, MouseKind::ScrollDown);
    assert_eq!(page.zoom().scale, 1.0);
    assert_eq!(page.scrolled(), 0.0);
}

#[test]
fn clicks_land_on_the_row_drawn_under_the_pointer_and_report_where_they_were() {
    let mut page = page();
    page.zoom_to((60.0, 70.0), 2.5);
    page.swipe((60.0, 70.0), 0.0, 35.0);
    for y in [1, 20, 49, 77, 99] {
        let clicks = page.click(33, y);
        assert_eq!(clicks, vec![(vec![page.row_at(y as f32)], 33.0, y as f32)], "at {y} with {:?}", page.zoom());
    }
    let bar = page.click(33, 110)[0].0[0];
    assert!(!page.rows.contains(&bar), "the bar under the box still takes its clicks");
}

#[test]
fn hover_follows_the_zoom_under_a_still_pointer() {
    let mut page = page();
    let name = |id: NodeId, page: &Page| page.engine.comp.views[0].tree.key_of(id).map(str::to_string);
    move_to(&mut page.engine, 100, 90);
    page.zoom_to((0.0, 0.0), 3.0);
    let events = move_to(&mut page.engine, 100, 91);
    assert_eq!(hover_events(&events).last().cloned(), Some(("enter", name(page.row_at(91.0), &page))));
    assert_eq!(hover_events(&move_to(&mut page.engine, 100, 105)).last().cloned(), Some(("enter", Some("bar".into()))));
}

#[test]
fn a_button_floating_over_a_zoomed_box_keeps_its_size_and_its_clicks() {
    let mut page = page();
    let inset = Inset { left: Some(InsetValue::Px(80.0)), top: Some(InsetValue::Px(60.0)), ..Inset::default() };
    let float = add(&mut page.engine, None, Props { style: Style { position: Position::Absolute, inset, ..sized(40.0, 20.0) }, clickable: true, ..Props::default() });
    pump(&mut page.engine);
    page.zoom_to((0.0, 0.0), 2.0);
    assert_eq!(page.click(100, 70)[0].0, vec![float]);
    assert_eq!(page.click(100, 81)[0].0, vec![page.row_at(81.0)]);
    assert_eq!(page.click(79, 70)[0].0, vec![page.row_at(70.0)]);
}

#[test]
fn swiping_pans_the_zoomed_box_first_and_then_scrolls_the_list() {
    let mut page = page();
    page.zoom_to((0.0, 0.0), 2.0);
    page.swipe((100.0, 50.0), 0.0, 60.0);
    assert!(close(page.zoom().y, 30.0) && page.scrolled() == 0.0, "{:?}", page.zoom());
    page.swipe((100.0, 50.0), 0.0, 60.0);
    assert!(close(page.zoom().y, 50.0) && close(page.scrolled(), 10.0), "{:?} {}", page.zoom(), page.scrolled());
    page.swipe((100.0, 50.0), 0.0, -120.0);
    assert!(close(page.zoom().y, 0.0) && close(page.scrolled(), 0.0), "{:?} {}", page.zoom(), page.scrolled());
    page.swipe((100.0, 50.0), 500.0, 0.0);
    assert!(close(page.zoom().x, 100.0) && page.scrolled() == 0.0);
}

#[test]
fn the_end_of_the_list_can_be_reached_and_scrolled_away_from_while_zoomed() {
    let mut page = page();
    page.zoom_to((100.0, 50.0), 3.0);
    for _ in 0..40 {
        page.swipe((100.0, 50.0), 0.0, 90.0);
    }
    let last = *page.rows.last().unwrap();
    assert_eq!(page.click(100, 99)[0].0, vec![last]);
    for _ in 0..40 {
        page.swipe((100.0, 50.0), 0.0, -90.0);
    }
    assert_eq!(page.click(100, 1)[0].0, vec![page.rows[0]]);
}

#[test]
fn a_rejected_swipe_puts_the_pan_back() {
    let mut page = page();
    page.zoom_to((100.0, 50.0), 2.0);
    let before = page.zoom();
    send(&mut page.engine, Event::WheelUnconfirmed);
    page.swipe((100.0, 50.0), 0.0, 90.0);
    assert!(page.zoom() != before && page.scrolled() > 0.0);
    send(&mut page.engine, Event::WheelRejected);
    assert!(close(page.zoom().y, before.y) && page.scrolled() == 0.0);
}

#[test]
fn a_small_scroller_inside_the_box_scrolls_before_the_box_pans() {
    let mut page = page();
    let inner = add(&mut page.engine, Some(page.rows[0]), Props { style: Style { overflow: Overflow::Scroll, ..sized(100.0, 20.0) }, ..Props::default() });
    add(&mut page.engine, Some(inner), Props { style: sized(100.0, 40.0), ..Props::default() });
    pump(&mut page.engine);
    page.zoom_to((0.0, 0.0), 2.0);
    page.swipe((20.0, 10.0), 0.0, 30.0);
    let position = |page: &Page| page.engine.comp.views[0].tree.scroll_state(inner, Axis::Y).unwrap().position;
    assert!(close(position(&page), 15.0) && page.zoom().y == 0.0);
    page.swipe((20.0, 10.0), 0.0, 30.0);
    assert!(close(position(&page), 20.0) && close(page.zoom().y, 10.0), "{} {:?}", position(&page), page.zoom());
}

#[test]
fn scrolling_to_a_row_or_the_end_brings_it_into_the_zoomed_window() {
    let mut page = page();
    page.zoom_to((0.0, 0.0), 4.0);
    page.engine.scroll_to(0, page.list, Axis::Y, 1e9, false, false);
    pump(&mut page.engine);
    assert_eq!(page.click(10, 99)[0].0, vec![*page.rows.last().unwrap()]);
    for (row, align) in [(3, ScrollAlign::Start), (12, ScrollAlign::Nearest), (5, ScrollAlign::Nearest), (19, ScrollAlign::Start)] {
        page.engine.scroll_into_view(0, page.rows[row], align, false, false);
        pump(&mut page.engine);
        let zoom = page.zoom();
        let top = (row as f32 * ROW - page.scrolled() - zoom.y) * zoom.scale;
        assert!(top >= -0.01 && top + ROW * zoom.scale <= 100.01, "row {row} {align:?} shown at {top}");
    }
}

fn paragraph(page: &mut Page, links: Vec<TextLink>) -> NodeId {
    let words = "hello world";
    let style = Style { wrap: false, ..sized(200.0, ROW) };
    let node = add(&mut page.engine, Some(page.rows[1]), Props { text: Some(words.into()), style, links, ..Props::default() });
    page.engine.comp.views[0].tree.update(page.rows[1], Props { style: sized(200.0, ROW), ..Props::default() });
    pump(&mut page.engine);
    node
}

#[test]
fn links_and_characters_are_found_where_the_zoom_draws_them() {
    let mut page = page();
    paragraph(&mut page, vec![TextLink { start: 6, end: 11, target: "https://example.com".into() }]);
    let over = |page: &mut Page, x: f32, y: f32| {
        page.engine.aim((x, y));
        let local = page.engine.comp.to_local(0, (x, y));
        page.engine.comp.views[0].tree.over_link(local.0, local.1, &page.engine.fonts)
    };
    let plain: Vec<f32> = (0..800).map(|x| x as f32 / 4.0).filter(|&x| over(&mut page, x, 30.0)).collect();
    page.zoom_to((0.0, 30.0), 2.0);
    let zoom = page.zoom();
    let zoomed: Vec<f32> = (0..200).map(|x| x as f32).filter(|&x| over(&mut page, x, 30.0)).collect();
    let to_screen = |x: f32| (x - zoom.x) * zoom.scale;
    assert!((zoomed[0] - to_screen(plain[0])).abs() <= 1.0 && (zoomed.last().unwrap() - to_screen(*plain.last().unwrap())).abs() <= 1.5, "{plain:?} {zoomed:?}");
}

#[test]
fn dragging_selects_the_text_under_the_pointer_and_pans_at_the_edge() {
    let mut page = page();
    let node = paragraph(&mut page, Vec::new());
    page.zoom_to((0.0, 30.0), 4.0);
    press(&mut page.engine, MouseKind::Down, 2, 30);
    move_to(&mut page.engine, 100, 30);
    let selected = |page: &Page| page.engine.comp.views[0].tree.doc_selection_ranges().into_iter().find(|(id, _)| *id == node).map(|(_, range)| range);
    let some = selected(&page).unwrap();
    assert!(some.start == 0 && some.end > 0 && some.end < 4, "{some:?}");
    move_to(&mut page.engine, 199, 30);
    for _ in 0..500 {
        page.engine.step_select_scroll(0.016);
    }
    assert!(close(page.zoom().x, 150.0), "{:?}", page.zoom());
    assert_eq!(selected(&page), Some(0..11));
    press(&mut page.engine, MouseKind::Up, 199, 30);
}

#[test]
fn a_drag_that_leaves_the_box_keeps_reporting_where_the_pointer_is() {
    let mut page = page();
    page.engine.comp.views[0].tree.update(page.rows[0], Props { style: sized(200.0, ROW), drag_events: true, ..Props::default() });
    page.zoom_to((0.0, 0.0), 2.0);
    press(&mut page.engine, MouseKind::Down, 40, 10);
    let seen: Vec<_> = move_to(&mut page.engine, 70, 115)
        .into_iter()
        .filter_map(|event| match event {
            EngineEvent::Drag { phase: DragPhase::Move, x, y, path, .. } => Some((path, x, y)),
            _ => None,
        })
        .collect();
    assert_eq!(seen, vec![(vec![page.rows[0]], 70.0, 115.0)]);
}

#[test]
fn the_context_menu_opens_at_the_pointer() {
    let mut page = page();
    paragraph(&mut page, Vec::new());
    page.engine.menu_mode = MenuMode::Delegate;
    page.zoom_to((0.0, 30.0), 2.0);
    let mut out = Vec::new();
    page.engine.handle_mouse(Mouse { kind: MouseKind::Down, button: MouseButton::Right, mods: Mods::default(), x: 40, y: 30 }, &mut out).unwrap();
    let at: Vec<_> = out
        .iter()
        .filter_map(|event| match event {
            EngineEvent::Menu { x, y, .. } | EngineEvent::RightClick { x, y, .. } => Some((*x, *y)),
            _ => None,
        })
        .collect();
    assert_eq!(at, vec![(40.0, 30.0); 2]);
}

#[test]
fn a_zoomed_box_that_shrinks_stays_inside_its_new_size() {
    let mut page = page();
    page.zoom_to((199.0, 99.0), 4.0);
    let style = Style { pinch_zoom: Some(4.0), width: Dimension::Px(120.0), height: Dimension::Px(60.0), flex_shrink: 0.0, ..Style::default() };
    page.engine.comp.views[0].tree.update(page.zoom, Props { style, ..Props::default() });
    pump(&mut page.engine);
    let zoom = page.zoom();
    assert!(zoom.x <= 90.001 && zoom.y <= 45.001, "{zoom:?}");
}

#[test]
fn zooming_leaves_every_rect_the_app_can_measure_alone() {
    let mut page = page();
    let rects = |page: &Page| page.rows.iter().map(|&row| page.engine.comp.views[0].tree.rect(row)).collect::<Vec<_>>();
    let before = rects(&page);
    page.zoom_to((120.0, 40.0), 3.3);
    assert_eq!(rects(&page), before);
}
