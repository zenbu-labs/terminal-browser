use std::fs::File;
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Arc;

use gif::DisposalMethod;

use crate::{Info, Player, Still, fit_inside};

mod player;
#[cfg(test)]
mod tests;

const SHORTEST_DELAY: u16 = 2;
const DEFAULT_DELAY: u16 = 10;
const MAX_CANVAS_BYTES: u64 = 512 * 1024 * 1024;

pub fn is_gif(path: &Path) -> bool {
    let mut signature = [0u8; 6];
    File::open(path).and_then(|mut file| file.read_exact(&mut signature)).is_ok() && matches!(&signature, b"GIF87a" | b"GIF89a")
}

pub(crate) struct Index {
    pub width: u32,
    pub height: u32,
    pub duration_us: u64,
    header: Vec<u8>,
    offsets: Vec<u64>,
    starts_us: Vec<u64>,
}

struct Scan {
    reader: BufReader<File>,
    at: u64,
}

impl Scan {
    fn bytes<const N: usize>(&mut self) -> Option<[u8; N]> {
        let mut bytes = [0u8; N];
        self.reader.read_exact(&mut bytes).ok()?;
        self.at += N as u64;
        Some(bytes)
    }

    fn skip(&mut self, count: u64) -> Option<()> {
        self.reader.seek_relative(count as i64).ok()?;
        self.at += count;
        Some(())
    }

    fn skip_blocks(&mut self) -> Option<()> {
        loop {
            let [length] = self.bytes()?;
            if length == 0 {
                return Some(());
            }
            self.skip(u64::from(length))?;
        }
    }

    fn frame(&mut self) -> Option<(u64, u16)> {
        let mut control: Option<(u64, u16)> = None;
        loop {
            let at = self.at;
            match self.bytes()? {
                [0x21] => {
                    let [label] = self.bytes()?;
                    if label == 0xF9 {
                        let [size, _, low, high] = self.bytes()?;
                        self.skip(u64::from(size).saturating_sub(3))?;
                        control = Some((control.map_or(at, |(first, _)| first), u16::from_le_bytes([low, high])));
                    }
                    self.skip_blocks()?;
                }
                [0x2C] => {
                    let descriptor: [u8; 9] = self.bytes()?;
                    self.skip(palette_bytes(descriptor[8]) + 1)?;
                    self.skip_blocks()?;
                    return Some(control.unwrap_or((at, 0)));
                }
                _ => return None,
            }
        }
    }
}

fn palette_bytes(flags: u8) -> u64 {
    if flags & 0x80 == 0 { 0 } else { 3 << ((flags & 7) + 1) }
}

impl Index {
    pub fn open(path: &Path) -> Result<Self, String> {
        let describe = |problem: &str| format!("{}: {problem}", path.display());
        let file = File::open(path).map_err(|error| describe(&error.to_string()))?;
        let mut scan = Scan { reader: BufReader::new(file), at: 0 };
        // fixme: placeholder copy
        let screen: [u8; 13] = scan.bytes().ok_or_else(|| describe("this GIF file is cut short"))?;
        let palette = palette_bytes(screen[10]);
        let mut header = screen.to_vec();
        header.resize(screen.len() + palette as usize, 0);
        // fixme: placeholder copy
        scan.reader.read_exact(&mut header[screen.len()..]).map_err(|_| describe("this GIF file is cut short"))?;
        scan.at += palette;
        let width = u32::from(u16::from_le_bytes([screen[6], screen[7]]));
        let height = u32::from(u16::from_le_bytes([screen[8], screen[9]]));
        if width == 0 || height == 0 || u64::from(width) * u64::from(height) * 4 > MAX_CANVAS_BYTES {
            // fixme: placeholder copy
            return Err(describe(&format!("this GIF is {width} by {height} pixels, which pixel can't play")));
        }
        let mut offsets = Vec::new();
        let mut starts_us = Vec::new();
        let mut duration_us = 0u64;
        while let Some((offset, delay)) = scan.frame() {
            offsets.push(offset);
            starts_us.push(duration_us);
            duration_us += u64::from(if delay < SHORTEST_DELAY { DEFAULT_DELAY } else { delay }) * 10_000;
        }
        if offsets.is_empty() {
            // fixme: placeholder copy
            return Err(describe("this GIF file has no frames"));
        }
        Ok(Self { width, height, duration_us, header, offsets, starts_us })
    }

    pub fn frames(&self) -> usize {
        self.offsets.len()
    }

    pub fn start_us(&self, frame: usize) -> u64 {
        self.starts_us[frame]
    }

    pub fn frame_at(&self, us: u64) -> usize {
        self.starts_us.partition_point(|&start| start <= us).saturating_sub(1)
    }

    pub fn canvas_bytes(&self) -> usize {
        self.width as usize * self.height as usize * 4
    }

    pub fn info(&self) -> Info {
        Info {
            duration_ms: self.duration_us as f64 / 1000.0,
            width: self.width,
            height: self.height,
            frame_rate: self.frames() as f64 * 1e6 / self.duration_us as f64,
            has_audio: false,
            rotation: 0,
        }
    }
}

type Stream = std::io::Chain<Cursor<Vec<u8>>, File>;

enum Leftover {
    Nothing,
    Clear { left: usize, top: usize, width: usize, height: usize },
    Restore { left: usize, top: usize, width: usize, height: usize, saved: Vec<u8> },
}

pub(crate) struct Reader {
    index: Arc<Index>,
    decoder: gif::Decoder<Stream>,
    canvas: Vec<u8>,
    leftover: Leftover,
    next: usize,
}

impl Reader {
    pub fn open(path: &Path, index: Arc<Index>, first: usize, before_first: Option<Vec<u8>>) -> Result<Self, String> {
        let describe = |error: &dyn std::fmt::Display| format!("{}: {error}", path.display());
        let mut file = File::open(path).map_err(|error| describe(&error))?;
        file.seek(SeekFrom::Start(index.offsets[first])).map_err(|error| describe(&error))?;
        let mut options = gif::DecodeOptions::new();
        options.set_color_output(gif::ColorOutput::RGBA);
        let decoder = options.read_info(Cursor::new(index.header.clone()).chain(file)).map_err(|error| describe(&error))?;
        let canvas = before_first.unwrap_or_else(|| vec![0; index.canvas_bytes()]);
        Ok(Self { index, decoder, canvas, leftover: Leftover::Nothing, next: first })
    }

    pub fn position(&self) -> usize {
        self.next
    }

    pub fn shown(&self) -> &[u8] {
        &self.canvas
    }

    pub fn before_next(&mut self) -> &[u8] {
        let row = self.index.width as usize * 4;
        match std::mem::replace(&mut self.leftover, Leftover::Nothing) {
            Leftover::Nothing => {}
            Leftover::Clear { left, top, width, height } => {
                for y in top..top + height {
                    self.canvas[y * row + left * 4..][..width * 4].fill(0);
                }
            }
            Leftover::Restore { left, top, width, height, saved } => {
                for (y, kept) in (top..top + height).zip(saved.chunks_exact(width * 4)) {
                    self.canvas[y * row + left * 4..][..width * 4].copy_from_slice(kept);
                }
            }
        }
        &self.canvas
    }

    pub fn advance(&mut self) -> Result<(), String> {
        self.before_next();
        // fixme: placeholder copy
        let frame = match self.decoder.read_next_frame() {
            Ok(Some(frame)) => frame,
            Ok(None) => return Err(format!("frame {} of this GIF could not be read", self.next)),
            Err(error) => return Err(format!("frame {} of this GIF could not be read: {error}", self.next)),
        };
        let (canvas_width, canvas_height) = (self.index.width as usize, self.index.height as usize);
        let (left, top) = (usize::from(frame.left).min(canvas_width), usize::from(frame.top).min(canvas_height));
        let width = usize::from(frame.width).min(canvas_width - left);
        let height = usize::from(frame.height).min(canvas_height - top);
        let row = canvas_width * 4;
        self.leftover = match frame.dispose {
            _ if width == 0 || height == 0 => Leftover::Nothing,
            DisposalMethod::Background => Leftover::Clear { left, top, width, height },
            DisposalMethod::Previous => {
                let mut saved = Vec::with_capacity(width * height * 4);
                for y in top..top + height {
                    saved.extend_from_slice(&self.canvas[y * row + left * 4..][..width * 4]);
                }
                Leftover::Restore { left, top, width, height, saved }
            }
            DisposalMethod::Any | DisposalMethod::Keep => Leftover::Nothing,
        };
        let source_row = usize::from(frame.width) * 4;
        if source_row > 0 {
            for (y, pixels) in frame.buffer.chunks_exact(source_row).take(height).enumerate() {
                let target = &mut self.canvas[(top + y) * row + left * 4..][..width * 4];
                for (out, pixel) in target.chunks_exact_mut(4).zip(pixels.chunks_exact(4)) {
                    if pixel[3] != 0 {
                        out.copy_from_slice(pixel);
                    }
                }
            }
        }
        self.next += 1;
        Ok(())
    }
}

pub(crate) fn scale_to_bgra(rgba: &[u8], (width, height): (usize, usize), (out_width, out_height): (usize, usize), bgra: &mut Vec<u8>) {
    bgra.resize(out_width * out_height * 4, 0);
    if (width, height) == (out_width, out_height) {
        for (out, pixel) in bgra.chunks_exact_mut(4).zip(rgba.chunks_exact(4)) {
            out.copy_from_slice(&[pixel[2], pixel[1], pixel[0], pixel[3]]);
        }
        return;
    }
    let spans = |from: usize, to: usize| -> Vec<(usize, usize)> {
        (0..to)
            .map(|at| {
                let start = at * from / to;
                (start, ((at + 1) * from / to).max(start + 1).min(from))
            })
            .collect()
    };
    let columns = spans(width, out_width);
    for ((top, bottom), out_row) in spans(height, out_height).into_iter().zip(bgra.chunks_exact_mut(out_width * 4)) {
        for (&(left, right), out) in columns.iter().zip(out_row.chunks_exact_mut(4)) {
            let mut sum = [0u32; 4];
            for y in top..bottom {
                for pixel in rgba[(y * width + left) * 4..(y * width + right) * 4].chunks_exact(4) {
                    for (total, &channel) in sum.iter_mut().zip(pixel) {
                        *total += u32::from(channel);
                    }
                }
            }
            let count = ((bottom - top) * (right - left)) as u32;
            let mean = |total: u32| ((total + count / 2) / count) as u8;
            out.copy_from_slice(&[mean(sum[2]), mean(sum[1]), mean(sum[0]), mean(sum[3])]);
        }
    }
}

pub fn open(path: &Path) -> Result<Box<dyn Player>, String> {
    player::open(path)
}

pub fn info(path: &Path) -> Result<Info, String> {
    Index::open(path).map(|index| index.info())
}

pub fn still(path: &Path, ms: f64, max_width: u32, max_height: u32) -> Result<Still, String> {
    let index = Arc::new(Index::open(path)?);
    let target = index.frame_at((ms * 1000.0) as u64);
    let mut reader = Reader::open(path, index.clone(), 0, None)?;
    while reader.position() <= target {
        reader.advance()?;
    }
    let (width, height) = fit_inside(index.width, index.height, max_width, max_height);
    let mut bgra = Vec::new();
    scale_to_bgra(reader.shown(), (index.width as usize, index.height as usize), (width as usize, height as usize), &mut bgra);
    Ok(Still { width, height, bgra })
}

pub fn frame_times(path: &Path) -> Result<Vec<f64>, String> {
    Index::open(path).map(|index| index.starts_us.iter().map(|&us| us as f64 / 1000.0).collect())
}

pub struct Frames {
    index: Arc<Index>,
    reader: Reader,
    first: usize,
    failed: bool,
}

pub fn frames(path: &Path, from_ms: f64) -> Result<Frames, String> {
    let index = Arc::new(Index::open(path)?);
    let first = index.frame_at((from_ms * 1000.0) as u64);
    let reader = Reader::open(path, index.clone(), 0, None)?;
    Ok(Frames { index, reader, first, failed: false })
}

impl Iterator for Frames {
    type Item = Result<(f64, Still), String>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if self.failed || self.reader.position() >= self.index.frames() {
                return None;
            }
            if let Err(error) = self.reader.advance() {
                self.failed = true;
                return Some(Err(error));
            }
            let frame = self.reader.position() - 1;
            if frame < self.first {
                continue;
            }
            let (width, height) = (self.index.width, self.index.height);
            let mut bgra = Vec::new();
            scale_to_bgra(self.reader.shown(), (width as usize, height as usize), (width as usize, height as usize), &mut bgra);
            return Some(Ok((self.index.start_us(frame) as f64 / 1000.0, Still { width, height, bgra })));
        }
    }
}
