use std::io;

use crate::Kitty;
use super::merge;
use super::transmit_strategy::{FIRST_PATCH_Z, Flatten, POOL, Patch, Stats, TERMINAL_IMAGE_BUDGET_BYTES, TransmitStrategy, choose_transmit_strategy};
use super::tiles::{TILE_Z, Tile, intersect, mark_dirty, mask_outside, tiles_for};
use pixel_raster::PixelFrame as Frame;
use pixel_core::surfaces::{OpaqueArea, Rect};

enum Prepared {
    Unchanged,
    Empty,
    Clear,
    Pixels(Vec<u8>),
}

#[derive(Debug, Default)]
pub(crate) struct Patched {
    pub(super) live: Vec<Patch>,
    pub(super) next_z: i32,
    pub(super) base: Option<(u32, u32)>,
    pub(super) opaque: Vec<pixel_core::surfaces::OpaqueArea>,
    pub(super) opaque_shape_changed: bool,
    pub(super) ui_over_surfaces: Vec<Rect>,
    pub(super) tiles: Vec<Tile>,
    pub(super) layers: Vec<super::layer::Layer>,
    pub(super) web: Option<super::webview::WebLayers>,
    pub(super) ids: super::layer::ImageIds,
    pub(super) last_draw: Option<std::time::Instant>,
    pub(super) last_flatten: Option<std::time::Instant>,
    pub(super) stats: Stats,
}

const IDLE_FLATTEN_AFTER: std::time::Duration = std::time::Duration::from_millis(400);
const IDLE_FLATTEN_MIN_PATCHES: usize = 64;
const IDLE_COMPACT_KEEP: usize = 12;
const IDLE_COMPACT_MAX_UNION_PX: u64 = 400 * 400;

impl Patched {
    pub(crate) fn holds_a_frame(&self) -> bool {
        self.layers.iter().any(super::layer::Layer::holding) || self.web.as_ref().is_some_and(super::webview::WebLayers::holding)
    }

    pub(super) fn opaque_rects(&self) -> Vec<Rect> {
        self.opaque.iter().map(|area| area.rect).collect()
    }

    fn tile_holes(&self) -> Vec<Rect> {
        self.opaque_rects().into_iter().chain(self.layers.iter().map(|layer| layer.area)).chain(self.web.as_ref().map(|web| web.area)).collect()
    }
}

#[derive(Default)]
struct TileReport {
    dirty: u64,
    unchanged: u64,
    cleared: u64,
    sent: Vec<Rect>,
}

fn rects(rs: impl Iterator<Item = Rect>) -> String {
    rs.map(|r| format!("{},{} {}x{}", r.x, r.y, r.w, r.h)).collect::<Vec<_>>().join(" ")
}

impl Kitty {
    pub(crate) fn draw_patched(&mut self, frame: Frame<'_>, out: &mut Vec<u8>) -> io::Result<usize> {

        let canvas = frame.canvas;
        let size = (canvas.width, canvas.height);
        let on_screen = std::mem::take(&mut self.patches.opaque);
        let tiled = self.force_tiles.unwrap_or(self.identity.prefers_tiles());
        let opaque = if tiled { &[][..] } else { frame.opaque };
        self.patches.opaque.extend(opaque.iter().filter_map(|area| {
            let rect = area.rect.clamped(size.0, size.1);
            (!rect.is_empty()).then_some(OpaqueArea { surface: area.surface, rect }) // im not entirely sure why we are passing area.surface here? hm
        }));
        let web_before = self.patches.web.as_ref().map(|w| w.area);
        let web = pixel_core::profiler::span("present.web_plan", || self.plan_web(frame, out));
        if let Some((surface, _)) = web {
            self.patches.opaque.retain(|area| area.surface != Some(surface));
        }
        if web.map(|(_, area)| area) != web_before {
            self.patches.opaque_shape_changed = true;
        }
        if on_screen.iter().map(|a| a.rect).ne(self.patches.opaque.iter().map(|a| a.rect)) {
            self.patches.opaque_shape_changed = true;
            let rects = self.patches.opaque_rects();
            pixel_core::logging::info(
                "present",
                format!("opaque areas now {:?}, {} tiles cover the rest", rects, tiles_for(size, &rects, super::tile_px_for(self.identity, size)).len()),
            );
        }
        let previous_ui = std::mem::replace(
            &mut self.patches.ui_over_surfaces,
            frame.ui_over_surfaces.iter().map(|r| r.clamped(size.0, size.1)).filter(|r| !r.is_empty()).collect(),
        );
        let layers = if self.patches.opaque.is_empty() && web.is_none() { frame.layers } else { &[] };
        if layers.iter().map(|l| l.area).ne(self.patches.layers.iter().map(|l| l.area)) {
            pixel_core::profiler::span("present.new_layer", || {
                let stripe_px = super::stripe_px_for(self.identity, super::layer::STRIPE_PX, size.1);
                let keep = super::keep_screens_for(self.identity);
                let mut old = std::mem::take(&mut self.patches.layers);
                for (depth, planned) in layers.iter().enumerate() {
                    let kept = old.iter().position(|l| l.area == planned.area).or_else(|| old.iter().position(|l| l.same_columns(planned.area) && !layers.iter().any(|other| other.area == l.area)));
                    let mut layer = match kept {
                        Some(at) => old.remove(at).shown_in(planned.area),
                        None => super::layer::Layer::new(planned.area, stripe_px).keeping(keep),
                    };
                    layer.at_depth(depth as u32, out);
                    self.patches.layers.push(layer);
                }
                for gone in old {
                    gone.delete_all(out, &mut self.patches.ids);
                }
                let count = self.patches.layers.len().max(1) as u64;
                for layer in &mut self.patches.layers {
                    layer.share_hidden_budget(super::layer::HIDDEN_STRIPS_BUDGET_BYTES / count);
                }
            });
            let base_is_clear = self.patches.base == Some(size) && on_screen.is_empty() && self.patches.opaque.is_empty() && web.is_none() && web_before.is_none();
            if base_is_clear && !self.patches.opaque_shape_changed && !self.patches.tiles.is_empty() {
                self.relayout_tiles(size, out);
            } else {
                self.patches.opaque_shape_changed = true;
            }
        }
        let damage = self.patches.damage(frame, &previous_ui);
        let opaque_rects = self.patches.opaque_rects();
        let mut opaque_damage = Vec::new();
        for rect in &damage {
            for opaque in &opaque_rects {
                let part = intersect(*rect, *opaque);
                if !part.is_empty() {
                    opaque_damage.push(part);
                }
            }
        }
        let shape_changed = self.patches.opaque_shape_changed;
        let strategy = if self.patches.opaque_shape_changed && self.patches.base.is_some() {
            TransmitStrategy::Flatten(Flatten::OpaqueShapeChanged)
        } else {
            choose_transmit_strategy(&self.patches, size, &opaque_damage)
        };
        self.overlay_frame(size);
        self.patches.stats.record(&strategy, size);
        self.patches.last_draw = Some(std::time::Instant::now());
        let recording = pixel_core::profiler::is_recording();
        let strategy_line = recording.then(|| match &strategy {
            TransmitStrategy::Skip => "skip".to_string(),
            TransmitStrategy::Flatten(reason) => format!("flatten {reason:?}"),
            TransmitStrategy::Patches { send, retire, folded } => format!(
                "{} patches {} px, retire {}, folded {folded}: {}",
                send.len(),
                send.iter().map(|p| p.rect.area()).sum::<u64>(),
                retire.len(),
                rects(send.iter().map(|p| p.rect))
            ),
        });
        let mut written = match strategy {
            TransmitStrategy::Skip => 0,
            TransmitStrategy::Flatten(reason) => pixel_core::profiler::span("present.flatten", || self.flatten(frame, reason, out))?,
            TransmitStrategy::Patches { send, retire, folded } => {
                if folded > 0 {
                    self.note(format!("folded {folded} patches to free an id"));
                }
                self.send_patches(frame, send, retire, out)?
            }
        };
        let (tile_bytes, tiles) = pixel_core::profiler::span("present.tiles", || self.send_dirty_tiles(frame, &damage, out))?;
        written += tile_bytes;
        if !layers.is_empty() {
            let start = out.len();
            pixel_core::profiler::span("present.layer", || self.draw_layers(frame, layers, out))?;
            written += out.len() - start;
        }
        if web.is_some() {
            let start = out.len();
            pixel_core::profiler::span("present.web", || self.draw_web(frame, out))?;
            written += out.len() - start;
        }
        if let Some(strategy_line) = strategy_line {
            let area = |rs: &[Rect]| rs.iter().map(|r| r.area()).sum::<u64>();
            pixel_core::logging::debug(
                "present",
                format!(
                    "draw: changed {} ({} px); damage {} ({} px): {}; opaque {} ({} px); shape changed {}; {}; tiles dirty {} unchanged {} cleared {} sent {} ({} px): {}",
                    frame.changed.len(),
                    area(frame.changed),
                    damage.len(),
                    area(&damage),
                    rects(damage.iter().copied()),
                    opaque_damage.len(),
                    area(&opaque_damage),
                    shape_changed,
                    strategy_line,
                    tiles.dirty,
                    tiles.unchanged,
                    tiles.cleared,
                    tiles.sent.len(),
                    area(&tiles.sent),
                    rects(tiles.sent.iter().copied()),
                ),
            );
        }
        let status = self.patches.stats.line(self.patches.live.len(), self.patches.tiles.len());
        self.set_status(status);
        self.append_overlay(out)?;
        Ok(written)
    }

    fn relayout_tiles(&mut self, size: (u32, u32), out: &mut Vec<u8>) {
        let mut old = std::mem::take(&mut self.patches.tiles);
        let mut tiles = tiles_for(size, &self.patches.tile_holes(), super::tile_px_for(self.identity, size));
        let mut kept = std::collections::HashSet::new();
        let mut fresh = Vec::new();
        for (index, tile) in tiles.iter_mut().enumerate() {
            match old.iter().position(|was| was.rect == tile.rect) {
                Some(at) => {
                    *tile = old.swap_remove(at);
                    kept.insert(tile.id);
                }
                None => fresh.push(index),
            }
        }
        for gone in old.iter().filter(|tile| tile.sent) {
            out.extend_from_slice(&crate::kitty::kitty_delete_one(gone.id));
        }
        let mut free = (super::tiles::FIRST_TILE_ID..).filter(|id| !kept.contains(id));
        for index in fresh {
            tiles[index].id = free.next().expect("ids outnumber tiles");
        }
        self.patches.tiles = tiles;
    }

    fn send_dirty_tiles(&mut self, frame: Frame<'_>, damage: &[Rect], out: &mut Vec<u8>) -> io::Result<(usize, TileReport)> {
        let canvas = frame.canvas;
        let size = (canvas.width, canvas.height);
        let start = out.len();
        mark_dirty(&mut self.patches.tiles, damage);
        let mut report = TileReport::default();
        // Comparing a tile with what is on screen and preparing its pixels touch only that tile, so dirty tiles do
        // that work on several threads; handing them to the terminal stays in order on this one.
        let patches = &self.patches;
        let prepared: Vec<(usize, Rect, Prepared)> = {
            use rayon::prelude::*;
            let dirty: Vec<usize> = (0..patches.tiles.len()).filter(|&i| patches.tiles[i].dirty).collect();
            pixel_core::parallel::pool().install(|| dirty
                .into_par_iter()
                .map(|index| {
                    let tile = &patches.tiles[index];
                    let rect = tile.rect.clamped(size.0, size.1);
                    let unchanged = tile.sent && tile.shows(canvas);
                    let work = if unchanged {
                        Prepared::Unchanged
                    } else if rect.is_empty() {
                        Prepared::Empty
                    } else if super::transparent(canvas, rect) {
                        Prepared::Clear
                    } else {
                        let mut pixels = vec![0u8; rect.area() as usize * 4];
                        super::copy_rect_into(canvas, rect, frame.premultiplied, &mut pixels);
                        Prepared::Pixels(pixels)
                    };
                    (index, rect, work)
                })
                .collect())
        };
        for (index, rect, work) in prepared {
            let (id, sent) = (self.patches.tiles[index].id, self.patches.tiles[index].sent);
            report.dirty += 1;
            let mut now_sent = sent;
            let mut drew = false;
            match work {
                Prepared::Unchanged => report.unchanged += 1,
                Prepared::Empty => {}
                Prepared::Clear => {
                    if sent {
                        out.extend_from_slice(&crate::kitty::kitty_delete_one(id));
                        now_sent = false;
                        report.cleared += 1;
                    }
                }
                Prepared::Pixels(pixels) => {
                    self.place_image(out, id, rect, TILE_Z, sent, |buf| buf.copy_from_slice(&pixels))?;
                    now_sent = true;
                    drew = true;
                    report.sent.push(rect);
                }
            }
            let tile = &mut self.patches.tiles[index];
            tile.dirty = false;
            tile.sent = now_sent;
            if !now_sent {
                tile.shown = Vec::new();
            } else if drew {
                tile.keep_shown(canvas);
            }
        }
        let pixels = || report.sent.iter().map(|r| r.area()).sum();
        pixel_core::profiler::count("present.tiles", || report.sent.len() as u64);
        pixel_core::profiler::count("present.tiles_dirty", || report.dirty);
        pixel_core::profiler::count("present.tile_pixels", pixels);
        pixel_core::profiler::count("present.pixels", pixels);
        Ok((out.len() - start, report))
    }

    fn send_patches(&mut self, frame: Frame<'_>, send: Vec<Patch>, retire: Vec<u32>, out: &mut Vec<u8>) -> io::Result<usize> {
        if send.is_empty() && retire.is_empty() {
            return Ok(0);
        }
        let canvas = frame.canvas;
        let start = out.len();
        for id in &retire {
            out.extend_from_slice(&crate::kitty::kitty_delete_one(*id));
        }
        let mut pixels = 0u64;
        for patch in &send {
            let replacing = self.patches.live.iter().any(|p| p.id == patch.id);
            let rect = patch.rect;
            self.place_image(out, patch.id, rect, patch.z, replacing, |buf| {
                let stride = canvas.width as usize * 4;
                let row_len = rect.w as usize * 4;
                for (i, row) in (rect.y..rect.y + rect.h).enumerate() {
                    let start = row as usize * stride + rect.x as usize * 4;
                    buf[i * row_len..(i + 1) * row_len].copy_from_slice(&canvas.pixels[start..start + row_len]);
                }
            })?;
            pixels += patch.rect.area();
        }
        pixel_core::profiler::count("present.patches", || send.len() as u64);
        pixel_core::profiler::count("present.pixels", || pixels);
        let written = out.len() - start;
        for patch in &send {
            for piece in self.patches.compared_pieces(patch.rect) {
                self.patches.remember_exact(canvas, piece);
            }
        }
        let reused: Vec<u32> = send.iter().map(|p| p.id).collect();
        self.patches
            .live
            .retain(|p| !retire.contains(&p.id) && !reused.contains(&p.id));
        self.patches.next_z = send.iter().map(|p| p.z + 1).max().unwrap_or(self.patches.next_z);
        self.patches.live.extend(send);
        Ok(written)
    }

    fn flatten(&mut self, frame: Frame<'_>, reason: Flatten, out: &mut Vec<u8>) -> io::Result<usize> {
        let canvas = frame.canvas;
        pixel_core::profiler::count("present.whole_frame", || 1);
        let ms_since = |at: Option<std::time::Instant>| {
            at.map_or("never".to_string(), |at| format!("{}ms ago", at.elapsed().as_millis()))
        };
        let live = self.patches.live.len();
        let detail = match reason {
            Flatten::OutOfPatchIds => format!("all {POOL} patch ids in use and no compaction cheap enough would free one"),
            Flatten::ImagesExceedTerminalBudget => format!(
                "base plus patches would exceed the {} MB the terminal is asked to hold",
                TERMINAL_IMAGE_BUDGET_BYTES / (1024 * 1024)
            ),
            Flatten::Idle => format!(
                "no draw for {}ms with {live} patches live (threshold {IDLE_FLATTEN_MIN_PATCHES})",
                IDLE_FLATTEN_AFTER.as_millis()
            ),
            Flatten::Resize => "the frame size changed".to_string(),
            Flatten::OpaqueShapeChanged => "the opaque areas changed shape, so base and tiles are laid out again".to_string(),
            Flatten::OutOfLayers => "ran out of stacking order numbers for patches".to_string(),
        };
        pixel_core::logging::info(
            "present",
            format!(
                "full frame ({reason:?}): {detail}; {live} live patches, last full frame {}, last draw {}",
                ms_since(self.patches.last_flatten),
                ms_since(self.patches.last_draw)
            ),
        );
        self.note(format!("full frame — {}", reason.label()));
        let mut prelude = Vec::new();
        for patch in std::mem::take(&mut self.patches.live) {
            prelude.extend_from_slice(&crate::kitty::kitty_delete_one(patch.id));
        }
        let size = (canvas.width, canvas.height);
        let relayout = self.patches.opaque_shape_changed || self.patches.tiles.is_empty() || self.patches.base != Some(size);
        if relayout {
            for tile in self.patches.tiles.iter().filter(|t| t.sent) {
                prelude.extend_from_slice(&crate::kitty::kitty_delete_one(tile.id));
            }
            self.patches.tiles = tiles_for(size, &self.patches.tile_holes(), super::tile_px_for(self.identity, size));
            self.patches.opaque_shape_changed = false;
        } else {
            for rect in self.patches.opaque_rects() {
                self.patches.remember_exact(canvas, rect);
            }
        }
        self.patches.next_z = FIRST_PATCH_Z;
        self.patches.base = Some(size);
        self.patches.last_flatten = Some(std::time::Instant::now());
        let mut pixels = super::straight_pixels(canvas, frame.premultiplied).into_owned();
        mask_outside(&mut pixels, canvas.width, canvas.height, &self.patches.opaque_rects());
        self.draw_full(canvas, &pixels, &prelude, out)
    }

    pub fn pack_hidden_strips_at(&self) -> Option<std::time::Instant> {
        let web = self.patches.web.iter().flat_map(super::webview::WebLayers::layers);
        self.patches.layers.iter().chain(web).filter_map(super::layer::Layer::pack_hidden_at).min()
    }

    pub fn pack_hidden_strips_if_idle(&mut self) {
        let now = std::time::Instant::now();
        let web = self.patches.web.iter_mut().flat_map(super::webview::WebLayers::layers_mut);
        for layer in self.patches.layers.iter_mut().chain(web).filter(|layer| layer.pack_hidden_at().is_some_and(|at| now >= at)) {
            layer.pack_hidden();
        }
    }

    pub fn idle_flatten_at(&self) -> Option<std::time::Instant> {
        if self.present != super::Presenter::Patched
            || self.patch_medium().is_none()
            || self.patches.live.len() <= IDLE_COMPACT_KEEP
        {
            return None;
        }
        self.patches.last_draw.map(|at| at + IDLE_FLATTEN_AFTER)
    }

    fn compact_idle(&mut self, frame: Frame<'_>) -> io::Result<()> {
        let before = self.patches.live.len();
        let mut z = self.patches.next_z;
        let folded = merge::compact(&self.patches.live, IDLE_COMPACT_KEEP, IDLE_COMPACT_MAX_UNION_PX, u64::MAX, &self.patches.opaque_rects(), &mut z);
        if folded.send.is_empty() {
            return Ok(());
        }
        let mut out = Vec::new();
        self.send_patches(frame, folded.send, folded.retire, &mut out)?;
        self.write_synchronized(&out)?;
        self.note(format!("quiet: folded {before} patches down to {}", self.patches.live.len()));
        Ok(())
    }

    pub fn flatten_if_idle(&mut self, frame: Frame<'_>) -> io::Result<()> {
        if self.idle_flatten_at().is_some_and(|at| std::time::Instant::now() >= at) {
            if self.patches.live.len() >= IDLE_FLATTEN_MIN_PATCHES {
                let mut out = Vec::new();
                self.flatten(frame, Flatten::Idle, &mut out)?;
                self.write_synchronized(&out)?;
            } else {
                self.compact_idle(frame)?;
            }
            self.patches.last_draw = Some(std::time::Instant::now());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen_model::ScreenModel;
    use pixel_raster::Canvas;

    const SIZE: (u32, u32) = (512, 384);
    const MODAL: Rect = Rect { x: 128, y: 96, w: 256, h: 192 };

    fn kitty() -> Kitty {
        let mut kitty = Kitty::blank(crate::Output::new(Box::new(io::sink()), None), crate::wrapper::Wrapper::None, None);
        kitty.present = super::super::Presenter::Patched;
        kitty
    }

    fn painted(behind: [u8; 4], modal: Option<[u8; 4]>) -> Canvas {
        let mut canvas = Canvas::new(SIZE.0, SIZE.1);
        for (i, px) in canvas.pixels.chunks_exact_mut(4).enumerate() {
            let (x, y) = (i as u32 % SIZE.0, i as u32 / SIZE.0);
            let inside = MODAL.intersects(Rect { x, y, w: 1, h: 1 });
            px.copy_from_slice(&modal.filter(|_| inside).unwrap_or(behind));
        }
        canvas
    }

    fn draw(kitty: &mut Kitty, model: &mut ScreenModel, canvas: &Canvas, opaque: &[OpaqueArea]) -> Vec<u8> {
        let frame = Frame { canvas, premultiplied: false, changed: &[Rect::sized(SIZE.0, SIZE.1)], opaque, ui_over_surfaces: &[], layers: &[], surfaces: None };
        let mut out = Vec::new();
        kitty.draw_patched(frame, &mut out).unwrap();
        model.feed(&out, kitty.cell());
        out
    }

    fn idle_flatten(kitty: &mut Kitty, model: &mut ScreenModel, canvas: &Canvas, opaque: &[OpaqueArea]) {
        let frame = Frame { canvas, premultiplied: false, changed: &[], opaque, ui_over_surfaces: &[], layers: &[], surfaces: None };
        let mut out = Vec::new();
        kitty.flatten(frame, Flatten::Idle, &mut out).unwrap();
        model.feed(&out, kitty.cell());
    }

    fn rows(height: u32) -> Canvas {
        let mut canvas = Canvas::new(SIZE.0, height);
        for (i, px) in canvas.pixels.chunks_exact_mut(4).enumerate() {
            let (x, y) = (i as u32 % SIZE.0, i as u32 / SIZE.0);
            px.copy_from_slice(&[(y % 251) as u8, (x % 13) as u8, (y / 251) as u8, 255]);
        }
        canvas
    }

    fn draw_layer(kitty: &mut Kitty, model: &mut ScreenModel, canvas: &Canvas, area: Rect) -> String {
        let layers = [pixel_raster::ScrollLayer { unchanged: false, area, origin_y: 0, serial: 0, moved: None, under: Vec::new(), overlays: Vec::new() }];
        let frame = Frame { canvas, premultiplied: false, changed: &[Rect::sized(canvas.width, canvas.height)], opaque: &[], ui_over_surfaces: &[], layers: &layers, surfaces: None };
        let mut out = Vec::new();
        kitty.draw_patched(frame, &mut out).unwrap();
        model.feed(&out, kitty.cell());
        String::from_utf8_lossy(&out).into_owned()
    }

    #[test]
    fn a_layer_that_gives_rows_to_a_header_keeps_its_stripes_and_only_the_tiles_beside_it_are_sent() {
        let (mut kitty, mut model) = (kitty(), ScreenModel::default());
        let canvas = rows(SIZE.1 + 64);
        let whole = Rect { x: 0, y: 0, w: SIZE.0, h: SIZE.1 };
        let below = Rect { y: 40, h: SIZE.1 - 40, ..whole };
        draw_layer(&mut kitty, &mut model, &canvas, whole);
        assert_eq!(model.mismatch(&canvas, false), None);

        let whole_frame = format!("s={},v={},", canvas.width, canvas.height);
        for area in [below, whole, below] {
            let out = draw_layer(&mut kitty, &mut model, &canvas, area);
            assert_eq!(model.mismatch(&canvas, false), None);
            assert_eq!(out.matches("a=t,").count(), 0, "the rows still in the layer were uploaded again");
            assert!(!out.contains(&whole_frame), "the whole frame was sent again");
        }
        let out = draw_layer(&mut kitty, &mut model, &canvas, below);
        assert_eq!(out.matches("a=T,").count(), 0, "nothing changed, so no tile is sent");
    }

    #[test]
    fn closing_a_modal_right_after_an_idle_flatten_deletes_the_tiles_around_it() {
        let (mut kitty, mut model) = (kitty(), ScreenModel::default());
        let modal = [OpaqueArea { surface: None, rect: MODAL }];
        let open = painted([40, 40, 40, 160], Some([20, 20, 20, 255]));
        draw(&mut kitty, &mut model, &open, &modal);
        assert_eq!(model.mismatch(&open, false), None);
        idle_flatten(&mut kitty, &mut model, &open, &modal);
        assert_eq!(model.mismatch(&open, false), None);

        let closed = painted([0, 0, 0, 0], None);
        draw(&mut kitty, &mut model, &closed, &[]);
        assert_eq!(model.mismatch(&closed, false), None, "the dimmed tiles from while the modal was open stay on screen");
    }

    #[test]
    fn a_tile_that_goes_blank_after_an_idle_flatten_is_deleted() {
        let (mut kitty, mut model) = (kitty(), ScreenModel::default());
        let modal = [OpaqueArea { surface: None, rect: MODAL }];
        let open = painted([40, 40, 40, 160], Some([20, 20, 20, 255]));
        draw(&mut kitty, &mut model, &open, &modal);
        idle_flatten(&mut kitty, &mut model, &open, &modal);

        let blank = painted([0, 0, 0, 0], Some([20, 20, 20, 255]));
        draw(&mut kitty, &mut model, &blank, &modal);
        assert_eq!(model.mismatch(&blank, false), None, "a tile that turned transparent keeps showing what it last drew");
    }

    #[test]
    fn only_tiles_with_something_drawn_keep_a_copy_of_what_they_show() {
        let (mut kitty, mut model) = (kitty(), ScreenModel::default());
        let dot = Rect { x: 300, y: 20, w: 30, h: 10 };
        let mut canvas = painted([0, 0, 0, 0], None);
        for y in dot.y..dot.y + dot.h {
            let at = ((y * SIZE.0 + dot.x) * 4) as usize;
            canvas.pixels[at..at + dot.w as usize * 4].fill(200);
        }
        draw(&mut kitty, &mut model, &canvas, &[]);
        let kept: Vec<_> = kitty.patches.tiles.iter().filter(|t| !t.shown.is_empty()).map(|t| (t.rect, t.shown.len())).collect();
        let drawn: Vec<_> = kitty.patches.tiles.iter().filter(|t| t.rect.intersects(dot)).map(|t| (t.rect, t.rect.area() as usize * 4)).collect();
        assert_eq!(kept, drawn);
        assert_eq!(kept.len(), 1);

        let cleared = painted([0, 0, 0, 0], None);
        draw(&mut kitty, &mut model, &cleared, &[]);
        assert_eq!(model.mismatch(&cleared, false), None);
        assert!(kitty.patches.tiles.iter().all(|t| t.shown.is_empty()), "cleared tiles let go of their copies");
    }

    #[test]
    fn an_idle_flatten_leaves_tiles_that_still_show_the_canvas_alone() {
        let (mut kitty, mut model) = (kitty(), ScreenModel::default());
        let modal = [OpaqueArea { surface: None, rect: MODAL }];
        let open = painted([40, 40, 40, 160], Some([20, 20, 20, 255]));
        draw(&mut kitty, &mut model, &open, &modal);
        idle_flatten(&mut kitty, &mut model, &open, &modal);

        let out = draw(&mut kitty, &mut model, &open, &modal);
        let tiles_sent = String::from_utf8_lossy(&out)
            .split("\x1b_G")
            .filter(|command| command.starts_with("a=T"))
            .filter_map(|command| command.split(',').find_map(|kv| kv.strip_prefix("i=")).and_then(|id| id.parse::<u32>().ok()))
            .filter(|id| *id >= super::super::tiles::FIRST_TILE_ID)
            .count();
        assert_eq!(tiles_sent, 0, "unchanged tiles were sent again");
        assert_eq!(model.mismatch(&open, false), None);
    }
}
