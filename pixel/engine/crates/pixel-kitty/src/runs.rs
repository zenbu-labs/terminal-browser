const SHORTEST_RUN: usize = 4;

pub(super) fn pack(pixels: &[u32]) -> Box<[u32]> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < pixels.len() {
        let start = at;
        let mut run = 0;
        while at < pixels.len() {
            let same = pixels[at..].iter().take_while(|&&pixel| pixel == pixels[at]).count();
            if same >= SHORTEST_RUN {
                run = same;
                break;
            }
            at += same;
        }
        out.extend([(at - start) as u32, run as u32]);
        out.extend_from_slice(&pixels[start..at]);
        if run > 0 {
            out.push(pixels[at]);
            at += run;
        }
    }
    out.into_boxed_slice()
}

pub(super) fn unpack(mut packed: &[u32], mut pixels: &mut [u32]) {
    while let [literal, run, rest @ ..] = packed {
        let (from, rest) = rest.split_at(*literal as usize);
        let (to, left) = std::mem::take(&mut pixels).split_at_mut(from.len());
        to.copy_from_slice(from);
        let (repeated, left) = left.split_at_mut(*run as usize);
        packed = rest;
        if let ([pixel, rest @ ..], true) = (rest, *run > 0) {
            repeated.fill(*pixel);
            packed = rest;
        }
        pixels = left;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(pixels: &[u32]) -> usize {
        let packed = pack(pixels);
        let mut back = vec![7; pixels.len()];
        unpack(&packed, &mut back);
        assert_eq!(back, pixels);
        packed.len()
    }

    #[test]
    fn unpacking_gives_back_the_same_pixels() {
        let mut seed = 5u32;
        let mut next = |below: u32| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            (seed >> 16) % below
        };
        for _ in 0..500 {
            let mut pixels = Vec::new();
            for _ in 0..next(30) {
                let pixel = next(3);
                pixels.extend((0..next(9)).map(|_| pixel));
            }
            round_trip(&pixels);
        }
        assert_eq!(round_trip(&[]), 0);
        assert_eq!(round_trip(&[9; 100_000]), 3);
        assert_eq!(round_trip(&(0..1000).collect::<Vec<u32>>()), 1002);
    }
}
