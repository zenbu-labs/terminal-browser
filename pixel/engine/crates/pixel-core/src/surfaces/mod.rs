

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

mod convert;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OpaqueArea {
    pub surface: Option<u32>,
    pub rect: Rect,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SurfacePlacement {
    pub surface: u32,
    pub rect: [f32; 4],
    pub visible: [f32; 4],
    pub size: (u32, u32),
    pub scroll_tree: Option<Arc<ScrollTree>>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ScrollTree {
    pub nodes: Vec<ScrollNode>,
    pub drawn_layers: Vec<DrawnLayer>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DrawnLayer {
    pub layer_id: i32,
    pub rect: (i32, i32, u32, u32),
    pub scroll_node_id: i32,
    pub contents_opaque: bool,
    pub translation: Option<(i32, i32)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ScrollNode {
    pub element_id: u64,
    pub id: i32,
    pub parent_id: i32,
    pub transform_id: i32,
    pub container_scroll_node_id: i32,
    pub container_origin: (i32, i32),
    pub container_bounds: (u32, u32),
    pub bounds: (u32, u32),
    pub scroll_offset: (f32, f32),
    pub user_scrollable_horizontal: bool,
    pub user_scrollable_vertical: bool,
    pub is_composited: bool,
    pub scrolls_inner_viewport: bool,
    pub scrolls_outer_viewport: bool,
    pub to_screen: [f32; 16],
    pub container_to_screen: [f32; 16],
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SurfaceCover {
    pub surface: u32,
    pub rect: [f32; 4],
    pub opaque: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SurfaceLayout {
    pub placements: Vec<SurfacePlacement>,
    pub covers: Vec<SurfaceCover>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

impl Rect {
    pub fn sized(w: u32, h: u32) -> Self {
        Self { x: 0, y: 0, w, h }
    }

    pub fn is_empty(self) -> bool {
        self.w == 0 || self.h == 0
    }

    pub fn covering(area: crate::tree::PxRect) -> Rect {
        let (x, y) = (area.x.floor().max(0.0), area.y.floor().max(0.0));
        Rect {
            x: x as u32,
            y: y as u32,
            w: ((area.x + area.w).ceil() - x).max(0.0) as u32,
            h: ((area.y + area.h).ceil() - y).max(0.0) as u32,
        }
    }

    pub fn union(self, other: Rect) -> Rect {
        if self.is_empty() {
            return other;
        }
        if other.is_empty() {
            return self;
        }
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        Rect {
            x,
            y,
            w: (self.x + self.w).max(other.x + other.w) - x,
            h: (self.y + self.h).max(other.y + other.h) - y,
        }
    }

    pub fn clamped(self, width: u32, height: u32) -> Rect {
        let x = self.x.min(width);
        let y = self.y.min(height);
        Rect {
            x,
            y,
            w: self.w.min(width - x),
            h: self.h.min(height - y),
        }
    }

    pub fn area(self) -> u64 {
        u64::from(self.w) * u64::from(self.h)
    }

    pub fn contains(self, other: Rect) -> bool {
        !other.is_empty()
            && other.x >= self.x
            && other.y >= self.y
            && other.x + other.w <= self.x + self.w
            && other.y + other.h <= self.y + self.h
    }

    pub fn intersects(self, other: Rect) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && self.x < other.x + other.w
            && other.x < self.x + self.w
            && self.y < other.y + other.h
            && other.y < self.y + self.h
    }
}

/// One row of a compared region that differs, as the pixel span `[x0, x1)`.
#[derive(Clone, Copy, Debug)]
pub struct RowChange {
    pub y: u32,
    pub x0: u32,
    pub x1: u32,
}

// https://github.com/zenbu-labs/pixel/pull/18
pub const IMAGE_OVERHEAD_PX: u64 = 30_000;
const MAX_CHANGED_RECTS: usize = 32;

/// Blank pixels a rect covering both would add over keeping them apart.
fn wasted(a: Rect, b: Rect) -> u64 {
    a.union(b).area().saturating_sub(a.area() + b.area())
}
const MAX_DAMAGE_RECTS: usize = 16;
const DAMAGE_MERGE_SLACK_PX: u64 = 8_192;

pub fn merge_damage(mut rects: Vec<Rect>) -> Vec<Rect> {
    rects.retain(|r| !r.is_empty());
    let mut merged = true;
    while merged {
        merged = false;
        'search: for i in 0..rects.len() {
            for j in i + 1..rects.len() {
                if rects[i].intersects(rects[j]) || wasted(rects[i], rects[j]) <= DAMAGE_MERGE_SLACK_PX {
                    rects[i] = rects[i].union(rects[j]);
                    rects.swap_remove(j);
                    merged = true;
                    break 'search;
                }
            }
        }
    }
    while rects.len() > MAX_DAMAGE_RECTS {
        let mut best = (0, 1, u64::MAX);
        for i in 0..rects.len() {
            for j in i + 1..rects.len() {
                let cost = wasted(rects[i], rects[j]);
                if cost < best.2 {
                    best = (i, j, cost);
                }
            }
        }
        rects[best.0] = rects[best.0].union(rects[best.1]);
        rects.swap_remove(best.1);
    }
    rects.sort_by_key(|r| (r.y, r.x));
    rects
}

pub fn group_rects(rects: impl IntoIterator<Item = Rect>) -> Vec<Rect> {
    let mut out: Vec<Rect> = Vec::new();
    for rect in rects {
        if rect.is_empty() {
            continue;
        }
        let full = out.len() >= MAX_CHANGED_RECTS;
        match out.last_mut() {
            Some(last) if full || wasted(*last, rect) < IMAGE_OVERHEAD_PX => *last = last.union(rect),
            _ => out.push(rect),
        }
    }
    out
}

pub fn rects_from_rows(changes: Vec<RowChange>) -> Vec<Rect> {
    group_rects(changes.into_iter().map(|c| Rect { x: c.x0, y: c.y, w: c.x1 - c.x0, h: 1 }))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SurfaceShift {
    pub rect: Rect,
    pub dy: i32,
}

pub struct SurfaceUpdate {
    pub changed: Vec<Rect>,
    pub shift: Option<SurfaceShift>,
}

pub struct Surface {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
    pub scroll_tree: Option<Arc<ScrollTree>>,
}

thread_local! {
    static SURFACES: RefCell<HashMap<u32, Surface>> = RefCell::new(HashMap::new());
}

fn translation(m: &[f32; 16]) -> Option<(f32, f32)> {
    let linear = m[0] == 1.0 && m[1] == 0.0 && m[3] == 0.0 && m[4] == 0.0 && m[5] == 1.0 && m[7] == 0.0 && m[15] == 1.0;
    linear.then_some((m[12], m[13]))
}

fn scroll_node_region(node: &ScrollNode, width: u32, height: u32) -> Option<Rect> {
    let (tx, ty) = translation(&node.container_to_screen)?;
    let x = tx + node.container_origin.0 as f32;
    let y = ty + node.container_origin.1 as f32;
    if (x - x.round()).abs() > 1e-3 || (y - y.round()).abs() > 1e-3 {
        return None;
    }
    let (x0, y0) = (x.round() as i64, y.round() as i64);
    let right = (x0 + i64::from(node.container_bounds.0)).clamp(0, i64::from(width));
    let bottom = (y0 + i64::from(node.container_bounds.1)).clamp(0, i64::from(height));
    let left = x0.clamp(0, i64::from(width));
    let top = y0.clamp(0, i64::from(height));
    (right > left && bottom > top).then_some(Rect {
        x: left as u32,
        y: top as u32,
        w: (right - left) as u32,
        h: (bottom - top) as u32,
    })
}

fn scroll_shift(old: Option<&ScrollTree>, new: Option<&ScrollTree>, width: u32, height: u32) -> Option<SurfaceShift> {
    let (old, new) = (old?, new?);
    let mut best: Option<SurfaceShift> = None;
    for node in new.nodes.iter().filter(|node| node.transform_id >= 0 && node.is_composited && !node.scrolls_inner_viewport) {
        let Some(was) = old.nodes.iter().find(|was| was.element_id == node.element_id) else { continue };
        let moved = (node.scroll_offset.0 - was.scroll_offset.0).abs() > 1e-3 || (node.scroll_offset.1 - was.scroll_offset.1).abs() > 1e-3;
        if !moved {
            continue;
        }
        let (Some((now_x, now_y)), Some((was_x, was_y))) = (translation(&node.to_screen), translation(&was.to_screen)) else { continue };
        if (now_x - was_x).abs() > 1e-3 {
            continue;
        }
        let dy = (now_y - was_y).round() as i32;
        if dy == 0 || dy.unsigned_abs() >= height {
            continue;
        }
        let Some(rect) = scroll_node_region(node, width, height) else { continue };
        if best.is_none_or(|best| rect.area() > best.rect.area()) {
            best = Some(SurfaceShift { rect, dy });
        }
    }
    best
}

pub fn write(
    id: u32,
    width: u32,
    height: u32,
    damage: Option<&[Rect]>,
    bgra: &[u8],
    stride: usize,
) -> Vec<Rect> {
    write_with_scroll(id, width, height, damage, bgra, stride, None).changed
}

pub fn write_with_scroll(
    id: u32,
    width: u32,
    height: u32,
    damage: Option<&[Rect]>,
    bgra: &[u8],
    stride: usize,
    scroll_tree: Option<Arc<ScrollTree>>,
) -> SurfaceUpdate {
    SURFACES.with_borrow_mut(|surfaces| {
        let surface = surfaces.entry(id).or_insert(Surface {
            width: 0,
            height: 0,
            pixels: Vec::new(),
            scroll_tree: None,
        });
        let resized = surface.width != width || surface.height != height;
        if resized {
            surface.width = width;
            surface.height = height;
            surface
                .pixels
                .resize(width as usize * height as usize * 4, 0);
        }
        if resized {
            let whole = Rect::sized(width, height);
            convert::region(&mut surface.pixels, width, bgra, stride, whole);
            surface.scroll_tree = scroll_tree;
            return SurfaceUpdate { changed: vec![whole], shift: None };
        }
        let whole = [Rect::sized(width, height)];
        if let Some(shift) = scroll_shift(surface.scroll_tree.as_deref(), scroll_tree.as_deref(), width, height) {
            let row_bytes = width as usize * 4;
            let left = shift.rect.x as usize * 4;
            let right = (shift.rect.x + shift.rect.w) as usize * 4;
            let top = shift.rect.y as usize;
            crate::parallel::move_rows(&mut surface.pixels, row_bytes, left..right, top..top + shift.rect.h as usize, shift.dy as isize, 1 << 20);
            let changed = convert::region_tight_full(&mut surface.pixels, width, bgra, stride);
            surface.scroll_tree = scroll_tree;
            return SurfaceUpdate { changed, shift: Some(shift) };
        }
        let regions: &[Rect] = damage.unwrap_or(&whole);
        let mut changed: Vec<Rect> = Vec::new();
        for region in regions {
            let region = region.clamped(width, height);
            if region.is_empty() {
                continue;
            }
            changed.extend(convert::region_tight(&mut surface.pixels, width, bgra, stride, region));
        }
        if changed.is_empty() {
            crate::profiler::count("surface.unchanged", || 1);
        }
        surface.scroll_tree = scroll_tree;
        SurfaceUpdate { changed, shift: None }
    })
}

pub fn remove(id: u32) {
    SURFACES.with_borrow_mut(|surfaces| {
        surfaces.remove(&id);
    });
}

pub fn with<R>(id: u32, read: impl FnOnce(&Surface) -> R) -> Option<R> {
    SURFACES.with_borrow(|surfaces| surfaces.get(&id).map(read))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bgra(pixels: &[[u8; 4]]) -> Vec<u8> {
        pixels.iter().flatten().copied().collect()
    }


    fn outer_tree(translation_y: f32) -> Option<Arc<ScrollTree>> {
        let mut identity = [0.0f32; 16];
        identity[0] = 1.0;
        identity[5] = 1.0;
        identity[10] = 1.0;
        identity[15] = 1.0;
        let mut to_screen = identity;
        to_screen[13] = translation_y;
        Some(Arc::new(ScrollTree {
            nodes: vec![ScrollNode {
                element_id: 7,
                id: 2,
                parent_id: 1,
                transform_id: 2,
                container_scroll_node_id: -1,
                container_origin: (0, 0),
                container_bounds: (1, 8),
                bounds: (1, 80),
                scroll_offset: (0.0, -translation_y),
                user_scrollable_horizontal: false,
                user_scrollable_vertical: true,
                is_composited: true,
                scrolls_inner_viewport: false,
                scrolls_outer_viewport: true,
                to_screen,
                container_to_screen: identity,
            }],
            drawn_layers: Vec::new(),
        }))
    }

    fn frame(rows: &[[u8; 4]]) -> Vec<u8> {
        rows.iter().flatten().copied().collect()
    }

    #[test]
    fn a_scrolled_surface_shifts_its_stored_pixels_and_reports_only_the_new_rows() {
        let old: Vec<[u8; 4]> = (0..8).map(|y| [y * 10, y * 10 + 1, y * 10 + 2, 255]).collect();
        let mut next: Vec<[u8; 4]> = old[2..].to_vec();
        next.extend([[100, 100, 100, 255], [101, 101, 101, 255]]);
        let id = 0x5c00_0001;
        let first = write_with_scroll(id, 1, 8, None, &frame(&old), 4, outer_tree(0.0));
        assert_eq!(first.changed, vec![Rect::sized(1, 8)]);
        assert_eq!(first.shift, None);
        let update = write_with_scroll(id, 1, 8, None, &frame(&next), 4, outer_tree(-2.0));
        assert_eq!(update.shift, Some(SurfaceShift { rect: Rect::sized(1, 8), dy: -2 }));
        assert_eq!(update.changed, vec![Rect { x: 0, y: 6, w: 1, h: 2 }]);
        let stored = with(id, |surface| surface.pixels.clone()).unwrap();
        assert_eq!(stored, frame(&next));
        remove(id);
    }

    #[test]
    fn a_fixed_header_over_a_scrolled_surface_is_reported_changed() {
        let old: Vec<[u8; 4]> = (0..8).map(|y| [y * 10, y * 10 + 1, y * 10 + 2, 255]).collect();
        let mut next: Vec<[u8; 4]> = vec![[250, 250, 250, 255]];
        next.extend(old[3..].iter().copied());
        next.extend([[100, 100, 100, 255], [101, 101, 101, 255]]);
        let id = 0x5c00_0002;
        write_with_scroll(id, 1, 8, None, &frame(&old), 4, outer_tree(0.0));
        let update = write_with_scroll(id, 1, 8, None, &frame(&next), 4, outer_tree(-2.0));
        assert_eq!(update.shift.map(|s| s.dy), Some(-2));
        let changed = update.changed;
        assert!(changed.iter().any(|r| r.y <= 0 && r.y + r.h > 0), "{changed:?}");
        assert!(changed.iter().any(|r| r.y <= 6 && r.y + r.h > 7), "{changed:?}");
        let stored = with(id, |surface| surface.pixels.clone()).unwrap();
        assert_eq!(stored, frame(&next));
        remove(id);
    }

    fn inner_tree(translation_y: f32) -> Option<Arc<ScrollTree>> {
        let mut tree = (**outer_tree(translation_y).as_ref().unwrap()).clone();
        let node = &mut tree.nodes[0];
        node.scrolls_outer_viewport = false;
        node.container_origin = (0, 2);
        node.container_bounds = (1, 4);
        Some(Arc::new(tree))
    }

    #[test]
    fn a_scrolled_inner_container_shifts_only_its_own_region() {
        let old: Vec<[u8; 4]> = (0..8).map(|y| [y * 10, y * 10 + 1, y * 10 + 2, 255]).collect();
        let mut next = old.clone();
        for y in 2..6 {
            next[y * 1] = old[(y + 2) * 1];
        }
        next[4] = [100, 100, 100, 255];
        next[5] = [101, 101, 101, 255];
        let id = 0x5c00_0003;
        write_with_scroll(id, 1, 8, None, &frame(&old), 4, inner_tree(0.0));
        let update = write_with_scroll(id, 1, 8, None, &frame(&next), 4, inner_tree(-2.0));
        assert_eq!(update.shift, Some(SurfaceShift { rect: Rect { x: 0, y: 2, w: 1, h: 4 }, dy: -2 }));
        let stored = with(id, |surface| surface.pixels.clone()).unwrap();
        assert_eq!(stored, frame(&next));
        remove(id);
    }

    #[test]
    fn union_of_disjoint_rects_covers_both() {
        let a = Rect { x: 2, y: 3, w: 1, h: 1 };
        let b = Rect { x: 8, y: 1, w: 2, h: 4 };
        assert_eq!(a.union(b), Rect { x: 2, y: 1, w: 8, h: 4 });
        assert_eq!(a.union(Rect::default()), a);
        assert_eq!(Rect::default().union(b), b);
    }

    #[test]
    fn a_rect_running_past_the_surface_is_clipped_to_it() {
        let rect = Rect { x: 6, y: 0, w: 10, h: 10 };
        assert_eq!(rect.clamped(8, 4), Rect { x: 6, y: 0, w: 2, h: 4 });
    }

    #[test]
    fn a_first_frame_or_a_resize_writes_the_whole_surface_whatever_the_damage() {
        let source = bgra(&[[1, 2, 3, 4]]);
        let damage = Rect { x: 0, y: 0, w: 1, h: 1 };
        assert_eq!(write(1, 1, 1, Some(&[damage]), &source, 4), vec![Rect::sized(1, 1)]);
        with(1, |s| assert_eq!(s.pixels, source)).unwrap();
        let grown = bgra(&[[1, 2, 3, 4], [5, 6, 7, 8]]);
        assert_eq!(write(1, 2, 1, Some(&[damage]), &grown, 8), vec![Rect::sized(2, 1)]);
        with(1, |s| assert_eq!(s.pixels, grown)).unwrap();
        remove(1);
    }

    #[test]
    fn later_frames_only_touch_the_damaged_pixels() {
        write(2, 2, 1, None, &bgra(&[[1, 2, 3, 4], [5, 6, 7, 8]]), 8);
        let second = bgra(&[[9, 9, 9, 9], [10, 20, 30, 40]]);
        let damage = Rect { x: 1, y: 0, w: 1, h: 1 };
        assert_eq!(write(2, 2, 1, Some(&[damage]), &second, 8), vec![damage]);
        with(2, |s| assert_eq!(s.pixels, [1, 2, 3, 4, 10, 20, 30, 40])).unwrap();
        remove(2);
    }

    #[test]
    fn an_identical_frame_reports_nothing_changed_with_or_without_damage() {
        let source = bgra(&[[1, 2, 3, 255], [5, 6, 7, 255]]);
        write(4, 2, 1, None, &source, 8);
        assert!(write(4, 2, 1, None, &source, 8).is_empty());
        let damage = Rect { x: 0, y: 0, w: 2, h: 1 };
        assert!(write(4, 2, 1, Some(&[damage]), &source, 8).is_empty());
        remove(4);
    }

    #[test]
    fn a_bounding_dirty_rect_narrows_to_the_pixels_that_changed() {
        let (w, h) = (4u32, 40u32);
        let mut first = vec![0u8; (w * h * 4) as usize];
        for px in first.chunks_exact_mut(4) {
            px.copy_from_slice(&[9, 9, 9, 255]);
        }
        write(6, w, h, None, &first, w as usize * 4);
        let mut second = first.clone();
        let at = |x: u32, y: u32| ((y * w + x) * 4) as usize;
        second[at(1, 2)..at(1, 2) + 4].copy_from_slice(&[1, 1, 1, 255]);
        second[at(3, 30)..at(3, 30) + 4].copy_from_slice(&[2, 2, 2, 255]);
        second[at(2, 31)..at(2, 31) + 4].copy_from_slice(&[3, 3, 3, 255]);
        let parts = write(6, w, h, Some(&[Rect::sized(w, h)]), &second, w as usize * 4);
        // Far apart down a surface this narrow, one rect covering all three costs 85 blank
        // pixels, far less than a second image is worth.
        assert_eq!(parts, vec![Rect { x: 1, y: 2, w: 3, h: 30 }]);
        remove(6);
    }

    #[test]
    fn changes_far_apart_on_a_wide_surface_stay_separate() {
        let (w, h) = (2000u32, 60u32);
        let mut first = vec![0u8; (w * h * 4) as usize];
        for px in first.chunks_exact_mut(4) {
            px.copy_from_slice(&[9, 9, 9, 255]);
        }
        write(7, w, h, None, &first, w as usize * 4);
        let mut second = first.clone();
        let at = |x: u32, y: u32| ((y * w + x) * 4) as usize;
        second[at(10, 2)..at(10, 2) + 4].copy_from_slice(&[1, 1, 1, 255]);
        second[at(1900, 50)..at(1900, 50) + 4].copy_from_slice(&[2, 2, 2, 255]);
        let parts = write(7, w, h, Some(&[Rect::sized(w, h)]), &second, w as usize * 4);
        // Joining these would blank out most of a 1891 by 49 rect, so they travel apart.
        assert_eq!(
            parts,
            vec![Rect { x: 10, y: 2, w: 1, h: 1 }, Rect { x: 1900, y: 50, w: 1, h: 1 }]
        );
        remove(7);
    }


}
