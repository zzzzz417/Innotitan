//! 语法树。

use std::collections::HashMap;
use std::fmt::{self, Write};
use std::rc::Rc;

use crate::value::format_number;

/// 名字的编号，见 [`Names`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Sym(pub u32);

/// 名字表：每个不同的名字一个编号，比较和查找时不用碰字符串。
#[derive(Default)]
pub struct Names {
    by_name: HashMap<Rc<str>, Sym>,
    names: Vec<Rc<str>>,
}

impl Names {
    pub fn intern(&mut self, name: &str) -> Sym {
        if let Some(sym) = self.by_name.get(name) {
            return *sym;
        }
        let sym = Sym(self.names.len() as u32);
        let name: Rc<str> = name.into();
        self.names.push(name.clone());
        self.by_name.insert(name, sym);
        sym
    }

    pub fn get(&self, sym: Sym) -> &Rc<str> {
        &self.names[sym.0 as usize]
    }

    /// `$` 开头的变量按调用栈查找，其他的按书写位置查找。
    pub fn is_special(&self, sym: Sym) -> bool {
        self.get(sym).starts_with('$')
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Pos {
    pub file: u32,
    pub line: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinOp {
    Or,
    And,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    BitOr,
    BitAnd,
    Shl,
    Shr,
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Pow,
}

impl BinOp {
    pub fn text(self) -> &'static str {
        match self {
            Self::Or => "||",
            Self::And => "&&",
            Self::Eq => "==",
            Self::Ne => "!=",
            Self::Lt => "<",
            Self::Le => "<=",
            Self::Gt => ">",
            Self::Ge => ">=",
            Self::BitOr => "|",
            Self::BitAnd => "&",
            Self::Shl => "<<",
            Self::Shr => ">>",
            Self::Add => "+",
            Self::Sub => "-",
            Self::Mul => "*",
            Self::Div => "/",
            Self::Mod => "%",
            Self::Pow => "^",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnOp {
    Neg,
    Plus,
    Not,
    BitNot,
}

impl UnOp {
    pub fn text(self) -> &'static str {
        match self {
            Self::Neg => "-",
            Self::Plus => "+",
            Self::Not => "!",
            Self::BitNot => "~",
        }
    }
}

#[derive(Debug)]
pub struct Arg {
    pub name: Option<Sym>,
    pub value: Expr,
}

#[derive(Debug)]
pub struct Param {
    pub name: Sym,
    pub default: Option<Expr>,
}

#[derive(Debug)]
pub struct Expr {
    pub pos: Pos,
    pub kind: ExprKind,
}

#[derive(Debug)]
pub enum ExprKind {
    Undef,
    Bool(bool),
    Num(f64),
    Str(Rc<str>),
    Var(Sym),
    Unary(UnOp, Box<Expr>),
    Binary(BinOp, Box<Expr>, Box<Expr>),
    Ternary(Box<Expr>, Box<Expr>, Box<Expr>),
    Index(Box<Expr>, Box<Expr>),
    Member(Box<Expr>, Rc<str>),
    Call(Box<Expr>, Vec<Arg>),
    Range(Box<Expr>, Option<Box<Expr>>, Box<Expr>),
    List(Vec<Expr>),
    Lambda(Rc<Lambda>),
    Let(Vec<Arg>, Box<Expr>),
    Assert(Vec<Arg>, Option<Box<Expr>>),
    Echo(Vec<Arg>, Option<Box<Expr>>),
    // 只出现在列表里
    For(Vec<Arg>, Box<Expr>),
    ForC(Vec<Arg>, Box<Expr>, Vec<Arg>, Box<Expr>),
    If(Box<Expr>, Box<Expr>, Option<Box<Expr>>),
    Each(Box<Expr>),
}

#[derive(Debug)]
pub struct Lambda {
    /// 匿名函数为空。
    pub name: Option<Sym>,
    pub params: Vec<Param>,
    pub body: Expr,
}

#[derive(Debug)]
pub struct ModuleDecl {
    pub name: Sym,
    pub params: Vec<Param>,
    pub body: Rc<Body>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Modifier {
    None,
    /// `!`：只显示这个。
    Root,
}

#[derive(Debug)]
pub struct Stmt {
    pub pos: Pos,
    pub modifier: Modifier,
    pub kind: StmtKind,
}

#[derive(Debug)]
pub enum StmtKind {
    If(Expr, Rc<Body>, Option<Rc<Body>>),
    Call { name: Sym, args: Vec<Arg>, children: Rc<Body> },
}

#[derive(Debug)]
pub struct Assign {
    pub name: Sym,
    pub value: Expr,
}

/// 一个作用域里的内容：文件、模块体或花括号。
#[derive(Debug, Default)]
pub struct Body {
    pub assigns: Vec<Assign>,
    pub functions: HashMap<Sym, Rc<Lambda>>,
    pub modules: HashMap<Sym, Rc<ModuleDecl>>,
    pub stmts: Vec<Stmt>,
    /// `use` 的文件（已解析成项目路径）。
    pub uses: Vec<String>,
}

/// 按 OpenSCAD 的格式写出表达式（`echo` 函数、`assert` 报错时用）。
pub struct Show<'a, T>(pub &'a Names, pub &'a T);

impl fmt::Display for Show<'_, Expr> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let names = self.0;
        fn show<'a>(names: &'a Names, x: &'a Expr) -> Show<'a, Expr> {
            Show(names, x)
        }
        macro_rules! e {
            ($x:expr) => {
                show(names, $x)
            };
        }
        match &self.1.kind {
            ExprKind::Undef => f.write_str("undef"),
            ExprKind::Bool(b) => write!(f, "{b}"),
            ExprKind::Num(n) => f.write_str(&format_number(*n)),
            ExprKind::Str(s) => write!(f, "\"{s}\""),
            ExprKind::Var(s) => f.write_str(names.get(*s)),
            ExprKind::Unary(op, x) => write!(f, "{}{}", op.text(), e!(x)),
            ExprKind::Binary(op, a, b) => write!(f, "({} {} {})", e!(a), op.text(), e!(b)),
            ExprKind::Ternary(c, a, b) => write!(f, "({} ? {} : {})", e!(c), e!(a), e!(b)),
            ExprKind::Index(a, i) => write!(f, "{}[{}]", e!(a), e!(i)),
            ExprKind::Member(a, m) => write!(f, "{}.{m}", e!(a)),
            ExprKind::Call(callee, args) => write!(f, "{}({})", e!(callee), Args(names, args)),
            ExprKind::Range(a, None, b) => write!(f, "[{} : {}]", e!(a), e!(b)),
            ExprKind::Range(a, Some(s), b) => write!(f, "[{} : {} : {}]", e!(a), e!(s), e!(b)),
            ExprKind::List(items) => {
                f.write_char('[')?;
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        f.write_str(", ")?;
                    }
                    write!(f, "{}", e!(item))?;
                }
                f.write_char(']')
            }
            ExprKind::Lambda(l) => write!(f, "{}", Show(names, &**l)),
            ExprKind::Let(args, x) => write!(f, "let({}) {}", Args(names, args), e!(x)),
            ExprKind::Assert(args, x) => {
                write!(f, "assert({})", Args(names, args))?;
                x.as_ref().map_or(Ok(()), |x| write!(f, " {}", e!(x)))
            }
            ExprKind::Echo(args, x) => {
                write!(f, "echo({})", Args(names, args))?;
                x.as_ref().map_or(Ok(()), |x| write!(f, " {}", e!(x)))
            }
            ExprKind::For(args, x) => write!(f, "for({}) ({})", Args(names, args), e!(x)),
            ExprKind::ForC(init, cond, next, x) => {
                write!(f, "for({};{};{}) {}", Args(names, init), e!(cond), Args(names, next), e!(x))
            }
            ExprKind::If(c, a, None) => write!(f, "if({}) ({})", e!(c), e!(a)),
            ExprKind::If(c, a, Some(b)) => write!(f, "if({}) ({}) else ({})", e!(c), e!(a), e!(b)),
            ExprKind::Each(x) => write!(f, "each ({})", e!(x)),
        }
    }
}

struct Args<'a>(&'a Names, &'a [Arg]);

impl fmt::Display for Args<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (i, arg) in self.1.iter().enumerate() {
            if i > 0 {
                f.write_str(", ")?;
            }
            if let Some(name) = arg.name {
                write!(f, "{} = ", self.0.get(name))?;
            }
            write!(f, "{}", Show(self.0, &arg.value))?;
        }
        Ok(())
    }
}

impl fmt::Display for Show<'_, Lambda> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("function(")?;
        for (i, param) in self.1.params.iter().enumerate() {
            if i > 0 {
                f.write_str(", ")?;
            }
            f.write_str(self.0.get(param.name))?;
            if let Some(default) = &param.default {
                write!(f, " = {}", Show(self.0, default))?;
            }
        }
        write!(f, ") {}", Show(self.0, &self.1.body))
    }
}
