mod common;

use common::*;
use pixel_shader::{BlockInput, Cell, ErrorKind, Program, Source, Type, Value};

#[test]
fn every_error_kind_reports_its_position() {
    let cases: &[(&str, ErrorKind, u32, u32)] = &[
        ("pxs 1\nlet a = 1 ~", ErrorKind::UnexpectedCharacter, 2, 11),
        ("pxs 1\nlet a = 1.", ErrorKind::BadNumber, 2, 9),
        ("pxs 1\nlet a = #abc", ErrorKind::BadColor, 2, 9),
        ("pxs 1\nsprite s { a = #ffffff \"a }", ErrorKind::UnterminatedString, 2, 24),
        ("pxs 3", ErrorKind::BadVersion, 1, 5),
        ("pxs 1\nlet a = (1", ErrorKind::UnexpectedToken, 2, 11),
        ("pxs 1\nlet a = b", ErrorKind::UnknownName, 2, 9),
        ("pxs 1\nlet a = 1\nlet a = 2", ErrorKind::Redefined, 3, 5),
        ("pxs 1\nemit 1 { let a = home }", ErrorKind::NotAllowedHere, 2, 18),
        ("pxs 1\nlet a = vec2(1, 2) < 3", ErrorKind::TypeMismatch, 2, 20),
        ("pxs 1\nlet a = sin(1, 2)", ErrorKind::BadCall, 2, 9),
        ("pxs 1\nlet k = t / 2\nlet j = k + 1\nblock = j", ErrorKind::DependsOnTime, 4, 1),
        ("pxs 1\nsprite s { a = #ffffff \"aa\" \"a\" }", ErrorKind::BadSprite, 2, 29),
        ("pxs 1\nemit 0 { }", ErrorKind::BadCount, 2, 6),
        ("pxs 1\nparam a = 1 param b = 1 param c = 1 param d = 1 param e = 1 param f = 1 param g = 1 param h = 1 param i1 = 1 param j = 1 param k = 1 param l = 1 param m = 1 param n1 = 1 param o = 1 param p = 1 param q = 1 param r = 1 param s = 1 param t1 = 1 param u = 1 param v = 1 param w = 1 param x = 1 param y = 1 param z = 1 param aa = 1 param bb = 1 param cc = 1 param dd = 1 param ee = 1 param ff = 1 param gg = 1", ErrorKind::TooLarge, 2, 400),
    ];
    for (source, kind, line, col) in cases {
        assert_eq!(fails(source), (*kind, *line, *col), "{source}");
    }
}

#[test]
fn errors_display_line_and_column() {
    let e = Program::compile("pxs 1\n\n  let x = nope").unwrap_err();
    assert_eq!(e.to_string(), format!("3:11: {}", e.message));
}

#[test]
fn names_must_be_defined_first_and_never_shadow() {
    assert_eq!(fails("pxs 1\nlet a = b\nlet b = 1"), (ErrorKind::UnknownName, 2, 9));
    for reserved in ["t", "n", "size", "font", "pi", "home", "src", "index", "char", "i", "pos", "tint", "alpha", "shape", "sin", "rand", "block", "dur"] {
        assert_eq!(fails(&format!("pxs 1\nlet {reserved} = 1")).0, ErrorKind::Redefined, "{reserved}");
    }
    assert_eq!(fails("pxs 1\nparam a = 1\nlet a = 2"), (ErrorKind::Redefined, 3, 5));
    assert_eq!(fails("pxs 1\nlet a = 1\nblocks { let a = 2 }"), (ErrorKind::Redefined, 3, 14));
    assert_eq!(fails("pxs 1\nsprite s { a = #ffffff \"a\" }\nlet s = 1"), (ErrorKind::Redefined, 3, 5));
    assert_eq!(fails("pxs 1\nblocks { let a = 1 }\nemit 1 { side = a }"), (ErrorKind::UnknownName, 3, 17));
    assert!(Program::compile("pxs 1\nblocks { let a = 1 }\nemit 1 { let a = 2 }").is_ok());
}

#[test]
fn block_and_dur_settings() {
    assert_eq!(fails("pxs 1\nlet a = block\nblock = 2"), (ErrorKind::UnknownName, 2, 9));
    assert_eq!(fails("pxs 1\nlet a = dur"), (ErrorKind::UnknownName, 2, 9));
    assert_eq!(fails("pxs 1\nblock = 2\nblock = 3"), (ErrorKind::Redefined, 3, 1));
    assert_eq!(fails("pxs 1\ndur = vec2(1, 2)"), (ErrorKind::TypeMismatch, 2, 7));
    assert_eq!(fails("pxs 1\ndur = if t > 1 { 1 } else { 2 }"), (ErrorKind::DependsOnTime, 2, 1));
    assert!(Program::compile("pxs 1\nblock = 3\ndur = block * 100").is_ok());

    let size = |expr: &str| {
        let p = compile(&format!("pxs 1\nblock = {expr}"));
        p.frame(&Source { t: 0.0, size: [10.0, 10.0], font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: &[], pixels: None }).block_size()
    };
    assert_eq!(size("2.5"), 3);
    assert_eq!(size("2.4"), 2);
    assert_eq!(size("0"), 1);
    assert_eq!(size("-5"), 1);
    assert_eq!(size("1000"), 64);
    assert_eq!(size("0 / 0"), 1);
    assert_eq!(size("font / 7"), 2);
    let default = compile("pxs 1\nemit 1 { side = block }");
    assert_eq!(Run { params: vec![], ..run(0.0) }.emit(&default, 0).side, 1.0);

    let ended = |dur: &str, t: f32| {
        let p = compile(&format!("pxs 1\ndur = {dur}"));
        let f = p.frame(&Source { t, size: [1.0, 1.0], font: 1.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: &[], pixels: None });
        (f.duration(), f.ended())
    };
    assert_eq!(ended("100", 99.0), (Some(100.0), false));
    assert_eq!(ended("100", 100.0), (Some(100.0), true));
    assert!(ended("0", 0.0).1);
    assert!(ended("-1", 0.0).1);
    assert!(ended("0 / 0", 0.0).1);
    let forever = compile("pxs 1");
    let f = forever.frame(&Source { t: 1e9, size: [1.0, 1.0], font: 1.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: &[], pixels: None });
    assert_eq!((f.duration(), f.ended()), (None, false));
}

#[test]
fn arithmetic_and_broadcasting() {
    assert_eq!(num("1 + 2 * 3"), 7.0);
    assert_eq!(num("(1 + 2) * 3"), 9.0);
    assert_eq!(num("10 - 4 - 3"), 3.0);
    assert_eq!(num("0.1 + 0.2"), 0.1f32 + 0.2f32);
    assert_eq!(vec("vec2(1, 2) + vec2(10, 20)"), [11.0, 22.0]);
    assert_eq!(vec("vec2(1, 2) * 3"), [3.0, 6.0]);
    assert_eq!(vec("3 - vec2(1, 2)"), [2.0, 1.0]);
    assert_eq!(vec("6 / vec2(2, 3)"), [3.0, 2.0]);
    assert_eq!(vec("-vec2(1, -2)"), [-1.0, 2.0]);
    assert_eq!(num("1 / 0"), f32::INFINITY);
    assert_eq!(num("-1 / 0"), f32::NEG_INFINITY);
    assert!(num("0 / 0").is_nan());
    assert_eq!(num("-0").to_bits(), (-0.0f32).to_bits());
    assert_eq!(fails("pxs 1\nlet a = #ffffff * 2"), (ErrorKind::TypeMismatch, 2, 17));
    assert_eq!(fails("pxs 1\nlet a = -#ffffff"), (ErrorKind::TypeMismatch, 2, 9));
    assert_eq!(fails("pxs 1\nlet a = !vec2(1, 1)"), (ErrorKind::TypeMismatch, 2, 9));
}

#[test]
fn comparisons_and_truth() {
    assert_eq!(num("1 < 2"), 1.0);
    assert_eq!(num("2 <= 2"), 1.0);
    assert_eq!(num("1 > 2"), 0.0);
    assert_eq!(num("2 >= 3"), 0.0);
    assert_eq!(num("2 == 2"), 1.0);
    assert_eq!(num("2 != 2"), 0.0);
    for op in ["<", "<=", ">", ">=", "=="] {
        assert_eq!(num(&format!("(0 / 0) {op} 1")), 0.0, "{op}");
    }
    assert_eq!(num("(0 / 0) != (0 / 0)"), 1.0);
    assert_eq!(num("2 && -1"), 1.0);
    assert_eq!(num("2 && 0"), 0.0);
    assert_eq!(num("0 || 0.5"), 1.0);
    assert_eq!(num("(0 / 0) || 0"), 0.0);
    assert_eq!(num("!(0 / 0)"), 1.0);
    assert_eq!(num("!3"), 0.0);
    assert_eq!(num("if 0 / 0 { 1 } else { 2 }"), 2.0);
    assert_eq!(num("if -0.001 { 1 } else { 2 }"), 1.0);
}

#[test]
fn fields() {
    assert_eq!(num("vec2(3, 4).y"), 4.0);
    assert_eq!(num("#336699cc.b"), 0x99 as f32 / 255.0);
    assert_eq!(num("#336699cc.a"), 0xcc as f32 / 255.0);
    assert_eq!(fails("pxs 1\nlet a = vec2(1, 2).r"), (ErrorKind::TypeMismatch, 2, 20));
    assert_eq!(fails("pxs 1\nlet a = 1.x"), (ErrorKind::BadNumber, 2, 9));
    assert_eq!(fails("pxs 1\nlet a = (1).x"), (ErrorKind::TypeMismatch, 2, 13));
}

#[test]
fn if_is_an_expression_with_matching_branches() {
    assert_eq!(fails("pxs 1\nlet a = if 1 { 1 } else { #ffffff }"), (ErrorKind::TypeMismatch, 2, 9));
    assert_eq!(fails("pxs 1\nlet a = if vec2(1, 1) { 1 } else { 2 }"), (ErrorKind::TypeMismatch, 2, 12));
    assert_eq!(color("if 1 { #ff0000 } else { #00ff00 }"), [1.0, 0.0, 0.0, 1.0]);
    let long = (0..30).map(|k| format!("sin(t + {k})")).collect::<Vec<_>>().join(" + ");
    for t in [0.0, 1.0] {
        let small = num_at("if t > 0.5 { t * 2 } else { t - 3 }", t);
        assert_eq!(small, if t > 0.5 { t * 2.0 } else { t - 3.0 });
        let big = num_at(&format!("if t > 0.5 {{ {long} }} else {{ 0 - ({long}) }}"), t);
        let direct = num_at(&long, t);
        assert_eq!(big, if t > 0.5 { direct } else { 0.0 - direct });
    }
    assert_eq!(num_at("if t < 1 { 1 } else if t < 2 { 2 } else { 3 }", 1.5), 2.0);
}

#[test]
fn rounding_builtins() {
    assert_eq!(num("abs(-3)"), 3.0);
    assert_eq!(num("abs(-0)").to_bits(), 0);
    assert_eq!(vec("abs(vec2(-1, 2))"), [1.0, 2.0]);
    assert_eq!(num("floor(-1.5)"), -2.0);
    assert_eq!(num("floor(-0)").to_bits(), (-0.0f32).to_bits());
    assert_eq!(num("round(2.5)"), 3.0);
    assert_eq!(num("round(-2.5)"), -3.0);
    assert_eq!(num("round(0.49999997)"), 0.0);
    assert_eq!(num("fract(-1.25)"), 0.75);
    assert_eq!(vec("floor(vec2(1.5, -1.5))"), [1.0, -2.0]);
    assert!(num("floor(0 / 0)").is_nan());
    assert_eq!(num("round(1 / 0)"), f32::INFINITY);
}

#[test]
fn min_max_clamp_mix() {
    assert_eq!(num("min(1, 2)"), 1.0);
    assert_eq!(num("max(1, 2)"), 2.0);
    assert_eq!(num("min(0 / 0, 2)"), 2.0);
    assert_eq!(num("max(2, 0 / 0)"), 2.0);
    assert_eq!(vec("min(vec2(1, 5), vec2(3, 2))"), [1.0, 2.0]);
    assert_eq!(num("clamp(5, 0, 1)"), 1.0);
    assert_eq!(num("clamp(0.5, 1, 0)"), 0.0);
    assert_eq!(num("clamp(0 / 0, 0, 1)"), 0.0);
    assert_eq!(vec("clamp(vec2(-1, 9), vec2(0, 0), vec2(4, 4))"), [0.0, 4.0]);
    assert_eq!(num("mix(10, 20, 0.25)"), 12.5);
    assert_eq!(num("mix(10, 20, 2)"), 30.0);
    assert_eq!(vec("mix(vec2(0, 10), vec2(10, 20), 0.5)"), [5.0, 15.0]);
    assert_eq!(color("mix(#000000, #ffffff00, 0.5)"), [0.5, 0.5, 0.5, 0.5]);
    assert_eq!(fails("pxs 1\nlet a = clamp(vec2(1, 1), 0, 1)"), (ErrorKind::BadCall, 2, 9));
    assert_eq!(fails("pxs 1\nlet a = mix(1, 2, vec2(1, 1))"), (ErrorKind::BadCall, 2, 9));
    assert_eq!(fails("pxs 1\nlet a = mix(#ffffff, 1, 1)"), (ErrorKind::BadCall, 2, 9));
}

#[test]
fn mod_snap_sqrt_len_vec2() {
    assert_eq!(num("mod(-1, 3)"), 2.0);
    assert_eq!(num("mod(1, -3)"), -2.0);
    assert!(num("mod(1, 0)").is_nan());
    assert_eq!(vec("mod(vec2(5, -5), vec2(3, 3))"), [2.0, 1.0]);
    assert_eq!(num("snap(7.9, 2)"), 6.0);
    assert_eq!(num("snap(-0.5, 2)"), -2.0);
    assert_eq!(vec("snap(vec2(5, 9), 4)"), [4.0, 8.0]);
    assert!(num("snap(1, 0)").is_nan());
    assert_eq!(num("sqrt(16)"), 4.0);
    assert!(num("sqrt(-1)").is_nan());
    assert_eq!(num("sqrt(2)"), 2.0f32.sqrt());
    assert_eq!(num("len(vec2(3, 4))"), 5.0);
    assert_eq!(vec("vec2(1, 2)"), [1.0, 2.0]);
    assert_eq!(fails("pxs 1\nlet a = len(1)"), (ErrorKind::BadCall, 2, 9));
    assert_eq!(fails("pxs 1\nlet a = vec2(1)"), (ErrorKind::BadCall, 2, 9));
    assert_eq!(fails("pxs 1\nlet a = snap(vec2(1, 1), vec2(1, 1))"), (ErrorKind::BadCall, 2, 9));
}

#[test]
fn trigonometry_and_pi() {
    assert_eq!(num("pi"), std::f32::consts::PI);
    assert_eq!(num("sin(pi / 2)"), 1.0);
    assert_eq!(num("cos(0)"), 1.0);
    assert!(num("sin(1 / 0)").is_nan());
    for x in [0.3f32, 1.7, -4.2, 100.5] {
        assert_eq!(num(&format!("sin({x})")).to_bits(), num_at("sin(t)", x).to_bits(), "folded and computed sin({x}) differ");
        assert_eq!(num(&format!("cos({x})")).to_bits(), num_at("cos(t)", x).to_bits());
    }
}

#[test]
fn hsl_and_hash() {
    assert_eq!(color("hsl(0, 1, 0.5)"), [1.0, 0.0, 0.0, 1.0]);
    assert_eq!(color("hsl(-240, 1, 0.5)"), [0.0, 1.0, 0.0, 1.0]);
    assert_eq!(num("hash(5)"), num("hash(5, 0, 0)"));
    assert_eq!(num("hash(5, 2)"), num("hash(5, 2, 0)"));
    assert_eq!(num("hash(0)"), 0.0);
}

#[test]
fn rand_is_stable_per_block_and_particle() {
    let p = compile("pxs 1\nblocks { alpha = rand(7) solid = rand(8) }\nemit 4 { side = rand(3) }");
    let r = run(5.0);
    let a = r.block(&p, block_input(3, 2));
    assert_eq!(a.alpha, num("hash(3, 2, 7)"));
    assert_eq!(a.solid, num("hash(3, 2, 8)"));
    assert_eq!(r.block(&p, block_input(3, 2)), run(900.0).block(&p, block_input(3, 2)));
    assert_eq!(r.emit(&p, 2).side, num("hash(2, 3)"));
    assert_eq!(fails("pxs 1\nlet a = rand(1)"), (ErrorKind::NotAllowedHere, 2, 9));
}

#[test]
fn cell_positions() {
    let cells = vec![Cell { x: 0.0, y: 0.0, w: 8.0, h: 16.0 }, Cell { x: 8.0, y: 0.0, w: 8.0, h: 16.0 }, Cell { x: 0.0, y: 16.0, w: 10.0, h: 16.0 }];
    let p = compile("pxs 1\nparam k = 0\nemit 1 { pos = cell(k) }");
    let at = |k: f32| Run { t: 0.0, size: [20.0, 32.0], font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &cells, params: vec![Value::Num(k)], pixels: None }.emit(&p, 0).pos;
    assert_eq!(at(0.0), [4.0, 8.0]);
    assert_eq!(at(1.9), [12.0, 8.0]);
    assert_eq!(at(2.0), [5.0, 24.0]);
    assert_eq!(at(3.0), [15.0, 24.0]);
    assert_eq!(at(50.0), [15.0, 24.0]);
    assert_eq!(at(-4.0), [4.0, 8.0]);
    assert_eq!(at(f32::NAN), [4.0, 8.0]);
    let none = Run { t: 0.0, size: [20.0, 32.0], font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: vec![Value::Num(3.0)], pixels: None }.emit(&p, 0).pos;
    assert_eq!(none, [10.0, 16.0]);
}

#[test]
fn inputs_reach_the_program() {
    let cells = cells(3);
    let p = compile("pxs 1\nparam c = #102030\nparam v = vec2(1, 2)\nemit 1 { pos = size + v color = c side = n * 1000 + font + t / 1000 }");
    let out = Run { t: 500.0, size: [24.0, 16.0], font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &cells, params: p.defaults(), pixels: None }.emit(&p, 0);
    assert_eq!(out.pos, [25.0, 18.0]);
    assert_eq!(out.side, 3014.5);
    assert_eq!(out.color, [16.0 / 255.0, 32.0 / 255.0, 48.0 / 255.0, 1.0]);
    let over = Run { t: 0.0, size: [0.0, 0.0], font: 0.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: vec![Value::Color([1.0; 4]), Value::Vec2([5.0, 6.0])], pixels: None }.emit(&p, 0);
    assert_eq!((over.pos, over.color), ([5.0, 6.0], [1.0; 4]));
    assert_eq!(p.params().iter().map(|p| (p.name.as_str(), p.default.ty())).collect::<Vec<_>>(), vec![("c", Type::Color), ("v", Type::Vec2)]);

    let b = compile("pxs 1\nblock = 4\nblocks { pos = home tint = src solid = index alpha = char }");
    let out = Run { t: 0.0, size: [30.0, 16.0], font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: vec![], pixels: None }.block(&b, BlockInput { col: 2, row: 3, src: [0.1, 0.2, 0.3, 0.4], char: 7 });
    assert_eq!(out.pos, [8.0, 12.0]);
    assert_eq!(out.tint, [0.1, 0.2, 0.3, 0.4]);
    assert_eq!(out.solid, (3 * 8 + 2) as f32);
    assert_eq!(out.alpha, 7.0);
}

#[test]
fn outputs_defaults_and_rules() {
    let p = compile("pxs 1\nblock = 3\nblocks { }\nemit 2 { }");
    let r = run(0.0);
    let b = r.block(&p, block_input(2, 1));
    assert_eq!((b.pos, b.tint, b.solid, b.alpha), ([6.0, 3.0], [0.0; 4], 0.0, 1.0));
    let e = r.emit(&p, 1);
    assert_eq!((e.pos, e.side, e.color, e.alpha, e.shape, e.frame, e.tint), ([0.0, 0.0], 3.0, [1.0; 4], 1.0, 0.0, 0.0, [0.0; 4]));
    assert_eq!(fails("pxs 1\nblocks { pos = home pos = home }"), (ErrorKind::Redefined, 2, 21));
    assert_eq!(fails("pxs 1\nblocks { alpha = home }"), (ErrorKind::TypeMismatch, 2, 18));
    assert_eq!(fails("pxs 1\nblocks { side = 1 }"), (ErrorKind::NotAllowedHere, 2, 10));
    assert_eq!(fails("pxs 1\nemit 1 { solid = 1 }"), (ErrorKind::NotAllowedHere, 2, 10));
    assert_eq!(fails("pxs 1\nemit 1 { foo = 1 }"), (ErrorKind::NotAllowedHere, 2, 10));
    assert_eq!(fails("pxs 1\nemit 1 { side = 1 alpha = side }"), (ErrorKind::NotAllowedHere, 2, 27));
    assert_eq!(fails("pxs 1\nblocks { }\nblocks { }"), (ErrorKind::Redefined, 3, 1));
    assert_eq!(fails("pxs 1\nemit 1 { }\nemit 2 { }"), (ErrorKind::Redefined, 3, 1));
    assert!(!compile("pxs 1").has_blocks());
    assert_eq!(compile("pxs 1").emit_count(), 0);
}

#[test]
fn emit_counts() {
    assert_eq!(compile("pxs 1\nemit 1024 { }").emit_count(), 1024);
    assert_eq!(compile("pxs 1\nemit 1 { }").emit_count(), 1);
    assert_eq!(fails("pxs 1\nemit 1025 { }"), (ErrorKind::BadCount, 2, 6));
    assert_eq!(fails("pxs 1\nemit 2.0 { }"), (ErrorKind::BadCount, 2, 6));
    assert_eq!(fails("pxs 1\nemit 0 { }"), (ErrorKind::BadCount, 2, 6));
}

#[test]
fn sprites_compile_to_palette_indexes() {
    let p = compile("pxs 1\nsprite a { x = #ff0000 \"x\" }\nsprite b {\n  p = mix(#000000, #ffffff, t / 100)\n  q = #00ff00\n  \"p.q\" \".q.\",\n  \"qqq\" \"...\"\n}\nemit 1 { shape = b side = a }");
    let sprites = p.sprites();
    assert_eq!(sprites.len(), 2);
    assert_eq!((sprites[1].name.as_str(), sprites[1].width, sprites[1].height), ("b", 3, 2));
    assert_eq!(sprites[1].frames, vec![vec![1, 0, 2, 0, 2, 0], vec![2, 2, 2, 0, 0, 0]]);
    let source = Source { t: 50.0, size: [1.0, 1.0], font: 1.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: &[], pixels: None };
    let mut frame = p.frame(&source);
    assert_eq!(frame.palette(1, 0), [0.5, 0.5, 0.5, 1.0]);
    assert_eq!(frame.palette(1, 1), [0.0, 1.0, 0.0, 1.0]);
    let out = frame.emit(0).unwrap();
    assert_eq!((out.shape, out.side), (2.0, 1.0));
}

#[test]
fn sprite_errors() {
    let cases: &[(&str, u32)] = &[
        ("sprite s { ab = #ffffff \"a\" }", 12),
        ("sprite s { _ = #ffffff \"a\" }", 12),
        ("sprite s { a = #ffffff a = #000000 \"a\" }", 24),
        ("sprite s { a = 1 \"a\" }", 12),
        ("sprite s { a = #ffffff \"ab\" }", 24),
        ("sprite s { a = #ffffff \"a\" \"aa\" }", 28),
        ("sprite s { a = #ffffff \"a\" \"a\", \"a\" }", 33),
        ("sprite s { a = #ffffff \"\" }", 24),
    ];
    for (source, col) in cases {
        assert_eq!(fails(&format!("pxs 1\n{source}")), (ErrorKind::BadSprite, 2, *col), "{source}");
    }
    let wide = format!("pxs 1\nsprite s {{ a = #ffffff \"{}\" }}", "a".repeat(33));
    assert_eq!(fails(&wide).0, ErrorKind::BadSprite);
    let tall = format!("pxs 1\nsprite s {{ a = #ffffff {} }}", "\"a\" ".repeat(33));
    assert_eq!(fails(&tall).0, ErrorKind::BadSprite);
    let many = format!("pxs 1\nsprite s {{ a = #ffffff {} }}", vec!["\"a\""; 17].join(", "));
    assert_eq!(fails(&many).0, ErrorKind::BadSprite);
    let edge = format!("pxs 1\nsprite s {{ a = #ffffff {} }}", vec![format!("{}", format!("\"{}\" ", "a".repeat(32)).repeat(32)); 16].join(", "));
    assert!(Program::compile(&edge).is_ok());
    let sprites = (0..17).map(|k| format!("sprite s{k} {{ a = #ffffff \"a\" }}")).collect::<Vec<_>>().join("\n");
    assert_eq!(fails(&format!("pxs 1\n{sprites}")), (ErrorKind::TooLarge, 18, 8));
}

#[test]
fn register_and_instruction_limits() {
    let regs = (0..1100).map(|k| format!("let v{k} = hsl(t + {k}, 1, 0.5)")).collect::<Vec<_>>().join("\n");
    assert_eq!(fails(&format!("pxs 1\n{regs}")).0, ErrorKind::TooLarge);
    let chain = (0..9000).map(|k| format!("let a{k} = t + {k}")).collect::<Vec<_>>().join("\n");
    let chain = format!("pxs 1\n{chain}");
    assert_eq!(fails(&chain).0, ErrorKind::TooLarge);
}

#[test]
fn constant_folding_matches_runtime() {
    for expr in ["1 / 3 * 3", "mod(7.5, 2)", "hash(3, 4, 5)", "sqrt(3)", "round(2.5) + floor(-0.5)", "min(0 / 0, 1)", "clamp(9, 1, 0)"] {
        let folded = num(expr);
        let runtime = num_at(&expr.replace('3', "(t + 3)"), 0.0);
        assert_eq!(folded.to_bits(), runtime.to_bits(), "{expr}");
    }
}

#[test]
fn hoisted_values_match_per_block_values() {
    let p = compile("pxs 1\nparam k = 3\nblocks { let u = sin(t * k) + hash(t, k) alpha = u solid = u * home.x }");
    let r = Run { params: vec![Value::Num(3.0)], ..run(42.0) };
    let expected = num_at("sin(t * 3) + hash(t, 3)", 42.0);
    for col in 0..5 {
        let out = r.block(&p, block_input(col, 0));
        assert_eq!(out.alpha, expected);
        assert_eq!(out.solid, expected * col as f32);
    }
}

#[test]
fn compiling_is_deterministic() {
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/programs/bomb.pxs")).unwrap();
    let a = compile(&source);
    let b = compile(&source);
    let r = Run { params: a.defaults(), cells: &[], ..run(123.0) };
    for col in 0..20 {
        assert_eq!(r.block(&a, block_input(col, 1)), r.block(&b, block_input(col, 1)));
    }
    for i in 0..17 {
        assert_eq!(r.emit(&a, i), r.emit(&b, i));
    }
}

#[test]
fn values_shared_by_every_block_keep_all_their_parts() {
    let cells = cells(4);
    let p = compile("pxs 1\nblocks { let c = hsl(120, 1, 0.5) tint = mix(c, c, home.x) pos = snap(cell(1), 2) + home * 0 solid = 0.25 alpha = 0.5 }");
    let out = Run { t: 0.0, size: [32.0, 16.0], font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &cells, params: vec![], pixels: None }.block(&p, block_input(3, 0));
    assert_eq!(out.tint, [0.0, 1.0, 0.0, 1.0]);
    assert_eq!(out.pos, [12.0, 8.0]);
    assert_eq!((out.solid, out.alpha), (0.25, 0.5));
}

#[test]
fn stages_only_see_names_declared_before_them() {
    for (later, used) in [("param radius = 4", "radius"), ("let radius = 4", "radius"), ("sprite dot { a = #ffffff \"a\" }", "dot"), ("dur = 100", "dur")] {
        let before = format!("pxs 1\nemit 1 {{ side = {used} }}\n{later}");
        assert_eq!(fails(&before), (ErrorKind::UnknownName, 2, 17), "{before}");
        let after = format!("pxs 1\n{later}\nemit 1 {{ side = {used} }}");
        assert!(Program::compile(&after).is_ok(), "{after}");
    }
    assert_eq!(fails("pxs 1\nblocks { alpha = block }\nblock = 2"), (ErrorKind::UnknownName, 2, 18));
    assert_eq!(fails("pxs 1\nblocks { alpha = k }\nemit 1 { side = k }\nlet k = 1"), (ErrorKind::UnknownName, 2, 18));
}

#[test]
fn sample_reads_the_source_pixel_under_a_point() {
    let rgba: Vec<u8> = (0..4 * 3).flat_map(|i| [i as u8 * 10, 100, 200, if i == 6 { 0 } else { 255 }]).collect();
    let pixels = pixel_shader::Pixels { rgba: &rgba, x: 1, y: 0, width: 4, height: 3 };
    let p = compile("pxs 1\nparam at = vec2(0, 0)\nemit 1 { color = sample(at) }\nblocks { tint = sample(home + vec2(1.5, 0.5)) }");
    let read = |x: f32, y: f32| Run { size: [6.0, 3.0], pixels: Some(pixels), params: vec![Value::Vec2([x, y])], ..run(0.0) }.emit(&p, 0).color;
    let byte = |v: u8| f32::from(v) / 255.0;
    assert_eq!(read(1.0, 0.0), [0.0, byte(100), byte(200), 1.0], "the buffer's first pixel sits at x = 1");
    assert_eq!(read(2.99, 1.0), [byte(50), byte(100), byte(200), 1.0], "positions round down to the pixel they fall in");
    assert_eq!(read(3.0, 1.0), [0.0; 4], "a pixel with no alpha is transparent");
    assert_eq!(read(0.5, 0.0), [0.0; 4], "inside the region but outside the buffer is transparent");
    for (x, y) in [(-0.01, 0.0), (6.0, 0.0), (1.0, 3.0), (1.0, -1.0), (f32::NAN, 0.0), (f32::INFINITY, 1.0), (1e30, 1.0)] {
        assert_eq!(read(x, y), [0.0; 4], "({x}, {y}) is out of range");
    }
    let none = Run { size: [6.0, 3.0], params: vec![Value::Vec2([1.0, 0.0])], ..run(0.0) }.emit(&p, 0).color;
    assert_eq!(none, [0.0; 4], "without source pixels every sample is transparent");
    let tile = Run { size: [6.0, 3.0], pixels: Some(pixels), params: vec![Value::Vec2([0.0, 0.0])], ..run(0.0) }.block(&p, block_input(1, 1));
    assert_eq!(tile.tint, [byte(50), byte(100), byte(200), 1.0], "blocks sample relative to their own home");
}

#[test]
fn sample_is_only_for_stages_and_takes_a_vec2() {
    assert_eq!(fails("pxs 1\nlet c = sample(vec2(0, 0))"), (ErrorKind::NotAllowedHere, 2, 9));
    assert_eq!(fails("pxs 1\nblocks { tint = sample(1) }"), (ErrorKind::BadCall, 2, 17));
    assert!(Program::compile("pxs 1\nlet p = vec2(1, 1)\nblocks { tint = sample(p) }").is_ok(), "a uniform position still samples per frame inside the stage");
}

#[test]
fn origin_and_view_are_the_host_s_per_frame_window_values_everywhere() {
    let p = compile("pxs 1\nlet corner = origin + view\nblocks { pos = home + origin tint = #00000000 solid = corner.x alpha = corner.y }\nemit 1 { pos = view - origin }");
    let run = Run { t: 0.0, size: [30.0, 16.0], font: 14.0, origin: [100.0, 40.0], view: [800.0, 600.0], cells: &[], params: vec![], pixels: None };
    let out = run.block(&p, BlockInput { col: 3, row: 2, src: [0.0; 4], char: -1 });
    assert_eq!(out.pos, [103.0, 42.0], "home + origin is the block's window position");
    assert_eq!((out.solid, out.alpha), (900.0, 640.0));
    assert_eq!(run.emit(&p, 0).pos, [700.0, 560.0]);
    let moved = Run { origin: [100.0, -60.0], ..run };
    assert_eq!(moved.block(&p, BlockInput { col: 3, row: 2, src: [0.0; 4], char: -1 }).pos, [103.0, -58.0], "a scrolled region reads its new origin that frame");
}

#[test]
fn settings_cannot_depend_on_origin_or_view_and_neither_can_be_redefined() {
    assert_eq!(fails("pxs 1\nblock = origin.x"), (ErrorKind::DependsOnTime, 2, 1));
    assert_eq!(fails("pxs 1\nlet w = view.x / 100\ndur = w"), (ErrorKind::DependsOnTime, 3, 1));
    assert_eq!(fails("pxs 1\nlet origin = 1"), (ErrorKind::Redefined, 2, 5));
    assert_eq!(fails("pxs 1\nblocks { let view = 1 }"), (ErrorKind::Redefined, 2, 14));
}

#[test]
fn smooth_mixes_the_four_pixels_around_a_point_by_their_coverage() {
    let rgba: Vec<u8> = [[255, 0, 0, 255], [0, 0, 255, 255], [0, 255, 0, 255], [255, 255, 255, 0]].concat();
    let pixels = pixel_shader::Pixels { rgba: &rgba, x: 0, y: 0, width: 2, height: 2 };
    let p = compile("pxs 1\nparam at = vec2(0, 0)\nemit 1 { color = smooth(at) }");
    let read = |x: f32, y: f32| Run { size: [2.0, 2.0], pixels: Some(pixels), params: vec![Value::Vec2([x, y])], ..run(0.0) }.emit(&p, 0).color;
    assert_eq!(read(0.5, 0.5), [1.0, 0.0, 0.0, 1.0], "a pixel's centre is that pixel");
    assert_eq!(read(1.0, 0.5), [0.5, 0.0, 0.5, 1.0], "halfway between two pixels is their mean");
    let corner = read(1.0, 1.0);
    assert_eq!(corner[3], 0.75, "the transparent pixel adds no coverage");
    assert!((corner[0] - 1.0 / 3.0).abs() < 1e-6 && (corner[1] - 1.0 / 3.0).abs() < 1e-6 && (corner[2] - 1.0 / 3.0).abs() < 1e-6, "{corner:?}: colours are weighted by coverage, so the clear pixel's colour does not leak in");
    assert_eq!(read(0.0, 0.5), [1.0, 0.0, 0.0, 0.5], "at the region's edge it fades into transparent");
    for (x, y) in [(f32::NAN, 0.5), (0.5, f32::INFINITY), (-3.0, 0.5), (5.0, 5.0)] {
        assert_eq!(read(x, y), [0.0; 4], "({x}, {y})");
    }
    assert_eq!(fails("pxs 1\nlet c = smooth(vec2(0, 0))"), (ErrorKind::NotAllowedHere, 2, 9));
    assert_eq!(fails("pxs 1\nblocks { tint = smooth(#ffffff) }"), (ErrorKind::BadCall, 2, 17));
}

#[test]
fn a_program_is_animated_when_it_reads_t_or_has_a_duration() {
    assert!(!compile("pxs 1\nblocks { tint = src }").is_animated());
    assert!(!compile("pxs 1\nblocks { pos = home + origin }").is_animated(), "origin and view change only with the layout");
    assert!(compile("pxs 1\nlet k = t / 100\nblocks { pos = home + vec2(k, 0) }").is_animated());
    assert!(compile("pxs 1\nsprite s { a = hsl(t, 1, 0.5) \"a\" }\nemit 1 { shape = s }").is_animated());
    assert!(compile("pxs 1\ndur = 300\nblocks { }").is_animated());
}

fn noise(n: usize, seed: u32) -> Vec<u8> {
    let mut x = seed;
    (0..n)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            (x >> 24) as u8
        })
        .collect()
}

#[test]
fn a_picture_mixes_premultiplied_bytes_with_weights_in_256ths_and_stays_close_to_smooth() {
    let (w, h) = (37u32, 23u32);
    let mut rgba = noise((w * h * 4) as usize, 7);
    for (i, px) in rgba.chunks_exact_mut(4).enumerate() {
        if i % 7 == 0 {
            px[3] = 0;
        } else if i % 3 == 0 {
            px[3] = 255;
        }
    }
    let (bx, by, bw, bh) = (2i32, 1i32, w - 4, h - 3);
    let pixels = pixel_shader::Pixels { rgba: &rgba, x: bx, y: by, width: bw, height: bh };
    let premultiplied = |x: i32, y: i32| -> [u32; 4] {
        let inside = (x as f32) >= 0.0 && (x as f32) < w as f32 && (y as f32) >= 0.0 && (y as f32) < h as f32;
        let (u, v) = (x - bx, y - by);
        if !inside || u < 0 || v < 0 || u >= bw as i32 || v >= bh as i32 {
            return [0; 4];
        }
        let o = ((v as u32 * bw + u as u32) * 4) as usize;
        let a = u32::from(rgba[o + 3]);
        [(u32::from(rgba[o]) * a + 127) / 255, (u32::from(rgba[o + 1]) * a + 127) / 255, (u32::from(rgba[o + 2]) * a + 127) / 255, a]
    };
    let program = compile("pxs 1\nparam k = vec2(1, 1)\nparam c = vec2(0, 0)\nblocks { tint = smooth(c + (home + vec2(0.5, 0.5) - c) / k) }");
    for (scale, pivot) in [([1.0, 1.0], [18.5, 11.5]), ([1.07, 1.07], [18.5, 11.5]), ([0.93, 1.21], [3.0, 20.0]), ([2.5, 0.5], [-4.0, 9.25])] {
        let picture = pixel_shader::Picture { scale, pivot, band: [f32::NEG_INFINITY, f32::INFINITY], across: [1.0, 0.0] };
        let mut drawn = Vec::new();
        pixels.draw_picture(&picture, [w as f32, h as f32], (0, 0, w, h), &mut drawn);
        let run = Run { size: [w as f32, h as f32], pixels: Some(pixels), params: vec![Value::Vec2(scale), Value::Vec2(pivot)], ..run(0.0) };
        for row in 0..h {
            for col in 0..w {
                let (x0, fx) = picture.weight(picture.source_point(col as f32, 0)).unwrap();
                let (y0, fy) = picture.weight(picture.source_point(row as f32, 1)).unwrap();
                let (fx, fy) = (u32::from(fx), u32::from(fy));
                let mix = |l: [u32; 4], r: [u32; 4]| -> [u32; 4] { std::array::from_fn(|k| l[k] * (256 - fx) + r[k] * fx) };
                let (top, bottom) = (mix(premultiplied(x0, y0), premultiplied(x0 + 1, y0)), mix(premultiplied(x0, y0 + 1), premultiplied(x0 + 1, y0 + 1)));
                let want: [u8; 4] = std::array::from_fn(|k| ((top[k] * (256 - fy) + bottom[k] * fy + 32768) >> 16) as u8);
                let at = ((row * w + col) * 4) as usize;
                assert_eq!(&drawn[at..at + 4], &want, "scale {scale:?} pivot {pivot:?} at ({col}, {row})");
                let s = run.block(&program, BlockInput { col, row, src: [0.0; 4], char: -1 }).tint;
                let smooth = [s[0] * s[3], s[1] * s[3], s[2] * s[3], s[3]].map(|v| (v * 255.0).round() as i32);
                for k in 0..4 {
                    assert!((i32::from(want[k]) - smooth[k]).abs() <= 2, "({col}, {row}) channel {k}: picture {} and smooth {} are the same filter", want[k], smooth[k]);
                }
            }
        }
    }
}

#[test]
fn a_program_that_sets_the_picture_outputs_has_a_picture_and_cannot_read_them() {
    let p = compile("pxs 1\nlet k = 1 + t / 1000\nscale = vec2(k, k)\npivot = size / 2\nband = vec2(t, t + 10)\nacross = vec2(1, 0.8)\nblocks { tint = src }");
    assert!(p.has_picture());
    let run = Run { t: 500.0, size: [40.0, 20.0], ..run(0.0) };
    let frame = p.frame(&Source { t: run.t, size: run.size, font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: &[], pixels: None });
    assert_eq!(frame.picture(), Some(pixel_shader::Picture { scale: [1.5, 1.5], pivot: [20.0, 10.0], band: [500.0, 510.0], across: [1.0, 0.8] }));
    let defaults = compile("pxs 1\nband = vec2(0, 4)\nblocks { }").frame(&Source { t: 0.0, size: [40.0, 20.0], font: 14.0, origin: [0.0; 2], view: [0.0; 2], cells: &[], params: &[], pixels: None }).picture().unwrap();
    assert_eq!((defaults.scale, defaults.pivot, defaults.across), ([1.0, 1.0], [20.0, 10.0], [1.0, 0.0]));
    assert!(defaults.in_band([3.0, 9.0]) && !defaults.in_band([4.0, 0.0]));
    assert!(!compile("pxs 1\nblocks { }").has_picture());
    assert_eq!(fails("pxs 1\nscale = 2"), (ErrorKind::TypeMismatch, 2, 9));
    assert_eq!(fails("pxs 1\nscale = vec2(1, 1)\nscale = vec2(2, 2)"), (ErrorKind::Redefined, 3, 1));
    assert_eq!(fails("pxs 1\npivot = vec2(1, 1)\nlet p = pivot"), (ErrorKind::NotAllowedHere, 3, 9));
    assert_eq!(fails("pxs 1\nlet scale = 1"), (ErrorKind::Redefined, 2, 5));
    assert_eq!(fails("pxs 1\nblocks { band = vec2(0, 1) }"), (ErrorKind::NotAllowedHere, 2, 10));
}
