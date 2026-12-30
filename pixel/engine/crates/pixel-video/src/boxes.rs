pub fn read_u32(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

pub fn read_u64(data: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(data.get(at..at + 8)?.try_into().ok()?))
}

pub fn child<'a>(data: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    boxes(data).find(|(k, _)| k == kind).map(|(_, body)| body)
}

pub fn boxes(data: &[u8]) -> impl Iterator<Item = ([u8; 4], &[u8])> {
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

pub fn is_video(trak: &[u8]) -> bool {
    child(trak, b"mdia").and_then(|mdia| child(mdia, b"hdlr")).and_then(|hdlr| hdlr.get(8..12)) == Some(b"vide")
}

pub fn timescale(header: &[u8]) -> Option<u32> {
    read_u32(header, if header.first()? == &1 { 20 } else { 12 }).filter(|&timescale| timescale > 0)
}

pub fn edit_list(trak: &[u8]) -> Option<Vec<(u64, i64, i32)>> {
    let elst = child(child(trak, b"edts")?, b"elst")?;
    let version = *elst.first()?;
    let count = read_u32(elst, 4)? as usize;
    let size = if version == 1 { 20 } else { 12 };
    (0..count)
        .map(|i| {
            let entry = elst.get(8 + i * size..8 + (i + 1) * size)?;
            Some(if version == 1 {
                (read_u64(entry, 0)?, read_u64(entry, 8)? as i64, read_u32(entry, 16)? as i32)
            } else {
                (u64::from(read_u32(entry, 0)?), i64::from(read_u32(entry, 4)? as i32), read_u32(entry, 8)? as i32)
            })
        })
        .collect()
}

pub fn chunk_shapes(stsc: &[u8], chunks: usize) -> Option<Vec<(u32, u32)>> {
    let count = read_u32(stsc, 4)? as usize;
    let mut shapes = Vec::with_capacity(chunks);
    for at in 0..count {
        let entry = 8 + at * 12;
        let end = if at + 1 < count { (read_u32(stsc, entry + 12)? as usize).checked_sub(1)? } else { chunks };
        if end < shapes.len() || end > chunks {
            return None;
        }
        shapes.resize(end, (read_u32(stsc, entry + 4)?, read_u32(stsc, entry + 8)?));
    }
    (shapes.len() == chunks).then_some(shapes)
}

pub struct AvcConfig {
    pub parameter_sets: Vec<Vec<u8>>,
    pub length_size: usize,
}

pub fn parse_avcc(avcc: &[u8]) -> Option<AvcConfig> {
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
    let mut parameter_sets = read_sets(0x1f)?;
    parameter_sets.extend(read_sets(0xff)?);
    Some(AvcConfig { parameter_sets, length_size })
}
