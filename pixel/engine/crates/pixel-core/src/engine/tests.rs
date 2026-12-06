use std::io;
use std::time::Duration;

use super::{Engine, EngineConfig, EngineEvent};
use crate::backend::{Backend, Frame, HostInfo, Metrics, Waker};
use crate::desc::Desc;
use crate::input::{Key, KeyEvent, Mouse, MouseButton, MouseKind};
use crate::scroll::Axis;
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

fn engine() -> Engine {
    let face = |bytes: &[u8]| fontdue::Font::from_bytes(bytes, fontdue::FontSettings::default()).unwrap();
    let fonts = crate::fonts::FontRegistry::new(
        face(include_bytes!("../../../../assets/fonts/JetBrainsMono-Regular.ttf")),
        face(include_bytes!("../../../../assets/fonts/InterVariable.ttf")),
    );
    Engine::new(EngineConfig { fonts, cell_metrics_font: 0, backend: Box::new(StillBackend) }).unwrap()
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

fn pump(engine: &mut Engine) -> Vec<EngineEvent> {
    let mut events = Vec::new();
    for _ in 0..3 {
        events.extend(engine.pump(Some(Duration::ZERO)).unwrap());
    }
    events
}

fn move_to(engine: &mut Engine, x: i32, y: i32) -> Vec<EngineEvent> {
    let mut out = Vec::new();
    let mouse = Mouse { kind: MouseKind::Move, button: MouseButton::None, mods: Default::default(), x, y };
    engine.handle_mouse(mouse, &mut out).unwrap();
    out.extend(pump(engine));
    out
}

fn hover_events(events: &[EngineEvent]) -> Vec<(&'static str, Option<String>)> {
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

fn add(engine: &mut Engine, parent: Option<NodeId>, props: Props) -> NodeId {
    let tree = &mut engine.comp.views[0].tree;
    let id = tree.create(props);
    let parent = parent.unwrap_or(tree.root());
    tree.append(parent, id);
    id
}

fn sized(width: f32, height: f32) -> Style {
    Style { width: Dimension::Px(width), height: Dimension::Px(height), flex_shrink: 0.0, ..Style::default() }
}

fn press(engine: &mut Engine, kind: MouseKind, x: i32, y: i32) -> Vec<EngineEvent> {
    let mut out = Vec::new();
    let mouse = Mouse { kind, button: MouseButton::Left, mods: Default::default(), x, y };
    engine.handle_mouse(mouse, &mut out).unwrap();
    out.extend(pump(engine));
    out
}

fn send(engine: &mut Engine, event: crate::backend::Event) -> Vec<EngineEvent> {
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

fn token_of(events: &[EngineEvent]) -> Option<u64> {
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
    let face = |bytes: &[u8]| fontdue::Font::from_bytes(bytes, fontdue::FontSettings::default()).unwrap();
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
    let face = |bytes: &[u8]| fontdue::Font::from_bytes(bytes, fontdue::FontSettings::default()).unwrap();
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
