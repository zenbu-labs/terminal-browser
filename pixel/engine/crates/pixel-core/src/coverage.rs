pub struct Outline {
    contours: Vec<Vec<(f32, f32)>>,
    scale: f32,
    shift: f32,
}

impl Outline {
    pub fn of(face: &ttf_parser::Face<'_>, id: ttf_parser::GlyphId, px: f32, shift: f32) -> Option<Self> {
        let mut outline = Self { contours: Vec::new(), scale: px / f32::from(face.units_per_em()), shift };
        face.outline_glyph(id, &mut outline)?;
        outline.contours.retain(|contour| contour.len() > 2);
        Some(outline)
    }

    fn at(&self, x: f32, y: f32) -> (f32, f32) {
        (x * self.scale + self.shift, y * self.scale)
    }

    fn last(&self) -> (f32, f32) {
        self.contours.last().and_then(|contour| contour.last().copied()).unwrap_or_default()
    }

    fn push(&mut self, point: (f32, f32)) {
        if let Some(contour) = self.contours.last_mut() {
            contour.push(point);
        }
    }

    pub fn rasterize(&self) -> Option<(fontdue::Metrics, Vec<u8>)> {
        let points = self.contours.iter().flatten();
        let (mut x_min, mut y_min, mut x_max, mut y_max) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
        for &(x, y) in points {
            (x_min, y_min, x_max, y_max) = (x_min.min(x), y_min.min(y), x_max.max(x), y_max.max(y));
        }
        if x_min > x_max {
            return None;
        }
        let (left, bottom) = (x_min.floor(), y_min.floor());
        let (width, height) = ((x_max.ceil() - left) as usize, (y_max.ceil() - bottom) as usize);
        let top = bottom + height as f32;
        let mut raster = Raster { width, height, area: vec![0.0; width * height + width + 4] };
        for contour in &self.contours {
            for i in 0..contour.len() {
                let (a, b) = (contour[i], contour[(i + 1) % contour.len()]);
                raster.line((a.0 - left, top - a.1), (b.0 - left, top - b.1));
            }
        }
        let metrics = fontdue::Metrics { xmin: left as i32, ymin: bottom as i32, width, height, ..Default::default() };
        Some((metrics, raster.coverage()))
    }
}

impl ttf_parser::OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        let point = self.at(x, y);
        self.contours.push(vec![point]);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let point = self.at(x, y);
        self.push(point);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let (p0, c, p1) = (self.last(), self.at(x1, y1), self.at(x, y));
        let deviation = (p0.0 - 2.0 * c.0 + p1.0).hypot(p0.1 - 2.0 * c.1 + p1.1);
        let steps = (1.0 + (3.0 * deviation).sqrt().sqrt().floor()).min(16.0) as usize;
        for step in 1..=steps {
            let t = step as f32 / steps as f32;
            let u = 1.0 - t;
            self.push((u * u * p0.0 + 2.0 * u * t * c.0 + t * t * p1.0, u * u * p0.1 + 2.0 * u * t * c.1 + t * t * p1.1));
        }
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let (p0, c1, c2, p1) = (self.last(), self.at(x1, y1), self.at(x2, y2), self.at(x, y));
        let steps = 12;
        for step in 1..=steps {
            let t = step as f32 / steps as f32;
            let u = 1.0 - t;
            let (a, b, c, d) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
            self.push((a * p0.0 + b * c1.0 + c * c2.0 + d * p1.0, a * p0.1 + b * c1.1 + c * c2.1 + d * p1.1));
        }
    }
    fn close(&mut self) {}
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
