use std::sync::Arc;
use std::time::Duration;

use pixel_cells::{ColorTier, TestBackend};
use pixel_core::fonts::FontRegistry;
use pixel_core::shader::{Program, ShaderProgram, ShaderProps, SpanShader};
use pixel_core::{Color, Desc, Engine, EngineConfig, EngineEvent, HostColors, Style, TextSpan};

const FG: Color = [220, 220, 220, 255];

fn fonts() -> FontRegistry {
    let face = |bytes: &[u8]| pixel_core::fontdue::Font::from_bytes(bytes, pixel_core::fontdue::FontSettings::default()).unwrap();
    FontRegistry::new(face(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")), face(include_bytes!("../../../assets/fonts/InterVariable.ttf")))
}

fn snapshot_of(shaders: Vec<SpanShader>) -> (String, Vec<EngineEvent>) {
    let host = HostColors { foreground: Some(FG), background: Some([20, 20, 20, 255]), palette: [None; 16] };
    let (backend, handle) = TestBackend::new((30, 2), (10, 20), ColorTier::TrueColor, host);
    let mut engine = Engine::new(EngineConfig { fonts: fonts(), cell_metrics_font: 0, backend: Box::new(backend) }).unwrap();
    engine.comp.views[0].tree.reconcile(Desc {
        children: vec![Desc {
            style: Style { color: Some(FG), ..Style::default() },
            text: Some("git add --all".into()),
            spans: vec![TextSpan { start: 0, end: 13, color: FG, ..TextSpan::default() }],
            shaders,
            ..Desc::default()
        }],
        ..Desc::default()
    });
    let mut events = Vec::new();
    let started = std::time::Instant::now();
    while started.elapsed() < Duration::from_millis(200) {
        events.extend(engine.pump(Some(Duration::from_millis(5))).unwrap());
    }
    (handle.snapshot(), events)
}

#[test]
fn cells_draw_shaded_text_plainly_and_still_report_the_end() {
    let program = ShaderProgram(Arc::new(Program::compile("pxs 1\ndur = 10\nblocks { pos = home + vec2(40, 9) tint = #ff0000 }\nemit 3 { pos = vec2(i * 30, 0) side = 20 }").unwrap()));
    let (plain, _) = snapshot_of(Vec::new());
    let (shaded, events) = snapshot_of(vec![SpanShader { start: 0, end: 13, shader: ShaderProps::new("x", program) }]);
    assert_eq!(shaded, plain);
    assert_eq!(plain, "git add --all\n\n");
    let ends = events.iter().filter(|e| matches!(e, EngineEvent::ShaderEnd { shader, .. } if shader == "x")).count();
    assert_eq!(ends, 1);
}
