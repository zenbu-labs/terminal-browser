use std::panic::AssertUnwindSafe;
use std::path::Path;
use std::time::{Duration, Instant};

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::AnyObject;
use objc2_av_foundation::{
    AVAssetWriter, AVAssetWriterInput, AVAssetWriterInputPixelBufferAdaptor, AVFileTypeQuickTimeMovie, AVMediaTypeVideo,
    AVVideoAllowFrameReorderingKey, AVVideoAverageBitRateKey, AVVideoCodecKey, AVVideoColorPrimariesKey, AVVideoColorPropertiesKey,
    AVVideoCompressionPropertiesKey, AVVideoHeightKey, AVVideoProfileLevelKey, AVVideoTransferFunctionKey, AVVideoWidthKey,
    AVVideoYCbCrMatrixKey,
};
use objc2_core_foundation::{CFBoolean, CFRetained, CFString};
use objc2_core_media::{CMFormatDescription, kCMFormatDescriptionExtension_FullRangeVideo};
use objc2_core_video::{
    CVBufferCopyAttachment, CVImageBuffer, CVPixelBufferGetBaseAddressOfPlane, CVPixelBufferGetBytesPerRowOfPlane, CVPixelBufferGetHeight,
    CVPixelBufferGetHeightOfPlane, CVPixelBufferGetWidth, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
    kCVImageBufferColorPrimariesKey, kCVImageBufferTransferFunctionKey, kCVImageBufferYCbCrMatrixKey,
    kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    kCVPixelFormatType_420YpCbCr10BiPlanarFullRange, kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange,
};
use objc2_foundation::{NSDictionary, NSNumber, NSString};

use super::frames::{Reading, open_asset, shown_at, start_as, video_track};
use super::{cm_time, file_url};
use crate::blend::{Gamut, Overlay, Planes, Transfer};
use crate::splice::Redraw;

const ENCODER_GIVE_UP: Duration = Duration::from_secs(20);
const SAME_FRAME_MS: f64 = 0.5;
const BITS_PER_PIXEL: f64 = 0.4;

pub fn redraw(job: &Redraw<'_>, overlay: &mut dyn FnMut(usize) -> Option<Overlay>) -> Result<(), String> {
    objc2::exception::catch(AssertUnwindSafe(|| autoreleasepool(|_| encode(job, overlay)))).unwrap_or_else(|exception| {
        let reason = exception.map(|exception| exception.to_string()).unwrap_or_default();
        Err(format!("hevc encoder: {reason}"))
    })
}

fn encode(job: &Redraw<'_>, overlay: &mut dyn FnMut(usize) -> Option<Overlay>) -> Result<(), String> {
    let first = *job.times_ms.first().ok_or("no frames to encode")?;
    let format = pixel_format(job.source, job.ten_bit)?;
    let reading = start_as(job.source, Some(format), job.from_ms)?;
    let mut writing: Option<Writing> = None;
    let mut images = Images { reading, from_ms: first, started: false, pending: None };
    for (at, &ms) in job.times_ms.iter().enumerate() {
        let image = images.next()?.ok_or("the video ended early")?;
        if at == 0 {
            writing = Some(Writing::start(job, &image, first)?);
        }
        if let Some(overlay) = overlay(at) {
            draw(&image, &overlay, job.ten_bit, is_full_range(format))?;
        }
        writing.as_ref().ok_or("the encoder did not start")?.append(&image, ms)?;
    }
    writing.ok_or("the encoder did not start")?.finish()
}

fn is_full_range(format: u32) -> bool {
    format == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange || format == kCVPixelFormatType_420YpCbCr10BiPlanarFullRange
}

fn pixel_format(path: &Path, ten_bit: bool) -> Result<u32, String> {
    let track = video_track(&open_asset(path), path)?;
    let full_range = unsafe { track.formatDescriptions() }.firstObject().is_some_and(|description| {
        let description: &CMFormatDescription = unsafe { &*std::ptr::from_ref::<AnyObject>(&description).cast() };
        unsafe { description.extension(kCMFormatDescriptionExtension_FullRangeVideo) }
            .and_then(|value| value.downcast::<CFBoolean>().ok())
            .is_some_and(|full| full.as_bool())
    });
    Ok(match (ten_bit, full_range) {
        (false, false) => kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        (false, true) => kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
        (true, false) => kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange,
        (true, true) => kCVPixelFormatType_420YpCbCr10BiPlanarFullRange,
    })
}

struct Images {
    reading: Reading,
    from_ms: f64,
    started: bool,
    pending: Option<(f64, CFRetained<CVImageBuffer>)>,
}

impl Images {
    fn read(&self) -> Result<Option<(f64, CFRetained<CVImageBuffer>)>, String> {
        let Some(sample) = self.reading.next_sample()? else { return Ok(None) };
        // fixme: placeholder copy
        let image = unsafe { sample.image_buffer() }.ok_or("the video returned a frame without pixels")?;
        Ok(Some((shown_at(&sample), image)))
    }

    fn next(&mut self) -> Result<Option<CFRetained<CVImageBuffer>>, String> {
        let mut frame = match self.pending.take() {
            Some(frame) => Some(frame),
            None => self.read()?,
        };
        if !self.started {
            self.started = true;
            while let Some(next) = self.read()? {
                if next.0 > self.from_ms + SAME_FRAME_MS {
                    self.pending = Some(next);
                    break;
                }
                frame = Some(next);
            }
        }
        Ok(frame.map(|(_, image)| image))
    }
}

fn attachment(image: &CVImageBuffer, key: &CFString) -> Option<Retained<NSString>> {
    let value = unsafe { CVBufferCopyAttachment(image, key, std::ptr::null_mut()) }?.downcast::<CFString>().ok()?;
    Some(NSString::from_str(&value.to_string()))
}

fn draw(image: &CVImageBuffer, overlay: &Overlay, ten_bit: bool, full_range: bool) -> Result<(), String> {
    let named = |key: &CFString| attachment(image, key).map(|name| name.to_string()).unwrap_or_default();
    let (gamut, transfer) = unsafe { (named(kCVImageBufferYCbCrMatrixKey), named(kCVImageBufferTransferFunctionKey)) };
    let gamut = match gamut.as_str() {
        name if name.contains("2020") => Gamut::Bt2020,
        name if name.contains("601") => Gamut::Bt601,
        "" if CVPixelBufferGetHeight(image) < 720 => Gamut::Bt601,
        _ => Gamut::Bt709,
    };
    let transfer = match transfer.as_str() {
        name if name.contains("HLG") => Transfer::Hlg,
        name if name.contains("2084") => Transfer::Pq,
        _ => Transfer::Sdr,
    };
    if unsafe { CVPixelBufferLockBaseAddress(image, CVPixelBufferLockFlags(0)) } != 0 {
        // fixme: placeholder copy
        return Err("the video frame's pixels could not be read".to_string());
    }
    let plane = |index: usize| {
        let stride = CVPixelBufferGetBytesPerRowOfPlane(image, index);
        let base = CVPixelBufferGetBaseAddressOfPlane(image, index).cast::<u8>();
        let bytes = stride * CVPixelBufferGetHeightOfPlane(image, index);
        (!base.is_null()).then(|| (unsafe { std::slice::from_raw_parts_mut(base, bytes) }, stride))
    };
    let drawn = plane(0).zip(plane(1)).map(|((luma, luma_stride), (chroma, chroma_stride))| {
        let planes = Planes { luma, luma_stride, chroma, chroma_stride, ten_bit, full_range, gamut, transfer };
        planes.draw(overlay);
    });
    unsafe { CVPixelBufferUnlockBaseAddress(image, CVPixelBufferLockFlags(0)) };
    // fixme: placeholder copy
    drawn.ok_or_else(|| "the video frame's pixels could not be read".to_string())
}

fn dictionary(entries: &[(&NSString, &AnyObject)]) -> Retained<NSDictionary<NSString, AnyObject>> {
    let (keys, values): (Vec<&NSString>, Vec<&AnyObject>) = entries.iter().copied().unzip();
    NSDictionary::from_slices(&keys, &values)
}

struct Writing {
    writer: Retained<AVAssetWriter>,
    input: Retained<AVAssetWriterInput>,
    adaptor: Retained<AVAssetWriterInputPixelBufferAdaptor>,
}

impl Writing {
    fn start(job: &Redraw<'_>, image: &CVImageBuffer, first_ms: f64) -> Result<Self, String> {
        let missing = "the hevc encoder is not available";
        let (width, height) = (CVPixelBufferGetWidth(image), CVPixelBufferGetHeight(image));
        if (width as u32, height as u32) != job.size {
            return Err(format!("the video's frames are {width}×{height}"));
        }
        let span = job.times_ms.last().unwrap_or(&first_ms) - first_ms;
        let rate = if span > 0.0 { (job.times_ms.len() - 1) as f64 * 1000.0 / span } else { 30.0 };
        let bitrate = NSNumber::new_f64(((width * height) as f64 * rate * BITS_PER_PIXEL).round());
        let profile = NSString::from_str(if job.ten_bit { "HEVC_Main10_AutoLevel" } else { "HEVC_Main_AutoLevel" });
        let no = NSNumber::new_bool(false);
        let compression = unsafe {
            dictionary(&[
                (AVVideoAverageBitRateKey.ok_or(missing)?, &bitrate),
                (AVVideoAllowFrameReorderingKey.ok_or(missing)?, &no),
                (AVVideoProfileLevelKey.ok_or(missing)?, &profile),
            ])
        };
        let (codec, wide, high) = (NSString::from_str("hvc1"), NSNumber::new_usize(width), NSNumber::new_usize(height));
        let mut settings: Vec<(&NSString, &AnyObject)> = unsafe {
            vec![
                (AVVideoCodecKey.ok_or(missing)?, &codec),
                (AVVideoWidthKey.ok_or(missing)?, &wide),
                (AVVideoHeightKey.ok_or(missing)?, &high),
                (AVVideoCompressionPropertiesKey.ok_or(missing)?, &compression),
            ]
        };
        let tags = unsafe {
            [kCVImageBufferColorPrimariesKey, kCVImageBufferTransferFunctionKey, kCVImageBufferYCbCrMatrixKey].map(|key| attachment(image, key))
        };
        let colors = match &tags {
            [Some(primaries), Some(transfer), Some(matrix)] => Some(unsafe {
                dictionary(&[
                    (AVVideoColorPrimariesKey.ok_or(missing)?, primaries),
                    (AVVideoTransferFunctionKey.ok_or(missing)?, transfer),
                    (AVVideoYCbCrMatrixKey.ok_or(missing)?, matrix),
                ])
            }),
            _ => None,
        };
        if let Some(colors) = &colors {
            settings.push((unsafe { AVVideoColorPropertiesKey }.ok_or(missing)?, colors));
        }
        let settings = dictionary(&settings);
        let _ = std::fs::remove_file(job.out);
        let writer = unsafe { AVAssetWriter::assetWriterWithURL_fileType_error(&file_url(job.out), AVFileTypeQuickTimeMovie.ok_or(missing)?) }
            .map_err(|error| error.localizedDescription().to_string())?;
        let input = unsafe { AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(AVMediaTypeVideo.ok_or(missing)?, Some(&settings)) };
        unsafe { input.setExpectsMediaDataInRealTime(false) };
        let adaptor = unsafe {
            AVAssetWriterInputPixelBufferAdaptor::assetWriterInputPixelBufferAdaptorWithAssetWriterInput_sourcePixelBufferAttributes(&input, None)
        };
        unsafe { writer.addInput(&input) };
        let writing = Self { writer, input, adaptor };
        if !unsafe { writing.writer.startWriting() } {
            return Err(writing.failure());
        }
        unsafe { writing.writer.startSessionAtSourceTime(cm_time(first_ms)) };
        Ok(writing)
    }

    fn append(&self, image: &CVImageBuffer, ms: f64) -> Result<(), String> {
        let began = Instant::now();
        while !unsafe { self.input.isReadyForMoreMediaData() } {
            if began.elapsed() > ENCODER_GIVE_UP {
                return Err("the hevc encoder stopped responding".to_string());
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        if unsafe { self.adaptor.appendPixelBuffer_withPresentationTime(image, cm_time(ms)) } { Ok(()) } else { Err(self.failure()) }
    }

    fn finish(self) -> Result<(), String> {
        unsafe { self.input.markAsFinished() };
        if unsafe { self.writer.finishWriting() } { Ok(()) } else { Err(self.failure()) }
    }

    fn failure(&self) -> String {
        let reason = unsafe { self.writer.error() }.map(|error| error.localizedDescription().to_string());
        format!("hevc encoder: {}", reason.unwrap_or_default())
    }
}
