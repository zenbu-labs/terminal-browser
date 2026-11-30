use std::path::{Path, PathBuf};

use crate::{Info, Player, Still};

pub mod protocol;
mod remote;

fn helper() -> Result<PathBuf, String> {
    std::env::var_os("PIXEL_VIDEO_HELPER").map(PathBuf::from).ok_or_else(|| {
        "PIXEL_VIDEO_HELPER is not set; it has to point at the pixel-video-helper binary from pixel's native package".to_string()
    })
}

pub fn open(path: &Path) -> Result<Box<dyn Player>, String> {
    remote::open(&helper()?, path)
}

pub fn info(path: &Path) -> Result<Info, String> {
    remote::info(&helper()?, path)
}

pub fn still(path: &Path, ms: f64, max_width: u32, max_height: u32, exact: bool) -> Result<Still, String> {
    remote::still(&helper()?, path, ms, max_width, max_height, exact)
}
