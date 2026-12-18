use std::io;

use crate::Kitty;
use pixel_raster::Canvas;
use crate::kitty::Placement;
use pixel_core::surfaces::Rect;

impl Kitty {
    pub(crate) fn draw_full(&mut self, canvas: &Canvas, pixels: &[u8], prelude: &[u8], out: &mut Vec<u8>) -> io::Result<usize> {
        let shrank = self
            .last_frame_size
            .is_some_and(|(w, h)| canvas.width < w || canvas.height < h);
        self.last_frame_size = Some((canvas.width, canvas.height));

        let start = out.len();
        out.extend_from_slice(prelude);
        if shrank {
            out.extend_from_slice(&crate::kitty::kitty_delete(self.image_id, self.wrapper));
            out.extend_from_slice(b"\x1b[2J");
            if let Some(screen) = self.screen {
                let blank_row = " ".repeat(screen.cols as usize);
                for row in 1..=screen.rows {
                    out.extend_from_slice(format!("\x1b[{row};1H{blank_row}").as_bytes());
                }
            }
            self.placeholders = None;
            for layer in &mut self.patches.layers {
                layer.forget_images(&mut self.patches.ids);
            }
            if let Some(web) = &mut self.patches.web {
                web.forget_images(&mut self.patches.ids);
            }
        }
        // Through tmux the frame lands on a virtual placement shown by
        // placeholder cells. Re-sending the image under the same id makes the
        // terminal drop the shown image before the new one is in, so the pane
        // blinks. Double-buffer instead: send the frame to the other of two
        // ids, repoint the placeholder cells at it, then delete the old one.
        let mut retired = None;
        let placement = if self.wrapper.relayed() {
            let (cols, rows) = self.grid_for(canvas);
            if self.placeholders.is_some() {
                retired = Some(self.image_id);
                self.image_id ^= 1;
                self.placeholders = None;
            }
            Placement::Cells { cols, rows }
        } else {
            if self.identity.deletes_before_replace() {
                out.extend_from_slice(&crate::kitty::kitty_delete_placement(self.image_id));
            }
            out.extend_from_slice(b"\x1b[H");
            Placement::Cursor { z: 0, offset: (0, 0) }
        };
        let transmit = self.transmit(canvas, placement);
        match pixel_core::profiler::span("kitty.handoff", || self.hand_off_frame(pixels))? {
            Some((medium, name)) => {
                out.extend_from_slice(&crate::kitty::kitty_transmit_named(transmit, &name, medium, self.wrapper));
            }
            None => out.extend_from_slice(&crate::kitty::kitty_transmit_placed(transmit, pixels, self.wrapper)),
        }
        if let Placement::Cells { cols, rows } = placement
            && self.placeholders != Some((cols, rows))
        {
            out.extend_from_slice(&crate::kitty::placeholder_grid(self.image_id, cols, rows));
            self.placeholders = Some((cols, rows));
        }
        if let Some(old) = retired {
            out.extend_from_slice(&crate::kitty::kitty_delete(old, self.wrapper));
        }
        if self.highlight_transmits {
            self.flash(out, Rect::sized(canvas.width, canvas.height), true);
        }
        pixel_core::profiler::count("present.pixels", || canvas.width as u64 * canvas.height as u64);
        Ok(out.len() - start)
    }
}

#[cfg(test)]
mod tests {
    use std::io;

    use crate::Kitty;
    use crate::wrapper::Wrapper;
    use pixel_raster::Canvas;

    fn at(out: &str, needle: &str) -> usize {
        out.find(needle)
            .unwrap_or_else(|| panic!("{needle:?} not sent"))
    }

    #[test]
    fn relayed_frames_alternate_images_and_drop_the_shown_one_last() {
        let mut kitty = Kitty::blank(
            crate::Output::new(Box::new(io::sink()), None),
            Wrapper::Tmux,
            None,
        );
        let first = crate::kitty::placeholder_image_id(4242);
        kitty.image_id = first;
        let second = first ^ 1;
        let canvas = Canvas::new(64, 64);
        let (cols, rows) = kitty.grid_for(&canvas);
        let draw = |kitty: &mut Kitty| {
            let mut out = Vec::new();
            kitty
                .draw_full(&canvas, &canvas.pixels, &[], &mut out)
                .unwrap();
            String::from_utf8(out).unwrap()
        };

        let out = draw(&mut kitty);
        at(&out, &format!("t=d,i={first},"));
        assert!(!out.contains("a=d"), "nothing to drop on the first frame");

        let out = draw(&mut kitty);
        let sent = at(&out, &format!("t=d,i={second},"));
        let grid = at(
            &out,
            &String::from_utf8(crate::kitty::placeholder_grid(second, cols, rows)).unwrap(),
        );
        let dropped = at(&out, &format!("a=d,d=I,i={first},"));
        assert!(
            !out.contains(&format!("t=d,i={first},")),
            "the shown image is not replaced in place"
        );
        assert!(
            sent < grid && grid < dropped,
            "send the new image, repoint the cells, then drop the old one"
        );

        let out = draw(&mut kitty);
        at(&out, &format!("t=d,i={first},"));
        at(&out, &format!("a=d,d=I,i={second},"));
    }
}
