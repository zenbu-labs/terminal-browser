pub fn row_bands<R: Send>(
    dst: &mut [u8],
    dst_stride: usize,
    rows: usize,
    row_pixels: usize,
    min_pixels: usize,
    work: impl Fn(&mut [u8], usize, usize) -> R + Sync,
    reduce: impl Fn(R, R) -> R,
) -> Option<R> {
    if rows == 0 {
        return None;
    }
    debug_assert!(dst.len() >= rows * dst_stride);
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(MAX_WORKERS));
    if rows * row_pixels < min_pixels || workers < 2 {
        return Some(work(dst, 0, rows));
    }
    let band = rows.div_ceil(workers);
    let results = std::sync::Mutex::new(Vec::new());
    pool().in_place_scope(|scope| {
        let mut rest = dst;
        let mut first = 0;
        while first < rows {
            let band_rows = band.min(rows - first);
            let take = (band_rows * dst_stride).min(rest.len());
            let (chunk, tail) = rest.split_at_mut(take);
            rest = tail;
            let work = &work;
            let results = &results;
            scope.spawn(move |_| {
                let result = work(chunk, first, band_rows);
                results.lock().unwrap_or_else(|e| e.into_inner()).push(result);
            });
            first += band_rows;
        }
    });
    results
        .into_inner()
        .unwrap_or_else(|e| e.into_inner())
        .into_iter()
        .reduce(reduce)
}

const MAX_WORKERS: usize = 6;

// The threads that paint alongside the engine thread. They run at the engine's interactive priority, so the system
// keeps them on the fast cores instead of the efficiency cores background work gets.
pub fn pool() -> &'static rayon::ThreadPool {
    static POOL: std::sync::OnceLock<rayon::ThreadPool> = std::sync::OnceLock::new();
    POOL.get_or_init(|| {
        let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(MAX_WORKERS));
        rayon::ThreadPoolBuilder::new()
            .num_threads(workers)
            .thread_name(|i| format!("pixel-paint-{i}"))
            .start_handler(|_| crate::throttle::prefer_interactive())
            .build()
            .unwrap_or_else(|_| rayon::ThreadPoolBuilder::new().num_threads(1).build().expect("a one-thread pool always builds"))
    })
}

pub fn move_rows(buf: &mut [u8], stride: usize, bytes: std::ops::Range<usize>, rows: std::ops::Range<usize>, dy: isize, min_bytes: usize) {
    let (x, len) = (bytes.start, bytes.len());
    let (top, rows) = (rows.start, rows.len());
    let d = dy.unsigned_abs();
    if d == 0 || d >= rows {
        return;
    }
    let count = rows - d;
    let first = if dy < 0 { top } else { top + d };
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(MAX_WORKERS));
    let workers = if count * len < min_bytes { 1 } else { workers };
    let band = count.div_ceil(workers);
    let bands: Vec<(usize, usize)> = (first..first + count).step_by(band).map(|a| (a, (a + band).min(first + count))).collect();
    let outside = |(a, b): (usize, usize)| if dy < 0 { (a + d).max(b)..b + d } else { a - d..(b - d).min(a) };
    let borrowed: Vec<Vec<u8>> = bands
        .iter()
        .map(|&band| {
            let mut rows = Vec::with_capacity(outside(band).len() * len);
            for row in outside(band) {
                rows.extend_from_slice(&buf[row * stride + x..row * stride + x + len]);
            }
            rows
        })
        .collect();
    let whole = x == 0 && len == stride;
    let move_band = |slice: &mut [u8], (a, b): (usize, usize), borrowed: &[u8]| {
        let inside = (b - a).saturating_sub(d);
        let (kept_at, moved_to) = if dy < 0 { (d, 0) } else { (0, d) };
        let borrowed_at = if dy < 0 { inside } else { 0 };
        if whole {
            if inside > 0 {
                slice.copy_within(kept_at * stride..(kept_at + inside) * stride, moved_to * stride);
            }
            slice[borrowed_at * stride..(borrowed_at + b - a - inside) * stride].copy_from_slice(borrowed);
            return;
        }
        let rows: Box<dyn Iterator<Item = usize>> = if dy < 0 { Box::new(0..inside) } else { Box::new((0..inside).rev()) };
        for r in rows {
            let from = (kept_at + r) * stride + x;
            slice.copy_within(from..from + len, (moved_to + r) * stride + x);
        }
        for (i, row) in borrowed.chunks_exact(len).enumerate() {
            let at = (borrowed_at + i) * stride + x;
            slice[at..at + len].copy_from_slice(row);
        }
    };
    let mut rest = &mut buf[first * stride..(first + count) * stride];
    rayon::in_place_scope(|scope| {
        for (&(a, b), borrowed) in bands.iter().zip(&borrowed) {
            let (slice, tail) = std::mem::take(&mut rest).split_at_mut((b - a) * stride);
            rest = tail;
            let move_band = &move_band;
            scope.spawn(move |_| move_band(slice, (a, b), borrowed));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moving_rows_in_bands_matches_moving_them_one_by_one() {
        let (stride, rows) = (64, 300);
        let original: Vec<u8> = (0..rows * stride).map(|i| (i * 7 % 251) as u8).collect();
        for dy in [-299isize, -150, -37, -1, 1, 2, 64, 150, 299] {
            for (top, height) in [(0, 300), (10, 250), (5, 3)] {
                for (x, len) in [(0, stride), (8, 40)] {
                    let mut banded = original.clone();
                    move_rows(&mut banded, stride, x..x + len, top..top + height, dy, 0);
                    let mut expected = original.clone();
                    for row in top..top + height {
                        let from = row as isize - dy;
                        if from >= top as isize && from < (top + height) as isize {
                            let from = from as usize;
                            expected[row * stride + x..row * stride + x + len].copy_from_slice(&original[from * stride + x..from * stride + x + len]);
                        }
                    }
                    assert_eq!(banded, expected, "dy {dy} top {top} height {height} x {x}");
                }
            }
        }
    }

    #[test]
    fn bands_cover_every_row_exactly_once() {
        let stride = 16;
        let rows = 1000;
        let mut dst = vec![0u8; rows * stride];
        row_bands(
            &mut dst,
            stride,
            rows,
            stride / 4,
            0,
            |band, first, count| {
                for r in 0..count {
                    band[r * stride..(r + 1) * stride].fill(1);
                    band[r * stride] = (first + r) as u8;
                }
                count
            },
            |a, b| a + b,
        );
        assert!(dst.iter().enumerate().all(|(i, &b)| {
            let row = i / stride;
            if i % stride == 0 { b == row as u8 } else { b == 1 }
        }));
    }

    #[test]
    fn a_thin_tall_region_in_a_wide_buffer_stays_on_one_thread_and_still_reduces() {
        let stride = 8000;
        let rows = 900;
        let mut dst = vec![0u8; rows * stride];
        let threads = std::sync::Mutex::new(std::collections::HashSet::new());
        let sum = row_bands(&mut dst, stride, rows, 10, 1 << 20, |_, _, count| { threads.lock().unwrap().insert(std::thread::current().id()); count }, |a, b| a + b);
        assert_eq!(threads.lock().unwrap().len(), 1, "9000 pixels of work is not worth a hand-off");
        assert_eq!(sum, Some(rows));
    }
}
