use std::io::Write;
use std::process::{Command, Stdio};

use pixel_core::scene::{Damage, Frame, ViewFrame};
use pixel_core::{
    Desc, Dimension, Edges, Filter, FlexDirection, Inset, InsetValue, Justify, Mask, Overflow, Paint, Position, StopAt,
    Style, Tree, record_scene,
};
use pixel_raster::{Raster, RasterOptions};

const W: u32 = 1440;
const H: u32 = 540;
const PAGE: [u8; 4] = [13, 14, 18, 255];
const TEXT: [u8; 4] = [214, 216, 222, 255];
const MUTED: [u8; 4] = [128, 132, 142, 255];
const GREEN: [u8; 4] = [120, 200, 140, 255];
const RULE: [u8; 4] = [60, 64, 74, 255];
const PX: f32 = 17.0;
const LINE: f32 = 26.0;
const FPS: u32 = 60;
const PANEL: f32 = (W as f32 - 2.0 * 40.0 - 2.0 * 40.0) / 3.0;
const SECONDS: u32 = 8;

const LOG: &[(&str, &str)] = &[
    ("Read", "src/transcript/LiveWindow.tsx"),
    ("Grep", "\"InkFade\" in src"),
    ("Bash", "cd ~/terminal-projects/pixelcode && pnpm typecheck"),
    ("Edit", "src/ui/fade.tsx"),
    ("Read", "engine/crates/pixel-raster/src/draw.rs"),
    ("Bash", "cargo check -p pixel-raster -p pixel-cells"),
    ("Edit", "engine/crates/pixel-core/src/style.rs"),
    ("Grep", "\"fills.solid\" in engine/crates"),
    ("Bash", "cargo test -p pixel-raster effects"),
    ("Read", "engine/crates/pixel-raster/src/layer.rs"),
    ("Edit", "packages/pixel/src/react/styles.ts"),
    ("Bash", "ffmpeg -f rawvideo -pix_fmt rgba -s 1440x720"),
];

fn px(v: f32) -> Option<InsetValue> {
    Some(InsetValue::Px(v))
}

fn text(s: &str, color: [u8; 4]) -> Desc {
    Desc { text: Some(s.into()), style: Style { color: Some(color), font_size: Some(PX), wrap: false, flex_shrink: 0.0, ..Style::default() }, ..Desc::default() }
}

fn row(i: usize) -> Desc {
    let (tool, arg) = LOG[i % LOG.len()];
    Desc {
        style: Style { flex_direction: FlexDirection::Row, height: Dimension::Px(LINE), flex_shrink: 0.0, ..Style::default() },
        children: vec![text(tool, if tool == "Bash" { GREEN } else { TEXT }), text(&format!("({arg})"), MUTED)],
        ..Desc::default()
    }
}

fn rows(t: f32) -> Desc {
    let shown = t * 2.2;
    let count = shown.floor() as usize + 1;
    let slide = (1.0 - shown.fract() / 0.25).clamp(0.0, 1.0);
    let slide = slide * slide * LINE;
    Desc {
        style: Style { flex_direction: FlexDirection::Column, flex_shrink: 0.0, margin: Edges { bottom: -slide, ..Edges::default() }, ..Style::default() },
        children: (0..count).map(row).collect(),
        ..Desc::default()
    }
}

fn eased_fade(height: f32) -> Mask {
    let steps = 8;
    Mask {
        from: (0.0, 0.0),
        to: (0.0, 1.0),
        stops: (0..=steps)
            .map(|i| {
                let at = i as f32 / steps as f32;
                (StopAt::Px(at * height), 0.06 + 0.94 * (1.0 - (1.0 - at) * (1.0 - at)))
            })
            .collect(),
    }
}

fn panel(label: &str, body: Desc) -> Desc {
    Desc {
        style: Style { flex_direction: FlexDirection::Column, width: Dimension::Px(PANEL), flex_shrink: 0.0, overflow: Overflow::Hidden, gap: 18.0, ..Style::default() },
        children: vec![text(label, MUTED), body],
        ..Desc::default()
    }
}

fn window(t: f32, mask: Option<Mask>) -> Desc {
    Desc {
        style: Style { flex_direction: FlexDirection::Row, height: Dimension::Px(LINE * 12.0), flex_shrink: 0.0, ..Style::default() },
        children: vec![
            Desc { style: Style { width: Dimension::Px(2.0), background: Some(Paint::Solid(RULE)), ..Style::default() }, ..Desc::default() },
            Desc {
                style: Style {
                    flex_direction: FlexDirection::Column,
                    justify_content: Some(Justify::End),
                    flex_grow: 1.0,
                    overflow: Overflow::Hidden,
                    padding: Edges { left: 16.0, ..Edges::default() },
                    mask,
                    ..Style::default()
                },
                children: vec![rows(t)],
                ..Desc::default()
            },
        ],
        ..Desc::default()
    }
}

fn frosted(t: f32) -> Desc {
    let colors = [[90, 110, 220, 255], [220, 120, 90, 255], [100, 190, 130, 255], [200, 170, 80, 255], [170, 100, 200, 255]];
    let mut content = Vec::new();
    for i in 0..18 {
        content.push(Desc {
            style: Style { height: Dimension::Px(26.0), width: Dimension::Px(120.0 + (i * 53 % 170) as f32), background: Some(Paint::Solid(colors[i % colors.len()])), flex_shrink: 0.0, ..Style::default() },
            ..Desc::default()
        });
        content.push(row(i + 3));
    }
    let scroll = (t * 60.0) % 700.0;
    let header = 84.0;
    Desc {
        style: Style { height: Dimension::Px(LINE * 12.0), flex_shrink: 0.0, overflow: Overflow::Hidden, ..Style::default() },
        children: vec![
            Desc {
                style: Style {
                    position: Position::Absolute,
                    inset: Inset { top: px(header - scroll), left: px(12.0), right: px(0.0), ..Inset::default() },
                    flex_direction: FlexDirection::Column,
                    gap: 6.0,
                    ..Style::default()
                },
                children: content,
                ..Desc::default()
            },
            Desc {
                style: Style {
                    position: Position::Absolute,
                    inset: Inset { top: px(0.0), left: px(0.0), right: px(0.0), ..Inset::default() },
                    height: Dimension::Px(header),
                    padding: Edges { left: 12.0, top: 10.0, ..Edges::default() },
                    background: Some(Paint::Solid([13, 14, 18, 150])),
                    backdrop_filter: vec![Filter::Blur(7.0)],
                    mask: Some(Mask { from: (0.0, 0.0), to: (0.0, 1.0), stops: vec![(StopAt::Fraction(0.0), 1.0), (StopAt::Fraction(0.45), 1.0), (StopAt::Fraction(1.0), 0.0)] }),
                    ..Style::default()
                },
                children: vec![text("Working for 1m 1s (17% complete)", TEXT)],
                ..Desc::default()
            },
        ],
        ..Desc::default()
    }
}

fn scene(t: f32) -> Desc {
    // fixme: placeholder copy
    let labels = ["overflow: hidden", "mask: eased fade at the top", "backdropFilter: blur + mask"];
    Desc {
        style: Style {
            flex_direction: FlexDirection::Row,
            width: Dimension::Px(W as f32),
            height: Dimension::Px(H as f32),
            padding: Edges { left: 40.0, right: 40.0, top: 60.0, bottom: 40.0 },
            gap: 40.0,
            background: Some(Paint::Solid(PAGE)),
            ..Style::default()
        },
        children: vec![panel(labels[0], window(t, None)), panel(labels[1], window(t, Some(eased_fade(LINE * 2.5)))), panel(labels[2], frosted(t))],
        ..Desc::default()
    }
}

fn main() {
    let out = std::env::args().nth(1).unwrap_or_else(|| "effects.mp4".into());
    let face = |bytes: &'static [u8]| pixel_core::face::FontFace::parse(bytes).unwrap();
    let mut fonts = pixel_core::fonts::FontRegistry::new(
        face(include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf")),
        face(include_bytes!("../../../assets/fonts/InterVariable.ttf")),
    );
    let mut ffmpeg = Command::new("ffmpeg")
        .args(["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", &format!("{W}x{H}"), "-r", &FPS.to_string(), "-i", "-"])
        .args(["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", &out])
        .stdin(Stdio::piped())
        .spawn()
        .expect("ffmpeg");
    let stdin = ffmpeg.stdin.as_mut().unwrap();
    let mut tree = Tree::new((W as f32, H as f32));
    let mut raster = Raster::new();
    for frame in 0..FPS * SECONDS {
        tree.reconcile(scene(frame as f32 / FPS as f32));
        tree.flush_layout(&mut fonts, 16.0);
        let scene = record_scene(&tree, &fonts);
        let views = [ViewFrame { view: 0, origin_x: 0, size: (W, H), clear: PAGE, scene: &scene, damage: Damage::Whole, shift: None, surface_shifts: &[] }];
        let pixels = raster.render(&Frame { window: (W, H), fonts: &fonts, views: &views, divider: None, overlay: &[], relayout: false, input: None }, RasterOptions::default());
        stdin.write_all(&pixels.canvas.pixels).unwrap();
    }
    drop(ffmpeg.stdin.take());
    assert!(ffmpeg.wait().unwrap().success());
    println!("{out}");
}
