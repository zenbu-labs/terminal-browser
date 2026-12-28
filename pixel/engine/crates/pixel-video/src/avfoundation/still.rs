#![allow(unsafe_code, clippy::undocumented_unsafe_blocks)]

use std::path::Path;

use objc2_av_foundation::{AVAssetImageGenerator, AVMediaTypeVideo, AVURLAsset};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGBitmapInfo, CGColorSpaceCreateDeviceRGB, CGContext, CGImage, CGImageAlphaInfo,
};
use objc2_core_media::{kCMTimePositiveInfinity, kCMTimeZero};

use super::{cm_time, file_url, ms_of};
use crate::Still;

pub fn still(path: &Path, ms: f64, max_width: u32, max_height: u32, exact: bool) -> Result<Still, String> {
    let asset = unsafe { AVURLAsset::URLAssetWithURL_options(&file_url(path), None) };
    let ms = ms.max(first_shown_ms(&asset));
    let generator = unsafe { AVAssetImageGenerator::assetImageGeneratorWithAsset(&asset) };
    let tolerance = if exact { unsafe { kCMTimeZero } } else { unsafe { kCMTimePositiveInfinity } };
    unsafe {
        generator.setAppliesPreferredTrackTransform(true);
        generator.setRequestedTimeToleranceBefore(tolerance);
        generator.setRequestedTimeToleranceAfter(tolerance);
        generator.setMaximumSize(CGSize::new(f64::from(max_width), f64::from(max_height)));
    }
    let image = unsafe { generator.copyCGImageAtTime_actualTime_error(cm_time(ms), std::ptr::null_mut()) }
        .map_err(|error| error.localizedDescription().to_string())?;
    let width = CGImage::width(Some(&image));
    let height = CGImage::height(Some(&image));
    let mut bgra = vec![0u8; width * height * 4];
    let space = CGColorSpaceCreateDeviceRGB();
    let info = CGImageAlphaInfo::NoneSkipFirst.0 | CGBitmapInfo::ByteOrder32Little.0;
    let context = unsafe {
        CGBitmapContextCreate(bgra.as_mut_ptr().cast(), width, height, 8, width * 4, space.as_deref(), info)
    }
    .ok_or_else(|| "could not create a bitmap for the still".to_string())?;
    CGContext::draw_image(
        Some(&context),
        CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(width as f64, height as f64)),
        Some(&image),
    );
    drop(context);
    for px in bgra.chunks_exact_mut(4) {
        px[3] = 255;
    }
    Ok(Still { width: width as u32, height: height as u32, bgra })
}

fn first_shown_ms(asset: &AVURLAsset) -> f64 {
    let Some(track) = unsafe { AVMediaTypeVideo }.and_then(|kind| unsafe { asset.tracksWithMediaType(kind) }.firstObject()) else {
        return 0.0;
    };
    unsafe { track.segments() }
        .iter()
        .find(|segment| !unsafe { segment.isEmpty() })
        .map_or(0.0, |segment| ms_of(unsafe { segment.timeMapping() }.target.start))
}
