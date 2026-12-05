use std::io;
use std::time::Duration;

use super::{Engine, EngineConfig, EngineEvent};
use crate::backend::{Backend, Frame, HostInfo, Metrics, Waker};
use crate::desc::Desc;
use crate::input::{Mouse, MouseButton, MouseKind};
use crate::scene::{Item, Op};
use crate::style::{Dimension, FlexDirection, Style};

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
    engine.hover.and_then(|(view, node)| engine.comp.views[view].tree.key_of(node).map(str::to_string))
}

fn paints_hover(item: &Item) -> bool {
    item.ops.iter().any(|op| matches!(op, Op::Rect { color: [255, 0, 0, 255], .. })) || item.children.iter().any(paints_hover)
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
