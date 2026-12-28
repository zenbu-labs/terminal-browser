use pixel_core::surfaces::Rect;
use pixel_core::{Filter, MaskSampler, PxRect};

use pixel_core::scene::Item;

use crate::canvas::{Canvas, Pixels};

pub(crate) fn widen_to_backdrops(root: &Item, parts: Vec<Rect>, size: (u32, u32)) -> Vec<Rect> {
    let mut boxes = Vec::new();
    backdrop_boxes(root, None, &mut boxes);
    let touched = boxes.into_iter().filter_map(whole_pixels).any(|area| parts.iter().any(|p| p.intersects(area)));
    if touched { vec![Rect::sized(size.0, size.1)] } else { parts }
}

pub(crate) fn has_backdrop(item: &Item) -> bool {
    !item.backdrop.is_empty() || item.children.iter().any(|child| has_backdrop(child))
}

pub(crate) fn has_blend(item: &Item) -> bool {
    item.ops.iter().any(|op| matches!(op, pixel_core::scene::Op::Blend { .. })) || item.children.iter().any(|child| has_blend(child))
}

fn backdrop_boxes(item: &Item, clip: Option<PxRect>, out: &mut Vec<PxRect>) {
    if !item.backdrop.is_empty() {
        out.push(clip.map_or(item.bounds, |c| c.intersect(item.bounds)));
    }
    let inner = if item.clips { Some(clip.map_or(item.bounds, |c| c.intersect(item.bounds))) } else { clip };
    for child in &item.children {
        backdrop_boxes(child, inner, out);
    }
}

fn whole_pixels(r: PxRect) -> Option<Rect> {
    let (x, y) = (r.x.floor().max(0.0), r.y.floor().max(0.0));
    let (right, bottom) = ((r.x + r.w).ceil(), (r.y + r.h).ceil());
    (right > x && bottom > y).then_some(Rect { x: x as u32, y: y as u32, w: (right - x) as u32, h: (bottom - y) as u32 })
}

impl Canvas {
    pub(crate) fn region_in_clip(&self, r: PxRect) -> Option<Rect> {
        let (cx1, cy1, cx2, cy2) = self.clip_bounds();
        let x1 = (r.x.floor().max(0.0) as u32).clamp(cx1, cx2);
        let y1 = (r.y.floor().max(0.0) as u32).clamp(cy1, cy2);
        let x2 = ((r.x + r.w).ceil().max(0.0) as u32).clamp(x1, cx2);
        let y2 = ((r.y + r.h).ceil().max(0.0) as u32).clamp(y1, cy2);
        (x2 > x1 && y2 > y1).then_some(Rect { x: x1, y: y1, w: x2 - x1, h: y2 - y1 })
    }

    pub(crate) fn apply_filter(&mut self, region: Rect, filter: Filter) {
        match filter {
            Filter::Blur(sigma) => self.blur(region, sigma),
        }
    }

    fn blur(&mut self, region: Rect, sigma: f32) {
        let (w, h) = (region.w as usize, region.h as usize);
        if w == 0 || h == 0 || sigma <= 0.0 {
            return;
        }
        let stride = self.width as usize;
        let mut line: Vec<[u8; 4]> = Vec::with_capacity(w.max(h));
        let mut copy: Vec<[u8; 4]> = Vec::with_capacity(w.max(h));
        let at = |x: usize, y: usize| ((region.y as usize + y) * stride + region.x as usize + x) * 4;
        for radius in box_radii(sigma) {
            for y in 0..h {
                line.clear();
                line.extend((0..w).map(|x| pixel(&self.pixels, at(x, y))));
                box_line(&mut line, radius, &mut copy);
                for (x, px) in line.iter().enumerate() {
                    self.pixels[at(x, y)..at(x, y) + 4].copy_from_slice(px);
                }
            }
            for x in 0..w {
                line.clear();
                line.extend((0..h).map(|y| pixel(&self.pixels, at(x, y))));
                box_line(&mut line, radius, &mut copy);
                for (y, px) in line.iter().enumerate() {
                    self.pixels[at(x, y)..at(x, y) + 4].copy_from_slice(px);
                }
            }
        }
    }

    pub(crate) fn mask_region(&mut self, before: &Pixels, mask: &MaskSampler) {
        let region = before.rect;
        let stride = self.width as usize * 4;
        for row in 0..region.h as usize {
            let y = region.y as f32 + row as f32 + 0.5;
            for col in 0..region.w as usize {
                let m = mask.at(region.x as f32 + col as f32 + 0.5, y);
                if m >= 1.0 {
                    continue;
                }
                let dst = (region.y as usize + row) * stride + (region.x as usize + col) * 4;
                let src = (row * region.w as usize + col) * 4;
                for c in 0..4 {
                    let under = f32::from(before.rgba[src + c]);
                    let painted = f32::from(self.pixels[dst + c]);
                    self.pixels[dst + c] = (under + (painted - under) * m).round() as u8;
                }
            }
        }
    }
}

fn pixel(pixels: &[u8], i: usize) -> [u8; 4] {
    [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
}

fn box_radii(sigma: f32) -> [usize; 3] {
    let n = 3.0;
    let ideal = (12.0 * sigma * sigma / n + 1.0).sqrt();
    let mut lower = ideal.floor() as i32;
    if lower % 2 == 0 {
        lower -= 1;
    }
    let lower = lower.max(1);
    let upper = lower + 2;
    let (l, s) = (lower as f32, sigma);
    let smaller = ((12.0 * s * s - n * l * l - 4.0 * n * l - 3.0 * n) / (-4.0 * l - 4.0)).round() as i32;
    let size = |i: i32| if i < smaller { lower } else { upper };
    [0, 1, 2].map(|i| ((size(i) - 1) / 2).max(0) as usize)
}

fn box_line(line: &mut [[u8; 4]], radius: usize, copy: &mut Vec<[u8; 4]>) {
    let n = line.len();
    if n == 0 || radius == 0 {
        return;
    }
    copy.clear();
    copy.extend_from_slice(line);
    let last = n as isize - 1;
    let at = |i: isize| copy[i.clamp(0, last) as usize];
    let r = radius as isize;
    let mut sum = [0u32; 4];
    for i in -r..=r {
        let p = at(i);
        for c in 0..4 {
            sum[c] += u32::from(p[c]);
        }
    }
    let div = (2 * radius + 1) as u32;
    for (i, out) in line.iter_mut().enumerate() {
        for c in 0..4 {
            out[c] = ((sum[c] + div / 2) / div) as u8;
        }
        let (add, sub) = (at(i as isize + r + 1), at(i as isize - r));
        for c in 0..4 {
            sum[c] = sum[c] + u32::from(add[c]) - u32::from(sub[c]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pixel_core::{Mask, StopAt};

    fn px(canvas: &Canvas, x: u32, y: u32) -> [u8; 4] {
        pixel(&canvas.pixels, ((y * canvas.width + x) * 4) as usize)
    }

    #[test]
    fn a_repaint_touching_a_blurred_box_repaints_the_whole_view() {
        let blurred = Item { node: 2, bounds: PxRect { x: 10.0, y: 10.0, w: 20.0, h: 20.0 }, backdrop: vec![Filter::Blur(4.0)], ..Item::default() };
        let root = Item { node: 1, bounds: PxRect { x: 0.0, y: 0.0, w: 100.0, h: 100.0 }, children: vec![blurred.into()], ..Item::default() };
        let away = vec![Rect { x: 50, y: 50, w: 5, h: 5 }];
        assert_eq!(widen_to_backdrops(&root, away.clone(), (100, 100)), away);
        let under = vec![Rect { x: 15, y: 15, w: 2, h: 2 }];
        assert_eq!(widen_to_backdrops(&root, under, (100, 100)), vec![Rect::sized(100, 100)]);
    }

    #[test]
    fn blur_spreads_a_hard_edge_and_keeps_flat_areas_flat() {
        let mut canvas = Canvas::new(40, 4);
        canvas.fill_rect(0, 0, 20, 4, [255, 255, 255, 255]);
        canvas.fill_rect(20, 0, 20, 4, [0, 0, 0, 255]);
        canvas.blur(Rect { x: 0, y: 0, w: 40, h: 4 }, 3.0);
        assert_eq!(px(&canvas, 0, 2), [255, 255, 255, 255]);
        assert_eq!(px(&canvas, 39, 2), [0, 0, 0, 255]);
        let edge = px(&canvas, 19, 2)[0];
        assert!(edge > 60 && edge < 200, "edge {edge}");
        assert!(px(&canvas, 17, 2)[0] > px(&canvas, 22, 2)[0]);
    }

    #[test]
    fn blur_stays_inside_its_region() {
        let mut canvas = Canvas::new(20, 2);
        canvas.fill_rect(0, 0, 10, 2, [255, 255, 255, 255]);
        canvas.blur(Rect { x: 10, y: 0, w: 10, h: 2 }, 4.0);
        assert_eq!(px(&canvas, 9, 0), [255, 255, 255, 255]);
        assert_eq!(px(&canvas, 10, 0), [0, 0, 0, 0]);
    }

    #[test]
    fn mask_mixes_back_toward_what_was_under() {
        let mut canvas = Canvas::new(10, 10);
        canvas.fill_rect(0, 0, 10, 10, [0, 0, 0, 255]);
        let before = canvas.raw_copy(Rect { x: 0, y: 0, w: 10, h: 10 });
        canvas.fill_rect(0, 0, 10, 10, [200, 200, 200, 255]);
        let mask = Mask { from: (0.0, 0.0), to: (0.0, 1.0), stops: vec![(StopAt::Px(0.0), 0.0), (StopAt::Px(10.0), 1.0)] };
        canvas.mask_region(&before, &mask.sampler(0.0, 0.0, 10.0, 10.0));
        assert_eq!(px(&canvas, 5, 0)[0], 10);
        assert_eq!(px(&canvas, 5, 5)[0], 110);
        assert!(px(&canvas, 5, 9)[0] >= 189);
    }
}
