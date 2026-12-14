# pxs 1

pxs is a small language for programs that move and recolour the pixels of one rectangular region of a picture, frame by frame. A program runs once per frame for every block of the region and, optionally, for a fixed number of extra particles. This document is the normative definition of version 1 of the language. The reference implementation is the crate this file lives in.

pxs has three value types, no loops, no recursion, no user functions and no mutable state. Every operation is defined bit-exactly, so a program given the same inputs produces bit-identical outputs on every platform.

## 1. Notation

Grammar rules use EBNF: `=` defines, `|` separates choices, `[ x ]` is optional, `{ x }` repeats zero or more times, `( )` groups, and quoted text is literal. `num`, `vec2` and `color` name the three types. "binary32" and "binary64" are the IEEE 754 formats; all arithmetic on them rounds to nearest, ties to even, keeps subnormal numbers, and is never fused (`a * b + c` is a multiply, rounded, then an add, rounded).

## 2. Source text

A program is UTF-8 text. Lines end at `\n`. Positions are reported as line and column, both starting at 1; a column counts Unicode scalar values from the start of the line. Characters outside ASCII may appear only inside comments.

### 2.1 Tokens

```
whitespace = " " | "\t" | "\r" | "\n"
comment    = "//" { any character except "\n" }
letter     = "A" … "Z" | "a" … "z" | "_"
digit      = "0" … "9"
hex        = digit | "A" … "F" | "a" … "f"
ident      = letter { letter | digit }
number     = digit { digit } [ "." digit { digit } ]
color      = "#" hex hex hex hex hex hex [ hex hex ]
string     = '"' { any ASCII character except '"' and "\n" } '"'
symbol     = "(" | ")" | "{" | "}" | "," | "." | "=" | "+" | "-" | "*" | "/"
           | "<" | "<=" | ">" | ">=" | "==" | "!=" | "&&" | "||" | "!"
```

Whitespace and comments separate tokens and are otherwise ignored; newlines have no meaning. The lexer always takes the longest token, so `<=` is one token and `a<=b` is three. A digit sequence followed by `.` and a non-digit is a `BadNumber` error. A `#` not followed by exactly 6 or 8 hex digits (and then a character that cannot continue an ident) is a `BadColor` error.

Keywords are the idents `pxs`, `param`, `let`, `if`, `else`, `sprite`, `blocks` and `emit`. They cannot be used as names.

### 2.2 Literals

A `number` is converted to the nearest binary32 value (ties to even) of its exact decimal value. If that value is infinite the literal is a `BadNumber` error. There are no negative literals; `-2` is the operator `-` applied to `2`.

A `color` `#rrggbbaa` gives channels `r`, `g`, `b`, `a`, each the binary32 result of `h / 255` where `h` is the two-digit hex value. `#rrggbb` is `#rrggbbff`.

## 3. Syntax

```
program  = "pxs" number { item }
item     = param | let | setting | sprite | blocks | emit
param    = "param" ident "=" literal
literal  = [ "-" ] number | color | "vec2" "(" [ "-" ] number "," [ "-" ] number ")"
let      = "let" ident "=" expr
setting  = ( "block" | "dur" | "scale" | "pivot" | "band" | "across" ) "=" expr
sprite   = "sprite" ident "{" { ident "=" expr } frame { "," frame } "}"
frame    = string { string }
blocks   = "blocks" "{" { stmt } "}"
emit     = "emit" number "{" { stmt } "}"
stmt     = let | ident "=" expr

expr     = and { "||" and }
and      = compare { "&&" compare }
compare  = sum [ ( "<" | "<=" | ">" | ">=" | "==" | "!=" ) sum ]
sum      = product { ( "+" | "-" ) product }
product  = unary { ( "*" | "/" ) unary }
unary    = ( "-" | "!" ) unary | postfix
postfix  = primary { "." ident }
primary  = number | color | ident | ident "(" [ expr { "," expr } ] ")"
         | "(" expr ")" | if
if       = "if" expr "{" expr "}" "else" ( if | "{" expr "}" )
```

The number after `pxs` must be written exactly `1`; anything else, or a program that does not start with `pxs`, is a `BadVersion` error. The names in `setting` are ordinary idents recognised by position: at the top level, an ident followed by `=` must be one of them.

Binary operators of equal precedence group to the left. Comparisons do not chain: `a < b < c` is an `UnexpectedToken` error. Because no statement starts with `(` or an operator, the grammar needs no separators: a statement ends where its expression can no longer continue.

## 4. Types and values

| type | contents |
| --- | --- |
| `num` | one binary32 number |
| `vec2` | two binary32 numbers, fields `x`, `y` |
| `color` | four binary32 numbers, fields `r`, `g`, `b`, `a`, nominally in 0…1, not premultiplied |

There are no implicit conversions. Truth is a `num`: a value is *true* when it is neither zero nor NaN. Operators that produce truth produce exactly `1` or `0`.

Colour channels are not clamped while a program runs; values outside 0…1 are clamped only when an output is drawn (section 9).

## 5. Names

Every name used in an expression must be defined textually before the use. Names live in one namespace and are never shadowed: defining a name that already exists (including any predefined name in this section, builtin function name, keyword or output name) is a `Redefined` error.

Predefined names:

| name | type | available | meaning |
| --- | --- | --- | --- |
| `t` | num | everywhere | milliseconds since the program started, supplied by the host |
| `n` | num | everywhere | number of characters in the source, line breaks not counted; 0 when the source is not text |
| `size` | vec2 | everywhere | width and height of the region in device pixels |
| `font` | num | everywhere | font size of the source in device pixels |
| `origin` | vec2 | everywhere | where the region's top-left pixel is in the view, in device pixels, supplied by the host each frame (section 9.2); `home + origin` is a block's position in the view |
| `view` | vec2 | everywhere | width and height of the view in device pixels, supplied by the host each frame (section 9.2) |
| `block` | num | everywhere, after its setting if there is one | block size in device pixels (section 7.2) |
| `dur` | num | after its setting; unknown if there is none | duration in milliseconds (section 7.2) |
| `pi` | num | everywhere | the binary32 value nearest to π, `3.14159274101257324` |
| `home` | vec2 | `blocks` stage | top-left corner of the block in the region |
| `src` | color | `blocks` stage | the block's source colour and coverage (section 8.1) |
| `index` | num | `blocks` stage | the block's index (section 8.1) |
| `char` | num | `blocks` stage | index of the character the block belongs to, or -1 |
| `i` | num | `emit` stage | the particle's index, 0 … count − 1 |

Using a stage name outside its stage, or reading an output name, is a `NotAllowedHere` error. Params, top-level `let`s and sprite names are available everywhere after their definition. A `let` inside a stage is available only later in that stage.

A sprite name is a `num`: its 1-based position among the program's sprite declarations.

## 6. Expressions

### 6.1 Operators

From lowest to highest precedence:

| precedence | operators | operand types | result |
| --- | --- | --- | --- |
| 1 | `\|\|` | num, num | 1 if either operand is true, else 0 |
| 2 | `&&` | num, num | 1 if both operands are true, else 0 |
| 3 | `<` `<=` `>` `>=` `==` `!=` | num, num | 1 or 0 by IEEE comparison (any comparison with NaN is 0, except `!=` which is 1) |
| 4 | `+` `-` | see below | |
| 5 | `*` `/` | see below | |
| 6 | prefix `-` | num → num, vec2 → vec2 | negation (flips the sign bit) |
| 6 | prefix `!` | num → num | 1 if the operand is not true, else 0 |
| 7 | `.x` `.y` | vec2 → num | field |
| 7 | `.r` `.g` `.b` `.a` | color → num | field |

`+ - * /` accept (num, num) → num, (vec2, vec2) → vec2 per component, and (vec2, num) or (num, vec2) → vec2, where the num is used for both components. Colours have no arithmetic operators; use `mix`. Division follows IEEE: `x / 0` is ±∞ for nonzero `x` and NaN for `0 / 0`.

Any other operand types are a `TypeMismatch` error, reported at the operator.

### 6.2 if

`if c { a } else { b }` requires `c` to be a num and `a`, `b` to have the same type, which is the type of the expression. Its value is `a` when `c` is true and `b` otherwise. `else if` chains are written without extra braces. Since nothing in pxs has side effects, whether the branch not taken is evaluated cannot be observed.

### 6.3 Evaluation

Operations are carried out as written: an implementation must not reassociate, contract or otherwise rewrite arithmetic unless the rewrite gives bit-identical results for every input. Precomputing operations whose operands are all literals is such a rewrite.

## 7. Programs

### 7.1 Params

`param name = literal` declares a value the host supplies when it starts the program. The literal is the default and fixes the param's type: a number gives num, a colour gives color, `vec2(…)` gives vec2. The host may override any param by name with a value of the same type (section 9).

### 7.2 Settings

The top level may set `block` and `dur`, each at most once (a second setting is `Redefined`).

`block = e` chooses the block size. `e` must be a num. The predefined `block` then reads the effective size `B`: `round(e)` clamped to 1 … 64, with NaN giving 1. Without a setting, `B` is 1 and `block` is available from the start.

`dur = e` gives the program a duration in milliseconds. `e` must be a num. Without a setting the program never ends on its own and `dur` is undefined.

Neither setting may depend on `t`, `origin` or `view`, directly or through other names; that is a `DependsOnTime` error at the setting. They may depend on params, `n`, `size`, `font`, `cell`, earlier lets that depend on none of those three, and (for `dur`) `block`.

### 7.2.1 Picture outputs

`scale`, `pivot`, `band` and `across` are top-level outputs, each a vec2 set at most once (a second setting is `Redefined`, a value of another type is `TypeMismatch` at the value). They may depend on anything available at the top level, `t`, `origin` and `view` included, and are read once per frame after the top level has run. Like stage outputs they cannot be read (`NotAllowedHere`). Defaults: `scale = vec2(1, 1)`, `pivot = size / 2`, `band = vec2(-∞, +∞)`, `across = vec2(1, 0)`.

A program that sets any of them draws a picture (section 9.4): every pixel of the region shows the source scaled by `scale` about `pivot`. The `blocks` stage then runs only for the blocks in the band: a block is in the band when `home.x * across.x + home.y * across.y`, computed in binary32 in that order, is `>= band.x` and `< band.y`. Blocks outside the band show the picture. In such a program every block position of the region is a block, transparent ones included, and `src` describes the block's pixels of the picture rather than of the source.

### 7.3 Top-level lets

`let name = e` at the top level defines a value computed once per frame, before any stage runs. Top-level expressions may use the names available everywhere and every builtin except `rand`, `sample` and `smooth`.

### 7.4 Sprites

```
sprite bat {
  p = #c084fc
  "p.p.p" "ppppp" ".p.p.",
  "....." "ppppp" "p.p.p"
}
```

A sprite is a small picture drawn by emit particles. Its palette entries `k = e` map a single ASCII letter `k` to a colour expression `e`, evaluated once per frame like a top-level let (so palettes may depend on `t`). Palette letters are not names; they belong to their sprite only. After the palette come one or more frames separated by `,`; a frame is a list of row strings, top to bottom. In a row, `.` is a transparent pixel and any other character must be a palette letter of this sprite.

These are `BadSprite` errors: a palette key that is not a single ASCII letter, a repeated key, a palette expression that is not a color, a row character that is neither `.` nor a palette letter, rows of different lengths, frames with different row counts, an empty row. A sprite has at most 32 columns, 32 rows and 16 frames.

### 7.5 Stages

A program has at most one `blocks` stage and at most one `emit` stage (a second is `Redefined`). The number after `emit` is the particle count; it must be a whole number from 1 to 1024 written without a fraction part, otherwise it is a `BadCount` error.

A stage body is a sequence of statements. `let` defines a stage-local name. `name = e` assigns an output; each output may be assigned at most once (a second assignment is `Redefined`), its type must match, and names that are not outputs of this stage are `NotAllowedHere`. Unassigned outputs take their defaults. Outputs cannot be read.

`blocks` outputs:

| output | type | default | meaning |
| --- | --- | --- | --- |
| `pos` | vec2 | `home` | where the block's top-left corner is drawn |
| `tint` | color | `#00000000` | colour mixed over the source colour, by `tint.a` |
| `solid` | num | 0 | 0 draws the block's ink, 1 draws a filled square |
| `alpha` | num | 1 | opacity; 0 or less draws nothing |

`emit` outputs:

| output | type | default | meaning |
| --- | --- | --- | --- |
| `pos` | vec2 | `vec2(0, 0)` | top-left corner of the particle |
| `side` | num | `block` | side of the square, or of one sprite pixel, in device pixels |
| `color` | color | `#ffffff` | colour of the square |
| `alpha` | num | 1 | opacity; 0 or less draws nothing |
| `shape` | num | 0 | a sprite name draws that sprite instead of a square |
| `frame` | num | 0 | which frame of the sprite |
| `tint` | color | `#00000000` | colour mixed over the sprite's palette colours, by `tint.a` |

All positions are in device pixels relative to the region's top-left corner and may lie outside the region.

## 8. Builtins

Calling a name that is not a builtin, or a builtin with the wrong number or types of arguments, is a `BadCall` error. `T` stands for num or vec2; functions over `T` apply per component, and every `T` in one signature is the same type.

| builtin | result |
| --- | --- |
| `abs(x: T) → T` | `x` with the sign bit cleared |
| `floor(x: T) → T` | largest integer ≤ `x`; NaN, ±∞ and ±0 return themselves |
| `round(x: T) → T` | nearest integer, halves away from zero (`round(-2.5) = -3`); NaN, ±∞ return themselves |
| `fract(x: T) → T` | `x - floor(x)` |
| `min(a: T, b: T) → T` | if `a` is NaN, `b`; else if `b` is NaN, `a`; else if `a <= b`, `a`; else `b` |
| `max(a: T, b: T) → T` | if `a` is NaN, `b`; else if `b` is NaN, `a`; else if `a >= b`, `a`; else `b` |
| `clamp(x: T, lo: T, hi: T) → T` | `min(max(x, lo), hi)`; so when `lo > hi` the result is `hi`, and a NaN `x` gives `min(lo, hi)` |
| `mix(a: T, b: T, k: num) → T` | `a + (b - a) * k`; `k` is not clamped |
| `mix(a: color, b: color, k: num) → color` | the same per channel, alpha included |
| `mod(a: T, b: T) → T` | `a - b * floor(a / b)`; the sign follows `b`; `b = 0` gives NaN |
| `snap(x: T, step: num) → T` | `floor(x / step) * step`; `step = 0` gives NaN or a signed ∞ |
| `sqrt(x: num) → num` | IEEE square root, correctly rounded; negative `x` gives NaN |
| `sin(x: num) → num` | section 8.2 |
| `cos(x: num) → num` | section 8.2 |
| `len(v: vec2) → num` | `sqrt(v.x * v.x + v.y * v.y)`, in that order |
| `vec2(x: num, y: num) → vec2` | a vector |
| `hsl(h: num, s: num, l: num) → color` | section 8.3 |
| `hash(a: num) → num`, `hash(a, b)`, `hash(a, b, c)` | section 8.4; missing arguments are 0 |
| `rand(k: num) → num` | stages only; section 8.4 |
| `cell(k: num) → vec2` | section 8.5 |
| `sample(p: vec2) → color` | stages only; section 8.6 |
| `smooth(p: vec2) → color` | stages only; section 8.7 |

All builtins are total: every input, NaN and ±∞ included, gives a result.

### 8.1 Blocks

The host splits the region, `W × H` device pixels with `W = size.x` and `H = size.y`, into a grid of `B × B` blocks starting at its top-left corner: `cols = ceil(W / B)`, `rows = ceil(H / B)`. Pixels of the last column or row of blocks that fall outside the region are transparent. A block at column `c` and row `r` has `home = vec2(c * B, r * B)` and `index = r * cols + c`.

Only blocks with at least one pixel of nonzero alpha exist (a program that draws a picture has every block, section 7.2.1); the stage runs once for each of them, in increasing `index`.

`src` describes the block's source pixels, each with straight (not premultiplied) channels `rᵢ gᵢ bᵢ aᵢ` in 0…1. With `A = Σ aᵢ` summed in row-major order in binary32, `src.a = A / (B * B)` and `src.r = (Σ aᵢ rᵢ) / A`, likewise for `g` and `b`.

`char` is the index of the character whose cell (section 8.5) contains the block's centre `home + B / 2`. If none does, it is the character whose cell spans the centre's `y` and whose cell centre is nearest in `x`, the lower index winning ties. If there is still none, or the source is not text, it is -1.

### 8.2 sin and cos

Both are computed in binary64 from `x' = x` converted exactly to binary64, and the result is rounded to binary32. If `x` is NaN or ±∞ the result is NaN. Because the reduction subtracts, `sin(-0)` is `+0`.

```
q  = roundTiesToEven(x' * 6.36619772367581382433e-01)
r  = (x' - q * 1.57079632673412561417e+00) - q * 6.07710050650619224932e-11
z  = r * r
ps = S1 + z * (S2 + z * (S3 + z * (S4 + z * (S5 + z * S6))))
pc = C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6))))
s  = r + (r * z) * ps
c  = (1.0 - 0.5 * z) + (z * z) * pc
```

Each line is evaluated innermost parentheses first, left to right. The constants are binary64:

```
S1 = -1.66666666666666324348e-01   C1 =  4.16666666666666019037e-02
S2 =  8.33333333332248946124e-03   C2 = -1.38888888888741095749e-03
S3 = -1.98412698298579493134e-04   C3 =  2.48015872894767294178e-05
S4 =  2.75573137070700676789e-06   C4 = -2.75573143513906633035e-07
S5 = -2.50507602534068634195e-08   C5 =  2.08757232129817482790e-09
S6 =  1.58969099521155010221e-10   C6 = -1.13596475577881948265e-11
```

`s` and `c` are then clamped to −1 … 1. With `m = q mod 4` (taken as a non-negative remainder, computed exactly on the binary64 integer `q`), `sin` returns `s, c, -s, -c` and `cos` returns `c, -s, -c, s` for `m = 0, 1, 2, 3`. The result is within one binary32 unit of the true value for `|x| < 2^20`; beyond that it is still fully determined but loses accuracy.

### 8.3 hsl

The CSS colour conversion, in binary32. `h` is in degrees, `s` and `l` in 0…1:

```
h' = mod(h, 360)
s' = clamp(s, 0, 1)
l' = clamp(l, 0, 1)
a  = s' * min(l', 1 - l')
f(m) = l' - a * max(-1, min(min(k - 3, 9 - k), 1))   where k = mod(m + h' / 30, 12)
hsl(h, s, l) = color with r = f(0), g = f(8), b = f(4), a = 1
```

### 8.4 hash and rand

`hash` maps up to three numbers to a num in 0 ≤ x < 1. Each argument becomes a 32-bit word `w(x)`: 0 if `x` is NaN or ±∞, otherwise `trunc(x)` modulo 2³² (two's complement). With wrapping 32-bit unsigned multiplication `⊗`, exclusive or `⊕` and logical right shift `≫`:

```
h = (w(a) ⊗ 374761393) ⊕ (w(b) ⊗ 668265263) ⊕ (w(c) ⊗ 1274126177)
h = (h ⊕ (h ≫ 13)) ⊗ 1103515245
h = h ⊕ (h ≫ 16)
hash(a, b, c) = (h ≫ 8) / 16777216
```

The final division is exact. `rand(k)` is a stable random number for the current block or particle: in `blocks` it is `hash(col, row, k)` with the block's column and row, in `emit` it is `hash(i, k)`.

### 8.5 cell

The host gives the program one cell rectangle `(x, y, w, h)` per character of the source, in region coordinates. With `j = trunc(k)` clamped to `0 … n` (NaN gives 0):

- `j < n`: the centre of cell `j`, `vec2(x + w / 2, y + h / 2)`.
- `j = n > 0`: the centre of the slot just after the last character, `vec2(x + w + w / 2, y + h / 2)` from the last cell.
- `n = 0`: `size / 2`.

### 8.6 sample

`sample(p)` reads the source picture, the same pixels `src` summarises (section 8.1), at a point in region coordinates. It is a gather: a block can show any part of the source, not only its own.

- If `p.x` or `p.y` is NaN or ±∞, the result is `#00000000`.
- Otherwise `x = floor(p.x)` and `y = floor(p.y)` name the pixel the point falls in. If `x < 0`, `y < 0`, `x >= size.x` or `y >= size.y`, the result is `#00000000`.
- Otherwise the result is that source pixel's straight colour: each channel is the binary32 result of `v / 255` for its 8-bit value `v`. A pixel whose alpha is 0, or one the host did not keep (section 9), is `#00000000`.

There is no filtering and no interpolation: the result depends only on the pixel the point falls in, so it is as deterministic as the source picture. `sample` reads the source as it was before any output of this frame was drawn.

### 8.7 smooth

`smooth(p)` reads the same source picture as `sample`, mixing the four pixels nearest `p` so that a picture drawn through it at a fraction of a pixel keeps even strokes. With every step a binary32 operation in this order:

1. If `p.x` or `p.y` is NaN or ±∞, the result is `#00000000`.
2. `q = p - vec2(0.5, 0.5)`, `x0 = floor(q.x)`, `y0 = floor(q.y)`, `fx = q.x - x0`, `fy = q.y - y0`.
3. For each of the pixels at `(x0, y0)`, `(x0 + 1, y0)`, `(x0, y0 + 1)` and `(x0 + 1, y0 + 1)`, read `c = sample(vec2(x, y))` and premultiply it into the four numbers `m = (c.r * c.a, c.g * c.a, c.b * c.a, c.a)`. Pixels `sample` reads as transparent contribute zeros.
4. Per channel, `top = m00 + (m10 - m00) * fx`, `bottom = m01 + (m11 - m01) * fx`, `v = top + (bottom - top) * fy`.
5. If `v.a <= 0` the result is `#00000000`; otherwise it is `min(v.r / v.a, 1)`, `min(v.g / v.a, 1)`, `min(v.b / v.a, 1)`, `min(v.a, 1)`.

A point at a pixel's centre, `floor(p) + vec2(0.5, 0.5)`, gives that pixel exactly; a point on the region's edge fades into the transparent pixels outside it.

## 9. Running a program

Compiling turns source into a program or one compile error. A compiled program is run by a host:

1. The host starts the program with a source region and a value for each param it overrides. Overriding a param that does not exist, or with a value of a different type, is a host error, not a compile error. The host supplies the source picture once per frame; it may keep only part of a very large source, and the pixels it did not keep read as transparent, for `src` and for `sample` alike.
2. Each frame the host supplies `t`, `origin` and `view`. The program evaluates its top-level items in textual order (settings, lets, sprite palettes), then runs `blocks` for every block and `emit` for every `i` from 0 to count − 1. Stage runs are independent of each other.
3. If the program has a `dur` and `t >= dur`, or `dur` is NaN or ≤ 0, the program has ended: the host draws the source unchanged, runs nothing and reports the end once.

`block` and `dur` do not depend on `t`, `origin` or `view`, so they keep their values for as long as the source and params stay the same.

A program is animated when it reads `t` anywhere (including through lets and sprite palettes) or has a `dur`. A program that is not animated gives the same output for the same source, params, `origin` and `view`, so a host only needs to run it again when one of those changes.

### 9.1 Drawing

While a program with a `blocks` stage runs, the source itself is not drawn; only the stage outputs are. Without a `blocks` stage the source is drawn unchanged and the emit particles are drawn over it.

Outputs are drawn in order: blocks by increasing `index`, then particles by increasing `i`, each over everything before it. An output whose `pos` has a NaN or ±∞ component, or whose `alpha` is NaN or ≤ 0, draws nothing. A drawn position is `floor(pos)` per component. Clamping below means `clamp(v, 0, 1)` with NaN giving 0.

A block draws its `B × B` pixels at `floor(pos)`. For a source pixel with straight colour `p` and alpha `pa`, the base colour is `p` if `pa > 0`, else `src`. The drawn colour is `mix(base, tint, clamped tint.a)` for `r`, `g`, `b`, and the drawn coverage is `mix(pa, 1, clamped solid) × clamped alpha`.

A particle whose `shape` names a sprite (`trunc(shape)` from 1 to the sprite count) draws frame `trunc(frame)` modulo the frame count (non-negative remainder, NaN gives 0). Each non-transparent pixel at column `x`, row `y` is a square of side `S = floor(side + 0.5)` at `floor(pos) + vec2(x * S, y * S)`, coloured `mix(palette colour, tint, clamped tint.a)` with coverage `clamped palette alpha × clamped alpha`. Any other particle is one `S × S` square at `floor(pos)` coloured `color` with coverage `clamped color.a × clamped alpha`. `S` is capped at 256; `S ≤ 0` draws nothing.

The host converts colours and coverage to 8 bits as `floor(clamped v × 255 + 0.5)`, composites them over the picture, and clips them to its own bounds. Output never changes the layout of the picture around it.

### 9.2 origin and view

The view is the picture the host draws into, with `(0, 0)` at its top-left and one unit per device pixel, the same space a block's `home` and `pos` are measured in. `view` is its width and height. `origin` is the view position of the region's top-left pixel; both its components are whole numbers, so the block at `home` lands on the view pixel `origin + home`, and an output at `pos` is drawn at `origin + floor(pos)`. Two runs that compute a pattern from `home + origin` (or `pos + origin`) therefore draw it in the same place on screen, whichever region each covers.

Both are read once per frame, before the top level runs, and stay constant during that frame. When the region moves (the source scrolls, reflows or is laid out again while the program runs), the next frame reads the new `origin`; `view` changes when the view is resized. Neither restarts the program or changes `t`. `origin` may be negative or lie beyond `view` when the region is partly or wholly outside the view.

In pixel, the view is the app's pane and its coordinates are the ones `useRect` and `CaretInfo` report. Each region's left and top edges are floored and its right and bottom edges ceiled to whole pixels, and `origin` is that floored top-left corner. For a box shader the region is the box's rectangle as laid out (scroll position included). For a span it is the bounding box of the span's cells where they are drawn this frame (its character cells, plus a one-space slot after the last character of each line that ends in a line break inside the span, where the selection highlight reaches), grown by `ceil(font / 4)` on every side when the span reads its ink and not grown when it reads its cells. A span on a `Markdown` range is a span on the text node of its block, so its region follows the same rule; a range across blocks is one run per block, each with its own `origin`.

### 9.3 Sources in pixel

A span shader reads its ink or its cells (`source` `"ink"` or `"cells"`); a box shader reads its box. The widget of an inline mark inside the span is drawn as part of the span's ink. A span's region may be grown by a `margin` of device pixels on every side, rounded up to a whole pixel.

For a source of cells the picture is what is drawn in the span's cells up to and including its glyphs, over a transparent base; every pixel of the region outside the cells (the margin, and the parts of its bounding box that are not cells) is transparent. Every block position of the region is a block, transparent ones included, so a program can gather into the margin. When it draws, each pixel of the span's cells that an output lands on is first set back to the view's clear colour and the output is composited over it; a pixel of the cells nothing lands on keeps what was drawn under the span without its glyphs. Here and below, the cells include the line-break slots (section 9.2), which hold no character. Outside the cells, output is composited over what is already there. With `overflow: "clip"` (the default) output outside the cells is dropped; with `overflow: "visible"` it is clipped only to the view.

To scale a span by `k` about the middle of its region, set `scale = vec2(k, k)` (the picture's default `pivot` is the region's middle) with a margin of at least `(k - 1) / 2` times the region's larger side and `overflow: "visible"`; the same scale done per block with `let s = smooth(c + (home - c) / k)`, `tint = s`, `solid = 1`, `alpha = s.a` gives nearly the same pixels at many times the cost.

### 9.4 Pictures

A picture has one pixel per region pixel. Its pixel at column `x`, row `y` (whole numbers, region coordinates) is mixed from the source around the point `p = pivot + (vec2(x, y) + 0.5 - pivot) / scale`, computed per component in binary32 in that order. With every step exact:

1. If `p.x` or `p.y` is NaN or ±∞, the pixel is transparent. Otherwise per axis `q = p - 0.5`, `i = floor(q)`, and the weight `f = trunc((q - i) * 256)`, a whole number from 0 to 255.
2. Each source pixel reads as `sample` reads it (section 8.6) and is premultiplied to bytes: with 8-bit straight channels `R G B A`, `(R * A + 127) / 255` and likewise for `G` and `B` (integer division), and `A` itself. Pixels `sample` reads as transparent are all zero.
3. Per channel, with `m(x, y)` those bytes: `top = m(i, j) * (256 - fx) + m(i + 1, j) * fx` and `bottom` the same on row `j + 1`, then the picture's byte is `(top * (256 - fy) + bottom * fy + 32768) / 65536` (integer division).

This is the bilinear filter `smooth` uses, with the weights rounded down to 256ths and the arithmetic in integers so that every platform draws the same bytes; the two differ by at most a couple of levels per channel.

The picture is premultiplied colour `c` with alpha `ca`, both bytes. It is drawn over the canvas pixel `d` (premultiplied bytes) as `c + (d * (255 - ca) + 127) / 255` per channel, alpha included (integer division, capped at 255); in the cells of a span reading its cells every picture pixel, transparent ones included, is an output landing there and replaces the pixel as section 9.3 describes. The blocks in the band are drawn from their stage outputs instead (section 9.1), with the picture's pixels, as straight colour, as their source pixels. The emit stage draws over everything.

## 10. Limits

| limit | value | error |
| --- | --- | --- |
| source length | 65 536 bytes | `TooLarge` |
| depth of an expression's syntax tree (each operator, call, field access, `if` and parenthesised group adds a level) | 256 | `TooLarge` |
| params | 32 | `TooLarge` |
| sprites | 16 | `TooLarge` |
| sprite columns, rows, frames | 32, 32, 16 | `BadSprite` |
| emit count | 1 … 1024 | `BadCount` |
| registers (one per number held by a value) | 4096 | `TooLarge` |
| instructions per section (top level, `blocks`, `emit`) | 8192 | `TooLarge` |

With no loops and these limits, every frame finishes in bounded time, and running a program cannot fail.

## 11. Compile errors

Compiling reports the first error found, scanning the source from the start. Every error has a kind, a line, a column and a message. The position is the first character of the token at fault; for operator type errors it is the operator, for call errors the function name, for `DependsOnTime` the setting's name, for `BadSprite` the offending key, row or sprite name.

| kind | cause |
| --- | --- |
| `UnexpectedCharacter` | a character that cannot start a token, or non-ASCII outside a comment |
| `BadNumber` | a number with a trailing `.`, or one too large for binary32 |
| `BadColor` | `#` not followed by exactly 6 or 8 hex digits |
| `UnterminatedString` | a string not closed on its line |
| `BadVersion` | missing `pxs` header, or a version other than `1` |
| `UnexpectedToken` | a token the grammar does not allow at that point |
| `UnknownName` | a name that is not defined at that point |
| `Redefined` | a name defined twice, a setting or stage given twice, or an output assigned twice |
| `NotAllowedHere` | a stage name outside its stage, `rand`, `sample` or `smooth` outside a stage, reading an output, or assigning something that is not an output of this stage |
| `TypeMismatch` | operands, condition, branches, output or setting of the wrong type |
| `BadCall` | an unknown function, or arguments of the wrong number or types |
| `DependsOnTime` | `block` or `dur` depends on `t`, `origin` or `view` |
| `BadSprite` | a malformed sprite (section 7.4) |
| `BadCount` | an emit count that is not a whole number from 1 to 1024 |
| `TooLarge` | a limit in section 10 was exceeded |

## 12. Example

A program that rains the letters of a word into place from above, one character after another, each block landing as a white square that melts into the glyph:

```
pxs 1

param gap = 40

block = max(1, round(font / 7))
dur = n * gap + 400

blocks {
  let start = char * gap + rand(1) * 60
  let k = clamp((t - start) / 300, 0, 1)
  let drop = (1 - k) * (1 - k) * 40
  pos = if k >= 1 { home } else { snap(home - vec2(0, drop * block), block) }
  tint = if k >= 1 { #00000000 } else { #ffffff }
  solid = 1 - k
  alpha = if t < start { 0 } else { 1 }
}
```
