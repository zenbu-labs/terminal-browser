use rayon::prelude::*;

use super::sps::Matrix;

pub struct Planes<'a> {
    pub y: &'a [u8],
    pub u: &'a [u8],
    pub v: &'a [u8],
    pub y_stride: usize,
    pub u_stride: usize,
    pub v_stride: usize,
    pub width: usize,
    pub height: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct Colors {
    y_offset: i32,
    y_scale: i32,
    r_v: i32,
    g_u: i32,
    g_v: i32,
    b_u: i32,
}

impl Colors {
    pub fn new(matrix: Matrix, full_range: bool) -> Self {
        let (kr, kb) = match matrix {
            Matrix::Bt601 => (0.299, 0.114),
            Matrix::Bt709 => (0.2126, 0.0722),
        };
        let kg = 1.0 - kr - kb;
        let (y_scale, c_scale, y_offset) = if full_range { (1.0, 1.0, 0) } else { (255.0 / 219.0, 255.0 / 224.0, 16) };
        let q = |x: f64| (x * 4096.0).round() as i32;
        Self {
            y_offset,
            y_scale: q(y_scale),
            r_v: q(2.0 * (1.0 - kr) * c_scale),
            g_u: q(2.0 * (1.0 - kb) * kb / kg * c_scale),
            g_v: q(2.0 * (1.0 - kr) * kr / kg * c_scale),
            b_u: q(2.0 * (1.0 - kb) * c_scale),
        }
    }

    #[inline(always)]
    fn bgra(&self, y: i32, u: i32, v: i32) -> [u8; 4] {
        let c = (y - self.y_offset) * self.y_scale + 2048;
        let (d, e) = (u - 128, v - 128);
        [
            ((c + self.b_u * d) >> 12).clamp(0, 255) as u8,
            ((c - self.g_u * d - self.g_v * e) >> 12).clamp(0, 255) as u8,
            ((c + self.r_v * e) >> 12).clamp(0, 255) as u8,
            255,
        ]
    }
}

#[derive(Clone, Copy)]
struct Tap {
    near: u32,
    far: u32,
    weight: u32,
}

// Where each output pixel's centre falls in a source of `source` pixels, as two neighbours and the far one's weight /256.
fn taps(output: usize, source: usize) -> Vec<Tap> {
    let scale = source as f64 / output as f64;
    (0..output)
        .map(|at| {
            let x = ((at as f64 + 0.5) * scale - 0.5).clamp(0.0, (source - 1) as f64);
            let near = x.floor() as u32;
            Tap { near, far: (near + 1).min(source as u32 - 1), weight: ((x - f64::from(near)) * 256.0).round() as u32 }
        })
        .collect()
}

#[inline(always)]
fn lerp2(top: &[u8], bottom: &[u8], tap: Tap, row_weight: u32) -> i32 {
    let (a, b) = (u32::from(top[tap.near as usize]), u32::from(top[tap.far as usize]));
    let (c, d) = (u32::from(bottom[tap.near as usize]), u32::from(bottom[tap.far as usize]));
    let upper = a * (256 - tap.weight) + b * tap.weight;
    let lower = c * (256 - tap.weight) + d * tap.weight;
    ((upper * (256 - row_weight) + lower * row_weight + 32768) >> 16) as i32
}

pub fn to_bgra(planes: &Planes<'_>, colors: Colors, width: usize, height: usize, out: &mut [u8]) {
    let (chroma_width, chroma_height) = (planes.width.div_ceil(2), planes.height.div_ceil(2));
    let luma_columns = taps(width, planes.width);
    let chroma_columns = taps(width, chroma_width);
    let luma_rows = taps(height, planes.height);
    let chroma_rows = taps(height, chroma_height);
    let row = |y: usize, line: &mut [u8]| {
        let (luma, chroma) = (luma_rows[y], chroma_rows[y]);
        let y_top = &planes.y[luma.near as usize * planes.y_stride..][..planes.width];
        let y_bottom = &planes.y[luma.far as usize * planes.y_stride..][..planes.width];
        let u_top = &planes.u[chroma.near as usize * planes.u_stride..][..chroma_width];
        let u_bottom = &planes.u[chroma.far as usize * planes.u_stride..][..chroma_width];
        let v_top = &planes.v[chroma.near as usize * planes.v_stride..][..chroma_width];
        let v_bottom = &planes.v[chroma.far as usize * planes.v_stride..][..chroma_width];
        for ((px, &lx), &cx) in line.chunks_exact_mut(4).zip(&luma_columns).zip(&chroma_columns) {
            let l = lerp2(y_top, y_bottom, lx, luma.weight);
            let u = lerp2(u_top, u_bottom, cx, chroma.weight);
            let v = lerp2(v_top, v_bottom, cx, chroma.weight);
            px.copy_from_slice(&colors.bgra(l, u, v));
        }
    };
    let rows_per_band = (height / rayon::current_num_threads().max(1)).max(16);
    out[..width * height * 4].par_chunks_mut(width * 4 * rows_per_band).enumerate().for_each(|(band, chunk)| {
        for (i, line) in chunk.chunks_exact_mut(width * 4).enumerate() {
            row(band * rows_per_band + i, line);
        }
    });
}

pub fn rotate(source: &[u8], width: usize, height: usize, rotation: u32, out: &mut Vec<u8>) {
    out.resize(width * height * 4, 0);
    let pixel = |x: usize, y: usize| &source[(y * width + x) * 4..][..4];
    match rotation {
        90 => {
            for y in 0..height {
                for x in 0..width {
                    let at = (x * height + (height - 1 - y)) * 4;
                    out[at..at + 4].copy_from_slice(pixel(x, y));
                }
            }
        }
        180 => {
            for y in 0..height {
                for x in 0..width {
                    let at = ((height - 1 - y) * width + (width - 1 - x)) * 4;
                    out[at..at + 4].copy_from_slice(pixel(x, y));
                }
            }
        }
        270 => {
            for y in 0..height {
                for x in 0..width {
                    let at = ((width - 1 - x) * height + y) * 4;
                    out[at..at + 4].copy_from_slice(pixel(x, y));
                }
            }
        }
        _ => out.copy_from_slice(&source[..width * height * 4]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat(width: usize, height: usize, y: u8, u: u8, v: u8) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        let (cw, ch) = (width.div_ceil(2), height.div_ceil(2));
        (vec![y; width * height], vec![u; cw * ch], vec![v; cw * ch])
    }

    fn convert(planes: (Vec<u8>, Vec<u8>, Vec<u8>), size: (usize, usize), out_size: (usize, usize), colors: Colors) -> Vec<u8> {
        let (y, u, v) = planes;
        let planes = Planes {
            y: &y,
            u: &u,
            v: &v,
            y_stride: size.0,
            u_stride: size.0.div_ceil(2),
            v_stride: size.0.div_ceil(2),
            width: size.0,
            height: size.1,
        };
        let mut out = vec![0u8; out_size.0 * out_size.1 * 4];
        to_bgra(&planes, colors, out_size.0, out_size.1, &mut out);
        out
    }

    #[test]
    fn limited_range_black_white_and_primaries() {
        let limited = Colors::new(Matrix::Bt709, false);
        assert_eq!(convert(flat(4, 4, 16, 128, 128), (4, 4), (2, 2), limited)[..4], [0, 0, 0, 255]);
        assert_eq!(convert(flat(4, 4, 235, 128, 128), (4, 4), (2, 2), limited)[..4], [255, 255, 255, 255]);
        // BT.709 limited-range red is Y 63, U 102, V 240.
        let red = convert(flat(4, 4, 63, 102, 240), (4, 4), (4, 4), limited);
        assert!(red[2] >= 252 && red[1] <= 3 && red[0] <= 3, "{:?}", &red[..4]);
        // BT.601 limited-range red is Y 81, U 90, V 240.
        let red = convert(flat(4, 4, 81, 90, 240), (4, 4), (4, 4), Colors::new(Matrix::Bt601, false));
        assert!(red[2] >= 252 && red[1] <= 3 && red[0] <= 3, "{:?}", &red[..4]);
        let full = Colors::new(Matrix::Bt601, true);
        assert_eq!(convert(flat(2, 2, 0, 128, 128), (2, 2), (2, 2), full)[..4], [0, 0, 0, 255]);
        assert_eq!(convert(flat(2, 2, 255, 128, 128), (2, 2), (2, 2), full)[..4], [255, 255, 255, 255]);
    }

    #[test]
    fn halving_blends_neighbouring_pixels() {
        let y = vec![16, 16, 235, 235, 16, 16, 235, 235];
        let out = convert((y, vec![128, 128], vec![128, 128]), (4, 2), (2, 1), Colors::new(Matrix::Bt601, false));
        assert_eq!(out, vec![0, 0, 0, 255, 255, 255, 255, 255]);
    }

    #[test]
    fn rotation_turns_clockwise() {
        let source: Vec<u8> = (0..6u8).flat_map(|i| [i, 0, 0, 255]).collect();
        let mut out = Vec::new();
        rotate(&source, 3, 2, 90, &mut out);
        let firsts: Vec<u8> = out.chunks(4).map(|px| px[0]).collect();
        // 0 1 2      3 0
        // 3 4 5  ->  4 1
        //            5 2
        assert_eq!(firsts, vec![3, 0, 4, 1, 5, 2]);
        rotate(&source, 3, 2, 270, &mut out);
        let firsts: Vec<u8> = out.chunks(4).map(|px| px[0]).collect();
        assert_eq!(firsts, vec![2, 5, 1, 4, 0, 3]);
    }
}
