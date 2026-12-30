use std::fs::{self, File, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::ops::Range;
use std::os::unix::fs::{FileExt, PermissionsExt};
use std::path::Path;

use crate::boxes::{self, boxes, child, read_u32, read_u64};
use crate::sps::{self, Color};

const NAL_IDR: u8 = 5;
const NAL_SPS: u8 = 7;
const NAL_LENGTH_SIZE: usize = 4;
const PER_SAMPLE_TABLES: [&[u8; 4]; 11] =
    [b"stsd", b"stts", b"ctts", b"cslg", b"stss", b"stps", b"stsc", b"stsz", b"stco", b"co64", b"sdtp"];
const SAMPLE_GROUPS: [&[u8; 4]; 2] = [b"sbgp", b"sgpd"];

struct Sample {
    offset: u64,
    len: u32,
    decode: i64,
    shown: i64,
    sync: bool,
    description: u32,
}

pub struct Track {
    file: File,
    moov: Vec<u8>,
    moov_at: u64,
    samples: Vec<Sample>,
    shown_order: Vec<i64>,
    chunks: Vec<Range<usize>>,
    hidden_before: usize,
    frames: usize,
    pub width: u32,
    pub height: u32,
    pub color: Color,
}

pub struct NewSample {
    pub bytes: Vec<u8>,
    pub sync: bool,
}

pub struct Replacement {
    pub first: usize,
    pub samples: Vec<NewSample>,
}

pub struct ParameterSets {
    pub sps: Vec<u8>,
    pub pps: Vec<u8>,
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
        if !is_upright(child(trak, b"tkhd")?) {
            return None;
        }
        let mdia = child(trak, b"mdia")?;
        let stbl = child(child(mdia, b"minf")?, b"stbl")?;
        let entry = only_entry(child(stbl, b"stsd")?)?;
        let (width, height, color) = readable_entry(entry)?;
        let timescale = boxes::timescale(child(mdia, b"mdhd")?)?;
        let (samples, chunks) = read_samples(stbl)?;
        let mut shown_order: Vec<i64> = samples.iter().map(|sample| sample.shown).collect();
        shown_order.sort_unstable();
        if shown_order.is_empty() || shown_order.windows(2).any(|pair| pair[0] == pair[1]) {
            return None;
        }
        let (delay_ms, start) = timeline_start(&moov, trak)?;
        let hidden_before = shown_order.partition_point(|&shown| shown <= start).saturating_sub(1);
        let to_ms = |shown: i64| delay_ms + (shown - start).max(0) as f64 * 1000.0 / f64::from(timescale);
        let on_timeline = shown_order.get(hidden_before..hidden_before + times_ms.len())?;
        if on_timeline.iter().zip(times_ms).any(|(&shown, &ms)| (to_ms(shown) - ms).abs() > 1.0) {
            return None;
        }
        let frames = times_ms.len();
        Some(Self { file, samples, shown_order, chunks, hidden_before, frames, width, height, color, moov, moov_at })
    }

    pub fn groups_with(&self, frames: &[usize]) -> Option<Vec<Range<usize>>> {
        let entries = self.closed_entries();
        let mut groups: Vec<Range<usize>> = Vec::new();
        for &frame in frames {
            let at = frame + self.hidden_before;
            if groups.last().is_some_and(|group| group.contains(&at)) {
                continue;
            }
            let after = entries.partition_point(|&entry| entry <= at);
            let first = entries[..after].iter().rev().copied().find(|&entry| self.starts_with_idr(entry))?;
            let end = entries[after..].iter().copied().find(|&entry| self.starts_with_idr(entry)).unwrap_or(self.samples.len());
            if first < self.hidden_before || end > self.hidden_before + self.frames {
                return None;
            }
            groups.push(first..end);
        }
        Some(groups)
    }

    pub fn frame_of(&self, sample: usize) -> usize {
        sample - self.hidden_before
    }

    fn closed_entries(&self) -> Vec<usize> {
        let mut latest = i64::MIN;
        let mut entries = Vec::new();
        for (at, sample) in self.samples.iter().enumerate() {
            if sample.sync && sample.shown == self.shown_order[at] && latest < sample.shown {
                entries.push(at);
            }
            latest = latest.max(sample.shown);
        }
        entries
    }

    fn starts_with_idr(&self, at: usize) -> bool {
        let sample = &self.samples[at];
        let mut offset = 0;
        while offset + (NAL_LENGTH_SIZE as u64) < u64::from(sample.len) {
            let mut head = [0u8; NAL_LENGTH_SIZE + 1];
            if self.file.read_exact_at(&mut head, sample.offset + offset).is_err() {
                return false;
            }
            match head[NAL_LENGTH_SIZE] & 0x1f {
                NAL_IDR => return true,
                1..=4 => return false,
                _ => offset += NAL_LENGTH_SIZE as u64 + u64::from(read_u32(&head, 0).unwrap_or(0)),
            }
        }
        false
    }

    pub fn write(mut self, source: &Path, out: &Path, sets: &ParameterSets, replacements: &[Replacement]) -> Result<(), String> {
        let failed = |error: std::io::Error| format!("{}: {error}", out.display());
        if out.exists() {
            fs::remove_file(out).map_err(failed)?;
        }
        fs::copy(source, out).map_err(failed)?;
        fs::set_permissions(out, fs::Permissions::from_mode(0o644)).map_err(failed)?;
        let mut file = OpenOptions::new().write(true).open(out).map_err(failed)?;
        let mdat_at = file.seek(SeekFrom::End(0)).map_err(failed)?;
        let mut offset = mdat_at + 16;
        for replacement in replacements {
            let slots = replacement.first..replacement.first + replacement.samples.len();
            for (at, new) in slots.clone().zip(&replacement.samples) {
                self.samples[at] = Sample {
                    offset,
                    len: new.bytes.len() as u32,
                    decode: self.samples[at].decode,
                    shown: self.shown_order[at],
                    sync: new.sync,
                    description: 2,
                };
                offset += new.bytes.len() as u64;
            }
            self.chunks = cut_out(&self.chunks, &slots);
        }
        // fixme: placeholder copy
        let moov = self.rebuilt_movie(sets).ok_or_else(|| format!("{}: the video's index could not be rewritten", source.display()))?;
        let mut writer = std::io::BufWriter::new(&mut file);
        writer.write_all(&1u32.to_be_bytes()).map_err(failed)?;
        writer.write_all(b"mdat").map_err(failed)?;
        writer.write_all(&(offset - mdat_at).to_be_bytes()).map_err(failed)?;
        for sample in replacements.iter().flat_map(|replacement| &replacement.samples) {
            writer.write_all(&sample.bytes).map_err(failed)?;
        }
        writer.write_all(&moov).map_err(failed)?;
        writer.flush().map_err(failed)?;
        drop(writer);
        file.write_all_at(b"free", self.moov_at + 4).map_err(failed)
    }

    fn rebuilt_movie(&self, sets: &ParameterSets) -> Option<Vec<u8>> {
        let mut changed = false;
        let moov = rebuild(child(&self.moov, b"moov")?, &mut |kind, body| {
            if kind != b"trak" || !boxes::is_video(body) {
                return None;
            }
            changed = true;
            Some(rebuild(body, &mut |kind, body| {
                (kind == b"mdia").then(|| {
                    rebuild(body, &mut |kind, body| {
                        (kind == b"minf").then(|| rebuild(body, &mut |kind, body| if kind == b"stbl" { self.rebuilt_tables(body, sets) } else { None }))
                    })
                })
            }))
        });
        changed.then(|| boxed(b"moov", &moov))
    }

    fn rebuilt_tables(&self, stbl: &[u8], sets: &ParameterSets) -> Option<Vec<u8>> {
        let entry = only_entry(child(stbl, b"stsd")?)?;
        let ours = with_parameter_sets(entry, sets)?;
        let mut stsd = full_box(0, 2);
        stsd.extend_from_slice(entry);
        stsd.extend_from_slice(&ours);
        let mut out = boxed(b"stsd", &stsd);
        out.extend(boxed(b"stts", child(stbl, b"stts")?));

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

        let shapes = runs(self.chunks.iter().map(|chunk| (chunk.len() as u32, self.samples[chunk.start].description)));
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

        let offsets = self.chunks.iter().map(|chunk| self.samples[chunk.start].offset);
        let mut table = full_box(0, self.chunks.len() as u32);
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

fn cut_out(chunks: &[Range<usize>], slots: &Range<usize>) -> Vec<Range<usize>> {
    let before = chunks.iter().map(|chunk| chunk.start..chunk.end.min(slots.start));
    let after = chunks.iter().map(|chunk| chunk.start.max(slots.end)..chunk.end);
    before.chain([slots.clone()]).chain(after).filter(|chunk| !chunk.is_empty()).collect()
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

fn is_upright(tkhd: &[u8]) -> bool {
    let at = if tkhd.first() == Some(&1) { 52 } else { 40 };
    let cell = |index: usize| read_u32(tkhd, at + index * 4);
    [cell(0), cell(1), cell(3), cell(4)] == [0x1_0000, 0, 0, 0x1_0000].map(Some)
}

fn only_entry(stsd: &[u8]) -> Option<&[u8]> {
    let entry = stsd.get(8..)?;
    (read_u32(stsd, 4)? == 1 && read_u32(entry, 0)? as usize == entry.len()).then_some(entry)
}

const VIDEO_ENTRY_FIELDS: usize = 86;

fn readable_entry(entry: &[u8]) -> Option<(u32, u32, Color)> {
    if entry.get(4..8)? != b"avc1" {
        return None;
    }
    let size = read_u32(entry, 32)?;
    let (width, height) = (size >> 16, size & 0xffff);
    let extensions = entry.get(VIDEO_ENTRY_FIELDS..)?;
    let config = boxes::parse_avcc(child(extensions, b"avcC")?)?;
    let sps = sps::parse(config.parameter_sets.first()?)?;
    let clean = config.length_size == NAL_LENGTH_SIZE && sps.is_plain() && (sps.width, sps.height) == (width, height) && width % 2 == 0 && height % 2 == 0;
    let same_colors = child(extensions, b"colr").is_none_or(|colr| sps.color.agrees_with(colr));
    (clean && same_colors).then_some((width, height, sps.color))
}

fn with_parameter_sets(entry: &[u8], sets: &ParameterSets) -> Option<Vec<u8>> {
    let (sps, pps) = (&sets.sps, &sets.pps);
    if sps.first()? & 0x1f != NAL_SPS {
        return None;
    }
    let mut avcc = vec![1, *sps.get(1)?, *sps.get(2)?, *sps.get(3)?, 0xff, 0xe1];
    avcc.extend_from_slice(&(sps.len() as u16).to_be_bytes());
    avcc.extend_from_slice(sps);
    avcc.push(1);
    avcc.extend_from_slice(&(pps.len() as u16).to_be_bytes());
    avcc.extend_from_slice(pps);
    if matches!(sps[1], 100 | 110 | 122 | 144) {
        avcc.extend_from_slice(&[0xfd, 0xf8, 0xf8, 0]);
    }
    let mut body = entry.get(8..VIDEO_ENTRY_FIELDS)?.to_vec();
    for (kind, extension) in boxes(entry.get(VIDEO_ENTRY_FIELDS..)?).filter(|(kind, _)| kind != b"btrt") {
        body.extend(boxed(&kind, if &kind == b"avcC" { &avcc } else { extension }));
    }
    Some(boxed(b"avc1", &body))
}

fn timeline_start(moov: &[u8], trak: &[u8]) -> Option<(f64, i64)> {
    let entries = boxes::edit_list(trak).unwrap_or_default();
    let waits = entries.iter().take_while(|&&(_, media_time, _)| media_time == -1).count();
    let delay: u64 = entries[..waits].iter().map(|&(duration, ..)| duration).sum();
    let start = match &entries[waits..] {
        [] => 0,
        [(_, media_time, 0x1_0000)] => *media_time,
        _ => return None,
    };
    let movie_timescale = boxes::timescale(child(child(moov, b"moov")?, b"mvhd")?)?;
    Some((delay as f64 * 1000.0 / f64::from(movie_timescale), start))
}

type Table = (Vec<Sample>, Vec<Range<usize>>);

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
    let mut chunks = Vec::with_capacity(chunk_count);
    let mut decode = 0;
    for (chunk, (in_chunk, description)) in shapes.into_iter().enumerate() {
        let mut offset = if wide { read_u64(offsets, 8 + chunk * 8)? } else { u64::from(read_u32(offsets, 8 + chunk * 4)?) };
        let first = samples.len();
        for at in first..first + in_chunk as usize {
            let len = len(at)?;
            samples.push(Sample { offset, len, decode, shown: decode + i64::from(*shifts.get(at)? as i32), sync: sync[at], description });
            offset += u64::from(len);
            decode += i64::from(durations[at]);
        }
        chunks.push(first..samples.len());
    }
    (samples.len() == count).then_some((samples, chunks))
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
