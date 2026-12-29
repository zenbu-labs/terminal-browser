use std::io;
use std::time::{Duration, Instant};

use super::{Engine, EngineConfig, EngineEvent, FOCUS_CLICK_DELAY, FOCUS_CLICK_MIN_HOVER, FOCUS_CLICK_POINTER_WINDOW, focus_click_arms};
use crate::backend::{Backend, Frame, HostInfo, Metrics, Waker};
use crate::desc::Desc;
use crate::input::{Key, KeyEvent, Mouse, MouseButton, MouseKind};
use crate::scroll::Axis;
use crate::surfaces::Rect;
use crate::tree::{InputProps, NodeId, Props};
use crate::scene::{Item, Op};
use crate::style::{Dimension, FlexDirection, Inset, InsetValue, Overflow, Position, Style};

struct StillBackend;

impl Backend for StillBackend {
    fn start(&mut self) -> io::Result<HostInfo> {
        Ok(HostInfo {
            metrics: Metrics { window: (200, 120), cell: (10, 20) },
            colors: Default::default(),
            device: Default::default(),
        })
    }

    fn waker(&mut self) -> io::Result<Waker> {
        Ok(Waker::new(|| {}))
    }

    fn poll(&mut self, _timeout: Option<Duration>) -> io::Result<Option<crate::backend::Event>> {
        Ok(None)
    }

    fn present(&mut self, _frame: Frame<'_>) -> io::Result<usize> {
        Ok(0)
    }
}

struct WaitLog(std::sync::Arc<std::sync::Mutex<Vec<Option<Duration>>>>);

impl Backend for WaitLog {
    fn start(&mut self) -> io::Result<HostInfo> {
        StillBackend.start()
    }

    fn waker(&mut self) -> io::Result<Waker> {
        StillBackend.waker()
    }

    fn poll(&mut self, timeout: Option<Duration>) -> io::Result<Option<crate::backend::Event>> {
        self.0.lock().unwrap().push(timeout);
        Ok(None)
    }

    fn present(&mut self, _frame: Frame<'_>) -> io::Result<usize> {
        Ok(0)
    }
}

pub(super) fn engine() -> Engine {
    engine_on(Box::new(StillBackend))
}

fn engine_on(backend: Box<dyn Backend>) -> Engine {
    let face = |bytes: &'static [u8]| crate::face::FontFace::parse(bytes).unwrap();
    let fonts = crate::fonts::FontRegistry::new(
        face(include_bytes!("../../../../assets/fonts/JetBrainsMono-Regular.ttf")),
        face(include_bytes!("../../../../assets/fonts/InterVariable.ttf")),
    );
    Engine::new(EngineConfig { fonts, cell_metrics_font: 0, backend }).unwrap()
}

fn block(key: &str, height: f32, hover: bool) -> Desc {
    Desc {
        key: Some(key.into()),
        style: Style {
            height: Dimension::Px(height),
            flex_shrink: 0.0,
            hover_background: hover.then_some([255, 0, 0, 255]),
            ..Style::default()
        },
        ..Desc::default()
    }
}

fn set_spacer(engine: &mut Engine, height: f32) {
    let tree = &mut engine.comp.views[0].tree;
    let spacer = tree.find("spacer").unwrap();
    tree.update(spacer, block("spacer", height, false).props());
}

pub(super) fn pump(engine: &mut Engine) -> Vec<EngineEvent> {
    let mut events = Vec::new();
    for _ in 0..3 {
        events.extend(engine.pump(Some(Duration::ZERO)).unwrap());
    }
    events
}

pub(super) fn move_to(engine: &mut Engine, x: i32, y: i32) -> Vec<EngineEvent> {
    let mut out = Vec::new();
    let mouse = Mouse { kind: MouseKind::Move, button: MouseButton::None, mods: Default::default(), x, y };
    engine.handle_mouse(mouse, &mut out).unwrap();
    out.extend(pump(engine));
    out
}

pub(super) fn hover_events(events: &[EngineEvent]) -> Vec<(&'static str, Option<String>)> {
    events
        .iter()
        .filter_map(|event| match event {
            EngineEvent::HoverEnter { key, .. } => Some(("enter", key.clone())),
            EngineEvent::HoverLeave { key, .. } => Some(("leave", key.clone())),
            _ => None,
        })
        .collect()
}

fn card_setup() -> Engine {
    let mut engine = engine();
    engine.comp.views[0].tree.reconcile(Desc {
        style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
        children: vec![block("spacer", 100.0, false), block("card", 20.0, true)],
        ..Desc::default()
    });
    let tree = &mut engine.comp.views[0].tree;
    let card = tree.find("card").unwrap();
    let mut props = block("card", 20.0, true).props();
    props.hover_events = true;
    tree.update(card, props);
    pump(&mut engine);
    engine
}

fn hovered(engine: &Engine) -> Option<String> {
    let (view, path) = engine.hover.as_ref()?;
    let tree = &engine.comp.views[*view].tree;
    path.iter().find(|&&node| tree.has_hover_style(node)).and_then(|&node| tree.key_of(node).map(str::to_string))
}

fn paints_hover(item: &Item) -> bool {
    item.ops.iter().any(|op| matches!(op, Op::Rect { color: [255, 0, 0, 255], .. })) || item.children.iter().any(|child| paints_hover(child))
}

fn hover_painted(engine: &Engine) -> bool {
    paints_hover(&engine.comp.views[0].scene.root)
}

#[test]
fn content_growing_in_a_still_scroll_box_is_reported_before_the_engine_waits_for_input() {
    let waits = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let mut engine = engine_on(Box::new(WaitLog(waits.clone())));
    engine.comp.views[0].tree.reconcile(Desc {
        key: Some("box".into()),
        scroll_events: true,
        style: Style { height: Dimension::Px(100.0), flex_direction: FlexDirection::Column, overflow: Overflow::Scroll, ..Style::default() },
        children: vec![block("spacer", 60.0, false)],
        ..Desc::default()
    });
    pump(&mut engine);
    set_spacer(&mut engine, 160.0);
    waits.lock().unwrap().clear();
    let events = engine.pump(None).unwrap();
    assert!(events.iter().any(|event| matches!(event, EngineEvent::Scroll { offset, max, .. } if *offset == 0.0 && *max > 0.0)));
    assert!(waits.lock().unwrap().iter().all(Option::is_some), "the engine did not block with the new extent unreported");
}

#[test]
fn layout_moving_a_node_under_a_still_pointer_does_not_hover_it_until_the_pointer_moves() {
    let mut engine = card_setup();
    assert!(hover_events(&move_to(&mut engine, 50, 10)).is_empty());
    assert_eq!(hovered(&engine), None);

    set_spacer(&mut engine, 0.0);
    let events = pump(&mut engine);
    assert!(hover_events(&events).is_empty());
    assert_eq!(hovered(&engine), None);
    assert!(!hover_painted(&engine));

    let events = move_to(&mut engine, 51, 10);
    assert_eq!(hover_events(&events), vec![("enter", Some("card".into()))]);
    assert_eq!(hovered(&engine).as_deref(), Some("card"));
    assert!(hover_painted(&engine));
}

#[test]
fn layout_moving_the_hovered_node_away_from_a_still_pointer_drops_its_hover() {
    let mut engine = card_setup();
    let events = move_to(&mut engine, 50, 110);
    assert_eq!(hover_events(&events), vec![("enter", Some("card".into()))]);
    assert_eq!(hovered(&engine).as_deref(), Some("card"));
    assert!(hover_painted(&engine));

    set_spacer(&mut engine, 0.0);
    let events = pump(&mut engine);
    assert_eq!(hover_events(&events), vec![("leave", Some("card".into()))]);
    assert_eq!(hovered(&engine), None);

    assert!(!hover_painted(&engine));

    set_spacer(&mut engine, 100.0);
    let events = pump(&mut engine);
    assert!(hover_events(&events).is_empty());
    assert_eq!(hovered(&engine), None);
    assert!(!hover_painted(&engine));
}

pub(super) fn add(engine: &mut Engine, parent: Option<NodeId>, props: Props) -> NodeId {
    let tree = &mut engine.comp.views[0].tree;
    let id = tree.create(props);
    let parent = parent.unwrap_or(tree.root());
    tree.append(parent, id);
    id
}

pub(super) fn sized(width: f32, height: f32) -> Style {
    Style { width: Dimension::Px(width), height: Dimension::Px(height), flex_shrink: 0.0, ..Style::default() }
}

pub(super) fn press(engine: &mut Engine, kind: MouseKind, x: i32, y: i32) -> Vec<EngineEvent> {
    let mut out = Vec::new();
    let mouse = Mouse { kind, button: MouseButton::Left, mods: Default::default(), x, y };
    engine.handle_mouse(mouse, &mut out).unwrap();
    out.extend(pump(engine));
    out
}

pub(super) fn send(engine: &mut Engine, event: crate::backend::Event) -> Vec<EngineEvent> {
    let mut out = Vec::new();
    engine.handle_event(event, &mut out).unwrap();
    out.extend(pump(engine));
    out
}

fn wheel(at: (f32, f32)) -> crate::backend::Event {
    crate::backend::Event::Wheel { at: Some(at), steps: vec![(0.0, 30.0)], mods: Default::default() }
}

fn typed(c: char) -> crate::backend::Event {
    crate::backend::Event::Key(KeyEvent { text: Some(c.to_string()), ..KeyEvent::plain(Key::Char(c)) })
}

pub(super) fn token_of(events: &[EngineEvent]) -> Option<u64> {
    events.iter().find_map(|event| match event {
        EngineEvent::Wheel { token, .. } | EngineEvent::MouseDown { token, .. } | EngineEvent::NodeKey { token, .. } => *token,
        _ => None,
    })
}

#[test]
fn a_click_bubbles_from_the_target_through_every_listening_ancestor() {
    let mut engine = engine();
    let outer = add(&mut engine, None, Props { style: sized(200.0, 100.0), clickable: true, ..Props::default() });
    let middle = add(&mut engine, Some(outer), Props { style: sized(150.0, 80.0), ..Props::default() });
    let inner = add(&mut engine, Some(middle), Props { style: sized(100.0, 50.0), clickable: true, ..Props::default() });
    pump(&mut engine);
    press(&mut engine, MouseKind::Down, 10, 10);
    let events = press(&mut engine, MouseKind::Up, 10, 10);
    let paths: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            EngineEvent::Click { path, .. } => Some(path.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(paths, vec![vec![inner, outer]]);
}

#[test]
fn hover_follows_the_path_so_a_parent_stays_hovered_over_its_children() {
    let mut engine = engine();
    let hovering = |key: &str, width: f32, height: f32| Props {
        style: sized(width, height),
        key: Some(key.into()),
        hover_events: true,
        ..Props::default()
    };
    let outer = add(&mut engine, None, hovering("outer", 200.0, 100.0));
    add(&mut engine, Some(outer), hovering("inner", 100.0, 40.0));
    pump(&mut engine);
    let name = |key: &str| Some(key.to_string());
    assert_eq!(hover_events(&move_to(&mut engine, 150, 80)), vec![("enter", name("outer"))]);
    assert_eq!(hover_events(&move_to(&mut engine, 50, 10)), vec![("enter", name("inner"))]);
    assert_eq!(hover_events(&move_to(&mut engine, 150, 80)), vec![("leave", name("inner"))]);
    assert_eq!(hover_events(&move_to(&mut engine, 50, 10)), vec![("enter", name("inner"))]);
    assert_eq!(hover_events(&move_to(&mut engine, 50, 110)), vec![("leave", name("inner")), ("leave", name("outer"))]);
}

#[test]
fn a_passive_wheel_handler_never_holds_scrolling() {
    let mut engine = engine();
    let list = add(&mut engine, None, Props { style: Style { overflow: Overflow::Scroll, ..sized(200.0, 40.0) }, wheel_events: true, ..Props::default() });
    add(&mut engine, Some(list), Props { style: sized(200.0, 400.0), ..Props::default() });
    pump(&mut engine);
    let events = send(&mut engine, wheel((50.0, 20.0)));
    assert!(events.iter().any(|event| matches!(event, EngineEvent::Wheel { token: None, .. })));
    assert!(!engine.defaults.is_held());
    let tree = &engine.comp.views[0].tree;
    assert!(tree.scroll_state(list, Axis::Y).unwrap().position > 0.0);
}

#[test]
fn a_cancelable_wheel_handler_holds_scrolling_until_it_answers() {
    let mut engine = engine();
    let list = add(&mut engine, None, Props { style: Style { overflow: Overflow::Scroll, ..sized(200.0, 40.0) }, ..Props::default() });
    add(&mut engine, Some(list), Props { style: sized(200.0, 400.0), wheel_events: true, wheel_cancel: true, ..Props::default() });
    pump(&mut engine);
    let position = |engine: &Engine| engine.comp.views[0].tree.scroll_state(list, Axis::Y).unwrap().position;

    let token = token_of(&send(&mut engine, wheel((50.0, 20.0)))).expect("the wheel waits for the app");
    assert_eq!(position(&engine), 0.0);
    engine.resolve_event(token, true);
    pump(&mut engine);
    assert_eq!(position(&engine), 0.0, "a prevented wheel does not scroll");

    let token = token_of(&send(&mut engine, wheel((50.0, 20.0)))).unwrap();
    engine.resolve_event(token, false);
    pump(&mut engine);
    assert!(position(&engine) > 0.0);
}

#[test]
fn keys_go_along_the_focus_path_and_a_cancelable_handler_can_keep_them_from_the_input() {
    let mut engine = engine();
    let form = add(&mut engine, None, Props { style: sized(200.0, 40.0), key_events: true, key_cancel: true, ..Props::default() });
    let input = add(&mut engine, Some(form), Props { style: sized(200.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));

    let events = send(&mut engine, typed('a'));
    assert!(events.iter().any(|event| matches!(event, EngineEvent::NodeKey { path, .. } if *path == vec![form])));
    engine.resolve_event(token_of(&events).unwrap(), true);
    pump(&mut engine);
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some(""));

    let token = token_of(&send(&mut engine, typed('b'))).unwrap();
    engine.resolve_event(token, false);
    pump(&mut engine);
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some("b"));
}

#[test]
fn preventing_a_mouse_down_keeps_focus_where_it_was_but_still_clicks() {
    let mut engine = engine();
    let input = add(&mut engine, None, Props { style: sized(200.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    let other = add(&mut engine, None, Props { style: sized(200.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    let button = add(&mut engine, None, Props {
        style: sized(200.0, 20.0),
        clickable: true,
        mouse_down_events: true,
        mouse_down_cancel: true,
        ..Props::default()
    });
    pump(&mut engine);
    engine.set_focus(0, Some(input));

    let token = token_of(&press(&mut engine, MouseKind::Down, 10, 50)).expect("the press waits for the app");
    engine.resolve_event(token, true);
    pump(&mut engine);
    let events = press(&mut engine, MouseKind::Up, 10, 50);
    assert!(events.iter().any(|event| matches!(event, EngineEvent::Click { path, .. } if *path == vec![button])));
    assert_eq!(engine.live_focus(), Some((0, input)));

    let token = token_of(&press(&mut engine, MouseKind::Down, 10, 30)).unwrap_or_default();
    assert_eq!(token, 0, "an input without a mouse down handler does not wait");
    press(&mut engine, MouseKind::Up, 10, 30);
    assert_eq!(engine.live_focus(), Some((0, other)));
}

#[test]
fn a_pinch_waits_behind_a_key_the_app_has_not_answered_yet() {
    let mut engine = engine();
    let form = add(&mut engine, None, Props {
        style: sized(200.0, 40.0),
        key_events: true,
        key_cancel: true,
        wheel_events: true,
        wheel_cancel: true,
        ..Props::default()
    });
    let input = add(&mut engine, Some(form), Props { style: sized(200.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));
    move_to(&mut engine, 10, 10);

    let key = token_of(&send(&mut engine, typed('a'))).unwrap();
    let events = send(&mut engine, crate::backend::Event::Pinch { at: Some((10.0, 10.0)), magnification: 0.1 });
    assert!(!events.iter().any(|event| matches!(event, EngineEvent::Wheel { .. })), "the pinch waits for the key");
    engine.resolve_event(key, false);
    let events = pump(&mut engine);
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some("a"));
    assert!(events.iter().any(|event| matches!(event, EngineEvent::Wheel { token: Some(_), .. })));
}

#[test]
fn keys_typed_while_one_waits_for_the_app_all_land_in_order() {
    let mut engine = engine();
    let form = add(&mut engine, None, Props { style: sized(200.0, 40.0), key_events: true, key_cancel: true, ..Props::default() });
    let input = add(&mut engine, Some(form), Props { style: sized(200.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));
    let mut tokens = Vec::new();
    for c in "needle".chars() {
        tokens.extend(token_of(&send(&mut engine, typed(c))));
    }
    while let Some(token) = tokens.pop() {
        engine.resolve_event(token, false);
        tokens.extend(token_of(&pump(&mut engine)));
    }
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some("needle"));
}

fn scrolls_while_typing_at_the_end(text: &str) -> Vec<(f32, f32)> {
    let mut engine = engine();
    let style = Style { max_height: Dimension::Px(100.0), flex_shrink: 0.0, flex_direction: FlexDirection::Column, overflow: Overflow::Scroll, ..Style::default() };
    let scroller = add(&mut engine, None, Props { style, scroll_events: true, ..Props::default() });
    let input = add(&mut engine, Some(scroller), Props { input: Some(InputProps { initial: text.into(), ..InputProps::default() }), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));
    let mut events = Vec::new();
    for c in "abc".chars() {
        events.extend(send(&mut engine, typed(c)));
        events.extend(pump(&mut engine));
    }
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some(format!("{text}abc").as_str()));
    events.iter().filter_map(|event| match event {
        EngineEvent::Scroll { offset, max, .. } => Some((*offset, *max)),
        _ => None,
    }).collect()
}

#[test]
fn typing_on_the_last_row_of_an_input_that_fits_does_not_scroll() {
    let scrolls = scrolls_while_typing_at_the_end("one\ntwo\n");
    assert!(scrolls.iter().all(|&(offset, max)| offset == 0.0 && max == 0.0), "{scrolls:?}");
}

#[test]
fn typing_on_the_last_row_of_a_tall_input_scrolls_to_the_end_and_no_further() {
    let scrolls = scrolls_while_typing_at_the_end(&"row\n".repeat(20));
    assert!(scrolls.last().is_some_and(|&(offset, max)| max > 0.0 && offset == max), "{scrolls:?}");
    assert!(scrolls.iter().all(|&(offset, max)| offset <= max), "{scrolls:?}");
}

#[test]
fn every_new_line_in_a_tall_input_scrolls_its_caret_into_view() {
    let mut engine = engine();
    let style = Style { max_height: Dimension::Px(100.0), flex_direction: FlexDirection::Column, overflow: Overflow::Scroll, ..Style::default() };
    let scroller = add(&mut engine, None, Props { style, scroll_events: true, ..Props::default() });
    let input = add(&mut engine, Some(scroller), Props { input: Some(InputProps { initial: "row\n".repeat(20), ..InputProps::default() }), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));
    for c in "\n\na\nb\n".chars() {
        engine.splice_input(0, input, usize::MAX, usize::MAX, &c.to_string());
        pump(&mut engine);
        let tree = &mut engine.comp.views[0].tree;
        tree.flush_layout(&mut engine.fonts, engine.base_px);
        let state = tree.input(input).unwrap();
        let caret = tree.input_geometry(input).unwrap().caret_rect(state.text(), state.marks(), state.cursor(), &engine.fonts);
        let view = tree.scroll_area(scroller).unwrap();
        assert!(caret.y >= view.rect.y && caret.y + caret.h <= view.rect.y + view.rect.h + 0.5, "after {c:?} the caret {caret:?} is outside {view:?}");
    }
}

#[test]
fn arrows_visit_every_row_when_the_caret_has_its_own_row_after_the_text() {
    let mut engine = engine();
    let advance = crate::text_metrics::measure_text(&engine.fonts[0], "a", engine.base_px);
    let style = Style { width: Dimension::Px((12.0 * advance).ceil()), flex_direction: FlexDirection::Column, ..Style::default() };
    let holder = add(&mut engine, None, Props { style, ..Props::default() });
    let text = format!("{}{} ", "a".repeat(12), "b".repeat(12));
    let input = add(&mut engine, Some(holder), Props { style: Style { wrap: true, ..Style::default() }, input: Some(InputProps { initial: text.clone(), ..InputProps::default() }), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));
    let mut press = |key: Key, shift: bool| {
        let mods = crate::input::Mods { shift, ..Default::default() };
        send(&mut engine, crate::backend::Event::Key(KeyEvent { mods, ..KeyEvent::plain(key) }));
        let state = engine.comp.views[0].tree.input(input).unwrap();
        (state.cursor(), state.selection())
    };
    let end = text.len();
    press(Key::End, false);
    assert_eq!(press(Key::Up, false).0, 12, "up lands on the last row of text");
    assert_eq!(press(Key::Up, false).0, 0, "up again lands on the first row");
    assert_eq!(press(Key::Down, false).0, 12);
    assert_eq!(press(Key::Down, false).0, end, "down returns to the caret's own row");
    assert_eq!(press(Key::Up, true).1, Some(12..end), "shift and up selects one row");
}

#[test]
fn a_block_caret_on_an_empty_last_line_stays_there_in_an_input_narrower_than_a_character() {
    let mut engine = engine();
    let style = Style { width: Dimension::Px(3.0), flex_direction: FlexDirection::Column, ..Style::default() };
    let holder = add(&mut engine, None, Props { style, ..Props::default() });
    let props = InputProps { initial: "a\n".into(), caret_shape: crate::text_input::CaretShape::Block, ..InputProps::default() };
    let input = add(&mut engine, Some(holder), Props { style: Style { wrap: true, height: Dimension::Px(200.0), flex_shrink: 0.0, ..Style::default() }, input: Some(props), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));
    send(&mut engine, crate::backend::Event::Key(KeyEvent { mods: crate::input::Mods { sup: true, ..Default::default() }, ..KeyEvent::plain(Key::Down) }));
    assert_eq!(engine.comp.views[0].tree.input(input).unwrap().cursor(), 2);
    let geometry = engine.comp.views[0].tree.input_geometry(input).unwrap();
    assert_eq!(geometry.end_row("a\n", &[], &engine.fonts), None);
    send(&mut engine, crate::backend::Event::Key(KeyEvent::plain(Key::Up)));
    assert_eq!(engine.comp.views[0].tree.input(input).unwrap().cursor(), 0);
}

#[test]
fn a_cancelable_key_handler_only_holds_the_keys_it_names() {
    let mut engine = engine();
    let form = add(&mut engine, None, Props {
        style: sized(200.0, 40.0),
        key_events: true,
        key_cancel: true,
        cancel_keys: vec!["enter".into()],
        ..Props::default()
    });
    let input = add(&mut engine, Some(form), Props { style: sized(200.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));

    let events = send(&mut engine, typed('a'));
    assert!(events.iter().any(|event| matches!(event, EngineEvent::NodeKey { token: None, .. })));
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some("a"));

    let enter = crate::backend::Event::Key(KeyEvent::plain(Key::Enter));
    assert!(token_of(&send(&mut engine, enter)).is_some());
}

#[test]
fn keys_typed_inside_a_modal_still_reach_handlers_outside_it() {
    let mut engine = engine();
    let app = add(&mut engine, None, Props { style: sized(200.0, 100.0), key_events: true, ..Props::default() });
    let dialog = add(&mut engine, Some(app), Props { style: sized(200.0, 40.0), modal: true, ..Props::default() });
    let input = add(&mut engine, Some(dialog), Props { style: sized(200.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));
    let events = send(&mut engine, typed('a'));
    assert!(events.iter().any(|event| matches!(event, EngineEvent::NodeKey { path, .. } if *path == vec![app])));
}

fn clicked(events: &[EngineEvent]) -> Vec<Vec<NodeId>> {
    events
        .iter()
        .filter_map(|event| match event {
            EngineEvent::Click { path, .. } => Some(path.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn an_absolute_child_overlapping_a_later_sibling_gets_the_click_hover_and_paints_on_top() {
    let mut engine = engine();
    let card = add(&mut engine, None, Props { style: sized(200.0, 40.0), clickable: true, ..Props::default() });
    let strip = add(&mut engine, Some(card), Props {
        style: Style {
            position: Position::Absolute,
            inset: Inset { top: Some(InsetValue::Px(30.0)), left: Some(InsetValue::Px(0.0)), ..Inset::default() },
            hover_background: Some([255, 0, 0, 255]),
            ..sized(200.0, 20.0)
        },
        key: Some("strip".into()),
        clickable: true,
        hover_events: true,
        ..Props::default()
    });
    let next = add(&mut engine, None, Props { style: sized(200.0, 40.0), clickable: true, ..Props::default() });
    pump(&mut engine);

    assert_eq!(hover_events(&move_to(&mut engine, 10, 45)), vec![("enter", Some("strip".into()))]);
    assert_eq!(hovered(&engine).as_deref(), Some("strip"));
    assert!(hover_painted(&engine));
    let order: Vec<u64> = engine.comp.views[0].scene.root.children.iter().map(|item| item.node).collect();
    assert_eq!(order, vec![card.to_bits(), next.to_bits(), strip.to_bits()]);

    press(&mut engine, MouseKind::Down, 10, 45);
    assert_eq!(clicked(&press(&mut engine, MouseKind::Up, 10, 45)), vec![vec![strip, card]]);
    press(&mut engine, MouseKind::Down, 10, 60);
    assert_eq!(clicked(&press(&mut engine, MouseKind::Up, 10, 60)), vec![vec![next]]);
}

#[test]
fn a_normal_flow_child_overflowing_into_a_later_sibling_stays_under_it() {
    let mut engine = engine();
    let card = add(&mut engine, None, Props { style: sized(200.0, 40.0), clickable: true, ..Props::default() });
    add(&mut engine, Some(card), Props {
        style: Style { hover_background: Some([255, 0, 0, 255]), ..sized(200.0, 60.0) },
        key: Some("spill".into()),
        clickable: true,
        hover_events: true,
        ..Props::default()
    });
    let next = add(&mut engine, None, Props { style: sized(200.0, 40.0), clickable: true, ..Props::default() });
    pump(&mut engine);

    assert!(hover_events(&move_to(&mut engine, 10, 45)).is_empty());
    assert!(!hover_painted(&engine));
    press(&mut engine, MouseKind::Down, 10, 45);
    assert_eq!(clicked(&press(&mut engine, MouseKind::Up, 10, 45)), vec![vec![next]]);
}

fn raised(top: f32, height: f32) -> Style {
    Style {
        position: Position::Absolute,
        inset: Inset { top: Some(InsetValue::Px(top)), left: Some(InsetValue::Px(0.0)), ..Inset::default() },
        ..sized(200.0, height)
    }
}

#[test]
fn pressing_a_raised_box_does_not_focus_a_later_input_it_covers() {
    let mut engine = engine();
    let card = add(&mut engine, None, Props { style: sized(200.0, 40.0), ..Props::default() });
    add(&mut engine, Some(card), Props { style: raised(30.0, 20.0), ..Props::default() });
    let input = add(&mut engine, None, Props { style: sized(200.0, 40.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);

    press(&mut engine, MouseKind::Down, 10, 45);
    press(&mut engine, MouseKind::Up, 10, 45);
    assert_eq!(engine.live_focus(), None);

    press(&mut engine, MouseKind::Down, 10, 65);
    press(&mut engine, MouseKind::Up, 10, 65);
    assert_eq!(engine.live_focus(), Some((0, input)));
}

#[test]
fn the_wheel_scrolls_a_raised_scroller_over_a_later_one() {
    let mut engine = engine();
    let card = add(&mut engine, None, Props { style: sized(200.0, 40.0), ..Props::default() });
    let upper = add(&mut engine, Some(card), Props { style: Style { overflow: Overflow::Scroll, ..raised(30.0, 40.0) }, ..Props::default() });
    add(&mut engine, Some(upper), Props { style: sized(200.0, 400.0), ..Props::default() });
    let lower = add(&mut engine, None, Props { style: Style { overflow: Overflow::Scroll, ..sized(200.0, 60.0) }, ..Props::default() });
    add(&mut engine, Some(lower), Props { style: sized(200.0, 400.0), ..Props::default() });
    pump(&mut engine);
    let position = |engine: &Engine, id| engine.comp.views[0].tree.scroll_state(id, Axis::Y).unwrap().position;

    send(&mut engine, wheel((50.0, 50.0)));
    pump(&mut engine);
    assert!(position(&engine, upper) > 0.0);
    assert_eq!(position(&engine, lower), 0.0);
}

fn hovering_since(moved: Instant) -> Option<Instant> {
    Some(moved - FOCUS_CLICK_MIN_HOVER)
}

#[test]
fn focus_click_arms_after_recent_pointer_motion() {
    let moved = Instant::now();
    let now = moved + Duration::from_millis(200);
    assert!(focus_click_arms(true, hovering_since(moved), Some(moved), None, now));
}

#[test]
fn focus_click_does_not_arm_when_disabled() {
    let moved = Instant::now();
    let now = moved + Duration::from_millis(200);
    assert!(!focus_click_arms(false, hovering_since(moved), Some(moved), None, now));
}

#[test]
fn focus_click_does_not_arm_after_a_recent_real_click() {
    let moved = Instant::now();
    let clicked = moved + Duration::from_millis(100);
    let now = moved + Duration::from_millis(200);
    assert!(!focus_click_arms(true, hovering_since(moved), Some(moved), Some(clicked), now));
    let old_click = now - FOCUS_CLICK_POINTER_WINDOW - Duration::from_millis(1);
    assert!(focus_click_arms(true, hovering_since(moved), Some(moved), Some(old_click), now));
}

#[test]
fn focus_click_does_not_arm_without_recent_pointer_motion() {
    let moved = Instant::now();
    let now = moved + FOCUS_CLICK_POINTER_WINDOW + Duration::from_millis(1);
    assert!(!focus_click_arms(true, hovering_since(moved), Some(moved), None, now));
    assert!(!focus_click_arms(true, None, None, None, now));
}

#[test]
fn focus_click_does_not_arm_when_the_pointer_only_just_arrived() {
    let entered = Instant::now();
    let now = entered + Duration::from_millis(5);
    assert!(!focus_click_arms(true, Some(entered), Some(entered), None, now));
}

fn return_to_pane_over(engine: &mut Engine, x: i32, y: i32, hover: Duration) -> Vec<EngineEvent> {
    send(engine, crate::backend::Event::Focus(false));
    move_to(engine, x, y);
    std::thread::sleep(hover);
    move_to(engine, x + 1, y);
    send(engine, crate::backend::Event::Focus(true));
    std::thread::sleep(FOCUS_CLICK_DELAY + Duration::from_millis(25));
    pump(engine)
}

fn clickable_engine(focus_click: bool) -> (Engine, NodeId) {
    let mut engine = engine();
    engine.set_focus_click(focus_click);
    let target = add(&mut engine, None, Props { style: sized(200.0, 100.0), clickable: true, ..Props::default() });
    pump(&mut engine);
    (engine, target)
}

#[test]
fn focus_click_is_off_unless_the_app_turns_it_on() {
    let mut engine = engine();
    add(&mut engine, None, Props { style: sized(200.0, 100.0), clickable: true, ..Props::default() });
    pump(&mut engine);
    let hover = FOCUS_CLICK_MIN_HOVER + Duration::from_millis(50);
    assert!(clicked(&return_to_pane_over(&mut engine, 10, 10, hover)).is_empty());
}

#[test]
fn with_focus_click_on_regaining_focus_after_hovering_clicks_under_the_pointer() {
    let (mut engine, target) = clickable_engine(true);
    let hover = FOCUS_CLICK_MIN_HOVER + Duration::from_millis(50);
    assert_eq!(clicked(&return_to_pane_over(&mut engine, 10, 10, hover)), vec![vec![target]]);
}

#[test]
fn focus_that_arrives_as_the_pointer_enters_does_not_click() {
    let (mut engine, _) = clickable_engine(true);
    assert!(clicked(&return_to_pane_over(&mut engine, 10, 10, Duration::ZERO)).is_empty());
}

#[test]
fn hover_is_ignored_while_the_host_is_unfocused() {
    let mut engine = card_setup();
    send(&mut engine, crate::backend::Event::Focus(false));
    assert!(hover_events(&move_to(&mut engine, 50, 110)).is_empty());
    assert_eq!(hovered(&engine), None);
    assert!(!hover_painted(&engine));
}

#[test]
fn hover_ends_when_the_host_loses_focus_and_returns_under_the_pointer_when_focus_comes_back() {
    let mut engine = card_setup();
    move_to(&mut engine, 50, 110);
    assert_eq!(hovered(&engine).as_deref(), Some("card"));
    let lost = send(&mut engine, crate::backend::Event::Focus(false));
    assert_eq!(hover_events(&lost), vec![("leave", Some("card".into()))]);
    assert!(!hover_painted(&engine));
    let gained = send(&mut engine, crate::backend::Event::Focus(true));
    assert_eq!(hover_events(&gained), vec![("enter", Some("card".into()))]);
    assert!(hover_painted(&engine));
}

#[test]
fn with_focus_click_on_hover_follows_the_pointer_while_the_host_is_unfocused() {
    let mut engine = card_setup();
    engine.set_focus_click(true);
    send(&mut engine, crate::backend::Event::Focus(false));
    assert_eq!(hover_events(&move_to(&mut engine, 50, 110)), vec![("enter", Some("card".into()))]);
    assert!(hover_painted(&engine));
}

#[test]
fn an_explicit_unfocused_hover_setting_wins_over_focus_click() {
    let mut engine = card_setup();
    engine.set_unfocused_hover(Some(true));
    send(&mut engine, crate::backend::Event::Focus(false));
    move_to(&mut engine, 50, 110);
    assert_eq!(hovered(&engine).as_deref(), Some("card"));

    engine.set_focus_click(true);
    engine.set_unfocused_hover(Some(false));
    assert_eq!(hover_events(&pump(&mut engine)), vec![("leave", Some("card".into()))]);
    move_to(&mut engine, 51, 110);
    assert_eq!(hovered(&engine), None);

    engine.set_unfocused_hover(None);
    move_to(&mut engine, 52, 110);
    assert_eq!(hovered(&engine).as_deref(), Some("card"));
}

#[test]
fn a_mouse_move_over_text_reports_the_character_under_the_pointer() {
    let mut engine = engine();
    add(&mut engine, None, Props { style: sized(200.0, 40.0), text: Some("hello world".into()), move_events: true, ..Props::default() });
    pump(&mut engine);
    let offset_at = |engine: &mut Engine, x: i32| {
        move_to(engine, x, 5).iter().find_map(|event| match event {
            EngineEvent::MouseMove { offset, .. } => Some(*offset),
            _ => None,
        })
    };
    let first = offset_at(&mut engine, 2).unwrap().unwrap();
    let later = offset_at(&mut engine, 60).unwrap().unwrap();
    assert_eq!(first, 0);
    assert!(later > first && later < "hello world".len());
    assert_eq!(offset_at(&mut engine, 190), Some(None));
}

#[test]
fn a_mouse_move_reports_the_character_to_a_listening_parent_of_plain_text() {
    let mut engine = engine();
    let parent = add(&mut engine, None, Props { style: sized(200.0, 40.0), move_events: true, ..Props::default() });
    add(&mut engine, Some(parent), Props { style: sized(200.0, 40.0), text: Some("hello world".into()), ..Props::default() });
    pump(&mut engine);
    let offsets: Vec<_> = move_to(&mut engine, 2, 5)
        .iter()
        .filter_map(|event| match event {
            EngineEvent::MouseMove { offset, path, .. } => Some((*offset, path.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(offsets, vec![(Some(0), vec![parent])]);
}

#[test]
fn the_pointer_is_over_a_link_only_on_the_linked_characters() {
    let mut engine = engine();
    let links = vec![crate::tree::TextLink { start: 6, end: 11, target: "https://example.com".into() }];
    add(&mut engine, None, Props { style: sized(200.0, 40.0), text: Some("hello world".into()), links, ..Props::default() });
    pump(&mut engine);
    let over: Vec<bool> = (0..200).map(|x| engine.comp.views[0].tree.over_link(x as f32, 5.0, &engine.fonts)).collect();
    let first = over.iter().position(|&hit| hit).unwrap();
    let last = over.iter().rposition(|&hit| hit).unwrap();
    assert!(first > 0 && !over[..first].contains(&true));
    assert!(over[first..=last].iter().all(|&hit| hit));
    assert!(last < 199);
    assert!(!engine.comp.views[0].tree.over_link(first as f32 + 1.0, 60.0, &engine.fonts));
}

#[test]
fn a_click_reports_the_character_under_the_pointer_wherever_it_lands_on_that_character() {
    let mut engine = engine();
    add(&mut engine, None, Props { style: sized(200.0, 40.0), text: Some("hello world".into()), clickable: true, ..Props::default() });
    pump(&mut engine);
    let clicked = |engine: &mut Engine, x: i32| {
        press(engine, MouseKind::Down, x, 5);
        press(engine, MouseKind::Up, x, 5).iter().find_map(|event| match event {
            EngineEvent::Click { character, offset, .. } => Some((*character, *offset)),
            _ => None,
        })
    };
    let hits: Vec<_> = (0..40).filter_map(|x| clicked(&mut engine, x)).collect();
    let on_first: Vec<_> = hits.iter().filter(|(character, _)| *character == Some(0)).collect();
    assert!(on_first.iter().any(|(_, offset)| *offset == Some(0)));
    assert!(on_first.iter().any(|(_, offset)| *offset == Some(1)));
}

type ClipReads = std::sync::Arc<std::sync::Mutex<Vec<(String, Option<String>)>>>;

struct ClipBackend(ClipReads);

impl Backend for ClipBackend {
    fn start(&mut self) -> io::Result<HostInfo> {
        StillBackend.start()
    }

    fn waker(&mut self) -> io::Result<Waker> {
        StillBackend.waker()
    }

    fn poll(&mut self, _timeout: Option<Duration>) -> io::Result<Option<crate::backend::Event>> {
        Ok(None)
    }

    fn present(&mut self, _frame: Frame<'_>) -> io::Result<usize> {
        Ok(0)
    }

    fn read_clipboard(&mut self, read: crate::backend::ClipboardRead<'_>) -> io::Result<()> {
        if let crate::backend::ClipboardRead::Item { mime, password, .. } = read {
            self.0.lock().unwrap().push((mime.to_string(), password.map(str::to_string)));
        }
        Ok(())
    }
}

fn pasted_by_terminal(mimes: &[&str]) -> crate::backend::Event {
    crate::backend::Event::ClipboardPaste {
        mimes: mimes.iter().map(|mime| mime.to_string()).collect(),
        password: Some("once".into()),
        primary: false,
    }
}

#[test]
fn text_from_a_terminal_paste_event_lands_before_keys_typed_after_it() {
    let reads = ClipReads::default();
    let mut engine = engine_on(Box::new(ClipBackend(reads.clone())));
    let input = add(&mut engine, None, Props { style: sized(200.0, 40.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));

    send(&mut engine, pasted_by_terminal(&["text/html", "image/png", "text/plain"]));
    assert_eq!(*reads.lock().unwrap(), [("text/plain".to_string(), Some("once".to_string()))]);

    send(&mut engine, typed('!'));
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some(""));

    let data = crate::backend::Event::ClipboardData { items: vec![("text/plain".into(), b"one\r\ntwo".to_vec())], ok: true };
    send(&mut engine, data);
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some("one\ntwo!"));
}

#[test]
fn an_image_from_a_terminal_paste_event_is_read_with_the_password_of_the_event() {
    let reads = ClipReads::default();
    let mut engine = engine_on(Box::new(ClipBackend(reads.clone())));
    let input = add(&mut engine, None, Props { style: sized(200.0, 40.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));

    send(&mut engine, pasted_by_terminal(&["image/tiff", "image/png"]));
    assert_eq!(*reads.lock().unwrap(), [("image/png".to_string(), Some("once".to_string()))]);

    send(&mut engine, typed('a'));
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some("a"));

    let denied = crate::backend::Event::ClipboardData { items: Vec::new(), ok: false };
    send(&mut engine, denied);
    assert_eq!(reads.lock().unwrap().len(), 1);
}

fn pasted_image(engine: &mut Engine, mut events: Vec<EngineEvent>) -> (u32, u32, crate::clipboard_image::PasteSource) {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        let pasted = events.iter().find_map(|event| match event {
            EngineEvent::PasteImage { width, height, source, .. } => Some((*width, *height, *source)),
            _ => None,
        });
        if let Some(pasted) = pasted {
            return pasted;
        }
        assert!(std::time::Instant::now() < deadline, "the pasted image never arrived");
        std::thread::sleep(Duration::from_millis(10));
        events = pump(engine);
    }
}

fn encoded(format: image::ImageFormat) -> Vec<u8> {
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(3, 2, image::Rgba([255, 0, 0, 255])).write_to(&mut bytes, format).unwrap();
    bytes.into_inner()
}

#[test]
fn tiff_and_bmp_images_from_a_terminal_paste_event_are_read_and_pasted() {
    for (mime, format) in [("image/tiff", image::ImageFormat::Tiff), ("image/bmp", image::ImageFormat::Bmp)] {
        let reads = ClipReads::default();
        let mut engine = engine_on(Box::new(ClipBackend(reads.clone())));
        let input = add(&mut engine, None, Props { style: sized(200.0, 40.0), input: Some(InputProps::default()), ..Props::default() });
        pump(&mut engine);
        engine.set_focus(0, Some(input));

        send(&mut engine, pasted_by_terminal(&["text/html", mime]));
        assert_eq!(*reads.lock().unwrap(), [(mime.to_string(), Some("once".to_string()))]);

        let data = crate::backend::Event::ClipboardData { items: vec![(mime.into(), encoded(format))], ok: true };
        let events = send(&mut engine, data);
        assert_eq!(pasted_image(&mut engine, events), (3, 2, crate::clipboard_image::PasteSource::Osc), "{mime}");
    }
}

struct RedPixel;

impl crate::backend::SystemClipboard for RedPixel {
    fn files(&self) -> Vec<std::path::PathBuf> {
        Vec::new()
    }

    fn image(&self) -> Option<crate::backend::ClipboardImage> {
        Some(crate::backend::ClipboardImage { width: 1, height: 1, rgba: vec![255, 0, 0, 255] })
    }
}

struct SystemClipBackend(ClipReads);

impl Backend for SystemClipBackend {
    fn start(&mut self) -> io::Result<HostInfo> {
        StillBackend.start()
    }

    fn waker(&mut self) -> io::Result<Waker> {
        StillBackend.waker()
    }

    fn poll(&mut self, _timeout: Option<Duration>) -> io::Result<Option<crate::backend::Event>> {
        Ok(None)
    }

    fn present(&mut self, _frame: Frame<'_>) -> io::Result<usize> {
        Ok(0)
    }

    fn read_clipboard(&mut self, read: crate::backend::ClipboardRead<'_>) -> io::Result<()> {
        ClipBackend(self.0.clone()).read_clipboard(read)
    }

    fn system_clipboard(&self) -> Option<std::sync::Arc<dyn crate::backend::SystemClipboard>> {
        Some(std::sync::Arc::new(RedPixel))
    }
}

#[test]
fn an_image_type_the_engine_cannot_decode_from_a_terminal_paste_event_is_read_from_the_system_clipboard() {
    let reads = ClipReads::default();
    let mut engine = engine_on(Box::new(SystemClipBackend(reads.clone())));
    let input = add(&mut engine, None, Props { style: sized(200.0, 40.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));

    let events = send(&mut engine, pasted_by_terminal(&["image/heic"]));
    assert!(reads.lock().unwrap().is_empty(), "the terminal is not asked for a type the engine cannot decode");
    assert_eq!(pasted_image(&mut engine, events), (1, 1, crate::clipboard_image::PasteSource::Clipboard));
}

#[test]
fn an_image_type_the_engine_cannot_decode_from_the_primary_selection_does_not_paste_the_clipboard_image() {
    let reads = ClipReads::default();
    let mut engine = engine_on(Box::new(SystemClipBackend(reads.clone())));
    let input = add(&mut engine, None, Props { style: sized(200.0, 40.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));

    let primary = crate::backend::Event::ClipboardPaste { mimes: vec!["image/avif".into()], password: None, primary: true };
    let mut events = send(&mut engine, primary);
    for _ in 0..20 {
        std::thread::sleep(Duration::from_millis(10));
        events.extend(pump(&mut engine));
    }
    assert!(reads.lock().unwrap().is_empty());
    assert!(!events.iter().any(|event| matches!(event, EngineEvent::PasteImage { .. })), "{events:?}");
}

#[test]
fn an_empty_text_reply_from_a_terminal_paste_event_keeps_the_selection() {
    let reads = ClipReads::default();
    let mut engine = engine_on(Box::new(ClipBackend(reads.clone())));
    let input = add(&mut engine, None, Props { style: sized(200.0, 40.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.set_focus(0, Some(input));
    for c in "kept".chars() {
        send(&mut engine, typed(c));
    }
    send(&mut engine, crate::backend::Event::Key(KeyEvent { mods: crate::input::Mods { sup: true, ..Default::default() }, ..KeyEvent::plain(Key::Char('a')) }));

    send(&mut engine, pasted_by_terminal(&["text/plain"]));
    send(&mut engine, crate::backend::Event::ClipboardData { items: vec![("text/plain".into(), Vec::new())], ok: true });
    assert_eq!(engine.comp.views[0].tree.input_text(input), Some("kept"));
}

struct ClipboardBackend(std::sync::Arc<std::sync::Mutex<Vec<String>>>);

impl Backend for ClipboardBackend {
    fn start(&mut self) -> io::Result<HostInfo> {
        StillBackend.start()
    }

    fn waker(&mut self) -> io::Result<Waker> {
        Ok(Waker::new(|| {}))
    }

    fn poll(&mut self, _timeout: Option<Duration>) -> io::Result<Option<crate::backend::Event>> {
        Ok(None)
    }

    fn present(&mut self, _frame: Frame<'_>) -> io::Result<usize> {
        Ok(0)
    }

    fn write_clipboard(&mut self, text: &str) -> io::Result<()> {
        self.0.lock().unwrap().push(text.to_string());
        Ok(())
    }
}

fn text_line(key: &str, text: &str) -> Desc {
    Desc { key: Some(key.into()), text: Some(text.into()), style: Style { height: Dimension::Px(20.0), flex_shrink: 0.0, ..Style::default() }, ..Desc::default() }
}

type Copied = (Vec<NodeId>, String, Vec<(String, usize, usize)>, Vec<Vec<crate::tree::PxRect>>);

fn copies(events: &[EngineEvent]) -> Vec<Copied> {
    events
        .iter()
        .filter_map(|event| match event {
            EngineEvent::Copy { path, text, parts, .. } => Some((
                path.clone(),
                text.clone(),
                parts.iter().map(|p| (p.key.clone(), p.start, p.end)).collect(),
                parts.iter().map(|p| p.rects.clone()).collect(),
            )),
            _ => None,
        })
        .collect()
}

#[test]
fn copying_a_selection_across_two_texts_reports_each_text_s_bytes_once_after_the_clipboard_is_written() {
    let face = |bytes: &'static [u8]| crate::face::FontFace::parse(bytes).unwrap();
    let fonts = crate::fonts::FontRegistry::new(
        face(include_bytes!("../../../../assets/fonts/JetBrainsMono-Regular.ttf")),
        face(include_bytes!("../../../../assets/fonts/InterVariable.ttf")),
    );
    let written = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let mut engine = Engine::new(EngineConfig { fonts, cell_metrics_font: 0, backend: Box::new(ClipboardBackend(written.clone())) }).unwrap();
    engine.comp.views[0].tree.reconcile(Desc {
        key: Some("page".into()),
        style: Style { flex_direction: FlexDirection::Column, ..sized(200.0, 120.0) },
        children: vec![Desc {
            key: Some("doc".into()),
            style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
            children: vec![text_line("first", "hello there"), text_line("second", "general kenobi")],
            ..Desc::default()
        }],
        ..Desc::default()
    });
    pump(&mut engine);
    press(&mut engine, MouseKind::Down, 1, 5);
    press(&mut engine, MouseKind::Move, 195, 30);
    press(&mut engine, MouseKind::Up, 195, 30);
    assert!(written.lock().unwrap().is_empty());
    let events = send(&mut engine, crate::backend::Event::Key(KeyEvent { mods: crate::input::Mods { sup: true, ..Default::default() }, ..KeyEvent::plain(Key::Char('c')) }));
    let copied = copies(&events);
    assert_eq!(copied.len(), 1, "{events:?}");
    let (path, text, parts, rects) = &copied[0];
    assert_eq!(written.lock().unwrap().as_slice(), std::slice::from_ref(text));
    assert_eq!(text, "hello there\ngeneral kenobi");
    assert_eq!(parts, &[("first".to_string(), 0, 11), ("second".to_string(), 0, 14)]);
    let tree = &engine.comp.views[0].tree;
    for (key, line) in [("first", &rects[0]), ("second", &rects[1])] {
        let node = tree.rect(tree.find(key).unwrap()).unwrap();
        assert_eq!(line.len(), 1, "{key} is one line");
        let r = line[0];
        assert!((r.x - node.x).abs() < 0.5 && (r.y - node.y).abs() < 0.5, "{key}: {r:?} starts where its node does {node:?}");
        assert!(r.w > 50.0 && r.w <= node.w + 0.5 && r.h > 10.0, "{key}: {r:?}");
    }
    assert!(rects[1][0].y >= rects[0][0].y + rects[0][0].h - 0.5, "the second text's line is below the first's");
    let tree = &engine.comp.views[0].tree;
    assert_eq!(path.first(), tree.find("doc").as_ref());
    assert!(path.contains(&tree.find("page").unwrap()));
    assert!(copies(&pump(&mut engine)).is_empty());
}

fn copy_engine() -> (Engine, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    let face = |bytes: &'static [u8]| crate::face::FontFace::parse(bytes).unwrap();
    let fonts = crate::fonts::FontRegistry::new(
        face(include_bytes!("../../../../assets/fonts/JetBrainsMono-Regular.ttf")),
        face(include_bytes!("../../../../assets/fonts/InterVariable.ttf")),
    );
    let written = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let mut engine = Engine::new(EngineConfig { fonts, cell_metrics_font: 0, backend: Box::new(ClipboardBackend(written.clone())) }).unwrap();
    engine.comp.views[0].tree.reconcile(Desc {
        key: Some("page".into()),
        style: Style { flex_direction: FlexDirection::Column, ..sized(200.0, 120.0) },
        children: vec![text_line("first", "hello there"), text_line("second", "general kenobi")],
        ..Desc::default()
    });
    pump(&mut engine);
    (engine, written)
}

fn drag_select(engine: &mut Engine) -> Vec<EngineEvent> {
    let mut events = press(engine, MouseKind::Down, 1, 5);
    events.extend(press(engine, MouseKind::Move, 195, 30));
    events.extend(press(engine, MouseKind::Up, 195, 30));
    events
}

fn copy_key() -> crate::backend::Event {
    crate::backend::Event::Key(KeyEvent { mods: crate::input::Mods { sup: true, ..Default::default() }, ..KeyEvent::plain(Key::Char('c')) })
}

#[test]
fn with_copy_on_select_releasing_a_drag_copies_once_exactly_like_the_copy_key() {
    let (mut engine, written) = copy_engine();
    let by_key = {
        drag_select(&mut engine);
        copies(&send(&mut engine, copy_key()))
    };
    assert_eq!(by_key.len(), 1);
    written.lock().unwrap().clear();
    engine.set_copy_on_select(true);
    std::thread::sleep(Duration::from_millis(600));
    let events = drag_select(&mut engine);
    assert_eq!(copies(&events), by_key, "{events:?}");
    assert_eq!(written.lock().unwrap().as_slice(), ["hello there\ngeneral kenobi"]);
    assert!(copies(&pump(&mut engine)).is_empty());
}

#[test]
fn copy_on_select_skips_clicks_without_a_selection_and_keyboard_selection_and_can_be_turned_off() {
    let (mut engine, written) = copy_engine();
    engine.set_copy_on_select(true);
    let mut events = press(&mut engine, MouseKind::Down, 30, 5);
    events.extend(press(&mut engine, MouseKind::Up, 30, 5));
    let shift = |key| crate::backend::Event::Key(KeyEvent { mods: crate::input::Mods { shift: true, ..Default::default() }, ..KeyEvent::plain(key) });
    events.extend(send(&mut engine, shift(Key::Right)));
    events.extend(send(&mut engine, shift(Key::Right)));
    assert!(engine.comp.views[0].tree.doc_selection().is_some_and(|sel| !sel.is_collapsed()), "the keys selected text");
    assert!(copies(&events).is_empty(), "{events:?}");
    engine.set_copy_on_select(false);
    std::thread::sleep(Duration::from_millis(600));
    assert!(copies(&drag_select(&mut engine)).is_empty());
    assert!(engine.comp.views[0].tree.doc_selection().is_some_and(|sel| !sel.is_collapsed()), "the drag selected text");
    assert!(written.lock().unwrap().is_empty());
}

#[test]
fn copy_on_select_copies_a_double_clicked_word_and_a_triple_clicked_line_when_the_button_is_released() {
    let (mut engine, written) = copy_engine();
    engine.set_copy_on_select(true);
    let mut texts = Vec::new();
    for clicks in [2, 3] {
        let mut events = Vec::new();
        for _ in 0..clicks {
            events.extend(press(&mut engine, MouseKind::Down, 30, 25));
            events.extend(press(&mut engine, MouseKind::Up, 30, 25));
        }
        let copied = copies(&events);
        texts.push(copied.last().map(|c| c.1.clone()));
        assert_eq!(copied.len(), clicks - 1, "one copy per release that leaves a selection: {copied:?}");
        engine.comp.views[0].tree.doc_collapse();
        std::thread::sleep(Duration::from_millis(600));
    }
    assert_eq!(texts, [Some("general".to_string()), Some("general kenobi".to_string())]);
    assert_eq!(written.lock().unwrap().first().map(String::as_str), Some("general"));
}

#[test]
fn with_copy_on_select_releasing_a_drag_in_an_input_copies_its_selection() {
    let mut engine = engine();
    let input = add(&mut engine, None, Props { key: Some("field".into()), style: sized(180.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.splice_input(0, input, 0, 0, "copy this part");
    engine.set_copy_on_select(true);
    let mut events = press(&mut engine, MouseKind::Down, 1, 10);
    events.extend(press(&mut engine, MouseKind::Move, 179, 10));
    events.extend(press(&mut engine, MouseKind::Up, 179, 10));
    let copied = copies(&events);
    assert_eq!(copied.len(), 1, "{events:?}");
    assert_eq!(copied[0].1, "copy this part");
    let mut events = press(&mut engine, MouseKind::Down, 20, 10);
    events.extend(press(&mut engine, MouseKind::Up, 20, 10));
    assert!(copies(&events).is_empty(), "a click only places the caret: {events:?}");
}

#[test]
fn copying_from_an_input_reports_its_key_and_the_copied_bytes() {
    let mut engine = engine();
    let input = add(&mut engine, None, Props { key: Some("field".into()), style: sized(180.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.splice_input(0, input, 0, 0, "copy this part");
    engine.set_focus(0, Some(input));
    let input_state = engine.comp.views[0].tree.input_mut(input).unwrap();
    input_state.set_cursor(5, false);
    input_state.set_cursor(9, true);
    let events = send(&mut engine, crate::backend::Event::Key(KeyEvent { mods: crate::input::Mods { sup: true, ..Default::default() }, ..KeyEvent::plain(Key::Char('c')) }));
    let copied = copies(&events);
    assert_eq!(copied.len(), 1, "{events:?}");
    assert_eq!(copied[0].1, "this");
    assert_eq!(copied[0].2, [("field".to_string(), 5, 9)]);
    assert_eq!(copied[0].0.first(), Some(&input));
}

#[test]
fn a_copy_reports_the_text_as_the_clipboard_got_it_without_mark_placeholders() {
    let mut engine = engine();
    let input = add(&mut engine, None, Props { key: Some("field".into()), style: sized(180.0, 20.0), input: Some(InputProps::default()), ..Props::default() });
    pump(&mut engine);
    engine.splice_input(0, input, 0, 0, "ab");
    engine.insert_input_mark(0, input, 7, Some(1));
    engine.set_focus(0, Some(input));
    let state = engine.comp.views[0].tree.input_mut(input).unwrap();
    let len = state.text().len();
    state.set_cursor(0, false);
    state.set_cursor(len, true);
    let events = send(&mut engine, crate::backend::Event::Key(KeyEvent { mods: crate::input::Mods { sup: true, ..Default::default() }, ..KeyEvent::plain(Key::Char('c')) }));
    let copied = copies(&events);
    assert_eq!(copied.len(), 1, "{events:?}");
    assert_eq!(copied[0].1, "ab");
    assert_eq!(copied[0].2, [("field".to_string(), 0, len)]);
}

fn damage_after_a_surface_change(surface: u32, left: f32, top: f32, changed: Rect) -> (Vec<Rect>, (i64, i64)) {
    let (width, height) = (300, 400);
    let mut engine = engine();
    engine.comp.views[0].tree.reconcile(Desc {
        children: vec![Desc {
            surface: Some(surface),
            style: Style {
                position: Position::Absolute,
                inset: Inset::top_left(left, top),
                width: Dimension::Px(width as f32),
                height: Dimension::Px(height as f32),
                ..Style::default()
            },
            ..Desc::default()
        }],
        ..Desc::default()
    });
    let mut pixels = vec![255u8; (width * height * 4) as usize];
    let stride = width as usize * 4;
    engine.ingest_surface(surface, width, height, &pixels, stride, None, None).unwrap();
    pump(&mut engine);
    engine.comp.views[0].damage_parts.clear();
    for y in changed.y..changed.y + changed.h {
        let at = y as usize * stride + changed.x as usize * 4;
        pixels[at..at + changed.w as usize * 4].fill(9);
    }
    engine.ingest_surface(surface, width, height, &pixels, stride, Some(&[changed]), None).unwrap();
    let view = &engine.comp.views[0];
    let (abs, _) = view.tree.surface_rects(surface).next().unwrap();
    let drawn_at = (abs.x.round() as i64 + i64::from(changed.x), abs.y.round() as i64 + i64::from(changed.y));
    (view.damage_parts.clone(), drawn_at)
}

fn scroll_tree(y: f32) -> std::sync::Arc<crate::surfaces::ScrollTree> {
    let mut identity = [0.0f32; 16];
    identity[0] = 1.0;
    identity[5] = 1.0;
    identity[10] = 1.0;
    identity[15] = 1.0;
    let mut to_screen = identity;
    to_screen[13] = y;
    std::sync::Arc::new(crate::surfaces::ScrollTree {
        nodes: vec![crate::surfaces::ScrollNode {
            element_id: 9,
            id: 2,
            parent_id: 1,
            transform_id: 2,
            container_scroll_node_id: -1,
            container_origin: (0, 0),
            container_bounds: (100, 100),
            bounds: (100, 500),
            scroll_offset: (0.0, -y),
            user_scrollable_horizontal: false,
            user_scrollable_vertical: true,
            is_composited: true,
            scrolls_inner_viewport: false,
            scrolls_outer_viewport: true,
            to_screen,
            container_to_screen: identity,
        }],
        drawn_layers: Vec::new(),
    })
}

#[test]
fn a_queued_surface_change_forces_a_full_repaint_before_a_scroll() {
    let surface = 0x5c00_0011;
    let (width, height) = (100, 100);
    let mut engine = engine();
    engine.comp.views[0].tree.reconcile(Desc {
        children: vec![Desc {
            surface: Some(surface),
            style: Style {
                position: Position::Absolute,
                inset: Inset::top_left(0.0, 0.0),
                width: Dimension::Px(width as f32),
                height: Dimension::Px(height as f32),
                ..Style::default()
            },
            ..Desc::default()
        }],
        ..Desc::default()
    });
    let stride = width as usize * 4;
    let frame = |shade: u8| -> Vec<u8> { std::iter::repeat_n([shade, shade, shade, 255], (width * height) as usize).flatten().collect() };
    engine.ingest_surface(surface, width, height, &frame(10), stride, None, Some(scroll_tree(0.0))).unwrap();
    pump(&mut engine);
    engine.comp.views[0].damage_parts.clear();
    engine.comp.views[0].surface_shifts.clear();
    engine.ingest_surface(surface, width, height, &frame(20), stride, Some(&[Rect { x: 10, y: 40, w: 20, h: 10 }]), Some(scroll_tree(0.0))).unwrap();
    engine.ingest_surface(surface, width, height, &frame(30), stride, None, Some(scroll_tree(-10.0))).unwrap();
    let view = &engine.comp.views[0];
    assert!(view.surface_shifts.is_empty());
    assert!(view.damage_parts.iter().any(|r| r == &Rect { x: 0, y: 0, w: 100, h: 100 }) || view.tree.dirty(), "{:?}", view.damage_parts);
    crate::surfaces::remove(surface);
}

#[test]
fn scrolling_a_surface_shifts_its_view_rect_and_keeps_corner_bands_painted() {
    let surface = 0x5c00_0010;
    let (width, height) = (100, 100);
    let mut engine = engine();
    engine.comp.views[0].tree.reconcile(Desc {
        children: vec![Desc {
            surface: Some(surface),
            style: Style {
                position: Position::Absolute,
                inset: Inset::top_left(0.0, 0.0),
                width: Dimension::Px(width as f32),
                height: Dimension::Px(height as f32),
                corner_radius: [6.0, 6.0, 8.0, 8.0],
                ..Style::default()
            },
            ..Desc::default()
        }],
        ..Desc::default()
    });
    let rows = |offset: u8| -> Vec<u8> {
        (0..height)
            .flat_map(|y| std::iter::repeat_n([offset.wrapping_add(y as u8), 7, 9, 255], width as usize).flatten())
            .collect()
    };
    let old = rows(0);
    let next: Vec<u8> = (0..height)
        .flat_map(|y| {
            let shade = if y < height - 10 { y as u8 + 10 } else { 200 };
            std::iter::repeat_n([shade, 7, 9, 255], width as usize).flatten()
        })
        .collect();
    let stride = width as usize * 4;
    engine.ingest_surface(surface, width, height, &old, stride, None, Some(scroll_tree(0.0))).unwrap();
    pump(&mut engine);
    engine.comp.views[0].damage_parts.clear();
    engine.comp.views[0].surface_shifts.clear();
    engine.ingest_surface(surface, width, height, &next, stride, None, Some(scroll_tree(-10.0))).unwrap();
    let view = &engine.comp.views[0];
    assert_eq!(view.surface_shifts.len(), 1);
    assert_eq!(view.surface_shifts[0].1.dy, -10);
    assert_eq!(view.surface_shifts[0].1.rect, Rect { x: 0, y: 0, w: 100, h: 100 });
    assert!(view.damage_parts.iter().any(|r| r == &Rect { x: 0, y: 0, w: 100, h: 6 }), "{:?}", view.damage_parts);
    assert!(view.damage_parts.iter().any(|r| r == &Rect { x: 0, y: 92, w: 100, h: 8 }), "{:?}", view.damage_parts);
    let painted: u64 = view.damage_parts.iter().map(|r| r.area()).sum();
    assert!(painted < u64::from(width * height) / 2, "scrolling painted {painted}px of the surface: {:?}", view.damage_parts);
    crate::surfaces::remove(surface);
}

#[test]
fn a_change_in_a_surface_that_starts_above_the_screen_repaints_where_it_is_drawn() {
    let changed = Rect { x: 10, y: 150, w: 20, h: 30 };
    let (damage, _) = damage_after_a_surface_change(901, 0.0, -100.0, changed);
    assert_eq!(damage, vec![Rect { x: 10, y: 50, w: 20, h: 30 }]);
}

#[test]
fn a_change_in_a_surface_that_starts_left_of_the_screen_repaints_where_it_is_drawn() {
    let changed = Rect { x: 90, y: 20, w: 20, h: 30 };
    let (damage, _) = damage_after_a_surface_change(902, -60.0, 0.0, changed);
    assert_eq!(damage, vec![Rect { x: 30, y: 20, w: 20, h: 30 }]);
}

#[test]
fn a_change_partly_above_the_screen_repaints_only_the_part_that_shows() {
    let changed = Rect { x: 0, y: 80, w: 20, h: 50 };
    let (damage, _) = damage_after_a_surface_change(903, 0.0, -100.0, changed);
    assert_eq!(damage, vec![Rect { x: 0, y: 0, w: 20, h: 30 }]);
}

#[test]
fn a_change_scrolled_off_the_screen_repaints_nothing() {
    let changed = Rect { x: 0, y: 10, w: 20, h: 30 };
    let (damage, _) = damage_after_a_surface_change(904, 0.0, -100.0, changed);
    assert_eq!(damage, vec![]);
}

#[test]
fn a_change_in_a_surface_between_two_pixel_rows_repaints_every_row_it_is_drawn_on() {
    for top in [-100.6, -100.5, -100.4, 10.4, 10.5, 10.6] {
        let changed = Rect { x: 10, y: if top < 0.0 { 150 } else { 50 }, w: 20, h: 30 };
        let (damage, (x, y)) = damage_after_a_surface_change(905, 0.0, top, changed);
        let drawn = Rect { x: x as u32, y: y as u32, w: 20, h: 30 };
        assert!(damage.iter().any(|part| part.contains(drawn)), "top {top}: drawn at {drawn:?}, repainted {damage:?}");
    }
}

struct MovingBackend {
    scales: std::sync::Arc<std::sync::Mutex<Vec<f32>>>,
    asked: std::sync::Arc<std::sync::atomic::AtomicUsize>,
}

impl Backend for MovingBackend {
    fn start(&mut self) -> io::Result<HostInfo> {
        Ok(HostInfo { metrics: Metrics { window: (1000, 600), cell: (10, 19) }, colors: Default::default(), device: Default::default() })
    }

    fn waker(&mut self) -> io::Result<Waker> {
        StillBackend.waker()
    }

    fn poll(&mut self, _: Option<Duration>) -> io::Result<Option<crate::backend::Event>> {
        Ok(None)
    }

    fn present(&mut self, _: Frame<'_>) -> io::Result<usize> {
        Ok(0)
    }

    fn display_scales(&mut self) -> Vec<f32> {
        self.asked.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.scales.lock().unwrap().clone()
    }
}

fn moving(scales: &[f32]) -> (Engine, std::sync::Arc<std::sync::Mutex<Vec<f32>>>, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    let (scales, asked) = (std::sync::Arc::new(std::sync::Mutex::new(scales.to_vec())), std::sync::Arc::default());
    let face = |bytes: &'static [u8]| crate::face::FontFace::parse(bytes).unwrap();
    let fonts = crate::fonts::FontRegistry::new(face(include_bytes!("../../../../assets/fonts/JetBrainsMono-Regular.ttf")), face(include_bytes!("../../../../assets/fonts/InterVariable.ttf")));
    let backend = Box::new(MovingBackend { scales: scales.clone(), asked: std::sync::Arc::clone(&asked) });
    (Engine::new(EngineConfig { fonts, cell_metrics_font: 0, backend }).unwrap(), scales, asked)
}

#[test]
fn the_display_scale_is_asked_again_only_when_the_cells_change_size() {
    let (mut engine, scales, asked) = moving(&[2.0]);
    let asks = || asked.load(std::sync::atomic::Ordering::Relaxed);
    assert_eq!((engine.display_scale, asks()), (2.0, 1));

    engine.apply_metrics(Metrics { window: (1100, 600), cell: (10, 19) });
    assert_eq!(asks(), 1);

    *scales.lock().unwrap() = vec![1.0];
    engine.apply_metrics(Metrics { window: (1000, 600), cell: (10, 38) });
    assert_eq!((engine.display_scale, asks()), (1.0, 2));
    let reported = engine.pending.iter().rev().find_map(|event| match event {
        EngineEvent::Resize { display_scale, .. } => Some(*display_scale),
        _ => None,
    });
    assert_eq!(reported, Some(1.0));
}

#[test]
fn between_displays_that_differ_the_scale_follows_the_text_and_then_the_window() {
    let (mut engine, _, _) = moving(&[1.0, 2.0]);
    assert_eq!(engine.display_scale, 1.0);

    engine.apply_metrics(Metrics { window: (1000, 600), cell: (16, 30) });
    assert_eq!(engine.display_scale, 1.0, "a font zoom stays on its display");
    engine.apply_metrics(Metrics { window: (1000, 600), cell: (10, 19) });

    engine.apply_metrics(Metrics { window: (2000, 1200), cell: (20, 38) });
    assert_eq!(engine.display_scale, 2.0, "everything doubled, so the window moved");
    engine.apply_metrics(Metrics { window: (1000, 600), cell: (10, 19) });
    assert_eq!(engine.display_scale, 1.0);
}

#[test]
fn pressing_a_box_that_takes_the_pointer_still_clicks_outside_an_open_menu() {
    let mut engine = engine();
    let menu = add(&mut engine, None, Props { style: sized(100.0, 20.0), outside_click_events: true, pointer_events: true, ..Props::default() });
    add(&mut engine, None, Props { style: sized(100.0, 60.0), pointer_events: true, ..Props::default() });
    pump(&mut engine);
    let events = press(&mut engine, MouseKind::Down, 10, 50);
    let pressed = events.iter().position(|event| matches!(event, EngineEvent::Pointer { kind: MouseKind::Down, .. }));
    let outside = events.iter().position(|event| matches!(event, EngineEvent::ClickOutside { node, .. } if *node == menu));
    assert!(pressed.is_some() && pressed < outside, "{events:?}");
    press(&mut engine, MouseKind::Up, 10, 50);
    let inside = press(&mut engine, MouseKind::Down, 10, 10);
    assert!(!inside.iter().any(|event| matches!(event, EngineEvent::ClickOutside { .. })), "{inside:?}");
}
