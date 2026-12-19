use crate::style::Color;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LineCap {
    Butt,
    #[default]
    Round,
    Square,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LineJoin {
    Miter,
    #[default]
    Round,
    Bevel,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShapeStroke {
    pub width: f32,
    pub color: Color,
    pub cap: LineCap,
    pub join: LineJoin,
    pub dash: Vec<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PathCmd {
    MoveTo(f32, f32),
    LineTo(f32, f32),
    QuadTo(f32, f32, f32, f32),
    CubicTo(f32, f32, f32, f32, f32, f32),
    Close,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShapeProps {
    pub cmds: Vec<PathCmd>,
    pub stroke: Option<ShapeStroke>,
    pub fill: Option<Color>,
    pub view_box: Option<f32>,
    pub glyph: Option<String>,
}

struct Scanner<'a> {
    s: &'a [u8],
    i: usize,
}

impl Scanner<'_> {
    fn skip_separators(&mut self) {
        while self.i < self.s.len() && (self.s[self.i].is_ascii_whitespace() || self.s[self.i] == b',') {
            self.i += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.s.get(self.i).copied()
    }

    fn digits(&mut self) -> usize {
        let from = self.i;
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.i += 1;
        }
        self.i - from
    }

    fn num(&mut self) -> Option<f32> {
        self.skip_separators();
        let from = self.i;
        if matches!(self.peek(), Some(b'+' | b'-')) {
            self.i += 1;
        }
        let mut count = self.digits();
        if self.peek() == Some(b'.') {
            self.i += 1;
            count += self.digits();
        }
        if count == 0 {
            self.i = from;
            return None;
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            let mark = self.i;
            self.i += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.i += 1;
            }
            if self.digits() == 0 {
                self.i = mark;
            }
        }
        std::str::from_utf8(&self.s[from..self.i]).ok()?.parse().ok()
    }

    fn flag(&mut self) -> Option<bool> {
        self.skip_separators();
        let flag = match self.peek()? {
            b'0' => false,
            b'1' => true,
            _ => return None,
        };
        self.i += 1;
        Some(flag)
    }

    fn nums<const N: usize>(&mut self) -> Option<[f32; N]> {
        let mut out = [0.0; N];
        for slot in &mut out {
            *slot = self.num()?;
        }
        Some(out)
    }
}

pub fn parse_path_data(d: &str) -> Vec<PathCmd> {
    let mut scan = Scanner { s: d.as_bytes(), i: 0 };
    let mut cmds = Vec::new();
    let (mut x, mut y) = (0.0f32, 0.0f32);
    let (mut start_x, mut start_y) = (0.0f32, 0.0f32);
    let mut cubic_ctrl: Option<(f32, f32)> = None;
    let mut quad_ctrl: Option<(f32, f32)> = None;
    let mut verb: Option<u8> = None;
    loop {
        scan.skip_separators();
        let Some(next) = scan.peek() else { break };
        if next.is_ascii_alphabetic() {
            scan.i += 1;
            verb = Some(next);
            if next.eq_ignore_ascii_case(&b'z') {
                cmds.push(PathCmd::Close);
                (x, y) = (start_x, start_y);
                (cubic_ctrl, quad_ctrl) = (None, None);
                verb = None;
                continue;
            }
        }
        let Some(v) = verb else { break };
        let (ox, oy) = if v.is_ascii_lowercase() { (x, y) } else { (0.0, 0.0) };
        let (mut next_cubic, mut next_quad) = (None, None);
        match v.to_ascii_uppercase() {
            b'M' => {
                let Some([px, py]) = scan.nums() else { break };
                (x, y) = (ox + px, oy + py);
                (start_x, start_y) = (x, y);
                cmds.push(PathCmd::MoveTo(x, y));
                verb = Some(if v.is_ascii_lowercase() { b'l' } else { b'L' });
            }
            b'L' => {
                let Some([px, py]) = scan.nums() else { break };
                (x, y) = (ox + px, oy + py);
                cmds.push(PathCmd::LineTo(x, y));
            }
            b'H' => {
                let Some(px) = scan.num() else { break };
                x = ox + px;
                cmds.push(PathCmd::LineTo(x, y));
            }
            b'V' => {
                let Some(py) = scan.num() else { break };
                y = oy + py;
                cmds.push(PathCmd::LineTo(x, y));
            }
            b'C' | b'S' => {
                let (c1, [c2x, c2y, px, py]) = if v.eq_ignore_ascii_case(&b'c') {
                    let Some([c1x, c1y, c2x, c2y, px, py]) = scan.nums() else { break };
                    ((ox + c1x, oy + c1y), [c2x, c2y, px, py])
                } else {
                    let Some(rest) = scan.nums() else { break };
                    (cubic_ctrl.map_or((x, y), |(cx, cy)| (2.0 * x - cx, 2.0 * y - cy)), rest)
                };
                let c2 = (ox + c2x, oy + c2y);
                (x, y) = (ox + px, oy + py);
                cmds.push(PathCmd::CubicTo(c1.0, c1.1, c2.0, c2.1, x, y));
                next_cubic = Some(c2);
            }
            b'Q' | b'T' => {
                let (c, [px, py]) = if v.eq_ignore_ascii_case(&b'q') {
                    let Some([cx, cy, px, py]) = scan.nums() else { break };
                    ((ox + cx, oy + cy), [px, py])
                } else {
                    let Some(rest) = scan.nums() else { break };
                    (quad_ctrl.map_or((x, y), |(cx, cy)| (2.0 * x - cx, 2.0 * y - cy)), rest)
                };
                (x, y) = (ox + px, oy + py);
                cmds.push(PathCmd::QuadTo(c.0, c.1, x, y));
                next_quad = Some(c);
            }
            b'A' => {
                let Some([rx, ry, rotation]) = scan.nums() else { break };
                let (Some(large), Some(sweep)) = (scan.flag(), scan.flag()) else { break };
                let Some([px, py]) = scan.nums() else { break };
                let to = (ox + px, oy + py);
                arc(&mut cmds, (x, y), (rx, ry), rotation, large, sweep, to);
                (x, y) = to;
            }
            _ => break,
        }
        (cubic_ctrl, quad_ctrl) = (next_cubic, next_quad);
    }
    cmds
}

fn arc(cmds: &mut Vec<PathCmd>, from: (f32, f32), radii: (f32, f32), rotation: f32, large: bool, sweep: bool, to: (f32, f32)) {
    if from == to {
        return;
    }
    let (mut rx, mut ry) = (f64::from(radii.0.abs()), f64::from(radii.1.abs()));
    if rx == 0.0 || ry == 0.0 {
        cmds.push(PathCmd::LineTo(to.0, to.1));
        return;
    }
    let (x1, y1, x2, y2) = (f64::from(from.0), f64::from(from.1), f64::from(to.0), f64::from(to.1));
    let (sin, cos) = f64::from(rotation).to_radians().sin_cos();
    let (hx, hy) = ((x1 - x2) / 2.0, (y1 - y2) / 2.0);
    let (x1p, y1p) = (cos * hx + sin * hy, -sin * hx + cos * hy);
    let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if lambda > 1.0 {
        rx *= lambda.sqrt();
        ry *= lambda.sqrt();
    }
    let numerator = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    let denominator = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    let coef = (numerator / denominator).max(0.0).sqrt() * if large == sweep { -1.0 } else { 1.0 };
    let (cxp, cyp) = (coef * rx * y1p / ry, -coef * ry * x1p / rx);
    let (cx, cy) = (cos * cxp - sin * cyp + (x1 + x2) / 2.0, sin * cxp + cos * cyp + (y1 + y2) / 2.0);
    let angle = |ux: f64, uy: f64, vx: f64, vy: f64| (ux * vy - uy * vx).atan2(ux * vx + uy * vy);
    let start = angle(1.0, 0.0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let mut delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if !sweep && delta > 0.0 {
        delta -= std::f64::consts::TAU;
    } else if sweep && delta < 0.0 {
        delta += std::f64::consts::TAU;
    }
    let segments = (delta.abs() / std::f64::consts::FRAC_PI_2).ceil().max(1.0) as usize;
    let step = delta / segments as f64;
    let t = 4.0 / 3.0 * (step / 4.0).tan();
    let map = |ux: f64, uy: f64| ((cx + rx * cos * ux - ry * sin * uy) as f32, (cy + rx * sin * ux + ry * cos * uy) as f32);
    for i in 0..segments {
        let a1 = start + step * i as f64;
        let a2 = a1 + step;
        let (s1, c1) = a1.sin_cos();
        let (s2, c2) = a2.sin_cos();
        let p1 = map(c1 - t * s1, s1 + t * c1);
        let p2 = map(c2 + t * s2, s2 - t * c2);
        let end = if i + 1 == segments { to } else { map(c2, s2) };
        cmds.push(PathCmd::CubicTo(p1.0, p1.1, p2.0, p2.1, end.0, end.1));
    }
}

pub fn build_path(cmds: &[PathCmd]) -> Option<tiny_skia::Path> {
    let mut pb = tiny_skia::PathBuilder::new();
    for cmd in cmds {
        match *cmd {
            PathCmd::MoveTo(x, y) => pb.move_to(x, y),
            PathCmd::LineTo(x, y) => pb.line_to(x, y),
            PathCmd::QuadTo(cx, cy, x, y) => pb.quad_to(cx, cy, x, y),
            PathCmd::CubicTo(c1x, c1y, c2x, c2y, x, y) => pb.cubic_to(c1x, c1y, c2x, c2y, x, y),
            PathCmd::Close => pb.close(),
        }
    }
    pb.finish()
}

fn points(cmd: &PathCmd) -> Vec<(f32, f32)> {
    match *cmd {
        PathCmd::MoveTo(x, y) | PathCmd::LineTo(x, y) => vec![(x, y)],
        PathCmd::QuadTo(cx, cy, x, y) => vec![(cx, cy), (x, y)],
        PathCmd::CubicTo(c1x, c1y, c2x, c2y, x, y) => vec![(c1x, c1y), (c2x, c2y), (x, y)],
        PathCmd::Close => Vec::new(),
    }
}

pub fn split_dots(cmds: &[PathCmd]) -> (Vec<PathCmd>, Vec<PathCmd>) {
    let (mut lines, mut dots) = (Vec::new(), Vec::new());
    let mut start = 0;
    while start < cmds.len() {
        let end = cmds[start + 1..].iter().position(|cmd| matches!(cmd, PathCmd::MoveTo(..))).map_or(cmds.len(), |at| start + 1 + at);
        let subpath = &cmds[start..end];
        let all: Vec<(f32, f32)> = subpath.iter().flat_map(points).collect();
        let dot = subpath.len() > 1 && all.iter().all(|point| *point == all[0]);
        if dot { &mut dots } else { &mut lines }.extend_from_slice(subpath);
        start = end;
    }
    (lines, dots)
}

pub fn skia_stroke(stroke: &ShapeStroke, scale: f32) -> tiny_skia::Stroke {
    tiny_skia::Stroke {
        width: (stroke.width * scale).max(0.1),
        line_cap: match stroke.cap {
            LineCap::Butt => tiny_skia::LineCap::Butt,
            LineCap::Round => tiny_skia::LineCap::Round,
            LineCap::Square => tiny_skia::LineCap::Square,
        },
        line_join: match stroke.join {
            LineJoin::Miter => tiny_skia::LineJoin::Miter,
            LineJoin::Round => tiny_skia::LineJoin::Round,
            LineJoin::Bevel => tiny_skia::LineJoin::Bevel,
        },
        dash: if !stroke.dash.is_empty() && stroke.dash.iter().all(|d| *d >= 0.0) && stroke.dash.iter().any(|d| *d > 0.0) {
            let once = stroke.dash.iter().map(|d| d * scale);
            tiny_skia::StrokeDash::new(if stroke.dash.len().is_multiple_of(2) { once.collect() } else { once.clone().chain(once).collect() }, 0.0)
        } else {
            None
        },
        ..tiny_skia::Stroke::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_path_handles_verbs_and_negatives() {
        let cmds = parse_path_data("M 0 0 L 10 -5 C 1 2 3 4 5 6 Z");
        assert_eq!(
            cmds,
            vec![
                PathCmd::MoveTo(0.0, 0.0),
                PathCmd::LineTo(10.0, -5.0),
                PathCmd::CubicTo(1.0, 2.0, 3.0, 4.0, 5.0, 6.0),
                PathCmd::Close,
            ]
        );
    }

    #[test]
    fn parse_path_repeats_implicit_lineto_after_moveto() {
        let cmds = parse_path_data("M0,0 10,10 20,0");
        assert_eq!(
            cmds,
            vec![
                PathCmd::MoveTo(0.0, 0.0),
                PathCmd::LineTo(10.0, 10.0),
                PathCmd::LineTo(20.0, 0.0),
            ]
        );
    }

    #[test]
    fn parse_path_handles_horizontal_vertical_and_relative_verbs() {
        let cmds = parse_path_data("M10,10 H20 V30 h-5 v-5 l1,1 m2,2 l1-1 z");
        assert_eq!(
            cmds,
            vec![
                PathCmd::MoveTo(10.0, 10.0),
                PathCmd::LineTo(20.0, 10.0),
                PathCmd::LineTo(20.0, 30.0),
                PathCmd::LineTo(15.0, 30.0),
                PathCmd::LineTo(15.0, 25.0),
                PathCmd::LineTo(16.0, 26.0),
                PathCmd::MoveTo(18.0, 28.0),
                PathCmd::LineTo(19.0, 27.0),
                PathCmd::Close,
            ]
        );
    }

    #[test]
    fn parse_path_reads_packed_numbers_and_arc_flags() {
        let cmds = parse_path_data("M1.5.5L-2e1-3 a5 5 0 014 4");
        assert_eq!(cmds[0], PathCmd::MoveTo(1.5, 0.5));
        assert_eq!(cmds[1], PathCmd::LineTo(-20.0, -3.0));
        let PathCmd::CubicTo(.., x, y) = *cmds.last().unwrap() else { panic!("expected the arc to end in a curve") };
        assert_eq!((x, y), (-16.0, 1.0));
    }

    #[test]
    fn parse_path_reflects_smooth_control_points() {
        let cmds = parse_path_data("M0 0 C0 10 10 10 10 0 S20 -10 20 0 Q25 5 30 0 T40 0");
        assert_eq!(cmds[2], PathCmd::CubicTo(10.0, -10.0, 20.0, -10.0, 20.0, 0.0));
        assert_eq!(cmds[4], PathCmd::QuadTo(35.0, -5.0, 40.0, 0.0));
    }

    #[test]
    fn split_dots_separates_zero_length_subpaths() {
        let (lines, dots) = split_dots(&parse_path_data("M10 10 H10 M20 20 H36 M5 5 Z"));
        assert_eq!(lines, vec![PathCmd::MoveTo(20.0, 20.0), PathCmd::LineTo(36.0, 20.0)]);
        assert_eq!(dots, vec![PathCmd::MoveTo(10.0, 10.0), PathCmd::LineTo(10.0, 10.0), PathCmd::MoveTo(5.0, 5.0), PathCmd::Close]);
    }

    #[test]
    fn half_circle_arc_passes_through_its_far_point() {
        let cmds = parse_path_data("M0 0 A10 10 0 0 1 20 0");
        assert_eq!(cmds.len(), 3);
        let PathCmd::CubicTo(.., x, y) = cmds[1] else { panic!("expected a curve") };
        assert!((x - 10.0).abs() < 1e-3 && (y + 10.0).abs() < 1e-3, "midpoint was {x},{y}");
        let PathCmd::CubicTo(.., x, y) = cmds[2] else { panic!("expected a curve") };
        assert_eq!((x, y), (20.0, 0.0));
    }
}

pub fn rounded_rect_path(
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    radius: [f32; 4],
) -> Option<tiny_skia::Path> {
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    let mut r = radius.map(|r| r.max(0.0).min(w / 2.0).min(h / 2.0));
    for v in &mut r {
        if *v < 0.5 {
            *v = 0.0;
        }
    }
    let [tl, tr, br, bl] = r;
    if r == [0.0; 4] {
        return Some(tiny_skia::PathBuilder::from_rect(
            tiny_skia::Rect::from_xywh(x, y, w, h)?,
        ));
    }
    const K: f32 = 0.552_284_8; // circle approximation
    let mut pb = tiny_skia::PathBuilder::new();
    pb.move_to(x + tl, y);
    pb.line_to(x + w - tr, y);
    if tr > 0.0 {
        let k = tr * (1.0 - K);
        pb.cubic_to(x + w - k, y, x + w, y + k, x + w, y + tr);
    }
    pb.line_to(x + w, y + h - br);
    if br > 0.0 {
        let k = br * (1.0 - K);
        pb.cubic_to(x + w, y + h - k, x + w - k, y + h, x + w - br, y + h);
    }
    pb.line_to(x + bl, y + h);
    if bl > 0.0 {
        let k = bl * (1.0 - K);
        pb.cubic_to(x + k, y + h, x, y + h - k, x, y + h - bl);
    }
    pb.line_to(x, y + tl);
    if tl > 0.0 {
        let k = tl * (1.0 - K);
        pb.cubic_to(x, y + k, x + k, y, x + tl, y);
    }
    pb.close();
    pb.finish()
}
