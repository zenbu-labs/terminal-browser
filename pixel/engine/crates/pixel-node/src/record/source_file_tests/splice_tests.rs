use super::*;

const SPLICE_FPS: u64 = 30;

struct Clip<'a> {
    name: &'a str,
    size: &'a str,
    filter: &'a str,
    video: &'a [&'a str],
    audio: &'a [&'a str],
}

const PLAIN: Clip<'static> = Clip { name: "plain.mp4", size: "320x240", filter: "null", video: &["-g", "30", "-bf", "3"], audio: &["-c:a", "aac"] };

fn moving_clip(dir: &Scratch, clip: &Clip<'_>) -> Option<PathBuf> {
    let path = dir.path(clip.name);
    let picture = format!("testsrc2=s={}:r={SPLICE_FPS}:d=4", clip.size);
    let filter = format!("gblur=sigma=3,drawbox=w=160:h=80:color=gray:t=fill,{}", clip.filter);
    let mut args = vec!["-f", "lavfi", "-i", &picture, "-f", "lavfi", "-i", "sine=d=4", "-vf", &filter, "-pix_fmt", "yuv420p", "-c:v"];
    if clip.video.first() == Some(&"-g") {
        args.extend(["libx264", "-preset", "veryfast", "-crf", "12", "-sc_threshold", "0"]);
    }
    args.extend(clip.video);
    args.extend(clip.audio);
    args.push(path.to_str().unwrap());
    ffmpeg(&args).then_some(path)
}

fn frame_ms(frame: u64) -> u64 {
    frame * 1000 / SPLICE_FPS
}

fn draw_on(dir: &Scratch, clip: &Path, frames: &[u64], region: Value) -> PathBuf {
    let length = pixel_video::info(clip).unwrap().duration_ms.round() as u64;
    draw_for(dir, clip, frames, region, length)
}

fn draw_for(dir: &Scratch, clip: &Path, frames: &[u64], region: Value, duration_ms: u64) -> PathBuf {
    let out = dir.path("edited.mp4");
    let markup: Vec<Value> = frames
        .iter()
        .map(|&frame| json!({ "atMs": frame_ms(frame), "untilMs": frame_ms(frame + 1), "objects": [pen("#ff0000", 24.0, (40.0, 40.0), (120.0, 40.0))] }))
        .collect();
    let job = json!({
        "sourceFile": clip, "fontFile": font_file(), "videoOut": out, "cropsDir": dir.path("crops"), "durationMs": duration_ms,
        "markup": markup, "crops": [], "region": region, "stage": "video",
    });
    run(&job.to_string(), &|_| {}).unwrap();
    out
}

fn every_frame(path: &Path) -> Vec<(f64, pixel_video::Still)> {
    pixel_video::frames(path, 0.0).unwrap().map(|frame| frame.unwrap_or_else(|e| panic!("{}: {e}", path.display()))).collect()
}

fn mean_difference(a: &pixel_video::Still, b: &pixel_video::Still) -> f64 {
    let total: u64 = a.bgra.iter().zip(&b.bgra).map(|(a, b)| u64::from(a.abs_diff(*b))).sum();
    total as f64 / a.bgra.len() as f64
}

fn is_marked(still: &pixel_video::Still) -> bool {
    let at = (40 * still.width as usize + 80) * 4;
    let [blue, green, red] = [0, 1, 2].map(|channel| i32::from(still.bgra[at + channel]));
    red > blue + 70 && red > green + 70
}

fn starts_with_source(source: &Path, out: &Path) -> bool {
    let (source, out) = (fs::read(source).unwrap(), fs::read(out).unwrap());
    out.len() > source.len() && source.iter().zip(&out).filter(|(a, b)| a != b).count() <= 4
}

fn only_redraws(source: &Path, out: &Path, drawn: &[u64], redone: std::ops::Range<usize>) {
    let name = source.file_name().unwrap().to_string_lossy().into_owned();
    assert!(starts_with_source(source, out), "{name}: the source's own bytes are kept");
    let (before, after) = (every_frame(source), every_frame(out));
    let times = |frames: &[(f64, pixel_video::Still)]| frames.iter().map(|(ms, _)| ms.round() as u64).collect::<Vec<_>>();
    assert_eq!(times(&before), times(&after), "{name}: the frames keep their times");
    assert_eq!(pixel_video::frame_times(source).unwrap(), pixel_video::frame_times(out).unwrap(), "{name}: the index keeps its times");
    let mut worst: f64 = 0.0;
    for (at, ((_, old), (_, new))) in before.iter().zip(&after).enumerate() {
        assert!(is_marked(new) == drawn.contains(&(at as u64)) || is_marked(new) && is_marked(old), "{name}: the drawing on frame {at}");
        if !redone.contains(&at) {
            assert!(old.bgra == new.bgra, "{name}: frame {at} is untouched");
        } else if !drawn.contains(&(at as u64)) {
            worst = worst.max(mean_difference(old, new));
        }
    }
    eprintln!("{name}: redone frames differ by at most {worst:.2}");
    assert!(worst < 3.5, "{name}: the redone frames look like the source ({worst:.2})");
}

#[test]
fn a_drawing_only_redoes_the_frames_between_its_keyframes() {
    let dir = Scratch::new("splice");
    let Some(clip) = moving_clip(&dir, &PLAIN) else { return };
    let out = draw_on(&dir, &clip, &[45], Value::Null);
    only_redraws(&clip, &out, &[45], 30..60);
    let audio = |path: &Path| Command::new("ffmpeg").args(["-v", "error", "-i", path.to_str().unwrap(), "-map", "0:a", "-c", "copy", "-f", "md5", "-"]).output().unwrap().stdout;
    assert!(!audio(&clip).is_empty());
    assert_eq!(audio(&clip), audio(&out), "the sound is copied");
}

#[test]
fn drawings_on_the_first_and_last_frames_are_spliced() {
    let dir = Scratch::new("splice-ends");
    let Some(clip) = moving_clip(&dir, &PLAIN) else { return };
    let out = draw_on(&dir, &clip, &[0, 119], Value::Null);
    let (before, after) = (every_frame(&clip), every_frame(&out));
    assert_eq!(before.len(), after.len());
    assert!((30..90).all(|at| before[at].1.bgra == after[at].1.bgra), "the groups between the drawings are untouched");
    let marked: Vec<usize> = (0..after.len()).filter(|&at| is_marked(&after[at].1)).collect();
    assert_eq!(marked, [0, 119]);
}

#[test]
fn redone_frames_keep_the_colors_of_the_source() {
    let bt709 = "scale=out_color_matrix=bt709:out_range=tv,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";
    let bt601 = "scale=out_color_matrix=bt601:out_range=tv,setparams=colorspace=smpte170m:color_primaries=smpte170m:color_trc=smpte170m:range=tv";
    let full = "scale=out_color_matrix=bt709:out_range=pc,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=pc";
    for (name, size, filter) in [
        ("untagged-small.mp4", "320x240", "null"),
        ("untagged-large.mp4", "1280x720", "null"),
        ("bt709.mp4", "320x240", bt709),
        ("bt601.mp4", "1280x720", bt601),
        ("full-range.mp4", "320x240", full),
    ] {
        let dir = Scratch::new(&format!("splice-{name}"));
        let Some(clip) = moving_clip(&dir, &Clip { name, size, filter, ..PLAIN }) else { return };
        let out = draw_on(&dir, &clip, &[45], Value::Null);
        only_redraws(&clip, &out, &[45], 30..60);
    }
}

#[test]
fn clips_with_other_layouts_are_spliced() {
    for (name, video, audio, redone) in [
        ("open-groups.mp4", &["-g", "30", "-bf", "3", "-x264opts", "open-gop=1"][..], &["-c:a", "aac"][..], None),
        ("no-reordering.mp4", &["-g", "12", "-bf", "0"], &["-c:a", "aac"], Some(36..48)),
        ("index-first.mp4", &["-g", "30", "-bf", "2", "-movflags", "+faststart"], &["-c:a", "aac"], Some(30..60)),
        ("quicktime.mov", &["-g", "30", "-bf", "2"], &["-c:a", "pcm_s16le"], Some(30..60)),
        ("one-keyframe.mp4", &["-g", "1000", "-bf", "2"], &["-c:a", "aac"], Some(0..120)),
    ] {
        let dir = Scratch::new(&format!("splice-{name}"));
        let Some(clip) = moving_clip(&dir, &Clip { name, video, audio, ..PLAIN }) else { return };
        let out = draw_on(&dir, &clip, &[45], Value::Null);
        only_redraws(&clip, &out, &[45], redone.unwrap_or(0..120));
    }
}

#[test]
fn a_clip_cut_without_encoding_keeps_its_hidden_frames() {
    let dir = Scratch::new("splice-cut");
    let Some(clip) = moving_clip(&dir, &PLAIN) else { return };
    let cut = dir.path("cut.mp4");
    if !ffmpeg(&["-ss", "1.4", "-i", clip.to_str().unwrap(), "-c", "copy", cut.to_str().unwrap()]) {
        return;
    }
    let shown = every_frame(&cut).len() as u64;
    let out = draw_on(&dir, &cut, &[shown - 20], Value::Null);
    let after = every_frame(&out);
    assert!(starts_with_source(&cut, &out));
    assert_eq!(after.len() as u64, shown);
    let marked: Vec<usize> = (0..after.len()).filter(|&at| is_marked(&after[at].1)).collect();
    assert_eq!(marked, [shown as usize - 20]);
}

#[test]
fn videos_that_cannot_be_spliced_are_encoded_whole() {
    let dir = Scratch::new("splice-whole");
    let Some(clip) = moving_clip(&dir, &PLAIN) else { return };
    let fragmented = dir.path("fragmented.mp4");
    if !ffmpeg(&["-i", clip.to_str().unwrap(), "-c:v", "libx264", "-bf", "0", "-an", "-movflags", "frag_keyframe+empty_moov", fragmented.to_str().unwrap()])
    {
        return;
    }
    let region = json!({ "x": 0.0, "y": 0.0, "width": 200.0, "height": 160.0 });
    for (source, region, size) in [(&clip, region, (200, 160)), (&fragmented, Value::Null, (320, 240))] {
        let out = draw_on(&dir, source, &[45], region);
        assert!(!starts_with_source(source, &out), "{}", source.display());
        let after = every_frame(&out);
        assert_eq!((after[45].1.width, after[45].1.height), size);
        assert!(is_marked(&after[45].1) && !is_marked(&after[44].1), "{}", source.display());
    }
}

fn turned(dir: &Scratch, clip: &Path, degrees: &str) -> Option<PathBuf> {
    let name = clip.file_name().unwrap().to_str().unwrap();
    let out = dir.path(&format!("turned-{degrees}-{name}"));
    ffmpeg(&["-display_rotation", degrees, "-i", clip.to_str().unwrap(), "-c", "copy", out.to_str().unwrap()]).then_some(out)
}

#[test]
fn a_drawing_on_a_turned_video_is_upright() {
    let dir = Scratch::new("splice-turned");
    let Some(clip) = moving_clip(&dir, &PLAIN) else { return };
    for degrees in ["90", "180", "270"] {
        let Some(turned) = turned(&dir, &clip, degrees) else { return };
        only_redraws(&turned, &draw_on(&dir, &turned, &[45], Value::Null), &[45], 30..60);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn hevc_videos_are_spliced() {
    let hlg = "format=p010le,setparams=colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67:range=tv";
    let bt709 = "scale=out_color_matrix=bt709:out_range=tv,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";
    let apple = ["hevc_videotoolbox", "-b:v", "6M", "-g", "30", "-tag:v", "hvc1"];
    let apple_hdr = ["hevc_videotoolbox", "-b:v", "6M", "-g", "30", "-tag:v", "hvc1", "-profile:v", "main10", "-pix_fmt", "p010le"];
    let open = ["libx265", "-crf", "12", "-tag:v", "hvc1", "-x265-params", "keyint=30:min-keyint=30:scenecut=0:open-gop=1:bframes=3:log-level=error"];
    let closed = ["libx265", "-crf", "12", "-tag:v", "hvc1", "-x265-params", "keyint=30:min-keyint=30:scenecut=0:open-gop=0:bframes=3:log-level=error"];
    for (name, size, filter, video) in [
        ("hevc-apple.mov", "1280x720", bt709, &apple[..]),
        ("hevc-untagged.mp4", "320x240", "null", &closed[..]),
        ("hevc-open-groups.mp4", "1280x720", bt709, &open[..]),
        ("hevc-hdr.mov", "1280x720", hlg, &apple_hdr[..]),
    ] {
        let dir = Scratch::new(&format!("splice-{name}"));
        let Some(clip) = moving_clip(&dir, &Clip { name, size, filter, video, ..PLAIN }) else { return };
        fs::write(dir.path("edited.frames.mov"), "kept").unwrap();
        for source in [Some(clip.clone()), turned(&dir, &clip, "90")].into_iter().flatten() {
            let out = draw_on(&dir, &source, &[45], Value::Null);
            only_redraws(&source, &out, &[45], if name == "hevc-open-groups.mp4" { 27..60 } else { 30..60 });
            assert_eq!(fs::read(dir.path("edited.frames.mov")).unwrap(), b"kept", "{name}: other files are left alone");
            assert!(!fs::read_dir(&dir.0).unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().starts_with(".encoding")));
        }
    }
}

#[test]
fn a_length_that_differs_from_the_video_is_encoded_whole() {
    let dir = Scratch::new("splice-length");
    let Some(clip) = moving_clip(&dir, &PLAIN) else { return };
    for (length, expected) in [(2000, 2000.0), (6000, 6000.0)] {
        let out = draw_for(&dir, &clip, &[45], Value::Null, length);
        let lasts = pixel_video::info(&out).unwrap().duration_ms;
        assert!((lasts - expected).abs() < 40.0, "asked for {length} ms, got {lasts}");
    }
}

#[test]
fn a_saved_video_gets_the_permissions_of_a_new_file() {
    use std::os::unix::fs::PermissionsExt;
    let dir = Scratch::new("splice-permissions");
    let Some(clip) = moving_clip(&dir, &PLAIN) else { return };
    fs::set_permissions(&clip, fs::Permissions::from_mode(0o444)).unwrap();
    let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    let out = draw_on(&dir, &clip, &[45], Value::Null);
    assert!(starts_with_source(&clip, &out));
    fs::write(dir.path("new"), "").unwrap();
    assert_eq!(mode(&out), mode(&dir.path("new")));
}

#[test]
fn a_video_without_an_edit_list_is_spliced() {
    let dir = Scratch::new("splice-no-edit-list");
    let clip = Clip { name: "no-edit-list.mp4", audio: &["-c:a", "aac", "-af", "atrim=end=3"], ..PLAIN };
    let Some(clip) = moving_clip(&dir, &clip) else { return };
    without_edit_lists(&clip);
    let before = every_frame(&clip);
    let end = (before.last().unwrap().0 + 1000.0 / SPLICE_FPS as f64).round() as u64;
    let out = draw_for(&dir, &clip, &[45], Value::Null, end);
    assert!(starts_with_source(&clip, &out));
    let after = every_frame(&out);
    assert_eq!(before.iter().map(|frame| frame.0).collect::<Vec<_>>(), after.iter().map(|frame| frame.0).collect::<Vec<_>>());
    let marked: Vec<u64> = after.iter().filter(|(_, still)| is_marked(still)).map(|(ms, _)| ms.round() as u64).collect();
    assert_eq!(marked, [frame_ms(45)]);
}

fn without_edit_lists(clip: &Path) {
    let mut bytes = fs::read(clip).unwrap();
    let lists: Vec<usize> = (0..bytes.len() - 4).filter(|&at| &bytes[at..at + 4] == b"edts").collect();
    assert!(!lists.is_empty());
    lists.into_iter().for_each(|at| bytes[at..at + 4].copy_from_slice(b"free"));
    fs::write(clip, bytes).unwrap();
}

#[cfg(target_os = "linux")]
#[test]
fn a_drawing_on_an_uneven_last_frame_keeps_the_length() {
    let dir = Scratch::new("splice-uneven-end");
    let Some(even) = moving_clip(&dir, &PLAIN) else { return };
    let clip = dir.path("uneven.mp4");
    let last_decoded_holds_longer = "setts=pts=PTS:dts=DTS:duration=if(eq(N\\,119)\\,3*DURATION\\,DURATION)";
    if !ffmpeg(&["-i", even.to_str().unwrap(), "-map", "0:v", "-c", "copy", "-bsf:v", last_decoded_holds_longer, clip.to_str().unwrap()]) {
        return;
    }
    without_edit_lists(&clip);
    let before = every_frame(&clip);
    let last = before.last().unwrap().0;
    let out = dir.path("edited.mp4");
    let length = pixel_video::info(&clip).unwrap().duration_ms;
    let job = json!({
        "sourceFile": clip, "fontFile": font_file(), "videoOut": out, "cropsDir": dir.path("crops"), "durationMs": length.round() as u64, "crops": [], "stage": "video",
        "markup": [{ "atMs": last.floor() as u64, "untilMs": last.floor() as u64 + 1, "objects": [pen("#ff0000", 24.0, (40.0, 40.0), (120.0, 40.0))] }],
    });
    run(&job.to_string(), &|_| {}).unwrap();
    assert!(starts_with_source(&clip, &out));
    let after = every_frame(&out);
    assert!(is_marked(&after.last().unwrap().1));
    assert_eq!(before.iter().map(|frame| frame.0).collect::<Vec<_>>(), after.iter().map(|frame| frame.0).collect::<Vec<_>>());
    assert_eq!(pixel_video::info(&out).unwrap().duration_ms, length);
}
