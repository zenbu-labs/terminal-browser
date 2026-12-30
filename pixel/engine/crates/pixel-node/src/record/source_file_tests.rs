use std::path::{Path, PathBuf};
use std::process::Command;

use image::{Rgba, RgbaImage};
use serde_json::{json, Value};

use super::*;

struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("pixel-record-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn coords(width: u32, height: u32) -> RgbaImage {
    RgbaImage::from_fn(width, height, |x, y| Rgba([x as u8, y as u8, 0x55, 255]))
}

fn crop(t_ms: u64, file: &Path, [x, y, width, height]: [f64; 4]) -> Value {
    json!({ "tMs": t_ms, "file": file, "rect": { "x": x, "y": y, "width": width, "height": height } })
}

fn pen(color: &str, width: f64, from: (f64, f64), to: (f64, f64)) -> Value {
    json!({ "kind": "pen", "color": color, "width": width, "points": [{ "x": from.0, "y": from.1 }, { "x": to.0, "y": to.1 }] })
}

fn image_job(dir: &Scratch, source: &Path, markup: Value, crops: Value) -> Value {
    json!({
        "sourceFile": source,
        "fontFile": font_file(),
        "videoOut": dir.path("edit/unused.mp4"),
        "cropsDir": dir.path("edit"),
        "keyframesDir": dir.path("edit"),
        "durationMs": 1,
        "markup": markup,
        "crops": crops,
        "region": null,
        "stage": "stills",
    })
}

fn open_png(path: &Path) -> RgbaImage {
    image::open(path).unwrap_or_else(|e| panic!("{}: {e}", path.display())).into_rgba8()
}

fn shows_source(out: &RgbaImage, source: &RgbaImage, at: (u32, u32), rows: std::ops::Range<u32>) {
    for y in rows {
        for x in 0..out.width() {
            assert_eq!(out.get_pixel(x, y), source.get_pixel(at.0 + x, at.1 + y), "crop pixel {x},{y} shows source pixel {},{}", at.0 + x, at.1 + y);
        }
    }
}

fn near(actual: [u8; 4], expected: [u8; 4], tolerance: u8) -> bool {
    actual.iter().zip(expected).all(|(a, e)| a.abs_diff(e) <= tolerance)
}

const FPS: u64 = 30;

fn ffmpeg(args: &[&str]) -> bool {
    let made = Command::new("ffmpeg").args(["-y", "-hide_banner", "-loglevel", "error"]).args(args).status();
    if !made.as_ref().is_ok_and(|status| status.success()) {
        eprintln!("ffmpeg failed or is not available ({made:?}), skipping");
        return false;
    }
    true
}

fn numbered_clip(dir: &Scratch, seconds: u64) -> Option<PathBuf> {
    let clip = dir.path("numbered.mp4");
    let lum = format!("if(lt(Y,60),if(mod(floor(N/pow(2,floor(X/{BLOCK}))),2),235,16),128)");
    let input = format!("color=black:s=320x240:r={FPS}:d={seconds}");
    let filter = format!("format=yuv420p,geq=lum='{lum}':cb=128:cr=128");
    let made = ffmpeg(&["-f", "lavfi", "-i", &input, "-vf", &filter, "-c:v", "libx264", "-g", "30", "-bf", "3", "-pix_fmt", "yuv420p", clip.to_str().unwrap()]);
    made.then_some(clip)
}

fn on_screen(t_ms: u64, frames: u64) -> u32 {
    (0..frames).filter(|frame| frame * 1000 / FPS <= t_ms).last().unwrap_or(0) as u32
}

fn video_job(dir: &Scratch, clip: &Path, crops: Value, shots: Value) -> Value {
    json!({
        "sourceFile": clip,
        "fontFile": font_file(),
        "videoOut": dir.path("edit/video.mp4"),
        "cropsDir": dir.path("edit/frames"),
        "keyframesDir": dir.path("edit/shots"),
        "durationMs": 4000,
        "markup": [],
        "crops": crops,
        "shots": shots,
        "stage": "stills",
    })
}

#[test]
fn frame_at_picks_the_frame_on_screen() {
    let times = [0, 33, 66, 100];
    for (t_ms, frame) in [(0, 0), (32, 0), (33, 1), (65, 1), (99, 2), (100, 3), (5000, 3)] {
        assert_eq!(frame_at(&times, t_ms), frame, "at {t_ms} ms");
    }
    assert_eq!(frame_at(&[500, 533], 0), 0, "before a late first frame, the first frame shows");
    assert_eq!(frame_at(&[500, 533], 533), 1);
}

#[test]
fn a_pasted_image_job_like_pixelcode_sends_writes_only_the_marked_up_crop() {
    let dir = Scratch::new("pixelcode-job");
    let source = coords(250, 180);
    let pasted = dir.path("original.png");
    source.save(&pasted).unwrap();
    let out = dir.path("edit/image.png");
    let markup = json!([{
        "atMs": 0,
        "untilMs": 1,
        "objects": [
            pen("#ff0000", 6.0, (40.0, 30.0), (140.0, 30.0)),
            { "kind": "arrow", "color": "#00ff00", "width": 3.0, "from": { "x": 60.0, "y": 50.0 }, "to": { "x": 120.0, "y": 56.0 } },
            { "kind": "oval", "color": "#0000ff", "width": 3.0, "rect": { "x": 150.0, "y": 25.0, "width": 40.0, "height": 30.0 } },
            { "kind": "text", "color": "#ffff00", "text": "hi", "pos": { "x": 196.0, "y": 30.0 }, "fontPx": 16.0 },
        ],
    }]);
    let job = image_job(&dir, &pasted, markup, json!([crop(0, &out, [30.0, 20.0, 180.0, 120.0])]));
    run(&job.to_string(), &|_| {}).unwrap();

    let image = open_png(&out);
    assert_eq!(image.dimensions(), (180, 120));
    shows_source(&image, &source, (30, 20), 60..120);
    assert_eq!(image.get_pixel(60, 10).0, [255, 0, 0, 255], "the pen stroke at source 90,30");
    assert!(near(image.get_pixel(60, 33).0, [0, 255, 0, 255], 16), "the arrow at source 90,53: {:?}", image.get_pixel(60, 33));
    assert!(near(image.get_pixel(120, 20).0, [0, 0, 255, 255], 16), "the oval's left edge at source 150,40: {:?}", image.get_pixel(120, 20));
    let changed = (166..180).flat_map(|x| (5..40).map(move |y| (x, y))).filter(|&(x, y)| image.get_pixel(x, y) != source.get_pixel(x + 30, y + 20)).count();
    assert!(changed > 20, "the text is drawn near source 196,30 ({changed} pixels changed)");

    let written: Vec<_> = fs::read_dir(dir.path("edit")).unwrap().map(|entry| entry.unwrap().file_name()).collect();
    assert_eq!(written, ["image.png"], "a stills job writes the crop and nothing else");
}

#[test]
fn a_crop_running_past_the_image_is_cut_at_its_edge() {
    let dir = Scratch::new("crop-edge");
    let source = coords(250, 180);
    let pasted = dir.path("original.png");
    source.save(&pasted).unwrap();
    let out = dir.path("edit/edge.png");
    let job = image_job(&dir, &pasted, json!([]), json!([crop(0, &out, [200.0, 150.0, 200.0, 200.0])]));
    run(&job.to_string(), &|_| {}).unwrap();
    let image = open_png(&out);
    assert_eq!(image.dimensions(), (50, 30));
    shows_source(&image, &source, (200, 150), 0..30);
}

fn quadrants() -> RgbaImage {
    RgbaImage::from_fn(64, 48, |x, y| match (x < 32, y < 24) {
        (true, true) => Rgba([255, 0, 0, 255]),
        (false, true) => Rgba([0, 255, 0, 255]),
        (true, false) => Rgba([0, 0, 255, 255]),
        (false, false) => Rgba([255, 255, 255, 255]),
    })
}

fn read_whole(dir: &Scratch, pasted: &Path) -> RgbaImage {
    let out = dir.path(&format!("edit/{}.png", pasted.file_name().unwrap().to_str().unwrap()));
    let job = image_job(dir, pasted, json!([]), json!([crop(0, &out, [0.0, 0.0, 64.0, 48.0])]));
    run(&job.to_string(), &|_| {}).unwrap_or_else(|e| panic!("{}: {e}", pasted.display()));
    open_png(&out)
}

#[test]
fn every_still_image_format_is_read_as_one_frame() {
    let dir = Scratch::new("formats");
    let source = quadrants();
    for name in ["pasted.png", "pasted.bmp", "pasted.webp", "pasted.gif"] {
        let pasted = dir.path(name);
        source.save(&pasted).unwrap();
        assert_eq!(read_whole(&dir, &pasted), source, "{name} reads back exactly");
    }

    let mislabeled = dir.path("mislabeled.jpg");
    let mut png = Vec::new();
    source.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
    fs::write(&mislabeled, png).unwrap();
    assert_eq!(read_whole(&dir, &mislabeled), source, "a png named .jpg is read by its contents");

    let jpeg = dir.path("pasted.jpg");
    image::DynamicImage::ImageRgba8(source.clone()).to_rgb8().save(&jpeg).unwrap();
    let read = read_whole(&dir, &jpeg);
    assert_eq!(read.dimensions(), (64, 48));
    for (x, y) in [(8, 6), (56, 6), (8, 42), (56, 42)] {
        assert!(near(read.get_pixel(x, y).0, source.get_pixel(x, y).0, 12), "jpeg at {x},{y}: {:?}", read.get_pixel(x, y));
    }

    let animated = dir.path("animated.gif");
    let frames = [Rgba([255, 0, 0, 255]), Rgba([0, 0, 255, 255])].map(|color| image::Frame::new(RgbaImage::from_pixel(64, 48, color)));
    image::codecs::gif::GifEncoder::new(fs::File::create(&animated).unwrap()).encode_frames(frames).unwrap();
    assert_eq!(read_whole(&dir, &animated), RgbaImage::from_pixel(64, 48, Rgba([255, 0, 0, 255])), "a gif shows its first frame");
}

#[test]
fn markup_is_burned_in_only_while_it_is_on_screen() {
    let dir = Scratch::new("markup-window");
    let gray = Rgba([90, 90, 90, 255]);
    let pasted = dir.path("original.png");
    RgbaImage::from_pixel(64, 48, gray).save(&pasted).unwrap();
    let times = [0, 99, 100, 150, 199, 200, 5000];
    let crops: Vec<Value> = times.iter().map(|t| crop(*t, &dir.path(&format!("edit/at-{t}.png")), [0.0, 0.0, 64.0, 48.0])).collect();
    let markup = json!([{ "atMs": 100, "untilMs": 200, "objects": [pen("#ff0000", 6.0, (10.0, 24.0), (54.0, 24.0))] }]);
    run(&image_job(&dir, &pasted, markup, json!(crops)).to_string(), &|_| {}).unwrap();
    for t in times {
        let shown = open_png(&dir.path(&format!("edit/at-{t}.png")));
        let expected = if (100..200).contains(&t) { Rgba([255, 0, 0, 255]) } else { gray };
        assert_eq!(*shown.get_pixel(32, 24), expected, "at {t} ms");
        assert_eq!(*shown.get_pixel(32, 4), gray, "away from the stroke at {t} ms");
    }
}

#[test]
fn each_crop_shows_the_frame_on_screen_at_its_time_in_any_order() {
    let dir = Scratch::new("any-order");
    let Some(clip) = numbered_clip(&dir, 4) else { return };
    let times = [3990, 0, 2500, 999, 1000, 33, 34, 3000, 100, 3999, 1500, 9999];
    let crops: Vec<Value> = times.iter().enumerate().map(|(i, t)| crop(*t, &dir.path(&format!("edit/frames/{i}.png")), [0.0, 0.0, 320.0, 60.0])).collect();
    let shot = |t: u64, name: &str| json!({ "tMs": t, "file": dir.path(&format!("edit/shots/{name}.png")), "url": "numbered.mp4", "takenAt": "now" });
    let job = video_job(&dir, &clip, json!(crops), json!([shot(3500, "late"), shot(500, "early")]));
    run(&job.to_string(), &|_| {}).unwrap();

    let shown: Vec<u32> = (0..times.len()).map(|i| frame_number(&open_png(&dir.path(&format!("edit/frames/{i}.png"))), 0)).collect();
    let expected: Vec<u32> = times.iter().map(|&t| on_screen(t, 120)).collect();
    assert_eq!(shown, expected, "frames shown at {times:?}");
    for (name, t) in [("late", 3500), ("early", 500)] {
        let image = open_png(&dir.path(&format!("edit/shots/{name}.png")));
        assert_eq!(frame_number(&image, image.height() - 240), on_screen(t, 120), "the {name} keyframe at {t} ms");
    }
    assert!(!dir.path("edit/video.mp4").exists(), "a stills job writes no video");
}

#[test]
fn an_animated_gif_is_read_frame_by_frame() {
    let dir = Scratch::new("animated-gif");
    let clip = dir.path("numbered.gif");
    let lum = format!("if(lt(Y,60),if(mod(floor(N/pow(2,floor(X/{BLOCK}))),2),235,16),128)");
    let filter = format!("format=yuv420p,geq=lum='{lum}':cb=128:cr=128");
    if !ffmpeg(&["-f", "lavfi", "-i", "color=black:s=320x240:r=10:d=2", "-vf", &filter, clip.to_str().unwrap()]) {
        return;
    }
    let times = [1950, 0, 150, 1000, 99];
    let crops: Vec<Value> = times.iter().enumerate().map(|(i, t)| crop(*t, &dir.path(&format!("edit/frames/{i}.png")), [0.0, 0.0, 320.0, 60.0])).collect();
    let shot = json!({ "tMs": 700, "file": dir.path("edit/shots/seventh.png"), "url": "numbered.gif", "takenAt": "now" });
    run(&video_job(&dir, &clip, json!(crops), json!([shot])).to_string(), &|_| {}).unwrap();
    let shown: Vec<u32> = (0..times.len()).map(|i| frame_number(&open_png(&dir.path(&format!("edit/frames/{i}.png"))), 0)).collect();
    assert_eq!(shown, [19, 0, 1, 10, 0], "frames shown at {times:?}");
    let image = open_png(&dir.path("edit/shots/seventh.png"));
    assert_eq!(frame_number(&image, image.height() - 240), 7);
}

#[test]
fn an_explicit_frame_index_wins_over_the_time() {
    let dir = Scratch::new("explicit-frame");
    let Some(clip) = numbered_clip(&dir, 4) else { return };
    let mut by_index = crop(3000, &dir.path("edit/frames/ten.png"), [0.0, 0.0, 320.0, 60.0]);
    by_index["frame"] = json!(10);
    let shot = json!({ "frame": 100, "tMs": 0, "file": dir.path("edit/shots/hundred.png"), "url": "numbered.mp4", "takenAt": "now" });
    run(&video_job(&dir, &clip, json!([by_index]), json!([shot])).to_string(), &|_| {}).unwrap();
    assert_eq!(frame_number(&open_png(&dir.path("edit/frames/ten.png")), 0), 10);
    let image = open_png(&dir.path("edit/shots/hundred.png"));
    assert_eq!(frame_number(&image, image.height() - 240), 100);

    let mut past_the_end = crop(0, &dir.path("edit/frames/past.png"), [0.0, 0.0, 320.0, 60.0]);
    past_the_end["frame"] = json!(120);
    let error = run(&video_job(&dir, &clip, json!([past_the_end]), json!([])).to_string(), &|_| {}).unwrap_err();
    assert!(error.contains("past the last frame (119)"), "{error}");
    assert!(!dir.path("edit/frames/past.png").exists());
}

#[test]
fn a_rotated_phone_video_is_cropped_upright_like_ffmpeg_shows_it() {
    let dir = Scratch::new("rotated");
    let Some(clip) = numbered_clip(&dir, 2) else { return };
    let rotated = dir.path("rotated.mp4");
    let oracle = dir.path("ffmpeg-37.png");
    if !ffmpeg(&["-display_rotation", "90", "-i", clip.to_str().unwrap(), "-c", "copy", rotated.to_str().unwrap()])
        || !ffmpeg(&["-i", rotated.to_str().unwrap(), "-vf", r"select=eq(n\,37)", "-frames:v", "1", oracle.to_str().unwrap()])
    {
        return;
    }
    let expected = open_png(&oracle);
    assert_eq!(expected.dimensions(), (240, 320), "ffmpeg turns the clip upright");
    let out = dir.path("edit/frames/37.png");
    let job = video_job(&dir, &rotated, json!([crop(37 * 1000 / FPS, &out, [0.0, 0.0, 240.0, 320.0])]), json!([]));
    run(&job.to_string(), &|_| {}).unwrap();
    let image = open_png(&out);
    assert_eq!(image.dimensions(), expected.dimensions());
    let total: u64 = image.pixels().zip(expected.pixels()).flat_map(|(a, b)| (0..3).map(move |c| u64::from(a.0[c].abs_diff(b.0[c])))).sum();
    let mean = total as f64 / (240.0 * 320.0 * 3.0);
    assert!(mean < 3.0, "the crop matches ffmpeg's upright frame 37 (mean difference {mean:.2})");
}

#[test]
fn a_video_of_a_still_image_shows_its_region_with_markup_only_while_it_is_on() {
    let dir = Scratch::new("still-video");
    let source = coords(240, 200);
    let pasted = dir.path("original.png");
    source.save(&pasted).unwrap();
    let video = dir.path("edit/video.mp4");
    fs::create_dir_all(dir.path("edit")).unwrap();
    let job = json!({
        "sourceFile": pasted,
        "fontFile": font_file(),
        "videoOut": video,
        "cropsDir": dir.path("edit/frames"),
        "durationMs": 500,
        "region": { "x": 40.0, "y": 20.0, "width": 160.0, "height": 120.0 },
        "markup": [{ "atMs": 0, "untilMs": 250, "objects": [pen("#ff0000", 10.0, (20.0, 80.0), (140.0, 80.0))] }],
        "crops": [],
        "stage": "video",
    });
    run(&job.to_string(), &|_| {}).unwrap();
    let pixel = |ms: f64, x: u32, y: u32| {
        let still = pixel_video::still(&video, ms, 160, 120, true).unwrap();
        assert_eq!((still.width, still.height), (160, 120), "the video is the size of the region");
        let [b, g, r, a] = still.pixel(x, y);
        [r, g, b, a]
    };
    let red = [255, 0, 0, 255];
    assert!(near(pixel(100.0, 80, 80), red, 40), "the pen shows at region 80,80 at 100 ms: {:?}", pixel(100.0, 80, 80));
    let under = source.get_pixel(40 + 80, 20 + 80).0;
    assert!(near(pixel(400.0, 80, 80), under, 16), "after the markup ends the image shows again: {:?} vs {under:?}", pixel(400.0, 80, 80));
    let corner = source.get_pixel(40 + 10, 20 + 10).0;
    assert!(near(pixel(100.0, 10, 10), corner, 16), "region 10,10 shows source 50,30: {:?} vs {corner:?}", pixel(100.0, 10, 10));
}

#[test]
fn sources_that_cannot_be_read_fail_naming_the_file_and_write_nothing() {
    let dir = Scratch::new("unreadable");
    let not_media = dir.path("notes.mp4");
    fs::write(&not_media, "these are notes, not a video").unwrap();
    let broken = dir.path("broken.png");
    fs::write(&broken, [&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a][..], b"truncated"].concat()).unwrap();
    for source in [dir.path("missing.png"), not_media, broken] {
        let out = dir.path("edit/out.png");
        let job = image_job(&dir, &source, json!([]), json!([crop(0, &out, [0.0, 0.0, 10.0, 10.0])]));
        let error = run(&job.to_string(), &|_| {}).unwrap_err();
        let name = source.file_name().unwrap().to_str().unwrap();
        assert!(error.contains(name), "the error for {name} names it: {error}");
        assert!(!out.exists(), "nothing is written for {name}");
    }
}

fn font_file() -> &'static str {
    concat!(env!("CARGO_MANIFEST_DIR"), "/../../assets/fonts/JetBrainsMono-Regular.ttf")
}

#[test]
fn burns_markup_into_a_crop_of_an_image_file() {
    let dir = std::env::temp_dir().join(format!("record-image-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let source = dir.join("pasted.png");
    image::RgbaImage::from_pixel(400, 300, image::Rgba([90, 90, 90, 255])).save(&source).unwrap();
    let crop = dir.join("crops/crop.png");
    let job = serde_json::json!({
        "videoOut": dir.join("unused.mp4").to_str().unwrap(),
        "cropsDir": dir.join("crops").to_str().unwrap(),
        "sourceFile": source.to_str().unwrap(),
        "durationMs": 0,
        "fontFile": font_file(),
        "stage": "stills",
        "markup": [{
            "atMs": 0,
            "untilMs": 1,
            "objects": [{ "kind": "pen", "color": "#ff0000", "width": 8.0,
                          "points": [{"x": 50.0, "y": 100.0}, {"x": 250.0, "y": 100.0}] }],
        }],
        "crops": [{ "tMs": 0, "file": crop.to_str().unwrap(),
                    "rect": {"x": 40.0, "y": 60.0, "width": 220.0, "height": 120.0} }],
    });
    run(&job.to_string(), &|_| {}).unwrap();
    let out = image::open(&crop).unwrap().into_rgba8();
    assert_eq!(out.dimensions(), (220, 120));
    assert_eq!(out.get_pixel(110, 40).0, [255, 0, 0, 255], "the pen stroke crosses the crop");
    assert_eq!(out.get_pixel(110, 100).0, [90, 90, 90, 255], "the image shows away from the stroke");
    assert!(!dir.join("unused.mp4").exists(), "the stills stage writes no video");

    let mut both = job.clone();
    both["captureDir"] = serde_json::json!(dir.to_str().unwrap());
    assert!(run(&both.to_string(), &|_| {}).unwrap_err().contains("captureDir or sourceFile"));
    let mut neither = job;
    neither.as_object_mut().unwrap().remove("sourceFile");
    assert!(run(&neither.to_string(), &|_| {}).unwrap_err().contains("captureDir or sourceFile"));
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn keeps_an_image_files_transparency_out_of_the_colors() {
    let dir = std::env::temp_dir().join(format!("record-alpha-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let source = dir.join("pasted.png");
    image::RgbaImage::from_fn(64, 64, |x, _| match x {
        0..32 => image::Rgba([255, 0, 0, 0]),
        _ => image::Rgba([200, 100, 50, 128]),
    })
    .save(&source)
    .unwrap();
    let crop = dir.join("crops/crop.png");
    let video = dir.join("export.mp4");
    let job = serde_json::json!({
        "videoOut": video.to_str().unwrap(),
        "cropsDir": dir.join("crops").to_str().unwrap(),
        "sourceFile": source.to_str().unwrap(),
        "durationMs": 100,
        "fontFile": font_file(),
        "markup": [{
            "atMs": 0,
            "untilMs": 1,
            "objects": [{ "kind": "pen", "color": "#00ff00", "width": 8.0,
                          "points": [{"x": 0.0, "y": 48.0}, {"x": 64.0, "y": 48.0}] }],
        }],
        "crops": [{ "tMs": 0, "file": crop.to_str().unwrap(),
                    "rect": {"x": 0.0, "y": 0.0, "width": 64.0, "height": 64.0} }],
    });
    run(&job.to_string(), &|_| {}).unwrap();
    let out = image::open(&crop).unwrap().into_rgba8();
    assert_eq!(out.get_pixel(8, 8).0[3], 0, "transparent pixels stay transparent");
    let [r, g, b, a] = out.get_pixel(48, 8).0;
    assert_eq!(a, 128, "partly transparent pixels keep their alpha");
    assert!(r.abs_diff(200) <= 2 && g.abs_diff(100) <= 2 && b.abs_diff(50) <= 2, "and their color: {r} {g} {b}");
    assert_eq!(out.get_pixel(8, 48).0, [0, 255, 0, 255], "markup over transparent pixels is solid");
    assert_eq!(out.get_pixel(48, 48).0, [0, 255, 0, 255], "markup over partly transparent pixels is solid");

    let still = pixel_video::still(&video, 0.0, 64, 64, true).unwrap();
    let [b, g, r, _] = still.pixel(8, 8);
    assert!(r < 40 && g < 40 && b < 40, "the video shows black where the image was transparent: {r} {g} {b}");

    let mut in_place = job;
    in_place["sourceFile"] = serde_json::json!(video.to_str().unwrap());
    in_place["videoOut"] = serde_json::json!(dir.join("crops/../export.mp4").to_str().unwrap());
    let before = fs::read(&video).unwrap();
    assert!(run(&in_place.to_string(), &|_| {}).unwrap_err().contains("overwrite sourceFile"));
    assert_eq!(fs::read(&video).unwrap(), before, "the source is left as it was");
    fs::remove_dir_all(&dir).unwrap();
}

const BLOCK: u32 = 20;

fn frame_number(image: &image::RgbaImage, top: u32) -> u32 {
    (0..16)
        .filter(|bit| image.get_pixel(bit * BLOCK + BLOCK / 2, top + 30).0[1] > 128)
        .map(|bit| 1 << bit)
        .sum()
}

#[test]
fn exports_a_video_file_inside_a_region_with_keyframes_found_by_time() {
    let dir = std::env::temp_dir().join(format!("record-video-test-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let clip = dir.join("pasted.mp4");
    let lum = format!("if(lt(Y,60),if(mod(floor(N/pow(2,floor(X/{BLOCK}))),2),235,16),128)");
    let made = std::process::Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=320x240:r=30:d=2"])
        .args(["-vf", &format!("format=yuv420p,geq=lum='{lum}':cb=128:cr=128")])
        .args(["-c:v", "libx264", "-g", "30", "-bf", "2", "-pix_fmt", "yuv420p"])
        .arg(&clip)
        .status();
    if !made.is_ok_and(|status| status.success()) {
        eprintln!("ffmpeg is not available, skipping the video file export test");
        return;
    }
    let video = dir.join("export.mp4");
    let keyframe = dir.join("keyframes/shot.png");
    let crop = dir.join("crops/crop.png");
    let job = serde_json::json!({
        "videoOut": video.to_str().unwrap(),
        "cropsDir": dir.join("crops").to_str().unwrap(),
        "keyframesDir": dir.join("keyframes").to_str().unwrap(),
        "sourceFile": clip.to_str().unwrap(),
        "durationMs": 2000,
        "fontFile": font_file(),
        "region": {"x": 0.0, "y": 0.0, "width": 320.0, "height": 200.0},
        "markup": [{
            "atMs": 500,
            "untilMs": 900,
            "objects": [{ "kind": "arrow", "color": "#3b82f6", "width": 4.0,
                          "from": {"x": 20.0, "y": 150.0}, "to": {"x": 200.0, "y": 180.0} }],
        }],
        "crops": [{ "tMs": 1010, "file": crop.to_str().unwrap(),
                    "rect": {"x": 0.0, "y": 0.0, "width": 320.0, "height": 100.0} }],
        "shots": [{ "tMs": 1510, "file": keyframe.to_str().unwrap(), "url": "pasted.mp4", "takenAt": "now" }],
    });
    let percents = std::sync::Mutex::new(Vec::new());
    run(&job.to_string(), &|percent| percents.lock().unwrap().push(percent)).unwrap();
    assert_eq!(percents.into_inner().unwrap().last(), Some(&100.0));

    let crop = image::open(&crop).unwrap().into_rgba8();
    assert_eq!(crop.dimensions(), (320, 100));
    assert_eq!(frame_number(&crop, 0), 30, "the crop shows the frame on screen at 1010 ms");
    let shot = image::open(&keyframe).unwrap().into_rgba8();
    assert_eq!(shot.width(), 320);
    assert_eq!(frame_number(&shot, shot.height() - 200), 45, "the keyframe shows the frame on screen at 1510 ms");

    let bytes = fs::read(&video).unwrap();
    let size = bytes.len() as u64;
    let reader = mp4::Mp4Reader::read_header(std::io::Cursor::new(bytes), size).unwrap();
    let track = reader.tracks().values().next().unwrap();
    assert_eq!((track.width(), track.height()), (320, 200));
    for (ms, frame) in [(40.0, 1), (1510.0, 45), (1990.0, 59)] {
        let still = pixel_video::still(&video, ms, 320, 200, true).unwrap();
        let shown = image::RgbaImage::from_fn(still.width, still.height, |x, y| {
            let [b, g, r, a] = still.pixel(x, y);
            image::Rgba([r, g, b, a])
        });
        assert_eq!(frame_number(&shown, 0), frame, "the export at {ms} ms");
    }
    let parsed: Job = serde_json::from_str(&job.to_string()).unwrap();
    let source = FrameSource::open(&parsed).unwrap();
    assert_eq!(source.times.len(), 60);
    assert_eq!(track.sample_count() as usize, build_samples(&parsed, &source.times).len());
    fs::remove_dir_all(&dir).unwrap();
}
#[test]
fn text_without_a_scrim_leaves_the_image_around_its_glyphs() {
    let dir = Scratch::new("text-scrim");
    let page = [200, 210, 220, 255];
    let source = dir.path("page.png");
    RgbaImage::from_pixel(160, 60, Rgba(page)).save(&source).unwrap();
    let text = |scrim: Option<bool>| {
        let mut object = json!({ "kind": "text", "color": "#000000", "text": "hi", "pos": { "x": 20.0, "y": 20.0 }, "fontPx": 20.0 });
        if let Some(scrim) = scrim {
            object["scrim"] = json!(scrim);
        }
        object
    };
    let render = |name: &str, scrim: Option<bool>| {
        let out = dir.path(&format!("edit/{name}.png"));
        let markup = json!([{ "atMs": 0, "untilMs": 1, "objects": [text(scrim)] }]);
        run(&image_job(&dir, &source, markup, json!([crop(0, &out, [0.0, 0.0, 160.0, 60.0])])).to_string(), &|_| {}).unwrap();
        open_png(&out)
    };
    let corner = (16, 16);
    let boxed = render("boxed", None);
    assert!(!near(boxed.get_pixel(corner.0, corner.1).0, page, 8), "text keeps its scrim by default");
    let plain = render("plain", Some(false));
    assert_eq!(plain.get_pixel(corner.0, corner.1).0, page, "the page shows where the scrim would be");
    assert!(plain.pixels().any(|pixel| near(pixel.0, [0, 0, 0, 255], 40)), "the glyphs are still drawn");
}

mod splice_tests;
