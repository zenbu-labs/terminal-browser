#![allow(unsafe_code, clippy::undocumented_unsafe_blocks, deprecated)]

use std::path::Path;

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::AnyObject;
use objc2_av_foundation::{
    AVAssetReader, AVAssetReaderStatus, AVAssetReaderTrackOutput, AVAssetTrack, AVMediaTypeVideo, AVURLAsset,
};
use objc2_core_foundation::CFRetained;
use objc2_core_media::{CMSampleBuffer, CMTimeMapping, CMTimeRange, kCMTimePositiveInfinity};
use objc2_core_video::{
    CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight, CVPixelBufferGetWidth,
    CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
    kCVPixelBufferPixelFormatTypeKey, kCVPixelFormatType_32BGRA,
};
use objc2_foundation::{NSDictionary, NSNumber, NSString};

use super::{cm_time, file_url, ms_of, ns};
use crate::Still;

pub(super) struct Reading {
    reader: Retained<AVAssetReader>,
    output: Retained<AVAssetReaderTrackOutput>,
    rotation: u32,
}

pub(super) fn open_asset(path: &Path) -> Retained<AVURLAsset> {
    unsafe { AVURLAsset::URLAssetWithURL_options(&file_url(path), None) }
}

pub(super) fn video_track(asset: &AVURLAsset, path: &Path) -> Result<Retained<AVAssetTrack>, String> {
    unsafe { AVMediaTypeVideo }
        .and_then(|kind| unsafe { asset.tracksWithMediaType(kind) }.firstObject())
        // fixme: placeholder copy
        .ok_or_else(|| format!("{} has no video track", path.display()))
}

fn start(path: &Path, decode: bool, from_ms: f64) -> Result<Reading, String> {
    start_as(path, decode.then_some(kCVPixelFormatType_32BGRA), from_ms, false)
}

pub(super) fn start_as(path: &Path, pixel_format: Option<u32>, from_ms: f64, writable: bool) -> Result<Reading, String> {
    let asset = open_asset(path);
    let track = video_track(&asset, path)?;
    let reader = unsafe { AVAssetReader::assetReaderWithAsset_error(&asset) }
        .map_err(|error| error.localizedDescription().to_string())?;
    let settings = pixel_format.map(|format| {
        let format = NSNumber::numberWithUnsignedInt(format);
        let keys: [&NSString; 1] = [unsafe { ns(kCVPixelBufferPixelFormatTypeKey) }];
        let values: [&AnyObject; 1] = [&format];
        NSDictionary::from_slices(&keys, &values)
    });
    let output = unsafe {
        AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(&track, settings.as_deref())
    };
    unsafe {
        output.setAlwaysCopiesSampleData(writable);
        if from_ms > 0.0 {
            reader.setTimeRange(CMTimeRange { start: cm_time(from_ms), duration: kCMTimePositiveInfinity });
        }
        reader.addOutput(&output);
    }
    if !unsafe { reader.startReading() } {
        return Err(failure(&reader));
    }
    let transform = unsafe { track.preferredTransform() };
    let rotation = (transform.b.atan2(transform.a).to_degrees().round() as i32).rem_euclid(360) as u32;
    Ok(Reading { reader, output, rotation })
}

fn failure(reader: &AVAssetReader) -> String {
    unsafe { reader.error() }
        .map(|error| error.localizedDescription().to_string())
        // fixme: placeholder copy
        .unwrap_or_else(|| "the video could not be read".to_string())
}

impl Reading {
    pub(super) fn next_sample(&self) -> Result<Option<Retained<CMSampleBuffer>>, String> {
        loop {
            match autoreleasepool(|_| unsafe { self.output.copyNextSampleBuffer() }) {
                Some(sample) if unsafe { sample.num_samples() } > 0 => return Ok(Some(sample)),
                Some(_) => continue,
                None if unsafe { self.reader.status() } == AVAssetReaderStatus::Failed => {
                    return Err(failure(&self.reader));
                }
                None => return Ok(None),
            }
        }
    }
}

pub(super) fn shown_at(sample: &CMSampleBuffer) -> f64 {
    ms_of(unsafe { sample.presentation_time_stamp() })
}

fn indexed_times(track: &AVAssetTrack, keyframes: bool) -> Option<Vec<f64>> {
    if !unsafe { track.canProvideSampleCursors() } {
        return None;
    }
    let cursor = unsafe { track.makeSampleCursorAtFirstSampleInDecodeOrder() }?;
    let mut times = Vec::new();
    loop {
        if !keyframes || unsafe { cursor.currentSampleSyncInfo() }.sampleIsFullSync.as_bool() {
            times.push(ms_of(unsafe { cursor.presentationTimeStamp() }));
        }
        if unsafe { cursor.stepInDecodeOrderByCount(1) } != 1 {
            return Some(times);
        }
    }
}

fn read_times(path: &Path) -> Result<Vec<f64>, String> {
    let reading = start(path, false, 0.0)?;
    let mut times = Vec::new();
    while let Some(sample) = reading.next_sample()? {
        times.push(shown_at(&sample));
    }
    Ok(times)
}

pub fn frame_times(path: &Path) -> Result<Vec<f64>, String> {
    let asset = open_asset(path);
    let track = video_track(&asset, path)?;
    let media_times = match indexed_times(&track, false) {
        Some(times) => times,
        None => read_times(path)?,
    };
    Ok(as_edited(&track, media_times))
}

pub(super) fn keyframe_times(path: &Path) -> Vec<f64> {
    let asset = open_asset(path);
    video_track(&asset, path).ok().and_then(|track| Some(as_edited(&track, indexed_times(&track, true)?))).unwrap_or_default()
}

fn as_edited(track: &AVAssetTrack, mut media_times: Vec<f64>) -> Vec<f64> {
    media_times.sort_by(f64::total_cmp);
    media_times.dedup();
    let edits: Vec<Edit> = unsafe { track.segments() }
        .iter()
        .filter(|segment| !unsafe { segment.isEmpty() })
        .map(|segment| {
            let CMTimeMapping { source, target } = unsafe { segment.timeMapping() };
            let (source_start, source_length) = (ms_of(source.start), ms_of(source.duration));
            let (target_start, target_length) = (ms_of(target.start), ms_of(target.duration));
            let speed = if source_length > 0.0 { target_length / source_length } else { 1.0 };
            Edit { source_start, source_end: source_start + source_length, target_start, speed }
        })
        .collect();
    if edits.is_empty() {
        return media_times;
    }
    on_the_timeline(&media_times, &edits)
}

struct Edit {
    source_start: f64,
    source_end: f64,
    target_start: f64,
    speed: f64,
}

fn on_the_timeline(media_times: &[f64], edits: &[Edit]) -> Vec<f64> {
    let mut times = Vec::new();
    for edit in edits {
        let showing_at_start = media_times.partition_point(|&t| t <= edit.source_start).saturating_sub(1);
        for &t in media_times[showing_at_start..].iter().take_while(|&&t| t < edit.source_end) {
            times.push(edit.target_start + (t.max(edit.source_start) - edit.source_start) * edit.speed);
        }
    }
    times.sort_by(f64::total_cmp);
    times.dedup();
    times
}

pub struct Frames {
    reading: Reading,
    from_ms: f64,
    started: bool,
    pending: Option<Retained<CMSampleBuffer>>,
}

pub fn frames(path: &Path, from_ms: f64) -> Result<Frames, String> {
    Ok(Frames { reading: start(path, true, from_ms)?, from_ms, started: false, pending: None })
}

impl Frames {
    fn next_frame(&mut self) -> Result<Option<(f64, Still)>, String> {
        let Some(mut sample) = self.pending.take().map_or_else(|| self.reading.next_sample(), |sample| Ok(Some(sample)))?
        else {
            return Ok(None);
        };
        if !self.started {
            self.started = true;
            while let Some(next) = self.reading.next_sample()? {
                if shown_at(&next) > self.from_ms {
                    self.pending = Some(next);
                    break;
                }
                sample = next;
            }
        }
        // fixme: placeholder copy
        let image = unsafe { sample.image_buffer() }.ok_or("the video returned a frame without pixels")?;
        Ok(Some((shown_at(&sample), self.still(&image)?)))
    }

    fn still(&self, image: &CFRetained<objc2_core_video::CVImageBuffer>) -> Result<Still, String> {
        if unsafe { CVPixelBufferLockBaseAddress(image, CVPixelBufferLockFlags::ReadOnly) } != 0 {
            // fixme: placeholder copy
            return Err("the video frame's pixels could not be read".to_string());
        }
        let width = CVPixelBufferGetWidth(image) as u32;
        let height = CVPixelBufferGetHeight(image) as u32;
        let stride = CVPixelBufferGetBytesPerRow(image);
        let base = CVPixelBufferGetBaseAddress(image).cast::<u8>();
        let still = (!base.is_null()).then(|| {
            let rows = unsafe { std::slice::from_raw_parts(base, stride * height as usize) };
            Still::from_rows(width, height, rows, stride)
        });
        unsafe { CVPixelBufferUnlockBaseAddress(image, CVPixelBufferLockFlags::ReadOnly) };
        // fixme: placeholder copy
        let still = still.ok_or("the video frame's pixels could not be read")?;
        let rotation = self.reading.rotation;
        if !matches!(rotation, 90 | 180 | 270) {
            return Ok(still);
        }
        let mut bgra = Vec::new();
        crate::rotate::rotate(&still.bgra, width as usize, height as usize, rotation, &mut bgra);
        let (width, height) = if rotation % 180 == 90 { (height, width) } else { (width, height) };
        Ok(Still { width, height, bgra })
    }
}

impl Iterator for Frames {
    type Item = Result<(f64, Still), String>;

    fn next(&mut self) -> Option<Self::Item> {
        self.next_frame().transpose()
    }
}
