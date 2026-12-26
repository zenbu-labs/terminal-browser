#![allow(unsafe_code, clippy::undocumented_unsafe_blocks)]

use napi_derive::napi;
use std::ffi::c_void;

#[repr(C)]
struct Point {
    x: f64,
    y: f64,
}

#[repr(C)]
struct Rect {
    origin: Point,
    width: f64,
    height: f64,
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(value: *const c_void);
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGGetActiveDisplayList(max: u32, ids: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(display: u32) -> Rect;
    fn CGEventCreate(source: *const c_void) -> *const c_void;
    fn CGEventGetLocation(event: *const c_void) -> Point;
    fn CGDisplayCopyDisplayMode(display: u32) -> *const c_void;
    fn CGDisplayModeGetRefreshRate(mode: *const c_void) -> f64;
    fn CGDisplayModeGetWidth(mode: *const c_void) -> usize;
    fn CGDisplayModeGetPixelWidth(mode: *const c_void) -> usize;
    fn CGDisplayModeRelease(mode: *const c_void);
}

#[napi(object)]
pub struct Display {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub hz: f64,
    pub scale: f64,
}

#[napi]
pub fn cursor_position() -> Option<Vec<f64>> {
    unsafe {
        let event = CGEventCreate(std::ptr::null());
        if event.is_null() {
            return None;
        }
        let point = CGEventGetLocation(event);
        CFRelease(event);
        Some(vec![point.x, point.y])
    }
}

#[napi]
pub fn active_displays() -> Vec<Display> {
    let mut ids = [0; 32];
    let mut count = 0;
    let mut displays = Vec::new();
    unsafe {
        if CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) != 0 {
            return displays;
        }
        for &id in &ids[..count as usize] {
            let mode = CGDisplayCopyDisplayMode(id);
            if mode.is_null() {
                continue;
            }
            let hz = CGDisplayModeGetRefreshRate(mode);
            let width = CGDisplayModeGetWidth(mode);
            let pixels = CGDisplayModeGetPixelWidth(mode);
            CGDisplayModeRelease(mode);
            let bounds = CGDisplayBounds(id);
            displays.push(Display {
                x: bounds.origin.x,
                y: bounds.origin.y,
                width: bounds.width,
                height: bounds.height,
                hz,
                scale: (pixels as f64 / width.max(1) as f64).max(1.0),
            });
        }
    }
    displays
}
