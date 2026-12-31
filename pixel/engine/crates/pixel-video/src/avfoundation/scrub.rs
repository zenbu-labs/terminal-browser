use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use objc2::rc::{Retained, autoreleasepool};
use objc2_core_foundation::{CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType};
use objc2_core_media::{CMSampleBuffer, CMTime, kCMTimeInvalid, kCMVideoCodecType_HEVC};
use objc2_core_video::{CVImageBuffer, CVPixelBufferPool, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange};
use objc2_video_toolbox::{
    VTCompressionSession, VTDecodeFrameFlags, VTDecodeInfoFlags, VTDecompressionOutputCallbackRecord, VTDecompressionSession, VTEncodeInfoFlags,
    VTPixelTransferSession, VTSessionSetProperty, kVTCompressionPropertyKey_AllowFrameReordering, kVTCompressionPropertyKey_AllowTemporalCompression,
    kVTCompressionPropertyKey_Quality,
};

use super::frames::{keyframe_times, shown_at, start_as};
use super::iosurface_backed;
use crate::{Info, fit_inside};

const MIN_SPACING_US: i64 = 15_000;
const MAX_FRAMES: i64 = 2_000;
const REACH_US: i64 = 60_000_000;
const FRAMES_BEFORE_MOVING: usize = 20;
const MAX_PREVIEWS: usize = 24;
const QUALITY: f64 = 0.7;
const MAX_SIZE: (u32, u32) = (1920, 1200);
const LINGER: Duration = Duration::from_secs(60);
const PICTURE_GIVE_UP: Duration = Duration::from_secs(10);

struct Sample(CFRetained<CMSampleBuffer>);

unsafe impl Send for Sample {}

struct Kept {
    end: i64,
    sample: Option<Sample>,
}

#[derive(Default)]
struct State {
    frames: BTreeMap<i64, Kept>,
    previews: BTreeMap<i64, Option<Sample>>,
    wanted: i64,
    users: usize,
    left: Option<Instant>,
    closed: bool,
}

impl State {
    fn at(&self, us: i64) -> Option<&Kept> {
        self.frames.range(..=us).next_back().map(|(_, kept)| kept).filter(|kept| us < kept.end)
    }

    fn before(&self, us: i64) -> Option<(i64, &Sample)> {
        let preview = self.previews.range(..=us).next_back();
        let group = preview.map_or(0, |(&start, _)| start);
        let kept = self.frames.range(group..=us).rev().find_map(|(&start, kept)| Some((start, kept.sample.as_ref()?)));
        kept.or_else(|| preview.and_then(|(&start, sample)| Some((start, sample.as_ref()?))))
    }

    fn gap_from(&self, from: i64, limit: i64) -> Option<i64> {
        let mut us = from;
        while let Some(kept) = self.at(us) {
            us = kept.end;
        }
        (us < limit).then_some(us)
    }

    fn next_gap(&self, duration: i64, keyframes: &[i64]) -> Option<i64> {
        if self.at(self.wanted).is_none() {
            let covered = self.frames.range(..=self.wanted).next_back().map_or(0, |(_, kept)| kept.end);
            return Some(covered.max(keyframe_before(keyframes, self.wanted)));
        }
        let after = self.gap_from(self.wanted, duration.min(self.wanted.saturating_add(REACH_US)));
        after.or_else(|| self.gap_from((self.wanted - REACH_US).max(0), self.wanted))
    }

    fn wants_elsewhere(&self, from: i64, keyframes: &[i64]) -> bool {
        self.at(self.wanted).is_none() && keyframe_before(keyframes, self.wanted) != keyframe_before(keyframes, from)
    }

    fn is_past_reach(&self, us: i64) -> bool {
        us > self.wanted.saturating_add(REACH_US)
    }

    fn abandoned(&self) -> bool {
        self.users == 0 && self.left.is_some_and(|left| left.elapsed() >= LINGER)
    }

    fn forget_far(&mut self) {
        let (low, high) = (self.wanted - 2 * REACH_US, self.wanted.saturating_add(2 * REACH_US));
        self.frames.retain(|&start, kept| kept.end > low && start < high);
    }
}

fn keyframe_before(keyframes: &[i64], us: i64) -> i64 {
    keyframes[..keyframes.partition_point(|&keyframe| keyframe <= us)].last().copied().unwrap_or(0)
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    moved: Condvar,
    filled: Condvar,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

type Key = (PathBuf, u64, Option<SystemTime>);

static CACHES: LazyLock<Mutex<HashMap<Key, Arc<Shared>>>> = LazyLock::new(Mutex::default);

fn caches() -> MutexGuard<'static, HashMap<Key, Arc<Shared>>> {
    CACHES.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) struct Found {
    pub(super) picture: Option<CFRetained<CVImageBuffer>>,
    pub(super) exact: bool,
}

pub(super) struct ScrubCache {
    shared: Arc<Shared>,
    showing: Option<i64>,
    decoder: Option<Decoder>,
}

impl ScrubCache {
    pub(super) fn open(path: &Path, info: Info) -> Option<ScrubCache> {
        if info.rotation != 0 {
            return None;
        }
        let file = std::fs::metadata(path).ok()?;
        let key: Key = (path.to_path_buf(), file.len(), file.modified().ok());
        let mut caches = caches();
        let shared = caches.entry(key.clone()).or_default().clone();
        let mut state = shared.lock();
        let opened = state.users > 0 || state.left.is_some();
        state.users += 1;
        drop(state);
        if !opened {
            let (width, height) = fit_inside(info.width, info.height, MAX_SIZE.0, MAX_SIZE.1);
            let filler = Filler { key, size: (even(width), even(height)), duration: us_of(info.duration_ms), shared: shared.clone() };
            let started = std::thread::Builder::new().name("video-scrub".to_string()).spawn(move || filler.run());
            if started.is_err() {
                shared.lock().closed = true;
            }
        }
        Some(ScrubCache { shared, showing: None, decoder: None })
    }

    pub(super) fn is_open(&self) -> bool {
        !self.shared.lock().closed
    }

    pub(super) fn covers_all(info: Info) -> bool {
        us_of(info.duration_ms) <= REACH_US
    }

    pub(super) fn frame(&mut self, ms: f64) -> Found {
        let us = us_of(ms);
        let (found, exact) = {
            let mut state = self.shared.lock();
            state.wanted = us;
            self.shared.moved.notify_one();
            let exact = state.at(us).is_some_and(|kept| kept.sample.is_some());
            (state.before(us).map(|(start, sample)| (start, sample.0.clone())), exact)
        };
        let fresh = found.filter(|&(start, _)| self.showing != Some(start));
        let picture = fresh.and_then(|(start, sample)| {
            self.showing = Some(start);
            self.decode(&sample)
        });
        Found { picture, exact }
    }

    pub(super) fn forget_shown(&mut self) {
        self.showing = None;
    }

    pub(super) fn wait_for_frame(&mut self, ms: f64) -> Option<CFRetained<CVImageBuffer>> {
        let us = us_of(ms);
        let give_up = Instant::now() + PICTURE_GIVE_UP;
        let sample = {
            let mut state = self.shared.lock();
            loop {
                if let Some(sample) = state.at(us).and_then(|kept| kept.sample.as_ref()) {
                    break sample.0.clone();
                }
                let left = give_up.saturating_duration_since(Instant::now());
                if state.closed || left.is_zero() {
                    return None;
                }
                state = self.shared.filled.wait_timeout(state, left).unwrap_or_else(PoisonError::into_inner).0;
            }
        };
        self.decode(&sample)
    }

    fn decode(&mut self, sample: &CMSampleBuffer) -> Option<CFRetained<CVImageBuffer>> {
        if self.decoder.is_none() {
            self.decoder = Decoder::new(sample);
        }
        self.decoder.as_ref()?.decode(sample)
    }
}

impl Drop for ScrubCache {
    fn drop(&mut self) {
        let mut state = self.shared.lock();
        state.users -= 1;
        state.left = Some(Instant::now());
        self.shared.moved.notify_one();
    }
}

fn us_of(ms: f64) -> i64 {
    (ms * 1000.0).round() as i64
}

fn even(side: u32) -> u32 {
    (side & !1).max(16)
}

fn raise_priority() {
    const QOS_CLASS_USER_INITIATED: u32 = 0x19;
    unsafe extern "C" {
        fn pthread_set_qos_class_self_np(class: u32, relative_priority: i32) -> i32;
    }
    unsafe { pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0) };
}

struct Filler {
    key: Key,
    size: (u32, u32),
    duration: i64,
    shared: Arc<Shared>,
}

impl Filler {
    fn run(self) {
        raise_priority();
        if let Some(encoder) = Encoder::new(self.size, &self.shared) {
            let keyframes: Vec<i64> = autoreleasepool(|_| keyframe_times(&self.key.0)).into_iter().map(us_of).collect();
            if keyframes.len() <= MAX_PREVIEWS {
                for &keyframe in &keyframes {
                    autoreleasepool(|_| self.preview(&encoder, keyframe));
                }
            }
            while let Some(from) = self.wait_for_gap(&keyframes) {
                if autoreleasepool(|_| self.fill(&encoder, from, &keyframes)).is_none() {
                    break;
                }
            }
        }
        self.close();
    }

    fn close(&self) {
        let mut caches = caches();
        self.shared.lock().closed = true;
        if caches.get(&self.key).is_some_and(|shared| Arc::ptr_eq(shared, &self.shared)) {
            caches.remove(&self.key);
        }
        self.shared.filled.notify_all();
    }

    fn close_if_abandoned(&self) -> bool {
        let mut caches = caches();
        let mut state = self.shared.lock();
        if state.abandoned() {
            state.closed = true;
            caches.remove(&self.key);
        }
        state.closed
    }

    fn wait_for_gap(&self, keyframes: &[i64]) -> Option<i64> {
        loop {
            if self.close_if_abandoned() {
                return None;
            }
            let mut state = self.shared.lock();
            state.forget_far();
            if let Some(from) = state.next_gap(self.duration, keyframes) {
                return Some(from);
            }
            if state.users > 0 {
                drop(self.shared.moved.wait(state));
            } else {
                drop(self.shared.moved.wait_timeout(state, LINGER));
            }
        }
    }

    fn preview(&self, encoder: &Encoder, keyframe: i64) -> Option<()> {
        let reading = start_as(&self.key.0, Some(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange), keyframe as f64 / 1000.0, false).ok()?;
        let sample = reading.next_sample().ok()??;
        let image = unsafe { sample.image_buffer() }?;
        self.shared.lock().previews.insert(keyframe, None);
        encoder.encode(&image, keyframe, true)
    }

    fn fill(&self, encoder: &Encoder, from: i64, keyframes: &[i64]) -> Option<()> {
        let spacing = MIN_SPACING_US.max(self.duration / MAX_FRAMES);
        let reading = start_as(&self.key.0, Some(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange), from as f64 / 1000.0, false).ok()?;
        let mut held: Option<(i64, CFRetained<CVImageBuffer>)> = None;
        let mut kept = 0;
        while let Some(sample) = reading.next_sample().ok()? {
            let at = us_of(shown_at(&sample));
            let image = unsafe { sample.image_buffer() }?;
            if at <= from {
                held = Some((from, image));
                continue;
            }
            let start = held.get_or_insert_with(|| (from, image.clone())).0;
            let filled = {
                let state = self.shared.lock();
                if state.abandoned() {
                    return Some(());
                }
                let group_done = keyframe_before(keyframes, at) > start;
                if state.is_past_reach(at) || group_done && kept >= FRAMES_BEFORE_MOVING && state.wants_elsewhere(at, keyframes) {
                    drop(state);
                    return held.map_or(Some(()), |(start, image)| self.keep(encoder, start, at, &image));
                }
                state.at(at).is_some()
            };
            if !filled && at - start < spacing {
                continue;
            }
            if let Some((start, image)) = held.replace((at, image)) {
                self.keep(encoder, start, at, &image)?;
                kept += 1;
            }
            if filled {
                return Some(());
            }
        }
        match held {
            Some((start, image)) => self.keep(encoder, start, i64::MAX, &image),
            None => None,
        }
    }

    fn keep(&self, encoder: &Encoder, start: i64, end: i64, image: &CVImageBuffer) -> Option<()> {
        self.shared.lock().frames.insert(start, Kept { end, sample: None });
        encoder.encode(image, start, false)
    }
}

struct Encoder {
    session: CFRetained<VTCompressionSession>,
    pool: CFRetained<CVPixelBufferPool>,
    scaling: CFRetained<VTPixelTransferSession>,
    encoded: Cell<i64>,
    _shared: Arc<Shared>,
}

impl Encoder {
    fn new(size: (u32, u32), shared: &Arc<Shared>) -> Option<Encoder> {
        let shared = shared.clone();
        let attributes = iosurface_backed();
        let attributes: &CFDictionary = unsafe { &*Retained::as_ptr(&attributes).cast() };
        let mut session = std::ptr::null_mut();
        let session = unsafe {
            VTCompressionSession::create(
                None,
                size.0 as i32,
                size.1 as i32,
                kCMVideoCodecType_HEVC,
                None,
                Some(attributes),
                None,
                Some(encoded),
                Arc::as_ptr(&shared).cast_mut().cast(),
                NonNull::from(&mut session),
            );
            CFRetained::from_raw(NonNull::new(session)?)
        };
        let no: &CFType = CFBoolean::new(false);
        let quality = CFNumber::new_f64(QUALITY);
        let settings: [(&CFString, &CFType); 3] = unsafe {
            [
                (kVTCompressionPropertyKey_AllowTemporalCompression, no),
                (kVTCompressionPropertyKey_AllowFrameReordering, no),
                (kVTCompressionPropertyKey_Quality, &quality),
            ]
        };
        for (key, value) in settings {
            unsafe { VTSessionSetProperty(&session, key, Some(value)) };
        }
        let pool = unsafe { session.pixel_buffer_pool() }?;
        let mut scaling = std::ptr::null_mut();
        unsafe { VTPixelTransferSession::create(None, NonNull::from(&mut scaling)) };
        let scaling = unsafe { CFRetained::from_raw(NonNull::new(scaling)?) };
        Some(Encoder { session, pool, scaling, encoded: Cell::new(0), _shared: shared })
    }

    fn encode(&self, image: &CVImageBuffer, us: i64, preview: bool) -> Option<()> {
        let mut scaled = std::ptr::null_mut();
        let order = self.encoded.replace(self.encoded.get() + 1);
        let tag = std::ptr::without_provenance_mut((us as usize) << 1 | usize::from(preview));
        let status = unsafe {
            CVPixelBufferPool::create_pixel_buffer(None, &self.pool, NonNull::from(&mut scaled));
            let scaled = CFRetained::from_raw(NonNull::new(scaled)?);
            if self.scaling.transfer_image(image, &scaled) != 0 {
                return None;
            }
            self.session.encode_frame(&scaled, CMTime::new(order, 60), kCMTimeInvalid, None, tag, std::ptr::null_mut())
        };
        (status == 0).then_some(())
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe {
            self.session.complete_frames(kCMTimeInvalid);
            self.session.invalidate();
            self.scaling.invalidate();
        }
    }
}

unsafe extern "C-unwind" fn encoded(shared: *mut c_void, tag: *mut c_void, status: i32, _: VTEncodeInfoFlags, sample: *mut CMSampleBuffer) {
    let shared = unsafe { &*shared.cast::<Shared>() };
    let Some(sample) = NonNull::new(sample).filter(|_| status == 0) else { return };
    let sample = unsafe { CFRetained::retain(sample) };
    let (us, preview) = ((tag.addr() >> 1) as i64, tag.addr() & 1 == 1);
    let mut state = shared.lock();
    if preview {
        state.previews.insert(us, Some(Sample(sample)));
    } else if let Some(kept) = state.frames.get_mut(&us) {
        kept.sample = Some(Sample(sample));
    }
    drop(state);
    shared.filled.notify_all();
}

struct Decoder {
    session: CFRetained<VTDecompressionSession>,
}

impl Decoder {
    fn new(sample: &CMSampleBuffer) -> Option<Decoder> {
        let format = unsafe { sample.format_description() }?;
        let attributes = iosurface_backed();
        let attributes: &CFDictionary = unsafe { &*Retained::as_ptr(&attributes).cast() };
        let callback = VTDecompressionOutputCallbackRecord { decompressionOutputCallback: Some(decoded), decompressionOutputRefCon: std::ptr::null_mut() };
        let mut session = std::ptr::null_mut();
        unsafe { VTDecompressionSession::create(None, &format, None, Some(attributes), &callback, NonNull::from(&mut session)) };
        Some(Decoder { session: unsafe { CFRetained::from_raw(NonNull::new(session)?) } })
    }

    fn decode(&self, sample: &CMSampleBuffer) -> Option<CFRetained<CVImageBuffer>> {
        let mut image: Option<CFRetained<CVImageBuffer>> = None;
        unsafe {
            self.session.decode_frame(sample, VTDecodeFrameFlags(0), (&raw mut image).cast(), std::ptr::null_mut());
            self.session.wait_for_asynchronous_frames();
        }
        image
    }
}

impl Drop for Decoder {
    fn drop(&mut self) {
        unsafe { self.session.invalidate() };
    }
}

unsafe extern "C-unwind" fn decoded(_: *mut c_void, out: *mut c_void, status: i32, _: VTDecodeInfoFlags, image: *mut CVImageBuffer, _: CMTime, _: CMTime) {
    let Some(image) = NonNull::new(image).filter(|_| status == 0) else { return };
    unsafe { *out.cast::<Option<CFRetained<CVImageBuffer>>>() = Some(CFRetained::retain(image)) };
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEYFRAMES: [i64; 3] = [0, 2_000_000, 4_000_000];

    fn state(spans: &[(i64, i64)], wanted: i64) -> State {
        let frames = spans.iter().map(|&(start, end)| (start, Kept { end, sample: None })).collect();
        State { frames, wanted, ..State::default() }
    }

    #[test]
    fn filling_starts_at_the_keyframe_before_the_wanted_moment() {
        assert_eq!(state(&[], 3_000_000).next_gap(10_000_000, &KEYFRAMES), Some(2_000_000));
        assert_eq!(state(&[(0, 2_800_000)], 3_000_000).next_gap(10_000_000, &KEYFRAMES), Some(2_800_000));
        assert_eq!(state(&[], 3_000_000).next_gap(10_000_000, &[]), Some(0));
    }

    #[test]
    fn filling_continues_after_the_wanted_moment_and_then_before_it() {
        let ahead = state(&[(2_000_000, 4_000_000), (4_000_000, 5_000_000)], 3_000_000);
        assert_eq!(ahead.next_gap(10_000_000, &KEYFRAMES), Some(5_000_000));
        let behind = state(&[(2_000_000, i64::MAX)], 3_000_000);
        assert_eq!(behind.next_gap(10_000_000, &KEYFRAMES), Some(0));
        let whole = state(&[(0, 2_000_000), (2_000_000, i64::MAX)], 3_000_000);
        assert_eq!(whole.next_gap(10_000_000, &KEYFRAMES), None);
    }

    #[test]
    fn a_long_video_is_filled_only_around_the_wanted_moment() {
        let hour = 3_600_000_000;
        let near = state(&[(0, 60_000_000)], 0);
        assert_eq!(near.next_gap(hour, &KEYFRAMES), None);
        assert!(!near.is_past_reach(60_000_000));
        assert!(near.is_past_reach(60_000_001));
        let mut moved = state(&[(0, 60_000_000)], 1_800_000_000);
        moved.forget_far();
        assert!(moved.frames.is_empty());
    }
}
