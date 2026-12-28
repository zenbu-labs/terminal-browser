use std::io::Write;

pub struct Still {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

impl Still {
    pub fn from_rows(width: u32, height: u32, rows: &[u8], stride: usize) -> Self {
        let row_bytes = width as usize * 4;
        let mut bgra = Vec::with_capacity(row_bytes * height as usize);
        for row in rows.chunks(stride).take(height as usize) {
            bgra.extend_from_slice(&row[..row_bytes]);
        }
        Self { width, height, bgra }
    }

    pub fn pixel(&self, x: u32, y: u32) -> [u8; 4] {
        let at = (y as usize * self.width as usize + x as usize) * 4;
        [self.bgra[at], self.bgra[at + 1], self.bgra[at + 2], self.bgra[at + 3]]
    }

    pub fn write_png(&self, out: impl Write) -> Result<(), String> {
        let opaque = self.bgra.chunks_exact(4).all(|px| px[3] == 255);
        let mut encoder = png::Encoder::new(out, self.width, self.height);
        encoder.set_color(if opaque { png::ColorType::Rgb } else { png::ColorType::Rgba });
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        let pixels: Vec<u8> = if opaque {
            self.bgra.chunks_exact(4).flat_map(|px| [px[2], px[1], px[0]]).collect()
        } else {
            self.bgra.chunks_exact(4).flat_map(straight).collect()
        };
        writer.write_image_data(&pixels).map_err(|e| e.to_string())
    }
}

fn straight(px: &[u8]) -> [u8; 4] {
    let alpha = u32::from(px[3]);
    let channel = |value: u8| if alpha == 0 { 0 } else { ((u32::from(value) * 255 + alpha / 2) / alpha).min(255) as u8 };
    [channel(px[2]), channel(px[1]), channel(px[0]), px[3]]
}
