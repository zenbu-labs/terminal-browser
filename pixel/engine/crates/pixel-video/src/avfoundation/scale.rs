#![allow(unsafe_code, clippy::undocumented_unsafe_blocks)]

use std::ptr::NonNull;

use objc2::rc::Retained;
use objc2_core_foundation::{CFDictionary, CFRetained};
use objc2_core_video::{CVPixelBuffer, CVPixelBufferCreate, kCVPixelFormatType_32BGRA};
use objc2_video_toolbox::VTPixelTransferSession;

use super::iosurface_backed;

pub(super) struct Scaler {
    pub(super) size: (u32, u32),
    session: CFRetained<VTPixelTransferSession>,
    scaled: CFRetained<CVPixelBuffer>,
}

impl Scaler {
    pub(super) fn new(size: (u32, u32)) -> Option<Scaler> {
        let mut session = std::ptr::null_mut();
        unsafe { VTPixelTransferSession::create(None, NonNull::from(&mut session)) };
        let session = unsafe { CFRetained::from_raw(NonNull::new(session)?) };
        let attributes = iosurface_backed();
        let attributes: &CFDictionary = unsafe { &*Retained::as_ptr(&attributes).cast() };
        let mut scaled = std::ptr::null_mut();
        unsafe {
            CVPixelBufferCreate(None, size.0 as usize, size.1 as usize, kCVPixelFormatType_32BGRA, Some(attributes), NonNull::from(&mut scaled))
        };
        let scaled = unsafe { CFRetained::from_raw(NonNull::new(scaled)?) };
        Some(Scaler { size, session, scaled })
    }

    pub(super) fn scale(&self, frame: &CVPixelBuffer) -> Option<CFRetained<CVPixelBuffer>> {
        let status = unsafe { self.session.transfer_image(frame, &self.scaled) };
        (status == 0).then(|| self.scaled.clone())
    }
}

impl Drop for Scaler {
    fn drop(&mut self) {
        unsafe { self.session.invalidate() };
    }
}
