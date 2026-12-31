use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageStatus {
    Pending,
    Ready,
    Failed,
}

type ScaledKey = (u32, u32, [u32; 4]);

#[derive(Clone)]
struct Scaled {
    pixels: Arc<tiny_skia::Pixmap>,
    drawn_in_frame: u64,
}

struct Decoding {
    queued: Instant,
    seq: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileVersion {
    modified: Option<std::time::SystemTime>,
    len: u64,
    inode: u64,
}

fn file_version(src: &str) -> Option<FileVersion> {
    let meta = std::fs::metadata(src).ok()?;
    if !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    let inode = std::os::unix::fs::MetadataExt::ino(&meta);
    #[cfg(not(unix))]
    let inode = 0;
    Some(FileVersion { modified: meta.modified().ok(), len: meta.len(), inode })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OnDisk {
    Unseen,
    BeingWritten,
    Seen(FileVersion),
}

struct Entry {
    dims: Option<(u32, u32)>,
    status: ImageStatus,
    pixels: Option<Arc<tiny_skia::Pixmap>>,
    decoding: Option<Decoding>,
    scaled: HashMap<ScaledKey, Scaled>,
    revision: u64,
    drawn_in_frame: u64,
    on_disk: OnDisk,
}

impl Entry {
    fn new(dims: Option<(u32, u32)>) -> Self {
        Entry {
            dims,
            status: ImageStatus::Pending,
            pixels: None,
            decoding: None,
            scaled: HashMap::new(),
            drawn_in_frame: 0,
            revision: 0,
            on_disk: OnDisk::Unseen,
        }
    }
}

type WakerFn = Box<dyn Fn() + Send>;

enum Job {
    Decode {
        src: String,
        fit: Option<(u32, u32)>,
        queued: Instant,
        seq: u64,
        tried: u32,
        started: Option<Instant>,
    },
    Clipboard {
        queued: Instant,
        seq: u64,
        clipboard: Option<Arc<dyn crate::backend::SystemClipboard>>,
    },
    Bytes {
        data: Vec<u8>,
        ext: &'static str,
        source: crate::clipboard_image::PasteSource,
        queued: Instant,
        seq: u64,
    },
}

struct DecodeResult {
    src: String,
    pixmap: Option<tiny_skia::Pixmap>,
    full: Option<(u32, u32)>,
    queued: Instant,
    started: Instant,
    finished: Instant,
    attempts: u32,
    seq: u64,
}

enum Done {
    Pixels(DecodeResult),
    Clipboard {
        seq: u64,
        queued: Instant,
        pasted: Option<crate::clipboard_image::PastedImage>,
        has_pixels: bool,
    },
    Encoded {
        src: String,
        seq: u64,
        started: Instant,
        finished: Instant,
    },
}

struct Cache {
    entries: HashMap<String, Entry>,
    frame: u64,
    bytes: usize,
    next_seq: u64,
    revisions: u64,
    jobs: Option<Sender<Job>>,
    results: Option<Receiver<Done>>,
    waker: Arc<Mutex<Option<WakerFn>>>,
}

const BUDGET_BYTES: usize = 256 * 1024 * 1024;

thread_local! {
    static CACHE: RefCell<Cache> = RefCell::new(Cache {
        entries: HashMap::new(),
        frame: 1,
        bytes: 0,
        next_seq: 0,
        revisions: 0,
        jobs: None,
        results: None,
        waker: Arc::new(Mutex::new(None)),
    });
}

fn basename(src: &str) -> &str {
    src.rsplit('/').next().unwrap_or(src)
}

fn premultiply(img: &image::RgbaImage) -> Option<tiny_skia::Pixmap> {
    let (w, h) = img.dimensions();
    let mut pixmap = tiny_skia::Pixmap::new(w, h)?;
    for (dst, src) in pixmap.pixels_mut().iter_mut().zip(img.pixels()) {
        let [r, g, b, a] = src.0;
        *dst = tiny_skia::ColorU8::from_rgba(r, g, b, a).premultiply();
    }
    Some(pixmap)
}

pub struct DecodedFrame {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub full: (u32, u32),
}

pub trait Decoder: Send + Sync {
    fn dims(&self, src: &str) -> Option<(u32, u32)>;
    fn decode(&self, src: &str, fit: Option<(u32, u32)>) -> Option<DecodedFrame>;
}

static DECODERS: std::sync::RwLock<Vec<Arc<dyn Decoder>>> = std::sync::RwLock::new(Vec::new());

pub fn register_decoder(decoder: Arc<dyn Decoder>) {
    DECODERS.write().unwrap().push(decoder);
}

fn registered<R>(read: impl Fn(&dyn Decoder) -> Option<R>) -> Option<R> {
    DECODERS.read().unwrap().iter().find_map(|decoder| read(decoder.as_ref()))
}

fn decode(src: &str, fit: Option<(u32, u32)>) -> Option<(tiny_skia::Pixmap, (u32, u32))> {
    if let Some(frame) = registered(|decoder| decoder.decode(src, fit)) {
        let rgba = image::RgbaImage::from_raw(frame.width, frame.height, frame.rgba)?;
        return Some((premultiply(&rgba)?, frame.full));
    }
    let img = image::ImageReader::open(src)
        .ok()?
        .with_guessed_format()
        .ok()?
        .decode()
        .ok()?;
    let full = (img.width(), img.height());
    let img = match fit.and_then(|fit| cover_size(full, fit)) {
        Some((w, h)) => img.resize_exact(w, h, image::imageops::FilterType::Triangle),
        None => img,
    };
    Some((premultiply(&img.into_rgba8())?, full))
}

pub fn cover_size(full: (u32, u32), fit: (u32, u32)) -> Option<(u32, u32)> {
    if full.0 == 0 || full.1 == 0 || fit.0 == 0 || fit.1 == 0 {
        return None;
    }
    let scale = (fit.0 as f64 / full.0 as f64).max(fit.1 as f64 / full.1 as f64);
    if scale >= 1.0 {
        return None;
    }
    let w = ((full.0 as f64 * scale).ceil() as u32).clamp(1, full.0);
    let h = ((full.1 as f64 * scale).ceil() as u32).clamp(1, full.1);
    Some((w, h))
}

fn sniff_dims(src: &str) -> Option<(u32, u32)> {
    if let Some(dims) = registered(|decoder| decoder.dims(src)) {
        return Some(dims);
    }
    image::ImageReader::open(src)
        .ok()?
        .with_guessed_format()
        .ok()?
        .into_dimensions()
        .ok()
}

const RETRY_DELAYS: [Duration; 3] = if cfg!(test) {
    [
        Duration::from_millis(1),
        Duration::from_millis(3),
        Duration::from_millis(9),
    ]
} else {
    [
        Duration::from_millis(100),
        Duration::from_millis(300),
        Duration::from_millis(900),
    ]
};

struct Retry {
    due: Instant,
    job: Job,
}

fn next_job(jobs: &Receiver<Job>, waiting: &mut Vec<Retry>) -> Option<Job> {
    loop {
        let Some((index, due)) = waiting
            .iter()
            .enumerate()
            .min_by_key(|(_, retry)| retry.due)
            .map(|(index, retry)| (index, retry.due))
        else {
            return jobs.recv().ok();
        };
        let now = Instant::now();
        if due <= now {
            return Some(waiting.swap_remove(index).job);
        }
        match jobs.recv_timeout(due - now) {
            Ok(job) => return Some(job),
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => return None,
        }
    }
}

fn decode_worker(jobs: Receiver<Job>, results: Sender<Done>, waker: Arc<Mutex<Option<WakerFn>>>) {
    let wake = |waker: &Arc<Mutex<Option<WakerFn>>>| {
        if let Some(wake) = waker.lock().unwrap().as_ref() {
            wake();
        }
    };
    let send = |done: Done| results.send(done).is_ok();
    let mut waiting = Vec::new();
    while let Some(job) = next_job(&jobs, &mut waiting) {
        match job {
            Job::Decode { src, fit, queued, seq, tried, started } => {
                let started = started.unwrap_or_else(Instant::now);
                let decoded = decode(&src, fit);
                let attempts = tried + 1;
                if decoded.is_none()
                    && let Some(delay) = RETRY_DELAYS.get(tried as usize)
                {
                    waiting.push(Retry {
                        due: Instant::now() + *delay,
                        job: Job::Decode { src, fit, queued, seq, tried: attempts, started: Some(started) },
                    });
                    continue;
                }
                let full = decoded.as_ref().map(|(_, full)| *full);
                let sent = send(Done::Pixels(DecodeResult {
                    src,
                    pixmap: decoded.map(|(pixmap, _)| pixmap),
                    full,
                    queued,
                    started,
                    finished: Instant::now(),
                    attempts,
                    seq,
                }));
                if !sent {
                    return;
                }
                wake(&waker);
            }
            Job::Clipboard { queued, seq, clipboard } => {
                use crate::clipboard_image::WorkerPaste;
                let started = Instant::now();
                let read = clipboard.and_then(|clipboard| crate::clipboard_image::read_for_worker(clipboard.as_ref()));
                let pasted = match &read {
                    Some(WorkerPaste::File(pasted)) => Some(pasted.clone()),
                    Some(WorkerPaste::Bitmap { pasted, .. }) => Some(pasted.clone()),
                    None => None,
                };
                let clipboard = Done::Clipboard {
                    seq,
                    queued,
                    pasted,
                    has_pixels: matches!(&read, Some(WorkerPaste::Bitmap { .. })),
                };
                if !send(clipboard) {
                    return;
                }
                if let Some(WorkerPaste::Bitmap { pasted, rgba }) = read {
                    let pixmap = premultiply(&rgba);
                    let sent = send(Done::Pixels(DecodeResult {
                        src: pasted.path.clone(),
                        full: Some(rgba.dimensions()),
                        pixmap,
                        queued,
                        started,
                        finished: Instant::now(),
                        attempts: 1,
                        seq,
                    }));
                    if !sent {
                        return;
                    }
                    wake(&waker);
                    let enc_started = Instant::now();
                    let _ = rgba.save(&pasted.path);
                    let sent = send(Done::Encoded {
                        src: pasted.path,
                        seq,
                        started: enc_started,
                        finished: Instant::now(),
                    });
                    if !sent {
                        return;
                    }
                }
                wake(&waker);
            }
            Job::Bytes {
                data,
                ext,
                source,
                queued,
                seq,
            } => {
                let started = Instant::now();
                let rgba = image::load_from_memory(&data).ok().map(|i| i.into_rgba8());
                let enc_started = Instant::now();
                let pasted = rgba.as_ref().map(|rgba| {
                    let (width, height) = rgba.dimensions();
                    // todo: review me harder
                    let keep_original = matches!(ext, "png" | "jpg");
                    let path =
                        crate::clipboard_image::temp_path(if keep_original { ext } else { "png" });
                    if keep_original {
                        let _ = std::fs::write(&path, &data);
                    } else {
                        let _ = rgba.save(&path);
                    }
                    crate::clipboard_image::PastedImage {
                        path: path.to_string_lossy().into_owned(),
                        width,
                        height,
                        source,
                    }
                });
                let enc_finished = Instant::now();
                let clipboard = Done::Clipboard {
                    seq,
                    queued,
                    pasted: pasted.clone(),
                    has_pixels: pasted.is_some(),
                };
                if !send(clipboard) {
                    return;
                }
                if let (Some(rgba), Some(pasted)) = (rgba, pasted) {
                    let pixmap = premultiply(&rgba);
                    let sent = send(Done::Pixels(DecodeResult {
                        src: pasted.path.clone(),
                        full: Some(rgba.dimensions()),
                        pixmap,
                        queued,
                        started,
                        finished: Instant::now(),
                        attempts: 1,
                        seq,
                    }));
                    if !sent {
                        return;
                    }
                    wake(&waker);
                    let sent = send(Done::Encoded {
                        src: pasted.path,
                        seq,
                        started: enc_started,
                        finished: enc_finished,
                    });
                    if !sent {
                        return;
                    }
                }
                wake(&waker);
            }
        }
    }
}

fn jobs_sender(cache: &mut Cache) -> &Sender<Job> {
    if cache.jobs.is_none() {
        let (jobs_tx, jobs_rx) = channel();
        let (results_tx, results_rx) = channel();
        let waker = cache.waker.clone();
        std::thread::Builder::new()
            .name("pixel-image-decode".into())
            .spawn(move || decode_worker(jobs_rx, results_tx, waker))
            .expect("spawn image decode worker");
        cache.jobs = Some(jobs_tx);
        cache.results = Some(results_rx);
    }
    cache.jobs.as_ref().expect("jobs sender just created")
}

fn insert_fresh(cache: &mut Cache, src: &str, on_disk: Option<FileVersion>, revision: u64) {
    let dims = crate::profiler::span_labeled(
        "image.sniff",
        || basename(src).to_string(),
        || sniff_dims(src),
    );
    let entry = Entry {
        on_disk: on_disk.map_or(OnDisk::Unseen, OnDisk::Seen),
        revision,
        ..Entry::new(dims)
    };
    cache.entries.insert(src.to_string(), entry);
    if dims.is_none() {
        request_pixels(cache, src, None);
    }
}

pub fn refresh(src: &str) -> Option<bool> {
    CACHE.with_borrow_mut(|cache| {
        let OnDisk::Seen(seen) = cache.entries.get(src)?.on_disk else {
            return None;
        };
        let version = file_version(src)?;
        if version == seen {
            return Some(false);
        }
        let old = cache.entries.remove(src).expect("looked up above");
        cache.bytes -= entry_bytes(&old);
        cache.revisions += 1;
        let revision = cache.revisions;
        insert_fresh(cache, src, Some(version), revision);
        Some(true)
    })
}

fn known(cache: &mut Cache, src: &str, equal_to: &[String]) {
    if cache.entries.contains_key(src) {
        return;
    }
    let alias = equal_to
        .iter()
        .filter_map(|alias| cache.entries.get(alias.as_str()))
        .find(|entry| entry.status == ImageStatus::Ready);
    if let Some(alias) = alias {
        let seeded = Entry {
            pixels: alias.pixels.clone(),
            scaled: alias.scaled.clone(),
            status: ImageStatus::Ready,
            on_disk: file_version(src).map_or(OnDisk::Unseen, OnDisk::Seen),
            ..Entry::new(alias.dims)
        };
        cache.bytes += entry_bytes(&seeded);
        cache.entries.insert(src.to_string(), seeded);
        evict_over_budget(cache);
        return;
    }
    insert_fresh(cache, src, file_version(src), 0);
}

fn request_pixels(cache: &mut Cache, src: &str, fit: Option<(u32, u32)>) {
    let Some(entry) = cache.entries.get(src) else {
        return;
    };
    if entry.decoding.is_some() || entry.status == ImageStatus::Failed {
        return;
    }
    let queued = Instant::now();
    cache.next_seq += 1;
    let seq = cache.next_seq;
    let _ = jobs_sender(cache).send(Job::Decode {
        src: src.to_string(),
        fit,
        queued,
        seq,
        tried: 0,
        started: None,
    });
    if let Some(entry) = cache.entries.get_mut(src) {
        entry.decoding = Some(Decoding { queued, seq });
    }
}

fn too_small(entry: &Entry, w: u32, h: u32) -> bool {
    let Some(pixels) = &entry.pixels else {
        return true;
    };
    let full = entry.dims.unwrap_or((pixels.width(), pixels.height()));
    let wanted = cover_size(full, (w, h)).unwrap_or(full);
    pixels.width() + 1 < wanted.0 || pixels.height() + 1 < wanted.1
}

pub(crate) fn queue_clipboard_read(clipboard: Option<Arc<dyn crate::backend::SystemClipboard>>) -> u64 {
    CACHE.with_borrow_mut(|cache| {
        cache.next_seq += 1;
        let seq = cache.next_seq;
        let _ = jobs_sender(cache).send(Job::Clipboard {
            queued: Instant::now(),
            seq,
            clipboard,
        });
        seq
    })
}

pub(crate) fn queue_pasted_bytes(
    data: Vec<u8>,
    ext: &'static str,
    source: crate::clipboard_image::PasteSource,
) -> u64 {
    CACHE.with_borrow_mut(|cache| {
        cache.next_seq += 1;
        let seq = cache.next_seq;
        let _ = jobs_sender(cache).send(Job::Bytes {
            data,
            ext,
            source,
            queued: Instant::now(),
            seq,
        });
        seq
    })
}

fn entry_bytes(entry: &Entry) -> usize {
    let pixels = entry.pixels.as_ref().map_or(0, |p| p.data().len());
    pixels + entry.scaled.values().map(|s| s.pixels.data().len()).sum::<usize>()
}

fn drop_old_copies(entry: &mut Entry, frame: u64) -> usize {
    let old = entry_bytes(entry);
    entry.scaled.retain(|_, copy| copy.drawn_in_frame + 1 >= frame);
    old - entry_bytes(entry)
}

fn evict_over_budget(cache: &mut Cache) {
    if cache.bytes > BUDGET_BYTES {
        let frame = cache.frame;
        cache.bytes -= cache.entries.values_mut().map(|entry| drop_old_copies(entry, frame)).sum::<usize>();
    }
    while cache.bytes > BUDGET_BYTES {
        let frame = cache.frame;
        let Some(key) = cache
            .entries
            .iter()
            .filter(|(_, e)| e.drawn_in_frame != frame && entry_bytes(e) > 0)
            .min_by_key(|(_, e)| e.drawn_in_frame)
            .map(|(k, _)| k.clone())
        else {
            return;
        };
        if let Some(entry) = cache.entries.get_mut(&key) {
            cache.bytes -= entry_bytes(entry);
            entry.pixels = None;
            entry.scaled.clear();
            cache.revisions += 1;
            entry.revision = cache.revisions;
        }
    }
}

pub fn begin_frame<'a>(on_screen: impl IntoIterator<Item = &'a str>) {
    CACHE.with_borrow_mut(|cache| {
        cache.frame += 1;
        for src in on_screen {
            if let Some(entry) = cache.entries.get_mut(src) {
                entry.drawn_in_frame = cache.frame;
            }
        }
        evict_over_budget(cache);
    });
}

pub fn status(src: &str, equal_to: &[String]) -> ImageStatus {
    CACHE.with_borrow_mut(|cache| {
        known(cache, src, equal_to);
        cache.entries[src].status
    })
}

pub fn revision(src: &str, equal_to: &[String]) -> u64 {
    CACHE.with_borrow_mut(|cache| {
        known(cache, src, equal_to);
        cache.entries[src].revision
    })
}

pub fn drawn_status(src: &str, equal_to: &[String], w: u32, h: u32) -> ImageStatus {
    CACHE.with_borrow_mut(|cache| {
        known(cache, src, equal_to);
        let frame = cache.frame;
        let entry = cache.entries.get_mut(src).expect("known inserts the entry");
        entry.drawn_in_frame = frame;
        if entry.status == ImageStatus::Failed {
            return ImageStatus::Failed;
        }
        let ready = entry.pixels.is_some();
        if w > 0 && h > 0 && too_small(entry, w, h) {
            request_pixels(cache, src, Some((w, h)));
        }
        if ready { ImageStatus::Ready } else { ImageStatus::Pending }
    })
}

pub(crate) fn image_size(src: &str, equal_to: &[String]) -> Option<(u32, u32)> {
    CACHE.with_borrow_mut(|cache| {
        known(cache, src, equal_to);
        cache.entries[src].dims
    })
}

pub fn with_image<R>(src: &str, equal_to: &[String], f: impl FnOnce(tiny_skia::PixmapRef<'_>) -> R) -> Option<R> {
    CACHE.with_borrow_mut(|cache| {
        known(cache, src, equal_to);
        cache.entries[src].pixels.as_ref().map(|pixmap| f((**pixmap).as_ref()))
    })
}

fn make_scaled(
    full: tiny_skia::PixmapRef<'_>,
    w: u32,
    h: u32,
    radius: [f32; 4],
) -> Option<tiny_skia::Pixmap> {
    let mut out = tiny_skia::Pixmap::new(w, h)?;
    let path = crate::shape::rounded_rect_path(0.0, 0.0, w as f32, h as f32, radius)?;
    let to_rect = tiny_skia::Transform::from_row(
        w as f32 / full.width() as f32,
        0.0,
        0.0,
        h as f32 / full.height() as f32,
        0.0,
        0.0,
    );
    let mut paint = tiny_skia::Paint {
        shader: tiny_skia::Pattern::new(
            full,
            tiny_skia::SpreadMode::Pad,
            tiny_skia::FilterQuality::Bilinear,
            1.0,
            to_rect,
        ),
        ..tiny_skia::Paint::default()
    };
    paint.anti_alias = true;
    out.as_mut().fill_path(
        &path,
        &paint,
        tiny_skia::FillRule::Winding,
        tiny_skia::Transform::identity(),
        None,
    );
    Some(out)
}

pub fn scaled_rgba(src: &str, equal_to: &[String], w: u32, h: u32) -> Option<Vec<u8>> {
    with_scaled_image(src, w, h, [0.0; 4], equal_to, |pixmap| pixmap.data().to_vec())
}

pub fn with_scaled_image<R>(
    src: &str,
    w: u32,
    h: u32,
    radius: [f32; 4],
    equal_to: &[String],
    f: impl FnOnce(tiny_skia::PixmapRef<'_>) -> R,
) -> Option<R> {
    if w == 0 || h == 0 {
        return None;
    }
    CACHE.with_borrow_mut(|cache| {
        known(cache, src, equal_to);
        let key = (w, h, radius.map(f32::to_bits));
        let frame = cache.frame;
        let entry = cache.entries.get_mut(src)?;
        entry.drawn_in_frame = frame;
        if entry.status == ImageStatus::Failed {
            return None;
        }
        if too_small(entry, w, h) {
            request_pixels(cache, src, Some((w, h)));
        }
        let entry = cache.entries.get(src)?;
        if !entry.scaled.contains_key(&key) {
            let pixels = entry.pixels.as_ref()?;
            let scaled = crate::profiler::span_labeled(
                "image.scale",
                || format!("{} → {w}×{h}", basename(src)),
                || make_scaled((**pixels).as_ref(), w, h, radius),
            )?;
            let entry = cache.entries.get_mut(src)?;
            let added = scaled.data().len();
            let dropped = drop_old_copies(entry, frame);
            entry.scaled.insert(key, Scaled { pixels: Arc::new(scaled), drawn_in_frame: frame });
            cache.bytes = cache.bytes - dropped + added;
            evict_over_budget(cache);
        }
        let copy = cache.entries.get_mut(src)?.scaled.get_mut(&key)?;
        copy.drawn_in_frame = frame;
        Some(f((*copy.pixels).as_ref()))
    })
}

#[cfg(test)]
pub(crate) fn insert_decoded(src: String, img: &image::RgbaImage) {
    let Some(pixmap) = crate::profiler::span_labeled(
        "image.premultiply",
        || basename(&src).to_string(),
        || premultiply(img),
    ) else {
        return;
    };
    CACHE.with_borrow_mut(|cache| {
        if let Some(old) = cache.entries.remove(&src) {
            cache.bytes -= entry_bytes(&old);
        }
        cache.bytes += pixmap.data().len();
        cache.entries.insert(
            src.clone(),
            Entry {
                status: ImageStatus::Ready,
                pixels: Some(Arc::new(pixmap)),
                drawn_in_frame: cache.frame,
                revision: { cache.revisions += 1; cache.revisions },
                ..Entry::new(Some((img.width(), img.height())))
            },
        );
        evict_over_budget(cache);
    });
}

pub fn set_waker(wake: impl Fn() + Send + 'static) {
    CACHE.with_borrow_mut(|cache| {
        *cache.waker.lock().unwrap() = Some(Box::new(wake));
    });
}

#[derive(Default)]
pub struct Drained {
    pub landed: bool,
    pub redraw: bool,
    // queued pastes
    pub pastes: Vec<(u64, Option<crate::clipboard_image::PastedImage>)>,
}

pub fn drain_completed() -> Drained {
    CACHE.with_borrow_mut(|cache| {
        let mut drained = Drained::default();
        let completed: Vec<Done> = match &cache.results {
            Some(results) => results.try_iter().collect(),
            None => return drained,
        };
        for done in completed {
            match done {
                Done::Pixels(result) => {
                    let Some(entry) = cache.entries.get_mut(&result.src) else {
                        continue;
                    };
                    if entry.decoding.as_ref().is_none_or(|d| d.seq != result.seq) {
                        continue;
                    }
                    entry.decoding = None;
                    emit_lifecycle(&result);
                    let was = entry.status;
                    match result.pixmap {
                        Some(pixmap) => {
                            if entry.on_disk == OnDisk::Unseen {
                                entry.on_disk = file_version(&result.src).map_or(OnDisk::Unseen, OnDisk::Seen);
                            }
                            let old = entry_bytes(entry);
                            entry.dims = result.full.or(entry.dims);
                            entry.status = ImageStatus::Ready;
                            entry.pixels = Some(Arc::new(pixmap));
                            entry.scaled.clear();
                            let new = entry_bytes(entry);
                            cache.bytes = cache.bytes - old + new;
                        }
                        None => {
                            cache.bytes -= entry_bytes(entry);
                            entry.status = ImageStatus::Failed;
                            entry.pixels = None;
                            entry.scaled.clear();
                        }
                    }
                    cache.revisions += 1;
                    entry.revision = cache.revisions;
                    if entry.status == was {
                        drained.redraw = true;
                    } else {
                        drained.landed = true;
                    }
                    evict_over_budget(cache);
                }
                Done::Clipboard {
                    seq,
                    queued,
                    pasted,
                    has_pixels,
                } => {
                    if has_pixels && let Some(pasted) = &pasted {
                        cache.entries.insert(
                            pasted.path.clone(),
                            Entry {
                                decoding: Some(Decoding { queued, seq }),
                                on_disk: OnDisk::BeingWritten,
                                ..Entry::new(Some((pasted.width, pasted.height)))
                            },
                        );
                    }
                    drained.pastes.push((seq, pasted));
                }
                Done::Encoded {
                    src,
                    seq,
                    started,
                    finished,
                } => {
                    if let Some(entry) = cache.entries.get_mut(&src)
                        && entry.on_disk == OnDisk::BeingWritten
                    {
                        entry.on_disk = file_version(&src).map_or(OnDisk::Unseen, OnDisk::Seen);
                    }
                    if let Some(start_ms) = crate::profiler::ms_of(started) {
                        let dur =
                            finished.saturating_duration_since(started).as_secs_f64() * 1000.0;
                        crate::profiler::emit_span(
                            "image.encode",
                            start_ms,
                            dur,
                            1,
                            Some(seq),
                            Some(basename(&src).to_string()),
                        );
                    }
                }
            }
        }
        drained
    })
}

fn emit_lifecycle(result: &DecodeResult) {
    let Some(now) = crate::profiler::now_ms() else {
        return;
    };
    let queued = crate::profiler::ms_of(result.queued).unwrap_or(0.0);
    let started = crate::profiler::ms_of(result.started).unwrap_or(0.0);
    let decode_ms = result
        .finished
        .saturating_duration_since(result.started)
        .as_secs_f64()
        * 1000.0;
    let name = basename(&result.src);
    let outcome = match &result.pixmap {
        Some(p) => format!("{}×{}", p.width(), p.height()),
        None => "failed".to_string(),
    };
    let tries = if result.attempts > 1 {
        format!(", {} tries", result.attempts)
    } else {
        String::new()
    };
    crate::profiler::emit_span(
        "image.wait",
        queued,
        now - queued,
        0,
        Some(result.seq),
        Some(format!("{name} ({outcome}{tries})")),
    );
    crate::profiler::emit_span(
        "image.decode",
        started,
        decode_ms,
        1,
        Some(result.seq),
        Some(name.to_string()),
    );
}

pub(crate) fn emit_pending_waits() {
    CACHE.with_borrow(|cache| {
        let Some(now) = crate::profiler::now_ms() else {
            return;
        };
        for (src, entry) in &cache.entries {
            if let Some(Decoding { queued, seq }) = entry.decoding {
                let start = crate::profiler::ms_of(queued).unwrap_or(0.0);
                crate::profiler::emit_span(
                    "image.wait",
                    start,
                    now - start,
                    0,
                    Some(seq),
                    Some(format!("{} (still decoding)", basename(src))),
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn checker(w: u32, h: u32) -> image::RgbaImage {
        image::RgbaImage::from_fn(w, h, |x, y| {
            if (x + y) % 2 == 0 {
                image::Rgba([255, 0, 0, 255])
            } else {
                image::Rgba([0, 0, 255, 128])
            }
        })
    }

    fn drain_until_landed() {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            if drain_completed().landed {
                return;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "decode never completed"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn temp_png(name: &str, img: &image::RgbaImage) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pixel-image-cache-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        img.save(&path).unwrap();
        path
    }

    struct Solid;

    impl Decoder for Solid {
        fn dims(&self, src: &str) -> Option<(u32, u32)> {
            src.starts_with("solid://").then_some((40, 20))
        }

        fn decode(&self, src: &str, fit: Option<(u32, u32)>) -> Option<DecodedFrame> {
            if !src.starts_with("solid://") {
                return None;
            }
            let (width, height) = fit.and_then(|fit| cover_size((40, 20), fit)).unwrap_or((40, 20));
            Some(DecodedFrame { rgba: vec![200; (width * height * 4) as usize], width, height, full: (40, 20) })
        }
    }

    #[test]
    fn registered_decoders_size_and_draw_the_sources_they_claim_at_the_drawn_size() {
        register_decoder(Arc::new(Solid));
        assert_eq!(image_size("solid://frame", &[]), Some((40, 20)));
        assert_eq!(drawn_status("solid://frame", &[], 10, 5), ImageStatus::Pending);
        drain_until_landed();
        assert_eq!(status("solid://frame", &[]), ImageStatus::Ready);
        assert_eq!(with_image("solid://frame", &[], |pixels| (pixels.width(), pixels.height())), Some((10, 5)));
        assert_eq!(image_size("solid://frame", &[]), Some((40, 20)), "layout still sees the full size");
    }

    #[test]
    fn size_is_known_before_the_async_decode_lands_and_survives_deletion() {
        let path = temp_png("checker.png", &checker(4, 2));
        let src = path.to_string_lossy().to_string();
        assert_eq!(image_size(&src, &[]), Some((4, 2)));
        assert_eq!(status(&src, &[]), ImageStatus::Pending);
        assert!(with_image(&src, &[], |_| ()).is_none());
        assert_eq!(drawn_status(&src, &[], 4, 2), ImageStatus::Pending);
        drain_until_landed();
        assert_eq!(status(&src, &[]), ImageStatus::Ready);
        let alpha_seen = with_image(&src, &[], |p| p.pixels().iter().any(|px| px.alpha() < 255));
        assert_eq!(alpha_seen, Some(true));
        std::fs::remove_file(&path).unwrap();
        assert_eq!(image_size(&src, &[]), Some((4, 2)), "still cached after the file is gone");
        assert_eq!(status(&src, &[]), ImageStatus::Ready);
    }

    #[test]
    fn missing_file_fails_after_retries() {
        let src = "/nonexistent/nope.png";
        assert_eq!(image_size(src, &[]), None);
        assert_eq!(status(src, &[]), ImageStatus::Pending);
        drain_until_landed();
        assert_eq!(status(src, &[]), ImageStatus::Failed);
        assert_eq!(image_size(src, &[]), None);
    }

    #[test]
    fn a_failing_image_does_not_hold_up_the_images_queued_after_it() {
        let missing = "/nonexistent/queued-first.png";
        let path = temp_png("queued-second.png", &checker(4, 2));
        let found = path.to_string_lossy().to_string();
        assert_eq!(drawn_status(missing, &[], 4, 2), ImageStatus::Pending);
        assert_eq!(drawn_status(&found, &[], 4, 2), ImageStatus::Pending);
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while status(&found, &[]) != ImageStatus::Ready {
            assert!(std::time::Instant::now() < deadline, "decode never completed");
            drain_completed();
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(status(missing, &[]), ImageStatus::Pending, "the missing image is still waiting to retry");
        drain_until_landed();
        assert_eq!(status(missing, &[]), ImageStatus::Failed);
    }

    #[test]
    fn drain_emits_lifecycle_spans_while_recording() {
        let path = temp_png("profiled.png", &checker(5, 4));
        let src = path.to_string_lossy().to_string();
        let wait_span = |data: &crate::profiler::ProfileData| {
            data.spans
                .iter()
                .find(|s| s.name == "image.wait")
                .cloned()
                .expect("wait span")
        };

        crate::profiler::start();
        assert_eq!(drawn_status(&src, &[], 5, 4), ImageStatus::Pending);
        emit_pending_waits();
        let in_flight = crate::profiler::stop().unwrap();
        assert!(in_flight.spans.iter().any(|s| s.name == "image.sniff"));
        let wait = wait_span(&in_flight);
        assert!(
            wait.label.as_deref().unwrap().contains("still decoding"),
            "{:?}",
            wait.label
        );

        crate::profiler::start();
        drain_until_landed();
        emit_pending_waits();
        let landed = crate::profiler::stop().unwrap();
        std::fs::remove_file(&path).unwrap();
        let wait = wait_span(&landed);
        let label = wait.label.as_deref().expect("wait label");
        assert!(label.contains("profiled.png") && label.contains("5×4"), "{label}");
        let decode = landed
            .spans
            .iter()
            .find(|s| s.name == "image.decode")
            .expect("decode span");
        assert_eq!(decode.arg, wait.arg);
        assert!(wait.dur_ms >= decode.dur_ms);
        assert!(
            !landed.spans.iter().any(|s| {
                s.label.as_deref().is_some_and(|l| l.contains("still decoding"))
            }),
            "the image landed, so nothing is still decoding"
        );
    }

    #[test]
    fn scaled_variants_serve_at_the_requested_size() {
        let img = image::RgbaImage::from_pixel(8, 4, image::Rgba([10, 220, 30, 255]));
        insert_decoded("mem://scaled".into(), &img);
        let size = with_scaled_image("mem://scaled", 4, 2, [0.0; 4], &[], |p| {
            (p.width(), p.height(), p.pixels()[0].green())
        });
        assert_eq!(size, Some((4, 2, 220)));
        // Radius is baked into the variant's corner alpha.
        let corner = with_scaled_image("mem://scaled", 8, 8, [4.0; 4], &[], |p| p.pixels()[0].alpha());
        assert_eq!(corner, Some(0));
        assert!(with_scaled_image("mem://scaled", 0, 2, [0.0; 4], &[], |_| ()).is_none());
        assert!(with_scaled_image("mem://missing-entirely", 4, 2, [0.0; 4], &[], |_| ()).is_none());
    }

    #[test]
    fn confirmed_equal_srcs_share_pixels_without_a_decode() {
        let img = checker(6, 2);
        insert_decoded("mem://original".into(), &img);
        // The aliased src has no file behind it, so Ready pixels prove the
        // entry was seeded from the alias rather than decoded.
        let aliases = vec!["mem://original".to_string()];
        let src = "/nonexistent/persisted.png";
        assert_eq!(status(src, &aliases), ImageStatus::Ready);
        assert_eq!(image_size(src, &aliases), Some((6, 2)));
        let scaled = with_scaled_image(src, 3, 1, [0.0; 4], &aliases, |p| (p.width(), p.height()));
        assert_eq!(scaled, Some((3, 1)));
        // Unknown aliases fall through to the ordinary pending path.
        let missing = vec!["mem://never-existed".to_string()];
        assert_eq!(status("/nonexistent/other.png", &missing), ImageStatus::Pending);
    }

    #[test]
    fn layout_reads_only_headers_so_undrawn_images_are_never_decoded() {
        let path = temp_png("undrawn.png", &checker(6, 3));
        let src = path.to_string_lossy().to_string();
        for _ in 0..3 {
            assert_eq!(image_size(&src, &[]), Some((6, 3)));
            assert_eq!(status(&src, &[]), ImageStatus::Pending);
        }
        std::thread::sleep(Duration::from_millis(50));
        assert!(!drain_completed().landed);
        assert!(CACHE.with_borrow(|cache| cache.entries[&src].decoding.is_none()));
    }

    #[test]
    fn images_drawn_small_are_decoded_small_and_refetched_when_drawn_larger() {
        let path = temp_png("big.png", &image::RgbaImage::from_pixel(400, 800, image::Rgba([9, 9, 9, 255])));
        let src = path.to_string_lossy().to_string();
        assert_eq!(drawn_status(&src, &[], 100, 200), ImageStatus::Pending);
        drain_until_landed();
        assert_eq!(with_image(&src, &[], |p| (p.width(), p.height())), Some((100, 200)));
        assert_eq!(image_size(&src, &[]), Some((400, 800)), "layout keeps the file's own size");
        assert_eq!(drawn_status(&src, &[], 100, 200), ImageStatus::Ready);
        assert!(with_scaled_image(&src, 200, 400, [0.0; 4], &[], |p| p.width()).is_some(), "upscaled meanwhile");
        let deadline = Instant::now() + Duration::from_secs(10);
        while !drain_completed().redraw {
            assert!(Instant::now() < deadline, "the larger decode never landed");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(with_image(&src, &[], |p| (p.width(), p.height())), Some((200, 400)));
    }

    #[test]
    fn refreshing_a_rewritten_file_decodes_it_again() {
        let red = image::RgbaImage::from_pixel(4, 2, image::Rgba([230, 0, 0, 255]));
        let blue = image::RgbaImage::from_pixel(6, 3, image::Rgba([0, 0, 230, 255]));
        let path = temp_png("rewritten.png", &red);
        let src = path.to_string_lossy().to_string();
        let first_pixel = || with_image(&src, &[], |p| (p.pixels()[0].red(), p.pixels()[0].blue()));

        assert_eq!(drawn_status(&src, &[], 4, 2), ImageStatus::Pending);
        drain_until_landed();
        assert_eq!(first_pixel(), Some((230, 0)));
        assert_eq!(refresh(&src), Some(false), "an unchanged file is left alone");
        let before = revision(&src, &[]);
        let bytes = CACHE.with_borrow(|c| c.bytes);

        blue.save(&path).unwrap();
        assert_eq!(status(&src, &[]), ImageStatus::Ready, "drawing never reads the disk");
        assert_eq!(refresh(&src), Some(true));
        assert_eq!(image_size(&src, &[]), Some((6, 3)));
        assert_eq!(status(&src, &[]), ImageStatus::Pending);
        assert!(revision(&src, &[]) > before);
        assert_eq!(CACHE.with_borrow(|c| c.bytes), bytes - 4 * 2 * 4);
        assert_eq!(drawn_status(&src, &[], 6, 3), ImageStatus::Pending);
        drain_until_landed();
        assert_eq!(first_pixel(), Some((0, 230)));
        assert_eq!(refresh(&src), Some(false));

        std::fs::remove_file(&path).unwrap();
        assert_eq!(refresh(&src), None, "a deleted file keeps its last pixels");
        assert_eq!(status(&src, &[]), ImageStatus::Ready);
        assert_eq!(first_pixel(), Some((0, 230)));
        insert_decoded("mem://never-on-disk".into(), &red);
        assert_eq!(refresh("mem://never-on-disk"), None);
    }

    #[test]
    fn a_file_that_was_missing_when_first_asked_for_is_tracked_once_it_decodes() {
        let path = temp_png("late.png", &image::RgbaImage::from_pixel(4, 2, image::Rgba([230, 0, 0, 255])));
        let src = path.to_string_lossy().to_string();
        assert_eq!(status(&src, &[]), ImageStatus::Pending);
        CACHE.with_borrow_mut(|cache| cache.entries.get_mut(&src).unwrap().on_disk = OnDisk::Unseen);
        assert_eq!(refresh(&src), None);
        assert_eq!(drawn_status(&src, &[], 4, 2), ImageStatus::Pending);
        drain_until_landed();
        assert_eq!(refresh(&src), Some(false));
        image::RgbaImage::from_pixel(6, 3, image::Rgba([0, 0, 230, 255])).save(&path).unwrap();
        assert_eq!(refresh(&src), Some(true));
    }

    #[test]
    fn more_images_than_the_budget_settle_instead_of_decoding_in_a_loop() {
        let side = 1200;
        let count = BUDGET_BYTES / (side * side * 4) + 4;
        let img = image::RgbaImage::from_pixel(side as u32, side as u32, image::Rgba([1, 2, 3, 255]));
        let srcs: Vec<String> = (0..count)
            .map(|i| temp_png(&format!("budget-{i}.png"), &img).to_string_lossy().to_string())
            .collect();
        let decodes = |srcs: &[String]| {
            let mut landed = 0;
            let deadline = Instant::now() + Duration::from_secs(20);
            while srcs.iter().any(|s| CACHE.with_borrow(|c| c.entries[s].decoding.is_some())) {
                assert!(Instant::now() < deadline, "decodes never finished");
                let drained = drain_completed();
                landed += usize::from(drained.landed || drained.redraw);
                std::thread::sleep(Duration::from_millis(5));
            }
            landed
        };
        let lay_out = || {
            for src in &srcs {
                status(src, &[]);
                image_size(src, &[]);
            }
        };

        begin_frame([]);
        lay_out();
        for src in &srcs {
            drawn_status(src, &[], side as u32, side as u32);
        }
        decodes(&srcs);
        assert!(CACHE.with_borrow(|c| c.bytes) <= BUDGET_BYTES + count * side * side * 4);

        for _ in 0..5 {
            begin_frame([]);
            lay_out();
            for src in &srcs[..2] {
                drawn_status(src, &[], side as u32, side as u32);
            }
            std::thread::sleep(Duration::from_millis(30));
            let drained = drain_completed();
            assert!(!drained.landed, "layout asked for no decode, so nothing lands");
            assert!(srcs.iter().all(|s| status(s, &[]) == ImageStatus::Ready), "evicted pixels keep their status");
        }
        assert!(CACHE.with_borrow(|c| c.bytes) <= BUDGET_BYTES, "undrawn images gave their pixels back");
        assert!(srcs[..2].iter().all(|s| CACHE.with_borrow(|c| c.entries[s].pixels.is_some())), "drawn images keep theirs");
        for src in &srcs {
            let _ = std::fs::remove_file(src);
        }
    }

    fn held() -> usize {
        CACHE.with_borrow(|cache| {
            assert_eq!(cache.bytes, cache.entries.values().map(entry_bytes).sum::<usize>(), "the running total matches what is held");
            cache.bytes
        })
    }

    #[test]
    fn a_picture_drawn_at_a_new_size_every_frame_keeps_its_pixels_and_one_earlier_copy() {
        let src = "mem://zoomed";
        insert_decoded(src.into(), &image::RgbaImage::from_pixel(1000, 1000, image::Rgba([1, 2, 3, 255])));
        let mut drawn = 0;
        for side in (400..=1000).step_by(6).chain((400..1000).rev().step_by(6)) {
            begin_frame([src]);
            assert_eq!(drawn_status(src, &[], side, side), ImageStatus::Ready, "blank at {side}px after {drawn} bytes of copies");
            assert_eq!(with_scaled_image(src, side, side, [0.0; 4], &[], |p| p.width()), Some(side));
            drawn += (side * side * 4) as usize;
            assert!(held() <= 3 * 1000 * 1000 * 4);
        }
        assert!(drawn > BUDGET_BYTES);
    }

    #[test]
    fn a_picture_drawn_at_two_sizes_in_every_frame_keeps_both_copies() {
        let src = "mem://twice";
        insert_decoded(src.into(), &image::RgbaImage::from_pixel(8, 8, image::Rgba([1, 2, 3, 255])));
        let copy = |side: u32| with_scaled_image(src, side, side, [0.0; 4], &[], |p| p.data().as_ptr() as usize);
        begin_frame([src]);
        let first = (copy(2), copy(4));
        for _ in 0..3 {
            begin_frame([src]);
            assert_eq!((copy(2), copy(4)), first);
        }
        begin_frame([src]);
        copy(2);
        begin_frame([src]);
        copy(2);
        copy(6);
        CACHE.with_borrow(|cache| {
            let mut sides: Vec<u32> = cache.entries[src].scaled.keys().map(|key| key.0).collect();
            sides.sort_unstable();
            assert_eq!(sides, [2, 6], "the 4px copy was last drawn two frames ago");
        });
        held();
    }

    #[test]
    fn pictures_on_screen_keep_their_pixels_when_the_budget_runs_out() {
        let side = 1200;
        let count = BUDGET_BYTES / (side * side * 4) + 4;
        let img = image::RgbaImage::from_pixel(side as u32, side as u32, image::Rgba([1, 2, 3, 255]));
        let still = "mem://still";
        begin_frame([]);
        insert_decoded(still.into(), &img);
        for i in 0..count {
            begin_frame([still]);
            insert_decoded(format!("mem://passing-{i}"), &img);
            assert!(with_image(still, &[], |_| ()).is_some(), "cleared while on screen");
        }
        begin_frame([still]);
        assert!(with_image("mem://passing-0", &[], |_| ()).is_none());
        assert!(held() <= BUDGET_BYTES);
        for i in 0..count {
            begin_frame([]);
            insert_decoded(format!("mem://later-{i}"), &img);
        }
        assert!(with_image(still, &[], |_| ()).is_none(), "cleared once it left the screen");
    }

    #[test]
    fn a_resized_picture_gives_its_old_copy_back_when_the_budget_runs_out() {
        let side = 1200;
        let img = image::RgbaImage::from_pixel(side as u32, side as u32, image::Rgba([1, 2, 3, 255]));
        let srcs: Vec<String> = (0..=BUDGET_BYTES / (side * side * 4)).map(|i| format!("mem://shown-{i}")).collect();
        let shown = || srcs.iter().map(String::as_str);
        let resized = srcs[0].as_str();
        let draw = |side: u32| with_scaled_image(resized, side, side, [0.0; 4], &[], |_| ()).expect("drawn");
        begin_frame([]);
        for src in &srcs {
            insert_decoded(src.clone(), &img);
        }
        begin_frame(shown());
        draw(40);
        for _ in 0..3 {
            begin_frame(shown());
            draw(20);
        }
        CACHE.with_borrow(|cache| {
            let sides: Vec<u32> = cache.entries[resized].scaled.keys().map(|key| key.0).collect();
            assert_eq!(sides, [20], "only the size on screen is kept");
        });
        assert!(held() > BUDGET_BYTES);
        assert!(srcs.iter().all(|src| with_image(src, &[], |_| ()).is_some()), "pictures on screen keep their pixels");
    }
}
