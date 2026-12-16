use std::collections::HashMap;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use pixel_core::surfaces::Rect;
use pixel_raster::Canvas;

struct Image {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

#[derive(Clone, Copy)]
struct Placed {
    image: u32,
    placement: u32,
    x: i64,
    y: i64,
    source: Rect,
    z: i32,
    order: u64,
}

#[derive(Default)]
pub(crate) struct ScreenModel {
    images: HashMap<u32, Image>,
    placed: Vec<Placed>,
    payloads: HashMap<String, Vec<u8>>,
    chunk: Option<(Keys, String)>,
    cursor: (u32, u32),
    order: u64,
}

type Keys = HashMap<String, String>;

fn parse_keys(text: &str) -> Keys {
    text.split(',').filter_map(|kv| kv.split_once('=')).map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

fn key<T: std::str::FromStr + Default>(keys: &Keys, name: &str) -> T {
    keys.get(name).and_then(|v| v.parse().ok()).unwrap_or_default()
}

impl ScreenModel {
    pub(crate) fn remember_payload(&mut self, name: &str, bytes: &[u8]) {
        self.payloads.insert(name.to_string(), bytes.to_vec());
    }

    pub(crate) fn feed(&mut self, bytes: &[u8], cell: (u32, u32)) {
        let mut at = 0;
        while at + 1 < bytes.len() {
            if bytes[at] != 0x1b {
                at += 1;
                continue;
            }
            match bytes[at + 1] {
                b'[' => {
                    let start = at + 2;
                    let end = bytes[start..].iter().position(|b| (0x40..=0x7e).contains(b)).map_or(bytes.len(), |n| start + n);
                    if bytes.get(end) == Some(&b'H') {
                        let params = std::str::from_utf8(&bytes[start..end]).unwrap_or("");
                        let mut parts = params.split(';').map(|p| p.parse::<u32>().unwrap_or(1).max(1));
                        self.cursor = (parts.next().unwrap_or(1), parts.next().unwrap_or(1));
                    }
                    at = end + 1;
                }
                b'_' => {
                    let start = at + 2;
                    let Some(len) = bytes[start..].windows(2).position(|w| w == b"\x1b\\") else { return };
                    if let Some(body) = bytes[start..start + len].strip_prefix(b"G") {
                        self.command(std::str::from_utf8(body).unwrap_or(""), cell);
                    }
                    at = start + len + 2;
                }
                _ => at += 2,
            }
        }
    }

    fn command(&mut self, body: &str, cell: (u32, u32)) {
        let (head, payload) = body.split_once(';').unwrap_or((body, ""));
        let mut keys = parse_keys(head);
        let more = keys.get("m").is_some_and(|m| m == "1");
        let mut payload = payload.to_string();
        if let Some((first, mut gathered)) = self.chunk.take() {
            gathered.push_str(&payload);
            if more {
                self.chunk = Some((first, gathered));
                return;
            }
            keys = first;
            payload = gathered;
        } else if more {
            self.chunk = Some((keys, payload));
            return;
        }
        match keys.get("a").map_or("t", String::as_str) {
            "t" => self.transmit(&keys, &payload),
            "T" => {
                self.transmit(&keys, &payload);
                self.place(&keys, cell);
            }
            "p" => self.place(&keys, cell),
            "d" => self.delete(&keys),
            _ => {}
        }
    }

    fn transmit(&mut self, keys: &Keys, payload: &str) {
        let id: u32 = key(keys, "i");
        let (width, height): (u32, u32) = (key(keys, "s"), key(keys, "v"));
        let Ok(decoded) = BASE64.decode(payload) else { return };
        let mut rgba = match keys.get("t").map_or("d", String::as_str) {
            "d" if keys.get("o").is_some_and(|o| o == "z") => miniz_oxide::inflate::decompress_to_vec_zlib(&decoded).unwrap_or_default(),
            "d" => decoded,
            _ => self.payloads.remove(String::from_utf8_lossy(&decoded).as_ref()).unwrap_or_default(),
        };
        rgba.resize((width * height * 4) as usize, 0);
        self.placed.retain(|p| p.image != id);
        self.images.insert(id, Image { width, height, rgba });
    }

    fn place(&mut self, keys: &Keys, cell: (u32, u32)) {
        let image: u32 = key(keys, "i");
        let Some(img) = self.images.get(&image) else { return };
        let placement: u32 = key(keys, "p");
        let (sx, sy): (u32, u32) = (key(keys, "x"), key(keys, "y"));
        let sw = keys.get("w").and_then(|v| v.parse().ok()).unwrap_or(img.width.saturating_sub(sx));
        let sh = keys.get("h").and_then(|v| v.parse().ok()).unwrap_or(img.height.saturating_sub(sy));
        let x = i64::from((self.cursor.1 - 1) * cell.0 + key::<u32>(keys, "X"));
        let y = i64::from((self.cursor.0 - 1) * cell.1 + key::<u32>(keys, "Y"));
        if placement != 0 {
            self.placed.retain(|p| !(p.image == image && p.placement == placement));
        }
        self.order += 1;
        self.placed.push(Placed { image, placement, x, y, source: Rect { x: sx, y: sy, w: sw, h: sh }, z: key(keys, "z"), order: self.order });
    }

    fn delete(&mut self, keys: &Keys) {
        let image: u32 = key(keys, "i");
        let placement: u32 = key(keys, "p");
        match keys.get("d").map_or("a", String::as_str) {
            "a" => self.placed.clear(),
            "A" => {
                self.placed.clear();
                self.images.clear();
            }
            "i" => self.placed.retain(|p| !(p.image == image && (placement == 0 || p.placement == placement))),
            "I" => {
                self.placed.retain(|p| p.image != image);
                self.images.remove(&image);
            }
            _ => {}
        }
    }

    pub(crate) fn mismatch(&self, canvas: &Canvas, premultiplied: bool) -> Option<String> {
        let (w, h) = (i64::from(canvas.width), i64::from(canvas.height));
        let mut shown = vec![0u32; canvas.pixels.len()];
        let mut placed = self.placed.clone();
        placed.sort_by_key(|p| (p.z, p.order));
        for p in &placed {
            let Some(img) = self.images.get(&p.image) else { continue };
            for row in 0..p.source.h.min(img.height.saturating_sub(p.source.y)) {
                let y = p.y + i64::from(row);
                for col in 0..p.source.w.min(img.width.saturating_sub(p.source.x)) {
                    let x = p.x + i64::from(col);
                    if x < 0 || y < 0 || x >= w || y >= h {
                        continue;
                    }
                    let from = (((p.source.y + row) * img.width + p.source.x + col) * 4) as usize;
                    let src = &img.rgba[from..from + 4];
                    let a = u32::from(src[3]);
                    let at = ((y * w + x) * 4) as usize;
                    for c in 0..4 {
                        let s = if c == 3 { 255 } else { u32::from(src[c]) };
                        shown[at + c] = (s * a + shown[at + c] * (255 - a) + 127) / 255;
                    }
                }
            }
        }
        let mut wrong = 0u64;
        let mut bounds: Option<Rect> = None;
        for (i, (want, got)) in canvas.pixels.chunks_exact(4).zip(shown.chunks_exact(4)).enumerate() {
            let a = u32::from(want[3]);
            let expected = |c: usize| if c == 3 || premultiplied { u32::from(want[c]) } else { (u32::from(want[c]) * a + 127) / 255 };
            if (0..4).any(|c| expected(c).abs_diff(got[c]) > 3) {
                wrong += 1;
                let px = Rect { x: (i as i64 % w) as u32, y: (i as i64 / w) as u32, w: 1, h: 1 };
                bounds = Some(bounds.map_or(px, |b| b.union(px)));
            }
        }
        let b = bounds?;
        let (cx, cy) = (i64::from(b.x + b.w / 2), i64::from(b.y + b.h / 2));
        let over: Vec<String> = placed
            .iter()
            .filter(|p| cx >= p.x && cx < p.x + i64::from(p.source.w) && cy >= p.y && cy < p.y + i64::from(p.source.h))
            .map(|p| format!("image {} at {},{} {}x{} z {}", p.image, p.x, p.y, p.source.w, p.source.h, p.z))
            .collect();
        Some(format!("{wrong}px within {},{} {}x{}; images over {cx},{cy}: [{}]", b.x, b.y, b.w, b.h, over.join("; ")))
    }
}
