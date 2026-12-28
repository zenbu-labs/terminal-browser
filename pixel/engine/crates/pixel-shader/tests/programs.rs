mod common;

use common::fnv;
use pixel_shader::{BlockInput, Cell, Program, Source, Value};

fn program(name: &str) -> Program {
    let path = format!("{}/tests/programs/{name}.pxs", env!("CARGO_MANIFEST_DIR"));
    Program::compile(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn with(program: &Program, overrides: &[(&str, f32)]) -> Vec<Value> {
    let mut params = program.defaults();
    for (name, value) in overrides {
        let k = program.params().iter().position(|p| p.name == *name).unwrap();
        params[k] = Value::Num(*value);
    }
    params
}

fn fingerprint(program: &Program, params: &[Value]) -> u64 {
    let cells: Vec<Cell> = (0..13).map(|k| Cell { x: k as f32 * 8.0, y: 0.0, w: 8.0, h: 16.0 }).collect();
    let mut hash = 0xcbf29ce484222325u64;
    for t in [0.0, 16.0, 37.5, 120.0, 250.0, 333.0, 480.0, 700.0] {
        let source = Source { t, size: [104.0, 16.0], font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &cells, params, pixels: None };
        let mut frame = program.frame(&source);
        let b = frame.block_size();
        fnv(&mut hash, &[b as f32, frame.duration().unwrap_or(-1.0), frame.ended() as u8 as f32]);
        for row in 0..16u32.div_ceil(b) {
            for col in 0..104u32.div_ceil(b) {
                let coverage = ((col * 7 + row * 3) % 5) as f32 / 4.0;
                if coverage == 0.0 {
                    continue;
                }
                let input = BlockInput { col, row, src: [0.83, 0.83, 0.83, coverage], char: (col * b / 8) as i32 };
                let o = frame.block(&input).unwrap();
                fnv(&mut hash, &[o.pos[0], o.pos[1], o.tint[0], o.tint[1], o.tint[2], o.tint[3], o.solid, o.alpha]);
            }
        }
        for i in 0..program.emit_count() {
            let o = frame.emit(i).unwrap();
            fnv(&mut hash, &[o.pos[0], o.pos[1], o.side, o.color[0], o.color[1], o.color[2], o.color[3], o.alpha, o.shape, o.frame]);
            fnv(&mut hash, &o.tint);
        }
        for (s, sprite) in program.sprites().iter().enumerate() {
            let entries = sprite.frames.iter().flatten().copied().max().unwrap_or(0) as usize;
            for e in 0..entries {
                fnv(&mut hash, &frame.palette(s, e));
            }
        }
    }
    hash
}

#[test]
fn whole_programs_produce_pinned_outputs() {
    let cases: &[(&str, &[(&str, f32)])] = &[
        ("fire", &[]),
        ("bomb", &[("old", 3.0)]),
        ("bomb", &[("falling", 1.0)]),
        ("xmas", &[("old", 3.0)]),
        ("xmas", &[("falling", 1.0)]),
        ("halloween", &[("old", 3.0)]),
        ("halloween", &[("falling", 1.0)]),
        ("rainbow", &[]),
        ("rain", &[]),
    ];
    let got: Vec<String> = cases.iter().map(|(name, params)| {
        let p = program(name);
        format!("{name}{params:?} {:016x}", fingerprint(&p, &with(&p, params)))
    }).collect();
    let want = GOLDEN;
    assert_eq!(got.join("\n"), want.trim(), "\n{}\n", got.join("\n"));
}

const GOLDEN: &str = r#"
fire[] cc20bec7775ae6e4
bomb[("old", 3.0)] 6fcefad027e13997
bomb[("falling", 1.0)] 3814f86e80f4626d
xmas[("old", 3.0)] 1b16d5a5844d6a7d
xmas[("falling", 1.0)] 2f364206c2bd3ba5
halloween[("old", 3.0)] 4529f8081e6817af
halloween[("falling", 1.0)] cc5f32bf613f58f3
rainbow[] 019acf51cf7190c8
rain[] 0bdca8c695e15363
"#;
