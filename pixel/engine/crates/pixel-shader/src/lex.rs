use crate::error::{CompileError, ErrorKind, Pos, Result};

pub const MAX_SOURCE: usize = 65_536;

pub const KEYWORDS: [&str; 8] = ["pxs", "param", "let", "if", "else", "sprite", "blocks", "emit"];

#[derive(Clone, Debug, PartialEq)]
pub enum Tok {
    Ident(String),
    Number { value: f32, text: String },
    Color([f32; 4]),
    Str(String),
    Sym(&'static str),
    End,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Token {
    pub tok: Tok,
    pub pos: Pos,
}

const SYMBOLS: [&str; 20] = [
    "<=", ">=", "==", "!=", "&&", "||", "(", ")", "{", "}", ",", ".", "=", "+", "-", "*", "/", "<", ">", "!",
];

pub fn lex(source: &str) -> Result<Vec<Token>> {
    if source.len() > MAX_SOURCE {
        // fixme: placeholder copy
        return Err(CompileError::new(ErrorKind::TooLarge, Pos { line: 1, col: 1 }, format!("program is longer than {MAX_SOURCE} bytes")));
    }
    let chars: Vec<char> = source.chars().collect();
    let mut tokens = Vec::new();
    let mut at = 0;
    let mut pos = Pos { line: 1, col: 1 };
    let advance = |at: &mut usize, pos: &mut Pos, chars: &[char]| {
        if chars[*at] == '\n' {
            pos.line += 1;
            pos.col = 1;
        } else {
            pos.col += 1;
        }
        *at += 1;
    };
    while at < chars.len() {
        let c = chars[at];
        let start = pos;
        if matches!(c, ' ' | '\t' | '\r' | '\n') {
            advance(&mut at, &mut pos, &chars);
            continue;
        }
        if c == '/' && chars.get(at + 1) == Some(&'/') {
            while at < chars.len() && chars[at] != '\n' {
                advance(&mut at, &mut pos, &chars);
            }
            continue;
        }
        if c.is_ascii_alphabetic() || c == '_' {
            let mut text = String::new();
            while at < chars.len() && (chars[at].is_ascii_alphanumeric() || chars[at] == '_') {
                text.push(chars[at]);
                advance(&mut at, &mut pos, &chars);
            }
            tokens.push(Token { tok: Tok::Ident(text), pos: start });
            continue;
        }
        if c.is_ascii_digit() {
            let mut text = String::new();
            while at < chars.len() && chars[at].is_ascii_digit() {
                text.push(chars[at]);
                advance(&mut at, &mut pos, &chars);
            }
            if at < chars.len() && chars[at] == '.' {
                if !chars.get(at + 1).is_some_and(char::is_ascii_digit) {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::BadNumber, start, format!("number '{text}.' needs digits after the '.'")));
                }
                text.push('.');
                advance(&mut at, &mut pos, &chars);
                while at < chars.len() && chars[at].is_ascii_digit() {
                    text.push(chars[at]);
                    advance(&mut at, &mut pos, &chars);
                }
            }
            let value: f32 = text.parse().unwrap_or(f32::INFINITY);
            if value.is_infinite() {
                // fixme: placeholder copy
                return Err(CompileError::new(ErrorKind::BadNumber, start, format!("number {text} is too large")));
            }
            tokens.push(Token { tok: Tok::Number { value, text }, pos: start });
            continue;
        }
        if c == '#' {
            advance(&mut at, &mut pos, &chars);
            let mut digits = String::new();
            while at < chars.len() && chars[at].is_ascii_hexdigit() {
                digits.push(chars[at]);
                advance(&mut at, &mut pos, &chars);
            }
            let continues = at < chars.len() && (chars[at].is_ascii_alphanumeric() || chars[at] == '_');
            if continues || !(digits.len() == 6 || digits.len() == 8) {
                // fixme: placeholder copy
                return Err(CompileError::new(ErrorKind::BadColor, start, "a colour is # followed by 6 or 8 hex digits"));
            }
            if digits.len() == 6 {
                digits.push_str("ff");
            }
            let byte = |i: usize| u8::from_str_radix(&digits[i * 2..i * 2 + 2], 16).unwrap() as f32 / 255.0;
            tokens.push(Token { tok: Tok::Color([byte(0), byte(1), byte(2), byte(3)]), pos: start });
            continue;
        }
        if c == '"' {
            advance(&mut at, &mut pos, &chars);
            let mut text = String::new();
            loop {
                match chars.get(at) {
                    None | Some('\n') => {
                        // fixme: placeholder copy
                        return Err(CompileError::new(ErrorKind::UnterminatedString, start, "string is not closed on its line"));
                    }
                    Some('"') => {
                        advance(&mut at, &mut pos, &chars);
                        break;
                    }
                    Some(&ch) if !ch.is_ascii() => {
                        // fixme: placeholder copy
                        return Err(CompileError::new(ErrorKind::UnexpectedCharacter, pos, format!("'{ch}' is not ASCII")));
                    }
                    Some(&ch) => {
                        text.push(ch);
                        advance(&mut at, &mut pos, &chars);
                    }
                }
            }
            tokens.push(Token { tok: Tok::Str(text), pos: start });
            continue;
        }
        let symbol = SYMBOLS.iter().find(|s| {
            let mut sc = s.chars();
            let first = sc.next().unwrap();
            first == c && sc.next().is_none_or(|second| chars.get(at + 1) == Some(&second))
        });
        match symbol {
            Some(s) => {
                for _ in 0..s.len() {
                    advance(&mut at, &mut pos, &chars);
                }
                tokens.push(Token { tok: Tok::Sym(s), pos: start });
            }
            // fixme: placeholder copy
            None => return Err(CompileError::new(ErrorKind::UnexpectedCharacter, start, format!("unexpected character '{c}'"))),
        }
    }
    tokens.push(Token { tok: Tok::End, pos });
    Ok(tokens)
}

// fixme: placeholder copy
pub fn describe(tok: &Tok) -> String {
    match tok {
        Tok::Ident(name) => format!("'{name}'"),
        Tok::Number { text, .. } => format!("number {text}"),
        Tok::Color(_) => "a colour".into(),
        Tok::Str(_) => "a string".into(),
        Tok::Sym(s) => format!("'{s}'"),
        Tok::End => "the end of the program".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn toks(source: &str) -> Vec<Tok> {
        lex(source).unwrap().into_iter().map(|t| t.tok).collect()
    }

    fn fails(source: &str) -> (ErrorKind, u32, u32) {
        let e = lex(source).unwrap_err();
        (e.kind, e.line, e.col)
    }

    fn num(text: &str) -> Tok {
        Tok::Number { value: text.parse().unwrap(), text: text.into() }
    }

    #[test]
    fn longest_symbol_wins() {
        assert_eq!(toks("a<=b"), vec![Tok::Ident("a".into()), Tok::Sym("<="), Tok::Ident("b".into()), Tok::End]);
        assert_eq!(toks("!=!"), vec![Tok::Sym("!="), Tok::Sym("!"), Tok::End]);
        assert_eq!(toks("&&||"), vec![Tok::Sym("&&"), Tok::Sym("||"), Tok::End]);
        assert_eq!(toks("= =="), vec![Tok::Sym("="), Tok::Sym("=="), Tok::End]);
    }

    #[test]
    fn numbers() {
        assert_eq!(toks("0 12 3.25"), vec![num("0"), num("12"), num("3.25"), Tok::End]);
        assert_eq!(toks("0.1"), vec![Tok::Number { value: 0.1f32, text: "0.1".into() }, Tok::End]);
        assert_eq!(toks("16777217"), vec![Tok::Number { value: 16777216.0, text: "16777217".into() }, Tok::End]);
        assert_eq!(toks("-1"), vec![Tok::Sym("-"), num("1"), Tok::End]);
        assert_eq!(toks("2x"), vec![num("2"), Tok::Ident("x".into()), Tok::End]);
        assert_eq!(fails("1."), (ErrorKind::BadNumber, 1, 1));
        assert_eq!(fails("x 3.e"), (ErrorKind::BadNumber, 1, 3));
        assert_eq!(fails(&format!("1{}", "0".repeat(39))), (ErrorKind::BadNumber, 1, 1));
    }

    #[test]
    fn colors() {
        assert_eq!(toks("#ff0080"), vec![Tok::Color([1.0, 0.0, 128.0 / 255.0, 1.0]), Tok::End]);
        assert_eq!(toks("#FF008000"), vec![Tok::Color([1.0, 0.0, 128.0 / 255.0, 0.0]), Tok::End]);
        assert_eq!(fails("#fff"), (ErrorKind::BadColor, 1, 1));
        assert_eq!(fails("#fffffff"), (ErrorKind::BadColor, 1, 1));
        assert_eq!(fails("#ffffffg"), (ErrorKind::BadColor, 1, 1));
        assert_eq!(fails("#ffffff_"), (ErrorKind::BadColor, 1, 1));
        assert_eq!(toks("#ffffff)"), vec![Tok::Color([1.0; 4]), Tok::Sym(")"), Tok::End]);
    }

    #[test]
    fn strings() {
        assert_eq!(toks("\"a.b\""), vec![Tok::Str("a.b".into()), Tok::End]);
        assert_eq!(fails("\"ab"), (ErrorKind::UnterminatedString, 1, 1));
        assert_eq!(fails("\"ab\ncd\""), (ErrorKind::UnterminatedString, 1, 1));
        assert_eq!(fails("\"aé\""), (ErrorKind::UnexpectedCharacter, 1, 3));
    }

    #[test]
    fn whitespace_comments_and_positions() {
        let tokens = lex("pxs 1 // é ünïcode ok\n\t let\r\n  x").unwrap();
        let at: Vec<(u32, u32)> = tokens.iter().map(|t| (t.pos.line, t.pos.col)).collect();
        assert_eq!(at, vec![(1, 1), (1, 5), (2, 3), (3, 3), (3, 4)]);
        assert_eq!(fails("a\n  é"), (ErrorKind::UnexpectedCharacter, 2, 3));
        assert_eq!(fails("a @"), (ErrorKind::UnexpectedCharacter, 1, 3));
        assert_eq!(fails("a & b"), (ErrorKind::UnexpectedCharacter, 1, 3));
    }

    #[test]
    fn source_limit() {
        assert!(lex(&" ".repeat(MAX_SOURCE)).is_ok());
        assert_eq!(fails(&" ".repeat(MAX_SOURCE + 1)), (ErrorKind::TooLarge, 1, 1));
    }
}
