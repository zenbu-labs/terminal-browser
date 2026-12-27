use std::io;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pixel_core::backend::{Frame, HostInfo, Metrics};
use pixel_core::fonts::FontRegistry;
use pixel_core::shader::{Program, ShaderProgram, ShaderProps, ShaderValue, SpanShader};
use pixel_core::surfaces::Rect;
use pixel_core::{Backend, Color, Desc, Dimension, Engine, EngineConfig, EngineEvent, Event, HostColors, Overflow, Paint, Style, TextSpan, Waker};
use pixel_raster::{Raster, RasterOptions};

const WINDOW: (u32, u32) = (300, 100);
const WHITE: Color = [255, 255, 255, 255];
const RED: Color = [255, 0, 0, 255];

struct Shown {
    pixels: Vec<u8>,
    changed: Vec<Rect>,
}

#[derive(Default)]
struct Log {
    frames: Vec<Shown>,
    endless_waits: usize,
    render_times: Vec<Duration>,
}

struct Screen {
    raster: Raster,
    log: Arc<Mutex<Log>>,
    window: (u32, u32),
    resize: Arc<Mutex<Option<(u32, u32)>>>,
}

impl Backend for Screen {
    fn start(&mut self) -> io::Result<HostInfo> {
        Ok(HostInfo { metrics: Metrics { window: self.window, cell: (8, 16) }, colors: HostColors::default(), device: pixel_core::Device::default() })
    }
    fn poll_metrics(&mut self) -> io::Result<Option<Metrics>> {
        Ok(self.resize.lock().unwrap().take().map(|window| Metrics { window, cell: (8, 16) }))
    }
    fn waker(&mut self) -> io::Result<Waker> {
        Ok(Waker::new(|| {}))
    }
    fn poll(&mut self, timeout: Option<Duration>) -> io::Result<Option<Event>> {
        if timeout.is_none() {
            self.log.lock().unwrap().endless_waits += 1;
        }
        Ok(None)
    }
    fn present(&mut self, frame: Frame<'_>) -> io::Result<usize> {
        let started = Instant::now();
        let shown = self.raster.render(&frame, RasterOptions::default());
        let took = started.elapsed();
        let mut log = self.log.lock().unwrap();
        log.render_times.push(took);
        log.frames.push(Shown { pixels: shown.canvas.pixels.clone(), changed: shown.changed.to_vec() });
        Ok(1)
    }
}

fn fonts() -> FontRegistry {
    let face = |bytes: &[u8]| pixel_core::fontdue::Font::from_bytes(bytes, pixel_core::fontdue::FontSettings::default()).unwrap();
    FontRegistry::new(face(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")), face(include_bytes!("../../../assets/fonts/InterVariable.ttf")))
}

fn engine() -> (Engine, Arc<Mutex<Log>>) {
    let (engine, log, _) = engine_sized(WINDOW);
    (engine, log)
}

type Resize = Arc<Mutex<Option<(u32, u32)>>>;

fn engine_sized(window: (u32, u32)) -> (Engine, Arc<Mutex<Log>>, Resize) {
    let log = Arc::new(Mutex::new(Log::default()));
    let resize = Arc::new(Mutex::new(None));
    let screen = Screen { raster: Raster::new(), log: log.clone(), window, resize: resize.clone() };
    let mut engine = Engine::new(EngineConfig { fonts: fonts(), cell_metrics_font: 0, backend: Box::new(screen) }).unwrap();
    engine.set_clear_color(0, [10, 10, 30, 255]);
    (engine, log, resize)
}

fn program(source: &str) -> ShaderProgram {
    ShaderProgram(Arc::new(Program::compile(source).unwrap_or_else(|e| panic!("{e}"))))
}

fn settle(engine: &mut Engine) -> Vec<EngineEvent> {
    let mut events = Vec::new();
    for _ in 0..6 {
        events.extend(engine.pump(Some(Duration::ZERO)).unwrap());
    }
    events
}

fn last(log: &Arc<Mutex<Log>>) -> Vec<u8> {
    log.lock().unwrap().frames.last().expect("a frame was presented").pixels.clone()
}

fn show(desc: Desc) -> Vec<u8> {
    let (mut engine, log) = engine();
    engine.comp.views[0].tree.reconcile(desc);
    settle(&mut engine);
    last(&log)
}

fn root(children: Vec<Desc>) -> Desc {
    Desc { style: Style { width: Dimension::Px(WINDOW.0 as f32), height: Dimension::Px(WINDOW.1 as f32), ..Style::default() }, children, ..Desc::default() }
}

fn line(text: &str, width: f32, spans: Vec<TextSpan>, shaders: Vec<SpanShader>) -> Desc {
    Desc {
        style: Style { width: Dimension::Px(width), color: Some(WHITE), ..Style::default() },
        text: Some(text.into()),
        spans,
        shaders,
        ..Desc::default()
    }
}

fn span(start: usize, end: usize, color: Color) -> TextSpan {
    TextSpan { start, end, color, ..TextSpan::default() }
}

fn shaded(start: usize, end: usize, shader: ShaderProps) -> SpanShader {
    SpanShader { start, end, shader }
}

fn at(pixels: &[u8], x: u32, y: u32) -> [u8; 4] {
    let i = ((y * WINDOW.0 + x) * 4) as usize;
    pixels[i..i + 4].try_into().unwrap()
}

fn differing(a: &[u8], b: &[u8]) -> usize {
    a.chunks_exact(4).zip(b.chunks_exact(4)).filter(|(x, y)| x != y).count()
}

const TEXT: &str = "git add --all and then the rest of the words";

#[test]
fn a_recolour_matches_drawing_the_span_in_that_colour_even_when_it_wraps() {
    let recolour = program("pxs 1\nblocks { tint = #ff0000 }");
    for width in [300.0, 120.0, 70.0] {
        let plain = show(root(vec![line(TEXT, width, vec![span(4, 30, RED)], vec![])]));
        let shaded_line = line(TEXT, width, vec![span(4, 30, WHITE)], vec![shaded(4, 30, ShaderProps::new("recolour", recolour.clone()).at(0.0))]);
        let shader = show(root(vec![shaded_line]));
        assert_eq!(differing(&plain, &shader), 0, "width {width}");
    }
}

#[test]
fn a_recolour_follows_text_scrolled_inside_its_box() {
    let recolour = program("pxs 1\nblocks { tint = #ff0000 }");
    let scroller = |inner: Desc| Desc {
        style: Style { width: Dimension::Px(200.0), height: Dimension::Px(30.0), overflow: Overflow::Scroll, ..Style::default() },
        children: vec![Desc { style: Style { height: Dimension::Px(25.0), ..Style::default() }, ..Desc::default() }, inner],
        key: Some("scroller".into()),
        ..Desc::default()
    };
    let shot = |inner: Desc| {
        let (mut engine, log) = engine();
        engine.comp.views[0].tree.reconcile(root(vec![scroller(inner)]));
        settle(&mut engine);
        let id = engine.comp.views[0].tree.find("scroller").unwrap();
        engine.scroll_to(0, id, pixel_core::Axis::Y, 20.0, false, false);
        settle(&mut engine);
        last(&log)
    };
    let plain = shot(line(TEXT, 200.0, vec![span(0, 13, RED)], vec![]));
    let shader = shot(line(TEXT, 200.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, ShaderProps::new("r", recolour).at(0.0))]));
    assert_eq!(differing(&plain, &shader), 0);
}

#[test]
fn a_box_shader_moves_the_whole_subtree() {
    let shift = program("pxs 1\nblocks { pos = home + vec2(5, 0) }");
    let card = |left: f32, shader: Option<ShaderProps>| Desc {
        style: Style { width: Dimension::Px(120.0), height: Dimension::Px(40.0), background: Some(Paint::Solid([40, 160, 90, 255])), margin: pixel_core::Edges { left, ..Default::default() }, ..Style::default() },
        children: vec![line("inside", 100.0, vec![], vec![])],
        shader,
        ..Desc::default()
    };
    let moved = show(root(vec![card(5.0, None)]));
    let shader = show(root(vec![card(0.0, Some(ShaderProps::new("shift", shift).at(0.0)))]));
    assert_eq!(differing(&moved, &shader), 0);
}

#[test]
fn output_outside_the_clipping_box_is_not_drawn_and_layout_does_not_move() {
    let splash = program("pxs 1\nemit 1 { pos = vec2(-60, -30) side = 200 }");
    let clipping = |shaders: Vec<SpanShader>| Desc {
        style: Style { width: Dimension::Px(100.0), height: Dimension::Px(40.0), overflow: Overflow::Hidden, margin: pixel_core::Edges { left: 50.0, top: 30.0, ..Default::default() }, ..Style::default() },
        children: vec![line("word", 100.0, vec![span(0, 4, WHITE)], shaders)],
        ..Desc::default()
    };
    let plain = show(root(vec![clipping(vec![])]));
    let shader = show(root(vec![clipping(vec![shaded(0, 4, ShaderProps::new("splash", splash).at(0.0))])]));
    for y in 0..WINDOW.1 {
        for x in 0..WINDOW.0 {
            let inside = (50..150).contains(&x) && (30..70).contains(&y);
            if inside {
                assert_eq!(at(&shader, x, y), [255, 255, 255, 255], "({x}, {y}) inside the clip is covered");
            } else {
                assert_eq!(at(&shader, x, y), at(&plain, x, y), "({x}, {y}) outside the clip is untouched");
            }
        }
    }
}

#[test]
fn at_its_end_time_the_text_is_exactly_the_plain_text() {
    let burst = program(include_str!("../../pixel-shader/tests/programs/bomb.pxs"));
    let dur = 760.0 / 2.0;
    let plain = show(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![])]));
    let props = |t: f32| ShaderProps::new("burst", burst.clone()).param("old", ShaderValue::Num(3.0)).at(t);
    let early = show(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, props(40.0))])]));
    assert!(differing(&plain, &early) > 50, "mid-burst frames differ from the plain text");
    let ended = show(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, props(dur))])]));
    assert_eq!(differing(&plain, &ended), 0);
}

#[test]
fn fixed_time_frames_are_deterministic_and_pinned() {
    let burst = program(include_str!("../../pixel-shader/tests/programs/xmas.pxs"));
    let frame = |t: f32| {
        let props = ShaderProps::new("burst", burst.clone()).param("old", ShaderValue::Num(3.0)).at(t);
        show(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, props)])]))
    };
    let mut hash = 0xcbf29ce484222325u64;
    for t in [0.0, 30.0, 90.0, 200.0, 400.0] {
        let a = frame(t);
        assert!(a == frame(t), "t = {t} renders the same twice");
        for byte in a {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    assert_eq!(format!("{hash:016x}"), PINNED_FRAMES);
}

const PINNED_FRAMES: &str = "7d96dce0361dc428";

#[test]
fn a_running_shader_ends_once_then_frames_stop() {
    let timed = program("pxs 1\ndur = 40\nblocks { tint = #ff0000 }");
    let (mut engine, log) = engine();
    let desc = root(vec![Desc { key: Some("words".into()), ..line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, ShaderProps::new("timed", timed))]) }]);
    engine.comp.views[0].tree.reconcile(desc);
    let started = Instant::now();
    let mut ends = Vec::new();
    while started.elapsed() < Duration::from_millis(400) {
        for event in engine.pump(Some(Duration::from_millis(5))).unwrap() {
            if let EngineEvent::ShaderEnd { shader, key, .. } = event {
                ends.push((shader, key));
            }
        }
    }
    assert_eq!(ends, vec![("timed".to_string(), Some("words".to_string()))]);
    assert!(engine.idle(), "nothing left to draw");
    let frames = log.lock().unwrap().frames.len();
    for _ in 0..20 {
        engine.pump(Some(Duration::from_millis(2))).unwrap();
    }
    assert_eq!(log.lock().unwrap().frames.len(), frames, "no frames after the end");
    assert!(frames > 3, "the shader animated over several frames, got {frames}");
}

#[test]
fn a_shader_at_a_fixed_time_draws_once_and_the_engine_stays_idle() {
    let recolour = program("pxs 1\nblocks { tint = #ff0000 }");
    let (mut engine, log) = engine();
    engine.comp.views[0].tree.reconcile(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, ShaderProps::new("r", recolour).at(10.0))])]));
    settle(&mut engine);
    let frames = log.lock().unwrap().frames.len();
    for _ in 0..20 {
        engine.pump(Some(Duration::from_millis(1))).unwrap();
    }
    assert!(engine.idle());
    assert_eq!(log.lock().unwrap().frames.len(), frames);
}

#[test]
fn animation_frames_repaint_only_where_the_effect_was_or_is() {
    let wander = program("pxs 1\nblocks { pos = home + vec2(round(t / 20), 0) }");
    let (mut engine, log) = engine();
    let below = Desc { style: Style { width: Dimension::Px(300.0), height: Dimension::Px(50.0), background: Some(Paint::Solid([90, 20, 20, 255])), ..Style::default() }, ..Desc::default() };
    engine.comp.views[0].tree.reconcile(Desc {
        style: Style { width: Dimension::Px(300.0), height: Dimension::Px(100.0), flex_direction: pixel_core::FlexDirection::Column, ..Style::default() },
        children: vec![line("move", 300.0, vec![span(0, 4, WHITE)], vec![shaded(0, 4, ShaderProps::new("w", wander))]), below],
        ..Desc::default()
    });
    settle(&mut engine);
    let started = Instant::now();
    while started.elapsed() < Duration::from_millis(150) {
        engine.pump(Some(Duration::from_millis(5))).unwrap();
    }
    let log = log.lock().unwrap();
    let animated: Vec<&Shown> = log.frames.iter().skip(2).collect();
    assert!(animated.len() > 3, "frames kept coming while it ran");
    for frame in animated {
        for rect in &frame.changed {
            assert!(rect.y + rect.h <= 40 && rect.x + rect.w <= 120, "changed {rect:?} is beyond the moving word");
        }
    }
}

#[test]
fn unclipped_output_escapes_the_clipping_box_but_not_the_window() {
    let splash = program("pxs 1\nemit 1 { pos = vec2(-60, -30) side = 200 }");
    let clipping = Desc {
        style: Style { width: Dimension::Px(100.0), height: Dimension::Px(40.0), overflow: Overflow::Hidden, margin: pixel_core::Edges { left: 50.0, top: 30.0, ..Default::default() }, ..Style::default() },
        children: vec![line("word", 100.0, vec![span(0, 4, WHITE)], vec![shaded(0, 4, ShaderProps::new("splash", splash).unclipped().at(0.0))])],
        ..Desc::default()
    };
    let shader = show(root(vec![clipping]));
    for (x, y) in [(10, 20), (60, 35), (200, 90), (0, 0)] {
        let inside = (-10..190).contains(&(x as i32)) && (0..200).contains(&(y as i32));
        assert_eq!(at(&shader, x, y) == [255, 255, 255, 255], inside, "({x}, {y})");
    }
}

fn ends_of(events: &[EngineEvent]) -> Vec<String> {
    events.iter().filter_map(|e| match e {
        EngineEvent::ShaderEnd { shader, .. } => Some(shader.clone()),
        _ => None,
    }).collect()
}

fn pump_until_end(engine: &mut Engine, wait: Option<Duration>) -> Vec<String> {
    let started = Instant::now();
    let mut ends = Vec::new();
    while started.elapsed() < Duration::from_millis(500) && ends.is_empty() {
        ends.extend(ends_of(&engine.pump(wait).unwrap()));
    }
    ends
}

#[test]
fn a_shader_set_on_an_idle_app_runs_to_its_end_without_any_other_wake_up() {
    let timed = program("pxs 1\ndur = 60\nblocks { tint = #ff0000 }");
    let (mut engine, log) = engine();
    engine.comp.views[0].tree.reconcile(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![])]));
    settle(&mut engine);
    log.lock().unwrap().endless_waits = 0;
    engine.comp.views[0].tree.reconcile(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, ShaderProps::new("late", timed))])]));
    let ends = pump_until_end(&mut engine, None);
    assert_eq!(ends, vec!["late".to_string()]);
    assert_eq!(log.lock().unwrap().endless_waits, 0, "the engine waited for input while the shader still had frames to draw");
}

fn moving_card(left: f32, shader: Option<ShaderProps>) -> Desc {
    Desc {
        style: Style { width: Dimension::Px(100.0), height: Dimension::Px(30.0), background: Some(Paint::Solid([40, 160, 90, 255])), margin: pixel_core::Edges { left, ..Default::default() }, ..Style::default() },
        children: vec![line("card", 90.0, vec![], vec![])],
        shader,
        ..Desc::default()
    }
}

#[test]
fn attaching_scrubbing_and_removing_a_box_shader_repaints_the_box() {
    let slide = program("pxs 1\nblocks { pos = home + vec2(round(t / 10), 0) }");
    let (mut engine, log) = engine();
    let mut shown = |desc: Desc| {
        engine.comp.views[0].tree.reconcile(root(vec![desc]));
        settle(&mut engine);
        last(&log)
    };
    let plain = shown(moving_card(0.0, None));
    let at = |t: f32| Some(ShaderProps::new("slide", slide.clone()).at(t));
    assert_eq!(differing(&shown(moving_card(0.0, at(0.0))), &plain), 0);
    assert_eq!(differing(&shown(moving_card(0.0, at(100.0))), &show(root(vec![moving_card(10.0, None)]))), 0, "scrubbed forward");
    assert_eq!(differing(&shown(moving_card(0.0, at(250.0))), &show(root(vec![moving_card(25.0, None)]))), 0, "scrubbed further");
    assert_eq!(differing(&shown(moving_card(0.0, None)), &plain), 0, "removed");
}

#[test]
fn a_fixed_time_shader_can_be_scrubbed_back_after_its_end_and_reports_the_end_once() {
    let timed = program("pxs 1\ndur = 100\nblocks { tint = #ff0000 }");
    let (mut engine, log) = engine();
    let mut shown = |t: Option<f32>| {
        let shaders = t.map(|t| shaded(0, 13, ShaderProps::new("scrub", timed.clone()).at(t))).into_iter().collect();
        engine.comp.views[0].tree.reconcile(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], shaders)]));
        let events = settle(&mut engine);
        (last(&log), ends_of(&events))
    };
    let (plain, _) = shown(None);
    let (ended, ends) = shown(Some(100.0));
    assert_eq!((differing(&ended, &plain), ends), (0, vec!["scrub".to_string()]));
    let (back, ends) = shown(Some(10.0));
    assert!(differing(&back, &plain) > 50, "scrubbing back shows the effect again");
    assert!(ends.is_empty());
    let (again, ends) = shown(Some(150.0));
    assert_eq!((differing(&again, &plain), ends), (0, vec![]), "the end is reported once");
}

#[test]
fn replacing_a_shader_under_the_same_id_uses_the_new_program_s_stages() {
    let hide = program("pxs 1\nblocks { alpha = 0 }");
    let sparkle = program("pxs 1\nemit 1 { alpha = 0 }");
    let (mut engine, log) = engine();
    let mut shown = |p: &ShaderProgram| {
        engine.comp.views[0].tree.reconcile(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, ShaderProps::new("same", p.clone()).at(0.0))])]));
        settle(&mut engine);
        last(&log)
    };
    let plain = show(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![])]));
    assert!(differing(&shown(&hide), &plain) > 50);
    assert_eq!(differing(&shown(&sparkle), &plain), 0, "an emit-only program draws the text itself");
}

#[test]
fn a_shader_on_part_of_a_longer_style_span_takes_only_its_own_text() {
    let hide = program("pxs 1\nblocks { alpha = 0 }");
    let spans = vec![span(0, 11, WHITE), span(0, 5, WHITE)];
    let hidden = show(root(vec![line("hello world", 300.0, spans, vec![shaded(0, 5, ShaderProps::new("h", hide).at(0.0))])]));
    let rest = show(root(vec![line("      world", 300.0, vec![span(6, 11, WHITE)], vec![])]));
    assert_eq!(differing(&hidden, &rest), 0);
}

#[test]
fn a_box_shader_brings_in_the_part_of_its_box_outside_the_window() {
    let slide = program("pxs 1\nblocks { pos = home + vec2(20, 0) }");
    let outside = show(root(vec![moving_card(-20.0, Some(ShaderProps::new("in", slide).at(0.0)))]));
    let inside = show(root(vec![moving_card(0.0, None)]));
    assert_eq!(differing(&outside, &inside), 0);
}

#[test]
fn shortening_the_text_under_a_running_shader_still_reports_its_end() {
    let timed = program("pxs 1\ndur = 60\nblocks { tint = #ff0000 }");
    for shorter in ["git", ""] {
        let (mut engine, _log) = engine();
        let words = |text: &str| root(vec![line(text, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, ShaderProps::new("cut", timed.clone()))])]);
        engine.comp.views[0].tree.reconcile(words(TEXT));
        settle(&mut engine);
        engine.comp.views[0].tree.reconcile(words(shorter));
        assert_eq!(pump_until_end(&mut engine, Some(Duration::from_millis(5))), vec!["cut".to_string()], "shortened to {shorter:?}");
    }
}

#[test]
fn widening_the_window_shows_the_part_of_a_box_shader_that_was_beyond_it() {
    let tint = program("pxs 1\nblocks { tint = #ff0000 }");
    let wide = || Desc {
        style: Style { width: Dimension::Px(300.0), height: Dimension::Px(30.0), flex_shrink: 0.0, background: Some(Paint::Solid([40, 160, 90, 255])), ..Style::default() },
        shader: Some(ShaderProps::new("tint", tint.clone()).at(0.0)),
        ..Desc::default()
    };
    let (mut engine, log, resize) = engine_sized((100, 50));
    engine.comp.views[0].tree.reconcile(Desc { children: vec![wide()], ..Desc::default() });
    settle(&mut engine);
    *resize.lock().unwrap() = Some((260, 50));
    settle(&mut engine);
    let grown = last(&log);
    let (mut fresh, fresh_log, _) = engine_sized((260, 50));
    fresh.comp.views[0].tree.reconcile(Desc { children: vec![wide()], ..Desc::default() });
    settle(&mut fresh);
    let started = last(&fresh_log);
    assert_eq!(grown.len(), started.len());
    assert!(grown == started, "the widened window draws the box like a window that started wide");
}

#[test]
fn an_emptied_text_with_an_endless_shader_lets_the_engine_rest() {
    let endless = program("pxs 1\nblocks { tint = #ff0000 }");
    let (mut engine, log) = engine();
    engine.comp.views[0].tree.reconcile(root(vec![line("", 300.0, vec![span(0, 4, WHITE)], vec![shaded(0, 4, ShaderProps::new("e", endless))])]));
    settle(&mut engine);
    log.lock().unwrap().endless_waits = 0;
    for _ in 0..5 {
        engine.pump(None).unwrap();
    }
    assert!(log.lock().unwrap().endless_waits > 0, "the engine kept waking up for a shader with nothing to draw");
}

const BLUE: Color = [0, 0, 255, 255];
const GREEN: [u8; 4] = [0, 255, 0, 255];

fn backed(start: usize, end: usize) -> TextSpan {
    TextSpan { start, end, color: WHITE, background: Some(BLUE), ..TextSpan::default() }
}

fn painted_area(pixels: &[u8], color: [u8; 4]) -> Option<(u32, u32, u32, u32)> {
    let mut area: Option<(u32, u32, u32, u32)> = None;
    for y in 0..WINDOW.1 {
        for x in 0..WINDOW.0 {
            if at(pixels, x, y) == color {
                area = Some(area.map_or((x, y, x, y), |(x0, y0, x1, y1)| (x0.min(x), y0.min(y), x1.max(x), y1.max(y))));
            }
        }
    }
    area
}

#[test]
fn a_cells_source_includes_the_background_and_output_stays_inside_the_cells() {
    let green = program("pxs 1\nblocks { tint = #00ff00 }");
    let plain = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![])]));
    let (x0, y0, x1, y1) = painted_area(&plain, BLUE).expect("the span has a background");
    let cells = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("g", green.clone()).reading_cells().at(0.0))])]));
    let ink = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("g", green).at(0.0))])]));
    let mut background = 0;
    for y in 0..WINDOW.1 {
        for x in 0..WINDOW.0 {
            if at(&plain, x, y) == BLUE {
                background += 1;
                assert_eq!(at(&cells, x, y), GREEN, "({x}, {y}) background in the cells is part of the source");
                assert_eq!(at(&ink, x, y), BLUE, "({x}, {y}) an ink source leaves the background alone");
            }
            let near = (x0.saturating_sub(1)..=x1 + 1).contains(&x) && (y0.saturating_sub(1)..=y1 + 1).contains(&y);
            if !near {
                assert_eq!(at(&cells, x, y), at(&plain, x, y), "({x}, {y}) outside the cells is untouched");
            }
        }
    }
    assert!(background > 100);
}

#[test]
fn a_cells_source_drops_output_moved_outside_the_cells() {
    let drop = program("pxs 1\nblocks { pos = home + vec2(0, 40) solid = 1 tint = #00ff00 }");
    let plain = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![])]));
    let moved = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("d", drop).reading_cells().at(0.0))])]));
    assert_eq!(painted_area(&moved, GREEN), None);
    let (x0, y0, x1, y1) = painted_area(&plain, BLUE).unwrap();
    for y in 0..WINDOW.1 {
        for x in 0..WINDOW.0 {
            let near = (x0.saturating_sub(1)..=x1 + 1).contains(&x) && (y0.saturating_sub(1)..=y1 + 1).contains(&y);
            if !near {
                assert_eq!(at(&moved, x, y), at(&plain, x, y), "({x}, {y})");
            }
        }
    }
}

#[test]
fn sampling_the_cells_source_gathers_from_other_pixels() {
    let plain = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![])]));
    let copy = program("pxs 1\nblocks { tint = sample(home) }");
    let same = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("s", copy).reading_cells().at(0.0))])]));
    assert_eq!(differing(&plain, &same), 0);
    let shift = program("pxs 1\nblocks { tint = sample(home + vec2(9, 0)) }");
    let shifted = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("s", shift).reading_cells().at(0.0))])]));
    let (x0, y0, x1, y1) = painted_area(&plain, BLUE).unwrap();
    let mut moved = 0;
    for y in y0 + 1..y1 {
        for x in x0 + 1..x1 - 10 {
            assert_eq!(at(&shifted, x, y), at(&plain, x + 9, y), "({x}, {y}) shows the pixel 9 to its right");
            moved += usize::from(at(&plain, x, y) != at(&plain, x + 9, y));
        }
    }
    assert!(moved > 20);
}

#[test]
fn sampling_outside_the_source_reads_transparent() {
    let outside = program("pxs 1\nblocks { let c = sample(vec2(-1, 0)) let d = sample(size) let e = sample(vec2(0 / 0, 0)) tint = #00ff00 alpha = if c.a + d.a + e.a == 0 { 1 } else { 0 } }");
    let shaded_line = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("o", outside).reading_cells().at(0.0))])]));
    assert!(painted_area(&shaded_line, GREEN).is_some());
}

const GLINT_AND_POP: &str = "pxs 1
param highlight = #2d4f8a
let p = mod(t, 930) / 930
let wide = max(1, round(font * 7 / 16))
let front = p * (size.x + size.y * 0.8 + wide * 6) - wide * 3
let k = 1 + 0.06 * sin(p * pi)
let c = size / 2
blocks {
  let s = sample(c + (home - c) / k)
  let d = front - (home.x + home.y * 0.8)
  let on = d >= 0 && d < wide * 3 && abs(s.r - highlight.r) + abs(s.g - highlight.g) + abs(s.b - highlight.b) < 0.05
  let stripe = if d < wide { #4f8cff } else { if d < wide * 2 { #3ddc84 } else { #ff5a5a } }
  tint = if on { stripe } else { s }
}";

// The engine thread runs at interactive priority, which keeps it on the fast cores.
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
fn like_the_engine_thread() {
    const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;
    unsafe extern "C" {
        fn pthread_set_qos_class_self_np(class: u32, relative_priority: i32) -> i32;
    }
    unsafe { pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0) };
}

#[cfg(not(target_os = "macos"))]
fn like_the_engine_thread() {}

// A copy glint with a scale pop over a three-line, 170-character selection, the effect pixelcode plays on copy. The
// budget leaves about three times the median measured on an M4 so slower CI machines pass too.
#[test]
fn a_glint_and_pop_over_a_three_line_selection_fits_the_frame_budget() {
    like_the_engine_thread();
    let window = (900, 200);
    let (mut engine, log, _) = engine_sized(window);
    let text = "the quick brown fox jumps over the lazy dog and then keeps running across the field until it reaches the river bank where it stops to rest for a while in the shade";
    assert!(text.len() >= 160);
    let highlight = TextSpan { start: 0, end: text.len(), color: WHITE, background: Some([45, 79, 138, 255]), ..TextSpan::default() };
    let shader = ShaderProps::new("copy", program(GLINT_AND_POP)).reading_cells();
    let desc = Desc {
        style: Style { width: Dimension::Px(window.0 as f32), height: Dimension::Px(window.1 as f32), ..Style::default() },
        children: vec![line(text, 560.0, vec![highlight], vec![shaded(0, text.len(), shader)])],
        ..Desc::default()
    };
    engine.comp.views[0].tree.reconcile(desc);
    settle(&mut engine);
    log.lock().unwrap().render_times.clear();
    let started = Instant::now();
    while started.elapsed() < Duration::from_millis(600) {
        engine.pump(Some(Duration::ZERO)).unwrap();
    }
    let mut times = std::mem::take(&mut log.lock().unwrap().render_times);
    assert!(times.len() > 20, "frames kept coming while the effect ran");
    times.sort();
    let (quick, median, worst) = (times[times.len() / 4], times[times.len() / 2], times[times.len() * 9 / 10]);
    let budget = Duration::from_millis(4);
    eprintln!("glint and pop: 25th percentile {quick:?}, median {median:?}, 90th percentile {worst:?} per frame over {} frames (budget {budget:?})", times.len());
    // Other tests share the machine, so the frames they slow down are left out of the check.
    if !cfg!(debug_assertions) {
        assert!(quick < budget, "25th percentile frame {quick:?}, budget {budget:?}");
    }
}

// A range across two blocks of a rendered Markdown is one span shader on the end of the first text and one on the
// start of the second, under the same id.
#[test]
fn one_shader_over_a_range_that_crosses_two_texts_covers_both_parts_and_nothing_else() {
    let green = program("pxs 1\nblocks { tint = #00ff00 }");
    let use_on = |start: usize, end: usize| shaded(start, end, ShaderProps::new("copy", green.clone()).reading_cells().at(0.0));
    let blocks = |first: Vec<SpanShader>, second: Vec<SpanShader>| {
        let mut column = root(vec![line("first block text", 300.0, vec![backed(0, 16)], first), line("second block", 300.0, vec![backed(0, 12)], second)]);
        column.style.flex_direction = pixel_core::FlexDirection::Column;
        column
    };
    let plain = show(blocks(vec![], vec![]));
    let shaded_blocks = show(blocks(vec![use_on(6, 16)], vec![use_on(0, 6)]));
    let rows_of = |pixels: &[u8]| (0..WINDOW.1).filter(|&y| (0..WINDOW.0).any(|x| at(pixels, x, y) == GREEN)).collect::<Vec<_>>();
    let rows = rows_of(&shaded_blocks);
    let (top, bottom) = (*rows.first().unwrap(), *rows.last().unwrap());
    let (_, plain_top, _, plain_bottom) = painted_area(&plain, BLUE).unwrap();
    assert!(top <= plain_top + 1 && bottom + 1 >= plain_bottom, "both texts are covered: rows {top}..{bottom}");
    let first_row = top;
    let last_row = bottom;
    let green_left = (0..WINDOW.0).find(|&x| at(&shaded_blocks, x, first_row + 2) == GREEN).unwrap();
    let green_right = (0..WINDOW.0).rev().find(|&x| at(&shaded_blocks, x, last_row - 2) == GREEN).unwrap();
    assert!(green_left > 20, "the first text's start stays plain");
    assert!(at(&shaded_blocks, green_right + 3, last_row - 2) == at(&plain, green_right + 3, last_row - 2), "the second text's end stays plain");
    for y in 0..WINDOW.1 {
        for x in 0..WINDOW.0 {
            if at(&shaded_blocks, x, y) != GREEN {
                let near_edge = (0..=2).any(|d| [x.saturating_sub(d), (x + d).min(WINDOW.0 - 1)].iter().any(|&nx| at(&shaded_blocks, nx, y) == GREEN));
                if !near_edge {
                    assert_eq!(at(&shaded_blocks, x, y), at(&plain, x, y), "({x}, {y})");
                }
            }
        }
    }
}

#[test]
fn scrubbing_a_shader_to_its_end_beside_one_that_reads_its_cells_draws_the_plain_text() {
    let burst = program("pxs 1\nblock = 2\ndur = 1000\nblocks {\n  let k = clamp(t / 1000, 0, 1)\n  pos = if k >= 1 { home } else { snap(mix(snap(cell(0), block), home, k), block) }\n  tint = #ff0000\n  solid = 1\n}");
    let behind = program("pxs 1\nblocks { tint = if src.b > 0.9 && src.r < 0.2 { #00ff00 } else { src } }");
    let scene = |t: f32, cells: bool| {
        let mut column = root(vec![
            line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, ShaderProps::new("burst", burst.clone()).at(t))]),
            line("copy me", 300.0, vec![backed(0, 7)], if cells { vec![shaded(0, 7, ShaderProps::new("behind", behind.clone()).reading_cells().at(0.0))] } else { vec![] }),
        ]);
        column.style.flex_direction = pixel_core::FlexDirection::Column;
        column
    };
    for cells in [false, true] {
        let (mut engine, log) = engine();
        engine.comp.views[0].tree.reconcile(scene(0.0, cells));
        settle(&mut engine);
        engine.comp.views[0].tree.reconcile(scene(1000.0, cells));
        settle(&mut engine);
        let scrubbed = last(&log);
        let fresh = show(scene(1000.0, cells));
        assert_eq!(differing(&scrubbed, &fresh), 0, "with a cells shader beside it: {cells}");
    }
}

#[test]
fn particles_from_a_shader_reading_its_cells_stay_inside_its_region() {
    let splash = program("pxs 1\nblocks { }\nemit 1 { pos = vec2(-30, -30) side = 200 color = #ffff00 }");
    let plain = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![])]));
    let shaded_line = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("s", splash).reading_cells().at(0.0))])]));
    let (x0, y0, x1, y1) = painted_area(&plain, BLUE).unwrap();
    assert!(painted_area(&shaded_line, [255, 255, 0, 255]).is_some());
    for y in 0..WINDOW.1 {
        for x in 0..WINDOW.0 {
            let near = (x0.saturating_sub(1)..=x1 + 1).contains(&x) && (y0.saturating_sub(1)..=y1 + 1).contains(&y);
            if !near {
                assert_eq!(at(&shaded_line, x, y), at(&plain, x, y), "({x}, {y})");
            }
        }
    }
}

#[test]
fn copying_the_cells_back_over_a_translucent_window_changes_nothing() {
    let copy = program("pxs 1\nblocks { tint = sample(home) }");
    let shot = |shaders: Vec<SpanShader>| {
        let (mut engine, log) = engine();
        engine.set_clear_color(0, [10, 10, 30, 120]);
        engine.comp.views[0].tree.reconcile(root(vec![line(TEXT, 300.0, vec![TextSpan { background: Some([0, 0, 255, 128]), ..backed(4, 13) }], shaders)]));
        settle(&mut engine);
        last(&log)
    };
    let plain = shot(vec![]);
    let same = shot(vec![shaded(4, 13, ShaderProps::new("c", copy).reading_cells().at(0.0))]);
    let worst = plain.iter().zip(&same).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
    let first = plain.chunks_exact(4).zip(same.chunks_exact(4)).find(|(a, b)| a != b);
    assert!(worst <= 2, "worst channel difference {worst}, first {first:?}");
}

#[test]
fn a_shader_reading_its_cells_sees_the_output_of_a_shader_drawn_under_it() {
    let red = program("pxs 1\nblocks { tint = #ff0000 }");
    let copy = program("pxs 1\nblocks { tint = sample(home) }");
    let placed = |desc: Desc, top: f32| Desc { style: Style { position: pixel_core::Position::Absolute, inset: pixel_core::Inset::top_left(0.0, top), ..desc.style }, ..desc };
    let scene = |shaders: Vec<SpanShader>| {
        let card = Desc { style: Style { width: Dimension::Px(300.0), height: Dimension::Px(40.0), background: Some(Paint::Solid([0, 160, 0, 255])), ..Style::default() }, shader: Some(ShaderProps::new("card", red.clone()).at(0.0)), ..Desc::default() };
        root(vec![placed(card, 0.0), placed(line(TEXT, 300.0, vec![span(0, 13, WHITE)], shaders), 10.0)])
    };
    let plain = show(scene(vec![]));
    let same = show(scene(vec![shaded(0, 13, ShaderProps::new("c", copy).reading_cells().at(0.0))]));
    assert!(painted_area(&plain, [255, 0, 0, 255]).is_some());
    assert_eq!(differing(&plain, &same), 0);
}

const WINDOW_STRIPES: &str = "pxs 1\nblocks {\n  let w = home + origin\n  tint = if mod(w.x + w.y, 40) < 6 { #ff0000 } else { #00000000 }\n}";

// Every red pixel sits on the same set of window diagonals, whichever node drew it.
fn on_window_stripes(pixels: &[u8]) -> (usize, Vec<u32>) {
    let mut rows = Vec::new();
    let mut red = 0;
    for y in 0..WINDOW.1 {
        for x in 0..WINDOW.0 {
            if at(pixels, x, y) == [255, 0, 0, 255] {
                assert!((x + y) % 40 < 6, "({x}, {y}) is red off the window stripes");
                red += 1;
                if !rows.contains(&y) {
                    rows.push(y);
                }
            }
        }
    }
    (red, rows)
}

#[test]
fn spans_in_different_nodes_running_one_window_space_program_draw_one_continuous_diagonal() {
    let stripes = program(WINDOW_STRIPES);
    let use_on = |n: usize| shaded(0, n, ShaderProps::new("copy", stripes.clone()).reading_cells().at(0.0));
    let mut first = line("prompt text here", 300.0, vec![backed(0, 16)], vec![use_on(16)]);
    first.style.margin = pixel_core::Edges { left: 13.0, ..Default::default() };
    let mut second = line("reply block", 300.0, vec![backed(0, 11)], vec![use_on(11)]);
    second.style.margin = pixel_core::Edges { left: 41.0, top: 7.0, ..Default::default() };
    let mut column = root(vec![first, second]);
    column.style.flex_direction = pixel_core::FlexDirection::Column;
    let drawn = show(column);
    let (red, rows) = on_window_stripes(&drawn);
    assert!(red > 100);
    let split = (painted_area(&drawn, BLUE).unwrap().1 + painted_area(&drawn, BLUE).unwrap().3) / 2;
    assert!(rows.iter().any(|&y| y < split) && rows.iter().any(|&y| y > split), "both nodes draw stripes: rows {rows:?}");
}

#[test]
fn origin_follows_scrolling_so_window_space_stripes_stay_put_on_screen() {
    let stripes = program(WINDOW_STRIPES);
    let (mut engine, log) = engine();
    let text = (0..6).map(|k| format!("line {k} of scrolled text")).collect::<Vec<_>>().join("\n");
    let inner = line(&text, 280.0, vec![backed(0, text.len())], vec![shaded(0, text.len(), ShaderProps::new("copy", stripes).reading_cells().at(0.0))]);
    let scroller = Desc { style: Style { width: Dimension::Px(300.0), height: Dimension::Px(60.0), overflow: Overflow::Scroll, ..Style::default() }, children: vec![inner], key: Some("scroller".into()), ..Desc::default() };
    engine.comp.views[0].tree.reconcile(root(vec![scroller]));
    settle(&mut engine);
    let before = on_window_stripes(&last(&log)).0;
    let id = engine.comp.views[0].tree.find("scroller").unwrap();
    engine.scroll_to(0, id, pixel_core::Axis::Y, 23.0, false, false);
    settle(&mut engine);
    let after = on_window_stripes(&last(&log)).0;
    assert!(before > 100 && after > 100, "{before} {after}");
}

#[test]
fn a_program_that_does_not_read_t_draws_once_and_the_engine_stays_idle() {
    let copy = program("pxs 1\nblocks { tint = sample(home) }");
    let (mut engine, log) = engine();
    engine.comp.views[0].tree.reconcile(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("c", copy).reading_cells())])]));
    settle(&mut engine);
    let frames = log.lock().unwrap().frames.len();
    for _ in 0..20 {
        engine.pump(Some(Duration::from_millis(1))).unwrap();
    }
    assert!(engine.idle());
    assert_eq!(log.lock().unwrap().frames.len(), frames);
}

#[test]
fn a_running_shader_whose_output_repeats_repaints_nothing() {
    let still = program("pxs 1\nblocks { tint = if t < 0 { #ff0000 } else { #00ff00 } }");
    let (mut engine, log) = engine();
    engine.comp.views[0].tree.reconcile(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("s", still).reading_cells())])]));
    settle(&mut engine);
    let first = log.lock().unwrap().frames.len();
    let started = Instant::now();
    while started.elapsed() < Duration::from_millis(150) {
        engine.pump(Some(Duration::from_millis(4))).unwrap();
    }
    let log = log.lock().unwrap();
    assert!(painted_area(&log.frames.last().unwrap().pixels, GREEN).is_some());
    let repainted: u64 = log.frames[first..].iter().flat_map(|f| f.changed.iter()).map(|r| r.area()).sum();
    assert_eq!(repainted, 0, "{} frames after the first repainted {repainted} px", log.frames.len() - first);
}

const ZOOM: &str = "pxs 1\nparam k = 1.1\nlet c = size / 2\nblocks {\n  let s = smooth(c + (home - c) / k)\n  tint = s\n  solid = 1\n  alpha = s.a\n}";

#[test]
fn a_shader_reading_its_cells_with_a_margin_and_visible_overflow_scales_its_text_without_cropping() {
    let zoom = program(ZOOM);
    let line = |text: &str, width: f32, spans: Vec<TextSpan>, shaders: Vec<SpanShader>| {
        let mut desc = line(text, width, spans, shaders);
        desc.style.margin = pixel_core::Edges { top: 30.0, left: 10.0, ..Default::default() };
        desc
    };
    let plain = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![])]));
    let (x0, y0, x1, y1) = painted_area(&plain, BLUE).unwrap();
    let grown = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("z", zoom.clone()).param("k", ShaderValue::Num(1.3)).reading_cells().unclipped().grown(8.0).at(0.0))])]));
    let (gx0, gy0, gx1, gy1) = painted_area(&grown, BLUE).unwrap();
    assert!(gx0 < x0 && gx1 > x1 && gy0 < y0 && gy1 > y1, "the scaled background reaches past the cells on every side: {:?} vs {:?}", (gx0, gy0, gx1, gy1), (x0, y0, x1, y1));
    for y in 0..WINDOW.1 {
        for x in 0..WINDOW.0 {
            let near = (x0.saturating_sub(9)..=x1 + 9).contains(&x) && (y0.saturating_sub(9)..=y1 + 9).contains(&y);
            if !near {
                assert_eq!(at(&grown, x, y), at(&plain, x, y), "({x}, {y}) is past the margin");
            }
        }
    }
    let kept = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("z", zoom).reading_cells().grown(8.0).at(0.0))])]));
    assert_eq!(painted_area(&kept, BLUE).map(|(a, b, _, _)| (a, b)), Some((x0, y0)), "without visible overflow the output stays in the cells");
}

#[test]
fn cells_a_program_draws_nothing_on_keep_what_was_under_the_span_without_its_glyphs() {
    let nothing = program("pxs 1\nblocks { alpha = 0 }");
    let plain = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![])]));
    let (x0, y0, x1, y1) = painted_area(&plain, BLUE).unwrap();
    let shaded_line = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("n", nothing).reading_cells().at(0.0))])]));
    for y in y0 + 1..y1 {
        for x in x0 + 1..x1 {
            assert_eq!(at(&shaded_line, x, y), BLUE, "({x}, {y}) shows the span's background, not its glyphs");
        }
    }
}

#[test]
fn a_picture_at_scale_one_draws_its_cells_unchanged_and_a_band_runs_the_blocks_stage_only_inside_it() {
    let plain = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![])]));
    let still = program("pxs 1\nscale = vec2(1, 1)");
    let same = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("p", still).reading_cells().at(0.0))])]));
    assert_eq!(differing(&plain, &same), 0);
    let banded = program("pxs 1\nband = vec2(20, 40)\nblocks { tint = #ff0000 solid = 1 }");
    let drawn = show(root(vec![line(TEXT, 300.0, vec![backed(4, 13)], vec![shaded(4, 13, ShaderProps::new("b", banded).reading_cells().at(0.0))])]));
    let (x0, y0, x1, y1) = painted_area(&plain, BLUE).unwrap();
    for y in y0 + 1..y1 {
        for x in x0 + 1..x1 {
            let in_band = (x0 + 20..x0 + 40).contains(&x);
            if in_band {
                assert_eq!(at(&drawn, x, y), [255, 0, 0, 255], "({x}, {y}) is in the band");
            } else if !(x0 + 19..=x0 + 40).contains(&x) {
                assert_eq!(at(&drawn, x, y), at(&plain, x, y), "({x}, {y}) shows the picture");
            }
        }
    }
}

#[test]
fn a_scaled_picture_matches_the_same_scale_done_with_smooth_in_the_blocks_stage_to_within_rounding() {
    let line = |shaders: Vec<SpanShader>| {
        let mut desc = line(TEXT, 300.0, vec![backed(0, 13)], shaders);
        desc.style.margin = pixel_core::Edges { top: 30.0, left: 10.0, ..Default::default() };
        desc
    };
    let native = program("pxs 1\nscale = vec2(1.2, 1.2)");
    let gathered = program("pxs 1\nlet c = size / 2\nblocks {\n  let s = smooth(c + (home + vec2(0.5, 0.5) - c) / 1.2)\n  tint = s\n  solid = 1\n  alpha = s.a\n}");
    let a = show(root(vec![line(vec![shaded(0, 13, ShaderProps::new("s", native).reading_cells().unclipped().grown(8.0).at(0.0))])]));
    let b = show(root(vec![line(vec![shaded(0, 13, ShaderProps::new("s", gathered).reading_cells().unclipped().grown(8.0).at(0.0))])]));
    let (x0, y0, x1, y1) = painted_area(&a, BLUE).unwrap();
    for y in y0 + 3..y1.saturating_sub(3) {
        for x in x0 + 3..x1.saturating_sub(3) {
            let worst = at(&a, x, y).iter().zip(at(&b, x, y)).map(|(p, q)| p.abs_diff(q)).max().unwrap();
            assert!(worst <= 2, "({x}, {y}): where the picture is opaque both ways draw the same pixel to within rounding");
        }
    }
}

// A copy glint with a scale pop over a full screen of copied text, 1300 x 600 device pixels, with the pop done by the
// picture and the stripes only in their band. It measures about 2.2 ms a frame on an M4; the budget leaves room for
// the other tests running beside it and for slower machines.
#[test]
fn a_glint_and_pop_over_a_full_screen_copy_fits_a_120_hz_frame() {
    like_the_engine_thread();
    let window = (1500, 700);
    let (mut engine, log, _) = engine_sized(window);
    let text = "The quick brown fox jumps over the lazy dog while the engine keeps every frame of the copy effect smooth and steady across the whole reply. ".repeat(7);
    let glint = "pxs 1\nparam highlight = #2d4f8a\nlet p = mod(t, 930) / 930\nlet k = 1 + 0.06 * sin(p * pi)\nscale = vec2(k, k)\nlet front = p * (size.x + size.y * 0.8 + 60) - 30\nband = vec2(front - 21, front)\nacross = vec2(1, 0.8)\nblocks {\n  let d = front - (home.x + home.y * 0.8)\n  let on = abs(src.r - highlight.r) + abs(src.g - highlight.g) + abs(src.b - highlight.b) < 0.05\n  tint = if on { if d < 7 { #4f8cff } else { if d < 14 { #3ddc84 } else { #ff5a5a } } } else { src }\n  solid = 1\n  alpha = src.a\n}";
    let shader = ShaderProps::new("copy", program(glint)).reading_cells().unclipped().grown(24.0);
    let mut body = line(&text, 1300.0, vec![TextSpan { start: 0, end: text.len(), color: WHITE, background: Some([45, 79, 138, 255]), ..TextSpan::default() }], vec![shaded(0, text.len(), shader)]);
    body.style.font_size = Some(28.0);
    body.style.margin = pixel_core::Edges { left: 60.0, top: 40.0, ..Default::default() };
    let desc = Desc { style: Style { width: Dimension::Px(window.0 as f32), height: Dimension::Px(window.1 as f32), ..Style::default() }, children: vec![body], ..Desc::default() };
    engine.comp.views[0].tree.reconcile(desc);
    settle(&mut engine);
    log.lock().unwrap().render_times.clear();
    let started = Instant::now();
    while started.elapsed() < Duration::from_millis(800) {
        engine.pump(Some(Duration::ZERO)).unwrap();
    }
    let mut times = std::mem::take(&mut log.lock().unwrap().render_times);
    assert!(times.len() > 20);
    times.sort();
    let (quick, median, worst) = (times[times.len() / 4], times[times.len() / 2], times[times.len() * 9 / 10]);
    let repainted: u64 = log.lock().unwrap().frames.last().map_or(0, |f| f.changed.iter().map(|r| r.area()).sum());
    let budget = Duration::from_millis(6);
    eprintln!("full screen copy: 25th percentile {quick:?}, median {median:?}, 90th percentile {worst:?} per frame over {} frames, {repainted} px a frame (budget {budget:?})", times.len());
    // Other tests share the machine, so the frames they slow down are left out of the check.
    if !cfg!(debug_assertions) {
        assert!(quick < budget, "25th percentile frame {quick:?}, budget {budget:?}");
    }
}

const SHRINK: &str = "pxs 1\nscale = vec2(0.5, 0.5)\nband = vec2(0, 0)\nblocks { tint = src }";

// The selection highlight past the end of a line and on the pixel rows a text's edges only partly cover belongs to
// the span, so a picture moving the span leaves none of it behind.
#[test]
fn a_scaled_picture_over_a_selected_multi_line_span_leaves_no_highlight_outside_its_output() {
    let window = (420u32, 200u32);
    let paragraphs = ["first paragraph wraps onto a second line\nshort", "a later block\nends here"];
    let desc = |shaded_texts: bool| Desc {
        style: Style { width: Dimension::Px(window.0 as f32), height: Dimension::Px(window.1 as f32), flex_direction: pixel_core::FlexDirection::Column, gap: 11.0, ..Style::default() },
        children: paragraphs
            .iter()
            .enumerate()
            .map(|(i, text)| {
                let shaders = if shaded_texts { vec![shaded(0, text.len(), ShaderProps::new(format!("pop-{i}"), program(SHRINK)).reading_cells().at(0.0))] } else { vec![] };
                let mut line = line(text, 260.0, vec![], shaders);
                line.style.font_size = Some(15.3);
                line
            })
            .collect(),
        ..Desc::default()
    };
    let frame = |shaded_texts: bool| {
        let (mut engine, log, _) = engine_sized(window);
        engine.comp.views[0].tree.reconcile(desc(shaded_texts));
        settle(&mut engine);
        assert!(engine.comp.views[0].tree.doc_select_all());
        settle(&mut engine);
        last(&log)
    };
    let (plain, scaled) = (frame(false), frame(true));
    let pixel = |pixels: &[u8], x: u32, y: u32| -> [u8; 4] { pixels[((y * window.0 + x) * 4) as usize..][..4].try_into().unwrap() };
    let background = pixel(&plain, window.0 - 1, window.1 - 1);
    let rows_with_ink: Vec<u32> = (0..window.1).filter(|&y| (0..window.0).any(|x| pixel(&plain, x, y) != background)).collect();
    let mut blocks: Vec<(u32, u32)> = Vec::new();
    for y in rows_with_ink {
        match blocks.last_mut() {
            Some((_, end)) if *end + 1 == y => *end = y,
            _ => blocks.push((y, y)),
        }
    }
    assert_eq!(blocks.len(), 2, "the two selected texts are separate blocks of ink: {blocks:?}");
    let mut checked = 0;
    for (top, bottom) in blocks {
        let columns: Vec<u32> = (0..window.0).filter(|&x| (top..=bottom).any(|y| pixel(&plain, x, y) != background)).collect();
        let (left, right) = (columns[0], *columns.last().unwrap());
        let (cx, cy) = ((left + right + 1) as f32 / 2.0, (top + bottom + 1) as f32 / 2.0);
        let (half_w, half_h) = ((right + 1 - left) as f32 / 4.0 + 2.0, (bottom + 1 - top) as f32 / 4.0 + 2.0);
        for y in top..=bottom {
            for x in left..=right {
                if (x as f32 + 0.5 - cx).abs() < half_w && (y as f32 + 0.5 - cy).abs() < half_h {
                    continue;
                }
                checked += 1;
                assert_eq!(pixel(&scaled, x, y), background, "({x}, {y}) is outside the scaled output, where the original was {:?}", pixel(&plain, x, y));
            }
        }
    }
    assert!(checked > 5000);
}

fn frames_over(shared_fps: f32, own_fps: Option<f32>) -> usize {
    let cycle = program("pxs 1\ndur = 400\nblocks { tint = hsl(t, 1, 0.5) }");
    let (mut engine, log) = engine();
    engine.set_shader_fps(shared_fps);
    let shader = ShaderProps { fps: own_fps, ..ShaderProps::new("cycle", cycle) };
    engine.comp.views[0].tree.reconcile(root(vec![line(TEXT, 300.0, vec![span(0, 13, WHITE)], vec![shaded(0, 13, shader)])]));
    let started = Instant::now();
    while started.elapsed() < Duration::from_millis(500) {
        engine.pump(Some(Duration::from_millis(2))).unwrap();
    }
    log.lock().unwrap().frames.len()
}

#[test]
fn a_shader_with_its_own_fps_animates_at_that_rate_whatever_the_shared_cap() {
    let capped = frames_over(0.0, Some(10.0));
    let free = frames_over(0.0, None);
    assert!(capped <= 7, "10 fps over 400 ms draws about 5 frames, drew {capped}");
    assert!(free > capped * 2, "without a cap it draws far more often: {free} against {capped}");
    let uncapped_here = frames_over(10.0, Some(0.0));
    assert!(uncapped_here > capped * 2, "fps 0 lifts the shared cap for this shader: {uncapped_here} against {capped}");
    let shared = frames_over(10.0, None);
    assert!(shared <= 7, "without its own fps a shader follows the shared cap, drew {shared}");
}

fn marked_line(shader: Option<ShaderProps>) -> Vec<u8> {
    marked_line_with(shader, Style { width: Dimension::Px(20.0), height: Dimension::Px(10.0), background: Some(Paint::Solid(RED)), ..Style::default() })
}

fn marked_line_with(shader: Option<ShaderProps>, widget: Style) -> Vec<u8> {
    marked_line_holding(shader, widget, None)
}

fn marked_line_holding(shader: Option<ShaderProps>, widget: Style, inside: Option<Style>) -> Vec<u8> {
    marked_line_around(shader, widget, inside.map(|style| pixel_core::Props { style, ..pixel_core::Props::default() }))
}

fn marked_line_around(shader: Option<ShaderProps>, widget: Style, inside: Option<pixel_core::Props>) -> Vec<u8> {
    marked_line_of(shader, pixel_core::Props { style: widget, ..pixel_core::Props::default() }, inside)
}

fn marked_line_of(shader: Option<ShaderProps>, widget: pixel_core::Props, inside: Option<pixel_core::Props>) -> Vec<u8> {
    let (mut engine, log) = engine();
    let text = "\u{FFFC} copy me".to_string();
    let tree = &mut engine.comp.views[0].tree;
    let page = tree.create(pixel_core::Props { style: Style { width: Dimension::Px(WINDOW.0 as f32), height: Dimension::Px(WINDOW.1 as f32), ..Style::default() }, ..pixel_core::Props::default() });
    tree.append(tree.root(), page);
    let shaders = shader.into_iter().map(|shader| shaded(0, text.len(), shader)).collect();
    let row = tree.create(pixel_core::Props { style: Style { width: Dimension::Px(300.0), color: Some(WHITE), ..Style::default() }, text: Some(text), marks: vec![(1, 0)], shaders, ..pixel_core::Props::default() });
    tree.append(page, row);
    let pill = tree.create(pixel_core::Props { mark: Some(1), ..widget });
    tree.append(row, pill);
    if let Some(props) = inside {
        let child = tree.create(props);
        tree.append(pill, child);
    }
    settle(&mut engine);
    last(&log)
}

#[test]
fn a_mark_inside_a_span_shader_s_range_is_part_of_its_source() {
    let plain = marked_line(None);
    let (x0, y0, x1, y1) = painted_area(&plain, RED).expect("the mark's widget is drawn");
    assert!(x1 > x0 + 10 && y1 > y0 + 5);
    let tinted = marked_line(Some(ShaderProps::new("g", program("pxs 1\nblocks { tint = #00ff00 }")).reading_cells().at(0.0)));
    assert_eq!(painted_area(&tinted, RED), None, "the widget is drawn through the shader");
    for (x, y) in [(x0 + 2, y0 + 2), ((x0 + x1) / 2, (y0 + y1) / 2), (x1 - 2, y1 - 2)] {
        assert_eq!(at(&tinted, x, y), GREEN, "({x}, {y}) the widget takes the shader's tint");
    }
    let identity = marked_line(Some(ShaderProps::new("s", program("pxs 1\nblocks { tint = sample(home) }")).reading_cells().at(0.0)));
    assert_eq!(differing(&plain, &identity), 0, "a shader that copies its source draws the widget where it was");
    let ended = marked_line(Some(ShaderProps::new("burst", program(include_str!("../../pixel-shader/tests/programs/bomb.pxs"))).param("old", ShaderValue::Num(3.0)).reading_cells().at(380.0)));
    assert_eq!(differing(&plain, &ended), 0, "once the shader ends the widget draws as before");
}

#[test]
fn a_mark_that_reaches_past_its_line_or_has_its_own_mask_keeps_drawing_by_itself() {
    let tall = Style { width: Dimension::Px(20.0), height: Dimension::Px(40.0), background: Some(Paint::Solid(RED)), ..Style::default() };
    let fade = pixel_core::Mask { from: (0.0, 0.0), to: (1.0, 0.0), stops: vec![(pixel_core::StopAt::Fraction(0.0), 1.0), (pixel_core::StopAt::Fraction(1.0), 0.0)] };
    let masked = Style { width: Dimension::Px(20.0), height: Dimension::Px(10.0), background: Some(Paint::Solid(RED)), mask: Some(fade), ..Style::default() };
    for widget in [tall, masked] {
        let plain = marked_line_with(None, widget.clone());
        let identity = marked_line_with(Some(ShaderProps::new("s", program("pxs 1\nblocks { tint = sample(home) }")).reading_cells().at(0.0)), widget);
        assert_eq!(differing(&plain, &identity), 0);
    }
}

#[test]
fn a_tall_mark_inside_an_ink_shader_s_margin_and_a_mark_that_crops_a_wider_child_are_part_of_the_source() {
    let tint = || program("pxs 1\nblocks { tint = #00ff00 }");
    let tall = Style { width: Dimension::Px(20.0), height: Dimension::Px(40.0), background: Some(Paint::Solid(RED)), ..Style::default() };
    let plain = marked_line_with(None, tall.clone());
    assert!(painted_area(&plain, RED).is_some());
    let inked = marked_line_with(Some(ShaderProps::new("i", tint()).grown(32.0).at(0.0)), tall);
    assert_eq!(painted_area(&inked, RED), None, "the tall widget is tinted with the text");
    let cropping = Style { width: Dimension::Px(20.0), height: Dimension::Px(10.0), overflow: Overflow::Hidden, ..Style::default() };
    let wide = Style { width: Dimension::Px(40.0), height: Dimension::Px(10.0), flex_shrink: 0.0, background: Some(Paint::Solid(RED)), ..Style::default() };
    let plain = marked_line_holding(None, cropping.clone(), Some(wide.clone()));
    assert!(painted_area(&plain, RED).is_some());
    let cells = marked_line_holding(Some(ShaderProps::new("c", tint()).reading_cells().at(0.0)), cropping, Some(wide));
    assert_eq!(painted_area(&cells, RED), None, "the cropped child is tinted with the text");
}

#[test]
fn a_mark_whose_label_paints_past_the_region_or_has_its_own_shader_keeps_drawing_by_itself() {
    let identity = || Some(ShaderProps::new("i", program("pxs 1\nblocks { tint = sample(home) }")).grown(32.0).at(0.0));
    let tall = Style { width: Dimension::Px(20.0), height: Dimension::Px(40.0), background: Some(Paint::Solid(RED)), ..Style::default() };
    let label = || pixel_core::Props { style: Style { width: Dimension::Px(20.0), wrap: false, flex_shrink: 0.0, color: Some(WHITE), ..Style::default() }, text: Some("a label far wider than its box".into()), ..pixel_core::Props::default() };
    let plain = marked_line_around(None, tall.clone(), Some(label()));
    assert_eq!(differing(&plain, &marked_line_around(identity(), tall.clone(), Some(label()))), 0, "the overflowing label is drawn in full");
    let pulse = ShaderProps::new("p", program("pxs 1\nblocks { tint = #00ff00 }")).at(0.0);
    let shaded = || pixel_core::Props { shaders: vec![shaded(0, 7, pulse.clone())], ..label() };
    let own = marked_line_around(None, tall.clone(), Some(shaded()));
    assert!(differing(&own, &plain) > 0, "the label's own shader changes it");
    assert_eq!(differing(&own, &marked_line_around(identity(), tall, Some(shaded()))), 0, "the label keeps its own effect");
}

#[test]
fn a_bordered_mark_is_part_of_a_cells_source_and_a_blended_mark_keeps_drawing_by_itself() {
    let tint = || Some(ShaderProps::new("g", program("pxs 1\nblocks { tint = #00ff00 }")).reading_cells().at(0.0));
    let bordered = Style { width: Dimension::Px(20.0), height: Dimension::Px(10.0), background: Some(Paint::Solid(RED)), border: Some(pixel_core::Border::all(1.0, WHITE)), ..Style::default() };
    assert!(painted_area(&marked_line_with(None, bordered.clone()), RED).is_some());
    assert_eq!(painted_area(&marked_line_with(tint(), bordered), RED), None, "the bordered widget is tinted with the text");
    let blended = Style { width: Dimension::Px(20.0), height: Dimension::Px(10.0), background: Some(Paint::Solid(RED)), background_blend: pixel_core::BlendMode::Multiply, ..Style::default() };
    let identity = Some(ShaderProps::new("i", program("pxs 1\nblocks { tint = sample(home) }")).grown(8.0).at(0.0));
    assert_eq!(differing(&marked_line_with(None, blended.clone()), &marked_line_with(identity, blended)), 0, "the blended widget still blends with what is under it");
}

#[test]
fn a_mark_icon_whose_stroke_reaches_past_its_cell_keeps_drawing_by_itself() {
    let stroke = pixel_core::ShapeStroke { width: 6.0, color: RED, cap: pixel_core::LineCap::Round, join: pixel_core::LineJoin::Round };
    let icon = || pixel_core::Props { style: Style { width: Dimension::Px(20.0), height: Dimension::Px(10.0), ..Style::default() }, shape: Some(pixel_core::ShapeProps { cmds: pixel_core::parse_path_data("M 2 5 L 20 5"), stroke, view_box: None, glyph: None }), ..pixel_core::Props::default() };
    let plain = marked_line_of(None, icon(), None);
    assert!(painted_area(&plain, RED).is_some_and(|(_, _, x1, _)| x1 > 20), "the stroke's cap reaches past the widget");
    let copied = marked_line_of(Some(ShaderProps::new("s", program("pxs 1\nblocks { tint = sample(home) }")).reading_cells().at(0.0)), icon(), None);
    assert_eq!(differing(&plain, &copied), 0);
}
