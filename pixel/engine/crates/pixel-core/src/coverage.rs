use skrifa::outline::OutlinePen;

use crate::face::Metrics;

pub struct Outline {
    points: Vec<(f32, f32)>,
    starts: Vec<usize>,
    scale: f32,
    shift: f32,
}

impl Outline {
    pub fn new(scale: f32, shift: f32) -> Self {
        Self { points: Vec::with_capacity(128), starts: Vec::new(), scale, shift }
    }

    fn at(&self, x: f32, y: f32) -> (f32, f32) {
        (x * self.scale + self.shift, y * self.scale)
    }

    fn last(&self) -> (f32, f32) {
        self.points.last().copied().unwrap_or_default()
    }

    pub fn rasterize(&self) -> Option<(Metrics, Vec<u8>)> {
        let (mut x_min, mut y_min, mut x_max, mut y_max) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
        for &(x, y) in &self.points {
            (x_min, y_min, x_max, y_max) = (x_min.min(x), y_min.min(y), x_max.max(x), y_max.max(y));
        }
        if x_min > x_max {
            return None;
        }
        let (left, bottom) = (x_min.floor(), y_min.floor());
        let (width, height) = ((x_max.ceil() - left) as usize, (y_max.ceil() - bottom) as usize);
        let top = bottom + height as f32;
        let mut raster = Raster { width, height, area: vec![0.0; width * height + width + 4] };
        for (i, &start) in self.starts.iter().enumerate() {
            let contour = &self.points[start..self.starts.get(i + 1).copied().unwrap_or(self.points.len())];
            let Some(&(mut from)) = contour.last() else { continue };
            for &to in contour {
                raster.line((from.0 - left, top - from.1), (to.0 - left, top - to.1));
                from = to;
            }
        }
        let metrics = Metrics { xmin: left as i32, ymin: bottom as i32, width, height, ..Default::default() };
        Some((metrics, raster.coverage()))
    }
}

impl OutlinePen for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        let point = self.at(x, y);
        self.starts.push(self.points.len());
        self.points.push(point);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let point = self.at(x, y);
        self.points.push(point);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let (p0, c, p1) = (self.last(), self.at(x1, y1), self.at(x, y));
        let steps = segments(bend(p0, c, p1) / 4.0);
        for step in 1..=steps {
            let t = step as f32 / steps as f32;
            let u = 1.0 - t;
            self.points.push((u * u * p0.0 + 2.0 * u * t * c.0 + t * t * p1.0, u * u * p0.1 + 2.0 * u * t * c.1 + t * t * p1.1));
        }
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let (p0, c1, c2, p1) = (self.last(), self.at(x1, y1), self.at(x2, y2), self.at(x, y));
        let steps = segments(bend(p0, c1, c2).max(bend(c1, c2, p1)) * 0.75);
        for step in 1..=steps {
            let t = step as f32 / steps as f32;
            let u = 1.0 - t;
            let (a, b, c, d) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
            self.points.push((a * p0.0 + b * c1.0 + c * c2.0 + d * p1.0, a * p0.1 + b * c1.1 + c * c2.1 + d * p1.1));
        }
    }
    fn close(&mut self) {}
}

const FLATNESS: f32 = 0.02;

fn bend(a: (f32, f32), b: (f32, f32), c: (f32, f32)) -> f32 {
    let (x, y) = (a.0 - 2.0 * b.0 + c.0, a.1 - 2.0 * b.1 + c.1);
    (x * x + y * y).sqrt()
}

fn segments(height: f32) -> usize {
    (height / FLATNESS).sqrt().ceil().clamp(1.0, 64.0) as usize
}

struct Raster {
    width: usize,
    height: usize,
    area: Vec<f32>,
}

impl Raster {
    fn add(&mut self, row: usize, column: isize, value: f32) {
        if let Ok(column) = usize::try_from(column)
            && let Some(cell) = self.area.get_mut(row * self.width + column)
        {
            *cell += value;
        }
    }

    fn line(&mut self, p0: (f32, f32), p1: (f32, f32)) {
        if (p0.1 - p1.1).abs() <= 1e-6 {
            return;
        }
        let (dir, p0, p1) = if p0.1 < p1.1 { (1.0, p0, p1) } else { (-1.0, p1, p0) };
        let dxdy = (p1.0 - p0.0) / (p1.1 - p0.1);
        let mut x = p0.0;
        let first = p0.1.max(0.0) as usize;
        if p0.1 < 0.0 {
            x -= p0.1 * dxdy;
        }
        for row in first..self.height.min(p1.1.ceil() as usize) {
            let dy = ((row + 1) as f32).min(p1.1) - (row as f32).max(p0.1);
            let next = x + dxdy * dy;
            let d = dy * dir;
            let (x0, x1) = if x < next { (x, next) } else { (next, x) };
            let x0_floor = x0.floor();
            let x0i = x0_floor as isize;
            let x1_ceil = x1.ceil();
            let x1i = x1_ceil as isize;
            if x1i <= x0i + 1 {
                let mid = 0.5 * (x + next) - x0_floor;
                self.add(row, x0i, d - d * mid);
                self.add(row, x0i + 1, d * mid);
            } else {
                let s = (x1 - x0).recip();
                let x0f = x0 - x0_floor;
                let a0 = 0.5 * s * (1.0 - x0f) * (1.0 - x0f);
                let x1f = x1 - x1_ceil + 1.0;
                let am = 0.5 * s * x1f * x1f;
                self.add(row, x0i, d * a0);
                if x1i == x0i + 2 {
                    self.add(row, x0i + 1, d * (1.0 - a0 - am));
                } else {
                    let a1 = s * (1.5 - x0f);
                    self.add(row, x0i + 1, d * (a1 - a0));
                    for xi in x0i + 2..x1i - 1 {
                        self.add(row, xi, d * s);
                    }
                    let a2 = a1 + (x1i - x0i - 3) as f32 * s;
                    self.add(row, x1i - 1, d * (1.0 - a2 - am));
                }
                self.add(row, x1i, d * am);
            }
            x = next;
        }
    }

    fn coverage(&self) -> Vec<u8> {
        let mut sum = 0.0;
        let mut out = Vec::with_capacity(self.width * self.height);
        for row in 0..self.height {
            for column in 0..self.width {
                sum += self.area[row * self.width + column];
                out.push((sum.abs().min(1.0) * 255.0).round() as u8);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(draw: impl FnOnce(&mut Outline)) -> f32 {
        let mut outline = Outline::new(1.0, 0.0);
        draw(&mut outline);
        outline.rasterize().unwrap().1.iter().map(|&a| f32::from(a) / 255.0).sum()
    }

    #[test]
    fn large_curves_keep_their_area() {
        let quadratic = area(|o| {
            o.move_to(0.0, 0.0);
            o.quad_to(50.0, 100.0, 100.0, 0.0);
        });
        assert!((quadratic - 10_000.0 / 3.0).abs() < 5.0, "{quadratic}");
        let cubic = area(|o| {
            o.move_to(0.0, 0.0);
            o.curve_to(0.0, 100.0, 100.0, 100.0, 100.0, 0.0);
        });
        assert!((cubic - 6_000.0).abs() < 5.0, "{cubic}");
    }

    #[test]
    fn a_pixel_the_shape_half_covers_is_half_drawn() {
        let mut outline = Outline::new(1.0, 0.5);
        outline.move_to(0.0, 0.0);
        outline.line_to(0.0, 1.0);
        outline.line_to(2.0, 1.0);
        outline.line_to(2.0, 0.0);
        let (metrics, pixels) = outline.rasterize().unwrap();
        assert_eq!((metrics.xmin, metrics.width, metrics.height), (0, 3, 1));
        assert_eq!(pixels, [128, 255, 128]);
    }
}
