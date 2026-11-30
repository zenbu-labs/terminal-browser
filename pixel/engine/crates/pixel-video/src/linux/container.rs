use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::Path;

use mp4parse::{SampleEntry, TrackType, VideoCodecSpecific};

use super::sps::{self, Sps};
use super::{SUPPORTED, unsupported};

pub struct Sample {
    pub offset: u64,
    pub len: usize,
}

pub struct Movie {
    pub samples: Vec<Sample>,
    pub times_us: Vec<u64>,
    pub duration_us: u64,
    pub entries: Vec<(usize, usize)>,
    pub parameter_sets: Vec<Vec<u8>>,
    pub length_size: usize,
    pub sps: Sps,
    pub width: u32,
    pub height: u32,
    pub rotation: u32,
}

impl Movie {
    pub fn open(path: &Path) -> Result<(Movie, File), String> {
        let file = File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
        let header = container_header(&file)?;
        let codec = video_sample_entry(&header).ok_or_else(|| {
            format!("the MP4/MOV file has no video track; {SUPPORTED}")
        })?;
        if !matches!(&codec, b"avc1" | b"avc3") {
            return Err(unsupported(&codec_name(&codec)));
        }
        let context = mp4parse::read_mp4(&mut std::io::Cursor::new(header))
            .map_err(|error| format!("the MP4/MOV file could not be read ({error:?}); {SUPPORTED}"))?;
        let (track, avcc, width, height) = context
            .tracks
            .iter()
            .filter(|track| track.track_type == TrackType::Video)
            .find_map(|track| {
                let entry = track.stsd.as_ref()?.descriptions.iter().find_map(|entry| match entry {
                    SampleEntry::Video(video) => Some(video),
                    _ => None,
                })?;
                match &entry.codec_specific {
                    VideoCodecSpecific::AVCConfig(avcc) => Some((track, avcc, u32::from(entry.width), u32::from(entry.height))),
                    _ => None,
                }
            })
            .ok_or_else(|| format!("the H.264 track has no decoder configuration (avcC); {SUPPORTED}"))?;
        let config = parse_avcc(avcc).ok_or_else(|| format!("the H.264 track has a malformed avcC box; {SUPPORTED}"))?;
        let first_sps = config.sps.first().ok_or_else(|| format!("the H.264 track has no sequence parameter set; {SUPPORTED}"))?;
        let sps = sps::parse(first_sps)?;
        sps.check()?;
        let timescale = track.timescale.map_or(1, |t| t.0.max(1));
        let table = mp4parse::unstable::create_sample_table(track, 0.into())
            .ok_or_else(|| "the H.264 track has no sample table".to_string())?;
        let to_us = |ticks: i64| (ticks.max(0) as u64) * 1_000_000 / timescale;
        let pts: Vec<u64> = table.iter().map(|s| to_us(s.start_composition.0)).collect();
        if pts.is_empty() {
            return Err("the video has no frames".to_string());
        }
        let mut order: Vec<usize> = (0..pts.len()).collect();
        order.sort_by_key(|&i| (pts[i], i));
        let mut rank = vec![0usize; pts.len()];
        for (display, &sample) in order.iter().enumerate() {
            rank[sample] = display;
        }
        let first = pts[order[0]];
        let times_us: Vec<u64> = order.iter().map(|&i| pts[i] - first).collect();
        let last_end = table.iter().map(|s| to_us(s.end_composition.0)).max().unwrap_or(0).saturating_sub(first);
        let duration_us = last_end.max(times_us.last().copied().unwrap_or(0) + 1);
        let samples: Vec<Sample> = table
            .iter()
            .map(|s| Sample { offset: s.start_offset.0, len: (s.end_offset.0 - s.start_offset.0) as usize })
            .collect();
        let syncs: Vec<usize> = table.iter().enumerate().filter(|(i, s)| *i == 0 || s.sync).map(|(i, _)| i).collect();
        let entries = closed_entries(&rank, &syncs);
        let mut parameter_sets = config.sps.clone();
        parameter_sets.extend(config.pps.iter().cloned());
        let rotation = track.tkhd.as_ref().map_or(0, |tkhd| {
            let (a, b) = (f64::from(tkhd.matrix.a), f64::from(tkhd.matrix.b));
            (b.atan2(a).to_degrees().round() as i32).rem_euclid(360) as u32 / 90 * 90
        });
        let (width, height) = if width > 0 && height > 0 { (width, height) } else { (sps.width, sps.height) };
        Ok((
            Movie { samples, times_us, duration_us, entries, parameter_sets, length_size: config.length_size, sps, width, height, rotation },
            file,
        ))
    }

    pub fn frame_at(&self, us: u64) -> usize {
        self.times_us.partition_point(|&t| t <= us).saturating_sub(1)
    }

    pub fn entry_before(&self, frame: usize) -> (usize, usize) {
        let at = self.entries.partition_point(|&(_, display)| display <= frame).saturating_sub(1);
        self.entries[at]
    }

    pub fn nearest_entry(&self, us: u64) -> (usize, usize) {
        *self
            .entries
            .iter()
            .min_by_key(|&&(_, display)| self.times_us[display].abs_diff(us))
            .unwrap_or(&self.entries[0])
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

fn container_header(file: &File) -> Result<Vec<u8>, String> {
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
                return Ok(header);
            }
        }
        at += length;
    }
    // fixme: placeholder copy
    Err(format!("the MP4/MOV file has no movie header (moov box); {SUPPORTED}"))
}

/// The fourcc of the first video track's sample description (`avc1`, `hvc1`, `vp09`, ...).
fn video_sample_entry(header: &[u8]) -> Option<[u8; 4]> {
    let moov = child(header, b"moov")?;
    boxes(moov).filter(|(kind, _)| kind == b"trak").find_map(|(_, trak)| {
        let mdia = child(trak, b"mdia")?;
        let hdlr = child(mdia, b"hdlr")?;
        if hdlr.get(8..12)? != b"vide" {
            return None;
        }
        let stsd = child(child(child(mdia, b"minf")?, b"stbl")?, b"stsd")?;
        stsd.get(12..16)?.try_into().ok()
    })
}

fn child<'a>(data: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    boxes(data).find(|(k, _)| k == kind).map(|(_, body)| body)
}

fn boxes(data: &[u8]) -> impl Iterator<Item = ([u8; 4], &[u8])> {
    let mut at = 0usize;
    std::iter::from_fn(move || {
        let head = data.get(at..at + 8)?;
        let mut length = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let mut body_start = at + 8;
        if length == 1 {
            length = u64::from_be_bytes(data.get(at + 8..at + 16)?.try_into().ok()?) as usize;
            body_start = at + 16;
        } else if length == 0 {
            length = data.len() - at;
        }
        if length < 8 {
            return None;
        }
        let kind: [u8; 4] = head[4..8].try_into().ok()?;
        let body = data.get(body_start..(at + length).min(data.len()))?;
        at += length;
        Some((kind, body))
    })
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

struct AvcConfig {
    sps: Vec<Vec<u8>>,
    pps: Vec<Vec<u8>>,
    length_size: usize,
}

fn parse_avcc(avcc: &[u8]) -> Option<AvcConfig> {
    let length_size = usize::from(*avcc.get(4)? & 0x3) + 1;
    let mut at = 5;
    let mut read_sets = |count_mask: u8| -> Option<Vec<Vec<u8>>> {
        let count = *avcc.get(at)? & count_mask;
        at += 1;
        (0..count)
            .map(|_| {
                let len = usize::from(u16::from_be_bytes([*avcc.get(at)?, *avcc.get(at + 1)?]));
                let set = avcc.get(at + 2..at + 2 + len)?.to_vec();
                at += 2 + len;
                Some(set)
            })
            .collect()
    };
    let sps = read_sets(0x1f)?;
    let pps = read_sets(0xff)?;
    Some(AvcConfig { sps, pps, length_size })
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
}
