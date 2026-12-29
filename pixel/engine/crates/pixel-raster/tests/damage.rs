use pixel_core::fonts::FontRegistry;
use pixel_core::scene::{Damage, Frame, Item, Scene, Shift, ViewFrame};
use pixel_core::surfaces::{Rect, merge_damage};
use pixel_core::zoom::Zoomed;
use pixel_core::*;
use pixel_raster::{Raster, RasterOptions};

const CLEAR: Color = [12, 14, 18, 255];

fn fonts() -> FontRegistry {
    let face = |bytes: &'static [u8]| pixel_core::face::FontFace::parse(bytes).unwrap();
    FontRegistry::new(
        face(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")),
        face(include_bytes!("../../../assets/fonts/InterVariable.ttf")),
    )
}

struct Screen {
    tree: Tree,
    fonts: FontRegistry,
    scene: Scene,
    zoomed: Zoomed,
    drawn: Raster,
    size: (u32, u32),
    frames: usize,
    painted: u64,
    shifts: usize,
    label: String,
    layered: bool,
}

impl Screen {
    fn new(size: (u32, u32), children: Vec<Desc>) -> Self {
        let mut tree = Tree::new((size.0 as f32, size.1 as f32));
        tree.reconcile(Desc { children, ..Desc::default() });
        let mut screen = Screen { tree, fonts: fonts(), scene: Scene::default(), zoomed: Zoomed::default(), drawn: Raster::new(), size, frames: 0, painted: 0, shifts: 0, label: String::new(), layered: false };
        screen.frame();
        screen
    }

    fn id(&self, key: &str) -> NodeId {
        self.tree.find(key).unwrap_or_else(|| panic!("no node {key}"))
    }

    fn frame(&mut self) -> Option<Vec<Rect>> {
        self.frame_with(&[])
    }

    fn frame_with(&mut self, extra: &[Rect]) -> Option<Vec<Rect>> {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        self.tree.flush_layout(&mut self.fonts, 16.0);
        while self.tree.rows_pending() {
            self.tree.catch_up_rows(&self.fonts, until);
            self.tree.flush_layout(&mut self.fonts, 16.0);
        }
        let Recorded { scene, damage: changed, shift } = record_changes(&mut self.tree, &self.fonts, &self.scene, self.frames == 0);
        let size = self.size;
        let mut shift = shift.map(|mut shift| {
            shift.over = shift.over.into_iter().map(|r| r.clamped(size.0, size.1)).filter(|r| !r.is_empty()).collect();
            shift
        });
        self.scene = scene;
        self.frames += 1;
        let window = PxRect { x: 0.0, y: 0.0, w: size.0 as f32, h: size.1 as f32 };
        let whole = changed.is_none();
        let mut rects: Vec<Rect> = changed.unwrap_or_default().iter().map(|r| Rect::covering(r.outset(1.0))).chain(extra.iter().copied()).collect();
        self.zoomed.update(&self.scene, window, &mut rects, &mut shift, self.tree.any_zoomed());
        self.shifts += usize::from(shift.is_some());
        let parts = (!whole).then(|| merge_damage(rects.into_iter().map(|r| r.clamped(size.0, size.1)).filter(|r| !r.is_empty()).collect()));
        let damage = match &parts {
            None => Damage::Whole,
            Some(parts) if parts.is_empty() => Damage::None,
            Some(parts) => Damage::Parts(parts),
        };
        self.painted += parts.as_ref().map_or(u64::from(self.size.0 * self.size.1), |p| p.iter().map(|r| r.area()).sum());
        let fresh_scene = record_scene(&self.tree, &self.fonts);
        if let Some(drift) = drift(&fresh_scene.root, &self.scene.root) {
            panic!("{}: frame {} kept a stale recording: {drift}", self.label, self.frames);
        }
        let shown = self.zoomed.scene().unwrap_or(&self.scene);
        let mut fresh_zoom = Zoomed::default();
        fresh_zoom.update(&fresh_scene, window, &mut Vec::new(), &mut None, self.tree.any_zoomed());
        let drawn = render(&mut self.drawn, &self.fonts, shown, self.size, damage, shift, self.layered).to_vec();
        let mut fresh = Raster::new();
        let expected = render(&mut fresh, &self.fonts, fresh_zoom.scene().unwrap_or(&fresh_scene), self.size, Damage::Whole, None, false);
        let off = |a: &[u8], b: &[u8]| if self.layered { a.iter().zip(b).any(|(p, q)| p.abs_diff(*q) > 2) } else { a != b };
        if drawn.chunks_exact(4).zip(expected.chunks_exact(4)).any(|(a, b)| off(a, b)) {
            let wrong = drawn.chunks_exact(4).zip(expected.chunks_exact(4)).enumerate().filter(|(_, (a, b))| a != b);
            let (count, bounds) = wrong.fold((0, Rect::default()), |(n, b), (i, _)| {
                (n + 1, b.union(Rect { x: i as u32 % self.size.0, y: i as u32 / self.size.0, w: 1, h: 1 }))
            });
            explain(&shown.root, &drawn, &expected, self.size.0);
            panic!("{}: frame {} drew {count} pixels wrong within {bounds:?}, damage was {parts:?}", self.label, self.frames);
        }
        parts
    }
}

fn explain(root: &Item, drawn: &[u8], expected: &[u8], width: u32) {
    fn walk(item: &Item, x: f32, y: f32) {
        for op in item.ops.iter().chain(&item.inner).chain(&item.after) {
            if op.reach().is_some_and(|r| r.contains(x, y)) {
                eprintln!("node {} clips {} bounds {:?} op {op:?}", item.node, item.clips, item.bounds);
            }
        }
        for child in &item.children {
            walk(child, x, y);
        }
    }
    let wrong: Vec<(u32, u32)> = drawn
        .chunks_exact(4)
        .zip(expected.chunks_exact(4))
        .enumerate()
        .filter(|(_, (a, b))| a != b)
        .map(|(i, _)| (i as u32 % width, i as u32 / width))
        .collect();
    eprintln!("first wrong pixels: {:?}", &wrong[..wrong.len().min(20)]);
    walk(root, wrong[0].0 as f32 + 0.5, wrong[0].1 as f32 + 0.5);
}

fn render(raster: &mut Raster, fonts: &FontRegistry, scene: &Scene, size: (u32, u32), damage: Damage<'_>, shift: Option<Shift>, layered: bool) -> Vec<u8> {
    let views = [ViewFrame { view: 0, origin_x: 0, size, clear: CLEAR, scene, damage, shift: shift.as_ref(), surface_shifts: &[] }];
    let frame = Frame { window: size, fonts, views: &views, divider: None, overlay: &[], relayout: false, input: None };
    let options = RasterOptions { scroll_layer: layered, direct: layered, host_surfaces: false };
    let shown = raster.render(&frame, options);
    let mut pixels = shown.canvas.pixels.clone();
    if !shown.premultiplied {
        for px in pixels.chunks_exact_mut(4) {
            let a = u32::from(px[3]);
            for c in &mut px[..3] {
                *c = ((u32::from(*c) * a + 127) / 255) as u8;
            }
        }
    }
    let stride = size.0 as usize * 4;
    for layer in shown.layers {
        let area = layer.area;
        for y in area.y as usize..(area.y + area.h) as usize {
            let at = y * stride + area.x as usize * 4;
            pixels[at..at + area.w as usize * 4].copy_from_slice(&shown.canvas.pixels[at..at + area.w as usize * 4]);
        }
        for under in &layer.under {
            let rect = under.rect;
            let row = rect.w as usize * 4;
            for y in 0..rect.h as usize {
                let at = (rect.y as usize + y) * stride + rect.x as usize * 4;
                pixels[at..at + row].copy_from_slice(&under.rgba[y * row..(y + 1) * row]);
            }
        }
        let overlays = &layer.overlays;
        for overlay in overlays.iter().filter(|o| !o.above).chain(overlays.iter().filter(|o| o.above)) {
            let rect = overlay.pixels.rect;
            for (i, src) in overlay.pixels.rgba.chunks_exact(4).enumerate() {
                let (x, y) = (rect.x + i as u32 % rect.w, rect.y + i as u32 / rect.w);
                let at = y as usize * stride + x as usize * 4;
                let a = u32::from(src[3]);
                for c in 0..4 {
                    let s = if c == 3 { 255 } else { u32::from(src[c]) };
                    pixels[at + c] = ((s * a + u32::from(pixels[at + c]) * (255 - a) + 127) / 255) as u8;
                }
            }
        }
    }
    pixels
}

fn drift(fresh: &Item, kept: &Item) -> Option<String> {
    if fresh == kept {
        return None;
    }
    if fresh.children.len() == kept.children.len() {
        for (a, b) in fresh.children.iter().zip(&kept.children) {
            if let Some(found) = drift(a, b) {
                return Some(found);
            }
        }
    }
    Some(format!(
        "node {} differs: fresh {:?} {:?} {:?} children {:?}, kept {:?} {:?} {:?} children {:?}",
        fresh.node,
        fresh.bounds,
        fresh.ops,
        fresh.inner,
        fresh.children.iter().map(|c| c.node).collect::<Vec<_>>(),
        kept.bounds,
        kept.ops,
        kept.inner,
        kept.children.iter().map(|c| c.node).collect::<Vec<_>>()
    ))
}

fn solid(color: Color) -> Option<Paint> {
    Some(Paint::Solid(color))
}

fn px(v: f32) -> Dimension {
    Dimension::Px(v)
}

fn text(key: &str, words: &str) -> Desc {
    Desc { key: Some(key.into()), text: Some(words.into()), style: Style { color: Some([220, 220, 220, 255]), ..Style::default() }, ..Desc::default() }
}

fn boxed(key: &str, style: Style, children: Vec<Desc>) -> Desc {
    Desc { key: Some(key.into()), style, children, ..Desc::default() }
}

fn scroll_tree(translation_y: f32) -> std::sync::Arc<pixel_core::surfaces::ScrollTree> {
    let mut identity = [0.0f32; 16];
    identity[0] = 1.0;
    identity[5] = 1.0;
    identity[10] = 1.0;
    identity[15] = 1.0;
    let mut to_screen = identity;
    to_screen[13] = translation_y;
    std::sync::Arc::new(pixel_core::surfaces::ScrollTree {
        nodes: vec![pixel_core::surfaces::ScrollNode {
            element_id: 11,
            id: 2,
            parent_id: 1,
            transform_id: 2,
            container_scroll_node_id: -1,
            container_origin: (0, 0),
            container_bounds: (400, 100),
            bounds: (400, 900),
            scroll_offset: (0.0, -translation_y),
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
fn a_scrolled_surface_with_rounded_corners_draws_like_a_fresh_frame() {
    let surface = 0x5c00_0020;
    let (width, height) = (400u32, 100u32);
    let stride = width as usize * 4;
    let pixels = |offset: u32| -> Vec<u8> {
        (0..height)
            .flat_map(|y| {
                (0..width).flat_map(move |x| {
                    let row = y + offset;
                    [((row * 3 + x) % 251) as u8, ((row * 7 + x * 2) % 241) as u8, ((row * 11 + x * 3) % 239) as u8, 255]
                })
            })
            .collect()
    };
    let old = pixels(0);
    let new = pixels(20);
    pixel_core::surfaces::write_with_scroll(surface, width, height, None, &old, stride, Some(scroll_tree(0.0)));
    let mut tree = Tree::new((width as f32, height as f32));
    tree.reconcile(Desc {
        children: vec![
            Desc {
                surface: Some(surface),
                style: Style {
                    width: px(width as f32),
                    height: px(height as f32),
                    flex_shrink: 0.0,
                    corner_radius: [6.0, 6.0, 8.0, 8.0],
                    ..Style::default()
                },
                ..Desc::default()
            },
            Desc {
                style: Style {
                    position: Position::Absolute,
                    inset: Inset::top_left(0.0, 0.0),
                    width: px(width as f32),
                    height: px(height as f32),
                    border: Some(Border::all(2.0, [30, 60, 90, 255])),
                    corner_radius: [20.0, 20.0, 20.0, 20.0],
                    ..Style::default()
                },
                ..Desc::default()
            },
            Desc {
                style: Style {
                    position: Position::Absolute,
                    inset: Inset::top_left(30.0, 40.0),
                    width: px(40.0),
                    height: px(20.0),
                    background: solid([250, 20, 20, 255]),
                    corner_radius: [3.0; 4],
                    ..Style::default()
                },
                ..Desc::default()
            },
        ],
        ..Desc::default()
    });
    let mut fonts = fonts();
    tree.flush_layout(&mut fonts, 16.0);
    let scene = record_scene(&tree, &fonts);
    let options = RasterOptions { scroll_layer: false, direct: false, host_surfaces: false };
    let render = |raster: &mut Raster, damage: Damage<'_>, shifts: &[pixel_core::surfaces::SurfaceShift]| {
        let views = [ViewFrame { view: 0, origin_x: 0, size: (width, height), clear: CLEAR, scene: &scene, damage, shift: None, surface_shifts: shifts }];
        let frame = Frame { window: (width, height), fonts: &fonts, views: &views, divider: None, overlay: &[], relayout: false, input: None };
        let shown = raster.render(&frame, options);
        (shown.canvas.pixels.clone(), shown.painted.to_vec())
    };
    let mut raster = Raster::new();
    let (first, _) = render(&mut raster, Damage::Whole, &[]);
    assert_eq!(first.len(), (width * height * 4) as usize);
    let update = pixel_core::surfaces::write_with_scroll(surface, width, height, None, &new, stride, Some(scroll_tree(-20.0)));
    let mut parts = update.changed;
    let whole = Rect::sized(width, height);
    parts.push(Rect { h: 6, ..whole });
    parts.push(Rect { y: height - 8, h: 8, ..whole });
    let dy = update.shift.unwrap().dy;
    let moved_top = dy.max(0) as u32;
    let moved_bottom = (height as i32 - 8 + dy).clamp(0, height as i32) as u32;
    if moved_top < height {
        parts.push(Rect { y: moved_top, h: 6.min(height - moved_top), ..whole });
    }
    if moved_bottom < height {
        parts.push(Rect { y: moved_bottom, h: 8.min(height - moved_bottom), ..whole });
    }
    let parts = merge_damage(parts);
    let shifts: Vec<_> = update.shift.into_iter().collect();
    let (shifted, painted) = render(&mut raster, Damage::Parts(&parts), &shifts);
    let quiet = Rect { x: 300, y: 40, w: 40, h: 20 };
    assert!(painted.iter().all(|rect| !rect.intersects(quiet)), "border interior repainted: {painted:?} parts {parts:?}");
    let mut fresh = Raster::new();
    let (expected, _) = render(&mut fresh, Damage::Whole, &[]);
    let wrong: Vec<(u32, u32)> = shifted
        .chunks_exact(4)
        .zip(expected.chunks_exact(4))
        .enumerate()
        .filter(|(_, (a, b))| a != b)
        .map(|(i, _)| (i as u32 % width, i as u32 / width))
        .collect();
    assert!(wrong.is_empty(), "{} pixels differ, first {:?}", wrong.len(), &wrong[..wrong.len().min(20)]);
    pixel_core::surfaces::remove(surface);
}

#[test]
fn a_spinner_tick_damages_only_the_glyph() {
    let frames = ["⠋", "⠙", "⠹", "⠸"];
    let mut screen = Screen::new(
        (400, 200),
        vec![
            boxed("bar", Style { flex_direction: FlexDirection::Row, background: solid([30, 30, 40, 255]), padding: Edges::all(4.0), ..Style::default() }, vec![
                text("spin", frames[0]),
                text("label", " working on it"),
            ]),
            text("body", "a long body of text that stays the same the whole time"),
        ],
    );
    let spin = screen.id("spin");
    for tick in 1..12 {
        screen.tree.update(spin, Props { text: Some(frames[tick % 4].into()), style: Style { color: Some([220, 220, 220, 255]), ..Style::default() }, key: Some("spin".into()), ..Props::default() });
        let parts = screen.frame().expect("a spinner tick is not a whole repaint");
        let area: u64 = parts.iter().map(|r| r.area()).sum();
        assert!(area < 60 * 40, "tick {tick} painted {area}px: {parts:?}");
    }
}

#[test]
fn a_plain_input_that_grows_or_shrinks_shows_the_letters_its_new_width_allows() {
    let field = |width: f32| {
        vec![Desc {
            key: Some("in".into()),
            style: Style { width: px(width), height: px(24.0), overflow: Overflow::Visible, wrap: false, ..Style::default() },
            input: Some(InputProps { initial: "the quick brown fox jumps over the lazy dog".into(), ..InputProps::default() }),
            ..Desc::default()
        }]
    };
    let mut screen = Screen::new((300, 60), field(80.0));
    for width in [120.0, 80.0, 200.0, 40.0] {
        screen.label = format!("input at {width}px");
        screen.tree.reconcile(Desc { children: field(width), ..Desc::default() });
        screen.frame();
    }
}

#[test]
fn typing_at_the_end_of_a_line_damages_the_new_letters_not_the_line() {
    let mut screen = Screen::new(
        (600, 120),
        vec![Desc {
            key: Some("in".into()),
            style: Style { width: px(580.0), height: px(40.0), padding: Edges::all(4.0), background: solid([20, 20, 20, 255]), ..Style::default() },
            input: Some(InputProps { initial: "the quick brown fox jumps over".into(), caret_color: [255, 0, 0, 255], ..InputProps::default() }),
            ..Desc::default()
        }],
    );
    let id = screen.id("in");
    screen.tree.set_focus(Some(id));
    screen.tree.edit_input(id, |input| input.set_cursor(30, false));
    screen.frame();
    for letter in ["!", "?", "a", "b"] {
        screen.tree.edit_input(id, |input| input.insert(letter));
        let parts = screen.frame().expect("typing is not a whole repaint");
        let area: u64 = parts.iter().map(|r| r.area()).sum();
        assert!(area < 80 * 60, "typing {letter} painted {area}px: {parts:?}");
    }
}

#[test]
fn hover_repaints_only_the_nodes_the_pointer_crossed() {
    let row = |key: &str| boxed(key, Style { height: px(20.0), background: solid([30, 30, 30, 255]), hover_background: Some([90, 30, 30, 255]), ..Style::default() }, vec![text(&format!("{key}-label"), key)]);
    let mut screen = Screen::new((300, 200), (0..8).map(|i| row(&format!("row{i}"))).collect());
    for y in [5.0, 25.0, 45.0, 45.5, 150.0, 199.0] {
        hover(&mut screen.tree, Some((10.0, y)));
        if let Some(parts) = screen.frame() {
            let area: u64 = parts.iter().map(|r| r.area()).sum();
            assert!(area <= 300 * 50, "moving to {y} painted {area}px: {parts:?}");
        }
    }
    hover(&mut screen.tree, None);
    screen.frame();
}

#[test]
fn an_image_that_finishes_decoding_repaints_where_it_sits() {
    let dir = std::env::temp_dir().join("pixel-damage-image-test");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("tile.png");
    image::RgbaImage::from_pixel(4, 2, image::Rgba([0, 200, 0, 255])).save(&path).unwrap();
    let mut screen = Screen::new(
        (300, 120),
        vec![
            text("above", "an image below"),
            Desc {
                key: Some("img".into()),
                style: Style { width: px(40.0), ..Style::default() },
                image: Some(ImageProps { src: path.to_string_lossy().to_string(), equal_to: Vec::new(), glyph: None }),
                children: vec![Desc { style: Style { background: solid([50, 50, 50, 255]), ..Style::default() }, slot: Some(SlotKind::Placeholder), ..Desc::default() }],
                ..Desc::default()
            },
        ],
    );
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    let img = screen.id("img");
    loop {
        let drained = pixel_core::image_cache::drain_completed();
        if drained.landed || drained.redraw {
            screen.tree.invalidate_images(drained.landed);
        }
        screen.frame();
        let rect = screen.tree.rect(img).unwrap();
        if pixel_core::image_cache::drawn_status(&path.to_string_lossy(), &[], rect.w as u32, rect.h as u32) == pixel_core::image_cache::ImageStatus::Ready {
            screen.frame();
            break;
        }
        assert!(std::time::Instant::now() < until, "the image never decoded");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

#[test]
fn an_image_redecoded_larger_repaints_with_the_sharper_pixels() {
    let dir = std::env::temp_dir().join("pixel-damage-image-test");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("noise.png");
    image::RgbaImage::from_fn(200, 400, |x, y| image::Rgba([(x * 37 ^ y * 11) as u8, (x * 5 + y * 3) as u8, (x ^ y) as u8, 255])).save(&path).unwrap();
    let src = path.to_string_lossy().to_string();
    let page = |width: f32| {
        vec![Desc {
            key: Some("img".into()),
            style: Style { width: px(width), height: px(width * 2.0), ..Style::default() },
            image: Some(ImageProps { src: src.clone(), equal_to: Vec::new(), glyph: None }),
            ..Desc::default()
        }]
    };
    let mut screen = Screen::new((300, 220), page(25.0));
    let wait = |screen: &mut Screen, until: fn(&pixel_core::image_cache::Drained) -> bool| {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            let drained = pixel_core::image_cache::drain_completed();
            if drained.landed || drained.redraw {
                screen.tree.invalidate_images(drained.landed);
            }
            screen.frame();
            if until(&drained) {
                return;
            }
            assert!(std::time::Instant::now() < deadline, "the decode never landed");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    };
    wait(&mut screen, |d| d.landed);
    screen.label = "drawn larger than its first decode".into();
    screen.tree.reconcile(Desc { children: page(100.0), ..Desc::default() });
    screen.frame();
    wait(&mut screen, |d| d.redraw);
}

#[test]
fn scrolling_a_list_and_sticky_headers_match_a_full_repaint() {
    let rows = (0..40)
        .map(|i| {
            let mut row = boxed(&format!("row{i}"), Style { padding: Edges::all(2.0), background: solid([20 + i as u8 * 3, 30, 40, 255]), ..Style::default() }, vec![text(&format!("t{i}"), &format!("row {i} with some words"))]);
            if i % 10 == 0 {
                row.style.position = Position::Sticky;
                row.style.inset = Inset { top: Some(InsetValue::Px(0.0)), ..Inset::default() };
            }
            row
        })
        .collect();
    let mut screen = Screen::new(
        (300, 200),
        vec![boxed("list", Style { height: px(160.0), overflow: Overflow::Scroll, layout: Layout::List, ..Style::default() }, rows), text("footer", "footer")],
    );
    let list = screen.id("list");
    for position in [10.0, 13.0, 80.0, 400.0, 401.0, 2000.0, 0.0, 33.0] {
        screen.label = format!("scroll to {position}");
        screen.tree.scroll_state_mut(list, Axis::Y).unwrap().position = position;
        screen.tree.invalidate(list, Invalidation::Place);
        screen.frame();
    }
}

#[test]
fn closing_a_modal_brings_the_caret_back() {
    let mut screen = Screen::new((300, 160), vec![editor(), boxed("overlay", Style { height: px(40.0), background: solid([60, 60, 90, 255]), ..Style::default() }, vec![])]);
    let (editor, overlay) = (screen.id("editor"), screen.id("overlay"));
    screen.tree.set_focus(Some(editor));
    screen.frame();
    let modal = |on: bool| Props { modal: on, key: Some("overlay".into()), style: Style { height: px(40.0), background: solid([60, 60, 90, 255]), ..Style::default() }, ..Props::default() };
    screen.tree.update(overlay, modal(true));
    screen.label = "open modal".into();
    screen.frame();
    screen.tree.remove(overlay);
    screen.label = "close modal".into();
    screen.frame();
}

#[test]
fn an_input_that_takes_focus_as_it_appears_hides_the_old_caret() {
    let mut screen = Screen::new((300, 160), vec![editor()]);
    let editor = screen.id("editor");
    screen.tree.set_focus(Some(editor));
    screen.frame();
    let palette = screen.tree.create(Props {
        key: Some("palette".into()),
        input: Some(InputProps { auto_focus: true, initial: "find".into(), ..InputProps::default() }),
        style: Style { width: px(200.0), height: px(30.0), ..Style::default() },
        ..Props::default()
    });
    screen.tree.append(screen.tree.root(), palette);
    screen.label = "palette opens".into();
    screen.frame();
    screen.tree.remove(palette);
    screen.tree.set_focus(Some(editor));
    screen.label = "palette closes".into();
    screen.frame();
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }

    fn chance(&mut self, percent: u64) -> bool {
        self.next() % 100 < percent
    }

    fn color(&mut self) -> Color {
        let alpha = if self.chance(25) { 120 } else { 255 };
        [self.below(256) as u8, self.below(256) as u8, self.below(256) as u8, alpha]
    }

    fn words(&mut self) -> String {
        const WORDS: [&str; 10] = ["pixel", "damage", "a", "frame", "of", "text", "wraps", "here", "émoji 😀", "x"];
        (0..1 + self.below(8)).map(|_| WORDS[self.below(WORDS.len())]).collect::<Vec<_>>().join(" ")
    }
}

struct Model {
    rng: Rng,
    next_key: usize,
}

impl Model {
    fn key(&mut self) -> String {
        self.next_key += 1;
        format!("k{}", self.next_key)
    }

    fn node(&mut self, depth: usize, in_scroller: bool) -> Desc {
        let key = self.key();
        if depth > 2 || self.rng.chance(35) {
            let mut leaf = text(&key, &self.rng.words());
            leaf.style.wrap = self.rng.chance(50);
            leaf.style.color = Some(self.rng.color());
            if self.rng.chance(20) {
                leaf.style.hover_color = Some(self.rng.color());
            }
            return leaf;
        }
        let mut style = self.style();
        if in_scroller && self.rng.chance(20) {
            style.position = Position::Sticky;
            style.z_index = self.rng.below(3) as i32 - 1;
            style.inset = Inset { top: Some(InsetValue::Px(0.0)), ..Inset::default() };
            style.background = solid(self.rng.color());
        }
        let scroller = style.overflow == Overflow::Scroll;
        let children = (0..self.rng.below(4)).map(|_| self.node(depth + 1, scroller)).collect();
        boxed(&key, style, children)
    }

    fn style(&mut self) -> Style {
        let rng = &mut self.rng;
        let mut style = Style {
            flex_direction: if rng.chance(50) { FlexDirection::Row } else { FlexDirection::Column },
            padding: Edges::all(rng.below(6) as f32),
            gap: rng.below(4) as f32,
            flex_shrink: 0.0,
            ..Style::default()
        };
        if rng.chance(60) {
            style.background = solid(rng.color());
        }
        if rng.chance(30) {
            let side = BorderSide { width: 1.0 + rng.below(3) as f32, color: rng.color() };
            style.border = Some(if rng.chance(50) {
                Border { top: Some(side), right: Some(side), bottom: Some(side), left: Some(side) }
            } else {
                Border { top: Some(side), bottom: Some(side), ..Border::default() }
            });
        }
        if rng.chance(30) {
            style.corner_radius = [rng.below(8) as f32; 4];
        }
        if rng.chance(30) {
            style.width = px(20.0 + rng.below(200) as f32);
        }
        if rng.chance(30) {
            style.height = px(10.0 + rng.below(120) as f32);
        }
        if rng.chance(20) {
            style.hover_background = Some(rng.color());
        }
        if rng.chance(10) {
            style.background_blend = BlendMode::Source;
        }
        match rng.below(6) {
            0 => style.overflow = Overflow::Hidden,
            1 => {
                style.overflow = Overflow::Scroll;
                style.height = px(30.0 + rng.below(80) as f32);
            }
            _ => {}
        }
        style
    }

    fn mutate(&mut self, desc: &mut Desc) -> String {
        let count = count(desc);
        let index = 1 + self.rng.below(count.saturating_sub(1));
        let Some(target) = nth(desc, index) else { return "nothing".into() };
        let what = self.rng.below(10);
        match what {
            0 => target.style.background = if self.rng.chance(80) { solid(self.rng.color()) } else { None },
            1 => target.style.color = Some(self.rng.color()),
            2 if target.text.is_some() => {
                let mut words = target.text.take().unwrap_or_default();
                if self.rng.chance(50) && !words.is_empty() {
                    words.pop();
                } else {
                    words.push_str(&self.rng.words());
                }
                target.text = Some(words);
            }
            3 => target.style.width = if self.rng.chance(70) { px(10.0 + self.rng.below(240) as f32) } else { Dimension::Auto },
            4 if target.text.is_none() => {
                let at = self.rng.below(target.children.len() + 1);
                let scroller = target.style.overflow == Overflow::Scroll;
                let child = self.node(2, scroller);
                target.children.insert(at, child);
            }
            5 if !target.children.is_empty() => {
                let at = self.rng.below(target.children.len());
                target.children.remove(at);
            }
            6 if target.children.len() > 1 => {
                let from = self.rng.below(target.children.len());
                let child = target.children.remove(from);
                let to = self.rng.below(target.children.len() + 1);
                target.children.insert(to, child);
            }
            7 if target.text.is_none() => target.style = Style { overflow: target.style.overflow, height: target.style.height, ..self.style() },
            8 if target.style.position != Position::Flow => target.style.z_index = self.rng.below(3) as i32 - 1,
            _ => target.style.corner_radius = [self.rng.below(10) as f32; 4],
        }
        format!("change {what} on node {index}")
    }
}

fn count(desc: &Desc) -> usize {
    1 + desc.children.iter().map(count).sum::<usize>()
}

fn nth(desc: &mut Desc, n: usize) -> Option<&mut Desc> {
    fn walk<'a>(desc: &'a mut Desc, n: &mut usize) -> Option<&'a mut Desc> {
        if *n == 0 {
            return Some(desc);
        }
        *n -= 1;
        for child in &mut desc.children {
            if let Some(found) = walk(child, n) {
                return Some(found);
            }
        }
        None
    }
    let mut n = n;
    walk(desc, &mut n)
}

fn editor() -> Desc {
    Desc {
        key: Some("editor".into()),
        style: Style { width: px(300.0), padding: Edges::all(4.0), background: solid([25, 25, 25, 255]), wrap: true, flex_shrink: 0.0, ..Style::default() },
        input: Some(InputProps { initial: "edit me".into(), caret_color: [250, 200, 0, 255], selection_color: [40, 80, 160, 255], active_line: Some([35, 35, 45, 255]), ..InputProps::default() }),
        ..Desc::default()
    }
}

#[test]
fn random_mutations_draw_the_same_pixels_as_a_full_repaint() {
    random_mutations(false);
}

#[test]
fn random_mutations_around_zoomed_boxes_draw_the_same_pixels_as_a_full_repaint() {
    random_mutations(true);
}

fn make_zoomable(desc: &mut Desc, rng: &mut Rng) {
    if desc.text.is_none() && desc.input.is_none() && rng.chance(45) {
        desc.style.pinch_zoom = Some(6.0);
    }
    for child in &mut desc.children {
        make_zoomable(child, rng);
    }
}

#[test]
fn content_changing_where_only_the_zoom_brings_it_into_view_is_repainted() {
    let mut children = vec![boxed(
        "port",
        Style { width: px(200.0), height: px(100.0), overflow: Overflow::Hidden, flex_shrink: 0.0, ..Style::default() },
        vec![boxed(
            "zoom",
            Style { width: px(200.0), height: px(200.0), flex_shrink: 0.0, flex_direction: FlexDirection::Column, pinch_zoom: Some(4.0), ..Style::default() },
            (0..10).map(|i| boxed(&format!("row{i}"), Style { height: px(20.0), flex_shrink: 0.0, background: solid([20 * i as u8, 90, 40, 255]), ..Style::default() }, vec![])).collect(),
        )],
    )];
    let mut screen = Screen::new((300, 200), children.clone());
    let zoom = screen.id("zoom");
    screen.tree.zoom_about(zoom, (0.0, 200.0), 2.0);
    screen.frame();
    let shown = |screen: &Screen, row: &str| {
        let zoom = screen.tree.zoom_of(zoom).unwrap();
        (screen.tree.rect(screen.id(row)).unwrap().y - zoom.y) * zoom.scale
    };
    assert!(screen.tree.rect(screen.id("row5")).unwrap().y >= 100.0 && shown(&screen, "row5") < 100.0, "the row is past the edge of the port until the box is zoomed");
    children[0].children[0].children[5].style.background = solid([250, 10, 10, 255]);
    screen.tree.reconcile(Desc { children, ..Desc::default() });
    screen.label = "recolor".into();
    screen.frame();
}

#[test]
fn a_strip_of_a_surface_changing_in_a_zoomed_box_leaves_no_stale_edges() {
    let surface = 0x5a00_0001;
    let mut pixels = vec![40u8; 100 * 100 * 4];
    let stride = 100 * 4;
    pixel_core::surfaces::write(surface, 100, 100, None, &pixels, stride);
    let page = Desc { surface: Some(surface), ..boxed("page", Style { width: px(100.0), height: px(100.0), flex_shrink: 0.0, ..Style::default() }, vec![]) };
    let zoomable = Style { width: px(100.0), height: px(100.0), flex_shrink: 0.0, pinch_zoom: Some(4.0), ..Style::default() };
    let mut screen = Screen::new((200, 200), vec![boxed("zoom", zoomable, vec![page])]);
    let zoom = screen.id("zoom");
    for scale in [4.0, 0.6, 0.7] {
        screen.tree.zoom_about(zoom, (50.0, 50.0), scale);
        screen.frame();
        for (x, shade) in [(47, 250), (52, 5), (50, 200)] {
            for y in 40..60 {
                pixels[y * stride + x * 4..][..3].fill(shade);
            }
            pixel_core::surfaces::write(surface, 100, 100, None, &pixels, stride);
            screen.label = format!("column {x} at {:?}", screen.tree.zoom_of(zoom));
            screen.frame_with(&[Rect { x: x as u32, y: 40, w: 1, h: 20 }]);
        }
    }
    pixel_core::surfaces::remove(surface);
}

fn zoomable_keys(desc: &Desc, out: &mut Vec<String>) {
    if desc.style.pinch_zoom.is_some() {
        out.extend(desc.key.clone());
    }
    desc.children.iter().for_each(|child| zoomable_keys(child, out));
}

fn zoom_or_pan(tree: &mut Tree, boxes: &[NodeId], rng: &mut Rng) -> String {
    let Some(&id) = boxes.get(rng.below(boxes.len())) else { return "nothing to zoom".into() };
    let Some(rect) = tree.rect(id).filter(|rect| !rect.is_empty()) else { return "an unplaced box".into() };
    let at = (rect.x + rng.below(rect.w as usize + 1) as f32, rect.y + rng.below(rect.h as usize + 1) as f32);
    let factor = [1.03, 1.4, 2.7, 0.9, 0.5, 0.01][rng.below(6)];
    tree.zoom_about(id, at, factor);
    format!("zoom {id:?} by {factor} at {at:?} to {:?}", tree.zoom_of(id))
}

fn random_mutations(zooms: bool) {
    let size = (480, 360);
    let mut zoomed_frames = 0;
    for seed in std::env::var("DAMAGE_SEED").ok().and_then(|s| s.parse().ok()).map_or(1..=16u64, |s: u64| s..=s) {
        let mut model = Model { rng: Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15)), next_key: 0 };
        let mut desc = Desc {
            style: Style { flex_direction: FlexDirection::Column, ..Style::default() },
            children: std::iter::once(editor()).chain((0..4).map(|_| model.node(0, false))).collect(),
            ..Desc::default()
        };
        let mut zoom_rng = Rng(seed.wrapping_mul(0xD134_2543_DE82_EF95) | 1);
        if zooms {
            desc.children.iter_mut().for_each(|child| make_zoomable(child, &mut zoom_rng));
        }
        let mut screen = Screen::new(size, desc.children.clone());
        let editor = screen.id("editor");
        let mut total = 0u64;
        for step in 0..60 {
            if zooms && zoom_rng.chance(35) {
                let mut keys = Vec::new();
                zoomable_keys(&desc, &mut keys);
                let boxes: Vec<NodeId> = keys.iter().filter_map(|key| screen.tree.find(key)).collect();
                let action = zoom_or_pan(&mut screen.tree, &boxes, &mut zoom_rng);
                screen.label = format!("seed {seed} step {step} ({action})");
                screen.frame();
                zoomed_frames += usize::from(screen.tree.any_zoomed());
            }
            let action = match model.rng.below(10) {
                0..=3 => {
                    let action = model.mutate(&mut desc);
                    screen.tree.reconcile(desc.clone());
                    action
                }
                4 => {
                    let point = (model.rng.below(size.0 as usize) as f32, model.rng.below(size.1 as usize) as f32);
                    hover(&mut screen.tree, if model.rng.chance(85) { Some(point) } else { None });
                    format!("hover {point:?}")
                }
                5 => {
                    let scrollers: Vec<NodeId> = (1..=model.next_key)
                        .filter_map(|k| screen.tree.find(&format!("k{k}")))
                        .filter(|&id| screen.tree.scroll_area(id).is_some())
                        .collect();
                    if let Some(&id) = scrollers.get(model.rng.below(scrollers.len())) {
                        let max = screen.tree.scroll_max(id, Axis::Y);
                        screen.tree.scroll_state_mut(id, Axis::Y).unwrap().position = (model.rng.below(100) as f32 / 100.0 * max).round();
                        screen.tree.invalidate(id, Invalidation::Place);
                    }
                    "scroll".into()
                }
                6 => {
                    screen.tree.set_focus(if model.rng.chance(80) { Some(editor) } else { None });
                    let len = screen.tree.input_text(editor).map_or(0, str::len);
                    let at = model.rng.below(len + 1);
                    let extend = model.rng.chance(30);
                    screen.tree.edit_input(editor, |input| input.set_cursor(at.min(input.text().len()), extend));
                    "caret".into()
                }
                7 => {
                    let words = model.rng.words();
                    screen.tree.edit_input(editor, |input| {
                        let end = input.text().len();
                        input.set_cursor(end, false);
                        input.insert(&words);
                    });
                    "type".into()
                }
                8 => {
                    let fonts = fonts();
                    let from = (model.rng.below(size.0 as usize) as f32, model.rng.below(size.1 as usize) as f32);
                    let to = (model.rng.below(size.0 as usize) as f32, model.rng.below(size.1 as usize) as f32);
                    screen.tree.doc_select_down(from, pixel_core::Pointer::Precise, &fonts);
                    screen.tree.doc_select_drag(to, &fonts);
                    screen.tree.doc_select_up();
                    "select".into()
                }
                _ => {
                    screen.tree.doc_collapse();
                    "collapse".into()
                }
            };
            screen.label = format!("seed {seed} step {step} ({action})");
            screen.frame();
            total += 1;
        }
        assert!(total > 0);
    }
    assert!(!zooms || zoomed_frames > 0 || std::env::var_os("DAMAGE_SEED").is_some(), "nothing was ever zoomed");
}

fn transcript_row(i: usize, rng: &mut Rng) -> Desc {
    let key = format!("row{i}");
    let mut body = text(&format!("{key}-text"), &(0..1 + rng.below(6)).map(|_| rng.words()).collect::<Vec<_>>().join(" "));
    body.style.wrap = true;
    let mut style = Style { padding: Edges::all(rng.below(4) as f32 + if rng.chance(20) { 0.5 } else { 0.0 }), flex_shrink: 0.0, ..Style::default() };
    match rng.below(5) {
        0 => {
            style.background = solid(rng.color());
            style.corner_radius = [rng.below(10) as f32; 4];
        }
        1 => style.border = Some(Border { top: Some(BorderSide { width: 1.0, color: rng.color() }), ..Border::default() }),
        2 => style.hover_background = Some(rng.color()),
        _ => {}
    }
    if rng.chance(12) {
        style.position = Position::Sticky;
        style.inset = Inset { top: Some(InsetValue::Px(0.0)), ..Inset::default() };
        style.background = solid([40, 40, 60, 255]);
        if rng.chance(25) {
            style.background = solid([40, 40, 60, 120]);
            style.background_blend = BlendMode::Source;
        }
    }
    let mut children = vec![body];
    if rng.chance(15) {
        let inner = (0..12).map(|n| text(&format!("{key}-inner{n}"), &rng.words())).collect();
        children.push(boxed(&format!("{key}-scroller"), Style { height: px(40.0), overflow: Overflow::Scroll, background: solid(rng.color()), flex_shrink: 0.0, ..Style::default() }, inner));
    }
    boxed(&key, style, children)
}

fn transcript(rows: Vec<Desc>, header: f32, list_bg: Option<Paint>) -> Vec<Desc> {
    vec![
        boxed("header", Style { height: px(header), background: solid([60, 20, 20, 255]), flex_shrink: 0.0, ..Style::default() }, vec![]),
        boxed("list", Style { flex_grow: 1.0, flex_shrink: 1.0, flex_basis: px(0.0), overflow: Overflow::Scroll, layout: Layout::List, background: list_bg, ..Style::default() }, rows),
        boxed(
            "float",
            Style {
                position: Position::Absolute,
                inset: Inset { right: Some(InsetValue::Px(20.0)), bottom: Some(InsetValue::Px(60.0)), ..Inset::default() },
                width: px(90.0),
                height: px(30.0),
                background: solid([200, 160, 40, 200]),
                corner_radius: [6.0; 4],
                ..Style::default()
            },
            vec![text("float-label", "floating")],
        ),
        boxed("prompt", Style { height: px(40.0), background: solid([25, 25, 25, 255]), flex_shrink: 0.0, ..Style::default() }, vec![text("prompt-text", "> ")]),
    ]
}

#[test]
fn scrolling_a_long_list_paints_only_the_rows_that_came_into_view() {
    let mut rng = Rng(7);
    let rows = (0..200).map(|i| text(&format!("row{i}"), &format!("line {i} {}", rng.words()))).collect();
    let mut screen = Screen::new((400, 300), transcript(rows, 0.0, solid([12, 14, 18, 255])));
    let list = screen.id("list");
    let list_area = screen.tree.rect(list).unwrap();
    screen.tree.scroll_state_mut(list, Axis::Y).unwrap().position = 500.0;
    screen.tree.invalidate(list, Invalidation::Place);
    screen.frame();
    for (step, delta) in [3.0, 3.0, 10.0, -7.0, -1.0, 40.0, -40.0].into_iter().enumerate() {
        screen.label = format!("step {step} by {delta}");
        screen.tree.scroll_state_mut(list, Axis::Y).unwrap().position += delta;
        screen.tree.invalidate(list, Invalidation::Place);
        let before = screen.shifts;
        let parts = screen.frame().expect("a small scroll is not a whole repaint");
        assert_eq!(screen.shifts, before + 1, "step {step} did not move pixels: {parts:?}");
        let area: u64 = parts.iter().map(|r| r.area()).sum();
        let budget = (list_area.w * (2.0 * delta.abs() + list_area.h / 2.0)) as u64;
        assert!(area < budget, "step {step} painted {area}px, more than {budget}: {parts:?}");
    }
}

#[test]
fn random_scrolls_and_changes_in_a_transcript_match_a_full_repaint() {
    random_transcript(false, false);
}

#[test]
fn random_scrolls_and_changes_in_a_transcript_look_right_through_a_scroll_layer() {
    random_transcript(true, false);
}

#[test]
fn random_scrolls_and_changes_in_a_zoomed_transcript_match_a_full_repaint() {
    random_transcript(false, true);
}

#[test]
fn random_scrolls_and_changes_in_a_zoomed_transcript_look_right_through_a_scroll_layer() {
    random_transcript(true, true);
}

fn random_transcript(layered: bool, zooms: bool) {
    let page = |rows: Vec<Desc>, header: f32, list_bg: Option<Paint>| {
        let mut page = transcript(rows, header, list_bg);
        if zooms {
            let list = std::mem::take(&mut page[1]);
            let around = Style { flex_grow: 1.0, flex_shrink: 1.0, flex_basis: px(0.0), flex_direction: FlexDirection::Column, pinch_zoom: Some(8.0), ..Style::default() };
            page[1] = boxed("zoom", around, vec![list]);
        }
        page
    };
    let size = (420, 320);
    let seeds = std::env::var("SCROLL_SEED").ok().and_then(|s| s.parse().ok()).map_or(1..=24u64, |s: u64| s..=s);
    let steps = std::env::var("SCROLL_STEPS").ok().and_then(|s| s.parse().ok()).unwrap_or(80);
    let mut shifts = 0;
    for seed in seeds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let header = [0.0, 24.0, 17.5][rng.below(3)];
        let list_bg = match rng.below(3) {
            0 => None,
            1 => solid([12, 14, 18, 255]),
            _ => Some(Paint::Gradient(LinearGradient { from: (0.0, 0.0), to: (0.0, 1.0), stops: vec![(0.0, [10, 10, 10, 255]), (1.0, [60, 60, 90, 255])] })),
        };
        let mut rows: Vec<Desc> = (0..60).map(|i| transcript_row(i, &mut rng)).collect();
        let mut next_row = rows.len();
        let mut screen = Screen::new(size, page(rows.clone(), header, list_bg.clone()));
        screen.layered = layered;
        let list = screen.id("list");
        let mut zoom_rng = Rng(seed.wrapping_mul(0xD134_2543_DE82_EF95) | 1);
        for step in 0..steps {
            if zooms && zoom_rng.chance(30) {
                let boxes = [screen.id("zoom")];
                let action = zoom_or_pan(&mut screen.tree, &boxes, &mut zoom_rng);
                screen.label = format!("seed {seed} step {step} ({action})");
                screen.frame();
            }
            let action = match rng.below(12) {
                0..=4 => {
                    let delta = [1.0, 2.0, 3.0, 7.0, 33.0, 120.0][rng.below(6)] * if rng.chance(50) { -1.0 } else { 1.0 };
                    let max = screen.tree.scroll_max(list, Axis::Y);
                    let state = screen.tree.scroll_state_mut(list, Axis::Y).unwrap();
                    state.position = (state.position + delta).clamp(0.0, max);
                    screen.tree.invalidate(list, Invalidation::Place);
                    format!("scroll by {delta}")
                }
                5 => {
                    let at = rng.below(rows.len());
                    if let Some(body) = rows[at].children.first_mut() {
                        let mut words = body.text.take().unwrap_or_default();
                        words.push(' ');
                        words.push_str(&rng.words());
                        body.text = Some(words);
                    }
                    screen.tree.reconcile(Desc { children: page(rows.clone(), header, list_bg.clone()), ..Desc::default() });
                    format!("stream into row {at}")
                }
                6 => {
                    rows.push(transcript_row(next_row, &mut rng));
                    next_row += 1;
                    if rng.chance(30) && rows.len() > 10 {
                        rows.remove(rng.below(rows.len()));
                    }
                    screen.tree.reconcile(Desc { children: page(rows.clone(), header, list_bg.clone()), ..Desc::default() });
                    "add or remove a row".into()
                }
                7 => {
                    let point = (rng.below(size.0 as usize) as f32, rng.below(size.1 as usize) as f32);
                    hover(&mut screen.tree, Some(point));
                    format!("hover {point:?}")
                }
                8 => {
                    let delta = (rng.below(30) as f32) - 15.0;
                    let max = screen.tree.scroll_max(list, Axis::Y);
                    let state = screen.tree.scroll_state_mut(list, Axis::Y).unwrap();
                    state.position = (state.position + delta).clamp(0.0, max);
                    hover(&mut screen.tree, Some((rng.below(size.0 as usize) as f32, rng.below(size.1 as usize) as f32)));
                    screen.tree.invalidate(list, Invalidation::Place);
                    "scroll and hover".into()
                }
                9 => {
                    let at = rng.below(rows.len());
                    let delta = (rng.below(30) as f32) - 10.0;
                    if let Some(id) = screen.tree.find(&format!("row{}-scroller", rows[at].key.as_deref().unwrap_or("row").trim_start_matches("row"))) {
                        let state = screen.tree.scroll_state_mut(id, Axis::Y).unwrap();
                        state.position = (state.position + delta).max(0.0).round();
                        screen.tree.invalidate(id, Invalidation::Place);
                    }
                    let max = screen.tree.scroll_max(list, Axis::Y);
                    let state = screen.tree.scroll_state_mut(list, Axis::Y).unwrap();
                    state.position = (state.position + 5.0).clamp(0.0, max);
                    screen.tree.invalidate(list, Invalidation::Place);
                    "scroll an inner scroller and the list".into()
                }
                10 => {
                    let at = rng.below(rows.len());
                    rows[at].style.background = solid(rng.color());
                    let delta = [2.0, -2.0, 9.0][rng.below(3)];
                    screen.tree.reconcile(Desc { children: page(rows.clone(), header, list_bg.clone()), ..Desc::default() });
                    let max = screen.tree.scroll_max(list, Axis::Y);
                    let state = screen.tree.scroll_state_mut(list, Axis::Y).unwrap();
                    state.position = (state.position + delta).clamp(0.0, max);
                    screen.tree.invalidate(list, Invalidation::Place);
                    format!("recolor row {at} while scrolling")
                }
                _ => {
                    let fonts = fonts();
                    let from = (rng.below(size.0 as usize) as f32, rng.below(size.1 as usize) as f32);
                    let to = (rng.below(size.0 as usize) as f32, rng.below(size.1 as usize) as f32);
                    screen.tree.doc_select_down(from, pixel_core::Pointer::Precise, &fonts);
                    screen.tree.doc_select_drag(to, &fonts);
                    screen.tree.doc_select_up();
                    if rng.chance(50) {
                        screen.tree.doc_collapse();
                    }
                    "select".into()
                }
            };
            screen.label = format!("seed {seed} step {step} ({action})");
            screen.frame();
        }
        shifts += screen.shifts;
    }
    assert!(shifts > 0 || std::env::var_os("SCROLL_SEED").is_some(), "no frame moved pixels");
    eprintln!("{shifts} frames moved pixels");
}

#[test]
fn a_box_that_stays_put_over_a_list_scrolled_further_than_its_edges_matches_a_full_repaint() {
    let mut rng = Rng(11);
    let rows = (0..120).map(|i| text(&format!("row{i}"), &format!("{i} {} {} {}", rng.words(), rng.words(), rng.words()))).collect();
    let mut children = transcript(rows, 0.0, solid([12, 14, 18, 255]));
    let float = &mut children[2].style;
    float.inset = Inset { left: Some(InsetValue::Px(10.0)), bottom: Some(InsetValue::Px(80.0)), ..Inset::default() };
    float.width = px(380.0);
    float.height = px(60.0);
    let mut screen = Screen::new((420, 320), children);
    let list = screen.id("list");
    screen.tree.scroll_state_mut(list, Axis::Y).unwrap().position = 600.0;
    screen.tree.invalidate(list, Invalidation::Place);
    screen.frame();
    let before = screen.shifts;
    for (step, delta) in [40.0, 62.0, -45.0, 25.0, -62.0].into_iter().enumerate() {
        screen.label = format!("step {step} by {delta}");
        screen.tree.scroll_state_mut(list, Axis::Y).unwrap().position += delta;
        screen.tree.invalidate(list, Invalidation::Place);
        screen.frame();
    }
    assert!(screen.shifts >= before + 3, "most steps should move pixels");
}

fn hover(tree: &mut Tree, at: Option<(f32, f32)>) {
    let path = at.map_or_else(Vec::new, |(x, y)| tree.hit_path(x, y));
    tree.set_hovered(path);
}
