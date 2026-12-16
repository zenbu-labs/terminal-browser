use std::time::{Duration, Instant};

use pixel_cells::{ColorTier, TestBackend, TestHandle};
use pixel_core::backend::Event;
use pixel_core::fonts::FontRegistry;
use pixel_core::{
    Axis, Color, Desc, Dimension, Engine, EngineConfig, FlexDirection, HostColors, Mouse, MouseButton, MouseKind,
    Overflow, Style,
};

const FG: Color = [220, 220, 220, 255];
const BG: Color = [20, 20, 20, 255];
const CELL: (u32, u32) = (10, 20);

fn engine() -> (Engine, TestHandle) {
    let face = |bytes: &[u8]| pixel_core::fontdue::Font::from_bytes(bytes, pixel_core::fontdue::FontSettings::default()).unwrap();
    let fonts = FontRegistry::new(
        face(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")),
        face(include_bytes!("../../../assets/fonts/InterVariable.ttf")),
    );
    let host = HostColors { foreground: Some(FG), background: Some(BG), palette: [None; 16] };
    let (backend, handle) = TestBackend::new((20, 6), CELL, ColorTier::TrueColor, host);
    let engine = Engine::new(EngineConfig { fonts, cell_metrics_font: 0, backend: Box::new(backend) }).unwrap();
    (engine, handle)
}

fn settle(engine: &mut Engine) {
    for _ in 0..4 {
        engine.pump(Some(Duration::ZERO)).unwrap();
    }
}

fn text(content: &str) -> Desc {
    Desc { text: Some(content.into()), style: Style { wrap: false, ..Style::default() }, ..Desc::default() }
}

fn list(height: f32) -> Desc {
    list_of(height, 20)
}

fn list_of(height: f32, rows: usize) -> Desc {
    Desc {
        key: Some("list".into()),
        style: Style {
            height: Dimension::Px(height),
            flex_direction: FlexDirection::Column,
            overflow: Overflow::Scroll,
            ..Style::default()
        },
        children: (0..rows).map(|i| text(&format!("row {i}"))).collect(),
        ..Desc::default()
    }
}

fn titled_list() -> Desc {
    Desc {
        style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
        children: vec![text("title"), list(80.0)],
        ..Desc::default()
    }
}

fn full_window_list() -> Desc {
    Desc {
        style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
        children: vec![list(120.0)],
        ..Desc::default()
    }
}

fn rows(range: std::ops::Range<usize>) -> String {
    range.map(|i| format!("row {i}")).collect::<Vec<_>>().join("\n")
}

fn mouse(handle: &TestHandle, kind: MouseKind, at: (i32, i32)) {
    handle.send(Event::Mouse(Mouse { kind, button: MouseButton::Left, mods: Default::default(), x: at.0, y: at.1 }));
}

fn offset(engine: &Engine) -> f32 {
    let tree = &engine.comp.views[0].tree;
    tree.scroll_state(tree.find("list").unwrap(), Axis::Y).unwrap().position
}

fn scrolled_to_the_end() -> (Engine, TestHandle) {
    let (mut engine, handle) = engine();
    engine.comp.views[0].tree.reconcile(titled_list());
    settle(&mut engine);
    let list = engine.comp.views[0].tree.find("list").unwrap();
    engine.scroll_to(0, list, Axis::Y, 1000.0, false, false);
    settle(&mut engine);
    (engine, handle)
}

fn pump_until(engine: &mut Engine, done: impl Fn(&Engine) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !done(engine) && Instant::now() < deadline {
        engine.pump(Some(Duration::from_millis(5))).unwrap();
    }
}

#[test]
fn holding_a_selection_above_its_list_scrolls_the_list_up_and_extends_the_selection() {
    let (mut engine, handle) = scrolled_to_the_end();
    assert_eq!(offset(&engine), 320.0);
    mouse(&handle, MouseKind::Down, (0, 90));
    mouse(&handle, MouseKind::Move, (0, 5));
    pump_until(&mut engine, |engine| offset(engine) == 0.0);
    assert_eq!(offset(&engine), 0.0, "the list keeps scrolling with no further pointer moves");
    let selected = engine.comp.views[0].tree.doc_selected_text().unwrap();
    assert_eq!(selected, rows(0..19));
}

#[test]
fn bringing_the_pointer_back_into_the_list_stops_the_scroll() {
    let (mut engine, handle) = scrolled_to_the_end();
    mouse(&handle, MouseKind::Down, (0, 90));
    mouse(&handle, MouseKind::Move, (0, 5));
    pump_until(&mut engine, |engine| offset(engine) < 300.0);
    mouse(&handle, MouseKind::Move, (0, 50));
    settle(&mut engine);
    let stopped = offset(&engine);
    assert!(stopped > 0.0 && stopped < 320.0);
    for _ in 0..20 {
        engine.pump(Some(Duration::from_millis(5))).unwrap();
    }
    assert_eq!(offset(&engine), stopped);
}

#[test]
fn a_selection_dragged_below_its_list_scrolls_the_list_down() {
    let (mut engine, handle) = engine();
    engine.comp.views[0].tree.reconcile(titled_list());
    settle(&mut engine);
    mouse(&handle, MouseKind::Down, (0, 30));
    mouse(&handle, MouseKind::Move, (0, 110));
    pump_until(&mut engine, |engine| offset(engine) == 320.0);
    assert_eq!(offset(&engine), 320.0);
    mouse(&handle, MouseKind::Up, (0, 110));
    let selected = engine.comp.views[0].tree.doc_selected_text().unwrap();
    assert_eq!(selected, rows(0..20));
}

fn idle_a_while(engine: &mut Engine) {
    let until = Instant::now() + Duration::from_millis(200);
    while Instant::now() < until {
        engine.pump(Some(Duration::from_millis(5))).unwrap();
    }
}

#[test]
fn pressing_text_in_the_last_row_of_a_full_window_list_waits_for_the_pointer_to_move() {
    let (mut engine, handle) = engine();
    engine.comp.views[0].tree.reconcile(full_window_list());
    settle(&mut engine);
    mouse(&handle, MouseKind::Down, (20, 110));
    idle_a_while(&mut engine);
    assert_eq!(offset(&engine), 0.0, "a press held still does not scroll");
    mouse(&handle, MouseKind::Move, (30, 115));
    pump_until(&mut engine, |engine| offset(engine) > 0.0);
    assert!(offset(&engine) > 0.0, "dragging within the last row scrolls");
}

#[test]
fn dragging_after_a_double_click_does_not_scroll() {
    let (mut engine, handle) = engine();
    engine.comp.views[0].tree.reconcile(full_window_list());
    settle(&mut engine);
    mouse(&handle, MouseKind::Down, (20, 110));
    mouse(&handle, MouseKind::Up, (20, 110));
    mouse(&handle, MouseKind::Down, (20, 110));
    mouse(&handle, MouseKind::Move, (30, 115));
    idle_a_while(&mut engine);
    assert_eq!(offset(&engine), 0.0);
    assert_eq!(engine.comp.views[0].tree.doc_selected_text().as_deref(), Some("row"));
}

fn travel(engine: &mut Engine, secs: f32) -> f32 {
    let start = offset(engine);
    let until = Instant::now() + Duration::from_secs_f32(secs);
    while Instant::now() < until {
        engine.pump(Some(Duration::from_millis(5))).unwrap();
    }
    start - offset(engine)
}

#[test]
fn holding_longer_scrolls_faster() {
    let (mut engine, handle) = engine();
    engine.comp.views[0].tree.reconcile(Desc {
        style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
        children: vec![text("title"), list_of(80.0, 400)],
        ..Desc::default()
    });
    settle(&mut engine);
    let list = engine.comp.views[0].tree.find("list").unwrap();
    engine.scroll_to(0, list, Axis::Y, 100_000.0, false, false);
    settle(&mut engine);
    mouse(&handle, MouseKind::Down, (0, 90));
    mouse(&handle, MouseKind::Move, (0, 5));
    let early = travel(&mut engine, 0.4);
    travel(&mut engine, 0.8);
    let late = travel(&mut engine, 0.4);
    assert!(early > 0.0 && late > early * 2.0, "early {early}px, late {late}px");
}
