use std::time::Duration;

use pixel_cells::{ColorTier, TestBackend, TestHandle};
use pixel_core::backend::Event;
use pixel_core::fonts::FontRegistry;
use pixel_core::InputProps;
use pixel_core::{
    Border, CaretShape, Color, Desc, Dimension, Engine, EngineConfig, FlexDirection, HostColors, Key, KeyEvent,
    Paint, Style,
};

const FG: Color = [220, 220, 220, 255];
const BG: Color = [20, 20, 20, 255];

fn host() -> HostColors {
    HostColors { foreground: Some(FG), background: Some(BG), palette: [None; 16] }
}

fn fonts() -> FontRegistry {
    let face = |bytes: &'static [u8]| pixel_core::face::FontFace::parse(bytes).unwrap();
    FontRegistry::new(
        face(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")),
        face(include_bytes!("../../../assets/fonts/InterVariable.ttf")),
    )
}

const CELL: (u32, u32) = (10, 20);

fn engine(cols: u16, rows: u16, tier: ColorTier) -> (Engine, TestHandle) {
    let (backend, handle) = TestBackend::new((cols, rows), CELL, tier, host());
    let engine = Engine::new(EngineConfig { fonts: fonts(), cell_metrics_font: 0, backend: Box::new(backend) }).unwrap();
    (engine, handle)
}

fn show(engine: &mut Engine, desc: Desc) {
    engine.comp.views[0].tree.reconcile(desc);
    settle(engine);
}

fn settle(engine: &mut Engine) {
    for _ in 0..4 {
        engine.pump(Some(Duration::ZERO)).unwrap();
    }
}

fn text(content: &str) -> Desc {
    Desc { text: Some(content.into()), ..Desc::default() }
}

fn column(children: Vec<Desc>) -> Desc {
    Desc { style: Style { flex_direction: FlexDirection::Column, ..Style::default() }, children, ..Desc::default() }
}

fn mouse_move(x: i32, y: i32) -> Event {
    Event::Mouse(pixel_core::Mouse {
        kind: pixel_core::MouseKind::Move,
        button: pixel_core::MouseButton::None,
        mods: pixel_core::Mods::default(),
        x,
        y,
    })
}

#[test]
fn text_lands_one_row_per_line_whatever_the_font_size() {
    let (mut engine, handle) = engine(20, 4, ColorTier::TrueColor);
    let mut big = text("Big");
    big.style.font_size = Some(40.0);
    show(&mut engine, column(vec![text("hello"), big, text("world")]));
    assert_eq!(handle.snapshot(), "hello\nBig\nworld\n\n");
}

#[test]
fn wide_and_combined_graphemes_take_their_display_width() {
    let (mut engine, handle) = engine(20, 2, ColorTier::TrueColor);
    show(&mut engine, column(vec![text("你好x"), text("❤️y")]));
    assert_eq!(handle.snapshot(), "你好x\n❤️y\n");
}

#[test]
fn borders_become_box_drawing_around_the_content() {
    let (mut engine, handle) = engine(12, 5, ColorTier::TrueColor);
    show(
        &mut engine,
        column(vec![Desc {
            style: Style {
                width: Dimension::Px(100.0),
                border: Some(Border::hairline(FG)),
                corner_radius: [6.0; 4],
                ..Style::default()
            },
            children: vec![text("inside")],
            ..Desc::default()
        }]),
    );
    assert_eq!(handle.snapshot(), "╭────────╮\n│inside  │\n╰────────╯\n\n\n");
}

#[test]
fn thin_rules_become_line_glyphs() {
    let (mut engine, handle) = engine(8, 3, ColorTier::TrueColor);
    let rule = Desc {
        style: Style { width: Dimension::Px(60.0), height: Dimension::Px(1.0), background: Some(Paint::Solid(FG)), ..Style::default() },
        ..Desc::default()
    };
    let spacer = Desc { style: Style { height: Dimension::Px(20.0), ..Style::default() }, ..Desc::default() };
    show(&mut engine, column(vec![spacer, rule]));
    assert_eq!(handle.snapshot(), "\n──────\n\n", "a 1px rule takes its own row and draws a line across it");
}

#[test]
fn a_copy_blended_box_hides_the_text_under_it() {
    let cover = |blend: pixel_core::BlendMode| Desc {
        style: Style {
            position: pixel_core::Position::Absolute,
            inset: pixel_core::Inset { top: Some(pixel_core::InsetValue::Px(0.0)), left: Some(pixel_core::InsetValue::Px(0.0)), ..Default::default() },
            width: Dimension::Px(80.0),
            height: Dimension::Px(20.0),
            background: Some(Paint::Solid([60, 60, 60, 100])),
            background_blend: blend,
            ..Style::default()
        },
        ..Desc::default()
    };
    let (mut engine, handle) = engine(8, 2, ColorTier::TrueColor);
    show(&mut engine, column(vec![text("under"), text("beside"), cover(pixel_core::BlendMode::SourceOver)]));
    assert_eq!(handle.snapshot(), "under\nbeside\n", "a translucent fill keeps the text under it");
    show(&mut engine, column(vec![text("under"), text("beside"), cover(pixel_core::BlendMode::Source)]));
    assert_eq!(handle.snapshot(), "\nbeside\n");
    let mut fade = cover(pixel_core::BlendMode::Source);
    fade.style.background = Some(Paint::Gradient(pixel_core::LinearGradient { from: (0.0, 0.0), to: (1.0, 0.0), stops: vec![(0.0, [60, 60, 60, 100]), (1.0, [60, 60, 60, 0])] }));
    show(&mut engine, column(vec![text("under"), text("beside"), fade]));
    assert_eq!(handle.snapshot(), "\nbeside\n", "a gradient hides the text even where it fades to nothing");
}

#[test]
fn a_box_nearly_a_cell_tall_fills_its_row_instead_of_becoming_a_rule() {
    let (mut engine, handle) = engine(8, 2, ColorTier::TrueColor);
    let chip = Desc {
        style: Style { width: Dimension::Px(60.0), height: Dimension::Px(17.0), background: Some(Paint::Solid([60, 60, 60, 255])), ..Style::default() },
        children: vec![text("chip")],
        ..Desc::default()
    };
    show(&mut engine, column(vec![chip]));
    assert_eq!(handle.snapshot(), "chip

");
}

#[test]
fn a_fixed_height_bar_keeps_its_row_and_draws_its_bottom_border_below() {
    let (mut engine, handle) = engine(8, 3, ColorTier::TrueColor);
    let bar = Desc {
        style: Style {
            height: Dimension::Px(28.0),
            border: Some(Border { bottom: Some(pixel_core::BorderSide { width: 1.0, color: FG }), ..Border::default() }),
            ..Style::default()
        },
        children: vec![text("tabs")],
        ..Desc::default()
    };
    show(&mut engine, column(vec![bar, text("body")]));
    assert_eq!(handle.snapshot(), "tabs
────────
body
");
}

#[test]
fn the_focused_input_reports_its_caret_as_the_hardware_cursor() {
    let (mut engine, handle) = engine(20, 2, ColorTier::TrueColor);
    let input = Desc {
        key: Some("input".into()),
        style: Style { width: Dimension::Px(150.0), ..Style::default() },
        input: Some(InputProps { initial: "abc".into(), caret_shape: CaretShape::Bar, auto_focus: true, ..InputProps::default() }),
        ..Desc::default()
    };
    show(&mut engine, column(vec![text("title"), input]));
    let id = engine.comp.views[0].tree.find("input").unwrap();
    engine.set_focus(0, Some(id));
    handle.send(Event::Key(KeyEvent::plain(Key::Char('d'))));
    settle(&mut engine);
    assert_eq!(handle.snapshot(), "title\nabcd\n");
    let caret = handle.caret().expect("a focused input shows the cursor");
    assert_eq!((caret.x, caret.y, caret.shape), (4, 1, CaretShape::Bar));
    let last = handle.frames().last().cloned().unwrap();
    let text = String::from_utf8_lossy(&last);
    assert!(text.ends_with("\x1b[2;5H\x1b[?25h\x1b[?2026l") || text.contains("\x1b[2;5H"), "cursor is placed last: {text:?}");
}

#[test]
fn an_idle_frame_writes_nothing() {
    let (mut engine, handle) = engine(10, 2, ColorTier::TrueColor);
    show(&mut engine, text("still"));
    let before = handle.frames().len();
    engine.comp.views[0].tree.reconcile(text("still"));
    settle(&mut engine);
    let after = handle.frames();
    assert!(after[before..].iter().all(|frame| frame.is_empty()), "no bytes for an unchanged screen");
}

#[test]
fn selection_rects_tint_the_cells_under_the_text() {
    let (mut engine, handle) = engine(10, 1, ColorTier::Mono);
    let selected = Desc {
        style: Style { width: Dimension::Px(30.0), height: Dimension::Px(20.0), background: Some(Paint::Solid([255, 255, 255, 255])), ..Style::default() },
        ..Desc::default()
    };
    show(&mut engine, selected);
    let frames = handle.frames();
    let all = String::from_utf8_lossy(&frames.concat()).to_string();
    assert!(all.contains("\x1b[0;7m") || all.contains("7m"), "mono marks bright fills inverse: {all:?}");
}

#[test]
fn a_surface_draws_as_a_labelled_box() {
    let (mut engine, handle) = engine(14, 4, ColorTier::TrueColor);
    let surface = Desc {
        style: Style { width: Dimension::Px(130.0), height: Dimension::Px(60.0), ..Style::default() },
        surface: Some(7),
        ..Desc::default()
    };
    show(&mut engine, column(vec![surface]));
    assert_eq!(handle.snapshot(), "╭───────────╮\n│ live view │\n╰───────────╯\n\n");
}

#[test]
fn wheel_scrolling_a_list_lets_the_terminal_move_its_rows() {
    let (mut engine, handle) = engine(12, 8, ColorTier::TrueColor);
    let line = |i: usize| char::from(b'a' + i as u8).to_string().repeat(10);
    let rows = (0..26).map(|i| text(&line(i))).collect();
    let list = Desc {
        key: Some("list".into()),
        style: Style {
            height: Dimension::Px(120.0),
            overflow: pixel_core::Overflow::Scroll,
            layout: pixel_core::Layout::List,
            flex_direction: FlexDirection::Column,
            ..Style::default()
        },
        children: rows,
        ..Desc::default()
    };
    show(&mut engine, column(vec![text("title"), list, text("footer")]));
    let before = handle.frames().len();
    handle.send(Event::Mouse(pixel_core::Mouse {
        kind: pixel_core::MouseKind::ScrollDown,
        button: pixel_core::MouseButton::Middle,
        mods: pixel_core::Mods::default(),
        x: 15,
        y: 30,
    }));
    settle(&mut engine);
    let shown: Vec<String> = handle.snapshot().lines().map(|l| l.trim_end().to_string()).collect();
    let expected: Vec<String> = ["title".to_string()].into_iter().chain((3..9).map(line)).chain(["footer".to_string()]).collect();
    assert_eq!(shown[..8], expected[..]);
    let text = String::from_utf8_lossy(&handle.frames()[before..].concat()).into_owned();
    assert!(text.contains("\x1b[2;7r\x1b[3S\x1b[r"), "rows 2-7 scroll up by three: {text:?}");
    for moved in 3..6 {
        assert!(!text.contains(&line(moved)), "row {moved} moved with the region and is not written again: {text:?}");
    }
    for uncovered in 6..9 {
        assert!(text.contains(&line(uncovered)), "uncovered row {uncovered} is written: {text:?}");
    }
}

fn scrolled_list(tier: ColorTier) -> (String, String) {
    scrolled(tier, None)
}

fn scrolled(tier: ColorTier, border: Option<Border>) -> (String, String) {
    let (mut engine, handle) = engine(12, 6, tier);
    let list = Desc {
        key: Some("list".into()),
        style: Style {
            width: Dimension::Px(120.0),
            height: Dimension::Px(120.0),
            overflow: pixel_core::Overflow::Scroll,
            flex_direction: FlexDirection::Column,
            border,
            ..Style::default()
        },
        children: (0..12).map(|i| text(&format!("row {i}"))).collect(),
        ..Desc::default()
    };
    show(&mut engine, list);
    let before = handle.frames().len();
    handle.send(Event::Mouse(pixel_core::Mouse {
        kind: pixel_core::MouseKind::ScrollDown,
        button: pixel_core::MouseButton::Middle,
        mods: pixel_core::Mods::default(),
        x: 15,
        y: 30,
    }));
    for _ in 0..10 {
        std::thread::sleep(Duration::from_millis(16));
        settle(&mut engine);
    }
    (handle.snapshot(), String::from_utf8_lossy(&handle.frames()[before..].concat()).into_owned())
}

#[test]
fn a_scrollbar_fills_its_cells_so_no_gap_shows_between_rows() {
    let (shown, written) = scrolled_list(ColorTier::TrueColor);
    assert!(!shown.contains('▐'), "{shown}");
    let background = |[r, g, b, _]: Color| format!("48;2;{r};{g};{b}");
    assert!(written.split("48;2;").skip(1).any(|rest| !format!("48;2;{rest}").starts_with(&background(BG))), "{written:?}");
}

#[test]
fn a_scrollbar_with_few_colors_is_drawn_with_a_glyph() {
    for tier in [ColorTier::Mono, ColorTier::Ansi16] {
        let (shown, _) = scrolled_list(tier);
        assert!(shown.contains('▐'), "{shown}");
    }
}

#[test]
fn a_scrollbar_leaves_the_border_of_its_list_whole() {
    let (shown, _) = scrolled(ColorTier::TrueColor, Some(Border::hairline(FG)));
    let rows: Vec<&str> = shown.lines().collect();
    assert!(!shown.contains("row 0"), "the list scrolled: {shown}");
    assert!(rows[1..5].iter().all(|row| row.starts_with('│') && row.ends_with('│')), "{shown}");
}

#[test]
fn rows_that_barely_change_are_repainted_rather_than_scrolled() {
    let (mut engine, handle) = engine(12, 8, ColorTier::TrueColor);
    let rows = (0..40).map(|i| text(&format!("row {}", i % 10))).collect();
    let list = Desc {
        key: Some("list".into()),
        style: Style {
            height: Dimension::Px(120.0),
            overflow: pixel_core::Overflow::Scroll,
            layout: pixel_core::Layout::List,
            flex_direction: FlexDirection::Column,
            ..Style::default()
        },
        children: rows,
        ..Desc::default()
    };
    show(&mut engine, column(vec![text("title"), list, text("footer")]));
    let before = handle.frames().len();
    handle.send(Event::Mouse(pixel_core::Mouse {
        kind: pixel_core::MouseKind::ScrollDown,
        button: pixel_core::MouseButton::Middle,
        mods: pixel_core::Mods::default(),
        x: 15,
        y: 30,
    }));
    settle(&mut engine);
    let text = String::from_utf8_lossy(&handle.frames()[before..].concat()).into_owned();
    assert!(!text.contains("S\x1b[r"), "only one digit per row changed, so the rows are rewritten in place: {text:?}");
}

#[test]
fn an_idle_engine_reports_wrapped_lines_without_waiting_for_input() {
    let (mut engine, handle) = engine(20, 4, ColorTier::TrueColor);
    let field = |value: &str| Desc {
        key: Some("input".into()),
        style: Style { width: Dimension::Px(100.0), wrap: true, ..Style::default() },
        input: Some(InputProps { initial: "ab".into(), value: Some(value.into()), lines: true, ..InputProps::default() }),
        ..Desc::default()
    };
    show(&mut engine, column(vec![field("ab")]));
    engine.comp.views[0].tree.reconcile(column(vec![field("abcdefghijklmnopqrstuvwxyz")]));
    handle.waits();
    let events = engine.pump(Some(Duration::from_secs(2))).unwrap();
    let waits = handle.waits();
    assert!(waits.iter().all(|wait| wait.is_some_and(|wait| wait < Duration::from_millis(100))), "pump waited for input: {waits:?}");
    let lines = events.iter().find_map(|event| match event {
        pixel_core::EngineEvent::Lines { lines, .. } => Some(lines.clone()),
        _ => None,
    });
    let lines = lines.expect("the new text's lines are reported");
    assert!(lines.len() > 1);
    assert_eq!(lines.last().unwrap().end, 26);
}

#[test]
fn a_release_past_the_left_edge_does_not_click_what_was_pressed() {
    let (mut engine, handle) = engine(20, 2, ColorTier::TrueColor);
    let button = Desc {
        key: Some("close".into()),
        clickable: true,
        style: Style { width: Dimension::Px(60.0), height: Dimension::Px(20.0), ..Style::default() },
        ..Desc::default()
    };
    show(&mut engine, column(vec![button]));
    let mouse = |kind, x| Event::Mouse(pixel_core::Mouse { kind, button: pixel_core::MouseButton::Left, mods: Default::default(), x, y: 5 });
    let clicks = |engine: &mut Engine| {
        (0..4)
            .flat_map(|_| engine.pump(Some(Duration::ZERO)).unwrap())
            .filter(|event| matches!(event, pixel_core::EngineEvent::Click { .. }))
            .count()
    };

    handle.send(mouse(pixel_core::MouseKind::Down, 5));
    handle.send(mouse(pixel_core::MouseKind::Up, -36));
    assert_eq!(clicks(&mut engine), 0);

    handle.send(mouse(pixel_core::MouseKind::Down, 5));
    handle.send(mouse(pixel_core::MouseKind::Cancel, 6));
    assert_eq!(clicks(&mut engine), 0);

    handle.send(mouse(pixel_core::MouseKind::Down, 5));
    handle.send(mouse(pixel_core::MouseKind::Up, 6));
    assert_eq!(clicks(&mut engine), 1);
}

#[test]
fn a_drag_released_past_the_left_edge_ends_there() {
    let (mut engine, handle) = engine(20, 2, ColorTier::TrueColor);
    show(&mut engine, column(vec![]));
    let tree = &mut engine.comp.views[0].tree;
    let thumb = tree.create(pixel_core::Props {
        key: Some("thumb".into()),
        drag_events: true,
        style: Style { width: Dimension::Px(60.0), height: Dimension::Px(20.0), ..Style::default() },
        ..pixel_core::Props::default()
    });
    let root = tree.root();
    tree.append(root, thumb);
    settle(&mut engine);
    let mouse = |kind, button, x| Event::Mouse(pixel_core::Mouse { kind, button, mods: Default::default(), x, y: 5 });
    let drags = |engine: &mut Engine| -> Vec<(pixel_core::DragPhase, f32)> {
        (0..4)
            .flat_map(|_| engine.pump(Some(Duration::ZERO)).unwrap())
            .filter_map(|event| match event {
                pixel_core::EngineEvent::Drag { phase, x, .. } => Some((phase, x)),
                _ => None,
            })
            .collect()
    };
    use pixel_core::{DragPhase, MouseButton, MouseKind};

    handle.send(mouse(MouseKind::Down, MouseButton::Left, 5));
    handle.send(mouse(MouseKind::Move, MouseButton::Left, 30));
    handle.send(mouse(MouseKind::Up, MouseButton::Left, -36));
    assert_eq!(drags(&mut engine), vec![(DragPhase::Start, 5.0), (DragPhase::Move, 30.0), (DragPhase::End, -36.0)]);

    handle.send(mouse(MouseKind::Move, MouseButton::None, 40));
    assert_eq!(drags(&mut engine), vec![]);

    handle.send(mouse(MouseKind::Down, MouseButton::Left, 5));
    handle.send(mouse(MouseKind::Move, MouseButton::Left, 30));
    handle.send(mouse(MouseKind::Cancel, MouseButton::Left, 30));
    assert_eq!(drags(&mut engine), vec![(DragPhase::Start, 5.0), (DragPhase::Move, 30.0), (DragPhase::End, 30.0)]);
}

#[test]
fn a_link_drag_only_text_drags_from_its_links_and_selects_elsewhere() {
    let (mut engine, handle) = engine(20, 2, ColorTier::TrueColor);
    show(&mut engine, column(vec![]));
    let tree = &mut engine.comp.views[0].tree;
    let line = tree.create(pixel_core::Props {
        key: Some("line".into()),
        text: Some("go to link now".into()),
        links: vec![pixel_core::TextLink { start: 6, end: 10, target: "https://example.com".into() }],
        drag_events: true,
        link_drag_only: true,
        ..pixel_core::Props::default()
    });
    let root = tree.root();
    tree.append(root, line);
    settle(&mut engine);
    let mouse = |kind, x| Event::Mouse(pixel_core::Mouse { kind, button: pixel_core::MouseButton::Left, mods: Default::default(), x, y: 5 });
    let drags = |engine: &mut Engine| -> Vec<(pixel_core::DragPhase, Option<usize>)> {
        (0..4)
            .flat_map(|_| engine.pump(Some(Duration::ZERO)).unwrap())
            .filter_map(|event| match event {
                pixel_core::EngineEvent::Drag { phase, offset, .. } => Some((phase, offset)),
                _ => None,
            })
            .collect()
    };
    use pixel_core::{DragPhase, MouseKind};

    handle.send(mouse(MouseKind::Down, 65));
    handle.send(mouse(MouseKind::Move, 120));
    handle.send(mouse(MouseKind::Up, 120));
    assert_eq!(drags(&mut engine), vec![(DragPhase::Start, Some(6)), (DragPhase::Move, None), (DragPhase::End, None)]);

    handle.send(mouse(MouseKind::Down, 15));
    handle.send(mouse(MouseKind::Move, 120));
    handle.send(mouse(MouseKind::Up, 120));
    assert_eq!(drags(&mut engine), vec![]);
    assert!(engine.comp.views[0].tree.doc_selection().is_some_and(|selection| !selection.is_collapsed()));
}

fn clicks_after_refocus(moves_after_focus: &[(i32, i32)]) -> usize {
    clicks_after_refocus_with(moves_after_focus, false)
}

fn clicks_after_refocus_with(moves_after_focus: &[(i32, i32)], focus_handled_first: bool) -> usize {
    let (mut engine, handle) = engine(12, 4, ColorTier::TrueColor);
    let button = Desc {
        key: Some("button".into()),
        clickable: true,
        style: Style { width: Dimension::Px(120.0), height: Dimension::Px(80.0), ..Style::default() },
        ..Desc::default()
    };
    engine.set_focus_click(true);
    show(&mut engine, column(vec![button]));
    handle.send(Event::Focus(false));
    handle.send(mouse_move(40, 30));
    engine.pump(Some(Duration::ZERO)).unwrap();
    std::thread::sleep(Duration::from_millis(200));
    handle.send(Event::Focus(true));
    let mut events = Vec::new();
    if focus_handled_first {
        events.extend(engine.pump(Some(Duration::ZERO)).unwrap());
    }
    for &(x, y) in moves_after_focus {
        handle.send(mouse_move(x, y));
    }
    events.extend(engine.pump(Some(Duration::ZERO)).unwrap());
    std::thread::sleep(Duration::from_millis(120));
    for _ in 0..4 {
        events.extend(engine.pump(Some(Duration::ZERO)).unwrap());
    }
    events.iter().filter(|e| matches!(e, pixel_core::EngineEvent::Click { .. })).count()
}

#[test]
fn refocus_without_a_click_replays_the_swallowed_click() {
    assert_eq!(clicks_after_refocus(&[]), 1);
}

#[test]
fn a_wobble_within_the_drift_limit_still_replays_the_click() {
    assert_eq!(clicks_after_refocus(&[(41, 31)]), 1);
    assert_eq!(clicks_after_refocus(&[(43, 30)]), 1, "exactly at the limit");
}

#[test]
fn refocus_by_hover_does_not_click() {
    assert_eq!(clicks_after_refocus(&[(50, 30), (60, 32)]), 0);
    assert_eq!(clicks_after_refocus(&[(44, 30)]), 0, "just past the limit");
}

#[test]
fn a_hover_reported_after_focus_was_handled_does_not_click() {
    assert_eq!(clicks_after_refocus_with(&[(50, 30), (60, 32)], true), 0);
    assert_eq!(clicks_after_refocus_with(&[], true), 1);
}
