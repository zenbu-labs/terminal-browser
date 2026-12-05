pub(crate) fn rotate(source: &[u8], width: usize, height: usize, rotation: u32, mirrored: bool, out: &mut Vec<u8>) {
    out.resize(width * height * 4, 0);
    let pixel = |x: usize, y: usize| {
        let row = if mirrored { height - 1 - y } else { y };
        &source[(row * width + x) * 4..][..4]
    };
    match rotation {
        90 => {
            for y in 0..height {
                for x in 0..width {
                    let at = (x * height + (height - 1 - y)) * 4;
                    out[at..at + 4].copy_from_slice(pixel(x, y));
                }
            }
        }
        180 => {
            for y in 0..height {
                for x in 0..width {
                    let at = ((height - 1 - y) * width + (width - 1 - x)) * 4;
                    out[at..at + 4].copy_from_slice(pixel(x, y));
                }
            }
        }
        270 => {
            for y in 0..height {
                for x in 0..width {
                    let at = ((width - 1 - x) * height + y) * 4;
                    out[at..at + 4].copy_from_slice(pixel(x, y));
                }
            }
        }
        _ if mirrored => {
            for (y, row) in out.chunks_exact_mut(width * 4).enumerate() {
                row.copy_from_slice(&source[(height - 1 - y) * width * 4..][..width * 4]);
            }
        }
        _ => out.copy_from_slice(&source[..width * height * 4]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotation_turns_clockwise() {
        let source: Vec<u8> = (0..6u8).flat_map(|i| [i, 0, 0, 255]).collect();
        let mut out = Vec::new();
        rotate(&source, 3, 2, 90, false, &mut out);
        let firsts: Vec<u8> = out.chunks(4).map(|px| px[0]).collect();
        // 0 1 2      3 0
        // 3 4 5  ->  4 1
        //            5 2
        assert_eq!(firsts, vec![3, 0, 4, 1, 5, 2]);
        rotate(&source, 3, 2, 270, false, &mut out);
        let firsts: Vec<u8> = out.chunks(4).map(|px| px[0]).collect();
        assert_eq!(firsts, vec![2, 5, 1, 4, 0, 3]);
    }

    #[test]
    fn a_mirrored_picture_is_flipped_top_to_bottom_before_it_turns() {
        let source: Vec<u8> = (0..6u8).flat_map(|i| [i, 0, 0, 255]).collect();
        let firsts = |rotation| {
            let mut out = Vec::new();
            rotate(&source, 3, 2, rotation, true, &mut out);
            out.chunks(4).map(|px| px[0]).collect::<Vec<u8>>()
        };
        // 0 1 2      3 4 5
        // 3 4 5  ->  0 1 2
        assert_eq!(firsts(0), vec![3, 4, 5, 0, 1, 2]);
        assert_eq!(firsts(180), vec![2, 1, 0, 5, 4, 3]);
        assert_eq!(firsts(90), vec![0, 3, 1, 4, 2, 5]);
    }
}
