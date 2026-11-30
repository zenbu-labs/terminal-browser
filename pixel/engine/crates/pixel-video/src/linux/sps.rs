use super::{SUPPORTED, unsupported};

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
    pub full_range: bool,
    pub matrix: Option<Matrix>,
}

impl Sps {
    pub fn check(&self) -> Result<(), String> {
        if self.bit_depth != 8 {
            return Err(unsupported(&format!("{}-bit H.264", self.bit_depth)));
        }
        match self.chroma_format {
            1 => {}
            0 => return Err(unsupported("monochrome (4:0:0) H.264")),
            2 => return Err(unsupported("4:2:2 H.264")),
            _ => return Err(unsupported("4:4:4 H.264")),
        }
        if !self.frames_only {
            return Err(unsupported("interlaced H.264"));
        }
        Ok(())
    }

    pub fn matrix(&self) -> Matrix {
        self.matrix.unwrap_or(if self.height >= 720 { Matrix::Bt709 } else { Matrix::Bt601 })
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

pub fn parse(nal: &[u8]) -> Result<Sps, String> {
    read(nal).ok_or_else(|| format!("the H.264 sequence parameter set is malformed; {SUPPORTED}"))
}

fn read(nal: &[u8]) -> Option<Sps> {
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
    let (mut full_range, mut matrix) = (false, None);
    if bits.bit() == Some(1) {
        if bits.bit()? == 1 && bits.bits(8)? == 255 {
            bits.bits(32)?;
        }
        if bits.bit()? == 1 {
            bits.bit()?;
        }
        if bits.bit()? == 1 {
            bits.bits(3)?;
            full_range = bits.bit()? == 1;
            if bits.bit()? == 1 {
                bits.bits(16)?;
                matrix = match bits.bits(8)? {
                    1 => Some(Matrix::Bt709),
                    5 | 6 => Some(Matrix::Bt601),
                    _ => None,
                };
            }
        }
    }
    Some(Sps { profile, chroma_format, bit_depth, frames_only, width, height, full_range, matrix })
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
        assert!(!parsed.full_range);
        assert_eq!(parsed.matrix, None);
        assert_eq!(parsed.matrix(), Matrix::Bt709);
        assert!(parsed.check().is_ok());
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
            full_range: false,
            matrix: None,
        };
        assert!(sps(10, 1, true).check().unwrap_err().contains("10-bit H.264"));
        assert!(sps(8, 2, true).check().unwrap_err().contains("4:2:2"));
        assert!(sps(8, 1, false).check().unwrap_err().contains("interlaced"));
    }
}
