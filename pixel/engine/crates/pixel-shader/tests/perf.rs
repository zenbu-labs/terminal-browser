use std::time::{Duration, Instant};

use pixel_shader::{BlockInput, Cell, Program, Source, Value};

fn median_frame(program: &Program, params: &[Value], size: [f32; 2], cells: &[Cell], inked: impl Fn(u32, u32) -> bool) -> Duration {
    let mut times = Vec::new();
    for k in 0..61 {
        let started = Instant::now();
        let source = Source { t: 80.0 + k as f32 * 4.0, size, font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells, params, pixels: None };
        let mut frame = program.frame(&source);
        let b = frame.block_size();
        let mut inputs = Vec::new();
        for row in 0..(size[1] as u32).div_ceil(b) {
            for col in 0..(size[0] as u32).div_ceil(b) {
                if inked(col, row) {
                    inputs.push(BlockInput { col, row, src: [0.8, 0.8, 0.8, 0.7], char: (col * b / 8) as i32 });
                }
            }
        }
        let mut blocks = Vec::with_capacity(inputs.len());
        frame.blocks(&inputs, &mut blocks);
        let mut emitted = Vec::new();
        frame.emits(&mut emitted);
        let sink = blocks.iter().map(|o| o.alpha + o.pos[0]).sum::<f32>() + emitted.iter().map(|o| o.alpha).sum::<f32>();
        std::hint::black_box(sink);
        times.push(started.elapsed());
    }
    times.sort();
    times[times.len() / 2]
}

// Budgets leave several times the time measured on a busy M4 so slower CI machines pass too.
fn assert_budget(name: &str, took: Duration, budget: Duration) {
    eprintln!("{name}: {took:?} per frame (budget {budget:?})");
    if cfg!(debug_assertions) {
        return;
    }
    assert!(took < budget, "{name} took {took:?} per frame, budget {budget:?}");
}

#[test]
fn alias_burst_over_400_blocks() {
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/programs/xmas.pxs")).unwrap();
    let program = Program::compile(&source).unwrap();
    let mut params = program.defaults();
    params[1] = Value::Num(3.0);
    let cells: Vec<Cell> = (0..13).map(|k| Cell { x: k as f32 * 8.0, y: 0.0, w: 8.0, h: 16.0 }).collect();
    let took = median_frame(&program, &params, [104.0, 16.0], &cells, |_, _| true);
    assert_budget("xmas burst, 416 blocks + 31 particles", took, Duration::from_micros(250));
}

#[test]
fn recolour_400_by_100_at_one_pixel_blocks() {
    let program = Program::compile("pxs 1\nlet hue = hsl(t / 3, 0.9, 0.7)\nblocks {\n  tint = if src.a > 0.5 { hue } else { #ffffff }\n  pos = home + vec2(0, round(sin(t / 80 + char)))\n}").unwrap();
    let cells: Vec<Cell> = (0..50).map(|k| Cell { x: k as f32 * 8.0, y: 0.0, w: 8.0, h: 100.0 }).collect();
    let took = median_frame(&program, &[], [400.0, 100.0], &cells, |_, _| true);
    assert_budget("recolour, 40 000 blocks", took, Duration::from_millis(5));
}

#[test]
fn glint_and_pop_over_a_three_line_selection() {
    let source = "pxs 1
param highlight = #2d4f8a
let p = mod(t, 930) / 930
let wide = max(1, round(font * 7 / 16))
let front = p * (size.x + size.y * 0.8 + wide * 6) - wide * 3
let k = 1 + 0.06 * sin(p * pi)
let c = size / 2
blocks {
  let s = sample(c + (home - c) / k)
  let d = front - (home.x + home.y * 0.8)
  let on = d >= 0 && d < wide * 3 && abs(s.r - highlight.r) + abs(s.g - highlight.g) + abs(s.b - highlight.b) < 0.05
  let stripe = if d < wide { #4f8cff } else { if d < wide * 2 { #3ddc84 } else { #ff5a5a } }
  tint = if on { stripe } else { s }
}";
    let program = Program::compile(source).unwrap();
    let (w, h) = (560u32, 60u32);
    let rgba: Vec<u8> = (0..w * h).flat_map(|k| [45, 79, 138, if k % 7 == 0 { 0 } else { 255 }]).collect();
    let pixels = pixel_shader::Pixels { rgba: &rgba, x: 0, y: 0, width: w, height: h };
    let cells: Vec<Cell> = (0..170).map(|k| Cell { x: (k % 58) as f32 * 9.6, y: (k / 58) as f32 * 20.0, w: 9.6, h: 20.0 }).collect();
    let params = program.defaults();
    let mut times = Vec::new();
    let inputs: Vec<BlockInput> = (0..h).flat_map(|row| (0..w).map(move |col| BlockInput { col, row, src: [0.2, 0.3, 0.5, 1.0], char: (col / 10) as i32 })).collect();
    for k in 0..61 {
        let started = Instant::now();
        let source = Source { t: 80.0 + k as f32 * 4.0, size: [w as f32, h as f32], font: 16.0, origin: [0.0; 2], view: [0.0; 2], cells: &cells, params: &params, pixels: Some(pixels) };
        let mut frame = program.frame(&source);
        let mut blocks = Vec::with_capacity(inputs.len());
        frame.blocks(&inputs, &mut blocks);
        std::hint::black_box(blocks.iter().map(|o| o.tint[0]).sum::<f32>());
        times.push(started.elapsed());
    }
    times.sort();
    assert_budget("glint and pop, 33 600 blocks", times[30], Duration::from_millis(3));
}

#[test]
fn a_picture_scaled_over_a_full_screen_of_text() {
    let (w, h) = (1300u32, 600u32);
    let rgba: Vec<u8> = (0..w * h).flat_map(|k| if k % 5 == 0 { [235, 235, 235, 255] } else { [45, 79, 138, 255] }).collect();
    let pixels = pixel_shader::Pixels { rgba: &rgba, x: 0, y: 0, width: w, height: h };
    let premultiplied = pixels.premultiplied();
    let mut out = vec![0u8; (w * h * 4) as usize];
    let mut times = Vec::new();
    for k in 0..31 {
        let s = 1.0 + 0.002 * k as f32;
        let picture = pixel_shader::Picture { scale: [s, s], pivot: [650.0, 300.0], band: [f32::NEG_INFINITY, f32::INFINITY], across: [1.0, 0.0] };
        let started = Instant::now();
        pixels.draw_picture_rows(&premultiplied, &picture, [w as f32, h as f32], (0, 0, w, h), 0..h, &mut out);
        std::hint::black_box(&out);
        times.push(started.elapsed());
    }
    times.sort();
    eprintln!("picture fastest frame {:?}", times[0]);
    assert_budget("picture scaled over 1300 x 600 px, one thread", times[15], Duration::from_millis(12));
}
