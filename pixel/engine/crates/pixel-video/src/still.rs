use std::io::BufWriter;
use std::path::Path;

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

    pub fn save_png(&self, path: &Path) -> Result<(), String> {
        let file = std::fs::File::create(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let mut encoder = png::Encoder::new(BufWriter::new(file), self.width, self.height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        let rgb: Vec<u8> = self.bgra.chunks_exact(4).flat_map(|px| [px[2], px[1], px[0]]).collect();
        writer.write_image_data(&rgb).map_err(|e| e.to_string())
    }
}
