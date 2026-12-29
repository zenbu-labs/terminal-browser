#![allow(unsafe_code, clippy::undocumented_unsafe_blocks)]

use napi::{Error, Result};
use napi_derive::napi;
use std::ffi::{CString, c_char};

unsafe extern "C" {
    fn channel_open(name: *const c_char, ports: *mut u32) -> i32;
    fn channel_close(port: u32);
    fn channel_send(name: *const c_char, handle: usize) -> i32;
    fn channel_receive(port: u32) -> usize;
    fn channel_release(handle: usize);
}

fn name(value: String) -> Result<CString> {
    CString::new(value).map_err(|_| Error::from_reason("invalid channel name"))
}

#[napi]
pub fn open_frame_channel(service: String) -> Result<Vec<u32>> {
    let mut ports = [0; 2];
    if unsafe { channel_open(name(service)?.as_ptr(), ports.as_mut_ptr()) } != 0 {
        return Err(Error::from_reason("cannot create frame channel"));
    }
    Ok(ports.to_vec())
}

#[napi]
pub fn close_frame_channel(port: u32) {
    unsafe { channel_close(port) }
}

#[napi]
pub fn send_frame(service: String, handle: f64) -> Result<bool> {
    Ok(unsafe { channel_send(name(service)?.as_ptr(), handle as usize) } == 0)
}

#[napi]
pub fn receive_frame(port: u32) -> f64 {
    unsafe { channel_receive(port) as f64 }
}

#[napi]
pub fn release_frame(handle: f64) {
    unsafe { channel_release(handle as usize) }
}
