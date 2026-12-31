use super::*;
use crate::desc::Desc;
use crate::device::Pointer;
use crate::text_input::{MARK_CHAR, Mark};
use crate::style::{Align, Edges, Inset, Paint, Position};

static FONT_BYTES: &[u8] =
    include_bytes!("../../../../assets/fonts/JetBrainsMono-Regular.ttf");

fn font() -> crate::fonts::Font {
    crate::fonts::Font::single(crate::face::FontFace::parse(FONT_BYTES).unwrap())
}

fn tree_of(window: (f32, f32), children: Vec<Desc>) -> Tree {
    let mut tree = Tree::new(window);
    tree.reconcile(Desc {
        children,
        ..Desc::default()
    });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    tree
}

fn decode_signal() -> std::sync::mpsc::Receiver<()> {
    let (tx, rx) = std::sync::mpsc::channel();
    crate::image_cache::set_waker(move || {
        let _ = tx.send(());
    });
    rx
}

fn wait_for_decode(signal: &std::sync::mpsc::Receiver<()>) {
    signal
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("decode never landed");
    assert!(crate::image_cache::drain_completed().landed);
}

#[test]
fn hit_click_prefers_the_topmost_clickable_and_falls_back_to_ancestors() {
    let tree = tree_of(
        (200.0, 100.0),
        vec![Desc {
            style: Style {
                width: Dimension::Px(200.0),
                height: Dimension::Px(100.0),
                padding: Edges::all(10.0),
                ..Style::default()
            },
            key: Some("outer".into()),
            clickable: true,
            children: vec![Desc {
                style: Style {
                    width: Dimension::Px(50.0),
                    height: Dimension::Px(50.0),
                    ..Style::default()
                },
                key: Some("inner".into()),
                clickable: true,
                ..Desc::default()
            }],
            ..Desc::default()
        }],
    );
    let hit = tree.hit_click(15.0, 15.0).unwrap();
    assert_eq!(tree.key_of(hit), Some("inner"));
    let hit = tree.hit_click(150.0, 50.0).unwrap();
    assert_eq!(tree.key_of(hit), Some("outer"));
    assert!(tree.hit_click(500.0, 500.0).is_none());
}

#[test]
fn pointer_shape_resolves_explicit_shapes_then_inputs_then_selectable_text() {
    let sized = |x: f32, w: f32| Style {
        position: Position::Absolute,
        inset: crate::style::Inset {
            left: Some(crate::style::InsetValue::Px(x)),
            top: Some(crate::style::InsetValue::Px(0.0)),
            ..Default::default()
        },
        width: Dimension::Px(w),
        height: Dimension::Px(40.0),
        ..Style::default()
    };
    let label = |selectable: bool| Desc {
        text: Some("label".into()),
        style: Style {
            selectable: Some(selectable),
            ..Style::default()
        },
        ..Desc::default()
    };
    let tree = tree_of(
        (500.0, 100.0),
        vec![
            Desc {
                style: Style {
                    pointer_shape: Some("pointer".into()),
                    ..sized(0.0, 100.0)
                },
                clickable: true,
                children: vec![label(true)],
                ..Desc::default()
            },
            Desc {
                style: sized(100.0, 100.0),
                children: vec![label(true)],
                ..Desc::default()
            },
            Desc {
                style: sized(200.0, 100.0),
                clickable: true,
                children: vec![label(true)],
                ..Desc::default()
            },
            Desc {
                style: sized(300.0, 100.0),
                children: vec![label(false)],
                ..Desc::default()
            },
            Desc {
                style: Style {
                    pointer_shape: Some("pointer".into()),
                    ..sized(400.0, 100.0)
                },
                children: vec![Desc {
                    style: Style {
                        width: Dimension::Px(100.0),
                        height: Dimension::Px(40.0),
                        ..Style::default()
                    },
                    input: Some(InputProps::default()),
                    ..Desc::default()
                }],
                ..Desc::default()
            },
        ],
    );
    assert_eq!(tree.pointer_shape_at(5.0, 5.0), "pointer");
    assert_eq!(tree.pointer_shape_at(105.0, 5.0), "text");
    assert_eq!(tree.pointer_shape_at(205.0, 5.0), "default");
    assert_eq!(tree.pointer_shape_at(305.0, 5.0), "default");
    assert_eq!(tree.pointer_shape_at(405.0, 5.0), "text");
    assert_eq!(tree.pointer_shape_at(150.0, 80.0), "default");
}

#[test]
fn the_hit_path_starts_at_the_topmost_node_and_skips_siblings_under_it() {
    let mut tree = Tree::new((200.0, 100.0));
    let bottom = tree.create(Props {
        style: Style {
            width: Dimension::Px(200.0),
            height: Dimension::Px(100.0),
            ..Style::default()
        },
        pointer_events: true,
        ..Props::default()
    });
    let top = tree.create(Props {
        style: Style {
            position: Position::Absolute,
            width: Dimension::Px(50.0),
            height: Dimension::Px(50.0),
            ..Style::default()
        },
        pointer_events: true,
        ..Props::default()
    });
    tree.append(tree.root(), bottom);
    tree.append(tree.root(), top);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.hit_path(10.0, 10.0), vec![top, tree.root()]);
    assert_eq!(tree.hit_path(100.0, 50.0), vec![bottom, tree.root()]);
}

#[test]
fn a_node_drawn_over_another_takes_its_place_on_the_hit_path() {
    let mut tree = Tree::new((200.0, 100.0));
    let page = tree.create(Props {
        style: Style {
            width: Dimension::Px(200.0),
            height: Dimension::Px(100.0),
            ..Style::default()
        },
        pointer_events: true,
        ..Props::default()
    });
    let canvas = tree.create(Props {
        style: Style {
            position: Position::Absolute,
            width: Dimension::Px(50.0),
            height: Dimension::Px(50.0),
            ..Style::default()
        },
        drag_events: true,
        ..Props::default()
    });
    tree.append(tree.root(), page);
    tree.append(tree.root(), canvas);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.hit_path(10.0, 10.0), vec![canvas, tree.root()]);
    assert_eq!(tree.hit_path(100.0, 50.0), vec![page, tree.root()]);
}

fn overlapped_by_a_later_sibling(spill: Style) -> (Tree, NodeId, NodeId) {
    let mut tree = Tree::new((200.0, 100.0));
    let block = |height| Style { width: Dimension::Px(200.0), height: Dimension::Px(height), flex_shrink: 0.0, ..Style::default() };
    let card = tree.create(Props { style: block(40.0), ..Props::default() });
    let spill = tree.create(Props { style: spill, clickable: true, ..Props::default() });
    let next = tree.create(Props { style: block(40.0), clickable: true, ..Props::default() });
    tree.append(tree.root(), card);
    tree.append(card, spill);
    tree.append(tree.root(), next);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    (tree, spill, next)
}

#[test]
fn an_absolute_child_stacks_above_a_later_normal_flow_sibling_of_its_parent() {
    let (tree, strip, next) = overlapped_by_a_later_sibling(Style {
        position: Position::Absolute,
        inset: Inset { top: Some(InsetValue::Px(30.0)), left: Some(InsetValue::Px(0.0)), ..Inset::default() },
        width: Dimension::Px(200.0),
        height: Dimension::Px(20.0),
        ..Style::default()
    });
    let card = tree.parent(strip).unwrap();
    assert_eq!(tree.hit_path(10.0, 45.0), vec![strip, card, tree.root()]);
    assert_eq!(tree.hit_path(10.0, 60.0), vec![next, tree.root()]);
    assert_eq!(tree.paint_children(tree.root()).collect::<Vec<_>>(), vec![card, next, strip]);
    assert!(tree.drawn_after(strip, next));
}

#[test]
fn a_normal_flow_child_that_overflows_its_parent_stays_under_a_later_sibling() {
    let (tree, spill, next) = overlapped_by_a_later_sibling(Style {
        width: Dimension::Px(200.0),
        height: Dimension::Px(60.0),
        flex_shrink: 0.0,
        ..Style::default()
    });
    let card = tree.parent(spill).unwrap();
    assert_eq!(tree.hit_path(10.0, 45.0), vec![next, tree.root()]);
    assert_eq!(tree.hit_path(10.0, 20.0), vec![spill, card, tree.root()]);
    assert_eq!(tree.paint_children(tree.root()).collect::<Vec<_>>(), vec![card, next]);
    assert!(!tree.drawn_after(spill, next));
}

fn overlapping(z: [i32; 3]) -> (Tree, [NodeId; 3]) {
    let mut tree = Tree::new((200.0, 100.0));
    let ids = z.map(|z_index| {
        let id = tree.create(Props {
            style: Style {
                position: Position::Absolute,
                z_index,
                inset: Inset { top: Some(InsetValue::Px(0.0)), left: Some(InsetValue::Px(0.0)), ..Inset::default() },
                width: Dimension::Px(100.0),
                height: Dimension::Px(50.0),
                ..Style::default()
            },
            clickable: true,
            ..Props::default()
        });
        tree.append(tree.root(), id);
        id
    });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    (tree, ids)
}

#[test]
fn z_index_paints_and_hit_tests_higher_positioned_nodes_above_later_ones() {
    let (tree, [high, low, mid]) = overlapping([2, 0, 1]);
    assert_eq!(tree.paint_children(tree.root()).collect::<Vec<_>>(), vec![low, mid, high]);
    assert_eq!(tree.hit_path(10.0, 10.0), vec![high, tree.root()]);
    assert!(tree.drawn_after(high, mid));
    assert!(tree.drawn_after(mid, low));
}

#[test]
fn equal_z_index_keeps_tree_order() {
    let (tree, [a, b, c]) = overlapping([1, 1, 0]);
    assert_eq!(tree.paint_children(tree.root()).collect::<Vec<_>>(), vec![c, a, b]);
    assert_eq!(tree.hit_path(10.0, 10.0), vec![b, tree.root()]);
}

#[test]
fn a_negative_z_index_paints_under_normal_flow_siblings() {
    let (mut tree, [under, _, _]) = overlapping([-1, 0, 0]);
    let flow = tree.create(Props {
        style: Style { width: Dimension::Px(200.0), height: Dimension::Px(100.0), ..Style::default() },
        clickable: true,
        ..Props::default()
    });
    tree.append(tree.root(), flow);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let order: Vec<NodeId> = tree.paint_children(tree.root()).collect();
    assert_eq!(&order[..2], &[under, flow]);
    assert!(tree.drawn_after(flow, under));
}

#[test]
fn a_sticky_header_with_a_higher_z_index_paints_over_sticky_rows_further_down() {
    let mut tree = Tree::new((200.0, 100.0));
    let sticky = |z_index| Style {
        position: Position::Sticky,
        z_index,
        inset: Inset { top: Some(InsetValue::Px(0.0)), ..Inset::default() },
        width: Dimension::Px(200.0),
        height: Dimension::Px(20.0),
        flex_shrink: 0.0,
        ..Style::default()
    };
    let header = tree.create(Props { style: sticky(1), ..Props::default() });
    let section = tree.create(Props { style: Style { flex_direction: FlexDirection::Column, ..Style::default() }, ..Props::default() });
    let row = tree.create(Props { style: sticky(0), ..Props::default() });
    tree.append(tree.root(), header);
    tree.append(tree.root(), section);
    tree.append(section, row);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.paint_children(tree.root()).collect::<Vec<_>>(), vec![section, row, header]);
    assert!(tree.drawn_after(header, row));
}

#[test]
fn z_index_only_orders_nodes_inside_the_same_stacking_ancestor() {
    let mut tree = Tree::new((200.0, 100.0));
    let absolute = |z_index| Style {
        position: Position::Absolute,
        z_index,
        inset: Inset { top: Some(InsetValue::Px(0.0)), left: Some(InsetValue::Px(0.0)), ..Inset::default() },
        width: Dimension::Px(100.0),
        height: Dimension::Px(50.0),
        ..Style::default()
    };
    let low = tree.create(Props { style: absolute(0), ..Props::default() });
    let inner = tree.create(Props { style: absolute(100), clickable: true, ..Props::default() });
    let top = tree.create(Props { style: absolute(1), clickable: true, ..Props::default() });
    tree.append(tree.root(), low);
    tree.append(low, inner);
    tree.append(tree.root(), top);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.hit_path(10.0, 10.0), vec![top, tree.root()]);
    assert!(tree.drawn_after(top, inner));
}

#[test]
fn nodes_that_ignore_the_pointer_let_it_through_to_what_is_under_them() {
    let mut tree = Tree::new((200.0, 100.0));
    let page = tree.create(Props {
        style: Style {
            width: Dimension::Px(200.0),
            height: Dimension::Px(100.0),
            pointer_shape: Some("pointer".into()),
            ..Style::default()
        },
        clickable: true,
        ..Props::default()
    });
    let fade = tree.create(Props {
        style: Style {
            position: Position::Absolute,
            width: Dimension::Px(50.0),
            height: Dimension::Px(50.0),
            hit_testable: Some(false),
            ..Style::default()
        },
        ..Props::default()
    });
    tree.append(tree.root(), page);
    tree.append(tree.root(), fade);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.hit_path(10.0, 10.0), vec![page, tree.root()]);
    assert_eq!(tree.hit_click(10.0, 10.0), Some(page));
    assert_eq!(tree.pointer_shape_at(10.0, 10.0), "pointer");
}

#[test]
fn the_hit_path_reaches_every_listener_above_the_target() {
    let mut tree = Tree::new((200.0, 100.0));
    let tab = tree.create(Props {
        style: Style {
            width: Dimension::Px(100.0),
            height: Dimension::Px(40.0),
            ..Style::default()
        },
        clickable: true,
        context_menu_events: true,
        ..Props::default()
    });
    let close = tree.create(Props {
        style: Style {
            width: Dimension::Px(20.0),
            height: Dimension::Px(20.0),
            ..Style::default()
        },
        clickable: true,
        ..Props::default()
    });
    tree.append(tree.root(), tab);
    tree.append(tab, close);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let menus = |x, y| tree.path_where(&tree.hit_path(x, y), |n| n.context_menu_events);
    assert_eq!(tree.hit_path(10.0, 10.0), vec![close, tab, tree.root()]);
    assert_eq!(menus(10.0, 10.0), vec![tab]);
    assert_eq!(menus(80.0, 30.0), vec![tab]);
    assert!(menus(150.0, 80.0).is_empty());
    assert_eq!(tree.path_where(&tree.hit_path(10.0, 10.0), |n| n.clickable), vec![close, tab]);
}

fn scroller(clickable_second: bool) -> Vec<Desc> {
    let block = |color: Color, clickable: bool, key: &str| Desc {
        style: Style {
            width: Dimension::Px(40.0),
            height: Dimension::Px(40.0),
            flex_shrink: 0.0,
            background: Some(Paint::Solid(color)),
            ..Style::default()
        },
        key: Some(key.into()),
        clickable,
        ..Desc::default()
    };
    vec![Desc {
        style: Style {
            flex_direction: FlexDirection::Column,
            width: Dimension::Px(40.0),
            height: Dimension::Px(40.0),
            overflow: Overflow::Scroll,
            ..Style::default()
        },
        key: Some("scroller".into()),
        children: vec![
            block([10, 0, 0, 255], false, "red"),
            block([0, 20, 0, 255], clickable_second, "green"),
        ],
        ..Desc::default()
    }]
}

#[test]
fn scroll_area_reports_overflowing_content() {
    let tree = tree_of((40.0, 40.0), scroller(false));
    let id = tree.find("scroller").unwrap();
    let area = tree.scroll_area(id).unwrap();
    assert_eq!(area.content_height, 80.0);
    assert_eq!(area.max_scroll(), 40.0);
    assert!(tree.scroll_area_at(5.0, 5.0).is_some());
    assert!(tree.scroll_area_at(100.0, 5.0).is_none());
}

#[test]
fn scrolled_out_children_do_not_take_clicks() {
    let tree = tree_of((40.0, 40.0), scroller(true));
    assert!(
        tree.hit_click(5.0, 35.0).is_none(),
        "second block starts below the viewport"
    );

    let mut tree = tree_of((40.0, 40.0), scroller(true));
    let id = tree.find("scroller").unwrap();
    tree.scroll_state_mut(id, Axis::Y).unwrap().position = 40.0;
    tree.invalidate(id, Invalidation::Place);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let hit = tree.hit_click(5.0, 35.0).unwrap();
    assert_eq!(
        tree.key_of(hit),
        Some("green"),
        "fully scrolled, second block fills the viewport"
    );
}

fn editor(initial: &str) -> Vec<Desc> {
    vec![Desc {
        style: Style {
            width: Dimension::Px(200.0),
            height: Dimension::Px(60.0),
            ..Style::default()
        },
        children: vec![Desc {
            style: Style {
                padding: Edges::all(4.0),
                ..Style::default()
            },
            key: Some("in".into()),
            input: Some(InputProps {
                initial: initial.into(),
                caret_color: [255, 0, 0, 255],
                selection_color: [0, 255, 0, 255],
                ..InputProps::default()
            }),
            ..Desc::default()
        }],
        ..Desc::default()
    }]
}

fn editor_with_caret(initial: &str, shape: CaretShape) -> Vec<Desc> {
    let mut desc = editor(initial);
    desc[0].children[0].input.as_mut().unwrap().caret_shape = shape;
    desc
}

#[test]
fn a_wrapping_row_moves_children_that_do_not_fit_onto_the_next_line() {
    let card = |key: &str| Desc {
        style: Style { width: Dimension::Px(120.0), height: Dimension::Px(30.0), ..Style::default() },
        key: Some(key.into()),
        ..Desc::default()
    };
    let row = |wrap| {
        vec![Desc {
            style: Style { width: Dimension::Px(200.0), flex_wrap: wrap, ..Style::default() },
            children: vec![card("a"), card("b")],
            ..Desc::default()
        }]
    };
    let wrapped = tree_of((300.0, 100.0), row(true));
    let (a, b) = (wrapped.rect(wrapped.find("a").unwrap()).unwrap(), wrapped.rect(wrapped.find("b").unwrap()).unwrap());
    assert_eq!((b.x, b.y), (a.x, a.y + 30.0), "the second card starts the next line");

    let single = tree_of((300.0, 100.0), row(false));
    let b = single.rect(single.find("b").unwrap()).unwrap();
    assert_eq!(b.y, 0.0, "without wrapping the cards share a line and shrink");
}

#[test]
fn a_block_caret_stays_on_the_line_when_the_input_is_only_as_wide_as_its_text() {
    let fonts = [font()];
    for text in ["", "test"] {
        let mut desc = editor_with_caret(text, CaretShape::Block);
        desc[0].style.align_items = Some(Align::Start);
        let tree = tree_of((200.0, 60.0), desc);
        let id = tree.find("in").unwrap();
        let geometry = tree.input_geometry(id).unwrap();
        let end = geometry.caret_rect(text, &[], text.len(), &fonts);
        assert_eq!(end.y, geometry.origin.1, "caret after {text:?} stays on its line");
    }
}

#[test]
fn a_bar_caret_after_text_that_fills_its_row_stays_inside_the_input() {
    let fonts = [font()];
    let advance = crate::text_metrics::measure_text(&fonts[0], "a", 16.0);
    for nudge in [0.0, 0.2, 0.4] {
        let width = 8.0 + (12.0 * advance).floor() + nudge;
        let mut desc = editor_with_caret("", CaretShape::Bar);
        desc[0].style.width = Dimension::Px(width);
        desc[0].children[0].style.width = Dimension::Px(width);
        let tree = tree_of((400.0, 300.0), desc);
        let id = tree.find("in").unwrap();
        let rect = tree.rect(id).unwrap();
        let geometry = tree.input_geometry(id).unwrap();
        let text = "a".repeat(12);
        assert_eq!(geometry.caret_rect(&text, &[], 11, &fonts).y, geometry.origin.1, "the row holds all 12 characters at width {width}");
        let end = geometry.caret_rect(&text, &[], 12, &fonts);
        assert_eq!(end.y, geometry.origin.1);
        assert!(end.x + end.w <= rect.x + rect.w - 4.0, "caret {end:?} stays inside {rect:?}");
    }
}

#[test]
fn a_block_caret_at_the_end_of_a_full_row_stays_inside_a_padded_input() {
    let fonts = [font()];
    let full = "yeah make a pr so that errors will show properly thats first step, okay";
    for step in 0..40 {
        let width = 150.0 + step as f32 * 1.37;
        for n in 1..=full.len() {
            let text = &full[..n];
            let mut desc = editor_with_caret(text, CaretShape::Block);
            desc[0].style.width = Dimension::Px(width);
            desc[0].style.height = Dimension::Auto;
            desc[0].style.flex_direction = FlexDirection::Column;
            let tree = tree_of((400.0, 300.0), desc);
            let id = tree.find("in").unwrap();
            let rect = tree.rect(id).unwrap();
            let caret = tree.input_geometry(id).unwrap().caret_rect(text, &[], n, &fonts);
            assert!(caret.y + caret.h <= rect.y + rect.h - 4.0 + 0.5, "caret after {text:?} at width {width} falls below the input: {caret:?} in {rect:?}");
        }
    }
}

#[test]
fn a_bar_caret_after_spaces_that_pass_a_full_row_starts_the_next_row() {
    let fonts = [font()];
    let line = line_height(&fonts[0], 16.0);
    let advance = crate::text_metrics::measure_text(&fonts[0], "a", 16.0);
    let laid_out = |text: &str| {
        let mut desc = editor_with_caret(text, CaretShape::Bar);
        desc[0].style.width = Dimension::Px(8.0 + (12.0 * advance).ceil());
        desc[0].style.height = Dimension::Auto;
        desc[0].style.flex_direction = FlexDirection::Column;
        let tree = tree_of((400.0, 300.0), desc);
        let id = tree.find("in").unwrap();
        (tree.rect(id).unwrap(), tree.input_geometry(id).unwrap())
    };
    let full = "a".repeat(12);
    let (row, geometry) = laid_out(&full);
    assert_eq!(geometry.caret_rect(&full, &[], 12, &fonts).y, geometry.origin.1, "a full row keeps the caret");
    for spaces in 1..=4 {
        let text = format!("{full}{}", " ".repeat(spaces));
        let (rect, geometry) = laid_out(&text);
        let caret = geometry.caret_rect(&text, &[], text.len(), &fonts);
        assert_eq!((caret.x, caret.y), (geometry.origin.0, geometry.origin.1 + line), "after {spaces} spaces");
        assert!((rect.h - row.h - line).abs() < 1.5, "the input grows by one row: {rect:?} from {row:?}");
        assert_eq!(geometry.offset_at(&text, &[], (caret.x + 1.0, caret.y + line / 2.0), &fonts), text.len(), "a click on the new row lands at the end");
    }
    let (rect, _) = laid_out(&format!("{full} b"));
    assert!((rect.h - row.h - line).abs() < 1.5, "a letter after the space uses the same row");
}

#[test]
fn a_block_caret_with_no_reserved_row_stays_at_the_end_of_its_row() {
    let fonts = [font()];
    let text = "aaaa";
    let advance = crate::text_metrics::measure_text(&fonts[0], "a", 16.0);
    let room = 5.0 * advance - 0.5;
    let geometry = InputGeometry {
        origin: (0.0, 0.0),
        font: 0,
        px: 16.0,
        caret: CaretShape::Block,
        max_width: Some(room),
        height: line_height(&fonts[0], 16.0),
    };
    let caret = geometry.caret_rect(text, &[], text.len(), &fonts);
    assert_eq!(caret.y, 0.0);
    assert!(caret.x + caret.w <= room, "{caret:?} fits in {room}");
}

#[test]
fn styled_runs_leave_room_for_a_mark_and_carry_it() {
    let fonts = [font()];
    let text = format!("ab{MARK_CHAR}cd");
    let after_mark = 2 + MARK_CHAR.len_utf8();
    let span = |start: usize, end: usize| TextSpan { start, end, color: [1, 2, 3, 255], ..TextSpan::default() };
    let mut tree = Tree::new((400.0, 100.0));
    let holder = tree.create(Props {
        style: Style {
            width: Dimension::Px(400.0),
            height: Dimension::Px(100.0),
            ..Style::default()
        },
        ..Props::default()
    });
    tree.append(tree.root(), holder);
    let label = tree.create(Props {
        text: Some(text.clone()),
        marks: vec![(7, 2)],
        spans: vec![span(0, 2), span(2, after_mark), span(after_mark, text.len())],
        ..Props::default()
    });
    tree.append(holder, label);
    let widget = tree.create(Props {
        style: Style {
            width: Dimension::Px(40.0),
            height: Dimension::Px(10.0),
            ..Style::default()
        },
        mark: Some(7),
        ..Props::default()
    });
    tree.append(label, widget);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);

    fn texts(item: &crate::scene::Item, out: &mut Vec<crate::scene::Text>) {
        for op in item.ops.iter().chain(&item.inner).chain(&item.after) {
            if let crate::scene::Op::Text(text) = op {
                out.push(text.clone());
            }
        }
        for child in &item.children {
            texts(child, out);
        }
    }
    let scene = crate::record::record_scene(&tree, &fonts);
    let mut runs = Vec::new();
    texts(&scene.root, &mut runs);
    let run = |wanted: &str| runs.iter().find(|run| run.text == wanted).unwrap_or_else(|| panic!("no run {wanted:?} in {runs:?}"));
    let ab = run("ab");
    let marked = run(&MARK_CHAR.to_string());
    let cd = run("cd");
    assert_eq!(marked.width, 40.0, "the mark's run is as wide as the widget");
    assert_eq!(marked.marks, vec![Mark { id: 7, offset: 0, advance: 40.0, data: None }], "the run carries the mark at its own offset");
    assert!((cd.x - (ab.x + ab.width + 40.0)).abs() < 0.01, "text after the mark starts past the widget: {} vs {}", cd.x, ab.x + ab.width + 40.0);
    let rect = tree.rect(widget).unwrap();
    assert!((rect.x - marked.x).abs() < 0.5, "the widget sits where its run starts: {} vs {}", rect.x, marked.x);
}

#[test]
fn a_block_caret_on_a_mark_is_as_wide_as_the_mark() {
    let fonts = [font()];
    let marks = [Mark { id: 1, offset: 1, advance: 40.0, data: None }];
    let text = format!("a{MARK_CHAR}b");
    let geometry = InputGeometry {
        origin: (0.0, 0.0),
        font: 0,
        px: 16.0,
        caret: CaretShape::Block,
        max_width: None,
        height: f32::INFINITY,
    };
    assert_eq!(geometry.caret_rect(&text, &marks, 1, &fonts).w, 40.0);
}

#[test]
fn inputs_with_lines_report_wrapped_ranges_when_layout_changes() {
    let text = "the quick brown fox jumps over the lazy dog again and again";
    let wrapping = |lines: bool| {
        let mut children = editor(text);
        let input = &mut children[0].children[0];
        input.style.wrap = true;
        input.input.as_mut().unwrap().lines = lines;
        children
    };
    let mut registry = crate::fonts::FontRegistry::bundled();
    let mut tree = tree_of((200.0, 60.0), wrapping(true));
    let id = tree.find("in").unwrap();

    let changes = tree.take_line_changes(&registry);
    assert_eq!(changes.len(), 1);
    let (node, lines) = &changes[0];
    assert_eq!(*node, id);
    assert!(lines.len() > 1);
    assert_eq!(lines[0].start, 0);
    assert_eq!(lines.last().unwrap().end, text.len());
    assert!(lines.windows(2).all(|pair| pair[0].end == pair[1].start));
    assert!(tree.take_line_changes(&registry).is_empty());

    tree.edit_input(id, |input| input.replace_all("short"));
    tree.flush_layout(&mut registry, 16.0);
    assert_eq!(tree.take_line_changes(&registry), vec![(id, vec![0..5])]);

    tree.reconcile(Desc {
        children: wrapping(false),
        ..Desc::default()
    });
    tree.flush_layout(&mut registry, 16.0);
    tree.edit_input(id, |input| input.replace_all("changed again"));
    assert!(tree.take_line_changes(&registry).is_empty());
}

#[test]
fn reported_lines_follow_a_rebuilt_font() {
    let mut children = editor("the quick brown fox jumps over the lazy dog");
    let input = &mut children[0].children[0];
    input.style.wrap = true;
    input.input.as_mut().unwrap().lines = true;
    let mut tree = tree_of((200.0, 60.0), children);
    let id = tree.find("in").unwrap();
    assert_eq!(tree.take_line_changes(&crate::fonts::FontRegistry::bundled()).len(), 1);
    let rebuilt = crate::fonts::FontRegistry::bundled();
    let changes = tree.take_line_changes(&rebuilt);
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].0, id);
}

#[test]
fn reported_lines_wrap_at_the_snapped_width_that_is_drawn() {
    let text = "abcdefghij";
    let mut tree = Tree::new((80.0, 32.0));
    tree.set_lattice((8.0, 16.0));
    tree.reconcile(Desc {
        children: vec![Desc {
            style: Style {
                width: Dimension::Percent(0.45),
                wrap: true,
                ..Style::default()
            },
            key: Some("in".into()),
            input: Some(InputProps {
                initial: text.into(),
                lines: true,
                ..InputProps::default()
            }),
            ..Desc::default()
        }],
        ..Desc::default()
    });
    let mut registry = crate::fonts::FontRegistry::bundled();
    tree.flush_layout(&mut registry, 16.0);
    let id = tree.find("in").unwrap();
    let laid = tree.taffy.layout(tree.node(id).taffy).unwrap().size.width;
    let drawn = tree.get(id).unwrap().abs.w;
    assert!(drawn > laid);
    let font = &registry[tree.node(id).resolved.font.min(registry.len() - 1)];
    let px = tree.node(id).resolved.px;
    let expected = crate::wrap::wrap_lines(text, font, px, Some(drawn + crate::wrap::WRAP_SLACK), &[]);
    let unsnapped = crate::wrap::wrap_lines(text, font, px, Some(laid + crate::wrap::WRAP_SLACK), &[]);
    assert_ne!(expected, unsnapped);
    assert_eq!(tree.take_line_changes(&registry), vec![(id, expected)]);
}

#[test]
fn input_submit_prop_tracks_updates() {
    let mut tree = tree_of((200.0, 60.0), editor("hello"));
    let id = tree.find("in").unwrap();
    assert!(!tree.get(id).unwrap().input.as_ref().unwrap().submit);

    let mut children = editor("hello");
    children[0].children[0].input.as_mut().unwrap().submit = true;
    tree.reconcile(Desc {
        children,
        ..Desc::default()
    });
    let id = tree.find("in").unwrap();
    assert!(tree.get(id).unwrap().input.as_ref().unwrap().submit);
}

#[test]
fn scroll_reveal_targets_the_nearest_edge() {
    let tree = tree_of((40.0, 40.0), scroller(false));
    let area = ScrollArea {
        node: tree.find("scroller").unwrap(),
        rect: PxRect {
            x: 0.0,
            y: 100.0,
            w: 100.0,
            h: 50.0,
        },
        content_height: 500.0,
        offset: 20.0,
    };
    let rect = |y: f32| PxRect {
        x: 0.0,
        y,
        w: 2.0,
        h: 10.0,
    };
    assert_eq!(area.target_to_reveal(rect(90.0), 20.0, 0.0), Some(10.0));
    assert_eq!(area.target_to_reveal(rect(110.0), 20.0, 0.0), None);
    assert_eq!(area.target_to_reveal(rect(160.0), 20.0, 0.0), Some(40.0));
    assert_eq!(area.target_to_reveal(rect(110.0), 20.0, 15.0), Some(15.0));
}

#[test]
fn text_leaves_size_the_layout_and_relayout_when_text_changes() {
    let mut tree = tree_of(
        (400.0, 100.0),
        vec![Desc {
            key: Some("label".into()),
            text: Some("hi".into()),
            ..Desc::default()
        }],
    );
    let id = tree.find("label").unwrap();
    let before = tree.rect(id).unwrap();
    assert!(before.w > 0.0 && before.h > 0.0);
    tree.reconcile(Desc {
        children: vec![Desc {
            key: Some("label".into()),
            text: Some("hello there, much longer".into()),
            ..Desc::default()
        }],
        ..Desc::default()
    });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let after = tree.rect(id).unwrap();
    assert!(after.w > before.w, "{} > {}", after.w, before.w);
}

#[test]
fn reconcile_reuses_keyed_nodes_and_preserves_input_state() {
    let item = |key: &str| Desc {
        key: Some(key.into()),
        input: Some(InputProps {
            initial: format!("initial-{key}"),
            ..InputProps::default()
        }),
        ..Desc::default()
    };
    let mut tree = tree_of((400.0, 100.0), vec![item("a"), item("b")]);
    let a = tree.find("a").unwrap();
    tree.input_mut(a).unwrap().insert(" typed");
    tree.sync_input_text(a);

    // Reorder: b first. The keyed node must survive with its edits.
    tree.reconcile(Desc {
        children: vec![item("b"), item("a")],
        ..Desc::default()
    });
    assert_eq!(tree.find("a"), Some(a), "node reused, not recreated");
    assert_eq!(tree.input_text(a), Some("initial-a typed"));
    let root = tree.root();
    assert_eq!(tree.children(root).len(), 2);
    assert_eq!(tree.key_of(tree.children(root)[0]), Some("b"));
}

#[test]
fn reconcile_drops_nodes_missing_from_the_description() {
    let label = |key: &str| Desc {
        key: Some(key.into()),
        text: Some(key.into()),
        ..Desc::default()
    };
    let mut tree = tree_of((400.0, 100.0), vec![label("a"), label("b"), label("c")]);
    let b = tree.find("b").unwrap();
    tree.reconcile(Desc {
        children: vec![label("a"), label("c")],
        ..Desc::default()
    });
    assert!(tree.find("b").is_none());
    assert!(!tree.contains(b), "stale ids are dead");
    assert_eq!(tree.children(tree.root()).len(), 2);
}

#[test]
fn removed_ids_stay_dead_after_slot_reuse() {
    let mut tree = Tree::new((100.0, 100.0));
    let a = tree.create(Props::default());
    tree.append(tree.root(), a);
    tree.remove(a);
    let b = tree.create(Props::default());
    tree.append(tree.root(), b);
    assert!(!tree.contains(a), "generation bump kills the old id");
    assert!(tree.contains(b));
}

#[test]
fn queries_between_removal_and_flush_skip_dead_ids() {
    let mut tree = tree_of(
        (100.0, 100.0),
        vec![Desc {
            style: Style {
                width: Dimension::Px(100.0),
                height: Dimension::Px(100.0),
                overflow: Overflow::Scroll,
                ..Style::default()
            },
            key: Some("gone".into()),
            clickable: true,
            ..Desc::default()
        }],
    );
    tree.reconcile(Desc::default());
    // No flush yet: the paint lists still hold the removed id.
    assert!(tree.hit_click(50.0, 50.0).is_none());
    assert_eq!(tree.hit_path(50.0, 50.0), vec![tree.root()]);
    assert!(tree.hit_target(50.0, 50.0).is_none());
    assert!(tree.scroll_area_at(50.0, 50.0).is_none());
}

#[test]
fn percent_inset_anchors_to_the_parent_edge() {
    let tree = tree_of(
        (100.0, 100.0),
        vec![Desc {
            style: Style {
                margin: Edges {
                    left: 10.0,
                    top: 50.0,
                    ..Edges::default()
                },
                width: Dimension::Px(20.0),
                height: Dimension::Px(10.0),
                ..Style::default()
            },
            key: Some("trigger".into()),
            children: vec![Desc {
                style: Style {
                    position: Position::Absolute,
                    inset: crate::style::Inset {
                        left: Some(crate::style::InsetValue::Px(0.0)),
                        bottom: Some(crate::style::InsetValue::Percent(1.0)),
                        ..crate::style::Inset::default()
                    },
                    width: Dimension::Px(30.0),
                    height: Dimension::Px(40.0),
                    ..Style::default()
                },
                key: Some("menu".into()),
                ..Desc::default()
            }],
            ..Desc::default()
        }],
    );
    let rect = tree.rect(tree.find("menu").unwrap()).unwrap();
    assert_eq!(
        (rect.x, rect.y, rect.w, rect.h),
        (10.0, 10.0, 30.0, 40.0),
        "bottom: 100% puts the menu's bottom edge at the trigger's top"
    );
}

#[test]
fn outside_click_targets_report_flagged_nodes_not_containing_the_point() {
    let mut tree = Tree::new((100.0, 100.0));
    let id = tree.create(Props {
        style: Style {
            position: Position::Absolute,
            inset: crate::style::Inset::top_left(30.0, 40.0),
            width: Dimension::Px(20.0),
            height: Dimension::Px(10.0),
            ..Style::default()
        },
        outside_click_events: true,
        ..Props::default()
    });
    tree.append(tree.root(), id);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert!(tree.outside_click_targets(35.0, 45.0).is_empty());
    assert_eq!(tree.outside_click_targets(5.0, 5.0), vec![id]);
}

#[test]
fn overlays_occlude_inputs_from_clicks() {
    let mut children = editor("hello");
    children[0].style.overflow = Overflow::Scroll;
    children.push(Desc {
        style: Style {
            position: Position::Absolute,
            inset: crate::style::Inset::top_left(10.0, 10.0),
            width: Dimension::Px(40.0),
            height: Dimension::Px(20.0),
            ..Style::default()
        },
        key: Some("overlay".into()),
        clickable: true,
        ..Desc::default()
    });
    let tree = tree_of((200.0, 60.0), children);
    let overlay = tree.find("overlay").unwrap();
    let input = tree.find("in").unwrap();
    assert_eq!(tree.hit_target(15.0, 15.0), Some(HitTarget::Click(overlay)));
    assert_eq!(tree.hit_target(8.0, 8.0), Some(HitTarget::Input(input)));
    // Past the text but inside the scroll viewport: still the input.
    assert_eq!(tree.hit_target(150.0, 50.0), Some(HitTarget::Input(input)));
}

#[test]
fn dropping_input_props_clears_focus() {
    let mut tree = tree_of((200.0, 60.0), editor("hello"));
    let id = tree.find("in").unwrap();
    tree.set_focus(Some(id));
    assert_eq!(tree.focus(), Some(id));
    tree.update(
        id,
        Props {
            key: Some("in".into()),
            text: Some("plain".into()),
            ..Props::default()
        },
    );
    assert_eq!(tree.focus(), None, "focus cannot point at a non-input");
}

#[test]
fn shrinking_content_clamps_the_scroll_position() {
    let mut tree = tree_of((40.0, 40.0), scroller(false));
    let id = tree.find("scroller").unwrap();
    let state = tree.scroll_state_mut(id, Axis::Y).unwrap();
    state.position = 40.0;
    state.set_target(40.0);
    tree.invalidate(id, Invalidation::Place);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.scroll_state(id, Axis::Y).unwrap().position, 40.0);

    // Drop the second block: content now fits, so scroll snaps to 0.
    let mut desc = scroller(false);
    desc[0].children.truncate(1);
    tree.reconcile(Desc {
        children: desc,
        ..Desc::default()
    });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let state = tree.scroll_state(id, Axis::Y).unwrap();
    assert_eq!(state.position, 0.0);
    assert_eq!(state.target, 0.0);
}

#[test]
fn hidden_nodes_zero_their_rects() {
    let mut tree = tree_of(
        (100.0, 100.0),
        vec![Desc {
            style: Style {
                width: Dimension::Px(50.0),
                height: Dimension::Px(50.0),
                ..Style::default()
            },
            key: Some("panel".into()),
            ..Desc::default()
        }],
    );
    let id = tree.find("panel").unwrap();
    assert_eq!(tree.rect(id).unwrap().w, 50.0);
    let mut props = Props {
        key: Some("panel".into()),
        hidden: true,
        ..Props::default()
    };
    props.style.width = Dimension::Px(50.0);
    props.style.height = Dimension::Px(50.0);
    tree.update(id, props);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.rect(id), Some(PxRect::ZERO));
}

#[test]
fn scroll_range_follows_content_height_and_no_overflow_hides_the_bar() {
    let virtual_list = |content_height: Option<f32>| {
        vec![Desc {
            style: Style {
                width: Dimension::Px(100.0),
                height: Dimension::Px(200.0),
                overflow: Overflow::Scroll,
                ..Style::default()
            },
            key: Some("virtual".into()),
            content_height,
            children: vec![Desc {
                style: Style {
                    height: Dimension::Px(30.0),
                    flex_shrink: 0.0,
                    ..Style::default()
                },
                ..Desc::default()
            }],
            ..Desc::default()
        }]
    };
    let mut tree = tree_of((100.0, 200.0), virtual_list(None));
    let id = tree.find("virtual").unwrap();
    assert!(tree.scrollbar_rects(id, Axis::Y).is_none(), "no overflow, no bar");

    tree.reconcile(Desc {
        children: virtual_list(Some(800.0)),
        ..Desc::default()
    });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(
        tree.scroll_max(id, Axis::Y),
        600.0,
        "virtual height wins over measured"
    );

    let rects = tree.scrollbar_rects(id, Axis::Y).unwrap();
    let expected_thumb = rects.track.h * 200.0 / 800.0;
    assert!(
        (rects.thumb.h - expected_thumb).abs() < 0.5,
        "thumb is viewport/content of the track: {} vs {expected_thumb}",
        rects.thumb.h
    );
    assert_eq!(
        rects.thumb.y, rects.track.y,
        "unscrolled thumb sits at the top"
    );

    tree.scroll_state_mut(id, Axis::Y).unwrap().position = 600.0;
    let rects = tree.scrollbar_rects(id, Axis::Y).unwrap();
    assert!(
        (rects.thumb.y + rects.thumb.h - (rects.track.y + rects.track.h)).abs() < 0.5,
        "fully scrolled thumb reaches the bottom"
    );
    assert_eq!(
        tree.scroll_pos_for_thumb(id, Axis::Y, rects.track.y).unwrap(),
        0.0,
        "thumb position maps back to scroll offsets"
    );
}

#[test]
fn text_that_ellipsizes_shrinks_in_a_row_and_other_text_holds_its_width() {
    let long = "Bash(cd ~/terminal-projects/pixelcode && pnpm typecheck && pnpm build)";
    let line = |key: &str, ellipsis: Option<crate::style::Ellipsis>, min_width: Dimension| Desc {
        style: Style {
            flex_direction: FlexDirection::Row,
            width: Dimension::Px(100.0),
            overflow: Overflow::Hidden,
            ..Style::default()
        },
        children: vec![Desc { text: Some(long.into()), key: Some(key.into()), style: Style { wrap: false, ellipsis, min_width, ..Style::default() }, ..Desc::default() }],
        ..Desc::default()
    };
    let tree = tree_of(
        (400.0, 200.0),
        vec![
            line("cut", Some(crate::style::Ellipsis::default()), Dimension::Auto),
            line("plain", None, Dimension::Auto),
            line("floor", Some(crate::style::Ellipsis::default()), Dimension::Px(150.0)),
        ],
    );
    let width = |key: &str| tree.rect(tree.find(key).unwrap()).unwrap().w;
    assert_eq!(width("cut"), 100.0);
    assert!(width("plain") > 100.0, "text without an ellipsis keeps its whole width");
    assert_eq!(width("floor"), 150.0, "an explicit minWidth still holds");
}

#[test]
fn wrapped_text_grows_taller_as_width_shrinks() {
    let label = |width: f32| {
        vec![Desc {
            style: Style {
                width: Dimension::Px(width),
                align_items: Some(Align::Start),
                ..Style::default()
            },
            children: vec![Desc {
                key: Some("p".into()),
                text: Some("several words that will need to wrap around".into()),
                ..Desc::default()
            }],
            ..Desc::default()
        }]
    };
    let wide = tree_of((400.0, 400.0), label(380.0));
    let narrow = tree_of((400.0, 400.0), label(120.0));
    let wide_h = wide.rect(wide.find("p").unwrap()).unwrap().h;
    let narrow_h = narrow.rect(narrow.find("p").unwrap()).unwrap().h;
    assert!(
        narrow_h >= wide_h * 2.0 - 0.5,
        "narrow wraps to more lines: {narrow_h} vs {wide_h}"
    );

    let mut nowrap = label(120.0);
    nowrap[0].children[0].style.wrap = false;
    let pre = tree_of((400.0, 400.0), nowrap);
    let pre_h = pre.rect(pre.find("p").unwrap()).unwrap().h;
    assert!(
        pre_h < wide_h,
        "wrap: false keeps one logical line: {pre_h} vs {wide_h}"
    );
}

#[test]
fn soft_wrapped_input_maps_offsets_through_wrap_boundaries() {
    let mut editor = editor("alpha beta gamma delta epsilon zeta");
    editor[0].style.width = Dimension::Px(120.0);
    editor[0].children[0].style.width = Dimension::Px(120.0);
    let tree = tree_of((400.0, 300.0), editor);
    let id = tree.find("in").unwrap();
    let geometry = tree.input_geometry(id).unwrap();
    let width = geometry.max_width.expect("wrapping on by default");
    assert!(width <= 120.0);

    let fonts = [font()];
    let text = "alpha beta gamma delta epsilon zeta";
    let last = geometry.caret_rect(text, &[], text.len(), &fonts);
    let first = geometry.caret_rect(text, &[], 0, &fonts);
    assert!(
        last.y > first.y,
        "caret wraps to later visual lines: {} > {}",
        last.y,
        first.y
    );
    let round_trip = geometry.offset_at(text, &[], (last.x + 0.1, last.y + 1.0), &fonts);
    assert_eq!(round_trip, text.len(), "click maps back through the wrap");
}

#[test]
fn flex_basis_zero_keeps_siblings_stable_as_text_grows() {
    let build = |text: &str, basis: Dimension| {
        vec![
            Desc {
                style: Style {
                    width: Dimension::Px(200.0),
                    ..Style::default()
                },
                key: Some("side".into()),
                ..Desc::default()
            },
            Desc {
                style: Style {
                    flex_grow: 1.0,
                    flex_basis: basis,
                    overflow: Overflow::Hidden,
                    ..Style::default()
                },
                children: vec![Desc {
                    text: Some(text.into()),
                    ..Desc::default()
                }],
                ..Desc::default()
            },
        ]
    };
    let long = "no spaces here just one enormous line of text ".repeat(40);

    let tree = tree_of((800.0, 200.0), build(&long, Dimension::Px(0.0)));
    let side = tree.rect(tree.find("side").unwrap()).unwrap();
    assert_eq!(side.w, 200.0, "flex: 1 sibling never squeezes the sidebar");

    let tree = tree_of((800.0, 200.0), build(&long, Dimension::Auto));
    let side = tree.rect(tree.find("side").unwrap()).unwrap();
    assert!(
        side.w < 200.0,
        "basis auto grows with content and squeezes: {}",
        side.w
    );
}

fn label_items(a: &str, b: &str) -> Vec<Desc> {
    vec![
        Desc {
            key: Some("a".into()),
            text: Some(a.into()),
            ..Desc::default()
        },
        Desc {
            key: Some("b".into()),
            text: Some(b.into()),
            ..Desc::default()
        },
    ]
}

fn labels(a: &str, b: &str) -> Vec<Desc> {
    vec![Desc {
        style: Style {
            flex_direction: FlexDirection::Column,
            align_items: Some(Align::Start),
            ..Style::default()
        },
        children: label_items(a, b),
        ..Desc::default()
    }]
}

fn point_at(tree: &Tree, id: NodeId, offset: usize, fonts: &[crate::fonts::Font]) -> (f32, f32) {
    let geometry = tree.text_geometry(id).unwrap();
    let text = tree.text_of(id).unwrap();
    let rect = geometry.caret_rect(text, &[], offset, fonts);
    (rect.x + 0.1, rect.y + 1.0)
}

#[test]
fn doc_selection_spans_text_nodes_in_document_order() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("first line", "second line"));
    let a = tree.find("a").unwrap();
    let b = tree.find("b").unwrap();
    assert!(tree.doc_select_down(point_at(&tree, a, 6, &fonts), Pointer::Precise, &fonts));
    tree.doc_select_drag(point_at(&tree, b, 6, &fonts), &fonts);
    tree.doc_select_up();
    assert_eq!(tree.doc_selection_range(a), Some(6..10));
    assert_eq!(tree.doc_selection_range(b), Some(0..6));
    assert_eq!(tree.doc_selected_text().as_deref(), Some("line\nsecond"));
    assert!(
        tree.doc_selection_blocks(&fonts).is_empty(),
        "no bands without a unified ancestor"
    );

    assert!(tree.doc_select_down(point_at(&tree, b, 6, &fonts), Pointer::Precise, &fonts));
    tree.doc_select_drag(point_at(&tree, a, 6, &fonts), &fonts);
    assert_eq!(tree.doc_selection_range(a), Some(6..10), "backwards drag");
    assert_eq!(tree.doc_selection_range(b), Some(0..6));
}

#[test]
fn a_click_on_text_places_the_caret_without_putting_the_whole_tree_in_paint_order() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("foo bar baz", "x"));
    let a = tree.find("a").unwrap();
    tree.order_stale = true;
    tree.doc_collapse();
    assert!(tree.doc_select_down_near((399.0, 199.0), Pointer::Precise, &fonts), "a click below the text starts at its end");
    assert!(tree.doc_select_down(point_at(&tree, a, 5, &fonts), Pointer::Precise, &fonts));
    assert!(tree.order_stale);
    tree.doc_select_drag(point_at(&tree, a, 9, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("ar b"));
}

fn cell_center(tree: &Tree, id: NodeId, index: usize, fonts: &[crate::fonts::Font]) -> (f32, f32) {
    let geometry = tree.text_geometry(id).unwrap();
    let text = tree.text_of(id).unwrap();
    let left = geometry.caret_rect(text, &[], index, fonts);
    let right = geometry.caret_rect(text, &[], index + 1, fonts);
    ((left.x + right.x) / 2.0 + 0.25, left.y + left.h / 2.0)
}

#[test]
fn a_cell_drag_forward_includes_the_character_it_started_on() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("select these words", "x"));
    let a = tree.find("a").unwrap();
    assert!(tree.doc_select_down(cell_center(&tree, a, 0, &fonts), Pointer::Coarse, &fonts));
    tree.doc_select_drag(cell_center(&tree, a, 5, &fonts), &fonts);
    tree.doc_select_up();
    assert_eq!(tree.doc_selected_text().as_deref(), Some("select"));
}

#[test]
fn a_cell_drag_backward_includes_the_character_it_ends_on() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("select these words", "x"));
    let a = tree.find("a").unwrap();
    assert!(tree.doc_select_down(cell_center(&tree, a, 5, &fonts), Pointer::Coarse, &fonts));
    tree.doc_select_drag(cell_center(&tree, a, 0, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("select"));
    let sel = tree.doc_selection().unwrap();
    assert_eq!((sel.anchor.offset, sel.focus.offset), (6, 0), "the anchor stays after the pressed character");
}

#[test]
fn a_cell_drag_across_text_nodes_includes_both_end_characters() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("first line", "second line"));
    let a = tree.find("a").unwrap();
    let b = tree.find("b").unwrap();
    assert!(tree.doc_select_down(cell_center(&tree, a, 6, &fonts), Pointer::Coarse, &fonts));
    tree.doc_select_drag(cell_center(&tree, b, 5, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("line\nsecond"));
    assert!(tree.doc_select_down(cell_center(&tree, b, 5, &fonts), Pointer::Coarse, &fonts));
    tree.doc_select_drag(cell_center(&tree, a, 6, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("line\nsecond"));
}

#[test]
fn a_cell_drag_back_onto_its_first_cell_selects_nothing() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("select these words", "x"));
    let a = tree.find("a").unwrap();
    let press = cell_center(&tree, a, 2, &fonts);
    assert!(tree.doc_select_down(press, Pointer::Coarse, &fonts));
    tree.doc_select_drag(cell_center(&tree, a, 4, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("lec"));
    tree.doc_select_drag(press, &fonts);
    assert_eq!(tree.doc_selected_text(), None);
}

#[test]
fn cell_clicks_place_the_caret_and_select_words_as_precise_clicks_do() {
    let fonts = [font()];
    for pointer in [Pointer::Precise, Pointer::Coarse] {
        let mut tree = tree_of((400.0, 200.0), labels("foo bar baz", "x"));
        let a = tree.find("a").unwrap();
        let point = cell_center(&tree, a, 5, &fonts);
        assert!(tree.doc_select_down(point, pointer, &fonts));
        tree.doc_select_up();
        let sel = tree.doc_selection().unwrap();
        assert!(sel.is_collapsed());
        assert_eq!(sel.focus.offset, 6, "{pointer:?}: a click at a character's middle places the caret after it");
        tree.doc_select_down(point, pointer, &fonts);
        assert_eq!(tree.doc_selected_text().as_deref(), Some("bar"), "{pointer:?}");
    }
}

#[test]
fn a_precise_drag_still_starts_at_the_nearest_edge() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("select these words", "x"));
    let a = tree.find("a").unwrap();
    assert!(tree.doc_select_down(cell_center(&tree, a, 0, &fonts), Pointer::Precise, &fonts));
    tree.doc_select_drag(cell_center(&tree, a, 5, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("elect"));
}

#[test]
fn chained_clicks_on_text_select_word_then_line() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("foo bar baz", "x"));
    let a = tree.find("a").unwrap();
    let point = point_at(&tree, a, 5, &fonts);
    assert!(tree.doc_select_down(point, Pointer::Precise, &fonts));
    assert_eq!(tree.doc_selection_range(a), None, "single click places");
    tree.doc_select_down(point, Pointer::Precise, &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("bar"));
    tree.doc_select_down(point, Pointer::Precise, &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("foo bar baz"));
}

#[test]
fn clickable_and_optout_subtrees_are_not_selectable() {
    let mut children = label_items("copy me", "label");
    children[1] = Desc {
        key: Some("button".into()),
        clickable: true,
        children: vec![Desc {
            key: Some("b".into()),
            text: Some("label".into()),
            ..Desc::default()
        }],
        ..Desc::default()
    };
    children.push(Desc {
        style: Style {
            selectable: Some(false),
            ..Style::default()
        },
        children: vec![Desc {
            key: Some("c".into()),
            text: Some("locked".into()),
            ..Desc::default()
        }],
        ..Desc::default()
    });
    let mut tree = tree_of((400.0, 200.0), children);
    let fonts = [font()];
    let a = tree.find("a").unwrap();
    let b = tree.find("b").unwrap();
    let c = tree.find("c").unwrap();
    let at = |tree: &Tree, id| point_at(tree, id, 1, &fonts);
    let p = at(&tree, a);
    assert_eq!(tree.hit_target(p.0, p.1), Some(HitTarget::Text(a)));
    let button = tree.find("button").unwrap();
    let p = at(&tree, b);
    assert_eq!(
        tree.hit_target(p.0, p.1),
        Some(HitTarget::Click(button)),
        "the clickable ancestor still owns the click"
    );
    assert!(
        tree.doc_select_down(p, Pointer::Precise, &fonts),
        "but its label still takes a selection gesture"
    );
    let p = at(&tree, c);
    assert_eq!(
        tree.hit_target(p.0, p.1),
        None,
        "selectable: false opts the subtree out"
    );
    assert!(!tree.doc_select_down(p, Pointer::Precise, &fonts));
}

#[test]
fn structural_changes_drop_the_doc_selection() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("first", "second"));
    let a = tree.find("a").unwrap();
    let b = tree.find("b").unwrap();
    tree.doc_select_down(point_at(&tree, a, 1, &fonts), Pointer::Precise, &fonts);
    tree.doc_select_drag(point_at(&tree, b, 3, &fonts), &fonts);
    assert!(tree.doc_selected_text().is_some());
    tree.remove(b);
    assert!(tree.doc_selection().is_none(), "endpoint removal clears");

    let mut tree = tree_of((400.0, 200.0), labels("first", "second"));
    let a = tree.find("a").unwrap();
    let b = tree.find("b").unwrap();
    tree.doc_select_down(point_at(&tree, a, 1, &fonts), Pointer::Precise, &fonts);
    tree.doc_select_drag(point_at(&tree, b, 3, &fonts), &fonts);
    tree.update(
        a,
        Props {
            key: Some("a".into()),
            text: Some("rewritten".into()),
            ..Props::default()
        },
    );
    assert!(tree.doc_selection().is_none(), "text change clears");
}

#[test]
fn appended_text_keeps_the_doc_selection() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("first", "second"));
    let a = tree.find("a").unwrap();
    let b = tree.find("b").unwrap();
    tree.doc_select_down(point_at(&tree, a, 1, &fonts), Pointer::Precise, &fonts);
    tree.doc_select_drag(point_at(&tree, b, 3, &fonts), &fonts);
    tree.doc_select_up();
    tree.update(
        b,
        Props {
            key: Some("b".into()),
            text: Some("second and more".into()),
            ..Props::default()
        },
    );
    assert_eq!(tree.doc_selected_text().as_deref(), Some("irst\nsec"));
}

#[test]
fn appended_text_inside_a_selection_drops_it() {
    let fonts = [font()];
    for backward in [false, true] {
        let mut tree = tree_of((400.0, 200.0), labels("first", "second"));
        let a = tree.find("a").unwrap();
        let b = tree.find("b").unwrap();
        let (from, to) = if backward { ((b, 3), (a, 1)) } else { ((a, 1), (b, 3)) };
        tree.doc_select_down(point_at(&tree, from.0, from.1, &fonts), Pointer::Precise, &fonts);
        tree.doc_select_drag(point_at(&tree, to.0, to.1, &fonts), &fonts);
        tree.doc_select_up();
        tree.update(
            a,
            Props {
                key: Some("a".into()),
                text: Some("first words".into()),
                ..Props::default()
            },
        );
        assert!(tree.doc_selection().is_none(), "backward: {backward}");
    }
}

#[test]
fn appended_text_keeps_a_drag_going() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("first", "x"));
    let a = tree.find("a").unwrap();
    tree.doc_select_down(point_at(&tree, a, 0, &fonts), Pointer::Precise, &fonts);
    tree.doc_select_drag(point_at(&tree, a, 2, &fonts), &fonts);
    tree.update(
        a,
        Props {
            key: Some("a".into()),
            text: Some("first words".into()),
            ..Props::default()
        },
    );
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert!(tree.doc_selecting());
    tree.doc_select_drag(point_at(&tree, a, 4, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("firs"));
}

#[test]
fn a_text_change_under_a_cell_drag_ends_the_drag() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("abc", "x"));
    let a = tree.find("a").unwrap();
    assert!(tree.doc_select_down(cell_center(&tree, a, 1, &fonts), Pointer::Coarse, &fonts));
    tree.update(
        a,
        Props {
            key: Some("a".into()),
            text: Some("ébc".into()),
            ..Props::default()
        },
    );
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    tree.doc_select_drag(cell_center(&tree, a, 3, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text(), None);
    assert!(!tree.doc_selecting());
}

#[test]
fn shift_arrows_extend_the_selection_across_nodes() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("ab", "cd"));
    let a = tree.find("a").unwrap();
    tree.doc_select_down(point_at(&tree, a, 2, &fonts), Pointer::Precise, &fonts);
    assert!(tree.doc_extend(false, Granularity::Char), "cross into b");
    assert!(tree.doc_extend(false, Granularity::Char));
    assert_eq!(tree.doc_selected_text().as_deref(), Some("c"));
    assert!(tree.doc_extend(true, Granularity::Char));
    assert!(
        tree.doc_extend(true, Granularity::Char),
        "cross back into a"
    );
    assert_eq!(tree.doc_selected_text(), None, "shrunk to the anchor");
    assert!(tree.doc_extend(true, Granularity::Word));
    assert_eq!(tree.doc_selected_text().as_deref(), Some("ab"));
}

#[test]
fn vertical_extension_crosses_into_the_next_node() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("one\ntwo", "three"));
    let a = tree.find("a").unwrap();
    let b = tree.find("b").unwrap();
    tree.doc_select_down(point_at(&tree, a, 1, &fonts), Pointer::Precise, &fonts);
    assert!(
        tree.doc_extend_vertical(false, &fonts),
        "into a's second line"
    );
    assert_eq!(tree.doc_selection_range(b), None);
    assert!(tree.doc_extend_vertical(false, &fonts), "into b");
    assert!(tree.doc_selection_range(b).is_some());
    assert!(tree.doc_extend_edge(true));
    assert_eq!(
        tree.doc_selected_text().as_deref(),
        Some("o"),
        "cmd+shift+up reaches the document start"
    );
}

#[test]
fn select_all_joins_rows_with_newlines_but_not_columns() {
    let mut tree = tree_of((400.0, 200.0), labels("ab", "cd"));
    assert!(tree.doc_select_all());
    assert_eq!(tree.doc_selected_text().as_deref(), Some("ab\ncd"));

    let mut tree = tree_of(
        (400.0, 200.0),
        vec![Desc {
            style: Style {
                flex_direction: FlexDirection::Row,
                ..Style::default()
            },
            children: label_items("ab", "cd"),
            ..Desc::default()
        }],
    );
    assert!(tree.doc_select_all());
    assert_eq!(
        tree.doc_selected_text().as_deref(),
        Some("abcd"),
        "same visual row concatenates"
    );
}

#[test]
fn programmatic_focus_keeps_the_doc_selection() {
    let fonts = [font()];
    let mut children = editor("hello");
    children.extend(labels("pick", "me"));
    let mut tree = tree_of((400.0, 200.0), children);
    let a = tree.find("a").unwrap();
    tree.doc_select_down(point_at(&tree, a, 0, &fonts), Pointer::Precise, &fonts);
    tree.doc_select_drag(point_at(&tree, a, 4, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("pick"));
    // An app refocusing its composer on stray keys must not eat the
    // selection out from under a pending copy.
    tree.set_focus(Some(tree.find("in").unwrap()));
    assert_eq!(tree.doc_selected_text().as_deref(), Some("pick"));
}

#[test]
fn drags_can_start_in_empty_space() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("first", "second"));
    let a = tree.find("a").unwrap();
    let b = tree.find("b").unwrap();
    let rect = tree.rect(b).unwrap();
    // The x of an outside press must not pick a column: below means
    // the end of the text, above means the beginning.
    let below = (rect.x + 2.0, rect.y + rect.h + 40.0);
    assert!(!tree.doc_select_down(below, Pointer::Precise, &fonts), "no text under point");
    assert!(tree.doc_select_down_near(below, Pointer::Precise, &fonts));
    assert_eq!(
        tree.doc_selected_text(),
        None,
        "click alone selects nothing"
    );
    tree.doc_select_drag(point_at(&tree, b, 3, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("ond"));

    let a_rect = tree.rect(a).unwrap();
    let above = (a_rect.x + a_rect.w - 2.0, a_rect.y - 20.0);
    assert!(tree.doc_select_down_near(above, Pointer::Precise, &fonts));
    tree.doc_select_drag(point_at(&tree, a, 2, &fonts), &fonts);
    assert_eq!(tree.doc_selected_text().as_deref(), Some("fi"));
}

#[test]
fn an_outside_click_dismisses_the_selection_and_repaints() {
    let fonts = [font()];
    let mut tree = tree_of((400.0, 200.0), labels("first", "second"));
    let a = tree.find("a").unwrap();
    tree.doc_select_down(point_at(&tree, a, 0, &fonts), Pointer::Precise, &fonts);
    tree.doc_select_drag(point_at(&tree, a, 5, &fonts), &fonts);
    tree.doc_select_up();
    assert_eq!(tree.doc_selected_text().as_deref(), Some("first"));
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    tree.take_repaint();

    let rect = tree.rect(a).unwrap();
    assert!(tree.doc_select_down_near((rect.x, rect.y + 150.0), Pointer::Precise, &fonts));
    assert_eq!(tree.doc_selected_text(), None);
    assert!(tree.dirty(), "the stale highlight must repaint away");
}

#[test]
fn selection_stays_inside_the_scroll_container_it_started_in() {
    let fonts = [font()];
    let column = |key: &str, text_a: &str, text_b: &str| Desc {
        key: Some(key.into()),
        style: Style {
            flex_direction: FlexDirection::Column,
            flex_grow: 1.0,
            flex_basis: Dimension::Px(0.0),
            overflow: crate::style::Overflow::Scroll,
            align_items: Some(Align::Start),
            ..Style::default()
        },
        children: vec![
            Desc {
                key: Some(format!("{key}-a")),
                text: Some(text_a.into()),
                ..Desc::default()
            },
            Desc {
                key: Some(format!("{key}-b")),
                text: Some(text_b.into()),
                ..Desc::default()
            },
        ],
        ..Desc::default()
    };
    let mut tree = tree_of(
        (400.0, 200.0),
        vec![
            column("left", "chat message", "another"),
            column("right", "panel title", "panel body"),
        ],
    );
    let right_a = tree.find("right-a").unwrap();
    let left_a = tree.find("left-a").unwrap();
    tree.doc_select_down(point_at(&tree, right_a, 2, &fonts), Pointer::Precise, &fonts);
    // drag to a point over the LEFT column; the selection must not follow
    let left_rect = tree.rect(left_a).unwrap();
    tree.doc_select_drag((left_rect.x + 2.0, left_rect.y + left_rect.h + 30.0), &fonts);
    let selected = tree.doc_selected_text().unwrap_or_default();
    assert!(
        !selected.contains("chat") && !selected.contains("another"),
        "selection leaked into the other scroll container: {selected:?}"
    );
    assert!(selected.contains("nel"), "selection extends within its own container: {selected:?}");

    // clicking empty space in the LEFT column must not adopt right-column text,
    // even when a right-column node is geometrically nearer
    tree.doc_collapse();
    let left_rect = tree.rect(left_a).unwrap();
    let empty = (left_rect.x + left_rect.w + 20.0, left_rect.y + 2.0);
    if !tree.doc_select_down(empty, Pointer::Precise, &fonts) {
        tree.doc_select_down_near(empty, Pointer::Precise, &fonts);
    }
    tree.doc_select_drag((left_rect.x, left_rect.y + 60.0), &fonts);
    let selected = tree.doc_selected_text().unwrap_or_default();
    assert!(
        !selected.contains("panel"),
        "empty-space click adopted the other container: {selected:?}"
    );
}

#[test]
fn unified_selection_on_one_line_is_a_single_tight_band() {
    let fonts = [font()];
    let mut tree = tree_of(
        (400.0, 200.0),
        vec![Desc {
            style: Style {
                flex_direction: FlexDirection::Row,
                gap: 12.0,
                selection_mode: SelectionMode::Unified,
                ..Style::default()
            },
            children: label_items("ab", "cd"),
            ..Desc::default()
        }],
    );
    let a = tree.find("a").unwrap();
    let b = tree.find("b").unwrap();
    tree.doc_select_down(point_at(&tree, a, 1, &fonts), Pointer::Precise, &fonts);
    tree.doc_select_drag(point_at(&tree, b, 1, &fonts), &fonts);
    let blocks = tree.doc_selection_blocks(&fonts);
    let (_, bands, _) = blocks.first().cloned().unwrap();
    assert_eq!(bands.len(), 1);
    let a_rect = tree.rect(a).unwrap();
    let b_rect = tree.rect(b).unwrap();
    assert!(bands[0].x > a_rect.x && bands[0].x + bands[0].w < b_rect.x + b_rect.w);
    assert!(
        bands[0].x + bands[0].w > b_rect.x,
        "the inter-node gap is inside the band"
    );
}

#[test]
fn blocks_render_even_when_the_selection_starts_outside() {
    let fonts = [font()];
    let mut wrap = labels("first", "second");
    wrap[0].style.selection_mode = SelectionMode::Unified;
    wrap[0].key = Some("wrap".into());
    let children = vec![Desc {
        style: Style {
            flex_direction: FlexDirection::Column,
            align_items: Some(Align::Start),
            ..Style::default()
        },
        children: {
            let mut kids = vec![Desc {
                key: Some("head".into()),
                text: Some("header line".into()),
                ..Desc::default()
            }];
            kids.append(&mut wrap);
            kids
        },
        ..Desc::default()
    }];
    let mut tree = tree_of((400.0, 200.0), children);
    let head = tree.find("head").unwrap();
    let b = tree.find("b").unwrap();
    tree.doc_select_down(point_at(&tree, head, 1, &fonts), Pointer::Precise, &fonts);
    tree.doc_select_drag(point_at(&tree, b, 3, &fonts), &fonts);

    let blocks = tree.doc_selection_blocks(&fonts);
    assert_eq!(blocks.len(), 1, "one block for the designated area");
    let (container, bands, _) = blocks.first().cloned().unwrap();
    assert_eq!(tree.key_of(container), Some("wrap"));
    let rect = tree.rect(container).unwrap();
    assert_eq!(
        bands[0].x, rect.x,
        "start outside the block clamps its first row to full width"
    );
    assert!(
        tree.doc_selection_range(head).is_some(),
        "text outside the block still selects tightly"
    );
}

#[test]
fn controlled_input_value_updates_are_undoable() {
    let mut tree = tree_of((400.0, 100.0), editor("hello"));
    let id = tree.find("in").unwrap();
    tree.set_input_text(id, "external");
    assert_eq!(tree.input_text(id), Some("external"));
    let input = tree.input_mut(id).unwrap();
    assert!(input.undo());
    assert_eq!(input.text(), "hello");
}

#[test]
fn negative_margins_bleed_out_of_parent_padding() {
    let tree = tree_of(
        (200.0, 100.0),
        vec![Desc {
            style: Style {
                flex_direction: FlexDirection::Column,
                width: Dimension::Px(200.0),
                height: Dimension::Px(100.0),
                padding: Edges::all(20.0),
                ..Style::default()
            },
            children: vec![Desc {
                style: Style {
                    margin: Edges {
                        left: -20.0,
                        right: -20.0,
                        top: 0.0,
                        bottom: 0.0,
                    },
                    height: Dimension::Px(30.0),
                    ..Style::default()
                },
                key: Some("bleed".into()),
                ..Desc::default()
            }],
            ..Desc::default()
        }],
    );
    let rect = tree.rect(tree.find("bleed").unwrap()).unwrap();
    assert_eq!(rect.x, 0.0, "negative margin cancels the parent padding");
    assert_eq!(rect.w, 200.0, "row spans the full parent width");
}

#[test]
fn mark_widgets_reserve_width_and_place_inline() {
    let fonts = [font()];
    let mut tree = Tree::new((400.0, 100.0));
    let input = tree.create(Props {
        style: Style {
            width: Dimension::Px(300.0),
            ..Style::default()
        },
        input: Some(InputProps {
            initial: "ab".into(),
            ..InputProps::default()
        }),
        ..Props::default()
    });
    tree.append(tree.root(), input);
    tree.edit_input(input, |i| {
        i.set_cursor(1, false);
        i.insert_mark(5, None);
    });
    let widget = tree.create(Props {
        style: Style {
            width: Dimension::Px(40.0),
            height: Dimension::Px(10.0),
            ..Style::default()
        },
        mark: Some(5),
        ..Props::default()
    });
    tree.append(input, widget);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);

    let geometry = tree.input_geometry(input).unwrap();
    let text = tree.input_text(input).unwrap().to_string();
    let marks = tree.input(input).unwrap().marks().to_vec();
    assert_eq!(marks[0].advance, 40.0, "widget width becomes the mark advance");

    let after = 1 + crate::text_input::MARK_CHAR.len_utf8();
    let before_caret = geometry.caret_rect(&text, &marks, 1, &fonts);
    let after_caret = geometry.caret_rect(&text, &marks, after, &fonts);
    assert!(
        (after_caret.x - before_caret.x - 40.0).abs() < 0.01,
        "caret crosses the widget: {} -> {}",
        before_caret.x,
        after_caret.x
    );

    let rect = tree.rect(widget).unwrap();
    assert!(
        (rect.x - before_caret.x).abs() < 0.5,
        "widget sits at the mark: {} vs {}",
        rect.x,
        before_caret.x
    );
    assert_eq!((rect.w, rect.h), (40.0, 10.0));

    tree.edit_input(input, |i| {
        i.set_cursor(after, false);
        i.delete_backward(Granularity::Char);
    });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(
        tree.rect(widget),
        Some(PxRect::ZERO),
        "widget hides once its sentinel is deleted"
    );

    tree.edit_input(input, |i| {
        assert!(i.undo());
    });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(
        tree.rect(widget).map(|r| r.w),
        Some(40.0),
        "undo restores the mark and the widget comes back"
    );
}

#[test]
fn failed_image_with_unknown_dims_occupies_a_square() {
    let decoded = decode_signal();
    let mut tree = Tree::new((300.0, 200.0));
    let row = tree.create(Props {
        style: Style {
            align_items: Some(Align::Start),
            ..Style::default()
        },
        ..Props::default()
    });
    tree.append(tree.root(), row);
    let image = tree.create(Props {
        style: Style {
            height: Dimension::Px(40.0),
            ..Style::default()
        },
        image: Some(ImageProps {
            src: "/nonexistent/never.png".into(),
            equal_to: Vec::new(),
            glyph: None,
        }),
        ..Props::default()
    });
    tree.append(row, image);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);

    wait_for_decode(&decoded);
    tree.mark_layout();
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let rect = tree.rect(image).unwrap();
    assert_eq!(
        (rect.w, rect.h),
        (40.0, 40.0),
        "failed image squares off its known dimension so the glyph shows"
    );
}

fn unwrapped_input(initial: &str) -> Vec<Desc> {
    vec![Desc {
        style: Style {
            width: Dimension::Px(60.0),
            height: Dimension::Px(30.0),
            ..Style::default()
        },
        children: vec![Desc {
            style: Style {
                padding: Edges::all(4.0),
                width: Dimension::Px(52.0),
                wrap: false,
                ..Style::default()
            },
            key: Some("in".into()),
            input: Some(InputProps {
                initial: initial.into(),
                caret_color: [255, 0, 0, 255],
                selection_color: [0, 255, 0, 255],
                ..InputProps::default()
            }),
            ..Desc::default()
        }],
        ..Desc::default()
    }]
}

#[test]
fn input_scroll_x_shifts_geometry_and_hit_testing_until_blur_resets_it() {
    let text = "hello world wide";
    let mut tree = tree_of((60.0, 30.0), unwrapped_input(text));
    let id = tree.find("in").unwrap();
    let fonts = [font()];
    let before = tree.input_geometry(id).unwrap();
    let caret_before = before.caret_rect(text, &[], 5, &fonts);
    tree.input_mut(id).unwrap().set_scroll_x(10.0);
    let after = tree.input_geometry(id).unwrap();
    assert_eq!(after.origin.0, before.origin.0 - 10.0);
    let caret_after = after.caret_rect(text, &[], 5, &fonts);
    assert_eq!(caret_after.x, caret_before.x - 10.0);
    assert_eq!(
        after.offset_at(text, &[], (caret_after.x + 0.1, caret_after.y + 1.0), &fonts),
        5,
        "clicks map to the same offset under scroll"
    );

    tree.set_focus(Some(id));
    tree.set_focus(None);
    assert_eq!(
        tree.input(id).unwrap().scroll_x(),
        0.0,
        "blur resets scroll"
    );
}

#[test]
fn unwrapped_input_does_not_grow_past_its_flex_width() {
    let tree = tree_of(
        (100.0, 30.0),
        vec![Desc {
            style: Style {
                width: Dimension::Px(100.0),
                height: Dimension::Px(30.0),
                ..Style::default()
            },
            children: vec![Desc {
                style: Style {
                    flex_grow: 1.0,
                    flex_basis: Dimension::Px(0.0),
                    wrap: false,
                    ..Style::default()
                },
                key: Some("in".into()),
                input: Some(InputProps {
                    initial: "a very long line of text much wider than the row".into(),
                    ..InputProps::default()
                }),
                ..Desc::default()
            }],
            ..Desc::default()
        }],
    );
    let id = tree.find("in").unwrap();
    let width = tree.content_width(id).unwrap();
    assert!(width <= 100.0, "input clamped to the row, got {width}");
}


fn field(wrap: bool) -> Vec<Desc> {
    vec![Desc {
        style: Style {
            width: Dimension::Px(200.0),
            height: Dimension::Px(60.0),
            ..Style::default()
        },
        children: vec![Desc {
            style: Style {
                padding: Edges::all(4.0),
                wrap,
                ..Style::default()
            },
            key: Some("in".into()),
            input: Some(InputProps {
                initial: "hello".into(),
                ..InputProps::default()
            }),
            ..Desc::default()
        }],
        ..Desc::default()
    }]
}

#[test]
fn single_line_inputs_center_their_text_vertically() {
    let line = line_height(&font(), DEFAULT_RESOLVED.px);
    let expected = 4.0 + ((52.0 - line) / 2.0).round();

    let single = tree_of((200.0, 60.0), field(false));
    let id = single.find("in").unwrap();
    assert_eq!(single.input_geometry(id).unwrap().origin.1, expected, "text centered inside the padding box");

    let multi = tree_of((200.0, 60.0), field(true));
    let id = multi.find("in").unwrap();
    assert_eq!(multi.input_geometry(id).unwrap().origin.1, 4.0, "wrapping inputs stay top aligned");
}

#[test]
fn font_family_weight_and_style_inherit_separately() {
    let mut fonts = crate::fonts::FontRegistry::bundled();
    let sans = fonts.families(&["sans-serif".to_string()]);
    let mut tree = Tree::new((200.0, 100.0));
    tree.reconcile(Desc {
        children: vec![Desc {
            style: Style { font_family: Some(sans), ..Style::default() },
            children: vec![Desc {
                text: Some("bold".into()),
                style: Style { font_weight: Some(crate::fonts::BOLD), ..Style::default() },
                ..Desc::default()
            }],
            ..Desc::default()
        }],
        ..Desc::default()
    });
    tree.flush_layout(&mut fonts, 16.0);
    let parent = tree.children(tree.root())[0];
    let text = tree.children(parent)[0];
    let resolved = tree.node(text).resolved;
    assert_eq!((resolved.families, resolved.weight), (sans, crate::fonts::BOLD), "the child keeps the parent's family");
    assert_eq!(resolved.font, fonts.resolve(sans, crate::fonts::BOLD, false));
    assert_ne!(resolved.font, tree.node(parent).resolved.font);
}

fn rows(count: u8, overflow_from: Option<u8>) -> Vec<Desc> {
    let row = |i: u8| Desc {
        style: Style {
            width: Dimension::Px(20.0),
            height: Dimension::Px(20.0),
            flex_shrink: 0.0,
            background: Some(Paint::Solid([i, 0, 0, 255])),
            ..Style::default()
        },
        key: Some(format!("row{i}")),
        clickable: true,
        children: (overflow_from == Some(i))
            .then(|| Desc {
                style: Style {
                    width: Dimension::Px(30.0),
                    height: Dimension::Px(60.0),
                    flex_shrink: 0.0,
                    background: Some(Paint::Solid([0, 0, 200, 255])),
                    ..Style::default()
                },
                ..Desc::default()
            })
            .into_iter()
            .collect(),
        ..Desc::default()
    };
    vec![Desc {
        style: Style {
            flex_direction: FlexDirection::Column,
            width: Dimension::Px(40.0),
            height: Dimension::Px(100.0),
            overflow: Overflow::Scroll,
            ..Style::default()
        },
        key: Some("scroller".into()),
        children: (0..count).map(row).collect(),
        ..Desc::default()
    }]
}

fn scroll_on_screen(tree: &mut Tree, position: f32) {
    let id = tree.find("scroller").unwrap();
    tree.scroll_state_mut(id, Axis::Y).unwrap().position = position;
    tree.invalidate(id, Invalidation::Place);
    assert!(tree.dirty());
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
}

#[test]
fn content_y_is_exact_for_rows_that_were_never_placed_at_this_offset() {
    let mut tree = tree_of((40.0, 100.0), rows(100, None));
    let scroller = tree.find("scroller").unwrap();
    scroll_on_screen(&mut tree, 700.0);
    let last = tree.find("row99").unwrap();
    assert_eq!(tree.content_y(last, scroller), Some(1980.0));
    assert_eq!(tree.content_y(tree.find("row35").unwrap(), scroller), Some(700.0));
}

#[test]
fn restyling_a_container_recolors_text_inside_it() {
    let colored = |color: Color| {
        vec![Desc {
            key: Some("box".into()),
            style: Style { color: Some(color), ..Style::default() },
            children: vec![Desc { key: Some("text".into()), text: Some("hi".into()), ..Desc::default() }],
            ..Desc::default()
        }]
    };
    let mut tree = tree_of((100.0, 40.0), colored([200, 0, 0, 255]));
    let text = tree.find("text").unwrap();
    tree.reconcile(Desc { children: colored([0, 0, 200, 255]), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.find("text"), Some(text));
    assert_eq!(tree.get(text).unwrap().resolved.color, [0, 0, 200, 255]);
}

fn list_of(count: usize, row_h: impl Fn(usize) -> f32, list: Style) -> Vec<Desc> {
    let row = |i: usize| Desc {
        style: Style { height: Dimension::Px(row_h(i)), background: Some(Paint::Solid([i as u8, 1, 0, 255])), ..Style::default() },
        key: Some(format!("row{i}")),
        clickable: true,
        ..Desc::default()
    };
    vec![Desc {
        style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, ..list },
        key: Some("list".into()),
        children: (0..count).map(row).collect(),
        ..Desc::default()
    }]
}

fn scroll_list(tree: &mut Tree, position: f32) {
    let id = tree.find("list").unwrap();
    let state = tree.scroll_state_mut(id, Axis::Y).unwrap();
    state.position = position;
    state.set_target(position);
    tree.invalidate(id, Invalidation::Place);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
}

fn catch_up(tree: &mut Tree) {
    let fonts = crate::fonts::FontRegistry::bundled();
    while tree.rows_pending() {
        tree.catch_up_rows(&fonts, Instant::now() + std::time::Duration::from_secs(1));
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    }
}

#[test]
fn far_rows_wait_with_an_estimated_height_until_caught_up() {
    let mut tree = tree_of((40.0, 100.0), list_of(300, |i| if i % 2 == 0 { 20.0 } else { 40.0 }, Style::default()));
    let far = tree.find("row299").unwrap();
    assert!(tree.get(far).unwrap().measured_width.is_nan());
    assert!(tree.rows_pending());
    let list = tree.find("list").unwrap();
    assert!(tree.scroll_max(list, Axis::Y) > 0.0, "unmeasured rows still give the list a height");
    let estimate = tree.rect(far).unwrap();
    assert!(estimate.y > 100.0);
    catch_up(&mut tree);
    assert!(!tree.rows_pending());
    assert_eq!(tree.rect(far).unwrap().y, 150.0 * 20.0 + 149.0 * 40.0);
    assert_eq!(tree.scroll_max(list, Axis::Y), 150.0 * 60.0 - 100.0);
    assert_eq!(tree.content_y(far, list), Some(8960.0));
}

#[test]
fn a_list_anchored_to_its_end_follows_growth_only_while_at_the_end() {
    let rows = |count: usize| list_of(count, |_| 20.0, Style { scroll_anchor: ScrollAnchor::End, ..Style::default() });
    let mut tree = tree_of((40.0, 100.0), rows(20));
    let list = tree.find("list").unwrap();
    assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 300.0, "starts at the end");
    tree.reconcile(Desc { children: rows(25), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 400.0);
    scroll_list(&mut tree, 100.0);
    tree.reconcile(Desc { children: rows(30), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 100.0);
}

#[test]
fn a_list_anchored_to_its_end_lays_out_its_whole_last_screen_at_once() {
    let height = |i: usize| 10.0 + (i % 3) as f32 * 10.0;
    let tree = tree_of((40.0, 100.0), list_of(300, height, Style { scroll_anchor: ScrollAnchor::End, ..Style::default() }));
    for i in 280..300 {
        let rect = tree.rect(tree.find(&format!("row{i}")).unwrap()).unwrap();
        if rect.y + rect.h > 0.0 {
            assert_eq!(rect.h, height(i), "row{i} is on screen");
        }
    }
}

#[test]
fn a_list_keeps_its_place_when_many_rows_are_added_between_the_screen_and_the_last_row() {
    let rows = |added: usize| {
        let mut list = list_of(10 + added, |_| 40.0, Style::default());
        let last = list[0].children.remove(9);
        list[0].children.push(last);
        list
    };
    let mut tree = tree_of((40.0, 100.0), rows(0));
    let list = tree.find("list").unwrap();
    scroll_list(&mut tree, 200.0);
    tree.reconcile(Desc { children: rows(40), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 200.0);
    assert_eq!(tree.rect(tree.find("row5").unwrap()).unwrap().y, 0.0);
}

#[test]
fn a_list_at_its_top_shows_a_row_added_before_its_first_row() {
    let rows = |from: usize| {
        let mut list = list_of(11, |_| 40.0, Style::default());
        list[0].children.drain(..from);
        list
    };
    let mut tree = tree_of((40.0, 100.0), rows(1));
    let list = tree.find("list").unwrap();
    tree.reconcile(Desc { children: rows(0), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 0.0);
    assert_eq!(tree.rect(tree.find("row0").unwrap()).unwrap().y, 0.0);
}

#[test]
fn a_padded_list_at_its_top_stays_there_when_its_first_row_is_replaced() {
    let rows = |first: &str| {
        let mut list = list_of(10, |_| 40.0, Style { padding: Edges { top: 12.0, left: 0.0, right: 0.0, bottom: 0.0 }, ..Style::default() });
        list[0].children[0].key = Some(first.into());
        list
    };
    let mut tree = tree_of((40.0, 100.0), rows("before"));
    let list = tree.find("list").unwrap();
    tree.reconcile(Desc { children: rows("after"), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 0.0);
    assert_eq!(tree.rect(tree.find("after").unwrap()).unwrap().y, 12.0);
}

#[test]
fn a_list_following_its_end_stays_there_while_rows_are_added_above() {
    let height = |i: usize| 10.0 + (i % 3) as f32 * 10.0;
    let style = Style { scroll_anchor: ScrollAnchor::End, ..Style::default() };
    let rows = |from: usize| {
        let mut list = list_of(300, height, style.clone());
        list[0].children.drain(..from);
        list
    };
    let mut tree = tree_of((40.0, 100.0), rows(290));
    let list = tree.find("list").unwrap();
    let fonts = crate::fonts::FontRegistry::bundled();
    for from in (0..290).rev().step_by(7) {
        tree.reconcile(Desc { children: rows(from), ..Desc::default() });
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
        assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, tree.scroll_max(list, Axis::Y), "after adding rows from {from}");
        tree.catch_up_rows(&fonts, Instant::now() + std::time::Duration::from_micros(50));
        assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, tree.scroll_max(list, Axis::Y), "after catching up from {from}");
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    }
}

#[test]
fn a_row_far_above_the_screen_that_grows_moves_the_rows_below_it_once_caught_up() {
    let rows = |grown: bool| {
        let row = |i: usize| {
            let line = |k: usize| Desc { style: Style { height: Dimension::Px(20.0), ..Style::default() }, key: Some(format!("line{i}-{k}")), ..Desc::default() };
            let lines = if grown && i == 10 { 3 } else { 1 };
            Desc {
                style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
                key: Some(format!("row{i}")),
                children: (0..lines).map(line).collect(),
                ..Desc::default()
            }
        };
        vec![Desc {
            style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, ..Style::default() },
            key: Some("list".into()),
            children: (0..300).map(row).collect(),
            ..Desc::default()
        }]
    };
    let mut tree = tree_of((40.0, 100.0), rows(false));
    scroll_list(&mut tree, 4000.0);
    catch_up(&mut tree);
    tree.reconcile(Desc { children: rows(true), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    catch_up(&mut tree);
    let row = tree.find("row11").unwrap();
    assert_eq!(tree.node(row).list_y, 260.0);
}

#[test]
fn rows_added_above_while_following_the_end_line_up_once_caught_up() {
    let height = |i: usize| 10.0 + (i % 3) as f32 * 10.0;
    let style = Style { scroll_anchor: ScrollAnchor::End, ..Style::default() };
    let rows = |from: usize| {
        let mut list = list_of(300, height, style.clone());
        list[0].children.drain(..from);
        list
    };
    let mut tree = tree_of((40.0, 100.0), rows(290));
    let list = tree.find("list").unwrap();
    for from in (0..290).rev().step_by(7) {
        tree.reconcile(Desc { children: rows(from), ..Desc::default() });
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    }
    tree.reconcile(Desc { children: rows(0), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    catch_up(&mut tree);
    let mut expected = 0.0;
    for i in 0..300 {
        let row = tree.find(&format!("row{i}")).unwrap();
        assert_eq!(tree.node(row).list_y, expected, "row {i}");
        expected += height(i);
    }
    assert_eq!(tree.scroll_max(list, Axis::Y), expected - 100.0);
}

#[test]
fn a_list_at_the_top_stays_at_the_top_when_its_first_rows_are_removed() {
    let rows = |from: usize| {
        let mut list = list_of(20, |_| 20.0, Style::default());
        list[0].children.drain(..from);
        list
    };
    let mut tree = tree_of((40.0, 100.0), rows(0));
    let list = tree.find("list").unwrap();
    for from in [1, 3] {
        tree.reconcile(Desc { children: rows(from), ..Desc::default() });
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
        assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 0.0, "after removing the first {from} rows");
        assert_eq!(tree.rect(tree.find(&format!("row{from}")).unwrap()).unwrap().y, 0.0, "row{from} moves up to the top");
    }
}

#[test]
fn hits_and_selection_find_rows_of_a_list() {
    let mut tree = tree_of((40.0, 100.0), list_of(300, |_| 20.0, Style::default()));
    scroll_list(&mut tree, 4000.0);
    assert_eq!(tree.hit_click(5.0, 5.0), tree.find("row200"));
    assert_eq!(tree.hit_click(5.0, 95.0), tree.find("row204"));
}

#[test]
fn painting_a_scrolled_list_walks_only_the_rows_near_the_screen() {
    let mut tree = tree_of((40.0, 100.0), list_of(20_000, |_| 20.0, Style::default()));
    scroll_list(&mut tree, 200_000.0);
    let list = tree.find("list").unwrap();
    let walked: Vec<NodeId> = tree.paint_children(list).collect();
    assert!(walked.len() < 20, "walked {} rows", walked.len());
    assert!(walked.contains(&tree.find("row10000").unwrap()));
    assert_eq!(tree.hit_click(5.0, 5.0), tree.find("row10000"));
}

#[test]
fn a_row_changing_far_below_the_screen_keeps_the_walk_near_the_screen() {
    let mut tree = tree_of((40.0, 100.0), list_of(20_000, |_| 20.0, Style::default()));
    scroll_list(&mut tree, 200_000.0);
    tree.reconcile(Desc { children: list_of(20_000, |i| if i == 19_999 { 60.0 } else { 20.0 }, Style::default()), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let list = tree.find("list").unwrap();
    assert!(tree.paint_children(list).count() < 20);
    assert_eq!(tree.hit_click(5.0, 5.0), tree.find("row10000"));
}


#[test]
fn a_modal_makes_everything_outside_it_inert() {
    let mut tree = Tree::new((200.0, 100.0));
    let scroller = tree.create(Props {
        style: Style { width: Dimension::Px(200.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, ..Style::default() },
        ..Props::default()
    });
    let prompt = tree.create(Props {
        style: Style { width: Dimension::Px(200.0), height: Dimension::Px(20.0), ..Style::default() },
        input: Some(InputProps::default()),
        ..Props::default()
    });
    tree.append(tree.root(), scroller);
    tree.append(scroller, prompt);
    let backdrop_props = |modal| Props {
        style: Style {
            position: Position::Absolute,
            inset: crate::style::Inset::top_left(100.0, 0.0),
            width: Dimension::Px(100.0),
            height: Dimension::Px(100.0),
            ..Style::default()
        },
        clickable: true,
        modal,
        ..Props::default()
    };
    let backdrop = tree.create(backdrop_props(false));
    let field = tree.create(Props {
        style: Style { width: Dimension::Px(100.0), height: Dimension::Px(20.0), ..Style::default() },
        input: Some(InputProps::default()),
        ..Props::default()
    });
    tree.append(tree.root(), backdrop);
    tree.append(backdrop, field);
    let mut fonts = crate::fonts::FontRegistry::bundled();
    tree.flush_layout(&mut fonts, 16.0);
    assert_eq!(tree.hit_target(10.0, 10.0), Some(HitTarget::Input(prompt)));
    assert!(tree.scroll_area_at(10.0, 10.0).is_some());

    tree.update(backdrop, backdrop_props(true));
    tree.flush_layout(&mut fonts, 16.0);
    assert_eq!(tree.modal_root(), Some(backdrop));
    assert!(tree.inert(prompt) && tree.inert(scroller));
    assert!(!tree.inert(backdrop) && !tree.inert(field));
    assert_eq!(tree.hit_target(10.0, 10.0), Some(HitTarget::Click(backdrop)), "a click outside lands on the modal");
    assert_eq!(tree.hit_target(110.0, 10.0), Some(HitTarget::Input(field)));
    assert!(tree.scroll_area_at(10.0, 10.0).is_none());
}

#[test]
fn the_modal_painted_on_top_takes_the_pointer_even_when_it_comes_first_in_the_tree() {
    let mut tree = Tree::new((200.0, 100.0));
    let dialog = |z_index| Props {
        style: Style { position: Position::Absolute, z_index, width: Dimension::Px(200.0), height: Dimension::Px(50.0), ..Style::default() },
        modal: true,
        clickable: true,
        ..Props::default()
    };
    let front = tree.create(dialog(2));
    let back = tree.create(dialog(1));
    tree.append(tree.root(), front);
    tree.append(tree.root(), back);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.modal_root(), Some(front));
    assert!(tree.inert(back));
    assert_eq!(tree.hit_path(10.0, 10.0), vec![front]);
}

#[test]
fn scrolling_a_modal_out_of_view_does_not_change_which_modal_is_active() {
    let mut tree = Tree::new((200.0, 100.0));
    let panel = tree.create(Props {
        style: Style { position: Position::Absolute, z_index: 2, overflow: Overflow::Scroll, flex_direction: FlexDirection::Column, width: Dimension::Px(200.0), height: Dimension::Px(40.0), ..Style::default() },
        ..Props::default()
    });
    let spacer = tree.create(Props { style: Style { height: Dimension::Px(100.0), flex_shrink: 0.0, ..Style::default() }, ..Props::default() });
    let clipped = tree.create(Props {
        style: Style { height: Dimension::Px(20.0), width: Dimension::Px(200.0), flex_shrink: 0.0, ..Style::default() },
        modal: true,
        ..Props::default()
    });
    let visible = tree.create(Props {
        style: Style { position: Position::Absolute, z_index: 1, width: Dimension::Px(200.0), height: Dimension::Px(50.0), ..Style::default() },
        modal: true,
        ..Props::default()
    });
    tree.append(tree.root(), panel);
    tree.append(panel, spacer);
    tree.append(panel, clipped);
    tree.append(tree.root(), visible);
    let mut fonts = crate::fonts::FontRegistry::bundled();
    tree.flush_layout(&mut fonts, 16.0);
    assert!(tree.node(clipped).offscreen);
    assert_eq!(tree.modal_root(), Some(clipped));
    tree.scroll_state_mut(panel, Axis::Y).unwrap().position = 100.0;
    tree.invalidate(panel, Invalidation::Place);
    tree.flush_layout(&mut fonts, 16.0);
    assert!(!tree.node(clipped).offscreen);
    assert_eq!(tree.modal_root(), Some(clipped));
    tree.scroll_state_mut(panel, Axis::Y).unwrap().position = 0.0;
    tree.invalidate(panel, Invalidation::Place);
    tree.flush_layout(&mut fonts, 16.0);
    assert!(tree.node(clipped).offscreen);
    assert_eq!(tree.modal_root(), Some(clipped));
}

#[test]
fn a_removed_modal_leaves_the_tree_interactive() {
    let mut tree = Tree::new((200.0, 100.0));
    let prompt = tree.create(Props {
        style: Style { width: Dimension::Px(200.0), height: Dimension::Px(20.0), ..Style::default() },
        input: Some(InputProps::default()),
        ..Props::default()
    });
    let sheet = tree.create(Props {
        style: Style { position: Position::Absolute, width: Dimension::Px(200.0), height: Dimension::Px(50.0), ..Style::default() },
        modal: true,
        ..Props::default()
    });
    tree.append(tree.root(), prompt);
    tree.append(tree.root(), sheet);
    let mut fonts = crate::fonts::FontRegistry::bundled();
    tree.flush_layout(&mut fonts, 16.0);
    assert!(tree.inert(prompt));

    tree.remove(sheet);
    tree.flush_layout(&mut fonts, 16.0);
    assert_eq!(tree.modal_root(), None);
    assert!(!tree.inert(prompt));
    assert_eq!(tree.hit_target(10.0, 10.0), Some(HitTarget::Input(prompt)));
}

#[test]
fn a_one_word_caption_stays_one_line_when_its_card_wraps() {
    let captioned = |width: f32| Desc {
        style: Style { flex_direction: FlexDirection::Column, align_items: Some(Align::Start), gap: 8.0, flex_shrink: 0.0, width: Dimension::Px(width), ..Style::default() },
        children: vec![
            Desc { style: Style { width: Dimension::Px(width), height: Dimension::Px(264.0), flex_shrink: 0.0, ..Style::default() }, ..Desc::default() },
            Desc { text: Some("pic.png".into()), ..Desc::default() },
        ],
        ..Desc::default()
    };
    let tree = tree_of(
        (1650.0, 1100.0),
        vec![Desc {
            style: Style { flex_direction: FlexDirection::Column, width: Dimension::Px(1650.0), height: Dimension::Px(1000.0), overflow: Overflow::Scroll, ..Style::default() },
            children: vec![Desc {
                style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
                children: vec![Desc {
                    style: Style { flex_direction: FlexDirection::Column, flex_shrink: 0.0, ..Style::default() },
                    children: vec![Desc {
                        style: Style { flex_wrap: true, align_items: Some(Align::Start), gap: 16.0, padding: Edges { top: 16.0, left: 30.0, ..Edges::default() }, ..Style::default() },
                        key: Some("row".into()),
                        children: vec![captioned(620.0), captioned(890.0)],
                        ..Desc::default()
                    }],
                    ..Desc::default()
                }],
                ..Desc::default()
            }],
            ..Desc::default()
        }],
    );
    let line = line_height(&font(), 16.0);
    let row = tree.rect(tree.find("row").unwrap()).unwrap().h;
    assert!((row - (16.0 + 264.0 + 8.0 + line)).abs() < 1.0, "one line of cards with their captions, got {row}");
}

#[test]
fn a_row_with_a_flex_shrink_0_child_pulled_up_by_a_negative_margin_keeps_its_height() {
    let row = |i: usize| Desc {
        style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
        key: Some(format!("row{i}")),
        children: vec![
            Desc { style: Style { height: Dimension::Px(40.0), ..Style::default() }, ..Desc::default() },
            Desc {
                style: Style {
                    height: Dimension::Px(30.0),
                    flex_shrink: 0.0,
                    position: Position::Sticky,
                    inset: crate::style::Inset { top: Some(InsetValue::Px(0.0)), ..Default::default() },
                    margin: Edges { top: -30.0, ..Default::default() },
                    ..Style::default()
                },
                ..Desc::default()
            },
            Desc { style: Style { height: Dimension::Px(20.0), ..Style::default() }, ..Desc::default() },
        ],
        ..Desc::default()
    };
    let mut tree = tree_of((40.0, 100.0), vec![Desc {
        style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, ..Style::default() },
        key: Some("list".into()),
        children: (0..3).map(row).collect(),
        ..Desc::default()
    }]);
    catch_up(&mut tree);
    let ys: Vec<f32> = (0..3).map(|i| tree.node(tree.find(&format!("row{i}")).unwrap()).list_y).collect();
    assert_eq!(ys, vec![0.0, 60.0, 120.0]);
}

#[test]
fn laying_out_images_reads_their_headers_and_decodes_none() {
    let dir = std::env::temp_dir().join(format!("pixel-tree-undrawn-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut tree = Tree::new((300.0, 200.0));
    let mut images = Vec::new();
    for i in 0..8 {
        let path = dir.join(format!("shot-{i}.png"));
        image::RgbaImage::from_pixel(30, 60, image::Rgba([0, 0, 200, 255])).save(&path).unwrap();
        let image = tree.create(Props {
            image: Some(ImageProps { src: path.to_string_lossy().to_string(), equal_to: Vec::new(), glyph: None }),
            ..Props::default()
        });
        tree.append(tree.root(), image);
        images.push(image);
    }
    for _ in 0..3 {
        tree.mark_layout();
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    }
    let rect = tree.rect(images[7]).unwrap();
    assert!(rect.h > 0.0 && rect.h == rect.w * 2.0, "sized from the header before any pixels: {rect:?}");
    std::thread::sleep(std::time::Duration::from_millis(50));
    let drained = crate::image_cache::drain_completed();
    assert!(!drained.landed && !drained.redraw, "layout decoded nothing");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn an_image_with_max_sizes_keeps_its_shape_and_is_never_drawn_larger_than_it_is() {
    let dir = std::env::temp_dir().join(format!("pixel-tree-contained-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut tree = Tree::new((400.0, 400.0));
    let row = tree.create(Props {
        style: Style { flex_direction: crate::style::FlexDirection::Row, align_items: Some(Align::Start), ..Style::default() },
        ..Props::default()
    });
    tree.append(tree.root(), row);
    let mut shown = |name: &str, size: (u32, u32)| {
        let path = dir.join(format!("{name}.png"));
        image::RgbaImage::from_pixel(size.0, size.1, image::Rgba([0, 0, 200, 255])).save(&path).unwrap();
        let image = tree.create(Props {
            style: Style { max_width: Dimension::Px(300.0), max_height: Dimension::Px(100.0), flex_shrink: 0.0, ..Style::default() },
            image: Some(ImageProps { src: path.to_string_lossy().to_string(), equal_to: Vec::new(), glyph: None }),
            ..Props::default()
        });
        tree.append(row, image);
        tree.mark_layout();
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
        let rect = tree.rect(image).unwrap();
        tree.remove(image);
        (rect.w, rect.h)
    };
    assert_eq!(shown("screenshot", (1800, 1200)), (150.0, 100.0));
    assert_eq!(shown("banner", (1200, 100)), (300.0, 25.0));
    assert_eq!(shown("icon", (40, 20)), (40.0, 20.0));
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn rows_on_screen_below_a_row_taller_than_the_screen_are_measured_again() {
    let rows = |grown: usize, added: bool| {
        let block = |key: &str, lines: usize| Desc {
            key: Some(key.into()),
            style: Style { flex_direction: FlexDirection::Column, flex_shrink: 0.0, ..Style::default() },
            children: (0..lines).map(|k| Desc { key: Some(format!("{key}-{k}")), style: Style { height: Dimension::Px(10.0), ..Style::default() }, ..Desc::default() }).collect(),
            ..Desc::default()
        };
        let mut children = vec![block("tall", 20), block("cards", 2 + grown)];
        if added {
            children.push(block("sent", 3));
        }
        vec![Desc {
            style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, ..Style::default() },
            key: Some("list".into()),
            children,
            ..Desc::default()
        }]
    };
    let mut tree = tree_of((40.0, 100.0), rows(0, false));
    scroll_list(&mut tree, 150.0);
    tree.reconcile(Desc { children: rows(4, false), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    tree.reconcile(Desc { children: rows(4, true), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let cards = tree.rect(tree.find("cards").unwrap()).unwrap();
    let sent = tree.rect(tree.find("sent").unwrap()).unwrap();
    assert_eq!(cards.h, 60.0, "the grown row is drawn at its new height");
    assert_eq!(sent.y, cards.y + cards.h, "the row after it starts where it ends, not over it");
}

#[test]
fn a_list_following_its_end_measures_its_last_row_again_when_it_grows() {
    let rows = |last: f32| list_of(20, move |i| if i == 19 { last } else { 20.0 }, Style { scroll_anchor: ScrollAnchor::End, ..Style::default() });
    let mut tree = tree_of((40.0, 100.0), rows(20.0));
    tree.reconcile(Desc { children: rows(60.0), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.rect(tree.find("row19").unwrap()).unwrap().h, 60.0);
}

#[test]
fn cards_that_exactly_fill_a_wrapping_row_stay_on_one_line() {
    let cw = 14.0411f32;
    let room = 59.0 * cw;
    let card = ((room - cw) / 2.0).floor();
    let grid = Desc {
        key: Some("grid".into()),
        style: Style { flex_direction: FlexDirection::Row, flex_wrap: true, gap: cw, ..Style::default() },
        children: (0..2).map(|i| Desc { key: Some(format!("c{i}")), style: Style { width: Dimension::Px(card), height: Dimension::Px(281.0), flex_shrink: 0.0, ..Style::default() }, ..Desc::default() }).collect(),
        ..Desc::default()
    };
    let holder = Desc { style: Style { padding: crate::style::Edges { left: 2.0 * cw, ..Default::default() }, ..Style::default() }, children: vec![grid], ..Desc::default() };
    let width = 63.0 * cw;
    let tree = tree_of((width, 1000.0), vec![Desc { style: Style { width: Dimension::Px(width), flex_direction: FlexDirection::Column, padding: crate::style::Edges { left: cw, right: cw, ..Default::default() }, ..Style::default() }, children: vec![holder], ..Desc::default() }]);
    let rect = |key: &str| tree.rect(tree.find(key).unwrap()).unwrap();
    assert_eq!(rect("c1").y, rect("c0").y, "the second card stays beside the first");
    assert!(rect("c1").y + rect("c1").h <= rect("grid").y + rect("grid").h, "the row is as tall as its cards");
}

fn paragraph_list(width: f32) -> Vec<Desc> {
    paragraph_list_after(width, "a short row")
}

fn paragraph_list_after(width: f32, intro: &str) -> Vec<Desc> {
    let words: Vec<String> = (0..400).map(|i| format!("word{i}")).collect();
    let row = |key: &str, text: Option<String>| Desc {
        key: Some(key.into()),
        style: Style { padding: Edges { top: 8.0, left: 6.0, ..Edges::default() }, ..Style::default() },
        children: vec![Desc {
            key: Some(format!("{key}-text")),
            text: Some(text.unwrap_or_else(|| "a short row".into())),
            ..Desc::default()
        }],
        ..Desc::default()
    };
    vec![Desc {
        style: Style { width: Dimension::Px(width), height: Dimension::Px(200.0), overflow: Overflow::Scroll, layout: Layout::List, ..Style::default() },
        key: Some("list".into()),
        children: vec![row("intro", Some(intro.into())), row("long", Some(words.join(" "))), row("after", None)],
        ..Desc::default()
    }]
}

fn text_at_top(tree: &Tree) -> (usize, f32) {
    let list = tree.find("list").unwrap();
    let row = tree.find("long").unwrap();
    let fonts = crate::fonts::FontRegistry::bundled();
    let into_row = tree.scroll_state(list, Axis::Y).unwrap().position - tree.node(row).list_y;
    let (_, start, into) = tree.text_line_at(row, into_row, &fonts).expect("the top of the screen is in the long row");
    (start, into)
}

#[test]
fn a_list_made_narrower_or_wider_keeps_the_line_at_the_top_of_the_screen() {
    let mut tree = tree_of((400.0, 400.0), paragraph_list(300.0));
    let row = tree.find("long").unwrap();
    let into = 7.0;
    let line_h = {
        let fonts = crate::fonts::FontRegistry::bundled();
        tree.laid_lines(tree.find("long-text").unwrap(), &fonts).unwrap().1
    };
    let top = tree.node(row).list_y + 8.0 + line_h * 12.0 + into;
    scroll_list(&mut tree, top);
    let (start, at) = text_at_top(&tree);
    assert!(start > 0, "the screen starts mid-paragraph");
    assert!((at - into).abs() < 0.01);
    for width in [260.0, 220.0, 380.0, 300.0] {
        tree.reconcile(Desc { children: paragraph_list(width), ..Desc::default() });
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
        let fonts = crate::fonts::FontRegistry::bundled();
        let leaf = tree.find("long-text").unwrap();
        let lines = tree.laid_lines(leaf, &fonts).unwrap().2;
        let line = lines.iter().position(|l| l.end > start).unwrap();
        let (now, now_into) = text_at_top(&tree);
        assert_eq!(now, lines[line].start, "at {width} the line holding the old top's text is at the top");
        assert!((now_into - into).abs() < 0.01, "at {width} it is as far into the line as before");
    }
}

#[test]
fn a_list_made_narrower_keeps_a_row_whose_top_shows_where_it_was() {
    let mut tree = tree_of((400.0, 400.0), paragraph_list(300.0));
    let row = tree.find("long").unwrap();
    let top = tree.node(row).list_y - 10.0;
    scroll_list(&mut tree, top);
    let before = tree.node(row).list_y - tree.scroll_state(tree.find("list").unwrap(), Axis::Y).unwrap().position;
    tree.reconcile(Desc { children: paragraph_list(220.0), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let after = tree.node(row).list_y - tree.scroll_state(tree.find("list").unwrap(), Axis::Y).unwrap().position;
    assert_eq!(before, after);
}

#[test]
fn a_list_keeps_the_same_line_at_the_top_while_rows_above_it_change_between_widths() {
    let mut tree = tree_of((400.0, 400.0), paragraph_list(300.0));
    let row = tree.find("long").unwrap();
    let line_h = {
        let fonts = crate::fonts::FontRegistry::bundled();
        tree.laid_lines(tree.find("long-text").unwrap(), &fonts).unwrap().1
    };
    let top = tree.node(row).list_y + 8.0 + line_h * 12.0 + 7.0;
    scroll_list(&mut tree, top);
    let (start, _) = text_at_top(&tree);
    let mut intro = String::from("a short row");
    for width in [260.0, 220.0, 380.0, 300.0] {
        tree.reconcile(Desc { children: paragraph_list_after(width, &intro), ..Desc::default() });
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
        intro.push_str(" that grows");
        tree.reconcile(Desc { children: paragraph_list_after(width, &intro), ..Desc::default() });
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    }
    let (now, _) = text_at_top(&tree);
    assert_eq!(now, start, "back at its first width, the same line is at the top");
}

fn pinned_paragraph_list(width: f32) -> Vec<Desc> {
    let mut list = paragraph_list(width);
    let long = list[0].children.iter_mut().find(|row| row.key.as_deref() == Some("long")).unwrap();
    long.style.flex_direction = FlexDirection::Column;
    long.children.insert(
        0,
        Desc {
            key: Some("header".into()),
            style: Style {
                position: Position::Sticky,
                inset: crate::style::Inset { top: Some(crate::style::InsetValue::Px(0.0)), ..Default::default() },
                background: Some(Paint::Solid([9, 9, 9, 255])),
                ..Style::default()
            },
            children: vec![Desc { key: Some("header-text".into()), text: Some("the prompt this answers, which wraps when narrow".into()), ..Desc::default() }],
            ..Desc::default()
        },
    );
    list
}

#[test]
fn a_list_keeps_the_line_just_below_a_stuck_header_where_it_was() {
    let mut tree = tree_of((400.0, 400.0), pinned_paragraph_list(300.0));
    let list = tree.find("list").unwrap();
    let row = tree.find("long").unwrap();
    let line_h = {
        let fonts = crate::fonts::FontRegistry::bundled();
        tree.laid_lines(tree.find("long-text").unwrap(), &fonts).unwrap().1
    };
    let top = tree.node(row).list_y + 8.0 + line_h * 14.0 + 7.0;
    scroll_list(&mut tree, top);
    let first_shown = |tree: &Tree| {
        let fonts = crate::fonts::FontRegistry::bundled();
        let position = tree.scroll_state(list, Axis::Y).unwrap().position;
        let into_row = position - tree.node(row).list_y;
        let cover = tree.sticky_cover(row, into_row, 400.0);
        assert!(cover > 0.0, "the header is stuck over the top");
        let (_, start, into) = tree.text_line_at(row, into_row + cover, &fonts).unwrap();
        (start, -into)
    };
    let (start, y) = first_shown(&tree);
    for width in [260.0, 200.0, 380.0, 300.0] {
        tree.reconcile(Desc { children: pinned_paragraph_list(width), ..Desc::default() });
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
        let fonts = crate::fonts::FontRegistry::bundled();
        let lines = tree.laid_lines(tree.find("long-text").unwrap(), &fonts).unwrap().2;
        let held = lines[lines.iter().position(|l| l.end > start).unwrap()].start;
        let (now, now_y) = first_shown(&tree);
        assert_eq!(now, held, "at {width} the line that showed first below the header still does");
        assert!((now_y - y).abs() < 0.01, "at {width} as far below the header");
    }
    assert_eq!(first_shown(&tree).0, start, "back at its first width, it's the same line");
}

#[test]
fn a_new_tree_reserves_little_and_grows_on_demand() {
    let mut tree = Tree::new((800.0, 600.0));
    assert!(tree.slots.capacity() <= 64, "a new tree reserved {} node slots", tree.slots.capacity());
    let root = tree.root;
    let ids: Vec<NodeId> = (0..20_000)
        .map(|i| {
            let id = tree.create(Props { key: Some(format!("n{i}")), ..Props::default() });
            tree.append(root, id);
            id
        })
        .collect();
    for (i, id) in ids.iter().enumerate().step_by(997) {
        assert_eq!(tree.get(*id).and_then(|n| n.key.as_deref()), Some(format!("n{i}").as_str()));
    }
    tree.remove(ids[5]);
    assert!(tree.get(ids[5]).is_none());
    assert_eq!(tree.node(root).children.len(), 19_999);
}

fn line(key: &str, text: &str) -> Desc {
    Desc {
        style: Style { wrap: false, background: Some(Paint::Solid([0, 80, 0, 255])), ..Style::default() },
        key: Some(key.into()),
        text: Some(text.into()),
        ..Desc::default()
    }
}

fn sideways(lines: Vec<Desc>) -> Vec<Desc> {
    vec![Desc {
        style: Style { width: Dimension::Px(100.0), overflow_x: Overflow::Scroll, ..Style::default() },
        key: Some("code".into()),
        children: vec![Desc {
            style: Style {
                flex_direction: FlexDirection::Column,
                flex_shrink: 0.0,
                min_width: Dimension::Percent(1.0),
                ..Style::default()
            },
            key: Some("lines".into()),
            children: lines,
            ..Desc::default()
        }],
        ..Desc::default()
    }]
}

fn settle_place(tree: &mut Tree, id: NodeId) {
    tree.invalidate(id, Invalidation::Place);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
}

#[test]
fn a_sideways_scroller_keeps_its_width_and_lets_rows_run_as_wide_as_the_longest_line() {
    let long = "x".repeat(60);
    let tree = tree_of((300.0, 200.0), sideways(vec![line("long", &long), line("short", "y")]));
    let code = tree.find("code").unwrap();
    let rect = tree.rect(code).unwrap();
    let long_w = tree.rect(tree.find("long").unwrap()).unwrap().w;
    assert_eq!(rect.w, 100.0);
    assert!(long_w > 300.0, "the long line is laid out whole: {long_w}");
    assert_eq!(tree.rect(tree.find("short").unwrap()).unwrap().w, long_w, "every row is as wide as the widest");
    assert_eq!(tree.scroll_max(code, Axis::X), long_w - 100.0);
    assert_eq!(tree.scroll_max(code, Axis::Y), 0.0);
    assert!(rect.h > 0.0, "keeps its content height");
}

#[test]
fn short_lines_still_fill_the_visible_width() {
    let tree = tree_of((300.0, 200.0), sideways(vec![line("a", "a"), line("b", "bb")]));
    let code = tree.find("code").unwrap();
    assert_eq!(tree.rect(tree.find("a").unwrap()).unwrap().w, 100.0);
    assert_eq!(tree.scroll_max(code, Axis::X), 0.0);
    assert!(tree.scrollbar_rects(code, Axis::X).is_none(), "nothing to scroll, no bar");
}

#[test]
fn scrolling_sideways_moves_children_clips_them_and_hit_tests_where_they_are_drawn() {
    let long = "x".repeat(60);
    let mut tree = tree_of((300.0, 200.0), sideways(vec![line("long", &long)]));
    let code = tree.find("code").unwrap();
    let long_id = tree.find("long").unwrap();
    tree.scroll_state_mut(code, Axis::X).unwrap().position = 40.0;
    settle_place(&mut tree, code);
    let row = tree.rect(long_id).unwrap();
    assert_eq!(row.x, -40.0);
    let visible = tree.visible_rect(long_id).unwrap();
    assert_eq!((visible.x, visible.w), (0.0, 100.0), "clipped to the scroller");
    assert!(tree.nodes_at(50.0, 5.0).contains(&long_id));
    assert!(!tree.nodes_at(150.0, 5.0).contains(&long_id), "nothing past the scroller's edge takes the pointer");
    let offset = tree.offset_at_point(long_id, (row.x + 45.0, 5.0), &[font()]).unwrap();
    let char_w = row.w / 60.0;
    assert_eq!(offset, (45.0 / char_w).round() as usize, "text under the pointer accounts for the scroll");
}

#[test]
fn context_menu_hits_the_whole_character_but_not_the_space_after_the_line() {
    let tree = tree_of((300.0, 200.0), sideways(vec![line("a", "xx")]));
    let id = tree.find("a").unwrap();
    let rect = tree.rect(id).unwrap();
    assert_eq!(tree.character_at_point(id, (rect.x + 1.0, rect.y + rect.h + 1.0), &[font()]), None);
    let hit = |x| tree.character_at_point(id, (rect.x + x, rect.y + 1.0), &[font()]);
    assert_eq!(hit(15.0), Some(1));
    assert_eq!(hit(99.0), None);
}

#[test]
fn sideways_scroll_clamps_when_content_narrows() {
    let long = "x".repeat(60);
    let mut tree = tree_of((300.0, 200.0), sideways(vec![line("long", &long)]));
    let code = tree.find("code").unwrap();
    let max = tree.scroll_max(code, Axis::X);
    let state = tree.scroll_state_mut(code, Axis::X).unwrap();
    state.position = max;
    state.set_target(max);
    settle_place(&mut tree, code);
    tree.reconcile(Desc { children: sideways(vec![line("long", &"x".repeat(20))]), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let max = tree.scroll_max(code, Axis::X);
    let state = tree.scroll_state(code, Axis::X).unwrap();
    assert!(max > 0.0);
    assert_eq!((state.position, state.target), (max, max));
}

#[test]
fn each_axis_finds_its_own_scroller() {
    let long = "x".repeat(60);
    let tree = tree_of(
        (300.0, 200.0),
        vec![Desc {
            style: Style {
                width: Dimension::Px(200.0),
                height: Dimension::Px(50.0),
                flex_direction: FlexDirection::Column,
                overflow: Overflow::Scroll,
                ..Style::default()
            },
            key: Some("chat".into()),
            children: sideways(vec![line("long", &long)]).into_iter().chain((0..10).map(|i| line(&format!("row{i}"), "row"))).collect(),
            ..Desc::default()
        }],
    );
    let (chat, code) = (tree.find("chat").unwrap(), tree.find("code").unwrap());
    assert_eq!(tree.scroller_at(5.0, 5.0, Axis::Y), Some(chat));
    assert_eq!(tree.scroller_at(5.0, 5.0, Axis::X), Some(code));
    assert_eq!(tree.scroller_at(150.0, 5.0, Axis::X), None, "beside the code, nothing scrolls sideways");
    assert_eq!(tree.scroll_parent(tree.find("long").unwrap(), Axis::Y), Some(chat));
    assert_eq!(tree.scroll_parent(tree.find("long").unwrap(), Axis::X), Some(code));
}

#[test]
fn the_sideways_bar_sits_on_the_bottom_edge() {
    let long = "x".repeat(60);
    let tree = tree_of((300.0, 200.0), sideways(vec![line("long", &long)]));
    let code = tree.find("code").unwrap();
    let rect = tree.rect(code).unwrap();
    let bar = tree.scrollbar_rects(code, Axis::X).unwrap();
    assert!(bar.thumb.w > bar.thumb.h);
    assert!(bar.zone.y + bar.zone.h == rect.y + rect.h && bar.zone.w == rect.w);
    assert!(tree.scrollbar_rects(code, Axis::Y).is_none());
}

#[test]
fn a_fixed_gutter_beside_a_sideways_scroller_keeps_rows_lined_up() {
    let long = "x".repeat(60);
    let gutter = Desc {
        style: Style { flex_direction: FlexDirection::Column, flex_shrink: 0.0, ..Style::default() },
        children: vec![line("n1", " 1 +"), line("n2", " 2 -")],
        ..Desc::default()
    };
    let mut code = sideways(vec![line("long", &long), line("short", "y")]).remove(0);
    code.style.width = Dimension::Auto;
    code.style.flex_grow = 1.0;
    code.style.flex_basis = Dimension::Px(0.0);
    code.style.min_width = Dimension::Px(0.0);
    let tree = tree_of(
        (300.0, 200.0),
        vec![Desc {
            style: Style { width: Dimension::Px(200.0), flex_direction: FlexDirection::Column, ..Style::default() },
            children: vec![Desc { children: vec![gutter, code], ..Desc::default() }],
            ..Desc::default()
        }],
    );
    let rect = |key: &str| tree.rect(tree.find(key).unwrap()).unwrap();
    let code = rect("code");
    assert_eq!(code.x, rect("n1").w);
    assert_eq!(code.x + code.w, 200.0, "the scroller takes the rest of the row and no more");
    assert_eq!((rect("long").y, rect("short").y), (rect("n1").y, rect("n2").y));
    assert_eq!(rect("short").w, rect("long").w);
    assert_eq!(tree.scroll_max(tree.find("code").unwrap(), Axis::X), rect("long").w - code.w);
}

fn framed(ratio: f32, child: Style) -> Vec<Desc> {
    vec![Desc {
        style: Style {
            width: Dimension::Px(300.0),
            height: Dimension::Px(300.0),
            justify_content: Some(crate::style::Justify::Center),
            align_items: Some(Align::Center),
            ..Style::default()
        },
        children: vec![Desc {
            style: Style { aspect_ratio: Some(ratio), ..child },
            key: Some("media".into()),
            ..Desc::default()
        }],
        ..Desc::default()
    }]
}

fn contained() -> Style {
    Style { height: Dimension::Percent(1.0), max_width: Dimension::Percent(1.0), ..Style::default() }
}

#[test]
fn aspect_ratio_sets_the_height_from_the_width() {
    let tree = tree_of((400.0, 400.0), framed(2.0, Style { width: Dimension::Px(200.0), ..Style::default() }));
    let rect = tree.rect(tree.find("media").unwrap()).unwrap();
    assert_eq!((rect.w, rect.h), (200.0, 100.0));
}

#[test]
fn aspect_ratio_with_max_sizes_fits_wide_and_tall_media_inside_its_frame() {
    let wide = tree_of((400.0, 400.0), framed(2.0, contained()));
    let rect = wide.rect(wide.find("media").unwrap()).unwrap();
    assert_eq!((rect.x, rect.y, rect.w, rect.h), (0.0, 75.0, 300.0, 150.0));
    let tall = tree_of((400.0, 400.0), framed(0.5, contained()));
    let rect = tall.rect(tall.find("media").unwrap()).unwrap();
    assert_eq!((rect.x, rect.y, rect.w, rect.h), (75.0, 0.0, 150.0, 300.0));
}


#[test]
fn aspect_ratio_with_a_min_width_covers_its_frame_with_wide_and_tall_media() {
    let covering = || Style { height: Dimension::Percent(1.0), min_width: Dimension::Percent(1.0), flex_shrink: 0.0, ..Style::default() };
    let wide = tree_of((400.0, 400.0), framed(2.0, covering()));
    let rect = wide.rect(wide.find("media").unwrap()).unwrap();
    assert_eq!((rect.x, rect.y, rect.w, rect.h), (-150.0, 0.0, 600.0, 300.0));
    let tall = tree_of((400.0, 400.0), framed(0.5, covering()));
    let rect = tall.rect(tall.find("media").unwrap()).unwrap();
    assert_eq!((rect.x, rect.y, rect.w, rect.h), (0.0, -150.0, 300.0, 600.0));
}

#[test]
fn an_image_with_frames_draws_its_still_until_the_first_frame_arrives() {
    const FRAMES: u32 = 987_001;
    let mut tree = Tree::new((300.0, 200.0));
    let image = tree.create(Props {
        style: Style { width: Dimension::Px(40.0), height: Dimension::Px(40.0), ..Style::default() },
        image: Some(ImageProps { src: "/nonexistent/clip.gif".into(), equal_to: Vec::new(), glyph: None }),
        surface: Some(FRAMES),
        ..Props::default()
    });
    tree.append(tree.root(), image);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);

    fn drawn(item: &crate::scene::Item, out: &mut Vec<&'static str>) {
        for op in item.ops.iter().chain(&item.inner).chain(&item.after) {
            match op {
                crate::scene::Op::Image(_) => out.push("still"),
                crate::scene::Op::Surface(_) => out.push("frames"),
                _ => {}
            }
        }
        for child in &item.children {
            drawn(child, out);
        }
    }
    let fonts = [font()];
    let record = |tree: &Tree| {
        let mut out = Vec::new();
        drawn(&crate::record::record_scene(tree, &fonts).root, &mut out);
        out
    };
    assert_eq!(record(&tree), ["frames", "still"]);
    crate::surfaces::write(FRAMES, 1, 1, None, &[0, 0, 0, 255], 4);
    assert_eq!(record(&tree), ["frames"]);
    crate::surfaces::remove(FRAMES);
    assert_eq!(record(&tree), ["frames", "still"]);
}

#[test]
fn a_column_sized_to_its_content_is_as_tall_as_its_rows_at_the_width_it_gets() {
    let cell = |text: &str, grow: f32| Desc {
        style: Style { flex_grow: grow, flex_basis: Dimension::Px(0.0), padding: Edges::all(4.0), ..Style::default() },
        children: vec![Desc { text: Some(text.into()), ..Desc::default() }],
        ..Desc::default()
    };
    let row = |key: &str, a: &str, b: &str| Desc { key: Some(key.into()), children: vec![cell(a, 8.0), cell(b, 30.0)], ..Desc::default() };
    let table = Desc {
        key: Some("table".into()),
        style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
        children: vec![
            row("header", "case", "what gets measured"),
            row("tools", "tools", "random scrolling up and down the whole transcript of the chat"),
            row("last", "stream", "a new 400-call turn streams in while it scrolls past the end"),
        ],
        ..Desc::default()
    };
    let item = Desc {
        children: vec![
            Desc { style: Style { min_width: Dimension::Px(20.0), flex_shrink: 0.0, ..Style::default() }, ..Desc::default() },
            Desc { style: Style { flex_direction: FlexDirection::Column, ..Style::default() }, children: vec![table], ..Desc::default() },
        ],
        ..Desc::default()
    };
    let tree = tree_of((700.0, 1000.0), vec![Desc { style: Style { flex_direction: FlexDirection::Column, ..Style::default() }, children: vec![item], ..Desc::default() }]);
    let rect = |key: &str| tree.rect(tree.find(key).unwrap()).unwrap();
    let (table, header, last) = (rect("table"), rect("header"), rect("last"));
    assert!(table.w < 680.0, "the table is as wide as its widest row, {table:?}");
    assert!(header.h < 30.0, "the header fits on one line at the table's width, {header:?}");
    assert_eq!(table.y + table.h, last.y + last.h, "the table ends at its last row");
}

#[test]
fn a_list_following_its_end_smoothly_glides_to_each_new_end() {
    let style = Style { scroll_anchor: ScrollAnchor::End, scroll_follow: ScrollFollow::Smooth(0.08), ..Style::default() };
    let rows = |count: usize| list_of(count, |_| 20.0, style.clone());
    let mut tree = tree_of((40.0, 100.0), rows(20));
    let list = tree.find("list").unwrap();
    assert_eq!(tree.scroll_state(list, Axis::Y).unwrap().position, 300.0, "a far end is reached at once");
    tree.reconcile(Desc { children: rows(22), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let state = *tree.scroll_state(list, Axis::Y).unwrap();
    assert_eq!((state.position, state.target), (300.0, 340.0), "growth moves only the target");
    tree.reconcile(Desc { children: rows(23), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let state = tree.scroll_state_mut(list, Axis::Y).unwrap();
    assert_eq!(state.target, 360.0, "a glide in progress keeps following");
    let profile = crate::scroll::profiles::Smooth { tau: 0.08, brake: 0.025 };
    let steps = crate::scroll::settle(state, &profile, 360.0);
    assert!(steps > 3, "glided over {steps} frames");
    assert_eq!(state.position, 360.0);
}

#[test]
fn a_list_following_its_end_smoothly_stops_once_scrolled_away() {
    let style = Style { scroll_anchor: ScrollAnchor::End, scroll_follow: ScrollFollow::Smooth(0.08), ..Style::default() };
    let rows = |count: usize| list_of(count, |_| 20.0, style.clone());
    let mut tree = tree_of((40.0, 100.0), rows(20));
    let list = tree.find("list").unwrap();
    scroll_list(&mut tree, 100.0);
    tree.reconcile(Desc { children: rows(25), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let state = tree.scroll_state(list, Axis::Y).unwrap();
    assert_eq!((state.position, state.target), (100.0, 100.0));
}

#[test]
fn a_hidden_box_anchored_to_its_end_follows_growth_without_taking_the_wheel() {
    let rows = |count: usize| {
        vec![Desc {
            style: Style {
                width: Dimension::Px(40.0),
                height: Dimension::Px(100.0),
                overflow: Overflow::Hidden,
                scroll_anchor: ScrollAnchor::End,
                scroll_follow: ScrollFollow::Smooth(0.06),
                flex_direction: crate::style::FlexDirection::Column,
                ..Style::default()
            },
            key: Some("clip".into()),
            children: (0..count)
                .map(|i| Desc { style: Style { height: Dimension::Px(20.0), flex_shrink: 0.0, ..Style::default() }, key: Some(format!("row{i}")), ..Desc::default() })
                .collect(),
            ..Desc::default()
        }]
    };
    let mut tree = tree_of((40.0, 100.0), rows(12));
    let clip = tree.find("clip").unwrap();
    assert_eq!(tree.scroll_state(clip, Axis::Y).unwrap().position, 140.0, "starts at the end");
    tree.reconcile(Desc { children: rows(13), ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    let state = *tree.scroll_state(clip, Axis::Y).unwrap();
    assert_eq!((state.position, state.target), (140.0, 160.0), "glides to the new end");
    assert_eq!(tree.scroller_at(20.0, 50.0, Axis::Y), None, "the wheel passes it by");
    assert!(tree.scrollbar_rects(clip, Axis::Y).is_none(), "no scrollbar");
}

#[test]
fn a_hidden_box_following_its_end_with_nothing_to_scroll_is_not_a_scroll_parent() {
    let tree = tree_of(
        (40.0, 100.0),
        vec![Desc {
            style: Style { width: Dimension::Px(40.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, flex_direction: crate::style::FlexDirection::Column, ..Style::default() },
            key: Some("panel".into()),
            children: vec![Desc {
                style: Style { height: Dimension::Px(200.0), flex_shrink: 0.0, overflow: Overflow::Hidden, scroll_anchor: ScrollAnchor::End, flex_direction: crate::style::FlexDirection::Column, ..Style::default() },
                key: Some("clip".into()),
                children: vec![Desc { style: Style { height: Dimension::Px(150.0), flex_shrink: 0.0, ..Style::default() }, key: Some("inner".into()), ..Desc::default() }],
                ..Desc::default()
            }],
            ..Desc::default()
        }],
    );
    assert_eq!(tree.scroll_parent(tree.find("inner").unwrap(), Axis::Y), tree.find("panel"));
}

fn image_node(tree: &mut Tree, path: &std::path::Path) -> NodeId {
    let image = tree.create(Props {
        image: Some(ImageProps { src: path.to_string_lossy().to_string(), equal_to: Vec::new(), glyph: None }),
        style: Style { width: Dimension::Px(10.0), height: Dimension::Px(10.0), flex_shrink: 0.0, ..Style::default() },
        ..Props::default()
    });
    tree.append(tree.root(), image);
    image
}

#[test]
fn an_image_on_screen_whose_file_changes_is_laid_out_and_repainted_on_the_next_frame() {
    let dir = std::env::temp_dir().join(format!("pixel-tree-rewritten-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("shot.png");
    image::RgbaImage::from_pixel(30, 60, image::Rgba([200, 0, 0, 255])).save(&path).unwrap();
    let mut tree = Tree::new((300.0, 200.0));
    let image = tree.create(Props {
        image: Some(ImageProps { src: path.to_string_lossy().to_string(), equal_to: Vec::new(), glyph: None }),
        style: Style { flex_shrink: 0.0, ..Style::default() },
        ..Props::default()
    });
    let sibling = tree.create(Props::default());
    tree.append(tree.root(), image);
    tree.append(tree.root(), sibling);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.rect(image).map(|r| r.h / r.w), Some(2.0));
    tree.take_repaint();
    assert!(!tree.refresh_changed_images(), "an unchanged file is left alone");

    image::RgbaImage::from_pixel(60, 30, image::Rgba([0, 0, 200, 255])).save(&path).unwrap();
    assert!(!tree.refresh_changed_images(), "nothing is checked until a frame starts a sweep");
    tree.start_image_sweep();
    assert!(tree.refresh_changed_images());
    assert!(tree.take_repaint().nodes.contains(&image));
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert_eq!(tree.rect(image).map(|r| r.h / r.w), Some(0.5));
    tree.start_image_sweep();
    assert!(!tree.refresh_changed_images(), "the new file is only picked up once");

    tree.remove(image);
    image::RgbaImage::from_pixel(30, 30, image::Rgba([0, 200, 0, 255])).save(&path).unwrap();
    tree.start_image_sweep();
    assert!(!tree.refresh_changed_images(), "removed images are not checked");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_frame_checks_a_bounded_number_of_images_on_screen_and_takes_turns() {
    let dir = std::env::temp_dir().join(format!("pixel-tree-turns-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let paths: Vec<_> = (0..40).map(|i| dir.join(format!("shot-{i}.png"))).collect();
    let mut tree = Tree::new((300.0, 200.0));
    tree.update(tree.root(), Props { style: Style { flex_direction: crate::style::FlexDirection::Row, flex_wrap: true, ..Style::default() }, ..Props::default() });
    for path in &paths {
        image::RgbaImage::from_pixel(4, 4, image::Rgba([200, 0, 0, 255])).save(path).unwrap();
        image_node(&mut tree, path);
    }
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert!(!tree.refresh_changed_images());
    tree.take_repaint();
    for path in &paths {
        image::RgbaImage::from_pixel(4, 4, image::Rgba([0, 0, 200, 255])).save(path).unwrap();
    }
    tree.start_image_sweep();
    let mut checks = 0;
    let mut picked_up = HashSet::new();
    while tree.checking_images() {
        checks += 1;
        assert!(checks <= 3, "the sweep finishes within three checks");
        assert!(tree.refresh_changed_images());
        let repainted = tree.take_repaint().nodes;
        assert!(repainted.len() <= 16, "{} images checked at once", repainted.len());
        picked_up.extend(repainted);
    }
    assert_eq!(picked_up.len(), paths.len(), "one sweep covers every image on screen");
    assert!(!tree.refresh_changed_images(), "a finished sweep checks nothing more");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_newly_mounted_image_of_a_rewritten_file_is_checked_before_it_is_drawn() {
    let dir = std::env::temp_dir().join(format!("pixel-tree-remounted-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("shot.png");
    image::RgbaImage::from_pixel(30, 60, image::Rgba([200, 0, 0, 255])).save(&path).unwrap();
    let mut tree = Tree::new((300.0, 200.0));
    let first = image_node(&mut tree, &path);
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert!(!tree.refresh_changed_images());
    tree.update(first, Props { style: Style { flex_shrink: 0.0, ..Style::default() }, ..Props::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    tree.take_repaint();

    image::RgbaImage::from_pixel(60, 30, image::Rgba([0, 0, 200, 255])).save(&path).unwrap();
    let second = image_node(&mut tree, &path);
    assert!(tree.refresh_changed_images());
    assert!(tree.take_repaint().nodes.contains(&second));
    assert_eq!(crate::image_cache::image_size(&path.to_string_lossy(), &[]), Some((60, 30)));
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn an_image_coming_back_into_view_is_checked_before_it_is_drawn() {
    let dir = std::env::temp_dir().join(format!("pixel-tree-into-view-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("shot.png");
    image::RgbaImage::from_pixel(30, 60, image::Rgba([200, 0, 0, 255])).save(&path).unwrap();
    let mut tree = Tree::new((300.0, 200.0));
    let image = image_node(&mut tree, &path);
    let at = |top: f32| Props {
        image: Some(ImageProps { src: path.to_string_lossy().to_string(), equal_to: Vec::new(), glyph: None }),
        style: Style { width: Dimension::Px(10.0), height: Dimension::Px(10.0), flex_shrink: 0.0, margin: Edges { top, ..Edges::default() }, ..Style::default() },
        ..Props::default()
    };
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert!(!tree.refresh_changed_images());
    tree.update(image, at(1000.0));
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert!(tree.node(image).visible.is_empty(), "moved off screen");

    image::RgbaImage::from_pixel(60, 30, image::Rgba([0, 0, 200, 255])).save(&path).unwrap();
    tree.start_image_sweep();
    assert!(!tree.refresh_changed_images(), "images off screen are not checked");
    tree.update(image, at(0.0));
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
    assert!(tree.refresh_changed_images(), "checked as soon as it is placed back on screen");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_box_pinned_to_the_right_keeps_its_place_when_a_sibling_before_it_appears() {
    let fixed = |width: f32, key: &str| Desc {
        style: Style { width: Dimension::Px(width), height: Dimension::Px(20.0), flex_shrink: 0.0, ..Style::default() },
        key: Some(key.into()),
        ..Desc::default()
    };
    let pinned = |before: Vec<Desc>| {
        let tree = tree_of(
            (400.0, 100.0),
            vec![Desc {
                style: Style { width: Dimension::Px(400.0), justify_content: Some(crate::style::Justify::End), ..Style::default() },
                children: vec![Desc {
                    style: Style { flex_shrink: 0.0, ..Style::default() },
                    children: before.into_iter().chain([fixed(100.67, "pinned")]).collect(),
                    ..Desc::default()
                }],
                ..Desc::default()
            }],
        );
        let row = tree.node(tree.root).children[0];
        let group = tree.node(row).children[0];
        let last = *tree.node(group).children.last().unwrap();
        let rect = tree.node(last).abs;
        (rect.x, rect.w)
    };
    let alone = pinned(vec![fixed(50.29, "always")]);
    for width in 1..100 {
        let appeared = pinned(vec![fixed(width as f32 * 1.01, "extra"), fixed(50.29, "always")]);
        assert_eq!(appeared, alone, "a sibling {}px wide moved the pinned box", width as f32 * 1.01);
    }
}

fn part(key: &str, height: f32) -> Desc {
    Desc { key: Some(key.into()), style: Style { height: Dimension::Px(height), flex_shrink: 0.0, ..Style::default() }, ..Desc::default() }
}

fn picture(key: &str, height: f32) -> Desc {
    let mut picture = part(key, height);
    picture.style.width = Dimension::Px(50.0);
    picture.surface = Some(7);
    picture
}

fn words(key: &str) -> Desc {
    Desc { text: Some(key.into()), ..part(key, 20.0) }
}

fn column(key: &str, children: Vec<Desc>) -> Desc {
    Desc { key: Some(key.into()), style: Style { flex_direction: FlexDirection::Column, flex_shrink: 0.0, ..Style::default() }, children, ..Desc::default() }
}

fn reading_list(style: Style, rows: Vec<Desc>) -> Vec<Desc> {
    vec![Desc {
        style: Style { width: Dimension::Px(200.0), height: Dimension::Px(100.0), overflow: Overflow::Scroll, layout: Layout::List, ..style },
        key: Some("list".into()),
        children: rows,
        ..Desc::default()
    }]
}

fn reading_turn(loading: f32, gap: f32) -> Desc {
    let mut turn = column("turn", vec![words("intro"), part("page", loading)]);
    turn.children.extend((0..30).map(|i| words(&format!("line{i}"))));
    turn.style.gap = gap;
    turn
}

fn show(tree: &mut Tree, children: Vec<Desc>) {
    tree.reconcile(Desc { children, ..Desc::default() });
    tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
}

fn screen_y(tree: &Tree, key: &str) -> f32 {
    let list = tree.find("list").unwrap();
    tree.content_y(tree.find(key).unwrap(), list).unwrap() - tree.scroll_state(list, Axis::Y).unwrap().position
}

fn position(tree: &Tree) -> f32 {
    tree.scroll_state(tree.find("list").unwrap(), Axis::Y).unwrap().position
}

#[test]
fn content_growing_or_shrinking_above_the_screen_in_the_same_row_leaves_the_screen_still() {
    for scroll_anchor in [ScrollAnchor::Auto, ScrollAnchor::End] {
        let list = |page: f32| reading_list(Style { scroll_anchor, ..Style::default() }, vec![reading_turn(page, 8.0)]);
        let mut tree = tree_of((200.0, 100.0), list(20.0));
        for into in [0.0, 5.0, 19.0, 21.0, 27.0] {
            let top = tree.content_y(tree.find("line10").unwrap(), tree.find("list").unwrap()).unwrap();
            scroll_list(&mut tree, top + into);
            let held = if into < 20.0 { "line10" } else { "line11" };
            let before = screen_y(&tree, held);
            for page in [600.0, 610.5, 90.0, 20.0] {
                show(&mut tree, list(page));
                assert!((screen_y(&tree, held) - before).abs() < 0.01, "{held} moved {into} into it when the page became {page}");
                assert_eq!(tree.scroll_state(tree.find("list").unwrap(), Axis::Y).unwrap().target, position(&tree));
            }
        }
    }
}

#[test]
fn a_clipped_box_that_opens_above_the_screen_leaves_the_screen_still() {
    let list = |open: bool| {
        let mut clip = column("clip", vec![picture("web", 600.0)]);
        clip.style.overflow = Overflow::Hidden;
        clip.style.height = Dimension::Px(if open { 600.0 } else { 0.0 });
        let mut page = column("holder", vec![clip]);
        if !open {
            page.children.insert(0, words("loading"));
        }
        let mut turn = column("turn", vec![words("intro"), page]);
        turn.children.extend((0..30).map(|i| words(&format!("line{i}"))));
        reading_list(Style::default(), vec![turn])
    };
    let mut tree = tree_of((200.0, 100.0), list(false));
    scroll_list(&mut tree, 245.0);
    let before = screen_y(&tree, "line11");
    show(&mut tree, list(true));
    assert_eq!(screen_y(&tree, "line11"), before);
    show(&mut tree, list(false));
    assert_eq!(screen_y(&tree, "line11"), before);
}

#[test]
fn pictures_beside_a_full_height_bar_hold_the_screen() {
    let list = |page: f32| {
        let bar = Desc { style: Style { width: Dimension::Px(2.0), background: Some(Paint::Solid([9, 9, 9, 255])), ..Style::default() }, key: Some("bar".into()), ..Desc::default() };
        let pair = |i: usize| Desc { children: vec![picture(&format!("left{i}"), 60.0), picture(&format!("right{i}"), 60.0)], style: Style { flex_shrink: 0.0, ..Style::default() }, key: Some(format!("pair{i}")), ..Desc::default() };
        let mut body = column("body", vec![part("page", page)]);
        body.children.extend((0..12).map(pair));
        body.style.gap = 10.0;
        let quote = Desc { children: vec![bar, body], key: Some("quote".into()), ..Desc::default() };
        reading_list(Style::default(), vec![quote])
    };
    let mut tree = tree_of((200.0, 100.0), list(20.0));
    for (position, held) in [(330.0, "left4"), (376.0, "left5")] {
        scroll_list(&mut tree, position);
        let before = screen_y(&tree, held);
        show(&mut tree, list(700.0));
        assert_eq!(screen_y(&tree, held), before, "{held}");
        show(&mut tree, list(20.0));
        assert_eq!(screen_y(&tree, held), before, "{held} on the way back");
    }
}

#[test]
fn content_growing_above_a_blank_end_of_a_row_leaves_the_next_row_still() {
    let list = |page: f32| {
        let turn = column("turn", vec![words("intro"), part("page", page), words("last"), part("blank", 40.0)]);
        let next = column("next", (0..20).map(|i| words(&format!("next{i}"))).collect());
        reading_list(Style::default(), vec![turn, next])
    };
    let mut tree = tree_of((200.0, 100.0), list(20.0));
    scroll_list(&mut tree, 70.0);
    let before = screen_y(&tree, "next0");
    assert_eq!(before, 30.0);
    show(&mut tree, list(500.0));
    assert_eq!(screen_y(&tree, "next0"), before);
}

#[test]
fn content_growing_on_screen_or_below_does_not_scroll() {
    let list = |page: f32| {
        let mut turn = column("turn", (0..30).map(|i| words(&format!("line{i}"))).collect());
        turn.children.insert(12, part("page", page));
        reading_list(Style::default(), vec![turn])
    };
    let mut tree = tree_of((200.0, 100.0), list(20.0));
    for at in [0.0, 40.0, 200.0, 225.0] {
        scroll_list(&mut tree, at);
        show(&mut tree, list(500.0));
        assert_eq!(position(&tree), at);
        show(&mut tree, list(20.0));
        assert_eq!(position(&tree), at);
    }
}

#[test]
fn a_list_at_its_top_shows_content_added_at_the_start_of_its_first_row() {
    let mut tree = tree_of((200.0, 100.0), reading_list(Style::default(), vec![reading_turn(0.0, 0.0)]));
    let mut turn = reading_turn(0.0, 0.0);
    turn.children.insert(0, words("newest"));
    show(&mut tree, reading_list(Style::default(), vec![turn]));
    assert_eq!((position(&tree), screen_y(&tree, "newest")), (0.0, 0.0));
}

#[test]
fn removing_the_content_at_the_top_of_the_screen_keeps_the_row_where_it_was() {
    let list = |from: usize| {
        let mut turn = column("turn", (from..60).map(|i| words(&format!("line{i}"))).collect());
        turn.children.insert(0, words("intro"));
        reading_list(Style::default(), vec![words("before"), turn])
    };
    let mut tree = tree_of((200.0, 100.0), list(0));
    scroll_list(&mut tree, 300.0);
    show(&mut tree, list(30));
    assert_eq!(position(&tree), 300.0);
}

#[test]
fn content_growing_above_the_screen_leaves_what_shows_below_a_stuck_header_still() {
    let list = |page: f32| {
        let mut turn = reading_turn(page, 0.0);
        let mut header = words("header");
        header.style.position = Position::Sticky;
        header.style.inset = crate::style::Inset { top: Some(crate::style::InsetValue::Px(0.0)), ..Default::default() };
        turn.children.insert(0, header);
        reading_list(Style::default(), vec![turn])
    };
    let mut tree = tree_of((200.0, 100.0), list(20.0));
    scroll_list(&mut tree, 305.0);
    let before = screen_y(&tree, "line13");
    show(&mut tree, list(640.0));
    assert_eq!(screen_y(&tree, "line13"), before);
    assert_eq!(tree.rect(tree.find("header").unwrap()).unwrap().y, 0.0);
}

#[test]
fn a_nested_scroller_holds_the_screen_by_its_own_top() {
    let list = |page: f32, lines: usize| {
        let mut inner = column("inner", (0..lines).map(|i| words(&format!("inner{i}"))).collect());
        inner.style = Style { height: Dimension::Px(120.0), overflow: Overflow::Hidden, scroll_anchor: ScrollAnchor::End, ..inner.style };
        let mut turn = column("turn", vec![part("page", page), inner]);
        turn.children.extend((0..30).map(|i| words(&format!("line{i}"))));
        reading_list(Style::default(), vec![turn])
    };
    let mut tree = tree_of((200.0, 100.0), list(20.0, 10));
    scroll_list(&mut tree, 70.0);
    for (page, lines) in [(20.0, 14), (400.0, 14), (400.0, 30), (20.0, 31)] {
        show(&mut tree, list(page, lines));
        assert_eq!(screen_y(&tree, "inner"), -50.0, "page {page} with {lines} lines inside");
    }
}

#[test]
fn rows_on_screen_are_laid_out_at_once_when_content_above_them_changes_size() {
    let height = |i: usize| 10.0 + (i % 3) as f32 * 10.0;
    let list = |page: f32| {
        let mut rows: Vec<Desc> = (0..40).map(|i| part(&format!("before{i}"), height(i))).collect();
        rows.push(column("turn", vec![part("page", page), words("held")]));
        rows.extend((0..300).map(|i| part(&format!("after{i}"), height(i))));
        reading_list(Style::default(), rows)
    };
    for (from, to) in [(20.0, 900.0), (900.0, 20.0), (900.0, 0.0)] {
        let mut tree = tree_of((200.0, 100.0), list(from));
        for _ in 0..2 {
            let top = tree.content_y(tree.find("held").unwrap(), tree.find("list").unwrap()).unwrap();
            scroll_list(&mut tree, top - 0.0);
        }
        let before = screen_y(&tree, "held");
        show(&mut tree, list(to));
        assert!((screen_y(&tree, "held") - before).abs() < 0.01);
        for i in 0..340 {
            let (key, wanted) = if i < 40 { (format!("before{i}"), height(i)) } else { (format!("after{}", i - 40), height(i - 40)) };
            let rect = tree.rect(tree.find(&key).unwrap()).unwrap();
            if rect.y + rect.h > 0.0 && rect.y < 100.0 {
                assert_eq!(rect.h, wanted, "{key} is on screen");
            }
        }
    }
}

#[test]
fn a_wheel_glide_keeps_its_remaining_distance_when_content_above_grows() {
    let list = |page: f32| reading_list(Style::default(), vec![reading_turn(page, 0.0)]);
    let mut tree = tree_of((200.0, 100.0), list(20.0));
    scroll_list(&mut tree, 300.0);
    let id = tree.find("list").unwrap();
    tree.scroll_state_mut(id, Axis::Y).unwrap().target = 260.0;
    show(&mut tree, list(620.0));
    let state = tree.scroll_state(id, Axis::Y).unwrap();
    assert_eq!((state.position, state.target), (900.0, 860.0));
}

struct Dice(u64);

impl Dice {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
}

fn random_block(dice: &mut Dice, name: String, depth: usize) -> Desc {
    match dice.below(if depth == 0 { 4 } else { 7 }) {
        0 => picture(&name, 10.0 + dice.below(120) as f32),
        1 => part(&name, dice.below(80) as f32),
        2 | 3 => words(&name),
        kind => {
            let children = (0..1 + dice.below(5)).map(|i| random_block(dice, format!("{name}.{i}"), depth - 1)).collect();
            let mut inner = column(&name, children);
            inner.style.gap = dice.below(3) as f32 * 6.0;
            if kind == 6 {
                let bar = Desc { style: Style { width: Dimension::Px(3.0), ..Style::default() }, key: Some(format!("{name}|bar")), ..Desc::default() };
                let body = Desc { key: Some(format!("{name}|body")), ..inner };
                return Desc { children: vec![bar, body], style: Style { flex_shrink: 0.0, ..Style::default() }, key: Some(name), ..Desc::default() };
            }
            inner
        }
    }
}

fn random_change(dice: &mut Dice, desc: &mut Desc, count: &mut usize) {
    let sized = matches!(desc.style.height, Dimension::Px(_)) && desc.text.is_none();
    if sized && dice.below(6) == 0 {
        desc.style.height = Dimension::Px(dice.below(700) as f32);
    }
    if desc.children.len() > 1 && !desc.children[0].key.as_deref().unwrap().ends_with("bar") {
        if dice.below(12) == 0 {
            desc.children.remove(dice.below(desc.children.len()));
        }
        if dice.below(12) == 0 {
            *count += 1;
            let added = random_block(dice, format!("new{count}"), 1);
            desc.children.insert(dice.below(desc.children.len() + 1), added);
        }
    }
    for child in &mut desc.children {
        random_change(dice, child, count);
    }
}

#[test]
fn random_changes_never_move_the_first_content_on_screen() {
    let (mut held, mut moved_rows) = (0, 0);
    for seed in 1..=300u64 {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut list = reading_list(Style::default(), Vec::new());
        list[0].children = (0..2 + dice.below(8)).map(|i| column(&format!("row{i}"), (0..1 + dice.below(8)).map(|j| random_block(&mut dice, format!("row{i}/{j}"), 2)).collect())).collect();
        let mut tree = tree_of((200.0, 100.0), list.clone());
        let id = tree.find("list").unwrap();
        let mut count = 0;
        for step in 0..12 {
            catch_up(&mut tree);
            let max = tree.scroll_max(id, Axis::Y);
            if max < 2.0 {
                break;
            }
            let at = 1.0 + dice.below(max as usize) as f32;
            scroll_list(&mut tree, at.min(max));
            let at = position(&tree);
            let rows = tree.children(id).to_vec();
            let first = rows.iter().position(|&row| tree.node(row).list_y + tree.laid_out_size(row).1 > at);
            let anchor = first.and_then(|first| tree.content_at(&rows, first, at, 100.0)).map(|(_, held)| held);
            random_change(&mut dice, &mut list[0], &mut count);
            list[0].style.height = Dimension::Px(100.0);
            show(&mut tree, list.clone());
            catch_up(&mut tree);
            let Some(anchor) = anchor.filter(|_| at > 0.0) else { continue };
            let Some((row, top)) = tree.content_top(id, anchor) else { continue };
            let now = position(&tree);
            let wanted = tree.node(row).list_y + top - (anchor.y - at);
            let (lowest, highest) = (0.0, tree.scroll_max(id, Axis::Y));
            assert!((now - wanted.clamp(lowest, highest)).abs() < 0.05, "seed {seed} step {step}: at {now} instead of {wanted}, was {at}");
            held += 1;
            moved_rows += usize::from((now - at).abs() > 1.0);
        }
    }
    assert!(held > 1000 && moved_rows > 300, "{held} held, {moved_rows} of them scrolled to stay in place");
}
