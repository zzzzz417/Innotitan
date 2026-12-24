//! 运行时的值和运算。

use std::cmp::Ordering;
use std::rc::Rc;

use crate::ast::{BinOp, Lambda, Names, Show, UnOp};
use crate::eval::Scope;

#[derive(Clone)]
pub enum Value {
    Undef,
    Bool(bool),
    Num(f64),
    Str(Rc<str>),
    List(Rc<Vec<Value>>),
    Range(Rc<Range>),
    Func(Rc<Closure>),
}

#[derive(Clone, Copy)]
pub struct Range {
    pub begin: f64,
    pub step: f64,
    pub end: f64,
}

pub struct Closure {
    pub lambda: Rc<Lambda>,
    pub scope: Rc<Scope>,
}

impl PartialEq for Range {
    /// 含 nan 的范围和自己相等，同 OpenSCAD。
    fn eq(&self, other: &Self) -> bool {
        let same = |a: f64, b: f64| a.partial_cmp(&b).is_none_or(Ordering::is_eq);
        same(self.begin, other.begin) && same(self.step, other.step) && same(self.end, other.end)
    }
}

/// 一个范围最多展开成这么多项，再多当成写错了。
pub const MAX_RANGE: f64 = 10_000_000.0;

impl Range {
    pub fn len(&self) -> f64 {
        let Self { begin, step, end } = *self;
        if begin.is_nan() || step.is_nan() || end.is_nan() {
            return 0.0;
        }
        if step == 0.0 {
            return if begin == end { 1.0 } else { f64::INFINITY };
        }
        if (step > 0.0 && begin > end) || (step < 0.0 && begin < end) {
            return 0.0;
        }
        // 容忍 [0:0.1:1] 这类步长的舍入误差。
        let steps = (end - begin) / step;
        (steps * (1.0 + f64::EPSILON)).floor().max(steps.floor()) + 1.0
    }

    pub fn iter(self) -> impl Iterator<Item = Value> {
        let len = self.len().min(MAX_RANGE) as usize;
        (0..len).map(move |i| Value::Num(self.begin + self.step * i as f64))
    }
}

impl From<f64> for Value {
    fn from(n: f64) -> Self {
        Self::Num(n)
    }
}

impl From<bool> for Value {
    fn from(b: bool) -> Self {
        Self::Bool(b)
    }
}

impl From<&str> for Value {
    fn from(s: &str) -> Self {
        Self::Str(s.into())
    }
}

impl From<String> for Value {
    fn from(s: String) -> Self {
        Self::Str(s.into())
    }
}

impl From<Vec<Value>> for Value {
    fn from(items: Vec<Value>) -> Self {
        Self::List(Rc::new(items))
    }
}

impl Value {
    pub fn numbers(items: &[f64]) -> Self {
        items.iter().map(|n| Self::Num(*n)).collect::<Vec<_>>().into()
    }

    pub fn type_name(&self) -> &'static str {
        match self {
            Self::Undef => "undefined",
            Self::Bool(_) => "bool",
            Self::Num(_) => "number",
            Self::Str(_) => "string",
            Self::List(_) => "vector",
            Self::Range(_) => "range",
            Self::Func(_) => "function",
        }
    }

    pub fn is_undef(&self) -> bool {
        matches!(self, Self::Undef)
    }

    pub fn truthy(&self) -> bool {
        match self {
            Self::Undef => false,
            Self::Bool(b) => *b,
            Self::Num(n) => *n != 0.0,
            Self::Str(s) => !s.is_empty(),
            Self::List(items) => !items.is_empty(),
            Self::Range(_) | Self::Func(_) => true,
        }
    }

    pub fn num(&self) -> Option<f64> {
        if let Self::Num(n) = self { Some(*n) } else { None }
    }

    /// 有限的数。
    pub fn finite(&self) -> Option<f64> {
        self.num().filter(|n| n.is_finite())
    }

    pub fn list(&self) -> Option<&[Value]> {
        if let Self::List(items) = self { Some(items) } else { None }
    }

    pub fn text(&self) -> Option<&str> {
        if let Self::Str(s) = self { Some(s) } else { None }
    }

    /// 全是有限数的列表。
    pub fn floats(&self) -> Option<Vec<f64>> {
        self.list()?.iter().map(Self::finite).collect()
    }

    /// `echo` 里的样子：字符串带引号。
    pub fn show(&self, names: &Names, out: &mut String) {
        match self {
            Self::Undef => out.push_str("undef"),
            Self::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Self::Num(n) => out.push_str(&format_number(*n)),
            Self::Str(s) => {
                out.push('"');
                out.push_str(s);
                out.push('"');
            }
            Self::List(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push_str(", ");
                    }
                    item.show(names, out);
                }
                out.push(']');
            }
            Self::Range(r) => {
                let [a, b, c] = [r.begin, r.step, r.end].map(format_number);
                out.push_str(&format!("[{a} : {b} : {c}]"));
            }
            Self::Func(f) => out.push_str(&Show(names, &*f.lambda).to_string()),
        }
    }

    /// `str()` 里的样子：最外层的字符串不带引号。
    pub fn plain(&self, names: &Names, out: &mut String) {
        match self {
            Self::Str(s) => out.push_str(s),
            other => other.show(names, out),
        }
    }
}

impl PartialEq for Value {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Undef, Self::Undef) => true,
            (Self::Bool(a), Self::Bool(b)) => a == b,
            (Self::Num(a), Self::Num(b)) => a == b,
            (Self::Str(a), Self::Str(b)) => a == b,
            (Self::List(a), Self::List(b)) => Rc::ptr_eq(a, b) || a == b,
            (Self::Range(a), Self::Range(b)) => a == b,
            (Self::Func(a), Self::Func(b)) => Rc::ptr_eq(a, b),
            _ => false,
        }
    }
}

/// 最多 6 位有效数字，太大太小用科学计数法。
pub fn format_number(n: f64) -> String {
    if n.is_nan() {
        return "nan".into();
    }
    if n.is_infinite() {
        return if n > 0.0 { "inf" } else { "-inf" }.into();
    }
    if n == 0.0 {
        return "0".into();
    }
    let scientific = format!("{n:.5e}");
    let (mantissa, exponent) = scientific.split_once('e').expect("科学计数法");
    let exponent: i32 = exponent.parse().expect("指数");
    let trim = |s: &str| if s.contains('.') { s.trim_end_matches('0').trim_end_matches('.').to_string() } else { s.into() };
    if (-5..6).contains(&exponent) {
        trim(&format!("{n:.*}", (5 - exponent).max(0) as usize))
    } else {
        format!("{}e{}{}", trim(mantissa), if exponent > 0 { "+" } else { "" }, exponent)
    }
}

fn compare(a: &Value, b: &Value) -> Option<Option<Ordering>> {
    Some(match (a, b) {
        (Value::Num(a), Value::Num(b)) => a.partial_cmp(b),
        (Value::Str(a), Value::Str(b)) => Some(a.cmp(b)),
        (Value::Bool(a), Value::Bool(b)) => Some(a.cmp(b)),
        (Value::List(a), Value::List(b)) => {
            for (x, y) in a.iter().zip(b.iter()) {
                match compare(x, y)? {
                    Some(Ordering::Equal) => {}
                    other => return Some(other),
                }
            }
            Some(a.len().cmp(&b.len()))
        }
        _ => return None,
    })
}

/// 除 `&&`、`||` 以外的二元运算。类型不对时返回警告的内容。
pub fn binary(op: BinOp, a: &Value, b: &Value) -> Result<Value, String> {
    use Value::{List, Num};
    let undefined = || Err(format!("undefined operation ({} {} {})", a.type_name(), op.text(), b.type_name()));
    let ordering = |test: fn(Ordering) -> bool| match compare(a, b) {
        Some(order) => Ok(Value::Bool(order.is_some_and(test))),
        None => undefined(),
    };
    Ok(match (op, a, b) {
        (BinOp::Eq, ..) => (a == b).into(),
        (BinOp::Ne, ..) => (a != b).into(),
        (BinOp::Lt, ..) => return ordering(Ordering::is_lt),
        (BinOp::Le, ..) => return ordering(Ordering::is_le),
        (BinOp::Gt, ..) => return ordering(Ordering::is_gt),
        (BinOp::Ge, ..) => return ordering(Ordering::is_ge),
        (BinOp::Add, Num(a), Num(b)) => (a + b).into(),
        (BinOp::Sub, Num(a), Num(b)) => (a - b).into(),
        (BinOp::Mul, Num(a), Num(b)) => (a * b).into(),
        (BinOp::Div, Num(a), Num(b)) => (a / b).into(),
        (BinOp::Mod, Num(a), Num(b)) => (a % b).into(),
        (BinOp::Pow, Num(a), Num(b)) => a.powf(*b).into(),
        (BinOp::BitOr, Num(a), Num(b)) => ((*a as i64 | *b as i64) as f64).into(),
        (BinOp::BitAnd, Num(a), Num(b)) => ((*a as i64 & *b as i64) as f64).into(),
        (BinOp::Shl, Num(a), Num(b)) if (0.0..64.0).contains(b) => (((*a as i64) << *b as u32) as f64).into(),
        (BinOp::Shr, Num(a), Num(b)) if (0.0..64.0).contains(b) => (((*a as i64) >> *b as u32) as f64).into(),
        // 逐个元素运算时，算不了的那个是 undef，不影响别的，也不警告。
        (BinOp::Add | BinOp::Sub, List(x), List(y)) => {
            x.iter().zip(y.iter()).map(|(x, y)| binary(op, x, y).unwrap_or(Value::Undef)).collect::<Vec<_>>().into()
        }
        (BinOp::Mul | BinOp::Div, List(items), Num(_)) => {
            items.iter().map(|x| binary(op, x, b).unwrap_or(Value::Undef)).collect::<Vec<_>>().into()
        }
        (BinOp::Mul | BinOp::Div, Num(_), List(items)) => {
            items.iter().map(|x| binary(op, a, x).unwrap_or(Value::Undef)).collect::<Vec<_>>().into()
        }
        (BinOp::Mul, List(x), List(y)) => return product(x, y).or_else(|_| undefined()),
        _ => return undefined(),
    })
}

/// 点积、矩阵乘向量、向量乘矩阵、矩阵相乘。
fn product(x: &[Value], y: &[Value]) -> Result<Value, ()> {
    let (Some(first_x), Some(first_y)) = (x.first(), y.first()) else { return Err(()) };
    let row = |v: &Value| v.list().and_then(|items| items.iter().map(Value::num).collect::<Option<Vec<_>>>());
    let nums = |v: &[Value]| v.iter().map(Value::num).collect::<Option<Vec<_>>>();
    let dot = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f64>();
    match (first_x, first_y) {
        (Value::Num(_), Value::Num(_)) => {
            let (a, b) = (nums(x).ok_or(())?, nums(y).ok_or(())?);
            if a.len() == b.len() { Ok(dot(&a, &b).into()) } else { Err(()) }
        }
        (Value::List(_), Value::Num(_)) => {
            let b = nums(y).ok_or(())?;
            x.iter()
                .map(|r| row(r).filter(|r| r.len() == b.len()).map(|r| Value::Num(dot(&r, &b))).ok_or(()))
                .collect::<Result<Vec<_>, _>>()
                .map(Value::from)
        }
        (_, Value::List(_)) => {
            let matrix = y.iter().map(row).collect::<Option<Vec<_>>>().ok_or(())?;
            let columns = matrix[0].len();
            if matrix.iter().any(|r| r.len() != columns) {
                return Err(());
            }
            let times = |r: &[f64]| -> Result<Value, ()> {
                if r.len() != matrix.len() {
                    return Err(());
                }
                Ok((0..columns)
                    .map(|c| Value::Num(r.iter().zip(&matrix).map(|(a, m)| a * m[c]).sum()))
                    .collect::<Vec<_>>()
                    .into())
            };
            if matches!(first_x, Value::Num(_)) {
                return times(&nums(x).ok_or(())?);
            }
            x.iter().map(|r| times(&row(r).ok_or(())?)).collect::<Result<Vec<_>, _>>().map(Value::from)
        }
        _ => Err(()),
    }
}

pub fn unary(op: UnOp, value: &Value) -> Result<Value, String> {
    Ok(match (op, value) {
        (UnOp::Not, v) => (!v.truthy()).into(),
        (UnOp::Plus, v) => v.clone(),
        (UnOp::Neg, Value::Num(n)) => (-n).into(),
        (UnOp::Neg, Value::List(items)) => {
            items.iter().map(|v| unary(op, v).unwrap_or(Value::Undef)).collect::<Vec<_>>().into()
        }
        (UnOp::BitNot, Value::Num(n)) => (!(*n as i64) as f64).into(),
        _ => return Err(format!("undefined operation ({}{})", op.text(), value.type_name())),
    })
}
