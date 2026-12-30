use std::fs::{self, File, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::ops::Range;
use std::os::unix::fs::{DirBuilderExt, FileExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use crate::blend::Overlay;
use crate::boxes::{self, boxes, child, read_u32, read_u64};
use crate::sps::{self, Color};

const NAL_IDR: u8 = 5;
const SAME_LENGTH_MS: f64 = 5.0;
const HEVC_IRAP: Range<u8> = 16..24;
const HEVC_CRA: u8 = 21;
const HEVC_BLA_WITHOUT_LEADING: u8 = 18;
const NAL_LENGTH_SIZE: usize = 4;
const PER_SAMPLE_TABLES: [&[u8; 4]; 11] =
    [b"stsd", b"stts", b"ctts", b"cslg", b"stss", b"stps", b"stsc", b"stsz", b"stco", b"co64", b"sdtp"];
const SAMPLE_GROUPS: [&[u8; 4]; 2] = [b"sbgp", b"sgpd"];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Codec {
    H264,
    Hevc { ten_bit: bool },
}

#[derive(Clone)]
struct Sample {
    offset: u64,
    len: u32,
    decode: i64,
    shown: i64,
    duration: u32,
    sync: bool,
    description: u32,
}

#[derive(Clone, Copy)]
struct Entry {
    at: usize,
    leading: usize,
}

pub struct Scratch(PathBuf);

impl Scratch {
    pub fn beside(out: &Path) -> std::io::Result<Self> {
        static MADE: AtomicU32 = AtomicU32::new(0);
        let name = format!(".encoding-{}-{}", std::process::id(), MADE.fetch_add(1, Ordering::Relaxed));
        let dir = out.with_file_name(name);
        fs::DirBuilder::new().mode(0o700).create(&dir)?;
        Ok(Self(dir))
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub struct Track {
    file: File,
    moov: Vec<u8>,
    moov_at: u64,
    samples: Vec<Sample>,
    shown_order: Vec<i64>,
    chunk_starts: Vec<usize>,
    hidden_before: usize,
    frames: usize,
    lengths_ms: (f64, f64),
    open_ended_hold: Option<u32>,
    pub codec: Codec,
    pub width: u32,
    pub height: u32,
    pub rotation: u32,
    pub color: Color,
}

pub struct NewSample {
    pub bytes: Vec<u8>,
    pub sync: bool,
}

pub struct Redraw<'a> {
    pub source: &'a Path,
    pub out: &'a Path,
    pub from_ms: f64,
    pub times_ms: &'a [f64],
    pub ten_bit: bool,
    pub size: (u32, u32),
}

pub struct Group {
    pub frames: Range<usize>,
    pub read_from: usize,
    resumes_at: Option<usize>,
}

pub struct Replacement {
    pub group: Group,
    pub samples: Vec<NewSample>,
    pub config: Vec<u8>,
}

pub fn redraw(job: &Redraw<'_>, overlay: &mut dyn FnMut(usize) -> Option<Overlay>) -> Result<(Vec<NewSample>, Vec<u8>), String> {
    crate::platform::redraw(job, overlay)?;
    // fixme: placeholder copy
    let encoded = read_encoded(job.out).filter(|(samples, _)| samples.len() == job.times_ms.len()).ok_or("the encoded frames could not be read")?;
    fs::remove_file(job.out).map_err(|error| format!("{}: {error}", job.out.display()))?;
    Ok(encoded)
}

fn read_encoded(path: &Path) -> Option<(Vec<NewSample>, Vec<u8>)> {
    let file = File::open(path).ok()?;
    let (_, moov) = movie_box(&file)?;
    let trak = boxes(child(&moov, b"moov")?).find(|(kind, trak)| kind == b"trak" && boxes::is_video(trak)).map(|(_, trak)| trak)?;
    let stbl = child(child(child(trak, b"mdia")?, b"minf")?, b"stbl")?;
    let config = child(only_entry(child(stbl, b"stsd")?)?.get(VIDEO_ENTRY_FIELDS..)?, b"hvcC")?.to_vec();
    let (samples, _) = read_samples(stbl)?;
    if samples.windows(2).any(|pair| pair[0].shown >= pair[1].shown) {
        return None;
    }
    let samples = samples
        .iter()
        .map(|sample| {
            let mut bytes = vec![0; sample.len as usize];
            file.read_exact_at(&mut bytes, sample.offset).ok()?;
            Some(NewSample { bytes, sync: sample.sync })
        })
        .collect::<Option<_>>()?;
    Some((samples, config))
}

pub fn avc_config(sps: &[u8], pps: &[u8]) -> Option<Vec<u8>> {
    let mut avcc = vec![1, *sps.get(1)?, *sps.get(2)?, *sps.get(3)?, 0xff, 0xe1];
    avcc.extend_from_slice(&(sps.len() as u16).to_be_bytes());
    avcc.extend_from_slice(sps);
    avcc.push(1);
    avcc.extend_from_slice(&(pps.len() as u16).to_be_bytes());
    avcc.extend_from_slice(pps);
    if matches!(sps[1], 100 | 110 | 122 | 144) {
        avcc.extend_from_slice(&[0xfd, 0xf8, 0xf8, 0]);
    }
    Some(avcc)
}

impl Track {
    pub fn open(path: &Path, times_ms: &[f64]) -> Option<Self> {
        let file = File::open(path).ok()?;
        let (moov_at, moov) = movie_box(&file)?;
        let body = child(&moov, b"moov")?;
        if child(body, b"mvex").is_some() {
            return None;
        }
        let tracks: Vec<&[u8]> = boxes(body).filter(|(kind, trak)| kind == b"trak" && boxes::is_video(trak)).map(|(_, trak)| trak).collect();
        let &[trak] = tracks.as_slice() else { return None };
        let rotation = rotation_of(child(trak, b"tkhd")?)?;
        let mdia = child(trak, b"mdia")?;
        let stbl = child(child(mdia, b"minf")?, b"stbl")?;
        let entry = only_entry(child(stbl, b"stsd")?)?;
        let (codec, width, height, color) = readable_entry(entry)?;
        let timescale = boxes::timescale(child(mdia, b"mdhd")?)?;
        let (samples, chunk_starts) = read_samples(stbl)?;
        let mut shown_order: Vec<i64> = samples.iter().map(|sample| sample.shown).collect();
        shown_order.sort_unstable();
        if shown_order.is_empty() || shown_order.windows(2).any(|pair| pair[0] == pair[1]) {
            return None;
        }
        let (delay_ms, listed_start) = timeline_start(&moov, trak)?;
        let start = listed_start.unwrap_or(0);
        let hidden_before = shown_order.partition_point(|&shown| shown <= start).saturating_sub(1);
        let to_ms = |shown: i64| delay_ms + (shown - start).max(0) as f64 * 1000.0 / f64::from(timescale);
        let on_timeline = shown_order.get(hidden_before..hidden_before + times_ms.len())?;
        if on_timeline.iter().zip(times_ms).any(|(&shown, &ms)| (to_ms(shown) - ms).abs() > 1.0) {
            return None;
        }
        let frames = times_ms.len();
        let mvhd = child(body, b"mvhd")?;
        let movie_timescale = f64::from(boxes::timescale(mvhd)?);
        let track_ms = length_at(child(trak, b"tkhd")?, 20, 28)? as f64 * 1000.0 / movie_timescale;
        let movie_ms = length_at(mvhd, 16, 24)? as f64 * 1000.0 / movie_timescale;
        let last_frame_ms = *times_ms.last()?;
        let open_ended_hold = if listed_start.is_none() { samples.iter().max_by_key(|sample| sample.shown).map(|sample| sample.duration) } else { None };
        let hold_ms = f64::from(open_ended_hold.unwrap_or(0)) * 1000.0 / f64::from(timescale);
        let lengths_ms = (last_frame_ms, movie_ms.max(track_ms).max(last_frame_ms + hold_ms));
        Some(Self { file, samples, shown_order, chunk_starts, hidden_before, frames, lengths_ms, open_ended_hold, codec, width, height, rotation, color, moov, moov_at })
    }

    pub fn lasts(&self, ms: u64) -> bool {
        let (last_frame, end) = self.lengths_ms;
        (last_frame..=end + SAME_LENGTH_MS).contains(&(ms as f64))
    }

    pub fn shown_size(&self) -> (u32, u32) {
        if self.rotation % 180 == 90 { (self.height, self.width) } else { (self.width, self.height) }
    }

    pub fn groups_with(&self, frames: &[usize]) -> Option<Vec<Group>> {
        let entries = self.entries();
        let mut groups: Vec<Group> = Vec::new();
        for &frame in frames {
            if groups.last().is_some_and(|group| group.frames.contains(&frame)) {
                continue;
            }
            let at = frame + self.hidden_before;
            let after = entries.partition_point(|entry| entry.at <= at);
            let entry = entries[..after].last()?;
            let first = entry.at;
            let read_from = if entry.leading == 0 { first } else { entries[..after].iter().rev().nth(1).map_or(0, |entry| entry.at + entry.leading) };
            let resumes = entries[after..].iter().find(|entry| self.can_resume(entry));
            let end = resumes.map_or(self.samples.len(), |entry| entry.at + entry.leading);
            let first = groups.last().map_or(first, |group| first.max(group.frames.end + self.hidden_before));
            if first < self.hidden_before || end > self.hidden_before + self.frames {
                return None;
            }
            groups.push(Group { frames: first - self.hidden_before..end - self.hidden_before, read_from: read_from.saturating_sub(self.hidden_before), resumes_at: resumes.map(|entry| entry.at) });
        }
        Some(groups)
    }

    fn entries(&self) -> Vec<Entry> {
        let mut latest = i64::MIN;
        let mut entries = Vec::new();
        for (at, sample) in self.samples.iter().enumerate() {
            if sample.sync && latest < sample.shown {
                let leading = self.samples[at + 1..].iter().take_while(|next| next.shown < sample.shown).count();
                let earliest = self.samples[at..=at + leading].iter().map(|sample| sample.shown).min();
                if self.shown_order.get(at + leading) == Some(&sample.shown) && earliest.is_some_and(|earliest| latest < earliest) {
                    entries.push(Entry { at, leading });
                }
            }
            latest = latest.max(sample.shown);
        }
        entries
    }

    fn can_resume(&self, entry: &Entry) -> bool {
        match (self.codec, self.first_picture(&self.samples[entry.at])) {
            (Codec::H264, Some(kind)) => kind == NAL_IDR,
            (Codec::Hevc { .. }, Some(kind)) => HEVC_IRAP.contains(&kind),
            (_, None) => false,
        }
    }

    fn first_picture(&self, sample: &Sample) -> Option<u8> {
        let mut offset = 0;
        while offset + (NAL_LENGTH_SIZE as u64) < u64::from(sample.len) {
            let mut head = [0u8; NAL_LENGTH_SIZE + 1];
            self.file.read_exact_at(&mut head, sample.offset + offset).ok()?;
            let header = head[NAL_LENGTH_SIZE];
            match self.codec {
                Codec::H264 if (1..=5).contains(&(header & 0x1f)) => return Some(header & 0x1f),
                Codec::Hevc { .. } if hevc_kind(header) < 32 => return Some(hevc_kind(header)),
                _ => offset += NAL_LENGTH_SIZE as u64 + u64::from(read_u32(&head, 0)?),
            }
        }
        None
    }

    fn resumed(&self, sample: &Sample) -> std::io::Result<Option<Vec<u8>>> {
        if self.codec == Codec::H264 || self.first_picture(sample) != Some(HEVC_CRA) {
            return Ok(None);
        }
        let mut bytes = vec![0; sample.len as usize];
        self.file.read_exact_at(&mut bytes, sample.offset)?;
        let mut at = 0;
        while let Some(len) = read_u32(&bytes, at) {
            let header = at + NAL_LENGTH_SIZE;
            if bytes.get(header).is_some_and(|&header| hevc_kind(header) == HEVC_CRA) {
                bytes[header] = bytes[header] & 0x81 | HEVC_BLA_WITHOUT_LEADING << 1;
            }
            at = header + len as usize;
        }
        Ok(Some(bytes))
    }

    pub fn write(mut self, source: &Path, out: &Path, scratch: &Scratch, replacements: Vec<Replacement>) -> Result<(), String> {
        let failed = |error: std::io::Error| format!("{}: {error}", out.display());
        let permissions = File::create_new(scratch.path("permissions")).and_then(|file| file.metadata()).map_err(failed)?.permissions();
        let copy = scratch.path("video.mp4");
        fs::copy(source, &copy).map_err(failed)?;
        fs::set_permissions(&copy, permissions).map_err(failed)?;
        let mut file = OpenOptions::new().write(true).open(&copy).map_err(failed)?;
        let mdat_at = file.seek(SeekFrom::End(0)).map_err(failed)?;
        let mut data: Vec<Vec<u8>> = Vec::new();
        let mut offset = mdat_at + 16;
        let mut configs: Vec<Vec<u8>> = Vec::new();
        for Replacement { group, samples, config } in replacements {
            let description = configs.iter().position(|known| *known == config).unwrap_or_else(|| {
                configs.push(config);
                configs.len() - 1
            }) as u32 + 2;
            let first = group.frames.start + self.hidden_before;
            let end = group.frames.end + self.hidden_before;
            let resumed = group.resumes_at.map(|at| self.samples[at].clone());
            for (at, new) in (first..end).zip(samples) {
                self.samples[at] = Sample { offset, len: new.bytes.len() as u32, sync: new.sync, description, ..self.samples[at] };
                offset += new.bytes.len() as u64;
                data.push(new.bytes);
            }
            if let Some(mut original) = resumed {
                if let Some(bytes) = self.resumed(&original).map_err(failed)? {
                    original.offset = offset;
                    offset += bytes.len() as u64;
                    data.push(bytes);
                }
                self.samples[end] = Sample { decode: self.samples[end].decode, duration: self.samples[end].duration, ..original };
            } else if let (Some(hold), Some(last)) = (self.open_ended_hold, self.samples.last_mut()) {
                last.duration = hold;
            }
            for at in first..self.samples.len().min(end + 1) {
                self.samples[at].shown = self.shown_order[at];
            }
        }
        // fixme: placeholder copy
        let moov = self.rebuilt_movie(&configs).ok_or_else(|| format!("{}: the video's index could not be rewritten", source.display()))?;
        let mut writer = std::io::BufWriter::new(&mut file);
        writer.write_all(&1u32.to_be_bytes()).map_err(failed)?;
        writer.write_all(b"mdat").map_err(failed)?;
        writer.write_all(&(offset - mdat_at).to_be_bytes()).map_err(failed)?;
        for bytes in &data {
            writer.write_all(bytes).map_err(failed)?;
        }
        writer.write_all(&moov).map_err(failed)?;
        writer.flush().map_err(failed)?;
        drop(writer);
        file.write_all_at(b"free", self.moov_at + 4).map_err(failed)?;
        fs::rename(&copy, out).map_err(failed)
    }

    fn chunks(&self) -> Vec<Range<usize>> {
        let mut starts = self.chunk_starts.iter().copied().peekable();
        let mut chunks: Vec<Range<usize>> = Vec::new();
        for (at, sample) in self.samples.iter().enumerate() {
            let starts_here = starts.next_if_eq(&at).is_some();
            let follows = at > 0 && {
                let before = &self.samples[at - 1];
                before.offset + u64::from(before.len) == sample.offset && before.description == sample.description
            };
            match chunks.last_mut() {
                Some(chunk) if follows && !starts_here => chunk.end = at + 1,
                _ => chunks.push(at..at + 1),
            }
        }
        chunks
    }

    fn rebuilt_movie(&self, configs: &[Vec<u8>]) -> Option<Vec<u8>> {
        let mut changed = false;
        let moov = rebuild(child(&self.moov, b"moov")?, &mut |kind, body| {
            if kind != b"trak" || !boxes::is_video(body) {
                return None;
            }
            changed = true;
            Some(rebuild(body, &mut |kind, body| {
                (kind == b"mdia").then(|| {
                    rebuild(body, &mut |kind, body| {
                        (kind == b"minf").then(|| rebuild(body, &mut |kind, body| if kind == b"stbl" { self.rebuilt_tables(body, configs) } else { None }))
                    })
                })
            }))
        });
        changed.then(|| boxed(b"moov", &moov))
    }

    fn rebuilt_tables(&self, stbl: &[u8], configs: &[Vec<u8>]) -> Option<Vec<u8>> {
        let entry = only_entry(child(stbl, b"stsd")?)?;
        let mut stsd = full_box(0, 1 + configs.len() as u32);
        stsd.extend_from_slice(entry);
        for config in configs {
            stsd.extend(with_config(entry, config)?);
        }
        let mut out = boxed(b"stsd", &stsd);
        let holds = runs(self.samples.iter().map(|sample| sample.duration));
        let mut stts = full_box(0, holds.len() as u32);
        stts.extend(holds.iter().flat_map(|(count, duration)| [count.to_be_bytes(), duration.to_be_bytes()].concat()));
        out.extend(boxed(b"stts", &stts));

        if self.samples.iter().any(|sample| sample.shown != sample.decode) {
            let runs = runs(self.samples.iter().map(|sample| (sample.shown - sample.decode) as i32));
            let version = u8::from(runs.iter().any(|&(_, shift)| shift < 0));
            let mut ctts = full_box(version, runs.len() as u32);
            for (count, shift) in runs {
                ctts.extend_from_slice(&count.to_be_bytes());
                ctts.extend_from_slice(&shift.to_be_bytes());
            }
            out.extend(boxed(b"ctts", &ctts));
        }

        if self.samples.iter().any(|sample| !sample.sync) {
            let syncs: Vec<u32> = (1..).zip(&self.samples).filter(|(_, sample)| sample.sync).map(|(number, _)| number).collect();
            let mut stss = full_box(0, syncs.len() as u32);
            stss.extend(syncs.iter().flat_map(|number| number.to_be_bytes()));
            out.extend(boxed(b"stss", &stss));
        }

        let chunks = self.chunks();
        let shapes = runs(chunks.iter().map(|chunk| (chunk.len() as u32, self.samples[chunk.start].description)));
        let mut stsc = full_box(0, shapes.len() as u32);
        let mut first_chunk = 1u32;
        for (count, (samples, description)) in shapes {
            for value in [first_chunk, samples, description] {
                stsc.extend_from_slice(&value.to_be_bytes());
            }
            first_chunk += count;
        }
        out.extend(boxed(b"stsc", &stsc));

        let mut stsz = full_box(0, 0);
        stsz.extend_from_slice(&(self.samples.len() as u32).to_be_bytes());
        stsz.extend(self.samples.iter().flat_map(|sample| sample.len.to_be_bytes()));
        out.extend(boxed(b"stsz", &stsz));

        let offsets = chunks.iter().map(|chunk| self.samples[chunk.start].offset);
        let mut table = full_box(0, chunks.len() as u32);
        if offsets.clone().all(|offset| u32::try_from(offset).is_ok()) {
            table.extend(offsets.flat_map(|offset| (offset as u32).to_be_bytes()));
            out.extend(boxed(b"stco", &table));
        } else {
            table.extend(offsets.flat_map(u64::to_be_bytes));
            out.extend(boxed(b"co64", &table));
        }

        for (kind, body) in boxes(stbl).filter(|(kind, _)| !PER_SAMPLE_TABLES.contains(&kind) && !SAMPLE_GROUPS.contains(&kind)) {
            out.extend(boxed(&kind, body));
        }
        Some(out)
    }
}

fn hevc_kind(header: u8) -> u8 {
    header >> 1 & 0x3f
}

fn runs<T: PartialEq>(values: impl Iterator<Item = T>) -> Vec<(u32, T)> {
    let mut runs: Vec<(u32, T)> = Vec::new();
    for value in values {
        match runs.last_mut() {
            Some((count, last)) if *last == value => *count += 1,
            _ => runs.push((1, value)),
        }
    }
    runs
}

fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len() + 8);
    out.extend_from_slice(&(body.len() as u32 + 8).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(body);
    out
}

fn full_box(version: u8, count: u32) -> Vec<u8> {
    let mut body = vec![version, 0, 0, 0];
    body.extend_from_slice(&count.to_be_bytes());
    body
}

type Replace<'a> = dyn FnMut(&[u8; 4], &[u8]) -> Option<Vec<u8>> + 'a;

fn rebuild(parent: &[u8], replaced: &mut Replace<'_>) -> Vec<u8> {
    boxes(parent)
        .flat_map(|(kind, body)| match replaced(&kind, body) {
            Some(new) => boxed(&kind, &new),
            None => boxed(&kind, body),
        })
        .collect()
}

fn movie_box(file: &File) -> Option<(u64, Vec<u8>)> {
    let size = file.metadata().ok()?.len();
    let mut movie = None;
    let mut at = 0;
    while at < size {
        let mut head = [0u8; 16];
        file.read_exact_at(&mut head[..8], at).ok()?;
        let length = match read_u32(&head, 0)? {
            1 => {
                file.read_exact_at(&mut head[8..], at + 8).ok()?;
                read_u64(&head, 8)?
            }
            length => u64::from(length),
        };
        if length < 8 || at + length > size {
            return None;
        }
        if &head[4..8] == b"moov" {
            let mut moov = vec![0u8; length as usize];
            file.read_exact_at(&mut moov, at).ok()?;
            movie = Some((at, moov));
        }
        at += length;
    }
    movie
}

fn rotation_of(tkhd: &[u8]) -> Option<u32> {
    let at = if tkhd.first() == Some(&1) { 52 } else { 40 };
    let cell = |index: usize| read_u32(tkhd, at + index * 4).map(|cell| cell as i32);
    match [cell(0)?, cell(1)?, cell(3)?, cell(4)?] {
        [0x1_0000, 0, 0, 0x1_0000] => Some(0),
        [0, 0x1_0000, -0x1_0000, 0] => Some(90),
        [-0x1_0000, 0, 0, -0x1_0000] => Some(180),
        [0, -0x1_0000, 0x1_0000, 0] => Some(270),
        _ => None,
    }
}

fn only_entry(stsd: &[u8]) -> Option<&[u8]> {
    let entry = stsd.get(8..)?;
    (read_u32(stsd, 4)? == 1 && read_u32(entry, 0)? as usize == entry.len()).then_some(entry)
}

const VIDEO_ENTRY_FIELDS: usize = 86;

fn readable_entry(entry: &[u8]) -> Option<(Codec, u32, u32, Color)> {
    let size = read_u32(entry, 32)?;
    let (width, height) = (size >> 16, size & 0xffff);
    if width % 2 != 0 || height % 2 != 0 {
        return None;
    }
    let extensions = entry.get(VIDEO_ENTRY_FIELDS..)?;
    if matches!(entry.get(4..8)?, b"hvc1" | b"hev1") {
        let hvcc = child(extensions, b"hvcC")?;
        let (chroma, depth, length) = (hvcc.get(16)? & 3, 8 + (hvcc.get(17)? & 7), usize::from(hvcc.get(21)? & 3) + 1);
        let clean = chroma == 1 && matches!(depth, 8 | 10) && length == NAL_LENGTH_SIZE && child(extensions, b"lhvC").is_none();
        return clean.then_some((Codec::Hevc { ten_bit: depth == 10 }, width, height, Color::UNSPECIFIED));
    }
    if entry.get(4..8)? != b"avc1" {
        return None;
    }
    let config = boxes::parse_avcc(child(extensions, b"avcC")?)?;
    let sps = sps::parse(config.parameter_sets.first()?)?;
    let clean = config.length_size == NAL_LENGTH_SIZE && sps.is_plain() && (sps.width, sps.height) == (width, height);
    let same_colors = child(extensions, b"colr").is_none_or(|colr| sps.color.agrees_with(colr));
    (clean && same_colors).then_some((Codec::H264, width, height, sps.color))
}

const NOT_KEPT: [&[u8; 4]; 4] = [b"btrt", b"dvcC", b"dvvC", b"dvwC"];

fn with_config(entry: &[u8], config: &[u8]) -> Option<Vec<u8>> {
    let mut body = entry.get(8..VIDEO_ENTRY_FIELDS)?.to_vec();
    for (kind, extension) in boxes(entry.get(VIDEO_ENTRY_FIELDS..)?).filter(|(kind, _)| !NOT_KEPT.contains(&kind)) {
        body.extend(boxed(&kind, if matches!(&kind, b"avcC" | b"hvcC") { config } else { extension }));
    }
    Some(boxed(entry.get(4..8)?.try_into().ok()?, &body))
}

fn length_at(header: &[u8], at: usize, wide_at: usize) -> Option<u64> {
    if header.first()? == &1 { read_u64(header, wide_at) } else { read_u32(header, at).map(u64::from) }
}

fn timeline_start(moov: &[u8], trak: &[u8]) -> Option<(f64, Option<i64>)> {
    let entries = boxes::edit_list(trak).unwrap_or_default();
    let waits = entries.iter().take_while(|&&(_, media_time, _)| media_time == -1).count();
    let delay: u64 = entries[..waits].iter().map(|&(duration, ..)| duration).sum();
    let start = match &entries[waits..] {
        [] => None,
        [(_, media_time, 0x1_0000)] => Some(*media_time),
        _ => return None,
    };
    let movie_timescale = boxes::timescale(child(child(moov, b"moov")?, b"mvhd")?)?;
    Some((delay as f64 * 1000.0 / f64::from(movie_timescale), start))
}

type Table = (Vec<Sample>, Vec<usize>);

fn read_samples(stbl: &[u8]) -> Option<Table> {
    let stsz = child(stbl, b"stsz")?;
    let (fixed, count) = (read_u32(stsz, 4)?, read_u32(stsz, 8)? as usize);
    let len = |at: usize| if fixed > 0 { Some(fixed) } else { read_u32(stsz, 12 + at * 4) };
    let durations = expand(child(stbl, b"stts")?, count)?;
    let shifts = match child(stbl, b"ctts") {
        Some(ctts) => expand(ctts, count)?,
        None => vec![0; count],
    };
    let mut sync = vec![child(stbl, b"stss").is_none(); count];
    if let Some(stss) = child(stbl, b"stss") {
        for at in 0..read_u32(stss, 4)? as usize {
            *sync.get_mut((read_u32(stss, 8 + at * 4)? as usize).checked_sub(1)?)? = true;
        }
    }
    let (offsets, wide) = match child(stbl, b"stco") {
        Some(stco) => (stco, false),
        None => (child(stbl, b"co64")?, true),
    };
    let chunk_count = read_u32(offsets, 4)? as usize;
    let shapes = boxes::chunk_shapes(child(stbl, b"stsc")?, chunk_count)?;

    let mut samples = Vec::with_capacity(count);
    let mut chunk_starts = Vec::with_capacity(chunk_count);
    let mut decode = 0;
    for (chunk, (in_chunk, description)) in shapes.into_iter().enumerate() {
        let mut offset = if wide { read_u64(offsets, 8 + chunk * 8)? } else { u64::from(read_u32(offsets, 8 + chunk * 4)?) };
        let first = samples.len();
        for at in first..first + in_chunk as usize {
            let len = len(at)?;
            samples.push(Sample { offset, len, decode, duration: durations[at], shown: decode + i64::from(*shifts.get(at)? as i32), sync: sync[at], description });
            offset += u64::from(len);
            decode += i64::from(durations[at]);
        }
        chunk_starts.push(first);
    }
    (samples.len() == count).then_some((samples, chunk_starts))
}

fn expand(table: &[u8], count: usize) -> Option<Vec<u32>> {
    let mut values = Vec::with_capacity(count);
    for at in 0..read_u32(table, 4)? as usize {
        let run = read_u32(table, 8 + at * 8)? as usize;
        if values.len() + run > count {
            return None;
        }
        values.resize(values.len() + run, read_u32(table, 12 + at * 8)?);
    }
    (values.len() == count).then_some(values)
}
