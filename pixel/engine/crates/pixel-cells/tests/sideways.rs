use std::time::Duration;

use pixel_cells::{ColorTier, TestBackend, TestHandle};
use pixel_core::backend::Event;
use pixel_core::fonts::FontRegistry;
use pixel_core::{
    Axis, Color, Desc, Dimension, Engine, EngineConfig, FlexDirection, HostColors, Mods, Mouse, MouseButton, MouseKind,
    Overflow, Style,
};

const FG: Color = [220, 220, 220, 255];
const BG: Color = [20, 20, 20, 255];
const CELL: (u32, u32) = (10, 20);
const LINE: &str = "0123456789abcdefghij";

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

fn chat_with_code() -> Desc {
    let code = Desc {
        key: Some("code".into()),
        style: Style { width: Dimension::Px(100.0), overflow_x: Overflow::Scroll, ..Style::default() },
        children: vec![Desc {
            style: Style {
                flex_direction: FlexDirection::Column,
                flex_shrink: 0.0,
                min_width: Dimension::Percent(1.0),
                ..Style::default()
            },
            children: vec![text(LINE), text(LINE)],
            ..Desc::default()
        }],
        ..Desc::default()
    };
    let rows = (0..10).map(|i| text(&format!("row {i}")));
    Desc {
        style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
        children: vec![Desc {
            key: Some("chat".into()),
            style: Style {
                height: Dimension::Px(120.0),
                flex_direction: FlexDirection::Column,
                overflow: Overflow::Scroll,
                ..Style::default()
            },
            children: std::iter::once(code).chain(rows).collect(),
            ..Desc::default()
        }],
        ..Desc::default()
    }
}

fn shown(engine: &Engine) -> (f32, f32) {
    let tree = &engine.comp.views[0].tree;
    let chat = tree.find("chat").unwrap();
    let code = tree.find("code").unwrap();
    (tree.scroll_state(chat, Axis::Y).unwrap().position, tree.scroll_state(code, Axis::X).unwrap().position)
}

fn swipe(handle: &TestHandle, at: (f32, f32), steps: &[(f32, f32)], mods: Mods) {
    handle.send(Event::Wheel { at: Some(at), steps: steps.to_vec(), mods });
}

fn setup() -> (Engine, TestHandle) {
    let (mut engine, handle) = engine();
    engine.comp.views[0].tree.reconcile(chat_with_code());
    settle(&mut engine);
    (engine, handle)
}

#[test]
fn a_vertical_swipe_over_the_code_scrolls_the_chat_and_leaves_the_code_alone() {
    let (mut engine, handle) = setup();
    swipe(&handle, (15.0, 10.0), &[(1.0, 6.0), (1.0, 8.0), (2.0, 6.0)], Mods::default());
    settle(&mut engine);
    assert_eq!(shown(&engine), (20.0, 0.0), "the sideways wobble of a vertical swipe is dropped");
}

#[test]
fn a_sideways_swipe_over_the_code_scrolls_only_the_code() {
    let (mut engine, handle) = setup();
    swipe(&handle, (15.0, 10.0), &[(10.0, 1.0), (20.0, 2.0), (30.0, 1.0)], Mods::default());
    settle(&mut engine);
    assert_eq!(shown(&engine), (0.0, 60.0));
    let first = handle.snapshot().lines().next().unwrap().to_string();
    assert!(first.starts_with("6789abcdef"), "the code moved six columns: {first:?}");
}

#[test]
fn a_diagonal_swipe_sends_each_axis_to_its_own_scroller() {
    let (mut engine, handle) = setup();
    swipe(&handle, (15.0, 10.0), &[(20.0, 20.0), (20.0, 20.0)], Mods::default());
    settle(&mut engine);
    assert_eq!(shown(&engine), (40.0, 40.0));
}

#[test]
fn sideways_scrolling_stops_at_the_end_of_the_longest_line() {
    let (mut engine, handle) = setup();
    swipe(&handle, (15.0, 10.0), &[(500.0, 0.0)], Mods::default());
    settle(&mut engine);
    assert_eq!(shown(&engine).1, 100.0);
    let first = handle.snapshot().lines().next().unwrap().to_string();
    assert!(first.starts_with("abcdefghij"), "{first:?}");
}

#[test]
fn shift_turns_a_wheel_sideways() {
    let (mut engine, handle) = setup();
    let shift = Mods { shift: true, ..Mods::default() };
    swipe(&handle, (15.0, 10.0), &[(0.0, 30.0)], shift);
    settle(&mut engine);
    assert_eq!(shown(&engine), (0.0, 30.0));
    handle.send(Event::Mouse(Mouse { kind: MouseKind::ScrollDown, button: MouseButton::Middle, mods: shift, x: 15, y: 10 }));
    settle(&mut engine);
    assert!(shown(&engine).1 > 30.0, "a shifted wheel click goes sideways too");
    assert_eq!(shown(&engine).0, 0.0);
}

#[test]
fn wheel_clicks_left_and_right_scroll_the_code() {
    let (mut engine, handle) = setup();
    let click = |kind| Event::Mouse(Mouse { kind, button: MouseButton::Middle, mods: Mods::default(), x: 15, y: 10 });
    handle.send(click(MouseKind::ScrollRight));
    settle(&mut engine);
    let right = shown(&engine).1;
    assert!(right > 0.0);
    handle.send(click(MouseKind::ScrollLeft));
    settle(&mut engine);
    assert_eq!(shown(&engine), (0.0, 0.0));
}

#[test]
fn the_sideways_bar_draws_along_the_bottom_row_of_the_code() {
    let (mut engine, handle) = setup();
    swipe(&handle, (15.0, 10.0), &[(30.0, 0.0)], Mods::default());
    for _ in 0..20 {
        engine.pump(Some(Duration::from_millis(10))).unwrap();
    }
    let rows: Vec<String> = handle.snapshot().lines().map(str::to_string).collect();
    assert!(rows[1].contains('▄'), "the bar sits on the code's last row: {rows:?}");
    assert!(!rows[0].contains('▄'));
}

#[test]
fn a_rejected_swipe_puts_every_scroller_it_moved_back() {
    let (mut engine, handle) = setup();
    handle.send(Event::WheelUnconfirmed);
    swipe(&handle, (15.0, 10.0), &[(20.0, 20.0), (20.0, 20.0)], Mods::default());
    settle(&mut engine);
    assert_eq!(shown(&engine), (40.0, 40.0), "an unconfirmed swipe scrolls right away");
    handle.send(Event::WheelRejected);
    settle(&mut engine);
    assert_eq!(shown(&engine), (0.0, 0.0));
}

#[test]
fn a_confirmed_swipe_stays_where_it_scrolled() {
    let (mut engine, handle) = setup();
    handle.send(Event::WheelUnconfirmed);
    swipe(&handle, (15.0, 10.0), &[(0.0, 30.0)], Mods::default());
    handle.send(Event::WheelConfirmed);
    handle.send(Event::WheelRejected);
    settle(&mut engine);
    assert_eq!(shown(&engine), (30.0, 0.0), "nothing is left to reject once confirmed");
}

#[test]
fn a_rejected_swipe_at_the_end_returns_to_the_end_rather_than_undoing_its_deltas() {
    let (mut engine, handle) = setup();
    swipe(&handle, (15.0, 10.0), &[(0.0, 1000.0)], Mods::default());
    settle(&mut engine);
    let end = shown(&engine).0;
    assert!(end > 0.0);
    handle.send(Event::WheelUnconfirmed);
    swipe(&handle, (15.0, 10.0), &[(0.0, 200.0), (0.0, -30.0)], Mods::default());
    settle(&mut engine);
    assert_eq!(shown(&engine).0, end - 30.0, "the push past the end went nowhere");
    handle.send(Event::WheelRejected);
    settle(&mut engine);
    assert_eq!(shown(&engine).0, end);
}
