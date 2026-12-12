use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use gif::DisposalMethod;

use crate::{Command, Event, Playback, Player, Still, Surfaces, Tolerance, Videos};

const CLEAR: u8 = 255;

struct Drawn {
    delay: u16,
    dispose: DisposalMethod,
    left: u16,
    top: u16,
    width: u16,
    height: u16,
    grays: Vec<u8>,
}

fn drawn(delay: u16, dispose: DisposalMethod, left: u16, grays: &[u8]) -> Drawn {
    Drawn { delay, dispose, left, top: 0, width: grays.len() as u16, height: 1, grays: grays.to_vec() }
}

fn encoded(width: u16, height: u16, frames: &[Drawn]) -> Vec<u8> {
    let palette: Vec<u8> = (0..=255u8).flat_map(|gray| [gray, gray, gray]).collect();
    let mut bytes = Vec::new();
    {
        let mut encoder = gif::Encoder::new(&mut bytes, width, height, &palette).unwrap();
        for frame in frames {
            encoder
                .write_frame(&gif::Frame {
                    delay: frame.delay,
                    dispose: frame.dispose,
                    transparent: Some(CLEAR),
                    left: frame.left,
                    top: frame.top,
                    width: frame.width,
                    height: frame.height,
                    buffer: Cow::Borrowed(&frame.grays),
                    ..gif::Frame::default()
                })
                .unwrap();
        }
    }
    bytes
}

fn saved(bytes: &[u8]) -> PathBuf {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let dir = std::env::temp_dir().join(format!("pixel-video-gif-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{}.gif", NEXT.fetch_add(1, Ordering::Relaxed)));
    std::fs::write(&path, bytes).unwrap();
    path
}

fn grays(bgra: &[u8]) -> Vec<u8> {
    bgra.chunks_exact(4).map(|px| if px[3] == 0 { CLEAR } else { px[0] }).collect()
}

fn layered() -> PathBuf {
    saved(&encoded(
        4,
        1,
        &[
            drawn(5, DisposalMethod::Keep, 0, &[10, 10, 10, 10]),
            drawn(0, DisposalMethod::Keep, 1, &[20, CLEAR]),
            drawn(1, DisposalMethod::Background, 0, &[30, 30]),
            drawn(20, DisposalMethod::Previous, 3, &[40]),
            drawn(10, DisposalMethod::Keep, 0, &[50]),
        ],
    ))
}

const LAYERED: [[u8; 4]; 5] = [[10, 10, 10, 10], [10, 20, 10, 10], [30, 30, 10, 10], [CLEAR, CLEAR, 10, 40], [50, CLEAR, 10, 10]];

#[test]
fn delays_add_up_and_a_missing_delay_is_a_tenth_of_a_second() {
    let path = layered();
    assert!(super::is_gif(&path));
    assert_eq!(crate::frame_times(&path).unwrap(), vec![0.0, 50.0, 150.0, 250.0, 450.0]);
    let info = crate::info(&path).unwrap();
    assert_eq!((info.width, info.height, info.duration_ms, info.has_audio, info.rotation), (4, 1, 550.0, false, 0));
    assert!((info.frame_rate - 5.0 / 0.55).abs() < 1e-9, "{}", info.frame_rate);
}

#[test]
fn each_frame_is_drawn_over_what_the_earlier_ones_left() {
    let path = layered();
    let read: Vec<(f64, Vec<u8>)> = crate::frames(&path, 0.0).unwrap().map(|frame| frame.map(|(ms, still)| (ms, grays(&still.bgra))).unwrap()).collect();
    assert_eq!(read.iter().map(|(ms, _)| *ms).collect::<Vec<_>>(), vec![0.0, 50.0, 150.0, 250.0, 450.0]);
    assert_eq!(read.iter().map(|(_, shown)| shown.as_slice()).collect::<Vec<_>>(), LAYERED);
    for (ms, shown) in [(0.0, 0), (49.0, 0), (50.0, 1), (200.0, 2), (449.0, 3), (450.0, 4), (9000.0, 4)] {
        let still = crate::still(&path, ms, 4, 1, true).unwrap();
        assert_eq!(grays(&still.bgra), LAYERED[shown], "still at {ms} ms");
    }
    let from_the_middle: Vec<Vec<u8>> = crate::frames(&path, 260.0).unwrap().map(|frame| grays(&frame.unwrap().1.bgra)).collect();
    assert_eq!(from_the_middle, LAYERED[3..]);
}

#[test]
fn a_still_is_scaled_down_to_fit_and_keeps_see_through_pixels() {
    let path = saved(&encoded(4, 2, &[Drawn { delay: 10, dispose: DisposalMethod::Keep, left: 0, top: 0, width: 4, height: 2, grays: vec![10, 30, CLEAR, CLEAR, 50, 70, CLEAR, CLEAR] }]));
    let still = crate::still(&path, 0.0, 2, 2, true).unwrap();
    assert_eq!((still.width, still.height), (2, 1));
    assert_eq!(still.bgra, [40, 40, 40, 255, 0, 0, 0, 0]);
    let mut png = Vec::new();
    still.write_png(&mut png).unwrap();
    let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
    let mut rgba = vec![0; reader.output_buffer_size().unwrap()];
    let written = reader.next_frame(&mut rgba).unwrap();
    assert_eq!(written.color_type, png::ColorType::Rgba);
    assert_eq!(&rgba[..8], [40, 40, 40, 255, 0, 0, 0, 0]);
}

#[test]
fn a_file_cut_short_shows_the_frames_that_are_whole() {
    let bytes = encoded(4, 1, &[drawn(10, DisposalMethod::Keep, 0, &[10, 10, 10, 10]), drawn(10, DisposalMethod::Keep, 0, &[20, 20, 20, 20])]);
    let path = saved(&bytes[..bytes.len() - 4]);
    assert_eq!(crate::frame_times(&path).unwrap(), vec![0.0]);
    assert_eq!(grays(&crate::still(&path, 500.0, 4, 1, true).unwrap().bgra), [10, 10, 10, 10]);
    let empty = saved(&bytes[..13 + 768]);
    assert!(crate::info(&empty).unwrap_err().contains("no frames"));
}

#[test]
fn other_files_are_not_gifs() {
    assert!(!super::is_gif(&saved(b"\x89PNG\r\n\x1a\n")));
    assert!(!super::is_gif(std::path::Path::new("/nonexistent/clip.gif")));
}

const TICKS: usize = 40;

fn ticking() -> PathBuf {
    let frames: Vec<Drawn> = (0..TICKS).map(|tick| drawn(4, DisposalMethod::Keep, (tick % 2) as u16, &[tick as u8 + 1])).collect();
    saved(&encoded(2, 1, &frames))
}

fn tick_of(bgra: &[u8]) -> usize {
    let shown = grays(bgra);
    let tick = usize::from(shown.iter().copied().filter(|&gray| gray != CLEAR).max().unwrap()) - 1;
    let expected: Vec<u8> = (0..2).map(|x| if tick == 0 && x == 1 { CLEAR } else if x == tick % 2 { tick as u8 + 1 } else { tick as u8 }).collect();
    assert_eq!(shown, expected, "frame {tick}");
    tick
}

fn next_frame(player: &mut dyn Player) -> usize {
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut shown = None;
    while !player.take_frame(&mut |frame| {
        assert_eq!((frame.width, frame.height, frame.stride), (2, 1, 8));
        shown = Some(tick_of(frame.bgra));
    }) {
        assert!(Instant::now() < deadline, "timed out waiting for a frame");
        std::thread::sleep(Duration::from_millis(1));
    }
    shown.unwrap()
}

#[test]
fn seeks_and_steps_land_on_the_frame_asked_for_in_either_direction() {
    let mut player = crate::open(&ticking()).unwrap();
    let status = player.status();
    assert_eq!(status.playback, Playback::Paused);
    assert_eq!(status.info.unwrap().duration_ms, 1600.0);
    player.set_frame_size(Some((2, 1)));
    for tick in [25, 3, 17, 39, 0, 16] {
        player.seek(tick as f64 * 40.0 + 1.0, Tolerance::Exact);
        assert!(player.status().seeking);
        assert_eq!(next_frame(player.as_mut()), tick);
        let status = player.status();
        assert!(!status.seeking);
        assert_eq!(status.time_ms, tick as f64 * 40.0 + 1.0);
    }
    player.step(1, (0.0, 1600.0));
    assert_eq!(next_frame(player.as_mut()), 17);
    player.step(-5, (0.0, 1600.0));
    assert_eq!(next_frame(player.as_mut()), 12);
    assert_eq!(player.status().time_ms, 480.0);
    player.step(-50, (400.0, 800.0));
    assert_eq!(next_frame(player.as_mut()), 10);
    player.step(50, (400.0, 800.0));
    assert_eq!(next_frame(player.as_mut()), 19);
}

#[test]
fn playing_shows_the_frames_in_order_at_their_times_and_ends() {
    let mut player = crate::open(&ticking()).unwrap();
    player.set_frame_size(Some((2, 1)));
    player.seek(0.0, Tolerance::Exact);
    assert_eq!(next_frame(player.as_mut()), 0);
    player.set_rate(4.0);
    player.set_playing(true);
    let started = Instant::now();
    let mut shown = vec![0];
    while player.status().playback == Playback::Playing {
        assert!(started.elapsed() < Duration::from_secs(10), "the clip never ended: {shown:?}");
        let before = player.status().time_ms;
        player.take_frame(&mut |frame| {
            let tick = tick_of(frame.bgra);
            assert!(tick as f64 * 40.0 <= before + 40.0, "frame {tick} was shown at {before} ms");
            shown.push(tick);
        });
        std::thread::sleep(Duration::from_millis(1));
    }
    assert!(shown.windows(2).all(|pair| pair[0] < pair[1]), "{shown:?}");
    assert!(shown.len() > TICKS / 4, "{shown:?}");
    let elapsed = started.elapsed().as_secs_f64() * 1000.0;
    assert!((400.0..1500.0).contains(&elapsed), "1600 ms at four times the speed took {elapsed} ms");
    assert_eq!(player.status().time_ms, 1600.0);
    player.seek(1590.0, Tolerance::Exact);
    assert_eq!(next_frame(player.as_mut()), TICKS - 1);
}

#[test]
fn a_frame_is_drawn_again_at_a_new_size() {
    let path = saved(&encoded(4, 1, &[drawn(10, DisposalMethod::Keep, 0, &[10, 30, 50, 70])]));
    let mut player = crate::open(&path).unwrap();
    let mut sizes = Vec::new();
    for size in [(4, 1), (2, 1), (4, 1)] {
        player.set_frame_size(Some(size));
        let deadline = Instant::now() + Duration::from_secs(10);
        while !player.take_frame(&mut |frame| sizes.push((frame.width, grays(frame.bgra)))) {
            assert!(Instant::now() < deadline, "timed out waiting for a frame");
            std::thread::sleep(Duration::from_millis(1));
        }
    }
    assert_eq!(sizes, [(4, vec![10, 30, 50, 70]), (2, vec![20, 60]), (4, vec![10, 30, 50, 70])]);
    player.set_frame_size(None);
    assert!(!player.take_frame(&mut |_| panic!("nothing is drawn off screen")));
}

#[test]
fn an_opaque_still_is_written_without_alpha() {
    let still = Still { width: 1, height: 1, bgra: vec![1, 2, 3, 255] };
    let mut png = Vec::new();
    still.write_png(&mut png).unwrap();
    let reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
    assert_eq!(reader.info().color_type, png::ColorType::Rgb);
}

#[derive(Default)]
struct Screen {
    shown: Vec<u8>,
}

impl Surfaces for Screen {
    fn draw_size(&self, _surface: u32) -> Option<(u32, u32)> {
        Some((1, 1))
    }

    fn write(&mut self, _surface: u32, _width: u32, _height: u32, bgra: &[u8], _stride: usize) {
        self.shown.push(bgra[0]);
    }

    fn delete(&mut self, _surface: u32) {}
}

fn tick_until(videos: &mut Videos, screen: &mut Screen, events: &mut Vec<Event>, what: &str, done: impl Fn(&Screen, &[Event]) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done(screen, events) {
        assert!(Instant::now() < deadline, "timed out waiting for {what}: shown {:?}, events {events:?}", screen.shown);
        videos.tick(screen, events);
        std::thread::sleep(Duration::from_millis(2));
    }
}

#[test]
fn a_last_frame_much_shorter_than_the_others_is_still_reached() {
    let path = saved(&encoded(1, 1, &[drawn(20, DisposalMethod::Keep, 0, &[10]), drawn(20, DisposalMethod::Keep, 0, &[20]), drawn(2, DisposalMethod::Keep, 0, &[30])]));
    let (mut videos, mut screen, mut events) = (Videos::default(), Screen::default(), Vec::new());
    videos.apply(&mut screen, &mut events, Command::Open { id: 1, path, surface: 7 });
    videos.apply(&mut screen, &mut events, Command::Seek { id: 1, ms: 420.0, exact: true });
    tick_until(&mut videos, &mut screen, &mut events, "the last frame", |screen, _| screen.shown.last() == Some(&30));
    videos.apply(&mut screen, &mut events, Command::Seek { id: 1, ms: 0.0, exact: true });
    tick_until(&mut videos, &mut screen, &mut events, "the first frame", |screen, _| screen.shown.last() == Some(&10));
    screen.shown.clear();
    events.clear();
    let started = Instant::now();
    videos.apply(&mut screen, &mut events, Command::Play { id: 1 });
    tick_until(&mut videos, &mut screen, &mut events, "the end", |_, events| events.contains(&Event::State { id: 1, playback: Playback::Ended }));
    let elapsed = started.elapsed().as_secs_f64() * 1000.0;
    assert!(elapsed >= 400.0, "the clip lasts 420 ms and ended after {elapsed} ms");
    tick_until(&mut videos, &mut screen, &mut events, "the last frame to stay", |screen, _| screen.shown.last() == Some(&30));
    assert!(screen.shown.starts_with(&[20]), "{:?}", screen.shown);
}
