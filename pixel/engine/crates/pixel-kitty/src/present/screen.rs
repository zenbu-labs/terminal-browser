
use super::patched::Patched;
use super::tiles::{Tile, intersect, subtract};
use pixel_raster::{Canvas, PixelFrame as Frame};
use pixel_core::surfaces::Rect;

impl Patched {
    /// Records that the terminal now shows the canvas inside `rect`.
    pub(super) fn remember_exact(&mut self, canvas: &Canvas, rect: Rect) {
        for tile in self.tiles.iter_mut().filter(|tile| !tile.shown.is_empty()) {
            let part = intersect(tile.rect, rect);
            if !part.is_empty() {
                let stride = tile.rect.w as usize * 4;
                for row in part.y..part.y + part.h {
                    let from = row as usize * canvas.width as usize * 4 + part.x as usize * 4;
                    let to = (row - tile.rect.y) as usize * stride + (part.x - tile.rect.x) as usize * 4;
                    tile.shown[to..to + part.w as usize * 4].copy_from_slice(&canvas.pixels[from..from + part.w as usize * 4]);
                }
            }
        }
    }

    pub(super) fn outside_surfaces(&self, rect: Rect) -> Vec<Rect> {
        let mut pieces = vec![rect];
        for area in self.opaque.iter().filter(|area| area.surface.is_some()) {
            pieces = subtract(&pieces, area.rect);
        }
        pieces
    }

    pub(super) fn compared_pieces(&self, rect: Rect) -> Vec<Rect> {
        let mut pieces = self.outside_surfaces(rect);
        pieces.extend(self.ui_over_surfaces.iter().map(|ui| intersect(rect, *ui)).filter(|r| !r.is_empty()));
        pieces
    }

    pub(super) fn damage(&self, frame: Frame<'_>, previous_ui: &[Rect]) -> Vec<Rect> {
        let size = (frame.canvas.width, frame.canvas.height);
        let mut out: Vec<Rect> = frame.changed.iter().map(|r| r.clamped(size.0, size.1)).filter(|r| !r.is_empty()).collect();
        out.extend(self.ui_over_surfaces.iter().filter(|ui| !previous_ui.contains(ui)).copied());
        out
    }
}

impl Tile {
    pub(super) fn keep_shown(&mut self, canvas: &Canvas) {
        self.shown.clear();
        if self.rect.clamped(canvas.width, canvas.height) != self.rect {
            return;
        }
        for row in self.rect.y..self.rect.y + self.rect.h {
            let from = row as usize * canvas.width as usize * 4 + self.rect.x as usize * 4;
            self.shown.extend_from_slice(&canvas.pixels[from..from + self.rect.w as usize * 4]);
        }
    }

    pub(super) fn shows(&self, canvas: &Canvas) -> bool {
        let row_len = self.rect.w as usize * 4;
        if self.shown.is_empty() || self.shown.len() != row_len * self.rect.h as usize || self.rect.clamped(canvas.width, canvas.height) != self.rect {
            return false;
        }
        (self.rect.y..self.rect.y + self.rect.h).zip(self.shown.chunks_exact(row_len)).all(|(row, was)| {
            let from = row as usize * canvas.width as usize * 4 + self.rect.x as usize * 4;
            canvas.pixels[from..from + row_len] == *was
        })
    }
}
