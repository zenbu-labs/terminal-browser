use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use pixel_video::{Playback, Still};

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
        player.seek(frame_ms(frame), true);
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
        player.seek(frame_ms(frame), true);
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
    player.seek(0.0, true);
    player.set_playing(true);
    wait_for("playing again from the start", || player.status().playback == Playback::Playing);
    player.seek(1000.0, true);
    wait_for("playing after a seek", || {
        player.take_frame(&mut |_| {});
        let status = player.status();
        status.playback == Playback::Playing && status.time_ms > 1000.0
    });
    player.seek(3000.0, true);
    player.seek(0.0, true);
    player.set_playing(true);
    std::thread::sleep(Duration::from_millis(200));
    player.seek(1000.0, true);
    wait_for("playing after looping from the very end", || {
        player.take_frame(&mut |_| {});
        let status = player.status();
        status.playback == Playback::Playing && status.time_ms > 1100.0
    });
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
        ("a_still_is_decoded_at_the_size_asked_for", a_still_is_decoded_at_the_size_asked_for),
        ("a_still_of_a_missing_file_is_an_error", a_still_of_a_missing_file_is_an_error),
        (
            "the_player_reports_info_and_an_exact_seek_lands_on_the_requested_frame",
            the_player_reports_info_and_an_exact_seek_lands_on_the_requested_frame,
        ),
        ("playing_advances_the_clock_and_the_frames_together", playing_advances_the_clock_and_the_frames_together),
        ("rotation_is_applied_to_info_stills_and_playback", rotation_is_applied_to_info_stills_and_playback),
        ("other_profiles_and_containers_decode_too", other_profiles_and_containers_decode_too),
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
