use std::io::Write;
use std::process::{Command, Stdio};

use pixel_core::scene::{Damage, Frame, ViewFrame};
use pixel_core::{CutAt, Desc, Dimension, Edges, Ellipsis, FlexDirection, Overflow, Paint, Style, TextSpan, Tree, record_scene};
use pixel_raster::{Raster, RasterOptions};

const W: u32 = 1440;
const H: u32 = 540;
const PAGE: [u8; 4] = [13, 14, 18, 255];
const TEXT: [u8; 4] = [214, 216, 222, 255];
const MUTED: [u8; 4] = [128, 132, 142, 255];
const GREEN: [u8; 4] = [120, 200, 140, 255];
const PATH: [u8; 4] = [130, 170, 230, 255];
const RULE: [u8; 4] = [60, 64, 74, 255];
const PX: f32 = 18.0;
const FPS: u32 = 60;
const SECONDS: u32 = 8;
const LABEL_W: f32 = 380.0;

const CALL: &str = "Bash(cd ~/terminal-projects/pixelcode && pnpm typecheck)";

fn spans() -> Vec<TextSpan> {
    let span = |start, end, color, bold| TextSpan { start, end, color, bold, ..TextSpan::default() };
    let cd = CALL.find("cd").unwrap();
    let path = CALL.find('~').unwrap();
    let and = CALL.find("&&").unwrap();
    vec![
        span(0, 4, GREEN, true),
        span(4, 5, MUTED, false),
        span(cd, cd + 2, TEXT, false),
        span(path, and - 1, PATH, false),
        span(and, CALL.len() - 1, TEXT, false),
        span(CALL.len() - 1, CALL.len(), MUTED, false),
    ]
}

fn label(s: &str) -> Desc {
    Desc { text: Some(s.into()), style: Style { color: Some(MUTED), font_size: Some(PX), wrap: false, width: Dimension::Px(LABEL_W), flex_shrink: 0.0, ..Style::default() }, ..Desc::default() }
}

fn call(width: f32, ellipsis: Option<Ellipsis>) -> Desc {
    Desc {
        text: Some(CALL.into()),
        spans: spans(),
        style: Style { font_size: Some(PX), wrap: false, width: Dimension::Px(width), flex_shrink: 0.0, overflow: Overflow::Hidden, ellipsis, ..Style::default() },
        ..Desc::default()
    }
}

fn row(name: &str, width: f32, ellipsis: Option<Ellipsis>) -> Desc {
    Desc {
        style: Style { flex_direction: FlexDirection::Row, height: Dimension::Px(44.0), flex_shrink: 0.0, ..Style::default() },
        children: vec![
            label(name),
            call(width, ellipsis),
            Desc { style: Style { width: Dimension::Px(2.0), height: Dimension::Px(26.0), background: Some(Paint::Solid(RULE)), ..Style::default() }, ..Desc::default() },
        ],
        ..Desc::default()
    }
}

fn scene(t: f32) -> Desc {
    let swing = (1.0 - (t * std::f32::consts::TAU / SECONDS as f32).cos()) / 2.0;
    let width = 640.0 - swing * 470.0;
    let args = Some(5..CALL.len() - 1);
    let cut = |at, marker: Option<&str>| Some(Ellipsis { marker: marker.map(str::to_string), range: args.clone(), at });
    // fixme: placeholder copy
    let rows = [
        ("no ellipsis", None),
        ("ellipsis: true", Some(Ellipsis::default())),
        ("range: args, at: \"end\"", cut(CutAt::End, None)),
        ("range: args, at: \"middle\"", cut(CutAt::Middle, None)),
        ("range: args, at: \"start\"", cut(CutAt::Start, None)),
        ("range: args, marker: \"...\"", cut(CutAt::End, Some("..."))),
    ];
    Desc {
        style: Style {
            flex_direction: FlexDirection::Column,
            width: Dimension::Px(W as f32),
            height: Dimension::Px(H as f32),
            padding: Edges { left: 60.0, right: 60.0, top: 80.0, bottom: 40.0 },
            gap: 10.0,
            background: Some(Paint::Solid(PAGE)),
            ..Style::default()
        },
        children: rows.into_iter().map(|(name, ellipsis)| row(name, width, ellipsis)).collect(),
        ..Desc::default()
    }
}

fn main() {
    let out = std::env::args().nth(1).unwrap_or_else(|| "truncate.mp4".into());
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
