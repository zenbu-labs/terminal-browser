#![allow(unsafe_code)]

use std::ffi::c_void;
use std::os::unix::fs::MetadataExt;

use super::{Display, Rect};
use crate::terminal::SessionEnv;

type Ref = *const c_void;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Point {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Area {
    origin: Point,
    width: f64,
    height: f64,
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(value: Ref);
    fn CFArrayGetCount(array: Ref) -> isize;
    fn CFArrayGetValueAtIndex(array: Ref, index: isize) -> Ref;
    fn CFDictionaryGetValue(dictionary: Ref, key: Ref) -> Ref;
    fn CFNumberGetValue(number: Ref, kind: isize, value: *mut c_void) -> u8;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    static kCGWindowOwnerPID: Ref;
    static kCGWindowLayer: Ref;
    static kCGWindowBounds: Ref;
    fn CGGetActiveDisplayList(max: u32, ids: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(display: u32) -> Area;
    fn CGEventCreate(source: Ref) -> Ref;
    fn CGEventGetLocation(event: Ref) -> Point;
    fn CGDisplayCopyDisplayMode(display: u32) -> Ref;
    fn CGDisplayModeGetRefreshRate(mode: Ref) -> f64;
    fn CGDisplayModeGetWidth(mode: Ref) -> usize;
    fn CGDisplayModeGetPixelWidth(mode: Ref) -> usize;
    fn CGDisplayModeRelease(mode: Ref);
    fn CGWindowListCopyWindowInfo(options: u32, relative_to: u32) -> Ref;
    fn CGRectMakeWithDictionaryRepresentation(dictionary: Ref, rect: *mut Area) -> bool;
}

const ON_SCREEN_ONLY: u32 = 1;
const WITHOUT_DESKTOP: u32 = 1 << 4;
const SINT32: isize = 3;

impl From<Area> for Rect {
    fn from(area: Area) -> Self {
        Self { x: area.origin.x, y: area.origin.y, width: area.width, height: area.height }
    }
}

pub fn displays(_: &SessionEnv) -> Vec<Display> {
    let mut ids = [0; 32];
    let mut count = 0;
    // SAFETY: ids has room for the maximum passed, and count is written before it is read.
    if unsafe { CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) } != 0 {
        return Vec::new();
    }
    ids[..count as usize].iter().filter_map(|&id| display(id)).collect()
}

fn display(id: u32) -> Option<Display> {
    // SAFETY: id comes from the display list; the mode is checked for null and released once after its last use.
    unsafe {
        let mode = CGDisplayCopyDisplayMode(id);
        if mode.is_null() {
            return None;
        }
        let (hz, width, pixels) = (CGDisplayModeGetRefreshRate(mode), CGDisplayModeGetWidth(mode), CGDisplayModeGetPixelWidth(mode));
        CGDisplayModeRelease(mode);
        Some(Display { bounds: CGDisplayBounds(id).into(), scale: (pixels as f64 / width.max(1) as f64).max(1.0), hz })
    }
}

pub fn place(tty: Option<&str>) -> Option<Rect> {
    front_window(&ancestors(&processes_on(tty))).or_else(cursor)
}

pub fn only_window(tty: Option<&str>) -> Option<Rect> {
    let windows = windows_of(&ancestors(&processes_on(tty)));
    match windows.as_slice() {
        [window] => Some(*window),
        _ => None,
    }
}

fn cursor() -> Option<Rect> {
    // SAFETY: the event is checked for null and released once after its last use.
    unsafe {
        let event = CGEventCreate(std::ptr::null());
        if event.is_null() {
            return None;
        }
        let Point { x, y } = CGEventGetLocation(event);
        CFRelease(event);
        Some(Rect { x, y, width: 1.0, height: 1.0 })
    }
}

fn front_window(owners: &[i32]) -> Option<Rect> {
    windows_of(owners).into_iter().next()
}

fn windows_of(owners: &[i32]) -> Vec<Rect> {
    // SAFETY: takes no pointers and returns an array this function owns, or null.
    let windows = unsafe { CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | WITHOUT_DESKTOP, 0) };
    if windows.is_null() {
        return Vec::new();
    }
    // SAFETY: windows is a live array of dictionaries, read within its bounds.
    let count = unsafe { CFArrayGetCount(windows) };
    // SAFETY: i is within the array, and each dictionary lives as long as the array.
    let found = (0..count).filter_map(|i| window_of(unsafe { CFArrayGetValueAtIndex(windows, i) }, owners)).collect();
    // SAFETY: windows is owned here and not used again.
    unsafe { CFRelease(windows) };
    found
}

fn window_of(window: Ref, owners: &[i32]) -> Option<Rect> {
    let number = |key: Ref| {
        let mut value = 0i32;
        // SAFETY: window is a live dictionary, and a found value is a number read into an i32.
        unsafe {
            let number = CFDictionaryGetValue(window, key);
            (!number.is_null() && CFNumberGetValue(number, SINT32, (&raw mut value).cast()) != 0).then_some(value)
        }
    };
    // SAFETY: the keys are constants the framework exports.
    let (layer, owner, bounds) = unsafe { (kCGWindowLayer, kCGWindowOwnerPID, kCGWindowBounds) };
    if number(layer)? != 0 || !owners.contains(&number(owner)?) {
        return None;
    }
    let mut area = Area::default();
    // SAFETY: a found value is the dictionary form of a rectangle, written into area.
    let read = unsafe {
        let bounds = CFDictionaryGetValue(window, bounds);
        !bounds.is_null() && CGRectMakeWithDictionaryRepresentation(bounds, &mut area)
    };
    (read && area.width > 0.0 && area.height > 0.0).then(|| area.into())
}

const TTY_ONLY: u32 = 3;
const SHORT_INFO: i32 = 13;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct ShortInfo {
    pid: u32,
    parent: u32,
    rest: [u32; 14],
}

fn processes_on(tty: Option<&str>) -> Vec<i32> {
    let own = std::process::id() as i32;
    let Some(device) = tty.and_then(|path| std::fs::metadata(path).ok()).map(|tty| tty.rdev() as u32) else { return vec![own] };
    let mut pids = [0i32; 256];
    // SAFETY: the buffer's size in bytes is passed alongside it.
    let bytes = unsafe { libc::proc_listpids(TTY_ONLY, device, pids.as_mut_ptr().cast(), size_of_val(&pids) as i32) };
    let count = usize::try_from(bytes).unwrap_or(0) / size_of::<i32>();
    let found: Vec<i32> = pids[..count].iter().copied().filter(|&pid| pid > 0).collect();
    if found.is_empty() { vec![own] } else { found }
}

fn ancestors(pids: &[i32]) -> Vec<i32> {
    let mut found = Vec::new();
    for &pid in pids {
        let mut at = pid;
        while at > 1 && !found.contains(&at) {
            found.push(at);
            at = parent(at).unwrap_or(0);
        }
    }
    found
}

fn parent(pid: i32) -> Option<i32> {
    let mut info = ShortInfo::default();
    let size = size_of::<ShortInfo>() as i32;
    // SAFETY: info is the 64 byte structure this flavor fills, and its size is passed alongside it.
    let read = unsafe { libc::proc_pidinfo(pid, SHORT_INFO, 0, (&raw mut info).cast(), size) };
    (read == size).then_some(info.parent as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_process_chain_reaches_its_parent() {
        let own = std::process::id() as i32;
        let chain = ancestors(&[own]);
        assert_eq!(chain[0], own);
        assert_eq!(chain[1], std::os::unix::process::parent_id() as i32);
    }

    #[test]
    fn a_window_that_nothing_here_owns_is_not_found() {
        assert_eq!(front_window(&[]), None);
    }
}
