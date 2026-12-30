#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Gamut {
    Bt601,
    Bt709,
    Bt2020,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Transfer {
    Sdr,
    Hlg,
    Pq,
}

pub struct Overlay {
    pub rgba: Vec<u8>,
    pub width: usize,
    pub height: usize,
}

pub struct Planes<'a> {
    pub luma: &'a mut [u8],
    pub luma_stride: usize,
    pub chroma: &'a mut [u8],
    pub chroma_stride: usize,
    pub ten_bit: bool,
    pub full_range: bool,
    pub gamut: Gamut,
    pub transfer: Transfer,
}

const HLG_WHITE: f32 = 0.5;
const PQ_WHITE: f32 = 400.0 / 10_000.0;

impl Transfer {
    fn encode(self, [r, g, b]: [f32; 3]) -> [f32; 3] {
        if self == Self::Sdr {
            return [r, g, b];
        }
        let [r, g, b] = [r, g, b].map(|c| if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) });
        let wide = [
            0.6274 * r + 0.3293 * g + 0.0433 * b,
            0.0691 * r + 0.9195 * g + 0.0114 * b,
            0.0164 * r + 0.0880 * g + 0.8956 * b,
        ];
        wide.map(|c| match self {
            Self::Hlg => {
                let c = c * HLG_WHITE;
                if c <= 1.0 / 12.0 { (3.0 * c).sqrt() } else { 0.178_832_77 * (12.0 * c - 0.284_668_92).ln() + 0.559_910_7 }
            }
            _ => {
                let c = (c * PQ_WHITE).max(0.0).powf(0.159_301_76);
                ((0.835_937_5 + 18.851_563 * c) / (1.0 + 18.6875 * c)).powf(78.843_75)
            }
        })
    }
}

impl Planes<'_> {
    pub fn draw(self, overlay: &Overlay) {
        let (kr, kb) = match self.gamut {
            Gamut::Bt601 => (0.299, 0.114),
            Gamut::Bt709 => (0.2126, 0.0722),
            Gamut::Bt2020 => (0.2627, 0.0593),
        };
        let kg = 1.0 - kr - kb;
        let unit: f32 = if self.ten_bit { 4.0 } else { 1.0 };
        let (black, luma_span, chroma_span) = if self.full_range {
            let top = 256.0 * unit - 1.0;
            (0.0, top, top)
        } else {
            (16.0 * unit, 219.0 * unit, 224.0 * unit)
        };
        let bytes = if self.ten_bit { 2 } else { 1 };
        let ten_bit = self.ten_bit;
        let mix = |plane: &mut [u8], at: usize, value: f32, alpha: f32| {
            if ten_bit {
                let old = f32::from(u16::from_le_bytes([plane[at], plane[at + 1]]) >> 6);
                let new = (old + (value - old) * alpha).round().clamp(0.0, 1023.0) as u16;
                plane[at..at + 2].copy_from_slice(&(new << 6).to_le_bytes());
            } else {
                let old = f32::from(plane[at]);
                plane[at] = (old + (value - old) * alpha).round().clamp(0.0, 255.0) as u8;
            }
        };
        let mut known: Option<([u8; 4], [f32; 3])> = None;
        let transfer = self.transfer;
        let mut color = |pixel: [u8; 4]| {
            if let Some((_, yuv)) = known.filter(|(last, _)| *last == pixel) {
                return yuv;
            }
            let alpha = f32::from(pixel[3]);
            let [r, g, b] = transfer.encode([pixel[0], pixel[1], pixel[2]].map(|c| (f32::from(c) / alpha).min(1.0)));
            let y = kr * r + kg * g + kb * b;
            let yuv = [
                black + y * luma_span,
                128.0 * unit + (b - y) / (2.0 * (1.0 - kb)) * chroma_span,
                128.0 * unit + (r - y) / (2.0 * (1.0 - kr)) * chroma_span,
            ];
            known = Some((pixel, yuv));
            yuv
        };
        let pixel = |x: usize, y: usize| -> [u8; 4] {
            let at = (y * overlay.width + x) * 4;
            [overlay.rgba[at], overlay.rgba[at + 1], overlay.rgba[at + 2], overlay.rgba[at + 3]]
        };
        for top in (0..overlay.height).step_by(2) {
            let rows = &overlay.rgba[top * overlay.width * 4..(top + 2).min(overlay.height) * overlay.width * 4];
            if rows.chunks_exact(4).all(|px| px[3] == 0) {
                continue;
            }
            for left in (0..overlay.width).step_by(2) {
                let (mut covered, mut u, mut v) = (0.0, 0.0, 0.0);
                for y in top..(top + 2).min(overlay.height) {
                    for x in left..(left + 2).min(overlay.width) {
                        let px = pixel(x, y);
                        if px[3] == 0 {
                            continue;
                        }
                        let alpha = f32::from(px[3]) / 255.0;
                        let yuv = color(px);
                        mix(self.luma, y * self.luma_stride + x * bytes, yuv[0], alpha);
                        covered += alpha;
                        u += yuv[1] * alpha;
                        v += yuv[2] * alpha;
                    }
                }
                if covered > 0.0 {
                    let at = top / 2 * self.chroma_stride + left * bytes;
                    mix(self.chroma, at, u / covered, covered / 4.0);
                    mix(self.chroma, at + bytes, v / covered, covered / 4.0);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drawn(pixel: [u8; 4], ten_bit: bool, gamut: Gamut, transfer: Transfer) -> [u16; 3] {
        let bytes = if ten_bit { 2 } else { 1 };
        let (mut luma, mut chroma) = (vec![0u8; 4 * bytes], vec![0u8; 2 * bytes]);
        let planes = Planes { luma: &mut luma, luma_stride: 2 * bytes, chroma: &mut chroma, chroma_stride: 2 * bytes, ten_bit, full_range: false, gamut, transfer };
        planes.draw(&Overlay { rgba: pixel.repeat(4), width: 2, height: 2 });
        let read = |plane: &[u8], at: usize| if ten_bit { u16::from_le_bytes([plane[at * 2], plane[at * 2 + 1]]) >> 6 } else { u16::from(plane[at]) };
        [read(&luma, 3), read(&chroma, 0), read(&chroma, 1)]
    }

    #[test]
    fn colors_land_on_their_broadcast_values() {
        assert_eq!(drawn([255, 0, 0, 255], false, Gamut::Bt709, Transfer::Sdr), [63, 102, 240]);
        assert_eq!(drawn([255, 255, 255, 255], false, Gamut::Bt601, Transfer::Sdr), [235, 128, 128]);
        let [white, ..] = drawn([255, 255, 255, 255], true, Gamut::Bt2020, Transfer::Hlg);
        assert!((820..=835).contains(&white), "graphics white is bright in HLG: {white}");
        let [white, ..] = drawn([255, 255, 255, 255], true, Gamut::Bt2020, Transfer::Pq);
        assert!((625..=645).contains(&white), "graphics white is bright in PQ: {white}");
    }
}
