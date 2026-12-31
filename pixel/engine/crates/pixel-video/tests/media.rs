use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use pixel_video::{Playback, Still, Surfaces, Tolerance, Videos};

const FPS: f64 = 30.0;
const FRAMES: u32 = 90;
const BITS: u32 = 16;
const BLOCK: u32 = 20;
const STRIP: u32 = 60;

fn barcode_clip() -> Option<&'static Path> {
    static CLIP: OnceLock<Option<PathBuf>> = OnceLock::new();
    CLIP.get_or_init(|| {
        let dir = std::env::temp_dir().join(format!("pixel-video-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).ok()?;
        let path = dir.join("barcode.mp4");
        let lum = format!("if(lt(Y,{STRIP}),if(mod(floor(N/pow(2,floor(X/{BLOCK}))),2),235,16),128)");
        let status = Command::new("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"])
            .arg(format!("color=black:s=320x240:r={FPS}:d={}", f64::from(FRAMES) / FPS))
            .args(["-vf", &format!("format=yuv420p,geq=lum='{lum}':cb=128:cr=128")])
            .args(["-c:v", "libx264", "-profile:v", "high", "-g", "30", "-bf", "3", "-pix_fmt", "yuv420p"])
            .arg(&path)
            .status();
        match status {
            Ok(status) if status.success() => Some(path),
            _ => {
                eprintln!("ffmpeg is not available, skipping video tests");
                None
            }
        }
    })
    .as_deref()
}

fn rotated_clip() -> Option<&'static Path> {
    static CLIP: OnceLock<Option<PathBuf>> = OnceLock::new();
    CLIP.get_or_init(|| {
        let source = barcode_clip()?;
        let path = source.with_file_name("rotated.mp4");
        let status = Command::new("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-display_rotation", "90", "-i"])
            .arg(source)
            .args(["-c", "copy"])
            .arg(&path)
            .status();
        status.is_ok_and(|status| status.success()).then_some(path)
    })
    .as_deref()
}

fn rotated_frame_number(bgra: &[u8], width: u32, height: u32, stride: usize) -> u32 {
    let (sx, sy) = (f64::from(width) / 240.0, f64::from(height) / 320.0);
    let x = (f64::from(STRIP) / 2.0 * sx) as usize;
    (0..BITS)
        .filter(|bit| {
            let y = ((320.0 - (f64::from(bit * BLOCK) + f64::from(BLOCK) / 2.0)) * sy) as usize;
            bgra[y * stride + x * 4 + 1] > 128
        })
        .map(|bit| 1 << bit)
        .sum()
}

fn rotation_is_applied_to_info_stills_and_playback() {
    let Some(clip) = rotated_clip() else { return };
    let info = pixel_video::info(clip).unwrap();
    assert_eq!((info.width, info.height, info.rotation), (240, 320, 270));
    let plain = pixel_video::info(barcode_clip().unwrap()).unwrap();
    assert_eq!((plain.width, plain.height, plain.rotation), (320, 240, 0));
    let still = pixel_video::still(clip, frame_ms(37), 400, 400, true).unwrap();
    assert_eq!((still.width, still.height), (240, 320));
    assert_eq!(rotated_frame_number(&still.bgra, still.width, still.height, still.width as usize * 4), 37);
    let mut player = pixel_video::open(clip).unwrap();
    wait_for("the rotated video to load", || player.status().info.is_some());
    let info = player.status().info.unwrap();
    assert_eq!((info.width, info.height, info.rotation), (240, 320, 270));
    player.set_frame_size(Some((120, 160)));
    for frame in [44, 13] {
        player.seek(frame_ms(frame), Tolerance::Exact);
        let mut shown = None;
        wait_for("the rotated frame", || {
            player.take_frame(&mut |f| {
                assert_eq!((f.width, f.height), (120, 160));
                shown = Some(rotated_frame_number(f.bgra, f.width, f.height, f.stride));
            }) && shown == Some(frame)
        });
    }
}

fn frame_number(bgra: &[u8], width: u32, height: u32, stride: usize) -> u32 {
    let (sx, sy) = (f64::from(width) / 320.0, f64::from(height) / 240.0);
    let y = (f64::from(STRIP) / 2.0 * sy) as usize;
    (0..BITS)
        .filter(|bit| {
            let x = ((f64::from(bit * BLOCK) + f64::from(BLOCK) / 2.0) * sx) as usize;
            bgra[y * stride + x * 4 + 1] > 128
        })
        .map(|bit| 1 << bit)
        .sum()
}

fn still_number(still: &Still) -> u32 {
    frame_number(&still.bgra, still.width, still.height, still.width as usize * 4)
}

fn frame_ms(frame: u32) -> f64 {
    f64::from(frame) * 1000.0 / FPS + 0.5
}

fn an_exact_still_shows_the_requested_frame() {
    let Some(clip) = barcode_clip() else { return };
    for frame in [0, 1, 17, 29, 30, 31, 58, 89] {
        let still = pixel_video::still(clip, frame_ms(frame), 320, 240, true).unwrap();
        assert_eq!((still.width, still.height), (320, 240));
        assert_eq!(still_number(&still), frame, "still at frame {frame}");
    }
}

fn a_still_is_decoded_at_the_size_asked_for() {
    let Some(clip) = barcode_clip() else { return };
    let still = pixel_video::still(clip, frame_ms(45), 160, 400, true).unwrap();
    assert_eq!((still.width, still.height), (160, 120));
    assert_eq!(still_number(&still), 45);
}

fn variant(name: &str, args: &[&str]) -> Option<PathBuf> {
    let source = barcode_clip()?;
    let path = source.with_file_name(name);
    let status = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(source)
        .args(args)
        .arg(&path)
        .status();
    match status {
        Ok(status) if status.success() => Some(path),
        _ => panic!("ffmpeg could not make {name}"),
    }
}

fn other_profiles_and_containers_decode_too() {
    let cases: [(&str, &[&str]); 4] = [
        ("baseline.mp4", &["-c:v", "libx264", "-profile:v", "baseline", "-g", "30", "-pix_fmt", "yuv420p"]),
        ("main.mp4", &["-c:v", "libx264", "-profile:v", "main", "-g", "30", "-pix_fmt", "yuv420p"]),
        ("barcode.mov", &["-c", "copy"]),
        ("barcode.m4v", &["-c", "copy"]),
    ];
    for (name, args) in cases {
        let Some(clip) = variant(name, args) else { return };
        let still = pixel_video::still(&clip, frame_ms(52), 320, 240, true).unwrap();
        assert_eq!(still_number(&still), 52, "{name}");
    }
}

#[cfg(target_os = "linux")]
fn unsupported_files_fail_naming_what_they_are() {
    let cases: [(&str, &[&str], &str); 5] = [
        ("hevc.mp4", &["-c:v", "libx265", "-tag:v", "hvc1", "-x265-params", "log-level=none"], "HEVC (H.265) video (hvc1)"),
        ("h264.mkv", &["-c:v", "copy"], "a Matroska/WebM container"),
        ("ten-bit.mp4", &["-c:v", "libx264", "-pix_fmt", "yuv420p10le"], "10-bit H.264"),
        ("four-two-two.mp4", &["-c:v", "libx264", "-pix_fmt", "yuv422p"], "4:2:2 H.264"),
        ("interlaced.mp4", &["-c:v", "libx264", "-flags", "+ildct+ilme", "-x264opts", "interlaced=1", "-pix_fmt", "yuv420p"], "interlaced H.264"),
    ];
    for (name, args, found) in cases {
        let Some(clip) = variant(name, args) else { return };
        for error in [
            pixel_video::open(&clip).err(),
            pixel_video::info(&clip).err(),
            pixel_video::still(&clip, 0.0, 64, 64, true).err(),
        ] {
            let error = error.unwrap_or_else(|| panic!("{name} opened"));
            assert!(error.contains(found), "{name}: {error}");
            assert!(error.contains("H.264 video in MP4, MOV or M4V"), "{name}: {error}");
        }
    }
}

fn ffmpeg(name: &str, before_input: &[&str], input: &Path, after_input: &[&str]) -> PathBuf {
    let path = input.with_file_name(name);
    let status = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(before_input)
        .arg("-i")
        .arg(input)
        .args(after_input)
        .arg(&path)
        .status();
    assert!(status.is_ok_and(|status| status.success()), "ffmpeg could not make {name}");
    path
}

struct Screen {
    size: (u32, u32),
    frame: Option<(u32, u32, Vec<u8>)>,
    writes: usize,
}

impl Surfaces for Screen {
    fn draw_size(&self, _surface: u32) -> Option<(u32, u32)> {
        Some(self.size)
    }

    fn write(&mut self, _surface: u32, width: u32, height: u32, bgra: &[u8], stride: usize) {
        let tight = (0..height as usize).flat_map(|row| &bgra[row * stride..row * stride + width as usize * 4]).copied().collect();
        self.frame = Some((width, height, tight));
        self.writes += 1;
    }

    fn delete(&mut self, _surface: u32) {}
}

struct Hub {
    videos: Videos,
    screen: Screen,
}

impl Hub {
    fn open(path: &Path) -> Hub {
        let mut hub = Hub { videos: Videos::default(), screen: Screen { size: (320, 240), frame: None, writes: 0 } };
        hub.command(pixel_video::Command::Open { id: 1, path: path.to_path_buf(), surface: 1 });
        hub.settle();
        hub
    }

    fn command(&mut self, command: pixel_video::Command) {
        self.videos.apply(&mut self.screen, &mut Vec::new(), command);
    }

    fn tick(&mut self) {
        self.videos.tick(&mut self.screen, &mut Vec::new());
        std::thread::sleep(Duration::from_millis(4));
    }

    fn settle(&mut self) -> u32 {
        let before = self.screen.writes;
        let deadline = Instant::now() + Duration::from_millis(1500);
        while self.screen.writes == before && Instant::now() < deadline {
            self.tick();
        }
        let quiet = Instant::now() + Duration::from_millis(150);
        while Instant::now() < quiet {
            self.tick();
        }
        self.number()
    }

    fn number(&self) -> u32 {
        let (width, height, bgra) = self.screen.frame.as_ref().expect("a frame was drawn");
        frame_number(bgra, *width, *height, *width as usize * 4)
    }
}

const VFR_FRAMES: u32 = 16;

fn variable_rate_clip() -> Option<PathBuf> {
    let source = barcode_clip()?;
    let path = source.with_file_name("variable-rate.mp4");
    let lum = format!("if(lt(Y,{STRIP}),if(mod(floor(N/pow(2,floor(X/{BLOCK}))),2),235,16),128)");
    let status = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"])
        .arg(format!("color=black:s=320x240:r=100:d={}", f64::from(VFR_FRAMES) / 100.0))
        .args([
            "-vf",
            &format!("format=yuv420p,geq=lum='{lum}':cb=128:cr=128,setpts='(floor(N/4)*0.2+mod(N,4)*0.01)/TB'"),
            "-fps_mode",
            "passthrough",
            "-c:v",
            "libx264",
            "-g",
            "8",
            "-pix_fmt",
            "yuv420p",
        ])
        .arg(&path)
        .status();
    assert!(status.is_ok_and(|status| status.success()), "ffmpeg could not make variable-rate.mp4");
    Some(path)
}

fn stepping_visits_every_frame_of_a_variable_rate_clip_once() {
    let Some(clip) = variable_rate_clip() else { return };
    let mut hub = Hub::open(&clip);
    let mut forward = vec![hub.number()];
    for _ in 1..VFR_FRAMES {
        hub.command(pixel_video::Command::Step { id: 1, frames: 1 });
        forward.push(hub.settle());
    }
    assert_eq!(forward, (0..VFR_FRAMES).collect::<Vec<_>>(), "stepping forward");
    let mut back = vec![hub.number()];
    for _ in 1..VFR_FRAMES {
        hub.command(pixel_video::Command::Step { id: 1, frames: -1 });
        back.push(hub.settle());
    }
    assert_eq!(back, (0..VFR_FRAMES).rev().collect::<Vec<_>>(), "stepping back");
}

fn a_seek_during_a_decode_shows_the_frame_it_asked_for() {
    let Some(clip) = barcode_clip() else { return };
    for delay in 0..60 {
        let mut player = pixel_video::open(clip).unwrap();
        player.set_frame_size(Some((320, 240)));
        std::thread::sleep(Duration::from_micros(delay * 100));
        player.seek(0.0, pixel_video::Tolerance::Exact);
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut shown = None;
        while shown.is_none() && Instant::now() < deadline {
            player.take_frame(&mut |frame| shown = Some(frame_number(frame.bgra, frame.width, frame.height, frame.stride)));
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(shown, Some(0), "seeking {} us after the decoder started", delay * 100);
    }
}

fn wait_for_every_frame(clip: &Path) {
    let times: Vec<f64> = (0..FRAMES).map(frame_ms).collect();
    pixel_video::stills(clip, &times, 320, 240).unwrap();
}

fn letting_go_of_a_scrub_shows_no_older_frame() {
    let Some(clip) = barcode_clip() else { return };
    let mut hub = Hub::open(clip);
    hub.command(pixel_video::Command::Scrubbable { id: 1, on: true });
    wait_for_every_frame(clip);
    for (rest, last) in [(5, 80), (70, 20), (2, 60), (85, 40)] {
        hub.command(pixel_video::Command::Scrub { id: 1, ms: frame_ms(rest) });
        assert_eq!(hub.settle(), rest, "the resting frame");
        let until = Instant::now() + Duration::from_millis(60);
        while Instant::now() < until {
            hub.command(pixel_video::Command::Scrub { id: 1, ms: frame_ms(last) });
            hub.tick();
        }
        assert_eq!(hub.number(), last, "the scrubbed frame");
        hub.command(pixel_video::Command::Seek { id: 1, ms: frame_ms(last), exact: true });
        let mut shown = Vec::new();
        let until = Instant::now() + Duration::from_millis(400);
        while Instant::now() < until {
            hub.tick();
            shown.push(hub.number());
        }
        assert!(shown.iter().all(|&frame| frame == last), "after letting go at {last}: {shown:?}");
    }
}

fn letting_go_of_a_scrub_shows_the_exact_frame_wherever_the_pointer_is_in_it() {
    let Some(clip) = barcode_clip() else { return };
    let mut hub = Hub::open(clip);
    hub.command(pixel_video::Command::Scrubbable { id: 1, on: true });
    wait_for_every_frame(clip);
    let start = |frame: u32| f64::from(frame) * 1000.0 / FPS;
    for (rest, last, frame) in [(start(30) + 25.0, start(31) + 27.0, 31), (start(31) + 2.0, start(30) + 3.0, 30), (start(40) + 2.0, start(40) + 28.0, 40)] {
        hub.command(pixel_video::Command::Seek { id: 1, ms: rest, exact: true });
        hub.settle();
        for _ in 0..10 {
            hub.command(pixel_video::Command::Scrub { id: 1, ms: last });
            hub.tick();
        }
        let before = hub.screen.writes;
        hub.command(pixel_video::Command::Seek { id: 1, ms: last, exact: true });
        assert_eq!(hub.settle(), frame);
        assert!(hub.screen.writes > before, "frame {frame} was not drawn again after letting go");
    }
}

fn playing_on_after_a_scrub_backwards_keeps_showing_new_frames() {
    let Some(clip) = barcode_clip() else { return };
    let mut hub = Hub::open(clip);
    hub.command(pixel_video::Command::Scrubbable { id: 1, on: true });
    wait_for_every_frame(clip);
    for _ in 0..4 {
        hub.command(pixel_video::Command::Pause { id: 1 });
        hub.command(pixel_video::Command::Seek { id: 1, ms: frame_ms(80), exact: true });
        hub.settle();
        let release = 11.0 * 1000.0 / FPS - 0.5;
        hub.command(pixel_video::Command::Scrub { id: 1, ms: release });
        hub.tick();
        hub.command(pixel_video::Command::Seek { id: 1, ms: release, exact: true });
        hub.command(pixel_video::Command::Play { id: 1 });
        std::thread::sleep(Duration::from_millis(120));
        let mut shown = Vec::new();
        let until = Instant::now() + Duration::from_millis(1000);
        while Instant::now() < until {
            hub.tick();
            shown.push(hub.number());
        }
        assert!(shown.iter().all(|&frame| (10..70).contains(&frame)), "{shown:?}");
        shown.dedup();
        assert!(shown.len() > 5, "the picture froze: {shown:?}");
    }
}

fn stills_read_together_show_the_requested_frames() {
    let Some(clip) = barcode_clip() else { return };
    let wanted = [0, 7, 45, 46, 89, 12];
    let times: Vec<f64> = wanted.iter().map(|&frame| frame_ms(frame)).collect();
    let stills = pixel_video::stills(clip, &times, 320, 240).unwrap();
    assert_eq!(stills.iter().map(still_number).collect::<Vec<_>>(), wanted);
    let rotated = rotated_clip().unwrap();
    let still = &pixel_video::stills(rotated, &[frame_ms(37)], 400, 400).unwrap()[0];
    assert_eq!(rotated_frame_number(&still.bgra, still.width, still.height, still.width as usize * 4), 37);
    assert!(pixel_video::stills(Path::new("/nonexistent/clip.mp4"), &[0.0], 10, 10).is_err());
}

fn a_scrub_shows_each_frame_and_lands_on_the_newest_one() {
    let Some(clip) = barcode_clip() else { return };
    let mut hub = Hub::open(clip);
    for frame in [70, 10, 45] {
        hub.command(pixel_video::Command::Scrub { id: 1, ms: frame_ms(frame) });
    }
    assert_eq!(hub.settle(), 45, "without cached pictures");
    hub.command(pixel_video::Command::Scrubbable { id: 1, on: true });
    wait_for_every_frame(clip);
    let mut shown = Vec::new();
    let wanted: Vec<u32> = (0..FRAMES).rev().chain([3, 88, 31, 29, 60]).collect();
    for &frame in &wanted {
        let before = hub.screen.writes;
        hub.command(pixel_video::Command::Scrub { id: 1, ms: frame_ms(frame) });
        hub.videos.tick(&mut hub.screen, &mut Vec::new());
        shown.push((hub.screen.writes - before, hub.number()));
    }
    if cfg!(target_os = "macos") {
        assert_eq!(shown, wanted.iter().map(|&frame| (1, frame)).collect::<Vec<_>>());
    }
    assert_eq!(hub.settle(), 60, "the resting frame");
    hub.command(pixel_video::Command::Seek { id: 1, ms: frame_ms(12), exact: true });
    assert_eq!(hub.settle(), 12, "the frame after release");
    hub.command(pixel_video::Command::Step { id: 1, frames: 1 });
    assert_eq!(hub.settle(), 13, "the frame after a step");
}

fn a_fast_seek_lands_inside_the_trim() {
    let Some(clip) = barcode_clip() else { return };
    let mut hub = Hub::open(clip);
    hub.command(pixel_video::Command::Range { id: 1, start: Some(frame_ms(35) - 0.5), end: Some(frame_ms(50)) });
    hub.settle();
    for frame in [41, 36, 49] {
        hub.command(pixel_video::Command::Seek { id: 1, ms: frame_ms(frame), exact: false });
        let shown = hub.settle();
        assert!((35..=50).contains(&shown), "a fast seek to {frame} inside the trim 35..=50 showed {shown}");
    }
}

fn edit_lists_choose_what_is_shown() {
    let Some(source) = barcode_clip() else { return };
    // A stream copy cut 1.4 s in keeps the keyframe before it (x264 put it at frame 32) and an edit list that shows
    // 32 frames from frame 42, as ffmpeg itself and AVFoundation play it.
    let trimmed = ffmpeg("trimmed.mp4", &["-ss", "1.4", "-t", "1.0"], source, &["-c", "copy"]);
    let info = pixel_video::info(&trimmed).unwrap();
    assert!((info.duration_ms - 32.0 * 1000.0 / FPS).abs() < 2.0, "trimmed duration {}", info.duration_ms);
    for (ms, frame) in [(0.0, 42), (frame_ms(5), 47), (frame_ms(31), 73)] {
        let still = pixel_video::still(&trimmed, ms, 320, 240, true).unwrap();
        assert_eq!(still_number(&still), frame, "trimmed still at {ms} ms");
    }
    assert_eq!(Hub::open(&trimmed).number(), 42, "first frame the trimmed clip plays");
    // An empty first edit holds the picture back half a second.
    let delayed = ffmpeg("delayed.mp4", &["-itsoffset", "0.5"], source, &["-c", "copy"]);
    let info = pixel_video::info(&delayed).unwrap();
    assert!((info.duration_ms - 3500.0).abs() < 2.0, "delayed duration {}", info.duration_ms);
    for frame in [0, 10, 89] {
        let still = pixel_video::still(&delayed, 500.0 + frame_ms(frame), 320, 240, true).unwrap();
        assert_eq!(still_number(&still), frame, "delayed still at frame {frame}");
    }
    for ms in [0.0, 250.0] {
        for exact in [true, false] {
            let still = pixel_video::still(&delayed, ms, 320, 240, exact).unwrap();
            assert_eq!(still_number(&still), 0, "delayed still at {ms} ms before the first frame, exact {exact}");
        }
    }
}

// Rewrites the clip's edit list (stored after the media, so no offsets move) into two separate segments.
#[cfg(target_os = "linux")]
fn two_segment_clip() -> Option<PathBuf> {
    let source = barcode_clip()?;
    let mut data = std::fs::read(source).ok()?;
    let find = |data: &[u8], kind: &[u8], from: usize| data[from..].windows(4).position(|w| w == kind).map(|at| from + at - 4);
    let elst = find(&data, b"elst", 0)?;
    let size = u32::from_be_bytes(data[elst..elst + 4].try_into().ok()?) as usize;
    let mut entries = Vec::new();
    for (duration, media_time) in [(1000u32, 1024i32), (1000, 31744)] {
        entries.extend_from_slice(&duration.to_be_bytes());
        entries.extend_from_slice(&media_time.to_be_bytes());
        entries.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    }
    let mut body = vec![0u8, 0, 0, 0];
    body.extend_from_slice(&2u32.to_be_bytes());
    body.extend_from_slice(&entries);
    let grown = 8 + body.len() - size;
    let mut replaced = (8 + body.len() as u32).to_be_bytes().to_vec();
    replaced.extend_from_slice(b"elst");
    replaced.extend_from_slice(&body);
    data.splice(elst..elst + size, replaced);
    for parent in [&b"moov"[..], b"trak", b"edts"] {
        let at = find(&data, parent, 0)?;
        let old = u32::from_be_bytes(data[at..at + 4].try_into().ok()?) as usize;
        data[at..at + 4].copy_from_slice(&((old + grown) as u32).to_be_bytes());
    }
    let path = source.with_file_name("two-segments.mp4");
    std::fs::write(&path, data).ok()?;
    Some(path)
}

#[cfg(target_os = "linux")]
fn an_edit_list_with_several_segments_is_refused() {
    let Some(clip) = two_segment_clip() else { return };
    let error = pixel_video::info(&clip).unwrap_err();
    assert!(error.contains("an edit list with 2 segments"), "{error}");
    assert!(pixel_video::open(&clip).is_err());
}

fn fragmented_files_play() {
    let Some(source) = barcode_clip() else { return };
    for (name, flags) in [
        ("fragmented.mp4", "frag_keyframe+empty_moov+default_base_moof"),
        ("fragments-after-moov.mp4", "frag_keyframe"),
        ("fragments-without-offsets.mp4", "frag_keyframe+empty_moov+omit_tfhd_offset+separate_moof"),
    ] {
        let clip = ffmpeg(name, &[], source, &["-c", "copy", "-movflags", flags]);
        let info = pixel_video::info(&clip).unwrap_or_else(|error| panic!("{name}: {error}"));
        assert_eq!((info.width, info.height), (320, 240), "{name}");
        // Without an edit list the B-frame delay ffmpeg leaves in the composition times stays: frames start 2 in.
        assert!((info.duration_ms - 92.0 * 1000.0 / FPS).abs() < 2.0, "{name} duration {}", info.duration_ms);
        for frame in [0, 31, 87] {
            let still = pixel_video::still(&clip, frame_ms(frame + 2), 320, 240, true).unwrap();
            assert_eq!(still_number(&still), frame, "{name} still at frame {frame}");
        }
        let mut hub = Hub::open(&clip);
        hub.command(pixel_video::Command::Seek { id: 1, ms: frame_ms(47 + 2), exact: true });
        assert_eq!(hub.settle(), 47, "{name} exact seek");
    }
}

fn read_every_frame(clip: &Path, frames: u32) {
    let times = pixel_video::frame_times(clip).unwrap();
    assert_eq!(times.len(), frames as usize, "{}", clip.display());
    let mut numbers = Vec::new();
    for (frame, time) in pixel_video::frames(clip, 0.0).unwrap().zip(&times) {
        let (ms, still) = frame.unwrap();
        assert_eq!((still.width, still.height), (320, 240));
        assert!((ms - time).abs() < 0.01, "{}: decoded at {ms}, listed at {time}", clip.display());
        numbers.push(still_number(&still));
    }
    assert_eq!(numbers, (0..frames).collect::<Vec<_>>(), "{}", clip.display());
}

fn reading_frames_in_order_matches_the_frame_times() {
    let Some(clip) = barcode_clip() else { return };
    read_every_frame(clip, FRAMES);
    read_every_frame(&variable_rate_clip().unwrap(), VFR_FRAMES);
    let fragmented = ffmpeg("fragmented-frames.mp4", &[], clip, &["-c", "copy", "-movflags", "frag_keyframe+empty_moov+default_base_moof"]);
    read_every_frame(&fragmented, FRAMES);
    let times = pixel_video::frame_times(clip).unwrap();
    let from_middle: Vec<(f64, u32)> = pixel_video::frames(clip, frame_ms(45))
        .unwrap()
        .take(3)
        .map(|frame| frame.map(|(ms, still)| (ms, still_number(&still))).unwrap())
        .collect();
    assert_eq!(from_middle.iter().map(|&(_, n)| n).collect::<Vec<_>>(), vec![45, 46, 47]);
    assert!((from_middle[0].0 - frame_ms(45)).abs() < 0.01, "the first frame read shows from the time asked for: {from_middle:?}");
    assert!((from_middle[1].0 - times[46]).abs() < 0.01, "{from_middle:?} {:?}", &times[44..48]);
}

fn every_listed_frame_time_shows_its_own_frame() {
    let Some(source) = barcode_clip() else { return };
    let film = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-video_track_timescale", "24000"];
    let clip = ffmpeg("film-rate.mp4", &["-r", "24000/1001"], source, &film);
    let times = pixel_video::frame_times(&clip).unwrap();
    assert_eq!(times.len(), FRAMES as usize);
    let mut hub = Hub::open(&clip);
    for (frame, &ms) in (0..FRAMES).zip(&times) {
        assert_eq!(still_number(&pixel_video::still(&clip, ms, 320, 240, true).unwrap()), frame, "still at {ms}");
        if frame % 4 == 3 {
            hub.command(pixel_video::Command::Seek { id: 1, ms, exact: true });
            assert_eq!(hub.settle(), frame, "seek to {ms}");
        }
    }
}

fn read_frames_are_turned_and_follow_edit_lists() {
    let Some(source) = barcode_clip() else { return };
    let rotated = rotated_clip().unwrap();
    let (_, still) = pixel_video::frames(rotated, frame_ms(37)).unwrap().next().unwrap().unwrap();
    assert_eq!((still.width, still.height), (240, 320));
    assert_eq!(rotated_frame_number(&still.bgra, still.width, still.height, still.width as usize * 4), 37);
    let trimmed = ffmpeg("trimmed-frames.mp4", &["-ss", "1.4", "-t", "1.0"], source, &["-c", "copy"]);
    let times = pixel_video::frame_times(&trimmed).unwrap();
    let read: Vec<(f64, u32)> =
        pixel_video::frames(&trimmed, 0.0).unwrap().map(|frame| frame.map(|(ms, still)| (ms, still_number(&still))).unwrap()).collect();
    assert_eq!(read.iter().map(|&(_, n)| n).collect::<Vec<_>>(), (42..74).collect::<Vec<_>>(), "{times:?}");
    assert_eq!(times.len(), read.len(), "{times:?} {read:?}");
    assert!(times[0].abs() < 0.5, "{times:?}");
    let delayed = ffmpeg("delayed-frames.mp4", &["-itsoffset", "0.5"], source, &["-c", "copy"]);
    let times = pixel_video::frame_times(&delayed).unwrap();
    assert!((times[0] - 500.0).abs() < 0.5, "{times:?}");
    let (ms, still) = pixel_video::frames(&delayed, 500.0 + frame_ms(10)).unwrap().next().unwrap().unwrap();
    assert_eq!(still_number(&still), 10);
    assert!((ms - (500.0 + frame_ms(10))).abs() < 0.01, "{ms}");
    assert!((times[10] - (500.0 + 10.0 * 1000.0 / FPS)).abs() < 0.5, "{times:?}");
}

fn a_still_of_a_missing_file_is_an_error() {
    assert!(pixel_video::still(Path::new("/nonexistent/clip.mp4"), 0.0, 10, 10, true).is_err());
    assert!(pixel_video::open(Path::new("/nonexistent/clip.mp4")).is_err());
}

fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn the_player_reports_info_and_an_exact_seek_lands_on_the_requested_frame() {
    let Some(clip) = barcode_clip() else { return };
    let mut player = pixel_video::open(clip).unwrap();
    wait_for("the video to load", || player.status().info.is_some());
    let info = player.status().info.unwrap();
    assert_eq!((info.width, info.height), (320, 240));
    assert!((info.frame_rate - FPS).abs() < 0.01, "frame rate {}", info.frame_rate);
    assert!((info.duration_ms - 3000.0).abs() < 40.0, "duration {}", info.duration_ms);
    assert!(!info.has_audio);
    player.set_frame_size(Some((160, 120)));
    for frame in [44, 13, 75, 31] {
        player.seek(frame_ms(frame), Tolerance::Exact);
        let mut shown = None;
        wait_for("the seeked frame", || {
            player.take_frame(&mut |f| {
                assert_eq!((f.width, f.height), (160, 120));
                shown = Some(frame_number(f.bgra, f.width, f.height, f.stride));
            }) && shown == Some(frame)
        });
        let status = player.status();
        assert!(!status.seeking);
        assert_eq!(status.playback, Playback::Paused);
        assert!((status.time_ms - frame_ms(frame)).abs() < 2.0, "time {} for frame {frame}", status.time_ms);
    }
}

fn playing_advances_the_clock_and_the_frames_together() {
    let Some(clip) = barcode_clip() else { return };
    let mut player = pixel_video::open(clip).unwrap();
    wait_for("the video to load", || player.status().info.is_some());
    player.set_frame_size(Some((320, 240)));
    player.set_playing(true);
    let started = Instant::now();
    let mut seen = Vec::new();
    while started.elapsed() < Duration::from_millis(1500) {
        player.take_frame(&mut |f| seen.push(frame_number(f.bgra, f.width, f.height, f.stride)));
        std::thread::sleep(Duration::from_millis(4));
    }
    let status = player.status();
    assert_eq!(status.playback, Playback::Playing);
    assert!(status.time_ms > 1000.0 && status.time_ms < 2000.0, "time {}", status.time_ms);
    assert!(seen.windows(2).all(|pair| pair[0] < pair[1]), "frames out of order: {seen:?}");
    assert!(seen.len() >= 5, "only {} frames in 1.5s: {seen:?}", seen.len());
    let mut last = 0;
    wait_for("a fresh frame", || player.take_frame(&mut |f| last = frame_number(f.bgra, f.width, f.height, f.stride)));
    let time_ms = player.status().time_ms;
    assert!((f64::from(last) * 1000.0 / FPS - time_ms).abs() < 70.0, "frame {last} at {time_ms}ms");
    player.set_rate(2.0);
    wait_for("the end", || player.status().playback == Playback::Ended);
    player.set_rate(1.0);
    player.seek(0.0, Tolerance::Exact);
    player.set_playing(true);
    wait_for("playing again from the start", || player.status().playback == Playback::Playing);
    player.seek(1000.0, Tolerance::Exact);
    wait_for("playing after a seek", || {
        player.take_frame(&mut |_| {});
        let status = player.status();
        status.playback == Playback::Playing && status.time_ms > 1000.0
    });
    player.seek(3000.0, Tolerance::Exact);
    player.seek(0.0, Tolerance::Exact);
    player.set_playing(true);
    std::thread::sleep(Duration::from_millis(200));
    player.seek(1000.0, Tolerance::Exact);
    wait_for("playing after looping from the very end", || {
        player.take_frame(&mut |_| {});
        let status = player.status();
        status.playback == Playback::Playing && status.time_ms > 1100.0
    });
}

fn single_keyframe_clip_with_audio() -> Option<PathBuf> {
    let source = barcode_clip()?;
    let path = source.with_file_name("one-keyframe-with-audio.mp4");
    let status = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(source)
        .args(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-shortest", "-c:v", "libx264", "-g", "1000", "-pix_fmt", "yuv420p", "-c:a", "aac"])
        .arg(&path)
        .status();
    assert!(status.is_ok_and(|status| status.success()), "ffmpeg could not make {}", path.display());
    Some(path)
}

fn frames_keep_coming_when_playback_starts_before_the_size_is_known() {
    let Some(clip) = single_keyframe_clip_with_audio() else { return };
    for (delay_ms, size) in [(0, (320, 240)), (4, (320, 240)), (4, (160, 120))] {
        let mut player = pixel_video::open(&clip).unwrap();
        wait_for("the video to load", || player.status().info.is_some());
        player.set_playing(true);
        std::thread::sleep(Duration::from_millis(delay_ms));
        player.set_frame_size(Some(size));
        wait_for("two seconds of playback", || {
            player.take_frame(&mut |f| {
                assert_eq!((f.width, f.height), size);
            });
            player.status().time_ms > 2000.0
        });
        let mut fresh = 0;
        let deadline = Instant::now() + Duration::from_millis(400);
        while Instant::now() < deadline {
            player.take_frame(&mut |_| fresh += 1);
            std::thread::sleep(Duration::from_millis(4));
        }
        assert!(fresh >= 5, "only {fresh} new frames after two seconds, sized {delay_ms}ms after play to {size:?}");
    }
}

fn resizing_does_not_interrupt_playback() {
    let Some(clip) = single_keyframe_clip_with_audio() else { return };
    let mut player = pixel_video::open(&clip).unwrap();
    wait_for("the video to load", || player.status().info.is_some());
    player.set_frame_size(Some((320, 240)));
    player.set_playing(true);
    wait_for("playback to start", || {
        player.take_frame(&mut |_| {});
        player.status().time_ms > 300.0
    });
    let started = Instant::now();
    let from = player.status().time_ms;
    let mut last = from;
    let mut numbers = Vec::new();
    for step in 0..30 {
        let size = (320 - step * 4, 240 - step * 3);
        player.set_frame_size(Some(size));
        let until = started + Duration::from_millis(u64::from(step + 1) * 40);
        while Instant::now() < until {
            player.take_frame(&mut |f| {
                assert_eq!((f.width, f.height), size);
                numbers.push(frame_number(f.bgra, f.width, f.height, f.stride));
            });
            let now = player.status().time_ms;
            assert!(now >= last, "the time went back from {last} to {now}");
            last = now;
            std::thread::sleep(Duration::from_millis(4));
        }
    }
    let lost = started.elapsed().as_secs_f64() * 1000.0 - (last - from);
    assert!(lost < 100.0, "playback lost {lost}ms while resizing");
    numbers.dedup();
    assert!(numbers.len() >= 20, "only {} different frames while resizing: {numbers:?}", numbers.len());
    assert!(numbers.windows(2).all(|pair| pair[0] < pair[1]), "frames out of order: {numbers:?}");
}

// AVFoundation updates a player's status on the main thread, as it does in an app, where the main thread runs its own
// loop while the engine thread polls the player. The tests poll from their own thread the same way.
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
fn run_main_loop_until(done: &std::sync::atomic::AtomicBool) {
    use objc2_core_foundation::{CFRunLoop, kCFRunLoopDefaultMode};
    while !done.load(std::sync::atomic::Ordering::Relaxed) {
        unsafe { CFRunLoop::run_in_mode(kCFRunLoopDefaultMode, 0.01, false) };
    }
}

#[cfg(not(target_os = "macos"))]
fn run_main_loop_until(done: &std::sync::atomic::AtomicBool) {
    while !done.load(std::sync::atomic::Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn main() {
    let tests: Vec<(&str, fn())> = vec![
        ("an_exact_still_shows_the_requested_frame", an_exact_still_shows_the_requested_frame),
        ("letting_go_of_a_scrub_shows_no_older_frame", letting_go_of_a_scrub_shows_no_older_frame),
        (
            "letting_go_of_a_scrub_shows_the_exact_frame_wherever_the_pointer_is_in_it",
            letting_go_of_a_scrub_shows_the_exact_frame_wherever_the_pointer_is_in_it,
        ),
        (
            "playing_on_after_a_scrub_backwards_keeps_showing_new_frames",
            playing_on_after_a_scrub_backwards_keeps_showing_new_frames,
        ),
        ("stills_read_together_show_the_requested_frames", stills_read_together_show_the_requested_frames),
        ("a_scrub_shows_each_frame_and_lands_on_the_newest_one", a_scrub_shows_each_frame_and_lands_on_the_newest_one),
        ("a_still_is_decoded_at_the_size_asked_for", a_still_is_decoded_at_the_size_asked_for),
        ("a_still_of_a_missing_file_is_an_error", a_still_of_a_missing_file_is_an_error),
        ("reading_frames_in_order_matches_the_frame_times", reading_frames_in_order_matches_the_frame_times),
        ("every_listed_frame_time_shows_its_own_frame", every_listed_frame_time_shows_its_own_frame),
        ("read_frames_are_turned_and_follow_edit_lists", read_frames_are_turned_and_follow_edit_lists),
        (
            "the_player_reports_info_and_an_exact_seek_lands_on_the_requested_frame",
            the_player_reports_info_and_an_exact_seek_lands_on_the_requested_frame,
        ),
        ("playing_advances_the_clock_and_the_frames_together", playing_advances_the_clock_and_the_frames_together),
        (
            "frames_keep_coming_when_playback_starts_before_the_size_is_known",
            frames_keep_coming_when_playback_starts_before_the_size_is_known,
        ),
        ("resizing_does_not_interrupt_playback", resizing_does_not_interrupt_playback),
        ("rotation_is_applied_to_info_stills_and_playback", rotation_is_applied_to_info_stills_and_playback),
        ("other_profiles_and_containers_decode_too", other_profiles_and_containers_decode_too),
        ("stepping_visits_every_frame_of_a_variable_rate_clip_once", stepping_visits_every_frame_of_a_variable_rate_clip_once),
        ("a_seek_during_a_decode_shows_the_frame_it_asked_for", a_seek_during_a_decode_shows_the_frame_it_asked_for),
        ("a_fast_seek_lands_inside_the_trim", a_fast_seek_lands_inside_the_trim),
        ("edit_lists_choose_what_is_shown", edit_lists_choose_what_is_shown),
        #[cfg(target_os = "linux")]
        ("an_edit_list_with_several_segments_is_refused", an_edit_list_with_several_segments_is_refused),
        ("fragmented_files_play", fragmented_files_play),
        #[cfg(target_os = "linux")]
        ("unsupported_files_fail_naming_what_they_are", unsupported_files_fail_naming_what_they_are),
    ];
    let filter = std::env::args().nth(1).filter(|arg| !arg.starts_with('-'));
    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let finished = done.clone();
    let runner = std::thread::spawn(move || {
        let _finish = Finish(finished);
        like_the_engine_thread();
        let run = |label: &str| {
            for &(name, test) in &tests {
                if filter.as_ref().is_some_and(|filter| !name.contains(filter.as_str())) {
                    continue;
                }
                println!("test {name}{label} ...");
                test();
                println!("test {name}{label} ok");
            }
        };
        run("");
    });
    run_main_loop_until(&done);
    if runner.join().is_err() {
        std::process::exit(1);
    }
}

// The engine thread runs at interactive priority; a background process may still see a 4ms sleep take 200ms.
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

struct Finish(std::sync::Arc<std::sync::atomic::AtomicBool>);

impl Drop for Finish {
    fn drop(&mut self) {
        self.0.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}
