
use std::borrow::Cow;
use std::io;

use crate::{Kitty, Tty, Vars, ask};
use pixel_raster::Canvas;
use pixel_core::surfaces::Rect;

mod flash;
mod animation;
mod full;
mod layer;
mod merge;
mod overlay;
mod patched;
mod transmit_strategy;
mod screen;
mod tiles;
mod webview;

pub(crate) use flash::Flashes;
pub(crate) use animation::Animation;
pub(crate) use overlay::Overlay;
pub(crate) use patched::Patched;

const IDENTITY_PROBE_TIMEOUT_MS: u64 = 150;

const FRAME_EDIT_PROBE_ID: u32 = 302;
const FRAME_EDIT_PROBE_TIMEOUT_MS: u64 = 1200;

// where do u come from
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Presenter {
    Full,
    Patched,
    // https://sw.kovidgoyal.net/kitty/graphics-protocol/#animation
    Animation,
}

const IMAGE_HEADER_BYTES: u64 = 150;
const INLINE_IMAGE_OVERHEAD_BYTES: u64 = 765;
const INLINE_WIRE_PERCENT_OF_PIXELS: u64 = 5;
const INLINE_IMAGE_COST_BYTES: u64 = (IMAGE_HEADER_BYTES + INLINE_IMAGE_OVERHEAD_BYTES) * 100 / INLINE_WIRE_PERCENT_OF_PIXELS;
const REX_IMAGE_OVERHEAD_BYTES: u64 = 26_000;
const GHOSTTY_LOCAL_IMAGE_OVERHEAD_BYTES: u64 = 107_000;
// this was derived by running a benchmark on a Apple M4 Max against rex to determine the max rate of image data it could handle, then taking 83% of that max value since an m4 max is a fast processor (i chose 83% cause it resulted in a round number)
const REX_IMAGE_BYTES_PER_SEC: f32 = 500_000_000.0;
pub(super) const MIN_IMAGE_COST_BYTES: u64 = INLINE_IMAGE_COST_BYTES;
const _: () = assert!(MIN_IMAGE_COST_BYTES <= IMAGE_HEADER_BYTES + REX_IMAGE_OVERHEAD_BYTES && MIN_IMAGE_COST_BYTES <= IMAGE_HEADER_BYTES + GHOSTTY_LOCAL_IMAGE_OVERHEAD_BYTES);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Identity {
    Ghostty { version: (u32, u32, u32) },
    LibGhostty,
    Kitty { version: (u32, u32, u32) },
    Monstar,
    Rex,
    Unknown,
}

impl Identity {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Identity::Ghostty { .. } => "ghostty",
            Identity::LibGhostty => "libghostty",
            Identity::Kitty { .. } => "kitty",
            Identity::Monstar => "monstar",
            Identity::Rex => "rex",
            Identity::Unknown => "unknown",
        }
    }

    // not sure if i want this
    fn animates_frames(self) -> bool {
        !matches!(self, Identity::Kitty { .. })
    }

    // otherwise its unsafe to use the overlaid image strategy
    fn takes_patches(self) -> bool {
        match self {
            Identity::Ghostty { version } => version >= (1, 2, 0),
            Identity::LibGhostty | Identity::Kitty { .. } | Identity::Monstar | Identity::Rex => true,
            Identity::Unknown => false,
        }
    }
    pub(super) fn image_cost(self, inline: bool, frame: (u32, u32)) -> u64 {
        match (self, inline) {
            (_, true) => INLINE_IMAGE_COST_BYTES,
            (Identity::Rex, false) => IMAGE_HEADER_BYTES + REX_IMAGE_OVERHEAD_BYTES * window_scale(frame) / WINDOW_SCALE_ONE,
            _ => IMAGE_HEADER_BYTES + GHOSTTY_LOCAL_IMAGE_OVERHEAD_BYTES,
        }
    }

    pub(crate) fn image_bytes_per_sec(self) -> Option<f32> {
        matches!(self, Identity::Rex).then_some(REX_IMAGE_BYTES_PER_SEC)
    }

    fn prefers_tiles(self) -> bool {
        matches!(self, Identity::Rex)
    }

    fn scales_images_with_window(self) -> bool {
        matches!(self, Identity::Rex)
    }

    fn keeps_hidden_images_cheaply(self) -> bool {
        !matches!(self, Identity::Rex)
    }

    pub(crate) fn is_ghostty(self) -> bool {
        matches!(self, Identity::Ghostty { .. })
    }

    pub(super) fn deletes_before_replace(self) -> bool {
        matches!(self, Identity::Ghostty { .. } | Identity::LibGhostty | Identity::Monstar)
    }

    pub(super) fn transient_images(self) -> bool {
        matches!(self, Identity::Kitty { version } if version >= (0, 48, 0))
    }
}

const IMAGE_COUNT_BASELINE: (u64, u64) = (3024, 1964);

fn env_number<T: std::str::FromStr>(name: &str) -> Option<T> {
    std::env::var(name).ok().and_then(|v| v.trim().parse::<T>().ok())
}

pub(super) fn keep_screens_for(identity: Identity) -> i64 {
    static FORCED: std::sync::OnceLock<Option<i64>> = std::sync::OnceLock::new();
    let forced = *FORCED.get_or_init(|| env_number::<i64>("PIXEL_KEEP_SCREENS").map(|k| k.clamp(0, 6)));
    forced.unwrap_or(default_keep_screens(identity))
}

fn default_keep_screens(identity: Identity) -> i64 {
    if identity.keeps_hidden_images_cheaply() { layer::KEEP_SCREENS } else { 0 }
}

fn rex_image_scale() -> f64 {
    static SCALE: std::sync::OnceLock<f64> = std::sync::OnceLock::new();
    *SCALE.get_or_init(|| env_number::<f64>("PIXEL_REX_IMAGE_SCALE").filter(|s| s.is_finite() && *s > 0.0).unwrap_or(1.0).clamp(0.25, 16.0))
}

fn forced_tile_px() -> Option<u32> {
    static PX: std::sync::OnceLock<Option<u32>> = std::sync::OnceLock::new();
    *PX.get_or_init(|| env_number::<u32>("PIXEL_TILE_PX").map(|px| px.clamp(16, 4096)))
}

const WINDOW_SCALE_ONE: u64 = 1_000;

fn window_scale(frame: (u32, u32)) -> u64 {
    let area = u64::from(frame.0) * u64::from(frame.1);
    let baseline = IMAGE_COUNT_BASELINE.0 * IMAGE_COUNT_BASELINE.1;
    (area * WINDOW_SCALE_ONE).div_ceil(baseline).max(WINDOW_SCALE_ONE)
}

pub(super) fn tile_px_for(identity: Identity, frame: (u32, u32)) -> u32 {
    if let Some(px) = forced_tile_px() {
        return px;
    }
    if !identity.scales_images_with_window() {
        return tiles::TILE_PX;
    }
    let area = u64::from(frame.0) * u64::from(frame.1);
    let baseline = IMAGE_COUNT_BASELINE.0 * IMAGE_COUNT_BASELINE.1;
    let growth = (area as f64 / baseline as f64).sqrt().max(1.0);
    let scaled = (f64::from(tiles::TILE_PX) * growth * rex_image_scale()).ceil() as u32;
    scaled.clamp(16, 4096).next_multiple_of(16)
}

pub(super) fn stripe_px_for(identity: Identity, stripe_px: u32, height: u32) -> u32 {
    if !identity.scales_images_with_window() {
        return stripe_px;
    }
    let growth = (f64::from(height) / IMAGE_COUNT_BASELINE.1 as f64).max(1.0);
    let scaled = (f64::from(stripe_px) * growth * rex_image_scale()).ceil() as u32;
    scaled.clamp(16, 2048).next_multiple_of(16)
}

pub(super) fn select(
    forced: Option<&str>,
    relayed: bool,
    identity: Identity,
    frame_edits: bool,
    optimizations_allowed: bool,
) -> Presenter {
    if relayed {
        return match forced.map(str::trim) {
            Some("animation") if frame_edits => Presenter::Animation,
            _ => Presenter::Full,
        };
    }
    let x = match forced.map(str::trim) {
        Some("full") => Presenter::Full,
        Some("animation") if frame_edits && identity.animates_frames() => Presenter::Animation,
        Some("patched") => Presenter::Patched,
        _ if optimizations_allowed || identity.takes_patches() => Presenter::Patched,
        _ => Presenter::Full,
    };

    return x;
}

pub(crate) fn straighten(pixels: &mut [u8], premultiplied: bool) {
    if !premultiplied {
        return;
    }
    for px in pixels.chunks_exact_mut(4) {
        let a = u32::from(px[3]);
        if a == 0 || a == 255 {
            continue;
        }
        for c in &mut px[..3] {
            *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
        }
    }
}

pub(super) fn straight_pixels(canvas: &Canvas, premultiplied: bool) -> Cow<'_, [u8]> {
    if !premultiplied {
        return Cow::Borrowed(&canvas.pixels);
    }
    let mut pixels = canvas.pixels.clone();
    straighten(&mut pixels, true);
    Cow::Owned(pixels)
}

pub(super) fn copy_rect(canvas: &Canvas, rect: Rect, premultiplied: bool) -> Vec<u8> {
    let mut out = vec![0; rect.area() as usize * 4];
    copy_rect_into(canvas, rect, premultiplied, &mut out);
    out
}

pub(super) fn copy_rect_into(canvas: &Canvas, rect: Rect, premultiplied: bool, out: &mut [u8]) {
    let stride = canvas.width as usize * 4;
    let row_len = rect.w as usize * 4;
    for (i, row) in (rect.y..rect.y + rect.h).enumerate() {
        let start = row as usize * stride + rect.x as usize * 4;
        out[i * row_len..(i + 1) * row_len].copy_from_slice(&canvas.pixels[start..start + row_len]);
    }
    straighten(out, premultiplied);
}

pub(super) fn transparent(canvas: &Canvas, rect: Rect) -> bool {
    let stride = canvas.width as usize * 4;
    (rect.y..rect.y + rect.h).all(|row| {
        let start = row as usize * stride + rect.x as usize * 4;
        canvas.pixels[start..start + rect.w as usize * 4].chunks_exact(4).all(|px| px[3] == 0)
    })
}

pub(super) fn over_ssh(env: &dyn Vars) -> bool {
    ["SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT"]
        .iter()
        .any(|key| env.var(key).is_some_and(|value| !value.is_empty()))
}

pub(super) fn find_frame_edit_reply(buf: &[u8]) -> Option<(bool, std::ops::Range<usize>)> {
    let needle = format!("\x1b_Gi={FRAME_EDIT_PROBE_ID}");
    let at = buf.windows(needle.len()).position(|w| w == needle.as_bytes())?;
    let end = at + buf[at..].windows(2).position(|w| w == b"\x1b\\")? + 2;
    let reply = &buf[at + needle.len()..end - 2];
    let semi = reply.iter().position(|&b| b == b';')?;
    Some((reply[semi + 1..].starts_with(b"OK"), at..end))
}

pub(super) fn find_xtversion(buf: &[u8]) -> Option<(Identity, std::ops::Range<usize>)> {
    let at = buf.windows(4).position(|w| w == b"\x1bP>|")?;
    let end = buf[at + 4..].windows(2).position(|w| w == b"\x1b\\")?;
    Some((parse_xtversion(&buf[at..])?, at..at + 4 + end + 2))
}

pub(super) fn parse_xtversion(buf: &[u8]) -> Option<Identity> {
    let start = buf.windows(4).position(|w| w == b"\x1bP>|")? + 4;
    let rest = &buf[start..];
    let end = rest.windows(2).position(|w| w == b"\x1b\\")?;
    let text = String::from_utf8_lossy(&rest[..end]);
    let name: String = text
        .chars()
        .take_while(|c| c.is_ascii_alphabetic())
        .collect::<String>()
        .to_ascii_lowercase();
    let version = parse_version(&text[name.len()..]);
    Some(match name.as_str() {
        "ghostty" => Identity::Ghostty { version },
        "libghostty" => Identity::LibGhostty,
        "kitty" => Identity::Kitty { version },
        "monstar" => Identity::Monstar,
        "rex" => Identity::Rex,
        _ => Identity::Unknown,
    })
}

fn parse_version(text: &str) -> (u32, u32, u32) {
    let digits: String = text
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let mut parts = digits.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

impl Kitty {
    pub(super) fn probe_identity(&mut self, tty: &mut dyn Tty, env: &dyn Vars) -> io::Result<Identity> {
        if self.wrapper.relayed() {
            return Ok(Identity::Unknown);
        }
        if env.var("TERM_PROGRAM").as_deref() == Some("ghostty") {
            let version = env
                .var("TERM_PROGRAM_VERSION")
                .map(|v| parse_version(&v))
                .unwrap_or((0, 0, 0));
            return Ok(Identity::Ghostty { version });
        }
        self.io.out().write_all(b"\x1b[>0q")?;
        self.io.out().flush()?;
        let wait = if self.relayed_replies { crate::RELAYED_PROBE_TIMEOUT_MS } else { IDENTITY_PROBE_TIMEOUT_MS };
        Ok(ask(tty, wait, find_xtversion)?.unwrap_or(Identity::Unknown))
    }

    fn probe_frame_edits(&mut self, tty: &mut dyn Tty) -> io::Result<bool> {
        self.io.out().write_all(&self.wrapper.wrap(&crate::kitty::kitty_frame_edit_probe(FRAME_EDIT_PROBE_ID)))?;
        self.io.out().flush()?;
        let reply = ask(tty, FRAME_EDIT_PROBE_TIMEOUT_MS, find_frame_edit_reply)?;
        self.io.out().write_all(&self.wrapper.wrap(&crate::kitty::kitty_delete_one(FRAME_EDIT_PROBE_ID)))?;
        self.io.out().flush()?;
        Ok(reply.unwrap_or(false))
    }

    pub(super) fn choose_present(&mut self, tty: &mut dyn Tty, env: &dyn Vars) -> io::Result<Presenter> {
        let forced = env.var("TERMINAL_BROWSER_PRESENT");
        let wants_animation = forced.as_deref().map(str::trim) == Some("animation");
        let frame_edits = wants_animation && self.probe_frame_edits(tty)?;
        if wants_animation && !frame_edits {
            pixel_core::logging::warn("terminal", "animation was asked for but this terminal does not edit frames, choosing normally");
        }
        let optimizations_allowed =
            env.var("TERMINAL_BROWSER_ALLOW_KITTY_GRAPHICS_OPTIMIZATIONS").as_deref().map(str::trim) == Some("1");
        let chosen = select(forced.as_deref(), self.wrapper.relayed(), self.identity, frame_edits, optimizations_allowed);
        pixel_core::logging::info(
            "terminal",
            format!("presenting frames as {chosen:?} (terminal {:?}, frame edits {frame_edits}, forced {:?})", self.identity, forced),
        );
        Ok(chosen)
    }

    pub(super) fn transmit(&self, canvas: &Canvas, placement: crate::kitty::Placement) -> crate::kitty::Transmit {
        crate::kitty::Transmit {
            image_id: self.image_id,
            width: canvas.width,
            height: canvas.height,
            placement,
            transient: self.identity.transient_images(),
        }
    }

    pub(super) fn caret_position(&self) -> Vec<u8> {
        let Some(caret) = self.caret else { return Vec::new() };
        let (cw, ch) = self.cell();
        let col = (caret.x / cw as f32).round().max(0.0) as u32;
        let row = ((caret.y + caret.h / 2.0) / ch as f32).floor().max(0.0) as u32;
        format!("\x1b[{};{}H", row + 1, col + 1).into_bytes()
    }

    pub(super) fn write_synchronized(&mut self, body: &[u8]) -> io::Result<usize> {
        if body.is_empty() {
            return Ok(0);
        }
        let cell = self.cell();
        if let Some(model) = self.watched_screen() {
            model.feed(body, cell);
        }
        let before_frame = std::mem::take(&mut self.before_frame);
        let caret = self.caret_position();
        let mut out = Vec::with_capacity(before_frame.len() + body.len() + caret.len() + 16);
        out.extend_from_slice(b"\x1b[?2026h");
        out.extend_from_slice(&before_frame);
        out.extend_from_slice(body);
        out.extend_from_slice(&caret);
        out.extend_from_slice(b"\x1b[?2026l");
        if let Some(at) = self.present_at.take() {
            self.ready_at = Some(std::time::Instant::now());
            pixel_core::profiler::span("present.wait", || pixel_core::backend::sleep_until(at));
        }
        pixel_core::profiler::span("term.write", || {
            self.io.out().write_all(&out)?;
            self.io.out().flush()
        })?;
        Ok(out.len())
    }

    pub(super) fn place_image(
        &mut self,
        out: &mut Vec<u8>,
        id: u32,
        rect: Rect,
        z: i32,
        replacing: bool,
        fill: impl FnOnce(&mut [u8]),
    ) -> io::Result<()> {
        let (cw, ch) = self.cell();
        if replacing && self.identity.deletes_before_replace() {
            out.extend_from_slice(&crate::kitty::kitty_delete_placement(id));
        }
        out.extend_from_slice(format!("\x1b[{};{}H", rect.y / ch + 1, rect.x / cw + 1).as_bytes());
        let transmit = crate::kitty::Transmit {
            image_id: id,
            width: rect.w,
            height: rect.h,
            placement: crate::kitty::Placement::Cursor { z, offset: (rect.x % cw, rect.y % ch) },
            transient: self.identity.transient_images(),
        };
        let len = rect.area() as usize * 4;
        match self.patch_medium() {
            Some(medium) => {
                let name = pixel_core::profiler::span("kitty.handoff", || self.hand_off_payload(medium, len, fill))?;
                out.extend_from_slice(&crate::kitty::kitty_transmit_named(transmit, &name, medium, self.wrapper));
            }
            None => {
                let mut data = vec![0u8; len];
                fill(&mut data);
                out.extend_from_slice(&crate::kitty::kitty_transmit_placed(transmit, &data, self.wrapper));
            }
        }
        if self.highlight_transmits {
            self.flash(out, rect, false);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Default)]
    struct Written(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

    impl io::Write for Written {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn every_frame_ends_with_the_cursor_on_the_caret() {
        let written = Written::default();
        let mut kitty = Kitty::blank(crate::Output::new(Box::new(written.clone()), None), crate::wrapper::Wrapper::None, None);
        kitty.cell = Some((10, 20));
        let frame = |kitty: &mut Kitty| {
            written.0.lock().unwrap().clear();
            kitty.write_synchronized(b"\x1b[1;1Himage").unwrap();
            String::from_utf8(written.0.lock().unwrap().clone()).unwrap()
        };
        assert_eq!(frame(&mut kitty), "\x1b[?2026h\x1b[1;1Himage\x1b[?2026l", "nothing to type into yet");
        kitty.keep_cursor_at(Some(pixel_core::PxRect { x: 41.0, y: 55.0, w: 2.0, h: 20.0 }));
        assert_eq!(frame(&mut kitty), "\x1b[?2026h\x1b[1;1Himage\x1b[4;5H\x1b[?2026l");
        kitty.keep_cursor_at(None);
        assert!(frame(&mut kitty).ends_with("\x1b[4;5H\x1b[?2026l"), "the cursor stays when the focus leaves the input");
    }

    #[test]
    fn rex_keeps_no_hidden_strips_and_other_terminals_keep_three_screens() {
        assert_eq!(default_keep_screens(Identity::Rex), 0);
        assert_eq!(default_keep_screens(Identity::Ghostty { version: (1, 3, 2) }), layer::KEEP_SCREENS);
        assert_eq!(default_keep_screens(Identity::Kitty { version: (0, 48, 0) }), layer::KEEP_SCREENS);
    }

    #[test]
    fn rex_grows_images_with_the_window_so_their_count_stays_near_the_baseline() {
        let ghostty = Identity::Ghostty { version: (1, 3, 2) };
        assert_eq!(tile_px_for(Identity::Rex, (3024, 1964)), tiles::TILE_PX);
        assert_eq!(tile_px_for(Identity::Rex, (1512, 982)), tiles::TILE_PX);
        assert_eq!(tile_px_for(Identity::Rex, (5120, 2880)), 416);
        assert_eq!(tile_px_for(ghostty, (5120, 2880)), tiles::TILE_PX);
        assert_eq!(stripe_px_for(Identity::Rex, 128, 1964), 128);
        assert_eq!(stripe_px_for(Identity::Rex, 128, 2880), 192);
        assert_eq!(stripe_px_for(ghostty, 128, 2880), 128);
        let tiles_at = |frame: (u32, u32)| tiles::tiles_for(frame, &[], tile_px_for(Identity::Rex, frame)).len();
        assert!(tiles_at((5120, 2880)) <= tiles_at((3024, 1964)) + 13, "a 5K window needs about as many tiles as the baseline");
    }

    #[test]
    fn xtversion_reply_spans_only_the_reply() {
        let buf = b"ab\x1bP>|ghostty 1.2.0\x1b\\cd";
        let (identity, range) = find_xtversion(buf).unwrap();
        assert_eq!(identity, Identity::Ghostty { version: (1, 2, 0) });
        assert_eq!(&buf[range], b"\x1bP>|ghostty 1.2.0\x1b\\");
        assert!(find_xtversion(b"keys only").is_none());
        assert!(find_xtversion(b"\x1bP>|kitty(0.41").is_none());
    }

    #[test]
    fn only_rex_prefers_tiles() {
        assert!(Identity::Rex.prefers_tiles());
        assert!(!Identity::Ghostty { version: (1, 3, 2) }.prefers_tiles());
        assert!(!Identity::Kitty { version: (0, 48, 0) }.prefers_tiles());
        assert!(!Identity::Unknown.prefers_tiles());
    }

    #[test]
    fn xtversion_replies_identify_ghostty_kitty_and_rex() {
        assert_eq!(
            parse_xtversion(b"noise\x1bP>|ghostty 1.3.1\x1b\\"),
            Some(Identity::Ghostty { version: (1, 3, 1) })
        );
        assert_eq!(
            parse_xtversion(b"\x1bP>|kitty(0.48.1)\x1b\\"),
            Some(Identity::Kitty { version: (0, 48, 1) })
        );
        assert_eq!(
            parse_xtversion(b"\x1bP>|rex 0.0.1793377904-ge6592f\x1b\\"),
            Some(Identity::Rex)
        );
        assert_eq!(parse_xtversion(b"\x1bP>|libghostty\x1b\\"), Some(Identity::LibGhostty));
        assert_eq!(parse_xtversion(b"\x1bP>|monstar\x1b\\"), Some(Identity::Monstar));
        assert_eq!(
            parse_xtversion(b"\x1bP>|WezTerm 20240203\x1b\\"),
            Some(Identity::Unknown)
        );
        assert_eq!(parse_xtversion(b"\x1bP>|ghostty 1.3"), None, "reply mid-arrival");
    }

    #[test]
    fn the_presenter_follows_the_terminal() {
        let ghostty = Identity::Ghostty { version: (1, 3, 1) };
        let old_ghostty = Identity::Ghostty { version: (1, 1, 3) };
        let kitty = Identity::Kitty { version: (0, 46, 0) };
        let local = |forced, identity| select(forced, false, identity, true, false);
        assert_eq!(local(None, ghostty), Presenter::Patched, "inline, file, shared memory and ssh alike");
        assert_eq!(local(None, kitty), Presenter::Patched);
        assert_eq!(local(None, old_ghostty), Presenter::Full);
        assert_eq!(local(None, Identity::LibGhostty), Presenter::Patched);
        assert!(Identity::LibGhostty.deletes_before_replace());
        assert!(!Identity::LibGhostty.is_ghostty());
        assert_eq!(local(None, Identity::Monstar), Presenter::Patched);
        assert!(Identity::Monstar.deletes_before_replace());
        assert!(!Identity::Monstar.is_ghostty());
        assert_eq!(local(None, Identity::Unknown), Presenter::Full);
        assert_eq!(local(None, Identity::Rex), Presenter::Patched);
        assert_eq!(local(Some("full"), ghostty), Presenter::Full);
        assert_eq!(local(Some(" patched "), Identity::Unknown), Presenter::Patched);
        assert_eq!(local(Some("animation"), kitty), Presenter::Patched, "kitty never animates, even when asked");
        assert_eq!(local(Some("animation"), ghostty), Presenter::Animation);
        assert_eq!(
            select(Some("animation"), false, ghostty, false, false),
            Presenter::Patched,
            "asking for animation on a terminal that failed the probe falls back"
        );

        let relayed = |forced, frame_edits| select(forced, true, Identity::Unknown, frame_edits, false);
        assert_eq!(relayed(None, true), Presenter::Full, "through tmux whole frames unless animation is asked for");
        assert_eq!(relayed(Some("animation"), true), Presenter::Animation);
        assert_eq!(relayed(Some("animation"), false), Presenter::Full, "asked for but the probe failed");
        assert_eq!(relayed(Some("patched"), true), Presenter::Full, "patches cannot stack in placeholder cells");
        assert_eq!(relayed(Some("full"), true), Presenter::Full);

        let allowed = |forced, relayed| select(forced, relayed, Identity::Unknown, true, true);
        assert_eq!(allowed(None, false), Presenter::Patched);
        assert_eq!(allowed(Some("full"), false), Presenter::Full);
        assert_eq!(allowed(None, true), Presenter::Full);
    }

    #[test]
    fn the_frame_edit_probe_reply_is_read_with_or_without_a_frame_number() {
        let answer = |buf: &[u8]| find_frame_edit_reply(buf).map(|(ok, _)| ok);
        assert_eq!(answer(b"\x1b_Gi=302,r=1;OK\x1b\\"), Some(true));
        assert_eq!(answer(b"\x1b_Gi=302;OK\x1b\\"), Some(true));
        assert_eq!(answer(b"\x1b_Gi=302;ERROR: unimplemented action\x1b\\"), Some(false));
        assert_eq!(answer(b"\x1b_Gi=302,r=1;O"), None);
        assert_eq!(answer(b"\x1b_Gi=301;OK\x1b\\"), None);
        assert_eq!(find_frame_edit_reply(b"ab\x1b_Gi=302;OK\x1b\\cd").map(|(_, at)| at), Some(2..15));
    }

    #[test]
    fn straightening_scales_colors_back_up_and_keeps_alpha() {
        let mut px = vec![64, 32, 0, 128, 10, 10, 10, 0, 200, 200, 200, 255];
        straighten(&mut px, true);
        assert_eq!(px, vec![128, 64, 0, 128, 10, 10, 10, 0, 200, 200, 200, 255]);
        let canvas = Canvas::new(2, 1);
        assert!(matches!(straight_pixels(&canvas, false), Cow::Borrowed(_)));
        assert!(matches!(straight_pixels(&canvas, true), Cow::Owned(_)));
    }
}
