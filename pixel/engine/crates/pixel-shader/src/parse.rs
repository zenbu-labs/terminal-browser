use crate::Value;
use crate::error::{CompileError, ErrorKind, Pos, Result};
use crate::lex::{KEYWORDS, Tok, Token, describe};

pub const MAX_DEPTH: usize = 256;

#[derive(Clone, Debug, PartialEq)]
pub struct Expr {
    pub kind: ExprKind,
    pub pos: Pos,
    pub depth: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ExprKind {
    Num(f32),
    Color([f32; 4]),
    Name(String),
    Call(String, Vec<Expr>),
    Unary(&'static str, Box<Expr>),
    Binary(&'static str, Box<Expr>, Box<Expr>),
    Field(Box<Expr>, String),
    If(Box<Expr>, Box<Expr>, Box<Expr>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Named {
    pub name: String,
    pub pos: Pos,
    pub expr: Expr,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Stmt {
    Let(Named),
    Assign(Named),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub text: String,
    pub pos: Pos,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    Param { name: String, pos: Pos, default: Value },
    Let(Named),
    Setting(Named),
    Sprite { name: String, pos: Pos, palette: Vec<Named>, frames: Vec<Vec<Row>> },
    Blocks { pos: Pos, body: Vec<Stmt> },
    Emit { pos: Pos, count: f32, count_text: String, count_pos: Pos, body: Vec<Stmt> },
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
    depth: usize,
}

pub fn parse(tokens: Vec<Token>) -> Result<Vec<Item>> {
    let mut p = Parser { tokens, at: 0, depth: 0 };
    p.header()?;
    let mut items = Vec::new();
    while p.peek() != &Tok::End {
        items.push(p.item()?);
    }
    Ok(items)
}

fn is_ident(tok: &Tok, word: &str) -> bool {
    matches!(tok, Tok::Ident(name) if name == word)
}

impl Parser {
    fn peek(&self) -> &Tok {
        &self.tokens[self.at].tok
    }

    fn peek_at(&self, ahead: usize) -> &Tok {
        &self.tokens[(self.at + ahead).min(self.tokens.len() - 1)].tok
    }

    fn pos(&self) -> Pos {
        self.tokens[self.at].pos
    }

    fn next(&mut self) -> Token {
        let token = self.tokens[self.at].clone();
        if self.at + 1 < self.tokens.len() {
            self.at += 1;
        }
        token
    }

    fn unexpected(&self, wanted: &str) -> CompileError {
        // fixme: placeholder copy
        CompileError::new(ErrorKind::UnexpectedToken, self.pos(), format!("expected {wanted}, found {}", describe(self.peek())))
    }

    fn symbol(&mut self, s: &'static str) -> Result<Pos> {
        if self.peek() == &Tok::Sym(s) {
            return Ok(self.next().pos);
        }
        Err(self.unexpected(&format!("'{s}'")))
    }

    fn eat_symbol(&mut self, s: &'static str) -> bool {
        if self.peek() == &Tok::Sym(s) {
            self.next();
            return true;
        }
        false
    }

    fn keyword(&mut self, word: &str) -> Result<Pos> {
        if is_ident(self.peek(), word) {
            return Ok(self.next().pos);
        }
        Err(self.unexpected(&format!("'{word}'")))
    }

    fn name(&mut self) -> Result<(String, Pos)> {
        match self.peek().clone() {
            Tok::Ident(name) if !KEYWORDS.contains(&name.as_str()) => Ok((name, self.next().pos)),
            // fixme: placeholder copy
            _ => Err(self.unexpected("a name")),
        }
    }

    fn header(&mut self) -> Result<()> {
        let pos = self.pos();
        if !is_ident(self.peek(), "pxs") {
            // fixme: placeholder copy
            return Err(CompileError::new(ErrorKind::BadVersion, pos, "a program starts with 'pxs 1'"));
        }
        self.next();
        match self.peek().clone() {
            Tok::Number { text, .. } if text == "1" => {
                self.next();
                Ok(())
            }
            // fixme: placeholder copy
            Tok::Number { text, .. } => Err(CompileError::new(ErrorKind::BadVersion, self.pos(), format!("pxs {text} is not supported, only pxs 1"))),
            // fixme: placeholder copy
            _ => Err(CompileError::new(ErrorKind::BadVersion, self.pos(), "a program starts with 'pxs 1'")),
        }
    }

    fn item(&mut self) -> Result<Item> {
        let pos = self.pos();
        match self.peek().clone() {
            Tok::Ident(word) if word == "param" => {
                self.next();
                let (name, pos) = self.name()?;
                self.symbol("=")?;
                let default = self.literal()?;
                Ok(Item::Param { name, pos, default })
            }
            Tok::Ident(word) if word == "let" => Ok(Item::Let(self.named_after("let")?)),
            Tok::Ident(word) if word == "sprite" => self.sprite(),
            Tok::Ident(word) if word == "blocks" => {
                self.next();
                Ok(Item::Blocks { pos, body: self.body()? })
            }
            Tok::Ident(word) if word == "emit" => {
                self.next();
                let count_pos = self.pos();
                let Tok::Number { value, text } = self.peek().clone() else {
                    // fixme: placeholder copy
                    return Err(self.unexpected("a particle count"));
                };
                self.next();
                Ok(Item::Emit { pos, count: value, count_text: text, count_pos, body: self.body()? })
            }
            Tok::Ident(word) if !KEYWORDS.contains(&word.as_str()) && self.peek_at(1) == &Tok::Sym("=") => {
                if !matches!(word.as_str(), "block" | "dur" | "scale" | "pivot" | "band" | "across") {
                    // fixme: placeholder copy
                    return Err(CompileError::new(ErrorKind::UnexpectedToken, pos, format!("only 'block', 'dur', 'scale', 'pivot', 'band' and 'across' can be set at the top level, not '{word}'; use 'let'")));
                }
                let (name, pos) = self.name()?;
                self.symbol("=")?;
                Ok(Item::Setting(Named { name, pos, expr: self.expr()? }))
            }
            // fixme: placeholder copy
            _ => Err(self.unexpected("'param', 'let', 'block', 'dur', 'sprite', 'blocks' or 'emit'")),
        }
    }

    fn named_after(&mut self, word: &str) -> Result<Named> {
        self.keyword(word)?;
        let (name, pos) = self.name()?;
        self.symbol("=")?;
        Ok(Named { name, pos, expr: self.expr()? })
    }

    fn literal(&mut self) -> Result<Value> {
        let number = |p: &mut Parser| -> Result<f32> {
            let negative = p.eat_symbol("-");
            match p.peek().clone() {
                Tok::Number { value, .. } => {
                    p.next();
                    Ok(if negative { -value } else { value })
                }
                // fixme: placeholder copy
                _ => Err(p.unexpected("a number")),
            }
        };
        match self.peek().clone() {
            Tok::Color(c) => {
                self.next();
                Ok(Value::Color(c))
            }
            Tok::Ident(word) if word == "vec2" => {
                self.next();
                self.symbol("(")?;
                let x = number(self)?;
                self.symbol(",")?;
                let y = number(self)?;
                self.symbol(")")?;
                Ok(Value::Vec2([x, y]))
            }
            Tok::Number { .. } | Tok::Sym("-") => Ok(Value::Num(number(self)?)),
            // fixme: placeholder copy
            _ => Err(self.unexpected("a number, a colour or vec2(…)")),
        }
    }

    fn sprite(&mut self) -> Result<Item> {
        self.keyword("sprite")?;
        let (name, pos) = self.name()?;
        self.symbol("{")?;
        let mut palette = Vec::new();
        while let Tok::Ident(key) = self.peek().clone() {
            let key_pos = self.next().pos;
            self.symbol("=")?;
            palette.push(Named { name: key, pos: key_pos, expr: self.expr()? });
        }
        let mut frames = Vec::new();
        loop {
            let mut rows = Vec::new();
            while let Tok::Str(text) = self.peek().clone() {
                rows.push(Row { text, pos: self.next().pos });
            }
            if rows.is_empty() {
                // fixme: placeholder copy
                return Err(self.unexpected("a row string"));
            }
            frames.push(rows);
            if !self.eat_symbol(",") {
                break;
            }
        }
        self.symbol("}")?;
        Ok(Item::Sprite { name, pos, palette, frames })
    }

    fn body(&mut self) -> Result<Vec<Stmt>> {
        self.symbol("{")?;
        let mut body = Vec::new();
        while !self.eat_symbol("}") {
            if is_ident(self.peek(), "let") {
                body.push(Stmt::Let(self.named_after("let")?));
            } else if matches!(self.peek(), Tok::Ident(_)) && self.peek_at(1) == &Tok::Sym("=") {
                let (name, pos) = self.name()?;
                self.symbol("=")?;
                body.push(Stmt::Assign(Named { name, pos, expr: self.expr()? }));
            } else {
                // fixme: placeholder copy
                return Err(self.unexpected("'let', an output assignment or '}'"));
            }
        }
        Ok(body)
    }

    fn node(&self, kind: ExprKind, pos: Pos) -> Result<Expr> {
        let below = match &kind {
            ExprKind::Num(_) | ExprKind::Color(_) | ExprKind::Name(_) => 0,
            ExprKind::Call(_, args) => args.iter().map(|a| a.depth).max().unwrap_or(0),
            ExprKind::Unary(_, a) | ExprKind::Field(a, _) => a.depth,
            ExprKind::Binary(_, a, b) => a.depth.max(b.depth),
            ExprKind::If(c, a, b) => c.depth.max(a.depth).max(b.depth),
        };
        let depth = below + 1;
        if depth > MAX_DEPTH {
            return Err(self.too_deep(pos));
        }
        Ok(Expr { kind, pos, depth })
    }

    fn too_deep(&self, pos: Pos) -> CompileError {
        // fixme: placeholder copy
        CompileError::new(ErrorKind::TooLarge, pos, format!("expression is nested more than {MAX_DEPTH} levels deep"))
    }

    fn deeper(&mut self) -> Result<()> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(self.too_deep(self.pos()));
        }
        Ok(())
    }

    pub fn expr(&mut self) -> Result<Expr> {
        self.deeper()?;
        let mut left = self.and()?;
        while self.peek() == &Tok::Sym("||") {
            let pos = self.next().pos;
            let right = self.and()?;
            left = self.node(ExprKind::Binary("||", Box::new(left), Box::new(right)), pos)?;
        }
        self.depth -= 1;
        Ok(left)
    }

    fn and(&mut self) -> Result<Expr> {
        let mut left = self.compare()?;
        while self.peek() == &Tok::Sym("&&") {
            let pos = self.next().pos;
            let right = self.compare()?;
            left = self.node(ExprKind::Binary("&&", Box::new(left), Box::new(right)), pos)?;
        }
        Ok(left)
    }

    fn compare(&mut self) -> Result<Expr> {
        let left = self.sum()?;
        let op = match self.peek() {
            Tok::Sym(s @ ("<" | "<=" | ">" | ">=" | "==" | "!=")) => *s,
            _ => return Ok(left),
        };
        let pos = self.next().pos;
        let right = self.sum()?;
        if let Tok::Sym("<" | "<=" | ">" | ">=" | "==" | "!=") = self.peek() {
            // fixme: placeholder copy
            return Err(CompileError::new(ErrorKind::UnexpectedToken, self.pos(), "comparisons do not chain; use && to combine them"));
        }
        self.node(ExprKind::Binary(op, Box::new(left), Box::new(right)), pos)
    }

    fn sum(&mut self) -> Result<Expr> {
        let mut left = self.product()?;
        while let Tok::Sym(op @ ("+" | "-")) = self.peek() {
            let op = *op;
            let pos = self.next().pos;
            let right = self.product()?;
            left = self.node(ExprKind::Binary(op, Box::new(left), Box::new(right)), pos)?;
        }
        Ok(left)
    }

    fn product(&mut self) -> Result<Expr> {
        let mut left = self.unary()?;
        while let Tok::Sym(op @ ("*" | "/")) = self.peek() {
            let op = *op;
            let pos = self.next().pos;
            let right = self.unary()?;
            left = self.node(ExprKind::Binary(op, Box::new(left), Box::new(right)), pos)?;
        }
        Ok(left)
    }

    fn unary(&mut self) -> Result<Expr> {
        if let Tok::Sym(op @ ("-" | "!")) = self.peek() {
            let op = *op;
            let pos = self.next().pos;
            self.deeper()?;
            let operand = self.unary()?;
            self.depth -= 1;
            return self.node(ExprKind::Unary(op, Box::new(operand)), pos);
        }
        let mut expr = self.primary()?;
        while self.peek() == &Tok::Sym(".") {
            self.next();
            let (field, pos) = match self.peek().clone() {
                Tok::Ident(field) => (field, self.next().pos),
                // fixme: placeholder copy
                _ => return Err(self.unexpected("a field name")),
            };
            expr = self.node(ExprKind::Field(Box::new(expr), field), pos)?;
        }
        Ok(expr)
    }

    fn primary(&mut self) -> Result<Expr> {
        let pos = self.pos();
        match self.peek().clone() {
            Tok::Number { value, .. } => {
                self.next();
                self.node(ExprKind::Num(value), pos)
            }
            Tok::Color(c) => {
                self.next();
                self.node(ExprKind::Color(c), pos)
            }
            Tok::Sym("(") => {
                self.next();
                let inner = self.expr()?;
                self.symbol(")")?;
                if inner.depth + 1 > MAX_DEPTH {
                    return Err(self.too_deep(pos));
                }
                Ok(Expr { depth: inner.depth + 1, ..inner })
            }
            Tok::Ident(word) if word == "if" => self.if_expr(),
            Tok::Ident(_) => {
                let (name, pos) = self.name()?;
                if !self.eat_symbol("(") {
                    return self.node(ExprKind::Name(name), pos);
                }
                let mut args = Vec::new();
                if !self.eat_symbol(")") {
                    loop {
                        args.push(self.expr()?);
                        if self.eat_symbol(")") {
                            break;
                        }
                        self.symbol(",")?;
                    }
                }
                self.node(ExprKind::Call(name, args), pos)
            }
            // fixme: placeholder copy
            _ => Err(self.unexpected("an expression")),
        }
    }

    fn if_expr(&mut self) -> Result<Expr> {
        let pos = self.keyword("if")?;
        self.deeper()?;
        let cond = self.expr()?;
        self.symbol("{")?;
        let then = self.expr()?;
        self.symbol("}")?;
        self.keyword("else")?;
        let otherwise = if is_ident(self.peek(), "if") {
            self.if_expr()?
        } else {
            self.symbol("{")?;
            let e = self.expr()?;
            self.symbol("}")?;
            e
        };
        self.depth -= 1;
        self.node(ExprKind::If(Box::new(cond), Box::new(then), Box::new(otherwise)), pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lex::lex;

    fn items(source: &str) -> Result<Vec<Item>> {
        parse(lex(source)?)
    }

    fn show(e: &Expr) -> String {
        match &e.kind {
            ExprKind::Num(v) => format!("{v}"),
            ExprKind::Color(_) => "#".into(),
            ExprKind::Name(n) => n.clone(),
            ExprKind::Call(n, args) => format!("{n}({})", args.iter().map(show).collect::<Vec<_>>().join(", ")),
            ExprKind::Unary(op, a) => format!("({op}{})", show(a)),
            ExprKind::Binary(op, a, b) => format!("({} {op} {})", show(a), show(b)),
            ExprKind::Field(a, f) => format!("{}.{f}", show(a)),
            ExprKind::If(c, a, b) => format!("if {} {{ {} }} else {{ {} }}", show(c), show(a), show(b)),
        }
    }

    #[test]
    fn operator_chains_count_towards_depth() {
        let chain = |n: usize| format!("pxs 1 let x = t{}", " + t".repeat(n));
        assert!(items(&chain(MAX_DEPTH - 1)).is_ok());
        assert_eq!(items(&chain(9000)).unwrap_err().kind, ErrorKind::TooLarge);
    }

    fn expr(source: &str) -> String {
        match &items(&format!("pxs 1 let x = {source}")).unwrap()[0] {
            Item::Let(named) => show(&named.expr),
            _ => unreachable!(),
        }
    }

    fn fails(source: &str) -> (ErrorKind, u32, u32) {
        let e = items(source).unwrap_err();
        (e.kind, e.line, e.col)
    }

    #[test]
    fn precedence_and_grouping() {
        assert_eq!(expr("1 + 2 * 3"), "(1 + (2 * 3))");
        assert_eq!(expr("1 - 2 - 3"), "((1 - 2) - 3)");
        assert_eq!(expr("8 / 4 / 2"), "((8 / 4) / 2)");
        assert_eq!(expr("(1 + 2) * 3"), "((1 + 2) * 3)");
        assert_eq!(expr("-a * b"), "((-a) * b)");
        assert_eq!(expr("--a"), "(-(-a))");
        assert_eq!(expr("!a && b || c"), "(((!a) && b) || c)");
        assert_eq!(expr("a || b && c"), "(a || (b && c))");
        assert_eq!(expr("a + 1 < b * 2 && c"), "(((a + 1) < (b * 2)) && c)");
        assert_eq!(expr("-v.x"), "(-v.x)");
        assert_eq!(expr("cell(0).x + f(1, 2).y"), "(cell(0).x + f(1, 2).y)");
        assert_eq!(expr("g()"), "g()");
    }

    #[test]
    fn if_chains() {
        assert_eq!(expr("if a { 1 } else if b { 2 } else { 3 }"), "if a { 1 } else { if b { 2 } else { 3 } }");
        assert_eq!(expr("if a { 1 } else { 2 } / 4"), "(if a { 1 } else { 2 } / 4)");
        assert_eq!(fails("pxs 1 let x = if a { 1 }"), (ErrorKind::UnexpectedToken, 1, 25));
        assert_eq!(fails("pxs 1 let x = if a { 1 } else 2"), (ErrorKind::UnexpectedToken, 1, 31));
    }

    #[test]
    fn comparisons_do_not_chain() {
        assert_eq!(fails("pxs 1 let x = 1 < 2 < 3"), (ErrorKind::UnexpectedToken, 1, 21));
        assert_eq!(fails("pxs 1 let x = 1 == 2 != 3"), (ErrorKind::UnexpectedToken, 1, 22));
    }

    #[test]
    fn statements_need_no_separators() {
        let parsed = items("pxs 1 let a = 1 let b = a - 1 blocks { let c = b pos = home alpha = c - 1 }").unwrap();
        assert_eq!(parsed.len(), 3);
        let Item::Blocks { body, .. } = &parsed[2] else { panic!() };
        assert_eq!(body.len(), 3);
        assert!(matches!(&body[1], Stmt::Assign(n) if n.name == "pos"));
        let Stmt::Assign(alpha) = &body[2] else { panic!() };
        assert_eq!(show(&alpha.expr), "(c - 1)");
    }

    #[test]
    fn header() {
        assert_eq!(fails(""), (ErrorKind::BadVersion, 1, 1));
        assert_eq!(fails("let x = 1"), (ErrorKind::BadVersion, 1, 1));
        assert_eq!(fails("pxs"), (ErrorKind::BadVersion, 1, 4));
        assert_eq!(fails("pxs 1.0"), (ErrorKind::BadVersion, 1, 5));
        assert_eq!(fails("pxs 2"), (ErrorKind::BadVersion, 1, 5));
        assert_eq!(items("pxs 1").unwrap(), vec![]);
    }

    #[test]
    fn params() {
        let parsed = items("pxs 1 param a = -2.5 param b = #ff0000 param c = vec2(1, -2)").unwrap();
        let defaults: Vec<Value> = parsed.iter().map(|i| match i {
            Item::Param { default, .. } => *default,
            _ => unreachable!(),
        }).collect();
        assert_eq!(defaults, vec![Value::Num(-2.5), Value::Color([1.0, 0.0, 0.0, 1.0]), Value::Vec2([1.0, -2.0])]);
        assert_eq!(fails("pxs 1 param a = 1 + 2"), (ErrorKind::UnexpectedToken, 1, 19));
        assert_eq!(fails("pxs 1 param a = b"), (ErrorKind::UnexpectedToken, 1, 17));
    }

    #[test]
    fn sprites() {
        let parsed = items("pxs 1 sprite s { a = #ff0000 b = #00ff00 \"ab\" \".a\", \"ba\" \"..\" }").unwrap();
        let Item::Sprite { name, palette, frames, .. } = &parsed[0] else { panic!() };
        assert_eq!(name, "s");
        assert_eq!(palette.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), vec!["a", "b"]);
        assert_eq!(frames.iter().map(|f| f.iter().map(|r| r.text.as_str()).collect::<Vec<_>>()).collect::<Vec<_>>(), vec![vec!["ab", ".a"], vec!["ba", ".."]]);
        assert_eq!(fails("pxs 1 sprite s { a = #ff0000 }"), (ErrorKind::UnexpectedToken, 1, 30));
        assert_eq!(fails("pxs 1 sprite s { \"a\", }"), (ErrorKind::UnexpectedToken, 1, 23));
    }

    #[test]
    fn top_level_items() {
        assert_eq!(fails("pxs 1 x = 1"), (ErrorKind::UnexpectedToken, 1, 7));
        assert_eq!(fails("pxs 1 1"), (ErrorKind::UnexpectedToken, 1, 7));
        assert_eq!(fails("pxs 1 let if = 1"), (ErrorKind::UnexpectedToken, 1, 11));
        assert_eq!(fails("pxs 1 emit { }"), (ErrorKind::UnexpectedToken, 1, 12));
        assert_eq!(fails("pxs 1 blocks { 1 }"), (ErrorKind::UnexpectedToken, 1, 16));
        assert_eq!(fails("pxs 1 blocks { pos = home"), (ErrorKind::UnexpectedToken, 1, 26));
        assert!(matches!(&items("pxs 1 block = 2 dur = 3").unwrap()[..], [Item::Setting(_), Item::Setting(_)]));
    }

    #[test]
    fn nesting_limit() {
        let deep = |n: usize| format!("pxs 1 let x = {}1{}", "(".repeat(n), ")".repeat(n));
        assert!(items(&deep(MAX_DEPTH - 1)).is_ok());
        assert_eq!(items(&deep(MAX_DEPTH + 1)).unwrap_err().kind, ErrorKind::TooLarge);
        assert_eq!(items(&format!("pxs 1 let x = {}1", "-".repeat(MAX_DEPTH + 1))).unwrap_err().kind, ErrorKind::TooLarge);
    }
}
