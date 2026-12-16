use std::time::Duration;

use pixel_cells::{ColorTier, TestBackend, TestHandle};
use pixel_core::backend::Event;
use pixel_core::fonts::FontRegistry;
use pixel_core::{Axis, Color, Desc, Dimension, Engine, EngineConfig, FlexDirection, HostColors, InputProps, Overflow, Style};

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
    let (backend, handle) = TestBackend::new((40, 10), CELL, ColorTier::TrueColor, host);
    let engine = Engine::new(EngineConfig { fonts, cell_metrics_font: 0, backend: Box::new(backend) }).unwrap();
    (engine, handle)
}

fn composer() -> Desc {
    Desc {
        style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
        children: vec![Desc {
            key: Some("field".into()),
            style: Style { flex_direction: FlexDirection::Column, max_height: Dimension::Px(60.0), overflow: Overflow::Scroll, ..Style::default() },
            children: vec![Desc {
                key: Some("input".into()),
                input: Some(InputProps { auto_focus: true, ..InputProps::default() }),
                ..Desc::default()
            }],
            ..Desc::default()
        }],
        ..Desc::default()
    }
}

#[test]
fn a_paste_that_overflows_the_field_jumps_to_the_caret_instead_of_gliding() {
    let (mut engine, handle) = engine();
    engine.comp.views[0].tree.reconcile(composer());
    for _ in 0..4 {
        engine.pump(Some(Duration::ZERO)).unwrap();
    }
    let lines: Vec<String> = (0..20).map(|i| format!("line {i}")).collect();
    handle.send(Event::Paste(lines.join("\n")));
    engine.pump(Some(Duration::ZERO)).unwrap();
    let tree = &engine.comp.views[0].tree;
    let state = tree.scroll_state(tree.find("field").unwrap(), Axis::Y).unwrap();
    assert!(state.target > 0.0, "the paste overflowed the field");
    assert_eq!(state.position, state.target, "the field shows the caret in the same frame as the paste");
}
