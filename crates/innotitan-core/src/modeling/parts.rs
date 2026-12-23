//! 零件索引、隔离渲染和量测。移植自 `componentWorkbench.ts`（解析部分）、
//! `workbenchEvaluation.ts`、`workbenchSpatial.ts`、`workbenchOccurrenceEdits.ts`、
//! `workbenchSelectionSource.ts` 和 `modeling/{sourceParse,partSelection,partIdentity,partMeasurement}.ts`。
//!
//! 用与 Web 端同一个 tree-sitter-openscad 0.5.1 语法把源码展开成"实例"（模块调用、循环的每次迭代、
//! 布尔运算结果……），每个实例一个 ID。量测某几个实例时，在内存里给其余实例加 `*`（禁用）再渲染，
//! 不改项目文件。表达式求值是有界、无副作用的小解释器，算不出来的就保持未知。
//!
//! 与 Web 端的差别：小数字面量（语法里的 `float`）也参与求值（Web 端只认整数，`translate([2.5,0,0])`
//! 会算不出坐标）；隔离编辑失败时报错，而不是退回渲染整个模型。

use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;
use serde_json::Value as Json;
use tree_sitter::{Node, Parser, Tree};

use super::{Binding, Datum, is_part_id, validate_datum};
use crate::mesh::{self, Bounds};

pub const MAX_INSTANCES: usize = 512;
const MAX_COMPONENTS: usize = 2048;
const MAX_DEPTH: usize = 32;

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

fn parser() -> Parser {
    let mut parser = Parser::new();
    parser.set_language(tree_sitter_openscad::language()).expect("openscad grammar");
    parser
}

pub(crate) fn parse(source: &str) -> Option<Tree> {
    parser().parse(source, None)
}

/// `source[at..]` 是注释、字符串时返回其后的位置，否则返回 `at`。
fn skip_token(source: &[u8], at: usize) -> usize {
    if source[at..].starts_with(b"//") {
        return source[at..].iter().position(|&c| c == b'\n').map_or(source.len(), |p| at + p);
    }
    if source[at..].starts_with(b"/*") {
        return source[at + 2..].windows(2).position(|w| w == b"*/").map_or(source.len(), |p| at + 2 + p + 2);
    }
    if source.get(at) == Some(&b'"') {
        let mut index = at + 1;
        while index < source.len() && source[index] != b'"' {
            index += if source[index] == b'\\' { 2 } else { 1 };
        }
        return (index + 1).min(source.len());
    }
    at
}

fn skip_blank(source: &[u8], at: usize) -> usize {
    let mut index = at;
    loop {
        while index < source.len() && source[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= source.len() {
            return index;
        }
        let next = skip_token(source, index);
        if next == index || source[index] == b'"' {
            return index;
        }
        index = next;
    }
}

fn is_word(c: Option<&u8>) -> bool {
    c.is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'$')
}

/// tree-sitter-openscad 0.5.1 的列表推导里 `let (...)` 后面只接受表达式，合法的
/// `[for (i = r) let (t = f(i)) for (p = s) g(p, t)]` 会解析出错。`let (...) for|if|each` 只能出现在
/// 推导里，那里 `for (...)` 的语法形状相同；把关键字换成 `for` 不改变任何字节位置，只用于结构分析。
pub fn rewrite_comprehension_lets(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut result = bytes.to_vec();
    let mut index = 0;
    while index < bytes.len() {
        let skipped = skip_token(bytes, index);
        if skipped != index {
            index = skipped;
            continue;
        }
        let word_start = index == 0 || !is_word(bytes.get(index - 1));
        if !word_start || !bytes[index..].starts_with(b"let") || is_word(bytes.get(index + 3)) {
            index += 1;
            continue;
        }
        let mut cursor = skip_blank(bytes, index + 3);
        if bytes.get(cursor) != Some(&b'(') {
            index += 3;
            continue;
        }
        let mut depth = 0;
        while cursor < bytes.len() {
            let next = skip_token(bytes, cursor);
            if next != cursor {
                cursor = next;
                continue;
            }
            match bytes[cursor] {
                b'(' => depth += 1,
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                _ => {}
            }
            cursor += 1;
        }
        let after = skip_blank(bytes, cursor + 1);
        let rest = &bytes[after.min(bytes.len())..];
        let keyword = [&b"for"[..], b"if", b"each"]
            .iter()
            .any(|k| rest.starts_with(k) && !is_word(rest.get(k.len())));
        if keyword {
            result[index..index + 3].copy_from_slice(b"for");
        }
        index += 3;
    }
    String::from_utf8(result).unwrap_or_else(|_| source.to_string())
}

/// 解析用于结构分析的源码，绕过推导里 `let` 的语法缺口。返回语法树和它对应的文本。
pub fn parse_model_source(source: &str) -> Option<(Tree, String)> {
    let tree = parse(source)?;
    if !tree.root_node().has_error() {
        return Some((tree, source.to_string()));
    }
    let rewritten = rewrite_comprehension_lets(source);
    if rewritten == source {
        return Some((tree, source.to_string()));
    }
    match parse(&rewritten) {
        Some(retry) if !retry.root_node().has_error() => Some((retry, rewritten)),
        _ => Some((tree, source.to_string())),
    }
}

fn named_children<'t>(node: Node<'t>) -> Vec<Node<'t>> {
    let mut cursor = node.walk();
    node.named_children(&mut cursor).collect()
}

/// 求值用：去掉注释的具名子节点。
fn value_children<'t>(node: Node<'t>) -> Vec<Node<'t>> {
    named_children(node).into_iter().filter(|c| c.kind() != "comment").collect()
}

const PRIMITIVES: &[&str] = &["cube", "sphere", "cylinder", "polyhedron", "surface", "import", "text", "circle", "square", "polygon"];
const WRAPPERS: &[&str] = &["translate", "rotate", "scale", "mirror", "color", "resize", "multmatrix"];
const BOOLEANS: &[&str] = &["union", "difference", "intersection"];
const GENERATORS: &[&str] = &["hull", "minkowski", "linear_extrude", "rotate_extrude", "offset", "projection", "render"];
const STATEMENTS: &[&str] = &[
    "transform_chain",
    "modifier_chain",
    "union_block",
    "for_block",
    "intersection_for_block",
    "if_block",
    "let_block",
    "assign_block",
];

fn label(name: &str) -> Option<&'static str> {
    Some(match name {
        "cube" => "立方体",
        "sphere" => "球体",
        "cylinder" => "圆柱体",
        "union" => "并集",
        "difference" => "差集",
        "intersection" => "交集",
        "group" => "分组",
        "for" => "循环阵列",
        "intersection_for" => "交集阵列",
        "if" => "条件对象",
        "let" | "assign" => "参数对象",
        "hull" => "凸包",
        "minkowski" => "闵可夫斯基",
        "linear_extrude" => "线性拉伸",
        "rotate_extrude" => "旋转拉伸",
        "import" => "导入对象",
        _ => return None,
    })
}

fn statement_children<'t>(node: Node<'t>) -> Vec<Node<'t>> {
    named_children(node).into_iter().filter(|c| STATEMENTS.contains(&c.kind())).collect()
}

// ---------------------------------------------------------------------------
// 求值（同 workbenchEvaluation.ts）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Num(f64),
    Str(String),
    Bool(bool),
    List(Vec<Value>),
}

impl Value {
    /// JS `JSON.stringify`：既用于相等比较，也写进生成的 OpenSCAD 条件。
    fn json(&self) -> String {
        match self {
            Value::Num(n) if n.is_finite() => mesh::js_number(*n),
            Value::Num(_) => "null".into(),
            Value::Str(s) => serde_json::to_string(s).unwrap_or_default(),
            Value::Bool(b) => b.to_string(),
            Value::List(items) => format!("[{}]", items.iter().map(Value::json).collect::<Vec<_>>().join(",")),
        }
    }

    fn truthy(&self) -> bool {
        match self {
            Value::List(items) => !items.is_empty(),
            Value::Num(n) => *n != 0.0 && !n.is_nan(),
            Value::Str(s) => !s.is_empty(),
            Value::Bool(b) => *b,
        }
    }

    fn num(&self) -> Option<f64> {
        match self {
            Value::Num(n) => Some(*n),
            _ => None,
        }
    }
}

/// 变量环境：`None` 表示同名局部变量存在但值未知（遮住外层的值）。
type Env = Rc<HashMap<String, Option<Value>>>;

struct Eval<'s> {
    text: &'s str,
}

impl<'s> Eval<'s> {
    fn text(&self, node: Node) -> &'s str {
        &self.text[node.byte_range()]
    }

    fn evaluate(&self, node: Option<Node>, env: &Env, depth: usize) -> Option<Value> {
        let node = node?;
        if depth > 64 {
            return None;
        }
        let eval = |n: Option<Node>| self.evaluate(n, env, depth + 1);
        let field = |name: &str| node.child_by_field_name(name);
        let text = self.text(node);
        match node.kind() {
            "decimal" | "integer" | "float" => return text.parse::<f64>().ok().filter(|v| v.is_finite()).map(Value::Num),
            "string" => return serde_json::from_str::<String>(text).ok().map(Value::Str),
            _ => {}
        }
        if text == "true" {
            return Some(Value::Bool(true));
        }
        if text == "false" {
            return Some(Value::Bool(false));
        }
        match node.kind() {
            "identifier" | "special_variable" => env.get(text).cloned().flatten(),
            "parenthesized_expression" => eval(value_children(node).first().copied()),
            "list" => {
                let items = value_children(node);
                if items.len() > MAX_INSTANCES {
                    return None;
                }
                items.into_iter().map(|c| eval(Some(c))).collect::<Option<Vec<_>>>().map(Value::List)
            }
            "range" => {
                let start = eval(field("start"))?.num()?;
                let end = eval(field("end"))?.num()?;
                let step = match field("increment") {
                    Some(n) => eval(Some(n))?.num()?,
                    None => 1.0,
                };
                if step == 0.0 {
                    return None;
                }
                let count = (((end - start) / step + 1e-9).floor() + 1.0).max(0.0);
                if count.is_nan() || count > MAX_INSTANCES as f64 {
                    return None;
                }
                Some(Value::List((0..count as usize).map(|i| Value::Num(start + i as f64 * step)).collect()))
            }
            "index_expression" => {
                let Value::List(items) = eval(field("value"))? else { return None };
                let index = eval(field("index"))?.num()?;
                (index >= 0.0 && index.fract() == 0.0).then(|| items.get(index as usize).cloned()).flatten()
            }
            "ternary_expression" => {
                let condition = eval(field("condition"))?;
                eval(field(if condition.truthy() { "consequence" } else { "alternative" }))
            }
            "unary_expression" => {
                let operand = *value_children(node).first()?;
                let value = eval(Some(operand))?;
                let operator = self.text[node.start_byte()..operand.start_byte()].trim();
                match (operator, value) {
                    ("!", value) => Some(Value::Bool(!value.truthy())),
                    ("-", Value::Num(n)) => Some(Value::Num(-n)),
                    (_, Value::Num(n)) => Some(Value::Num(n)),
                    _ => None,
                }
            }
            "binary_expression" => {
                let (left_node, right_node) = (field("left")?, field("right")?);
                let op = self.text[left_node.end_byte()..right_node.start_byte()].trim();
                let left = eval(Some(left_node))?;
                if op == "&&" && !left.truthy() {
                    return Some(Value::Bool(false));
                }
                if op == "||" && left.truthy() {
                    return Some(Value::Bool(true));
                }
                let right = eval(Some(right_node))?;
                match op {
                    "==" => return Some(Value::Bool(left.json() == right.json())),
                    "!=" => return Some(Value::Bool(left.json() != right.json())),
                    "&&" | "||" => return Some(Value::Bool(right.truthy())),
                    _ => {}
                }
                let (l, r) = (left.num()?, right.num()?);
                let arithmetic = match op {
                    "+" => Some(l + r),
                    "-" => Some(l - r),
                    "*" => Some(l * r),
                    "/" => Some(l / r),
                    "%" => Some(l % r),
                    "^" => Some(l.powf(r)),
                    _ => None,
                };
                if let Some(value) = arithmetic {
                    return value.is_finite().then_some(Value::Num(value));
                }
                match op {
                    "<" => Some(Value::Bool(l < r)),
                    "<=" => Some(Value::Bool(l <= r)),
                    ">" => Some(Value::Bool(l > r)),
                    ">=" => Some(Value::Bool(l >= r)),
                    _ => None,
                }
            }
            "function_call" => {
                let name = field("function").map(|n| self.text(n))?;
                let args = field("arguments").map(value_children).unwrap_or_default();
                let values = args.into_iter().map(|a| eval(Some(a))).collect::<Option<Vec<_>>>()?;
                if name == "len" {
                    match values.first() {
                        Some(Value::List(items)) => return Some(Value::Num(items.len() as f64)),
                        Some(Value::Str(s)) => return Some(Value::Num(s.encode_utf16().count() as f64)),
                        _ => {}
                    }
                }
                let numbers = values.iter().map(Value::num).collect::<Option<Vec<_>>>()?;
                let first = numbers.first().copied().unwrap_or(f64::NAN);
                let second = numbers.get(1).copied().unwrap_or(f64::NAN);
                let result = match name {
                    "abs" => first.abs(),
                    "floor" => first.floor(),
                    "ceil" => first.ceil(),
                    "round" => (first + 0.5).floor(),
                    "sqrt" => first.sqrt(),
                    "min" => numbers.iter().copied().fold(f64::INFINITY, f64::min),
                    "max" => numbers.iter().copied().fold(f64::NEG_INFINITY, f64::max),
                    "pow" => first.powf(second),
                    "sin" => first.to_radians().sin(),
                    "cos" => first.to_radians().cos(),
                    _ => return None,
                };
                result.is_finite().then_some(Value::Num(result))
            }
            _ => None,
        }
    }

    /// 块内赋值：同名的外层值先遮住，再多轮求值以支持前向引用。
    fn scope_env(&self, node: Node, inherited: &Env) -> Env {
        let mut env = (**inherited).clone();
        let mut pending: Vec<(String, Option<Node>)> = Vec::new();
        for assignment in value_children(node).into_iter().filter(|c| c.kind() == "assignment") {
            let Some(left) = assignment.child_by_field_name("left") else { continue };
            let name = self.text(left).to_string();
            let right = assignment.child_by_field_name("right");
            match pending.iter_mut().find(|(n, _)| *n == name) {
                Some(slot) => slot.1 = right,
                None => pending.push((name, right)),
            }
        }
        if pending.is_empty() {
            return inherited.clone();
        }
        for (name, _) in &pending {
            env.insert(name.clone(), None);
        }
        let mut env = Rc::new(env);
        for _ in 0..=pending.len() {
            for (name, expression) in &pending {
                if let Some(value) = self.evaluate(*expression, &env, 0) {
                    Rc::make_mut(&mut env).insert(name.clone(), Some(value));
                }
            }
        }
        env
    }

    fn module_env(&self, declaration: Node, call: Node, lexical: &Env, caller: &Env) -> Env {
        let mut env = (**lexical).clone();
        let values = call.child_by_field_name("arguments").map(value_children).unwrap_or_default();
        let positional: Vec<Node> = values.iter().copied().filter(|v| v.kind() != "assignment").collect();
        let parameters = declaration.child_by_field_name("parameters").map(value_children).unwrap_or_default();
        for (position, parameter) in parameters.into_iter().enumerate() {
            let name = if parameter.kind() == "assignment" {
                parameter.child_by_field_name("left").map(|n| self.text(n)).unwrap_or_default()
            } else {
                self.text(parameter)
            };
            let named = values.iter().find(|v| {
                v.kind() == "assignment" && v.child_by_field_name("left").map(|n| self.text(n)) == Some(name)
            });
            let current = Rc::new(env.clone());
            let value = match (named, positional.get(position)) {
                (Some(named), _) => self.evaluate(named.child_by_field_name("right"), caller, 0),
                (None, Some(positional)) => self.evaluate(Some(*positional), caller, 0),
                (None, None) => self.evaluate(parameter.child_by_field_name("right"), &current, 0),
            };
            env.insert(name.to_string(), value);
        }
        // 特殊变量保持动态作用域。
        for (name, value) in caller.iter() {
            if name.starts_with('$') {
                env.insert(name.clone(), value.clone());
            }
        }
        Rc::new(env)
    }

    fn iterations(&self, node: Node, inherited: &Env) -> Option<Vec<(Env, String)>> {
        let args = value_children(node).into_iter().find(|c| c.kind() == "parenthesized_assignments")?;
        let mut iterations = vec![(inherited.clone(), String::new())];
        for assignment in value_children(args) {
            let name = self.text(assignment.child_by_field_name("left")?).to_string();
            let mut next = Vec::new();
            for (env, condition) in &iterations {
                let Value::List(values) = self.evaluate(assignment.child_by_field_name("right"), env, 0)? else {
                    return None;
                };
                if values.len() + next.len() > MAX_INSTANCES {
                    return None;
                }
                for value in values {
                    let clause = format!("{name} == {}", value.json());
                    let mut scope = (**env).clone();
                    scope.insert(name.clone(), Some(value));
                    let condition = if condition.is_empty() { clause } else { format!("{condition} && {clause}") };
                    next.push((Rc::new(scope), condition));
                }
            }
            iterations = next;
        }
        Some(iterations)
    }
}

// ---------------------------------------------------------------------------
// 变换矩阵（同 workbenchSpatial.ts 的 workbenchWrapperMatrix），行主序
// ---------------------------------------------------------------------------

pub type Mat = [[f64; 4]; 4];

const IDENTITY: Mat = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]];

fn mul(a: &Mat, b: &Mat) -> Mat {
    std::array::from_fn(|i| std::array::from_fn(|j| (0..4).map(|k| a[i][k] * b[k][j]).sum()))
}

fn rotation_x(a: f64) -> Mat {
    let (s, c) = a.sin_cos();
    [[1.0, 0.0, 0.0, 0.0], [0.0, c, -s, 0.0], [0.0, s, c, 0.0], [0.0, 0.0, 0.0, 1.0]]
}

fn rotation_y(a: f64) -> Mat {
    let (s, c) = a.sin_cos();
    [[c, 0.0, s, 0.0], [0.0, 1.0, 0.0, 0.0], [-s, 0.0, c, 0.0], [0.0, 0.0, 0.0, 1.0]]
}

fn rotation_z(a: f64) -> Mat {
    let (s, c) = a.sin_cos();
    [[c, -s, 0.0, 0.0], [s, c, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]]
}

fn rotation_axis(axis: [f64; 3], angle: f64) -> Mat {
    let length = (axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]).sqrt();
    let [x, y, z] = if length > 0.0 { axis.map(|v| v / length) } else { axis };
    let (s, c) = angle.sin_cos();
    let t = 1.0 - c;
    [
        [t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0.0],
        [t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0.0],
        [t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]
}

impl Eval<'_> {
    /// 只算已知的仿射包装；算不出时返回 None（下游的世界坐标随之未知）。
    fn wrapper_matrix(&self, node: Node, env: &Env) -> Option<Mat> {
        let call = named_children(node).into_iter().find(|c| c.kind() == "module_call")?;
        let name = call.child_by_field_name("name").map(|n| self.text(n)).unwrap_or_default();
        if name == "color" {
            return Some(IDENTITY);
        }
        let args = call.child_by_field_name("arguments").map(value_children).unwrap_or_default();
        let arg = |key: &str, position: usize| {
            let named = args
                .iter()
                .find(|a| a.kind() == "assignment" && a.child_by_field_name("left").map(|n| self.text(n)) == Some(key));
            let node = match named {
                Some(named) => named.child_by_field_name("right"),
                None => args.iter().filter(|a| a.kind() != "assignment").nth(position).copied(),
            };
            self.evaluate(node, env, 0)
        };
        let vector = |value: &Option<Value>| -> Option<[f64; 3]> {
            match value {
                Some(Value::List(items)) if items.len() == 3 => {
                    let v: Vec<f64> = items.iter().map(|i| i.num().filter(|n| n.is_finite())).collect::<Option<_>>()?;
                    Some([v[0], v[1], v[2]])
                }
                _ => None,
            }
        };
        let value = arg(
            match name {
                "rotate" => "a",
                "multmatrix" => "m",
                _ => "v",
            },
            0,
        );
        if name == "multmatrix"
            && let Some(Value::List(rows)) = &value
            && rows.len() == 4
        {
            let mut matrix = IDENTITY;
            for (i, row) in rows.iter().enumerate() {
                let Value::List(cells) = row else { return None };
                if cells.len() != 4 {
                    return None;
                }
                for (j, cell) in cells.iter().enumerate() {
                    matrix[i][j] = cell.num().filter(|v| v.is_finite())?;
                }
            }
            return Some(matrix);
        }
        let v = vector(&value);
        match name {
            "translate" => v.map(|v| {
                let mut m = IDENTITY;
                (0..3).for_each(|i| m[i][3] = v[i]);
                m
            }),
            "scale" => {
                let s = v.or_else(|| value.as_ref().and_then(Value::num).map(|n| [n, n, n]))?;
                let mut m = IDENTITY;
                (0..3).for_each(|i| m[i][i] = s[i]);
                Some(m)
            }
            "rotate" => {
                if let Some(v) = v {
                    // OpenSCAD 先绕 X、再 Y、再 Z：Rz·Ry·Rx（THREE 的 'ZYX' 欧拉角）。
                    let [x, y, z] = v.map(f64::to_radians);
                    return Some(mul(&mul(&rotation_z(z), &rotation_y(y)), &rotation_x(x)));
                }
                let axis = vector(&arg("v", 1)).unwrap_or([0.0, 0.0, 1.0]);
                value.as_ref().and_then(Value::num).map(|angle| rotation_axis(axis, angle.to_radians()))
            }
            "mirror" => v.map(|v| {
                let length = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
                let n = if length > 0.0 { v.map(|c| c / length) } else { [f64::NAN; 3] };
                let mut m = IDENTITY;
                for i in 0..3 {
                    for j in 0..3 {
                        m[i][j] = if i == j { 1.0 } else { 0.0 } - 2.0 * n[i] * n[j];
                    }
                }
                m
            }),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// 实例索引（同 parseWorkbenchComponents）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub struct SourceRange {
    pub start: usize,
    pub end: usize,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ScopeKind {
    Module,
    Iteration,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EditScope {
    pub kind: ScopeKind,
    pub target: SourceRange,
    pub container: SourceRange,
    pub condition: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ComponentType {
    Primitive,
    Instance,
    Boolean,
    Group,
    Generator,
}

#[derive(Debug, Clone)]
pub struct Component {
    pub id: String,
    pub parent_id: Option<String>,
    pub depth: usize,
    pub name: String,
    pub kind: String,
    pub kind_type: ComponentType,
    pub line: usize,
    pub start: usize,
    pub end: usize,
    pub source: String,
    pub disabled: bool,
    pub edit_scopes: Vec<EditScope>,
    /// 这个实例的放置包装之后的完整坐标系（OpenSCAD 坐标）。
    pub world_matrix: Option<Mat>,
    pub unresolved: Option<String>,
    pub empty: bool,
}

type Modules<'t> = Rc<HashMap<String, (Node<'t>, Env)>>;

static PART_MARKER_COMMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"//\s*@studio\s+\{.*"part_id"\s*:"#).unwrap());
static CHILDREN_CALL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?-u:\b)children\s*\(").unwrap());

struct Indexer<'s, 't> {
    eval: Eval<'s>,
    original: &'s str,
    components: Vec<Component>,
    counters: HashMap<String, usize>,
    _tree: std::marker::PhantomData<&'t ()>,
}

impl<'s, 't> Indexer<'s, 't> {
    fn call_name(&self, node: Node) -> &'s str {
        named_children(node)
            .into_iter()
            .find(|c| c.kind() == "module_call")
            .and_then(|c| c.child_by_field_name("name"))
            .map(|n| self.eval.text(n))
            .unwrap_or_default()
    }

    fn range(&self, node: Node) -> SourceRange {
        SourceRange { start: node.start_byte(), end: node.end_byte(), source: self.original[node.byte_range()].to_string() }
    }

    fn module_scope(&self, node: Node<'t>, inherited: &Modules<'t>, env: &Env) -> Modules<'t> {
        let declarations: Vec<Node<'t>> =
            named_children(node).into_iter().filter(|c| c.kind() == "module_declaration").collect();
        if declarations.is_empty() {
            return inherited.clone();
        }
        let mut modules = (**inherited).clone();
        for declaration in declarations {
            if let Some(name) = declaration.child_by_field_name("name") {
                modules.insert(self.eval.text(name).to_string(), (declaration, env.clone()));
            }
        }
        Rc::new(modules)
    }

    fn conditional_branch(&self, node: Node<'t>, active: bool) -> Option<Node<'t>> {
        let mut cursor = node.walk();
        // 迭代器借着 cursor，要先落到局部变量里再返回。
        #[allow(clippy::let_and_return)]
        let found = node
            .children_by_field_name(if active { "consequence" } else { "alternative" }, &mut cursor)
            .find(|c| c.is_named() && STATEMENTS.contains(&c.kind()));
        found
    }

    fn is_assembly(&self, body: Node<'t>, modules: &Modules<'t>, seen: &HashSet<usize>) -> bool {
        // 显式的部件标记也会展开只有一个子对象的模块。
        if named_children(body).iter().any(|c| c.kind() == "comment" && PART_MARKER_COMMENT.is_match(self.eval.text(*c))) {
            return true;
        }
        if body.kind() == "union_block" {
            let children = statement_children(body);
            return children.len() > 1 || (children.len() == 1 && self.is_assembly(children[0], modules, seen));
        }
        if ["for_block", "if_block", "let_block", "assign_block"].contains(&body.kind()) {
            return true;
        }
        let name = self.call_name(body);
        if WRAPPERS.contains(&name) || body.kind() == "modifier_chain" {
            return statement_children(body).first().is_some_and(|c| self.is_assembly(*c, modules, seen));
        }
        let Some((declaration, _)) = modules.get(name) else { return false };
        if seen.contains(&declaration.start_byte()) {
            return false;
        }
        let Some(nested) = declaration.child_by_field_name("body") else { return false };
        let mut seen = seen.clone();
        seen.insert(declaration.start_byte());
        self.is_assembly(nested, modules, &seen)
    }

    #[allow(clippy::too_many_arguments)]
    fn visit(
        &mut self,
        initial: Node<'t>,
        parent_id: Option<&str>,
        index: usize,
        depth: usize,
        inherited: &Env,
        inherited_modules: &Modules<'t>,
        scopes: &[EditScope],
        stack: &[usize],
        parent_world: Option<Mat>,
    ) {
        let mut outer = initial;
        let mut node = outer;
        let mut env = inherited.clone();
        let mut modules = inherited_modules.clone();
        let mut disabled = false;
        let mut world = parent_world;
        // 变换链属于它放置的对象，不单独成行。
        loop {
            if node.kind() == "modifier_chain" {
                disabled |= named_children(node).iter().any(|c| c.kind() == "modifier" && self.eval.text(*c) == "*");
                let Some(child) = statement_children(node).first().copied() else { return };
                node = child;
            } else if node.kind() == "transform_chain" && WRAPPERS.contains(&self.call_name(node)) {
                let wrapper = self.eval.wrapper_matrix(node, &env);
                world = match (world, wrapper) {
                    (Some(w), Some(m)) => Some(mul(&w, &m)),
                    _ => None,
                };
                let Some(child) = statement_children(node).first().copied() else { return };
                node = child;
            } else if node.kind() == "union_block" && statement_children(node).len() == 1 {
                env = self.eval.scope_env(node, &env);
                modules = self.module_scope(node, &modules, &env);
                if self.eval.text(node).starts_with("{ /* @workbench-instance */") {
                    let mut branch = statement_children(node).first().copied();
                    while let Some(current) = branch.filter(|b| b.kind() == "if_block") {
                        let Some(condition) = self.eval.evaluate(current.child_by_field_name("condition"), &env, 0) else {
                            break;
                        };
                        branch = self.conditional_branch(current, condition.truthy());
                        while let Some(b) = branch.filter(|b| b.kind() == "union_block" && statement_children(*b).len() == 1) {
                            branch = statement_children(b).first().copied();
                        }
                    }
                    let Some(branch) = branch else { return };
                    outer = branch;
                    node = branch;
                    continue;
                }
                node = statement_children(node)[0];
            } else {
                break;
            }
        }
        let name = match node.kind() {
            "transform_chain" => self.call_name(node).to_string(),
            "union_block" => "group".to_string(),
            kind => kind.trim_end_matches("_block").to_string(),
        };
        if name.is_empty() {
            return;
        }
        let kind_type = if node.kind() == "union_block" {
            ComponentType::Group
        } else if BOOLEANS.contains(&name.as_str()) {
            ComponentType::Boolean
        } else if PRIMITIVES.contains(&name.as_str()) {
            ComponentType::Primitive
        } else if GENERATORS.contains(&name.as_str()) || node.kind() != "transform_chain" {
            ComponentType::Generator
        } else {
            ComponentType::Instance
        };
        let kind = if kind_type == ComponentType::Instance { "module".to_string() } else { name.clone() };
        static WORKBENCH_PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^__workbench_[0-9]+_").unwrap());
        let display = WORKBENCH_PREFIX.replace(&name, "").to_string();
        let count = self.counters.entry(display.clone()).or_default();
        *count += 1;
        let id = format!("{}/{index}", parent_id.unwrap_or("object"));
        let component_index = self.components.len();
        self.components.push(Component {
            id: id.clone(),
            parent_id: parent_id.map(str::to_string),
            depth,
            name: format!("{} {count}", label(&display).unwrap_or(&display)),
            kind,
            kind_type,
            line: outer.start_position().row + 1,
            start: outer.start_byte(),
            end: outer.end_byte(),
            source: self.original[outer.byte_range()].to_string(),
            disabled,
            edit_scopes: scopes.to_vec(),
            world_matrix: world,
            unresolved: None,
            empty: false,
        });
        if depth >= MAX_DEPTH || self.components.len() >= MAX_COMPONENTS {
            self.components[component_index].unresolved = Some("层级或实例数量超出展开上限".into());
            return;
        }
        let descend = |this: &mut Self, children: Vec<Node<'t>>, child_env: &Env, child_modules: &Modules<'t>, child_scopes: &[EditScope], child_stack: &[usize]| {
            for (child_index, child) in children.iter().enumerate() {
                if this.components.len() < MAX_COMPONENTS {
                    this.visit(*child, Some(&id), child_index, depth + 1, child_env, child_modules, child_scopes, child_stack, world);
                } else {
                    this.components[component_index].unresolved = Some("实例数量超出展开上限".into());
                }
            }
            this.components[component_index].empty = children.is_empty();
        };
        match node.kind() {
            "if_block" => {
                let Some(condition) = self.eval.evaluate(node.child_by_field_name("condition"), &env, 0) else {
                    self.components[component_index].unresolved = Some("当前条件无法确定，保留整个条件对象".into());
                    return;
                };
                let branch = self.conditional_branch(node, condition.truthy());
                descend(self, branch.into_iter().collect(), &env, &modules, scopes, stack);
            }
            "for_block" => {
                let iterations = self.eval.iterations(node, &env);
                let body = node.child_by_field_name("body");
                let (Some(iterations), Some(body)) = (iterations, body) else {
                    self.components[component_index].unresolved = Some("阵列参数无法确定或超过 512 个实例".into());
                    return;
                };
                self.components[component_index].empty = iterations.is_empty();
                for (iteration_index, (iteration_env, condition)) in iterations.into_iter().enumerate() {
                    if self.components.len() >= MAX_COMPONENTS {
                        self.components[component_index].unresolved = Some("实例数量超出展开上限".into());
                        return;
                    }
                    let mut child_scopes = scopes.to_vec();
                    child_scopes.push(EditScope {
                        kind: ScopeKind::Iteration,
                        target: self.range(body),
                        container: self.range(body),
                        condition: Some(condition),
                    });
                    self.visit(body, Some(&id), iteration_index, depth + 1, &iteration_env, &modules, &child_scopes, stack, world);
                }
            }
            "let_block" | "assign_block" => {
                let assignments = named_children(node).into_iter().find(|c| c.kind() == "parenthesized_assignments");
                let body = node.child_by_field_name("body");
                let child_env = match assignments {
                    Some(assignments) => self.eval.scope_env(assignments, &env),
                    None => env.clone(),
                };
                descend(self, body.into_iter().collect(), &child_env, &modules, scopes, stack);
            }
            _ if kind_type == ComponentType::Instance => {
                let Some((declaration, lexical)) = modules.get(&name).cloned() else { return };
                let Some(body) = declaration.child_by_field_name("body") else { return };
                if !self.is_assembly(body, &modules, &HashSet::new()) {
                    return;
                }
                if stack.contains(&declaration.start_byte()) {
                    self.components[component_index].unresolved = Some("递归组件保留为整体".into());
                    return;
                }
                // children() 和调用方提供的几何需要渲染器的实例映射。
                if !statement_children(node).is_empty() || CHILDREN_CALL.is_match(self.eval.text(body)) {
                    self.components[component_index].unresolved = Some("包含动态子对象，保留为整体".into());
                    return;
                }
                let Some(call) = named_children(node).into_iter().find(|c| c.kind() == "module_call") else { return };
                let parameters = self.eval.module_env(declaration, call, &lexical, &env);
                let child_env = self.eval.scope_env(body, &parameters);
                let child_modules = self.module_scope(body, &modules, &child_env);
                let children = if body.kind() == "union_block" { statement_children(body) } else { vec![body] };
                let mut child_scopes = scopes.to_vec();
                child_scopes.push(EditScope {
                    kind: ScopeKind::Module,
                    target: self.range(node),
                    container: self.range(declaration),
                    condition: None,
                });
                let mut child_stack = stack.to_vec();
                child_stack.push(declaration.start_byte());
                descend(self, children, &child_env, &child_modules, &child_scopes, &child_stack);
            }
            _ => {}
        }
        if matches!(kind_type, ComponentType::Boolean | ComponentType::Group)
            || (kind_type == ComponentType::Generator && GENERATORS.contains(&name.as_str()))
        {
            let body = if node.kind() == "union_block" { Some(node) } else { statement_children(node).first().copied() };
            let children = match body {
                Some(body) if body.kind() == "union_block" => statement_children(body),
                Some(body) => vec![body],
                None => Vec::new(),
            };
            let child_env = match body {
                Some(body) => self.eval.scope_env(body, &env),
                None => env.clone(),
            };
            let child_modules = match body {
                Some(body) => self.module_scope(body, &modules, &child_env),
                None => modules.clone(),
            };
            descend(self, children, &child_env, &child_modules, scopes, stack);
        }
    }
}

/// 展开源码里实际会求值的实例，保留回到调用处的编辑路径；未使用的模块定义不算对象。
pub fn parse_components(source: &str) -> Vec<Component> {
    let Some((tree, text)) = parse_model_source(source) else { return Vec::new() };
    let root = tree.root_node();
    if root.has_error() {
        return Vec::new();
    }
    let mut indexer = Indexer {
        eval: Eval { text: &text },
        original: source,
        components: Vec::new(),
        counters: HashMap::new(),
        _tree: std::marker::PhantomData,
    };
    let env = indexer.eval.scope_env(root, &Rc::new(HashMap::new()));
    let modules = indexer.module_scope(root, &Rc::new(HashMap::new()), &env);
    for (index, node) in statement_children(root).into_iter().enumerate() {
        indexer.visit(node, None, index, 0, &env, &modules, &[], &[], Some(IDENTITY));
    }
    indexer.components
}

// ---------------------------------------------------------------------------
// 实例编辑（同 workbenchOccurrenceEdits.ts）
// ---------------------------------------------------------------------------

struct OccurrenceEdit {
    range: SourceRange,
    replacement: String,
    scopes: Vec<EditScope>,
}

struct Patch {
    range: SourceRange,
    replacement: String,
}

static MODULE_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^module\s+([A-Za-z0-9_$]+)").unwrap());
static MODULE_HEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(module\s+)[A-Za-z0-9_$]+").unwrap());
static CALL_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_$]+(\s*\()").unwrap());

struct OccurrenceEditor<'s> {
    source: &'s str,
    specialization: usize,
}

impl OccurrenceEditor<'_> {
    fn project(&mut self, items: Vec<OccurrenceEdit>) -> Result<Vec<Patch>, String> {
        let mut result = Vec::new();
        let mut groups: Vec<(String, Vec<OccurrenceEdit>)> = Vec::new();
        for edit in items {
            if edit.scopes.is_empty() {
                result.push(Patch { range: edit.range, replacement: edit.replacement });
                continue;
            }
            let scope = &edit.scopes[0];
            let kind = if scope.kind == ScopeKind::Module { "module" } else { "iteration" };
            let key = format!("{kind}:{}:{}", scope.target.start, scope.target.end);
            match groups.iter_mut().find(|(k, _)| *k == key) {
                Some((_, group)) => group.push(edit),
                None => groups.push((key, vec![edit])),
            }
        }
        for (_, group) in groups {
            let scope = group[0].scopes[0].clone();
            if scope.kind == ScopeKind::Module {
                let inner = self.project(
                    group
                        .into_iter()
                        .map(|e| OccurrenceEdit { range: e.range, replacement: e.replacement, scopes: e.scopes[1..].to_vec() })
                        .collect(),
                )?;
                let (within, outside): (Vec<Patch>, Vec<Patch>) = inner
                    .into_iter()
                    .partition(|p| p.range.start >= scope.container.start && p.range.end <= scope.container.end);
                let definition = self.apply(&scope.container, within)?;
                let original = MODULE_NAME
                    .captures(&definition)
                    .map(|c| c[1].to_string())
                    .ok_or("Missing module name")?;
                static PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^__workbench_[0-9]+_").unwrap());
                let base = PREFIX.replace(&original, "").to_string();
                let name = loop {
                    self.specialization += 1;
                    let candidate = format!("__workbench_{}_{base}", self.specialization);
                    if !self.source.contains(&candidate) {
                        break candidate;
                    }
                };
                let specialized = MODULE_HEAD.replace(&definition, format!("${{1}}{name}").as_str()).to_string();
                result.extend(outside);
                result.push(Patch {
                    range: SourceRange { start: scope.container.end, end: scope.container.end, source: String::new() },
                    replacement: format!("\n{specialized}\n"),
                });
                result.push(Patch {
                    range: scope.target.clone(),
                    replacement: CALL_NAME.replace(&scope.target.source, format!("{name}${{1}}").as_str()).to_string(),
                });
            } else {
                let mut branches: Vec<(String, Vec<OccurrenceEdit>)> = Vec::new();
                for edit in group {
                    let condition = edit.scopes[0].condition.clone().unwrap_or_default();
                    let next = OccurrenceEdit { range: edit.range, replacement: edit.replacement, scopes: edit.scopes[1..].to_vec() };
                    match branches.iter_mut().find(|(c, _)| *c == condition) {
                        Some((_, branch)) => branch.push(next),
                        None => branches.push((condition, vec![next])),
                    }
                }
                let mut body = scope.container.source.clone();
                for (condition, branch) in branches.into_iter().rev() {
                    let patches = self.project(branch)?;
                    body = format!("if ({condition}) {{ {} }} else {{ {body} }}", self.apply(&scope.container, patches)?);
                }
                result.push(Patch { range: scope.target.clone(), replacement: format!("{{ /* @workbench-instance */ {body} }}") });
            }
        }
        Ok(result)
    }

    fn apply(&self, container: &SourceRange, mut patches: Vec<Patch>) -> Result<String, String> {
        let mut result = container.source.clone();
        let mut boundary = container.end;
        patches.sort_by_key(|p| std::cmp::Reverse(p.range.start));
        for patch in patches {
            let range = &patch.range;
            if range.start < container.start
                || range.end > boundary
                || self.source.get(range.start..range.end) != Some(range.source.as_str())
            {
                return Err("Stale or overlapping workbench edit".into());
            }
            result.replace_range(range.start - container.start..range.end - container.start, &patch.replacement);
            boundary = range.start;
        }
        Ok(result)
    }
}

fn apply_occurrence_edits(source: &str, edits: Vec<OccurrenceEdit>) -> Result<String, String> {
    let mut editor = OccurrenceEditor { source, specialization: 0 };
    let patches = editor.project(edits)?;
    editor.apply(&SourceRange { start: 0, end: source.len(), source: source.to_string() }, patches)
}

/// 保留选中的实例及其后代，其余实例加 `*` 禁用。也会隐藏布尔运算的其他操作数。
fn selection_visibility(source: &str, components: &[Component], selected: &HashSet<String>) -> Result<String, String> {
    let keep = |c: &Component| {
        selected
            .iter()
            .any(|id| c.id == *id || c.id.starts_with(&format!("{id}/")) || id.starts_with(&format!("{}/", c.id)))
    };
    let hidden: Vec<&Component> = components.iter().filter(|c| !c.disabled && !keep(c)).collect();
    let hidden_ids: HashSet<&str> = hidden.iter().map(|c| c.id.as_str()).collect();
    let edits = hidden
        .iter()
        .filter(|c| {
            !components
                .iter()
                .any(|p| p.id != c.id && hidden_ids.contains(p.id.as_str()) && c.id.starts_with(&format!("{}/", p.id)))
        })
        .map(|c| OccurrenceEdit {
            range: SourceRange { start: c.start, end: c.end, source: c.source.clone() },
            replacement: format!("*{}", c.source),
            scopes: c.edit_scopes.clone(),
        })
        .collect();
    apply_occurrence_edits(source, edits)
}

// ---------------------------------------------------------------------------
// 零件索引和选择（同 partSelection.ts）
// ---------------------------------------------------------------------------

pub struct PartIndex {
    pub components: Vec<Component>,
    pub issues: Vec<String>,
}

const INDEXED_BUILTINS: &[&str] = &[
    "translate", "rotate", "scale", "mirror", "color", "resize", "multmatrix", "cube", "sphere", "cylinder", "polyhedron",
    "surface", "import", "text", "circle", "square", "polygon", "union", "difference", "intersection", "hull", "minkowski",
    "linear_extrude", "rotate_extrude", "offset", "projection", "render",
];
const EVALUATED_FUNCTIONS: &[&str] = &["len", "abs", "floor", "ceil", "round", "sqrt", "min", "max", "pow", "sin", "cos"];

fn shadows_indexed_builtin(node: Node, text: &str) -> bool {
    let name = node.child_by_field_name("name").map(|n| &text[n.byte_range()]).unwrap_or_default();
    (node.kind() == "module_declaration" && INDEXED_BUILTINS.contains(&name))
        || (node.kind() == "function_declaration" && EVALUATED_FUNCTIONS.contains(&name))
}

fn first_syntax_error(node: Node) -> Option<Node> {
    if node.kind() == "ERROR" || node.is_missing() {
        return Some(node);
    }
    let mut cursor = node.walk();
    let children: Vec<Node> = node.children(&mut cursor).collect();
    children
        .into_iter()
        .filter(|c| c.has_error() || c.kind() == "ERROR" || c.is_missing())
        .find_map(first_syntax_error)
}

static INCLUDE_DIRECTIVE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?-u:\b)(include|use)\s*<\s*([^>]+?)\s*>").unwrap());

/// 去掉注释和字符串内容（换成空格），保留长度。同 `stripCommentsAndStrings`。
fn strip_comments_and_strings(code: &str) -> String {
    let bytes = code.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let next = skip_token(bytes, i);
        if next != i {
            for &b in &bytes[i..next] {
                out.push(if b == b'\n' { b'\n' } else { b' ' });
            }
            i = next;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn include_paths(code: &str) -> Vec<String> {
    let stripped = strip_comments_and_strings(code);
    INCLUDE_DIRECTIVE.captures_iter(&stripped).map(|c| c[2].trim().to_string()).filter(|p| !p.is_empty()).collect()
}

fn normalize_dependency_path(path: &str) -> String {
    let mut resolved: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "." | "" => {}
            ".." => {
                resolved.pop();
            }
            part => resolved.push(part),
        }
    }
    resolved.join("/")
}

/// 外部定义也要查：被引入的文件覆盖了 translate()/mirror() 会让索引失真。
pub fn dependency_issues(source: &str, input_path: &str, files: &HashMap<String, String>) -> Vec<String> {
    let mut visited = HashSet::new();
    let mut pending = vec![(source.to_string(), input_path.to_string())];
    let mut bytes = 0;
    while let Some((current, path)) = pending.pop() {
        for directive in include_paths(&current) {
            let directory = path.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
            let mut candidates: Vec<String> = Vec::new();
            for candidate in [normalize_dependency_path(&format!("{directory}/{directive}")), normalize_dependency_path(&directive)] {
                if files.contains_key(&candidate) && !candidates.contains(&candidate) {
                    candidates.push(candidate);
                }
            }
            if candidates.is_empty() {
                return vec![format!("Cannot inspect dependency {directive}; part isolation is unverified")];
            }
            if candidates.iter().any(|c| files[c] != files[&candidates[0]]) {
                return vec![format!("Ambiguous dependency {directive}; part isolation is unverified")];
            }
            let dependency = candidates.swap_remove(0);
            if !visited.insert(dependency.clone()) {
                continue;
            }
            let content = &files[&dependency];
            bytes += content.len();
            if visited.len() > 200 || bytes > 8 * 1024 * 1024 {
                return vec!["Part dependency analysis exceeded its budget".into()];
            }
            let Some((tree, text)) = parse_model_source(content) else {
                return vec![format!("Cannot parse dependency {dependency}")];
            };
            if tree.root_node().has_error() {
                return vec![format!("Dependency {dependency} has unsupported syntax")];
            }
            let mut nodes = vec![tree.root_node()];
            let mut count = 0;
            while let Some(node) = nodes.pop() {
                count += 1;
                if count > 100_000 {
                    return vec![format!("Dependency {dependency} exceeds the syntax budget")];
                }
                if shadows_indexed_builtin(node, &text) {
                    return vec![format!("Dependency {dependency} shadows an indexed builtin; part isolation is unverified")];
                }
                nodes.extend(named_children(node));
            }
            pending.push((content.clone(), dependency));
        }
    }
    Vec::new()
}

/// 同 `indexModelingParts`。选择框不作为几何证据返回。
pub fn index_parts(source: &str) -> Result<PartIndex, String> {
    if source.len() > 2 * 1024 * 1024 {
        return Err("Part source exceeds 2 MiB".into());
    }
    let (tree, text) = parse_model_source(source).ok_or("Part source could not be parsed")?;
    let root = tree.root_node();
    if root.has_error() {
        // OpenSCAD 可能照样能编译：说清楚是零件解析器的限制，免得模型为此改写正确的几何。
        return Err(match first_syntax_error(root) {
            Some(node) => format!(
                "Part parser cannot read the syntax at line {}, column {}. If the model renders, this is a part-index parser limitation, not a model error; do not rewrite the model for it.",
                node.start_position().row + 1,
                node.start_position().column + 1
            ),
            None => "Part source has syntax errors".into(),
        });
    }
    let mut issues: Vec<String> = Vec::new();
    let mut push = |issue: &str| {
        if !issues.iter().any(|i| i == issue) {
            issues.push(issue.to_string());
        }
    };
    let mut pending = vec![root];
    let mut visited = 0;
    while let Some(node) = pending.pop() {
        visited += 1;
        if visited > 100_000 {
            return Err("Part syntax tree exceeds analysis budget".into());
        }
        let node_text = text[node.byte_range()].trim();
        // include 可能输出当前单文件索引无法隐藏的几何。
        if node.kind().contains("include") && node_text.starts_with("include") && !is_word(node_text.as_bytes().get(7)) {
            push("include 可产生未索引几何，暂不能保证隔离 / include output is not indexed");
        }
        if shadows_indexed_builtin(node, &text) {
            push("源码覆盖了索引器使用的内置操作，当前索引不支持 / Source shadows an indexed builtin");
        }
        if node.kind() == "modifier_chain" && (node_text.starts_with('!') || node_text.starts_with('%')) {
            push("根 / 背景修饰符会改变输出选择 / Root or background modifiers require explicit output handling");
        }
        pending.extend(named_children(node));
    }
    let components = parse_components(source);
    if components.is_empty() {
        push("No indexed geometry / 未找到可索引几何");
    }
    if components.iter().any(|c| c.unresolved.as_deref().is_some_and(|u| u.contains("层级或实例数量")))
        || components.len() >= MAX_COMPONENTS
    {
        push("Part expansion reached its limit / 零件展开达到上限");
    }
    Ok(PartIndex { components, issues })
}

const RESULT_KINDS: &[&str] = &[
    "difference",
    "intersection",
    "hull",
    "minkowski",
    "linear_extrude",
    "rotate_extrude",
    "offset",
    "projection",
    "render",
    "intersection_for",
];

pub fn selection_issue(part: &Component, index: &PartIndex) -> Option<String> {
    if !index.issues.is_empty() {
        return Some(index.issues.join("; "));
    }
    let lineage: Vec<&Component> = index
        .components
        .iter()
        .filter(|p| part.id == p.id || part.id.starts_with(&format!("{}/", p.id)))
        .collect();
    if lineage.iter().any(|p| p.disabled || p.empty) {
        return Some("Disabled or empty occurrence / 实例被禁用或为空".into());
    }
    lineage
        .iter()
        .find(|p| p.id != part.id && RESULT_KINDS.contains(&p.kind.as_str()))
        .map(|owner| format!("Select result {} ({}), not its operand / 请量测完整运算结果", owner.id, owner.name))
}

/// 在内存里隔离选中的实例，不改项目文件。
pub fn isolate(source: &str, index: &PartIndex, ids: &[String]) -> Result<String, String> {
    let unique: HashSet<&String> = ids.iter().collect();
    if ids.is_empty() || ids.len() > 16 || unique.len() != ids.len() {
        return Err("Select 1–16 distinct part IDs".into());
    }
    for id in ids {
        let part = index
            .components
            .iter()
            .find(|c| c.id == *id)
            .ok_or_else(|| format!("Unknown part ID: {id}; list parts again"))?;
        if let Some(issue) = selection_issue(part, index) {
            return Err(issue);
        }
        if ids.iter().any(|other| id != other && id.starts_with(&format!("{other}/"))) {
            return Err("Select a parent or its descendants, not both".into());
        }
    }
    let selected: HashSet<String> = ids.iter().cloned().collect();
    selection_visibility(source, &index.components, &selected)
        .map_err(|e| format!("Part isolation failed: {e}; part evidence is unverified"))
}

// ---------------------------------------------------------------------------
// 显式部件 ID（同 partIdentity.ts）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct StablePart {
    pub part_id: String,
    /// `PartIndex::components` 里的下标。
    pub occurrence: usize,
    pub datum: Option<Datum>,
    pub datum_issue: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Identities {
    pub parts: Vec<StablePart>,
    pub issues: Vec<String>,
}

static MARKER_LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^//\s*@studio\s+(\{[^\n]*\})\s*$").unwrap());
static HAS_PART_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""part_id"\s*:"#).unwrap());

fn marker(json: &str) -> Result<(String, Option<Datum>), ()> {
    if json.encode_utf16().count() > 4000 {
        return Err(());
    }
    let value: Json = serde_json::from_str(json).map_err(|_| ())?;
    let part_id = value.get("part_id").and_then(Json::as_str).filter(|id| is_part_id(id)).ok_or(())?;
    let datum = match value.get("datum") {
        None => None,
        Some(datum) => {
            let datum: Datum = serde_json::from_value(datum.clone()).map_err(|_| ())?;
            validate_datum(&datum).map_err(|_| ())?;
            Some(datum)
        }
    };
    Ok((part_id.to_string(), datum))
}

fn determinant3(m: &Mat) -> f64 {
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
}

/// 注释只绑定到紧跟其后的几何语句，不按附近的名字猜。
pub fn identify(source: &str, index: &PartIndex) -> Result<Identities, String> {
    let tree = parse(source).ok_or("Part annotation parser is not ready")?;
    let mut comments: Vec<(usize, usize, String)> = Vec::new();
    let mut nodes = vec![tree.root_node()];
    while let Some(node) = nodes.pop() {
        if node.kind() == "comment" {
            comments.push((node.start_byte(), node.end_byte(), source[node.byte_range()].to_string()));
        }
        nodes.extend(named_children(node));
    }
    comments.sort_by_key(|c| c.1);
    let mut result = Identities::default();
    let mut used = HashSet::new();
    for (occurrence_index, occurrence) in index.components.iter().enumerate() {
        let position = comments.partition_point(|c| c.1 <= occurrence.start);
        let Some((start, end, text)) = position.checked_sub(1).map(|i| &comments[i]) else { continue };
        if !source[*end..occurrence.start].trim().is_empty() {
            continue;
        }
        let Some(captures) = MARKER_LINE.captures(text) else { continue };
        if !HAS_PART_ID.is_match(&captures[1]) {
            continue;
        }
        used.insert(*start);
        let Ok((part_id, datum)) = marker(&captures[1]) else {
            result.issues.push(format!("Invalid part annotation at source offset {start}"));
            continue;
        };
        let mut part = StablePart { part_id, occurrence: occurrence_index, datum: None, datum_issue: None };
        if let Some(local) = datum {
            match occurrence.world_matrix {
                Some(m)
                    if m.iter().flatten().all(|v| v.is_finite())
                        && m[3][..3].iter().all(|v| v.abs() <= 1e-9)
                        && (m[3][3] - 1.0).abs() <= 1e-9 =>
                {
                    if determinant3(&m).abs() < 1e-12 {
                        part.datum_issue = Some("Part frame is singular / 部件坐标变换奇异".into());
                    } else {
                        let o = local.origin;
                        let origin: [f64; 3] = std::array::from_fn(|i| m[i][0] * o[0] + m[i][1] * o[1] + m[i][2] * o[2] + m[i][3]);
                        let d = local.direction;
                        let direction: [f64; 3] = std::array::from_fn(|i| m[i][0] * d[0] + m[i][1] * d[1] + m[i][2] * d[2]);
                        let length = direction.iter().map(|v| v * v).sum::<f64>().sqrt();
                        let direction = if length > 0.0 { direction.map(|v| v / length) } else { direction };
                        let datum = Datum { origin, direction };
                        match validate_datum(&datum) {
                            Ok(()) => part.datum = Some(datum),
                            Err(_) => part.datum_issue = Some("Part datum is non-finite / 部件基准无有效数值".into()),
                        }
                    }
                }
                _ => part.datum_issue = Some("Part frame is unresolved / 部件坐标变换无法确定".into()),
            }
        }
        result.parts.push(part);
    }
    for (start, _, text) in &comments {
        if PART_MARKER_COMMENT.is_match(text) && !used.contains(start) {
            result
                .issues
                .push(format!("Part annotation is not immediately before indexed geometry at source offset {start}"));
        }
    }
    Ok(result)
}

/// 一组要量测的实例。
#[derive(Debug, Clone, PartialEq)]
pub struct PartRequest {
    pub label: String,
    pub part_ids: Vec<String>,
    pub axis: Option<Datum>,
}

/// 把台账里的映射解析成当前源码里的实例。同 `resolveModelingBinding`。
pub fn resolve_binding(source: &str, index: &PartIndex, identities: &Identities, binding: &Binding) -> Result<PartRequest, String> {
    if !identities.issues.is_empty() {
        return Err(identities.issues.join("; "));
    }
    let mut selected = Vec::new();
    for id in &binding.part_ids {
        let matches: Vec<&StablePart> = identities.parts.iter().filter(|p| p.part_id == *id).collect();
        if matches.len() != 1 {
            let what = if matches.is_empty() { "Missing part ID" } else { "Ambiguous part ID" };
            return Err(format!("{id}: {what} / 无法唯一确定部件"));
        }
        if let Some(issue) = selection_issue(&index.components[matches[0].occurrence], index) {
            return Err(issue);
        }
        selected.push(matches[0]);
    }
    let part_ids: Vec<String> = selected.iter().map(|p| index.components[p.occurrence].id.clone()).collect();
    // 父子重叠和无效选择在这里预检，不渲染。
    isolate(source, index, &part_ids)?;
    let datum_part = selected.iter().find(|p| Some(&p.part_id) == binding.datum_part_id.as_ref());
    if binding.datum_part_id.is_some() && datum_part.and_then(|p| p.datum.as_ref()).is_none() {
        return Err(datum_part
            .and_then(|p| p.datum_issue.clone())
            .unwrap_or_else(|| "Missing part datum / 部件缺少量测基准".into()));
    }
    Ok(PartRequest { label: binding.requirement_id.clone(), part_ids, axis: datum_part.and_then(|p| p.datum.clone()) })
}

// ---------------------------------------------------------------------------
// 量测（同 partMeasurement.ts）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Axial {
    pub origin: [f64; 3],
    pub direction: [f64; 3],
    pub min: f64,
    pub max: f64,
    pub length: f64,
    pub radial_envelope_diameter: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BoundsJson {
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub size: [f64; 3],
}

impl From<Bounds> for BoundsJson {
    fn from(b: Bounds) -> Self {
        Self { min: b.min, max: b.max, size: b.size }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PartMeasurement {
    pub bounds: BoundsJson,
    pub triangles: usize,
    pub shells: usize,
    pub watertight: bool,
    pub volume: Option<f64>,
    pub axial: Option<Axial>,
    pub warnings: Vec<String>,
    pub method: &'static str,
    pub limits: &'static str,
}

pub const MEASUREMENT_LIMITS: &str = "Axis bounds are world-space. Radial envelope is twice the maximum vertex distance to the supplied axis, not a fitted circle or a contact/clearance test. Tessellation and OFF coordinate rounding limit accuracy; digits are not a manufacturing tolerance. Bodies are measured before union with unselected siblings; no final-assembly visibility or motion proof.";

/// 实际 OFF 顶点的世界坐标量测，不是按源码参数估算。
pub fn measure_part_mesh(off: &str, axis: Option<&Datum>) -> Result<PartMeasurement, String> {
    if off.len() > 64 * 1024 * 1024 {
        return Err("Part mesh exceeds 64 MiB".into());
    }
    let geometry = mesh::analyze_off(off)?;
    if geometry.triangle_count == 0 {
        return Err("Selected parts have no 3D geometry".into());
    }
    let axial = match axis {
        None => None,
        Some(axis) => {
            validate_datum(axis).map_err(|_| "Axis direction must be finite and nonzero".to_string())?;
            let norm = axis.direction.iter().map(|v| v * v).sum::<f64>().sqrt();
            let direction = axis.direction.map(|v| v / norm);
            let parsed = mesh::parse_off(off)?;
            let (mut low, mut high, mut radius) = (f64::INFINITY, f64::NEG_INFINITY, 0f64);
            for p in parsed.positions.as_chunks::<3>().0 {
                let vector: [f64; 3] = std::array::from_fn(|j| p[j] - axis.origin[j]);
                let projection: f64 = (0..3).map(|j| vector[j] * direction[j]).sum();
                low = low.min(projection);
                high = high.max(projection);
                let radial = (0..3).map(|j| (vector[j] - projection * direction[j]).powi(2)).sum::<f64>().sqrt();
                radius = radius.max(radial);
            }
            if ![low, high, radius, high - low, radius * 2.0].iter().all(|v| v.is_finite()) {
                return Err("Axis measurement exceeded numerical range".into());
            }
            Some(Axial { origin: axis.origin, direction, min: low, max: high, length: high - low, radial_envelope_diameter: radius * 2.0 })
        }
    };
    Ok(PartMeasurement {
        bounds: geometry.bounds.into(),
        triangles: geometry.triangle_count,
        shells: geometry.shell_count,
        watertight: geometry.watertight,
        volume: geometry.watertight.then_some(geometry.total_volume),
        axial,
        warnings: geometry.warnings,
        method: "Isolated OpenSCAD OFF mesh; world/source coordinates in mm",
        limits: MEASUREMENT_LIMITS,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROBOT: &str = r#"wheel_r = 10;
module wheel() { cylinder(r = wheel_r, h = 4); }
module body() { cube([40, 20, 10]); }
module robot() {
  body();
  for (x = [0, 30])
    // @studio {"part_id":"wheel","datum":{"origin":[0,0,0],"direction":[0,0,1]}}
    translate([x, -4.5, 5]) rotate([90, 0, 0]) wheel();
}
// @studio {"part_id":"robot"}
robot();
"#;

    #[test]
    fn indexes_occurrences_with_world_frames() {
        let index = index_parts(ROBOT).unwrap();
        assert!(index.issues.is_empty(), "{:?}", index.issues);
        let summary: Vec<(String, String, String)> =
            index.components.iter().map(|c| (c.id.clone(), c.name.clone(), c.kind.clone())).collect();
        assert_eq!(
            summary,
            vec![
                ("object/0".into(), "robot 1".into(), "module".into()),
                ("object/0/0".into(), "body 1".into(), "module".into()),
                ("object/0/1".into(), "循环阵列 1".into(), "for".into()),
                ("object/0/1/0".into(), "wheel 1".into(), "module".into()),
                ("object/0/1/1".into(), "wheel 2".into(), "module".into()),
            ]
        );
        // 第二个轮子：translate([30,-4.5,5]) · rotate([90,0,0])。
        let m = index.components[4].world_matrix.unwrap();
        assert_eq!([m[0][3], m[1][3], m[2][3]], [30.0, -4.5, 5.0]);
        assert!((m[1][2] + 1.0).abs() < 1e-12 && (m[2][1] - 1.0).abs() < 1e-12);

        // 部件标记：两个轮子共用同一个 ID（有歧义），robot 唯一。
        let identities = identify(ROBOT, &index).unwrap();
        assert!(identities.issues.is_empty(), "{:?}", identities.issues);
        let ids: Vec<(&str, usize)> = identities.parts.iter().map(|p| (p.part_id.as_str(), p.occurrence)).collect();
        assert_eq!(ids, vec![("robot", 0), ("wheel", 3), ("wheel", 4)]);
        let datum = identities.parts[2].datum.as_ref().unwrap();
        assert_eq!(datum.origin, [30.0, -4.5, 5.0]);
        assert!((datum.direction[1] + 1.0).abs() < 1e-12);
        let binding = Binding {
            requirement_id: "w".into(),
            part_ids: vec!["wheel".into()],
            metric: super::super::PartMetric::RadialDiameter,
            datum_part_id: Some("wheel".into()),
        };
        assert!(resolve_binding(ROBOT, &index, &identities, &binding).unwrap_err().contains("Ambiguous part ID"));
    }

    #[test]
    fn isolates_one_iteration_of_a_module() {
        let index = index_parts(ROBOT).unwrap();
        let isolated = isolate(ROBOT, &index, &["object/0/1/1".into()]).unwrap();
        // body 被禁用；循环加了迭代守卫，只保留 x == 30 那次；robot 模块被特化，原定义不变。
        assert!(isolated.contains("module robot() {\n  body();"), "{isolated}");
        assert!(isolated.contains("module __workbench_1_robot() {\n  *body();"), "{isolated}");
        assert!(isolated.contains("{ /* @workbench-instance */ if (x == 0) { *translate"), "{isolated}");
        assert!(isolated.ends_with("__workbench_1_robot();\n"), "{isolated}");
        // 再索引特化后的源码，仍能找到同一个实例且未被禁用。
        let again = index_parts(&isolated).unwrap();
        let visible: Vec<&str> = again.components.iter().filter(|c| !c.disabled).map(|c| c.name.as_str()).collect();
        assert!(visible.contains(&"wheel 2"), "{visible:?}");

        assert!(isolate(ROBOT, &index, &["object/0".into(), "object/0/0".into()]).unwrap_err().contains("not both"));
        assert!(isolate(ROBOT, &index, &["object/9".into()]).unwrap_err().contains("Unknown part ID"));
    }

    #[test]
    fn reports_operands_issues_and_dependencies() {
        let source = "difference() { cube(10); translate([5,5,-1]) cylinder(r=2, h=12); }\n";
        let index = index_parts(source).unwrap();
        let operand = index.components.iter().find(|c| c.name == "圆柱体 1").unwrap();
        assert!(selection_issue(operand, &index).unwrap().contains("Select result object/0"));

        let index = index_parts("include <lib.scad>\n!cube(1);\n").unwrap();
        assert_eq!(index.issues.len(), 2, "{:?}", index.issues);

        let files = HashMap::from([("lib/a.scad".to_string(), "module translate(v) {}".to_string())]);
        assert!(dependency_issues("use <a.scad>", "lib/main.scad", &files)[0].contains("shadows an indexed builtin"));
        assert!(dependency_issues("use <b.scad>", "main.scad", &files)[0].contains("Cannot inspect dependency b.scad"));
        assert!(dependency_issues("// use <b.scad>\ncube(1);", "main.scad", &files).is_empty());

        let err = index_parts("cube(1) oops").err().unwrap();
        assert!(err.contains("Part parser cannot read the syntax at line 1"), "{err}");
    }

    #[test]
    fn evaluates_floats_ranges_and_comprehension_lets() {
        let source = "s = 2.5; translate([s * 2, 0, 0]) cube(1);\ny = [for (i=[0:3]) let (t=i) for (p=[1]) p];\n";
        let index = index_parts(source).unwrap();
        let m = index.components[0].world_matrix.unwrap();
        assert_eq!(m[0][3], 5.0);
        assert_eq!(rewrite_comprehension_lets("let (a=1) for"), "for (a=1) for");
        assert_eq!(rewrite_comprehension_lets("let (a=\")\") cube"), "let (a=\")\") cube");
    }

    #[test]
    fn measures_along_an_axis() {
        let off = "OFF\n8 6 0\n0 0 0\n10 0 0\n0 20 0\n10 20 0\n0 0 5\n10 0 5\n0 20 5\n10 20 5\n4 0 2 3 1\n4 4 5 7 6\n4 0 1 5 4\n4 2 6 7 3\n4 0 4 6 2\n4 1 3 7 5\n";
        let datum = Datum { origin: [5.0, 10.0, 0.0], direction: [0.0, 0.0, 2.0] };
        let measured = measure_part_mesh(off, Some(&datum)).unwrap();
        let axial = measured.axial.unwrap();
        assert_eq!((axial.min, axial.max, axial.length), (0.0, 5.0, 5.0));
        assert!((axial.radial_envelope_diameter - 2.0 * 125f64.sqrt()).abs() < 1e-9);
        assert!((measured.volume.unwrap() - 1000.0).abs() < 1e-9);
    }
}
