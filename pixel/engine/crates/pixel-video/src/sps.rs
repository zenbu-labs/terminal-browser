#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Matrix {
    Bt601,
    Bt709,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Sps {
    pub profile: u8,
    pub chroma_format: u32,
    pub bit_depth: u32,
    pub frames_only: bool,
    pub width: u32,
    pub height: u32,
    pub color: Color,
}

impl Sps {
    pub fn is_plain(&self) -> bool {
        self.bit_depth == 8 && self.chroma_format == 1 && self.frames_only
    }
}

const UNSPECIFIED: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Color {
    pub primaries: u8,
    pub transfer: u8,
    pub coefficients: u8,
    pub full_range: bool,
    pub hd: bool,
}

impl Color {
    pub const UNSPECIFIED: Self = Self { primaries: UNSPECIFIED, transfer: UNSPECIFIED, coefficients: UNSPECIFIED, full_range: false, hd: false };

    pub fn is_unspecified(&self) -> bool {
        (self.primaries, self.transfer, self.coefficients, self.full_range) == (UNSPECIFIED, UNSPECIFIED, UNSPECIFIED, false)
    }

    pub fn matrix(&self) -> Matrix {
        match self.coefficients {
            1 => Matrix::Bt709,
            5 | 6 => Matrix::Bt601,
            _ if self.hd => Matrix::Bt709,
            _ => Matrix::Bt601,
        }
    }

    pub fn agrees_with(&self, colr: &[u8]) -> bool {
        let code = |at: usize| Some(u16::from_be_bytes(colr.get(at..at + 2)?.try_into().ok()?));
        let full_range = match colr.get(..4) {
            Some(b"nclx") => colr.get(10).is_some_and(|flags| flags & 0x80 != 0),
            Some(b"nclc") => self.full_range,
            _ => return false,
        };
        let same_matrix = match code(8) {
            Some(1) => self.matrix() == Matrix::Bt709,
            Some(5 | 6) => self.matrix() == Matrix::Bt601,
            Some(2) => true,
            _ => false,
        };
        same_matrix && full_range == self.full_range
    }
}

struct Bits {
    data: Vec<u8>,
    at: usize,
}

impl Bits {
    fn new(nal: &[u8]) -> Self {
        let mut data = Vec::with_capacity(nal.len());
        let mut zeros = 0;
        for &byte in nal {
            if zeros >= 2 && byte == 3 {
                zeros = 0;
                continue;
            }
            zeros = if byte == 0 { zeros + 1 } else { 0 };
            data.push(byte);
        }
        Self { data, at: 0 }
    }

    fn bit(&mut self) -> Option<u32> {
        let byte = *self.data.get(self.at / 8)?;
        let bit = (byte >> (7 - self.at % 8)) & 1;
        self.at += 1;
        Some(u32::from(bit))
    }

    fn bits(&mut self, n: u32) -> Option<u32> {
        (0..n).try_fold(0, |value, _| Some((value << 1) | self.bit()?))
    }

    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some((1u32 << zeros) - 1 + self.bits(zeros)?)
    }

    fn se(&mut self) -> Option<i32> {
        let value = self.ue()?;
        Some(if value % 2 == 1 { value.div_ceil(2) as i32 } else { -((value / 2) as i32) })
    }
}

pub fn parse(nal: &[u8]) -> Option<Sps> {
    let mut bits = Bits::new(nal.get(1..)?);
    let profile = bits.bits(8)? as u8;
    bits.bits(16)?;
    bits.ue()?;
    let (mut chroma_format, mut bit_depth) = (1, 8);
    if matches!(profile, 100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135) {
        chroma_format = bits.ue()?;
        if chroma_format == 3 {
            bits.bit()?;
        }
        bit_depth = bits.ue()? + 8;
        bits.ue()?;
        bits.bit()?;
        if bits.bit()? == 1 {
            for list in 0..if chroma_format == 3 { 12 } else { 8 } {
                if bits.bit()? == 1 {
                    skip_scaling_list(&mut bits, if list < 6 { 16 } else { 64 })?;
                }
            }
        }
    }
    bits.ue()?;
    match bits.ue()? {
        0 => {
            bits.ue()?;
        }
        1 => {
            bits.bit()?;
            bits.se()?;
            bits.se()?;
            for _ in 0..bits.ue()? {
                bits.se()?;
            }
        }
        _ => {}
    }
    bits.ue()?;
    bits.bit()?;
    let width_mbs = bits.ue()? + 1;
    let height_units = bits.ue()? + 1;
    let frames_only = bits.bit()? == 1;
    if !frames_only {
        bits.bit()?;
    }
    bits.bit()?;
    let (sub_w, sub_h) = match chroma_format {
        1 => (2, 2),
        2 => (2, 1),
        _ => (1, 1),
    };
    let field = if frames_only { 1 } else { 2 };
    let mut width = width_mbs * 16;
    let mut height = height_units * 16 * field;
    if bits.bit()? == 1 {
        let (left, right, top, bottom) = (bits.ue()?, bits.ue()?, bits.ue()?, bits.ue()?);
        width = width.saturating_sub((left + right) * sub_w);
        height = height.saturating_sub((top + bottom) * sub_h * field);
    }
    let mut color = Color { primaries: UNSPECIFIED, transfer: UNSPECIFIED, coefficients: UNSPECIFIED, full_range: false, hd: height >= 720 };
    if bits.bit() == Some(1) {
        if bits.bit()? == 1 && bits.bits(8)? == 255 {
            bits.bits(32)?;
        }
        if bits.bit()? == 1 {
            bits.bit()?;
        }
        if bits.bit()? == 1 {
            bits.bits(3)?;
            color.full_range = bits.bit()? == 1;
            if bits.bit()? == 1 {
                color.primaries = bits.bits(8)? as u8;
                color.transfer = bits.bits(8)? as u8;
                color.coefficients = bits.bits(8)? as u8;
            }
        }
    }
    Some(Sps { profile, chroma_format, bit_depth, frames_only, width, height, color })
}

fn skip_scaling_list(bits: &mut Bits, size: usize) -> Option<()> {
    let (mut last, mut next) = (8i32, 8i32);
    for _ in 0..size {
        if next != 0 {
            next = (last + bits.se()? + 256) % 256;
        }
        if next != 0 {
            last = next;
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_high_profile_1080p_sequence() {
        // The SPS x264 writes for the 1080p test clip: High profile, 1088 coded rows cropped to 1080, no colour info.
        let sps = [
            0x67, 0x64, 0x00, 0x28, 0xac, 0xd9, 0x40, 0x78, 0x02, 0x27, 0xe5, 0xc0, 0x44, 0x00, 0x00, 0x03, 0x00, 0x04,
            0x00, 0x00, 0x03, 0x00, 0xf0, 0x3c, 0x60, 0xc6, 0x58,
        ];
        let parsed = parse(&sps).unwrap();
        assert_eq!((parsed.profile, parsed.width, parsed.height, parsed.bit_depth, parsed.chroma_format), (100, 1920, 1080, 8, 1));
        assert!(parsed.frames_only);
        assert!(parsed.color.is_unspecified());
        assert_eq!(parsed.color.matrix(), Matrix::Bt709);
        assert!(parsed.is_plain());
    }
}
