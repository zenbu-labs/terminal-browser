use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::Path;

use mp4parse::{SampleEntry, TrackType, VideoCodecSpecific};

use super::{SUPPORTED, unsupported};
use crate::boxes::{self, AvcConfig, boxes, child, parse_avcc, read_u32, read_u64};
use crate::sps::{self, Sps};

pub struct Sample {
    pub offset: u64,
    pub len: usize,
    pub parameter_sets: usize,
}

pub struct Movie {
    pub samples: Vec<Sample>,
    pub times_us: Vec<u64>,
    pub first_shown: usize,
    pub last_shown: usize,
    pub duration_us: u64,
    pub entries: Vec<(usize, usize)>,
    pub parameter_sets: Vec<Vec<Vec<u8>>>,
    pub length_size: usize,
    pub sps: Sps,
    pub width: u32,
    pub height: u32,
    pub rotation: u32,
}

impl Movie {
    pub fn open(path: &Path) -> Result<(Movie, File), String> {
        let file = File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
        let (header, fragments) = container_header(&file)?;
        let codec = video_sample_entry(&header).ok_or_else(|| {
            format!("the MP4/MOV file has no video track; {SUPPORTED}")
        })?;
        if !matches!(&codec, b"avc1" | b"avc3") {
            return Err(unsupported(&codec_name(&codec)));
        }
        let edit = edit(&header)?;
        let context = mp4parse::read_mp4(&mut std::io::Cursor::new(&header[..]))
            .map_err(|error| format!("the MP4/MOV file could not be read ({error:?}); {SUPPORTED}"))?;
        let (track, configs, width, height) = context
            .tracks
            .iter()
            .filter(|track| track.track_type == TrackType::Video)
            .find_map(|track| {
                let mut size = None;
                let configs: Vec<&[u8]> = track
                    .stsd
                    .as_ref()?
                    .descriptions
                    .iter()
                    .filter_map(|entry| {
                        let SampleEntry::Video(entry) = entry else { return None };
                        let VideoCodecSpecific::AVCConfig(avcc) = &entry.codec_specific else { return None };
                        size.get_or_insert((u32::from(entry.width), u32::from(entry.height)));
                        Some(&avcc[..])
                    })
                    .collect();
                size.map(|(width, height)| (track, configs, width, height))
            })
            .ok_or_else(|| format!("the H.264 track has no decoder configuration (avcC); {SUPPORTED}"))?;
        let configs: Vec<AvcConfig> = configs
            .into_iter()
            .map(|avcc| parse_avcc(avcc).ok_or_else(|| format!("the H.264 track has a malformed avcC box; {SUPPORTED}")))
            .collect::<Result<_, _>>()?;
        let sps = read_sps(&configs[0])?;
        for config in &configs[1..] {
            read_sps(config)?;
        }
        let timescale = track.timescale.map_or(1, |t| t.0.max(1));
        let mut table: Vec<Indexed> = mp4parse::unstable::create_sample_table(track, 0.into())
            .map(|table| {
                table
                    .iter()
                    .map(|s| Indexed {
                        offset: s.start_offset.0,
                        len: (s.end_offset.0 - s.start_offset.0) as usize,
                        decode: s.start_decode.0,
                        start: s.start_composition.0,
                        end: s.end_composition.0,
                        sync: s.sync,
                    })
                    .collect()
            })
            .unwrap_or_default();
        let next_decode = table.last().map_or(0, |s| s.decode + (s.end - s.start));
        let fragmented = fragment_samples(&header, &fragments, next_decode)
            .ok_or_else(|| format!("the fragmented MP4 file is malformed; {SUPPORTED}"))?;
        table.extend(fragmented);
        let to_us = |ticks: i64| (ticks.max(0) as u64) * 1_000_000 / timescale;
        let pts: Vec<i64> = table.iter().map(|s| s.start).collect();
        if pts.is_empty() {
            return Err("the video has no frames".to_string());
        }
        let mut order: Vec<usize> = (0..pts.len()).collect();
        order.sort_by_key(|&i| (pts[i], i));
        let mut rank = vec![0usize; pts.len()];
        for (display, &sample) in order.iter().enumerate() {
            rank[sample] = display;
        }
        let movie_timescale = movie_timescale(&header).unwrap_or(timescale);
        let start = edit.as_ref().map_or(0, |edit| edit.media_time);
        let end = match edit.as_ref().and_then(|edit| edit.length) {
            Some(length) => start + (length as u128 * u128::from(timescale) / u128::from(movie_timescale)) as i64,
            None => table.iter().map(|s| s.end).max().unwrap_or(start),
        };
        let delay_us = edit.as_ref().map_or(0, |edit| edit.delay as u128 * 1_000_000 / u128::from(movie_timescale)) as u64;
        let first_shown = order.iter().rposition(|&i| pts[i] <= start).unwrap_or(0);
        let last_shown = order.iter().rposition(|&i| pts[i] < end).unwrap_or(first_shown).max(first_shown);
        let times_us: Vec<u64> = order.iter().map(|&i| delay_us + to_us(pts[i] - start)).collect();
        let duration_us = delay_us + to_us(end - start).max(1);
        let descriptions = descriptions(&header).unwrap_or_default();
        let samples: Vec<Sample> = table
            .iter()
            .enumerate()
            .map(|(i, s)| Sample { offset: s.offset, len: s.len, parameter_sets: descriptions.get(i).copied().unwrap_or(0).min(configs.len() - 1) })
            .collect();
        let syncs: Vec<usize> = table.iter().enumerate().filter(|(i, s)| *i == 0 || s.sync).map(|(i, _)| i).collect();
        let entries = closed_entries(&rank, &syncs);
        let length_size = configs[0].length_size;
        let parameter_sets: Vec<Vec<Vec<u8>>> = configs.into_iter().map(|config| config.parameter_sets).collect();
        let rotation = track.tkhd.as_ref().map_or(0, |tkhd| {
            let (a, b) = (f64::from(tkhd.matrix.a), f64::from(tkhd.matrix.b));
            (b.atan2(a).to_degrees().round() as i32).rem_euclid(360) as u32 / 90 * 90
        });
        let (width, height) = if width > 0 && height > 0 { (width, height) } else { (sps.width, sps.height) };
        Ok((
            Movie { samples, times_us, first_shown, last_shown, duration_us, entries, parameter_sets, length_size, sps, width, height, rotation },
            file,
        ))
    }

    pub fn frame_at(&self, us: u64) -> usize {
        self.times_us.partition_point(|&t| t <= us).saturating_sub(1).clamp(self.first_shown, self.last_shown)
    }

    pub fn entry_before(&self, frame: usize) -> (usize, usize) {
        let at = self.entries.partition_point(|&(_, display)| display <= frame).saturating_sub(1);
        self.entries[at]
    }

    pub fn nearest_entry(&self, us: u64, (low, high): (f64, f64)) -> Option<(usize, usize)> {
        self.entries
            .iter()
            .filter(|&&(_, display)| (self.first_shown..=self.last_shown).contains(&display))
            .filter(|&&(_, display)| (low..=high).contains(&(self.times_us[display] as f64)))
            .min_by_key(|&&(_, display)| self.times_us[display].abs_diff(us))
            .copied()
    }

    pub fn displayed_size(&self) -> (u32, u32) {
        if self.rotation % 180 == 90 { (self.height, self.width) } else { (self.width, self.height) }
    }
}

fn closed_entries(rank: &[usize], syncs: &[usize]) -> Vec<(usize, usize)> {
    let bounds: Vec<(usize, usize)> =
        syncs.iter().enumerate().map(|(i, &start)| (start, syncs.get(i + 1).copied().unwrap_or(rank.len()))).collect();
    let mut entries = Vec::new();
    let mut expected = 0;
    for (start, end) in bounds {
        let low = (start..end).map(|i| rank[i]).min().unwrap_or(expected);
        let high = (start..end).map(|i| rank[i]).max().unwrap_or(expected);
        if low != expected || high + 1 != expected + (end - start) || rank[start] != low {
            return vec![(0, 0)];
        }
        entries.push((start, low));
        expected = high + 1;
    }
    entries
}

struct Indexed {
    offset: u64,
    len: usize,
    decode: i64,
    start: i64,
    end: i64,
    sync: bool,
}

fn fragment_samples(header: &[u8], fragments: &[(u64, Vec<u8>)], mut decode: i64) -> Option<Vec<Indexed>> {
    let mut samples = Vec::new();
    if fragments.is_empty() {
        return Some(samples);
    }
    let track_id = track_id(video_track(header)?)?;
    let trex = boxes(child(child(header, b"moov")?, b"mvex")?)
        .filter(|(kind, _)| kind == b"trex")
        .map(|(_, body)| body)
        .find(|body| read_u32(body, 4) == Some(track_id));
    let trex_default = |at| trex.and_then(|body| read_u32(body, at)).unwrap_or(0);
    for (moof_at, moof) in fragments {
        let mut data_end = *moof_at;
        for (_, traf) in boxes(moof).filter(|(kind, _)| kind == b"traf") {
            let tfhd = child(traf, b"tfhd")?;
            if read_u32(tfhd, 4)? != track_id {
                continue;
            }
            let flags = read_u32(tfhd, 0)? & 0xff_ffff;
            let mut at = 8;
            let mut field = |flag: u32, width: usize| -> Option<Option<u64>> {
                if flags & flag == 0 {
                    return Some(None);
                }
                let value = tfhd.get(at..at + width)?.iter().fold(0u64, |n, &b| (n << 8) | u64::from(b));
                at += width;
                Some(Some(value))
            };
            let base_offset = field(0x1, 8)?;
            field(0x2, 4)?;
            let default_duration = field(0x8, 4)?.map_or(trex_default(12), |value| value as u32);
            let default_size = field(0x10, 4)?.map_or(trex_default(16), |value| value as u32);
            let default_flags = field(0x20, 4)?.map_or(trex_default(20), |value| value as u32);
            let default_base_is_moof = flags & 0x2_0000 != 0;
            let base = base_offset.unwrap_or(if default_base_is_moof { *moof_at } else { data_end });
            if let Some(tfdt) = child(traf, b"tfdt") {
                decode = if tfdt.first()? == &1 { i64::try_from(read_u64(tfdt, 4)?).ok()? } else { i64::from(read_u32(tfdt, 4)?) };
            }
            let mut next = base;
            for (_, trun) in boxes(traf).filter(|(kind, _)| kind == b"trun") {
                let version = *trun.first()?;
                let flags = read_u32(trun, 0)? & 0xff_ffff;
                let count = read_u32(trun, 4)?;
                let mut at = 8;
                if flags & 0x1 != 0 {
                    next = base.checked_add_signed(i64::from(read_u32(trun, at)? as i32))?;
                    at += 4;
                }
                let first_flags = if flags & 0x4 != 0 {
                    at += 4;
                    Some(read_u32(trun, at - 4)?)
                } else {
                    None
                };
                for i in 0..count {
                    let mut value = |flag: u32, default: u32| -> Option<u32> {
                        if flags & flag == 0 {
                            return Some(default);
                        }
                        at += 4;
                        read_u32(trun, at - 4)
                    };
                    let duration = value(0x100, default_duration)?;
                    let size = value(0x200, default_size)?;
                    let sample_flags = value(0x400, if i == 0 { first_flags.unwrap_or(default_flags) } else { default_flags })?;
                    let shift = value(0x800, 0)?;
                    let shift = if version == 0 { i64::from(shift) } else { i64::from(shift as i32) };
                    let start = decode + shift;
                    let non_sync = sample_flags & 0x1_0000 != 0;
                    samples.push(Indexed { offset: next, len: size as usize, decode, start, end: start + i64::from(duration), sync: !non_sync });
                    next += u64::from(size);
                    decode += i64::from(duration);
                }
            }
            data_end = next;
        }
    }
    Some(samples)
}

fn track_id(trak: &[u8]) -> Option<u32> {
    let tkhd = child(trak, b"tkhd")?;
    read_u32(tkhd, if tkhd.first()? == &1 { 20 } else { 12 })
}

struct Edit {
    delay: u64,
    media_time: i64,
    length: Option<u64>,
}

fn edit(header: &[u8]) -> Result<Option<Edit>, String> {
    let Some(entries) = video_track(header).and_then(boxes::edit_list) else { return Ok(None) };
    let mut delay = 0;
    let mut media = entries.iter().skip_while(|&&(duration, media_time, _)| {
        if media_time == -1 {
            delay += duration;
        }
        media_time == -1
    });
    let Some(&(duration, media_time, rate)) = media.next() else { return Ok(None) };
    let segments = 1 + media.count();
    if segments > 1 {
        return Err(unsupported(&format!("an MP4/MOV file with an edit list with {segments} segments")));
    }
    if rate != 0x1_0000 {
        return Err(unsupported("an MP4/MOV file whose edit list changes the playback speed"));
    }
    Ok(Some(Edit { delay, media_time, length: (duration > 0).then_some(duration) }))
}

fn movie_timescale(header: &[u8]) -> Option<u64> {
    boxes::timescale(child(child(header, b"moov")?, b"mvhd")?).map(u64::from)
}

fn descriptions(header: &[u8]) -> Option<Vec<usize>> {
    let mdia = child(video_track(header)?, b"mdia")?;
    let stbl = child(child(mdia, b"minf")?, b"stbl")?;
    let chunks = read_u32(child(stbl, b"stco").or_else(|| child(stbl, b"co64"))?, 4)? as usize;
    let shapes = boxes::chunk_shapes(child(stbl, b"stsc")?, chunks)?;
    Some(shapes.into_iter().flat_map(|(samples, description)| std::iter::repeat_n((description as usize).saturating_sub(1), samples as usize)).collect())
}

fn check(sps: &Sps) -> Result<(), String> {
    if sps.bit_depth != 8 {
        return Err(unsupported(&format!("{}-bit H.264", sps.bit_depth)));
    }
    match sps.chroma_format {
        1 => {}
        0 => return Err(unsupported("monochrome (4:0:0) H.264")),
        2 => return Err(unsupported("4:2:2 H.264")),
        _ => return Err(unsupported("4:4:4 H.264")),
    }
    if !sps.frames_only {
        return Err(unsupported("interlaced H.264"));
    }
    Ok(())
}

fn read_sps(config: &AvcConfig) -> Result<Sps, String> {
    let first = config.parameter_sets.first().ok_or_else(|| format!("the H.264 track has no sequence parameter set; {SUPPORTED}"))?;
    let sps = sps::parse(first).ok_or_else(|| format!("the H.264 sequence parameter set is malformed; {SUPPORTED}"))?;
    check(&sps)?;
    Ok(sps)
}

fn container_header(file: &File) -> Result<(Vec<u8>, Vec<(u64, Vec<u8>)>), String> {
    let size = file.metadata().map_err(|error| error.to_string())?.len();
    let mut magic = [0u8; 12];
    file.read_exact_at(&mut magic, 0).map_err(|_| unsupported("a file too short to be a video"))?;
    if magic[..4] == [0x1a, 0x45, 0xdf, 0xa3] {
        return Err(unsupported("a Matroska/WebM container"));
    }
    if &magic[4..8] != b"ftyp" && &magic[4..8] != b"moov" && &magic[4..8] != b"wide" && &magic[4..8] != b"mdat" && &magic[4..8] != b"free" {
        return Err(unsupported("a file that isn't an MP4, MOV or M4V container"));
    }
    let read = |at: u64, buf: &mut [u8]| file.read_exact_at(buf, at).map_err(|error| error.to_string());
    let mut header = Vec::new();
    let mut fragments = Vec::new();
    let mut found_movie = false;
    let mut at = 0u64;
    while at + 8 <= size {
        let mut head = [0u8; 16];
        read(at, &mut head[..8])?;
        let mut length = u64::from(u32::from_be_bytes([head[0], head[1], head[2], head[3]]));
        if length == 1 {
            read(at + 8, &mut head[8..16])?;
            length = u64::from_be_bytes(head[8..16].try_into().unwrap_or_default());
        } else if length == 0 {
            length = size - at;
        }
        if length < 8 {
            break;
        }
        let kind = &head[4..8];
        if kind == b"ftyp" || kind == b"moov" {
            let start = header.len();
            header.resize(start + length.min(size - at) as usize, 0);
            read(at, &mut header[start..])?;
            if kind == b"moov" {
                found_movie = true;
                let moov = child(&header, b"moov").unwrap_or_default();
                if child(moov, b"mvex").is_none() {
                    return Ok((header, fragments));
                }
            }
        } else if kind == b"moof" {
            let mut moof = vec![0u8; length.min(size - at) as usize];
            read(at, &mut moof)?;
            let body = boxes(&moof).next().map(|(_, body)| body.to_vec()).unwrap_or_default();
            fragments.push((at, body));
        }
        at += length;
    }
    if found_movie {
        return Ok((header, fragments));
    }
    Err(format!("the MP4/MOV file has no movie header (moov box); {SUPPORTED}"))
}

fn video_sample_entry(header: &[u8]) -> Option<[u8; 4]> {
    let mdia = child(video_track(header)?, b"mdia")?;
    let stsd = child(child(child(mdia, b"minf")?, b"stbl")?, b"stsd")?;
    stsd.get(12..16)?.try_into().ok()
}

fn video_track(header: &[u8]) -> Option<&[u8]> {
    let moov = child(header, b"moov")?;
    boxes(moov).filter(|(kind, _)| kind == b"trak").map(|(_, trak)| trak).find(|trak| boxes::is_video(trak))
}

fn codec_name(fourcc: &[u8; 4]) -> String {
    let name = match fourcc {
        b"hvc1" | b"hev1" => "HEVC (H.265)",
        b"vp09" => "VP9",
        b"vp08" => "VP8",
        b"av01" => "AV1",
        b"apch" | b"apcn" | b"apcs" | b"apco" | b"ap4h" | b"ap4x" => "ProRes",
        b"mp4v" => "MPEG-4 Part 2",
        b"mjpa" | b"mjpb" | b"jpeg" => "Motion JPEG",
        b"dvh1" | b"dvhe" => "Dolby Vision (HEVC)",
        _ => "",
    };
    let fourcc = String::from_utf8_lossy(fourcc);
    if name.is_empty() { format!("{fourcc} video") } else { format!("{name} video ({fourcc})") }
}

pub fn avcc_to_annex_b(sample: &[u8], length_size: usize, out: &mut Vec<u8>) {
    let mut at = 0;
    while at + length_size <= sample.len() {
        let len = sample[at..at + length_size].iter().fold(0usize, |n, &b| (n << 8) | usize::from(b));
        at += length_size;
        let end = (at + len).min(sample.len());
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.extend_from_slice(&sample[at..end]);
        at = end;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closed_groups_can_each_be_entered() {
        let rank = [0, 3, 1, 2, 4, 6, 5];
        assert_eq!(closed_entries(&rank, &[0, 4]), vec![(0, 0), (4, 4)]);
    }

    #[test]
    fn groups_that_reach_into_each_other_are_only_entered_from_the_start() {
        let rank = [0, 3, 4, 2, 5];
        assert_eq!(closed_entries(&rank, &[0, 2]), vec![(0, 0)]);
    }

    #[test]
    fn codec_names_say_what_the_file_holds() {
        assert_eq!(codec_name(b"hvc1"), "HEVC (H.265) video (hvc1)");
        assert_eq!(codec_name(b"xyz1"), "xyz1 video");
    }

    #[test]
    fn rejects_what_openh264_cannot_decode() {
        let sps = |bit_depth, chroma_format, frames_only| Sps {
            profile: 100,
            chroma_format,
            bit_depth,
            frames_only,
            width: 1920,
            height: 1080,
            color: sps::Color { primaries: 2, transfer: 2, coefficients: 2, full_range: false, hd: true },
        };
        assert!(check(&sps(10, 1, true)).unwrap_err().contains("10-bit H.264"));
        assert!(check(&sps(8, 2, true)).unwrap_err().contains("4:2:2"));
        assert!(check(&sps(8, 1, false)).unwrap_err().contains("interlaced"));
    }
}
