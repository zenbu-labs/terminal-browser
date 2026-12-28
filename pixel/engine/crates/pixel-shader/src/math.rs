#![allow(clippy::excessive_precision, clippy::approx_constant)]

const INV_PIO2: f64 = 6.36619772367581382433e-01;
const PIO2_1: f64 = 1.57079632673412561417e+00;
const PIO2_1T: f64 = 6.07710050650619224932e-11;
const S: [f64; 6] = [
    -1.66666666666666324348e-01,
    8.33333333332248946124e-03,
    -1.98412698298579493134e-04,
    2.75573137070700676789e-06,
    -2.50507602534068634195e-08,
    1.58969099521155010221e-10,
];
const C: [f64; 6] = [
    4.16666666666666019037e-02,
    -1.38888888888741095749e-03,
    2.48015872894767294178e-05,
    -2.75573143513906633035e-07,
    2.08757232129817482790e-09,
    -1.13596475577881948265e-11,
];

fn poly(z: f64, k: &[f64; 6]) -> f64 {
    k[0] + z * (k[1] + z * (k[2] + z * (k[3] + z * (k[4] + z * k[5]))))
}

fn quadrant(q: f64) -> usize {
    if q.abs() < 9.0e15 { (q as i64 & 3) as usize } else { q.rem_euclid(4.0) as usize }
}

fn reduce(x: f32) -> Option<(f64, f64, usize)> {
    if !x.is_finite() {
        return None;
    }
    let x = x as f64;
    let q = (x * INV_PIO2).round_ties_even();
    let r = (x - q * PIO2_1) - q * PIO2_1T;
    let z = r * r;
    let s = r + (r * z) * poly(z, &S);
    let c = (1.0 - 0.5 * z) + (z * z) * poly(z, &C);
    Some((s.clamp(-1.0, 1.0), c.clamp(-1.0, 1.0), quadrant(q)))
}

pub fn sin(x: f32) -> f32 {
    match reduce(x) {
        None => f32::NAN,
        Some((s, c, m)) => [s, c, -s, -c][m] as f32,
    }
}

pub fn cos(x: f32) -> f32 {
    match reduce(x) {
        None => f32::NAN,
        Some((s, c, m)) => [c, -s, -c, s][m] as f32,
    }
}

pub fn min(a: f32, b: f32) -> f32 {
    if a.is_nan() {
        b
    } else if b.is_nan() || a <= b {
        a
    } else {
        b
    }
}

pub fn max(a: f32, b: f32) -> f32 {
    if a.is_nan() {
        b
    } else if b.is_nan() || a >= b {
        a
    } else {
        b
    }
}

pub fn clamp(x: f32, lo: f32, hi: f32) -> f32 {
    min(max(x, lo), hi)
}

pub fn modulo(a: f32, b: f32) -> f32 {
    a - b * (a / b).floor()
}

#[inline(always)]
pub fn truth(x: f32) -> bool {
    (x != 0.0) & !x.is_nan()
}

fn word(x: f32) -> u32 {
    if x.abs() < 2_147_483_648.0 {
        return x as i32 as u32;
    }
    if !x.is_finite() {
        return 0;
    }
    (x as f64).trunc().rem_euclid(4_294_967_296.0) as u32
}

pub fn hash(a: f32, b: f32, c: f32) -> f32 {
    let mut h = word(a).wrapping_mul(374_761_393) ^ word(b).wrapping_mul(668_265_263) ^ word(c).wrapping_mul(1_274_126_177);
    h = (h ^ (h >> 13)).wrapping_mul(1_103_515_245);
    h ^= h >> 16;
    (h >> 8) as f32 / 16_777_216.0
}

pub fn hsl(h: f32, s: f32, l: f32) -> [f32; 4] {
    let h = modulo(h, 360.0);
    let s = clamp(s, 0.0, 1.0);
    let l = clamp(l, 0.0, 1.0);
    let a = s * min(l, 1.0 - l);
    let f = |m: f32| {
        let k = modulo(m + h / 30.0, 12.0);
        l - a * max(-1.0, min(min(k - 3.0, 9.0 - k), 1.0))
    };
    [f(0.0), f(8.0), f(4.0), 1.0]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ulps(a: f32, b: f32) -> u32 {
        (a.to_bits() as i64 - b.to_bits() as i64).unsigned_abs() as u32
    }

    #[test]
    fn sin_cos_are_within_one_unit_of_the_true_value() {
        let mut worst = 0;
        for k in -200_000..200_000 {
            let x = k as f32 * 0.0137;
            let (s, c) = (x as f64).sin_cos();
            for (got, want) in [(sin(x), s as f32), (cos(x), c as f32)] {
                if want.abs() > 1e-6 {
                    worst = worst.max(ulps(got, want));
                }
            }
        }
        assert!(worst <= 1, "worst error {worst} units");
    }

    #[test]
    fn sin_cos_edge_cases() {
        assert_eq!(sin(0.0).to_bits(), 0.0f32.to_bits());
        assert_eq!(sin(-0.0).to_bits(), 0.0f32.to_bits());
        assert_eq!(cos(0.0), 1.0);
        assert!(sin(f32::NAN).is_nan() && sin(f32::INFINITY).is_nan() && cos(f32::NEG_INFINITY).is_nan());
        assert_eq!(sin(std::f32::consts::FRAC_PI_2), 1.0);
        assert_eq!(cos(std::f32::consts::PI), -1.0);
        assert_eq!(sin(1e30).to_bits(), sin(1e30).to_bits());
        assert!(sin(1e30).abs() <= 1.0);
    }

    #[test]
    fn sin_cos_golden_bits() {
        let got: Vec<u32> = [0.5f32, 1.0, 2.0, 3.0, 10.0, -7.25, 100.0, 12345.678].iter().flat_map(|&x| [sin(x).to_bits(), cos(x).to_bits()]).collect();
        let want: Vec<u32> = [0.5f32, 1.0, 2.0, 3.0, 10.0, -7.25, 100.0, 12345.678].iter().flat_map(|&x| {
            let (s, c) = (x as f64).sin_cos();
            [(s as f32).to_bits(), (c as f32).to_bits()]
        }).collect();
        assert_eq!(got, want);
    }

    #[test]
    fn min_max_clamp_nan_and_zero_rules() {
        assert_eq!(min(f32::NAN, 2.0), 2.0);
        assert_eq!(min(2.0, f32::NAN), 2.0);
        assert!(min(f32::NAN, f32::NAN).is_nan());
        assert_eq!(max(f32::NAN, 2.0), 2.0);
        assert_eq!(max(2.0, f32::NAN), 2.0);
        assert_eq!(min(0.0, -0.0).to_bits(), 0.0f32.to_bits());
        assert_eq!(min(-0.0, 0.0).to_bits(), (-0.0f32).to_bits());
        assert_eq!(max(0.0, -0.0).to_bits(), 0.0f32.to_bits());
        assert_eq!(clamp(5.0, 0.0, 1.0), 1.0);
        assert_eq!(clamp(-5.0, 0.0, 1.0), 0.0);
        assert_eq!(clamp(0.5, 1.0, 0.0), 0.0);
        assert_eq!(clamp(f32::NAN, 0.0, 1.0), 0.0);
        assert_eq!(clamp(f32::NAN, 3.0, 1.0), 1.0);
    }

    #[test]
    fn modulo_follows_the_divisor() {
        assert_eq!(modulo(7.0, 3.0), 1.0);
        assert_eq!(modulo(-7.0, 3.0), 2.0);
        assert_eq!(modulo(7.0, -3.0), -2.0);
        assert_eq!(modulo(370.0, 360.0), 10.0);
        assert!(modulo(1.0, 0.0).is_nan());
        assert!(modulo(f32::INFINITY, 2.0).is_nan());
    }

    #[test]
    fn truth() {
        assert!(super::truth(1.0) && super::truth(-0.5) && super::truth(f32::INFINITY));
        assert!(!super::truth(0.0) && !super::truth(-0.0) && !super::truth(f32::NAN));
    }

    #[test]
    fn hash_golden_values() {
        assert_eq!(hash(0.0, 0.0, 0.0), 0.0);
        let got = [hash(1.0, 0.0, 0.0), hash(0.0, 1.0, 0.0), hash(0.0, 0.0, 1.0), hash(3.0, 7.0, 2.0), hash(-1.0, 0.0, 0.0), hash(123456.0, 9.0, 1.0)];
        let want = got.map(|v| v.to_bits());
        let reference = |a: u32, b: u32, c: u32| {
            let mut h = a.wrapping_mul(374761393) ^ b.wrapping_mul(668265263) ^ c.wrapping_mul(1274126177);
            h = (h ^ (h >> 13)).wrapping_mul(1103515245);
            h ^= h >> 16;
            (h >> 8) as f32 / 16777216.0
        };
        let expected = [reference(1, 0, 0), reference(0, 1, 0), reference(0, 0, 1), reference(3, 7, 2), reference(u32::MAX, 0, 0), reference(123456, 9, 1)];
        assert_eq!(want, expected.map(|v| v.to_bits()));
        assert_eq!(want, [0x3e65add0, 0x3f4c4b96, 0x3f7fdfa5, 0x3f43cf5f, 0x3e8f53b6, 0x3e767004]);
    }

    #[test]
    fn hash_word_conversion() {
        assert_eq!(hash(2.9, 0.0, 0.0), hash(2.0, 0.0, 0.0));
        assert_eq!(hash(-2.9, 0.0, 0.0), hash(-2.0, 0.0, 0.0));
        assert_eq!(hash(f32::NAN, 1.0, 0.0), hash(0.0, 1.0, 0.0));
        assert_eq!(hash(f32::INFINITY, 1.0, 0.0), hash(0.0, 1.0, 0.0));
        assert_eq!(hash(4294967296.0, 0.0, 0.0), hash(0.0, 0.0, 0.0));
        assert_eq!(hash(-4294967296.0, 0.0, 0.0), hash(0.0, 0.0, 0.0));
        for k in 0..100_000 {
            let v = hash(k as f32, (k * 7) as f32, 3.0);
            assert!((0.0..1.0).contains(&v));
        }
    }

    #[test]
    fn hsl_matches_css() {
        assert_eq!(hsl(0.0, 1.0, 0.5), [1.0, 0.0, 0.0, 1.0]);
        assert_eq!(hsl(120.0, 1.0, 0.5), [0.0, 1.0, 0.0, 1.0]);
        assert_eq!(hsl(240.0, 1.0, 0.5), [0.0, 0.0, 1.0, 1.0]);
        assert_eq!(hsl(480.0, 1.0, 0.5), hsl(120.0, 1.0, 0.5));
        assert_eq!(hsl(-120.0, 1.0, 0.5), hsl(240.0, 1.0, 0.5));
        assert_eq!(hsl(0.0, 0.0, 0.25), [0.25, 0.25, 0.25, 1.0]);
        assert_eq!(hsl(60.0, 2.0, 1.5), [1.0, 1.0, 1.0, 1.0]);
        let c = hsl(30.0, 0.9, 0.7);
        let bytes = c.map(|v| (v * 255.0 + 0.5).floor() as u8);
        assert_eq!(bytes, [247, 179, 110, 255]);
    }
}
