//! 内置函数。

use crate::ast::Pos;
use crate::eval::{Interp, R};
use crate::value::Value;

pub type Builtin = &'static str;

const NAMES: &[&str] = &[
    "abs", "sign", "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "floor", "ceil", "round", "sqrt", "exp",
    "ln", "log", "pow", "min", "max", "norm", "cross", "len", "str", "chr", "ord", "concat", "lookup", "search",
    "rands", "is_undef", "is_bool", "is_num", "is_string", "is_list", "is_function", "version", "version_num",
    "parent_module",
];

pub fn find(name: &str) -> Option<Builtin> {
    NAMES.iter().find(|n| **n == name).copied()
}

/// 第一象限内的正弦：特殊角准确，45° 以上改用余弦算，保证 `sin(60) == cos(30)`。
fn quadrant_sin(x: f64) -> f64 {
    match x {
        30.0 => 0.5,
        45.0 => std::f64::consts::FRAC_1_SQRT_2,
        x if x > 45.0 => (90.0 - x).to_radians().cos(),
        x => x.to_radians().sin(),
    }
}

fn quadrant_cos(x: f64) -> f64 {
    match x {
        60.0 => 0.5,
        45.0 => std::f64::consts::FRAC_1_SQRT_2,
        x if x > 45.0 => (90.0 - x).to_radians().sin(),
        x => x.to_radians().cos(),
    }
}

pub fn sin_deg(degrees: f64) -> f64 {
    let turned = degrees.abs() % 360.0;
    let value = match turned {
        x if x <= 90.0 => quadrant_sin(x),
        x if x <= 180.0 => quadrant_sin(180.0 - x),
        x if x <= 270.0 => -quadrant_sin(x - 180.0),
        x => -quadrant_sin(360.0 - x),
    };
    if degrees < 0.0 { -value } else { value }
}

pub fn cos_deg(degrees: f64) -> f64 {
    match degrees.abs() % 360.0 {
        x if x <= 90.0 => quadrant_cos(x),
        x if x <= 180.0 => -quadrant_cos(180.0 - x),
        x if x <= 270.0 => -quadrant_cos(x - 180.0),
        x => quadrant_cos(360.0 - x),
    }
}

fn tan_deg(degrees: f64) -> f64 {
    // 270° 和 -90° 都是负无穷，按 180° 的周期分不清，单独处理。
    let cycles = (degrees / 180.0).floor();
    let x = degrees - cycles * 180.0;
    let quadrant = |x: f64| match x {
        30.0 => 1.0 / 3f64.sqrt(),
        45.0 => 1.0,
        60.0 => 3f64.sqrt(),
        x => x.to_radians().tan(),
    };
    match x {
        90.0 => if cycles % 2.0 == 0.0 { f64::INFINITY } else { f64::NEG_INFINITY },
        x if x < 90.0 => quadrant(x),
        x => -quadrant(180.0 - x),
    }
}

pub fn call(s: &mut Interp, name: Builtin, args: Vec<Value>, pos: Pos) -> R<Value> {
    let arg = |i: usize| args.get(i).unwrap_or(&Value::Undef);
    let one: Option<fn(f64) -> f64> = match name {
        "abs" => Some(f64::abs),
        "sign" => Some(|x| if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { 0.0 }),
        "sin" => Some(sin_deg),
        "cos" => Some(cos_deg),
        "tan" => Some(tan_deg),
        "asin" => Some(|x| snap_degrees(x.asin().to_degrees())),
        "acos" => Some(|x| snap_degrees(x.acos().to_degrees())),
        "atan" => Some(|x| snap_degrees(x.atan().to_degrees())),
        "floor" => Some(f64::floor),
        "ceil" => Some(f64::ceil),
        "round" => Some(f64::round),
        "sqrt" => Some(f64::sqrt),
        "exp" => Some(f64::exp),
        "ln" => Some(f64::ln),
        _ => None,
    };
    if let Some(function) = one {
        return Ok(match numbers(s, name, &args, 1, pos) {
            Some(n) => function(n[0]).into(),
            None => Value::Undef,
        });
    }
    Ok(match name {
        "atan2" => match numbers(s, name, &args, 2, pos) {
            Some(n) => snap_degrees(n[0].atan2(n[1]).to_degrees()).into(),
            None => Value::Undef,
        },
        "pow" => match numbers(s, name, &args, 2, pos) {
            Some(n) => n[0].powf(n[1]).into(),
            None => Value::Undef,
        },
        "log" if args.len() == 2 => match numbers(s, name, &args, 2, pos) {
            Some(n) => (n[1].ln() / n[0].ln()).into(),
            None => Value::Undef,
        },
        "log" => match numbers(s, name, &args, 1, pos) {
            Some(n) => n[0].log10().into(),
            None => Value::Undef,
        },
        "min" | "max" => extreme(s, name, &args, pos),
        "norm" => match arg(0).list().map(|v| v.iter().map(Value::num).collect::<Option<Vec<_>>>()) {
            Some(Some(v)) if args.len() == 1 => v.iter().map(|x| x * x).sum::<f64>().sqrt().into(),
            None if args.len() == 1 => {
                mismatch(s, name, 0, "vector", arg(0), pos);
                Value::Undef
            }
            _ => {
                s.warn(pos, "Incorrect arguments to norm()");
                Value::Undef
            }
        },
        "cross" => match (arg(0).floats().as_deref(), arg(1).floats().as_deref()) {
            (Some(&[a, b]), Some(&[c, d])) => (a * d - b * c).into(),
            (Some(&[a, b, c]), Some(&[x, y, z])) => Value::numbers(&[b * z - c * y, c * x - a * z, a * y - b * x]),
            _ => {
                let invalid = [arg(0), arg(1)].iter().all(|v| v.list().is_some_and(|v| matches!(v.len(), 2 | 3)));
                let problem = if invalid { "Invalid value in parameter vector" } else { "Invalid vector size of parameter" };
                s.warn(pos, format!("{problem} for cross()"));
                Value::Undef
            }
        },
        "len" => match arg(0) {
            Value::List(v) => (v.len() as f64).into(),
            Value::Str(t) => (t.chars().count() as f64).into(),
            other if args.len() == 1 => {
                mismatch(s, name, 0, "string", other, pos);
                Value::Undef
            }
            _ => {
                let count = args.len();
                s.warn(pos, format!("len() number of parameters does not match: expected 1, found {count}"));
                Value::Undef
            }
        },
        "str" => {
            let mut out = String::new();
            args.iter().for_each(|v| v.plain(&s.names, &mut out));
            out.into()
        }
        "chr" => {
            let mut out = String::new();
            for value in &args {
                for item in s.elements(value, pos) {
                    if let Some(c) = item.num().filter(|n| *n >= 1.0).and_then(|n| char::from_u32(n as u32)) {
                        out.push(c);
                    }
                }
            }
            out.into()
        }
        "ord" => arg(0).text().and_then(|t| t.chars().next()).map_or(Value::Undef, |c| f64::from(c as u32).into()),
        "concat" => {
            let mut out = Vec::new();
            for value in &args {
                match value {
                    Value::List(items) => out.extend(items.iter().cloned()),
                    other => out.push(other.clone()),
                }
            }
            out.into()
        }
        "lookup" => lookup(arg(0), arg(1)),
        "search" => search(s, &args, pos),
        "rands" => rands(s, &args, pos),
        "is_undef" => arg(0).is_undef().into(),
        "is_bool" => matches!(arg(0), Value::Bool(_)).into(),
        "is_num" => arg(0).num().is_some_and(|n| !n.is_nan()).into(),
        "is_string" => matches!(arg(0), Value::Str(_)).into(),
        "is_list" => matches!(arg(0), Value::List(_)).into(),
        "is_function" => matches!(arg(0), Value::Func(_)).into(),
        "version" => Value::numbers(&crate::LANGUAGE_VERSION),
        "version_num" => {
            let [y, m, d] = crate::LANGUAGE_VERSION;
            (y * 10_000.0 + m * 100.0 + d).into()
        }
        "parent_module" => {
            let index = arg(0).num().unwrap_or(1.0).max(0.0) as usize;
            s.parent_module(index).map_or(Value::Undef, Value::Str)
        }
        _ => unreachable!("未登记的内置函数 {name}"),
    })
}

/// 反三角函数的结果非常接近整数度时取整。
fn snap_degrees(degrees: f64) -> f64 {
    let whole = degrees.round();
    if (degrees - whole).abs() < 1e-13 * whole.abs().max(1.0) { whole } else { degrees }
}

fn mismatch(s: &mut Interp, name: &str, at: usize, wanted: &str, value: &Value, pos: Pos) {
    let mut shown = String::new();
    value.show(&s.names, &mut shown);
    let kind = value.type_name();
    s.warn(pos, format!("{name}() parameter could not be converted: argument {at}: expected {wanted}, found {kind} ({shown})"));
}

fn numbers(s: &mut Interp, name: &str, args: &[Value], count: usize, pos: Pos) -> Option<Vec<f64>> {
    if args.len() != count {
        let found = args.len();
        s.warn(pos, format!("{name}() number of parameters does not match: expected {count}, found {found}"));
        return None;
    }
    let mut out = Vec::with_capacity(count);
    for (i, value) in args.iter().enumerate() {
        let Some(n) = value.num() else {
            mismatch(s, name, i, "number", value, pos);
            return None;
        };
        out.push(n);
    }
    Some(out)
}

fn extreme(s: &mut Interp, name: &str, args: &[Value], pos: Pos) -> Value {
    let items = match args {
        [Value::List(items)] if items.is_empty() => {
            s.warn(
                pos,
                format!("{name}() number of parameters does not match: expected at least 1 vector element, found 0"),
            );
            return Value::Undef;
        }
        [Value::List(items)] => items.to_vec(),
        _ => args.to_vec(),
    };
    let Some(numbers) = items.iter().map(Value::num).collect::<Option<Vec<_>>>().filter(|n| !n.is_empty()) else {
        match items.iter().position(|v| v.num().is_none()) {
            Some(at) => mismatch(s, name, at, "number", &items[at], pos),
            None => s.warn(pos, format!("{name}() number of parameters does not match: expected at least 1, found 0")),
        }
        return Value::Undef;
    };
    let pick = if name == "min" { f64::min } else { f64::max };
    numbers.into_iter().reduce(pick).map_or(Value::Undef, Value::Num)
}

fn lookup(key: &Value, table: &Value) -> Value {
    let (Some(key), Some(rows)) = (key.finite(), table.list()) else { return Value::Undef };
    let mut below: Option<(f64, f64)> = None;
    let mut above: Option<(f64, f64)> = None;
    for row in rows {
        let Some((k, v)) = row.floats().filter(|r| r.len() >= 2).map(|r| (r[0], r[1])) else { continue };
        if k <= key && below.is_none_or(|(b, _)| k > b) {
            below = Some((k, v));
        }
        if k >= key && above.is_none_or(|(a, _)| k < a) {
            above = Some((k, v));
        }
    }
    match (below, above) {
        (Some((a, x)), Some((b, y))) if b > a => {
            let t = (key - a) / (b - a);
            (y * t + x * (1.0 - t)).into()
        }
        (Some((_, v)), _) | (None, Some((_, v))) => v.into(),
        (None, None) => Value::Undef,
    }
}

/// `search(要找的, 表, 每个返回几个 = 1, 比较第几列 = 0)`。
fn search(s: &mut Interp, args: &[Value], pos: Pos) -> Value {
    let (Some(needle), Some(table)) = (args.first(), args.get(1)) else {
        s.warn(pos, "search() number of parameters does not match");
        return Value::Undef;
    };
    let limit = args.get(2).and_then(Value::num).map_or(1, |n| n.max(0.0) as usize);
    let column = args.get(3).and_then(Value::num).map_or(0, |n| n.max(0.0) as usize);
    let rows: Vec<Value> = match table {
        Value::Str(t) => t.chars().map(|c| c.to_string().into()).collect(),
        Value::List(items) => items.to_vec(),
        _ => return Value::Undef,
    };
    // 用字符串找时，表里的每一行都得是列表。
    if let (Value::Str(_), Value::List(_)) = (needle, table)
        && let Some(at) = rows.iter().position(|r| r.list().is_none_or(|r| r.len() <= column))
    {
        let mut shown = String::new();
        rows[at].show(&s.names, &mut shown);
        let wanted = column + 1;
        s.warn(pos, format!(
            "Invalid entry in search vector at index {at}, required number of values in the entry: {wanted}. Invalid entry: {shown}"
        ));
        return Vec::new().into();
    }
    let cell = |row: &Value| match row {
        Value::List(items) => items.get(column).cloned(),
        other if column == 0 => Some(other.clone()),
        _ => None,
    };
    let matches = |wanted: &Value| -> Vec<Value> {
        let found = rows.iter().enumerate().filter(|(_, row)| {
            cell(row).is_some_and(|c| c == *wanted) || (column == 0 && matches!(wanted, Value::List(_)) && *row == wanted)
        });
        let found = found.map(|(i, _)| Value::Num(i as f64));
        if limit == 0 { found.collect() } else { found.take(limit).collect() }
    };
    let wanted: Vec<Value> = match needle {
        Value::Num(_) => return matches(needle).into(),
        Value::Str(t) => t.chars().map(|c| c.to_string().into()).collect(),
        Value::List(items) => items.to_vec(),
        _ => return Value::Undef,
    };
    let mut out = Vec::new();
    for item in &wanted {
        let found = matches(item);
        if limit == 1 {
            match found.into_iter().next() {
                Some(index) => out.push(index),
                // 字符串里找不到的字符直接略过，列表里找不到的留一个空列表。
                None if matches!(needle, Value::Str(_)) => {}
                None => out.push(Vec::new().into()),
            }
        } else {
            out.push(found.into());
        }
    }
    out.into()
}

fn rands(s: &mut Interp, args: &[Value], pos: Pos) -> Value {
    let (Some(min), Some(max), Some(count)) = (
        args.first().and_then(Value::finite),
        args.get(1).and_then(Value::finite),
        args.get(2).and_then(Value::finite),
    ) else {
        s.warn(pos, "rands() parameter could not be converted: expected number");
        return Value::Undef;
    };
    let (min, max) = if max < min { (max, min) } else { (min, max) };
    let count = count.clamp(0.0, crate::value::MAX_RANGE) as usize;
    let random = &mut s.geometry.random;
    if let Some(seed) = args.get(3).and_then(Value::num) {
        *random = Twister::new(seed as i64 as u32);
    }
    let items = (0..count).map(|_| {
        // 两个 32 位拼成一个 64 位再归一，和 OpenSCAD 用的随机数库一致。
        let (low, high) = (f64::from(random.next()), f64::from(random.next()));
        (min + (max - min) * ((low + high * 4_294_967_296.0) / 18_446_744_073_709_551_616.0)).into()
    });
    items.collect::<Vec<Value>>().into()
}

/// MT19937。OpenSCAD 的 `rands` 用它，给定种子时结果要一致。
pub struct Twister {
    state: [u32; 624],
    at: usize,
}

impl Twister {
    pub fn new(seed: u32) -> Self {
        let mut state = [seed; 624];
        for i in 1..624 {
            state[i] = 1_812_433_253u32.wrapping_mul(state[i - 1] ^ (state[i - 1] >> 30)).wrapping_add(i as u32);
        }
        Self { state, at: 624 }
    }

    fn next(&mut self) -> u32 {
        if self.at == 624 {
            for i in 0..624 {
                let y = (self.state[i] & 0x8000_0000) | (self.state[(i + 1) % 624] & 0x7fff_ffff);
                let odd = if y & 1 == 1 { 0x9908_b0df } else { 0 };
                self.state[i] = self.state[(i + 397) % 624] ^ (y >> 1) ^ odd;
            }
            self.at = 0;
        }
        let mut y = self.state[self.at];
        self.at += 1;
        y ^= y >> 11;
        y ^= (y << 7) & 0x9d2c_5680;
        y ^= (y << 15) & 0xefc6_0000;
        y ^ (y >> 18)
    }
}

impl Default for Twister {
    fn default() -> Self {
        Self::new(5489)
    }
}
