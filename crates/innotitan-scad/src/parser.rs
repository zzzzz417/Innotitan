//! 语法分析：手写的递归下降。

use std::rc::Rc;

use crate::ast::*;
use crate::lexer::{Tok, Token, tokenize};

/// 语法错误所在的行。
pub struct SyntaxError(pub u32);

type R<T> = Result<T, SyntaxError>;

/// 解析过程中需要外部配合的事：读 `include` 的文件、报告重复赋值。
pub trait Host {
    fn names(&mut self) -> &mut Names;
    /// 把 `include` 的文件内容并进 `body`。
    fn include(&mut self, path: &str, pos: Pos, body: &mut Body) -> R<()>;
    /// `use` 的文件，返回解析后的路径；找不到时自己报告并返回空。
    fn resolve_use(&mut self, path: &str, pos: Pos) -> Option<String>;
    fn overwritten(&mut self, name: Sym, first: Pos, again: Pos);
}

pub fn parse(source: &str, file: u32, host: &mut dyn Host, body: &mut Body) -> R<()> {
    let tokens = tokenize(source).map_err(SyntaxError)?;
    let mut parser = Parser { tokens, at: 0, file, host };
    while *parser.peek() != Tok::End {
        parser.statement(body, true)?;
    }
    Ok(())
}

pub fn assign(body: &mut Body, name: Sym, value: Expr, host: &mut dyn Host) {
    // 后面的赋值覆盖前面的，但求值顺序仍按第一次出现的位置。
    match body.assigns.iter_mut().find(|a| a.name == name) {
        Some(existing) => {
            // 只有同一个文件里重复才提醒：include 之后覆盖默认值是正常用法。
            if existing.value.pos.file == value.pos.file {
                host.overwritten(name, existing.value.pos, value.pos);
            }
            existing.value = value;
        }
        None => body.assigns.push(Assign { name, value }),
    }
}

struct Parser<'h> {
    tokens: Vec<Token>,
    at: usize,
    file: u32,
    host: &'h mut dyn Host,
}

/// 从低到高的二元运算符优先级。
const LEVELS: &[&[(&str, BinOp)]] = &[
    &[("||", BinOp::Or)],
    &[("&&", BinOp::And)],
    &[("==", BinOp::Eq), ("!=", BinOp::Ne)],
    &[("<", BinOp::Lt), ("<=", BinOp::Le), (">", BinOp::Gt), (">=", BinOp::Ge)],
    &[("|", BinOp::BitOr)],
    &[("&", BinOp::BitAnd)],
    &[("<<", BinOp::Shl), (">>", BinOp::Shr)],
    &[("+", BinOp::Add), ("-", BinOp::Sub)],
    &[("*", BinOp::Mul), ("/", BinOp::Div), ("%", BinOp::Mod)],
];

impl Parser<'_> {
    fn peek(&self) -> &Tok {
        &self.tokens[self.at].tok
    }

    fn peek_at(&self, ahead: usize) -> &Tok {
        &self.tokens[(self.at + ahead).min(self.tokens.len() - 1)].tok
    }

    fn pos(&self) -> Pos {
        Pos { file: self.file, line: self.tokens[self.at].line }
    }

    fn error<T>(&self) -> R<T> {
        Err(SyntaxError(self.tokens[self.at].line))
    }

    fn advance(&mut self) {
        if self.at + 1 < self.tokens.len() {
            self.at += 1;
        }
    }

    fn is(&self, symbol: &str) -> bool {
        matches!(self.peek(), Tok::Sym(s) if *s == symbol)
    }

    fn is_word(&self, word: &str) -> bool {
        matches!(self.peek(), Tok::Ident(s) if &**s == word)
    }

    fn eat(&mut self, symbol: &str) -> bool {
        let found = self.is(symbol);
        if found {
            self.advance();
        }
        found
    }

    fn eat_word(&mut self, word: &str) -> bool {
        let found = self.is_word(word);
        if found {
            self.advance();
        }
        found
    }

    fn expect(&mut self, symbol: &str) -> R<()> {
        if self.eat(symbol) { Ok(()) } else { self.error() }
    }

    fn ident(&mut self) -> R<Rc<str>> {
        let Tok::Ident(name) = self.peek() else { return self.error() };
        let name = name.clone();
        self.advance();
        Ok(name)
    }

    fn symbol(&mut self) -> R<Sym> {
        let name = self.ident()?;
        if is_keyword(&name) {
            self.at -= 1;
            return self.error();
        }
        Ok(self.host.names().intern(&name))
    }

    // ----- 语句 -----

    /// `declare`：能不能定义模块和函数。传给别的模块的子对象里不能。
    fn statement(&mut self, body: &mut Body, declare: bool) -> R<()> {
        let pos = self.pos();
        match self.peek().clone() {
            Tok::Sym(";") => self.advance(),
            // 单独的花括号不新开作用域，里面的赋值和外面的算在一起。
            Tok::Sym("{") => self.scope(body, declare)?,
            Tok::Include(_) | Tok::Use(_) if !declare => return self.error(),
            Tok::Include(path) => {
                self.advance();
                self.host.include(&path, pos, body)?;
            }
            Tok::Use(path) => {
                self.advance();
                if let Some(path) = self.host.resolve_use(&path, pos)
                    && !body.uses.contains(&path)
                {
                    body.uses.push(path);
                }
            }
            Tok::Ident(word) if declare && &*word == "module" => {
                self.advance();
                let name = self.symbol()?;
                let params = self.params()?;
                let mut inner = Body::default();
                self.scope(&mut inner, true)?;
                body.modules.insert(name, Rc::new(ModuleDecl { name, params, body: Rc::new(inner) }));
            }
            Tok::Ident(word) if declare && &*word == "function" => {
                self.advance();
                let name = self.symbol()?;
                let params = self.params()?;
                self.expect("=")?;
                let value = self.expr()?;
                self.expect(";")?;
                body.functions.insert(name, Rc::new(Lambda { name: Some(name), params, body: value }));
            }
            Tok::Ident(_) if *self.peek_at(1) == Tok::Sym("=") => {
                let name = self.symbol()?;
                self.advance();
                let mut value = self.expr()?;
                self.expect(";")?;
                value.pos = Pos { line: value.pos.line, ..pos };
                assign(body, name, value, self.host);
            }
            _ => self.instantiation(body)?,
        }
        Ok(())
    }

    /// 花括号或单个语句，内容放进 `body`。
    fn scope(&mut self, body: &mut Body, declare: bool) -> R<()> {
        if !self.eat("{") {
            return self.statement(body, declare);
        }
        while !self.eat("}") {
            if *self.peek() == Tok::End {
                return self.error();
            }
            self.statement(body, declare)?;
        }
        Ok(())
    }

    fn instantiation(&mut self, body: &mut Body) -> R<()> {
        let mut modifier = Modifier::None;
        let mut skipped = false;
        loop {
            if self.eat("!") {
                modifier = Modifier::Root;
            } else if self.eat("*") || self.eat("%") {
                skipped = true; // `*` 停用，`%` 只在预览里显示
            } else if !self.eat("#") {
                break;
            }
        }
        let pos = self.pos();
        let kind = if self.eat_word("if") {
            self.expect("(")?;
            let condition = self.expr()?;
            self.expect(")")?;
            let then = self.children()?;
            let otherwise = if self.eat_word("else") { Some(self.children()?) } else { None };
            StmtKind::If(condition, then, otherwise)
        } else {
            let name = self.ident()?;
            if is_keyword(&name) && !matches!(&*name, "for" | "let" | "assert" | "echo" | "each") {
                self.at -= 1;
                return self.error();
            }
            let name = self.host.names().intern(&name);
            self.expect("(")?;
            let args = self.args(")")?;
            StmtKind::Call { name, args, children: self.children()? }
        };
        if !skipped {
            body.stmts.push(Stmt { pos, modifier, kind });
        }
        Ok(())
    }

    fn children(&mut self) -> R<Rc<Body>> {
        let mut body = Body::default();
        self.scope(&mut body, false)?;
        Ok(Rc::new(body))
    }

    fn params(&mut self) -> R<Vec<Param>> {
        self.expect("(")?;
        let mut params = Vec::new();
        while !self.eat(")") {
            let name = self.symbol()?;
            let default = if self.eat("=") { Some(self.expr()?) } else { None };
            params.push(Param { name, default });
            if !self.eat(",") && !self.is(")") {
                return self.error();
            }
        }
        Ok(params)
    }

    fn args(&mut self, close: &str) -> R<Vec<Arg>> {
        let mut args = Vec::new();
        while !self.eat(close) {
            args.push(self.arg()?);
            if !self.eat(",") && !self.is(close) {
                return self.error();
            }
        }
        Ok(args)
    }

    fn arg(&mut self) -> R<Arg> {
        let named = matches!(self.peek(), Tok::Ident(_)) && *self.peek_at(1) == Tok::Sym("=");
        let name = if named {
            let name = self.symbol()?;
            self.advance();
            Some(name)
        } else {
            None
        };
        Ok(Arg { name, value: self.expr()? })
    }

    // ----- 表达式 -----

    fn expr(&mut self) -> R<Expr> {
        let pos = self.pos();
        let make = |kind| Ok(Expr { pos, kind });
        let call_follows = *self.peek_at(1) == Tok::Sym("(");
        if let Tok::Ident(word) = self.peek().clone()
            && call_follows
        {
            match &*word {
                "function" => {
                    self.advance();
                    let params = self.params()?;
                    let body = self.expr()?;
                    return make(ExprKind::Lambda(Rc::new(Lambda { name: None, params, body })));
                }
                "let" => {
                    self.at += 2;
                    let args = self.args(")")?;
                    return make(ExprKind::Let(args, Box::new(self.expr()?)));
                }
                "assert" | "echo" => {
                    self.at += 2;
                    let args = self.args(")")?;
                    let ends = matches!(self.peek(), Tok::Sym(";" | "," | ")" | "]" | ":" | "}") | Tok::End);
                    let next = if ends { None } else { Some(Box::new(self.expr()?)) };
                    return make(match &*word {
                        "assert" => ExprKind::Assert(args, next),
                        _ => ExprKind::Echo(args, next),
                    });
                }
                _ => {}
            }
        }
        let condition = self.binary(0)?;
        if !self.eat("?") {
            return Ok(condition);
        }
        let then = self.expr()?;
        self.expect(":")?;
        let otherwise = self.expr()?;
        make(ExprKind::Ternary(Box::new(condition), Box::new(then), Box::new(otherwise)))
    }

    fn binary(&mut self, level: usize) -> R<Expr> {
        let Some(operators) = LEVELS.get(level) else { return self.unary() };
        let mut left = self.binary(level + 1)?;
        loop {
            let Some((_, op)) = operators.iter().find(|(s, _)| self.is(s)) else { return Ok(left) };
            let pos = self.pos();
            self.advance();
            let right = self.binary(level + 1)?;
            left = Expr { pos, kind: ExprKind::Binary(*op, Box::new(left), Box::new(right)) };
        }
    }

    fn unary(&mut self) -> R<Expr> {
        let pos = self.pos();
        let op = match self.peek() {
            Tok::Sym("-") => UnOp::Neg,
            Tok::Sym("+") => UnOp::Plus,
            Tok::Sym("!") => UnOp::Not,
            Tok::Sym("~") => UnOp::BitNot,
            _ => return self.power(),
        };
        self.advance();
        let value = self.unary()?;
        Ok(Expr { pos, kind: ExprKind::Unary(op, Box::new(value)) })
    }

    /// `^` 比负号紧，右结合：`-2^2` 是 -4，`2^-1` 合法。
    fn power(&mut self) -> R<Expr> {
        let base = self.postfix()?;
        let pos = self.pos();
        if !self.eat("^") {
            return Ok(base);
        }
        let exponent = self.unary()?;
        Ok(Expr { pos, kind: ExprKind::Binary(BinOp::Pow, Box::new(base), Box::new(exponent)) })
    }

    fn postfix(&mut self) -> R<Expr> {
        let mut value = self.primary()?;
        loop {
            let pos = self.pos();
            let kind = if self.eat("(") {
                ExprKind::Call(Box::new(value), self.args(")")?)
            } else if self.eat("[") {
                let index = self.expr()?;
                self.expect("]")?;
                ExprKind::Index(Box::new(value), Box::new(index))
            } else if self.eat(".") {
                ExprKind::Member(Box::new(value), self.ident()?)
            } else {
                return Ok(value);
            };
            value = Expr { pos, kind };
        }
    }

    fn primary(&mut self) -> R<Expr> {
        let pos = self.pos();
        let kind = match self.peek().clone() {
            Tok::Num(n) => ExprKind::Num(n),
            Tok::Str(s) => ExprKind::Str(s),
            Tok::Ident(word) => match &*word {
                "true" => ExprKind::Bool(true),
                "false" => ExprKind::Bool(false),
                "undef" => ExprKind::Undef,
                _ if is_keyword(&word) => return self.error(),
                _ => ExprKind::Var(self.host.names().intern(&word)),
            },
            Tok::Sym("(") => {
                self.advance();
                let inner = self.expr()?;
                self.expect(")")?;
                return Ok(inner);
            }
            Tok::Sym("[") => {
                self.advance();
                return self.list(pos);
            }
            _ => return self.error(),
        };
        self.advance();
        Ok(Expr { pos, kind })
    }

    fn list(&mut self, pos: Pos) -> R<Expr> {
        let mut items = Vec::new();
        while !self.eat("]") {
            let item = self.element()?;
            if items.is_empty() && self.eat(":") {
                let second = self.expr()?;
                let kind = if self.eat(":") {
                    ExprKind::Range(Box::new(item), Some(Box::new(second)), Box::new(self.expr()?))
                } else {
                    ExprKind::Range(Box::new(item), None, Box::new(second))
                };
                self.expect("]")?;
                return Ok(Expr { pos, kind });
            }
            items.push(item);
            if !self.eat(",") && !self.is("]") {
                return self.error();
            }
        }
        Ok(Expr { pos, kind: ExprKind::List(items) })
    }

    /// 列表里的一项：普通表达式，或 `for`、`if`、`each`、`let` 生成的若干项。
    fn element(&mut self) -> R<Expr> {
        let pos = self.pos();
        let make = |kind| Ok(Expr { pos, kind });
        let Tok::Ident(word) = self.peek().clone() else {
            // `(for …)`：括号里也可以是生成式。
            if self.is("(")
                && let Tok::Ident(next) = self.peek_at(1)
                && matches!(&**next, "for" | "each" | "if")
            {
                self.advance();
                let inner = self.element()?;
                self.expect(")")?;
                return Ok(inner);
            }
            return self.expr();
        };
        match &*word {
            "each" => {
                self.advance();
                let inner = self.element()?;
                make(ExprKind::Each(Box::new(inner)))
            }
            "let" => {
                self.advance();
                self.expect("(")?;
                let args = self.args(")")?;
                let inner = self.element()?;
                make(ExprKind::Let(args, Box::new(inner)))
            }
            "if" => {
                self.advance();
                self.expect("(")?;
                let condition = self.expr()?;
                self.expect(")")?;
                let then = self.element()?;
                let otherwise = if self.eat_word("else") { Some(Box::new(self.element()?)) } else { None };
                make(ExprKind::If(Box::new(condition), Box::new(then), otherwise))
            }
            "for" => {
                self.advance();
                self.expect("(")?;
                let mut first = Vec::new();
                loop {
                    if self.eat(")") {
                        let inner = self.element()?;
                        return make(ExprKind::For(first, Box::new(inner)));
                    }
                    if self.eat(";") {
                        break;
                    }
                    first.push(self.arg()?);
                    if !self.eat(",") && !self.is(")") && !self.is(";") {
                        return self.error();
                    }
                }
                let condition = self.expr()?;
                self.expect(";")?;
                let next = self.args(")")?;
                let inner = self.element()?;
                make(ExprKind::ForC(first, Box::new(condition), next, Box::new(inner)))
            }
            _ => self.expr(),
        }
    }
}

fn is_keyword(word: &str) -> bool {
    matches!(
        word,
        "module" | "function" | "if" | "else" | "let" | "assert" | "echo" | "for" | "each" | "true" | "false" | "undef"
    )
}
