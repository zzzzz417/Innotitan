//! 模型的可调参数：从源码里找出来、检查新值、写回去。
//!
//! 规则同 Web 端 `utils/customizer/parser.ts`：第一个模块、函数或代码块之前的顶层字面量赋值，
//! `/* [分组] */` 分组（`[Hidden]` 不显示），行尾 `// [40:1:120]` 给范围或选项，
//! 上一行 `// @studio {...}` 给名称和单位。

use std::ops::Range;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::modeling::parts::parse as parse_tree;

#[derive(Debug, Clone, PartialEq)]
pub enum Kind {
    Range { min: f64, max: f64, step: Option<f64> },
    /// 每项是（源码里的写法，显示的文字）。
    Choice(Vec<(String, String)>),
    Switch,
    Number,
    Text,
    Vector,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Param {
    pub name: String,
    pub label: Option<String>,
    pub unit: Option<String>,
    pub group: Option<String>,
    pub kind: Kind,
    /// 源码里的写法，字符串含引号。
    pub raw: String,
    range: Range<usize>,
}

static GROUP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/\*\s*\[([^\]]+)\]\s*\*/$").unwrap());
static METADATA: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^//\s*@studio\s+(\{.*\})\s*$").unwrap());
static CONFIG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"//[^\[]*\[([^\]]+)\]").unwrap());

/// 名称按语言取：字符串直接用，`{"zh-CN": …, "en": …}` 先取中文。
fn localized(value: &Value) -> Option<String> {
    let text = match value {
        Value::Object(map) => ["zh-CN", "zh", "en"].iter().find_map(|key| map.get(*key)).or_else(|| map.values().next())?,
        other => other,
    };
    text.as_str().map(str::trim).filter(|text| !text.is_empty()).map(str::to_string)
}

fn number(text: &str) -> Option<f64> {
    text.trim().parse::<f64>().ok().filter(|n| n.is_finite())
}

fn quote(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n"))
}

fn unquote(raw: &str) -> String {
    let inner = raw.strip_prefix('"').and_then(|rest| rest.strip_suffix('"')).unwrap_or(raw);
    let mut out = String::new();
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some(other) => out.push(other),
                None => out.push('\\'),
            },
            c => out.push(c),
        }
    }
    out
}

fn decimals(text: &str) -> usize {
    text.split_once('.').map_or(0, |(_, fraction)| fraction.len())
}

/// 不带值时的类型；不是简单字面量时为 `None`。
fn literal_kind(raw: &str, node: &str) -> Option<Kind> {
    match node {
        "boolean" => Some(Kind::Switch),
        "string" => Some(Kind::Text),
        "decimal" | "integer" | "float" | "number" => number(raw).map(|_| Kind::Number),
        "list" => is_vector(raw).then_some(Kind::Vector),
        _ => None,
    }
}

fn is_vector(raw: &str) -> bool {
    let inner = raw.trim().strip_prefix('[').and_then(|rest| rest.strip_suffix(']'));
    inner.is_some_and(|inner| inner.split(',').all(|item| number(item).is_some()))
}

/// 行尾 `[...]` 里的范围或选项；和当前值对不上时用字面量本来的类型。
fn configured_kind(config: &str, raw: &str, literal: &Kind, labels: &Value) -> Option<Kind> {
    if !matches!(literal, Kind::Number | Kind::Text) {
        return None;
    }
    let bounds: Option<Vec<f64>> = config.split(':').map(number).collect();
    if let Some(bounds) = bounds {
        let (min, step, max) = match bounds[..] {
            [max] => (0.0, None, max),
            [min, max] => (min, None, max),
            [min, step, max] => (min, Some(step), max),
            _ => return None,
        };
        let valid = min < max && step.is_none_or(|s| s > 0.0) && number(raw).is_some_and(|v| (min..=max).contains(&v));
        return (*literal == Kind::Number && valid).then_some(Kind::Range { min, max, step });
    }
    if !config.contains(',') {
        return None;
    }
    let options = config.split(',').map(str::trim).filter(|item| !item.is_empty()).map(|item| {
        let (value, label) = item.split_once(':').map_or((item, item), |(value, label)| (value.trim(), label.trim()));
        let label = localized(&labels[value]).unwrap_or_else(|| label.to_string());
        // 选项的写法跟着当前值：字符串参数的 `[10, 20]` 也是字符串。
        (if *literal == Kind::Text { quote(value) } else { value.to_string() }, label)
    });
    let options: Vec<_> = options.collect();
    let usable = *literal == Kind::Text || options.iter().all(|(value, _)| number(value).is_some());
    usable.then_some(Kind::Choice(options))
}

/// 找出源码里的可调参数，按出现顺序。
pub fn parse(source: &str) -> Vec<Param> {
    let Some(tree) = parse_tree(source) else { return Vec::new() };
    let root = tree.root_node();
    let mut params = Vec::new();
    let mut group = None;
    let mut hidden = false;
    let mut metadata = Value::Null;
    for index in 0..root.child_count() {
        let Some(node) = root.child(index) else { continue };
        let text = &source[node.byte_range()];
        match node.kind() {
            "module_declaration" | "function_declaration" | "block" | "union_block" => break,
            ";" => {}
            "comment" => {
                if let Some(found) = METADATA.captures(text) {
                    metadata = serde_json::from_str(&found[1]).unwrap_or(Value::Null);
                } else if let Some(found) = GROUP.captures(text) {
                    let name = found[1].trim().to_string();
                    hidden = name.eq_ignore_ascii_case("hidden");
                    group = Some(localized(&metadata["tabLabel"]).unwrap_or(name));
                    metadata = Value::Null;
                }
            }
            "assignment" => {
                let metadata = std::mem::take(&mut metadata);
                let (Some(name), Some(value)) = (node.child_by_field_name("left"), node.child_by_field_name("right")) else {
                    continue;
                };
                if hidden || name.kind() != "identifier" {
                    continue;
                }
                let raw = source[value.byte_range()].to_string();
                let Some(literal) = literal_kind(&raw, value.kind()) else { continue };
                let rest = source[node.end_byte()..].lines().next().unwrap_or_default();
                // 同一行后面还有别的赋值时，注释不是它的。
                let comment = rest.trim_start_matches([';', ' ', '\t']);
                let config = CONFIG.captures(comment).filter(|_| comment.starts_with("//"));
                let kind = config
                    .and_then(|config| configured_kind(config[1].trim(), &raw, &literal, &metadata["optionLabels"]))
                    .unwrap_or(literal);
                params.push(Param {
                    name: source[name.byte_range()].to_string(),
                    label: localized(&metadata["label"]),
                    unit: metadata["unit"].as_str().map(str::to_string),
                    group: group.clone(),
                    kind,
                    raw,
                    range: value.byte_range(),
                });
            }
            _ => metadata = Value::Null,
        }
    }
    params
}

impl Param {
    /// 显示用的值：选项显示名称，字符串去掉引号，数值带单位。
    pub fn show(&self, raw: &str) -> String {
        let text = match &self.kind {
            Kind::Choice(options) => {
                options.iter().find(|(value, _)| same(value, raw)).map_or_else(|| unquote(raw), |(_, label)| label.clone())
            }
            Kind::Switch => if raw == "true" { "开" } else { "关" }.into(),
            _ => self.editable(raw),
        };
        match (&self.unit, &self.kind) {
            (Some(unit), Kind::Range { .. } | Kind::Number) => format!("{text} {unit}"),
            _ => text,
        }
    }

    /// 编辑时放进输入框的文字。
    pub fn editable(&self, raw: &str) -> String {
        if raw.starts_with('"') { unquote(raw) } else { raw.to_string() }
    }

    /// 用户输入的文字换成源码里的写法；不合适时返回原因。
    pub fn accept(&self, input: &str) -> Result<String, String> {
        let text = input.trim();
        match &self.kind {
            Kind::Range { min, max, .. } => match number(text) {
                Some(value) if (*min..=*max).contains(&value) => Ok(text.to_string()),
                Some(_) => Err(format!("{} 要在 {min} 到 {max} 之间", self.name)),
                None => Err(format!("{} 要填数字", self.name)),
            },
            Kind::Number => number(text).map(|_| text.to_string()).ok_or_else(|| format!("{} 要填数字", self.name)),
            Kind::Switch => match text {
                "true" | "开" => Ok("true".into()),
                "false" | "关" => Ok("false".into()),
                _ => Err(format!("{} 只能是 true 或 false", self.name)),
            },
            Kind::Choice(options) => options
                .iter()
                .find(|(value, label)| unquote(value) == text || label == text)
                .map(|(value, _)| value.clone())
                .ok_or_else(|| {
                    let names: Vec<_> = options.iter().map(|(value, _)| unquote(value)).collect();
                    format!("{} 只能是 {}", self.name, names.join("、"))
                }),
            Kind::Vector => is_vector(text)
                .then(|| text.to_string())
                .ok_or_else(|| format!("{} 要写成 [1, 2, 3] 这样", self.name)),
            Kind::Text => Ok(quote(input)),
        }
    }

    /// 从 `raw` 往前或往后调 `steps` 格：数值按步长，选项和开关轮换。字符串和向量不能这样调。
    pub fn adjust(&self, raw: &str, steps: i32) -> Option<String> {
        match &self.kind {
            Kind::Switch => Some(if raw == "true" { "false" } else { "true" }.into()),
            Kind::Choice(options) => {
                let at = options.iter().position(|(value, _)| same(value, raw));
                let next = at.map_or(0, |at| (at as i32 + steps).rem_euclid(options.len() as i32) as usize);
                options.get(next).map(|(value, _)| value.clone())
            }
            Kind::Number | Kind::Range { .. } => {
                let (step, bounds) = match self.kind {
                    Kind::Range { min, max, step } => (step, Some((min, max))),
                    _ => (None, None),
                };
                // 没写步长时按当前值的精度：60 调 1，0.4 调 0.1。
                let step = step.unwrap_or_else(|| 10f64.powi(-(decimals(&self.raw) as i32)));
                let mut value = number(raw)? + step * f64::from(steps);
                if let Some((min, max)) = bounds {
                    value = value.clamp(min, max);
                }
                // 去掉 0.1 + 0.2 这样的浮点尾数。
                let places = decimals(&step.to_string()).max(decimals(raw));
                let text = format!("{value:.places$}");
                let text = if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.') } else { &text };
                Some(if text == "-0" { "0" } else { text }.to_string())
            }
            Kind::Text | Kind::Vector => None,
        }
    }
}

fn same(left: &str, right: &str) -> bool {
    left == right || number(left).is_some_and(|value| Some(value) == number(right))
}

/// 把新值写进源码。`params` 必须是从这份源码解析出来的。
pub fn apply(source: &str, changes: &[(&Param, String)]) -> String {
    let mut changes: Vec<_> = changes.iter().collect();
    changes.sort_by_key(|(param, _)| std::cmp::Reverse(param.range.start));
    let mut out = source.to_string();
    for (param, raw) in changes {
        out.replace_range(param.range.clone(), raw);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = r#"/* [Output] */
// @studio {"role":"model_mode","label":{"zh-CN":"输出模式","en":"Output mode"},"optionLabels":{"parts":{"zh-CN":"拆件模式"}}}
model_mode = "assembly"; // [assembly:Assembly, parts:Parts]
/* [尺寸] */
// @studio {"label":"宽度","unit":"mm"}
width = 60; // [40:5:120]
wall = 1.2;
offset = -5; // [-10:10]
size = [10, -2.5]; label = "a;\"b\""; // 刻字
count = 4; // [2, 4, 8]
lid = true; // [true, false]
half = width / 2;
/* [Hidden] */
secret = 3;
module box() { cube(width); }
late = 1;
"#;

    fn find<'a>(params: &'a [Param], name: &str) -> &'a Param {
        params.iter().find(|param| param.name == name).unwrap()
    }

    #[test]
    fn finds_parameters_like_the_desktop_panel() {
        let params = parse(SOURCE);
        let names: Vec<_> = params.iter().map(|param| param.name.as_str()).collect();
        assert_eq!(names, ["model_mode", "width", "wall", "offset", "size", "label", "count", "lid"]);
        let mode = find(&params, "model_mode");
        assert_eq!((mode.label.as_deref(), mode.group.as_deref()), (Some("输出模式"), Some("Output")));
        assert_eq!(mode.show("\"parts\""), "拆件模式");
        let width = find(&params, "width");
        assert_eq!(width.kind, Kind::Range { min: 40.0, max: 120.0, step: Some(5.0) });
        assert_eq!((width.show(&width.raw).as_str(), width.group.as_deref()), ("60 mm", Some("尺寸")));
        assert_eq!(find(&params, "wall").kind, Kind::Number);
        assert_eq!(find(&params, "offset").kind, Kind::Range { min: -10.0, max: 10.0, step: None });
        assert_eq!(find(&params, "size").kind, Kind::Vector);
        assert_eq!(find(&params, "label").show("\"a;\\\"b\\\"\""), "a;\"b\"");
        assert_eq!(find(&params, "lid").kind, Kind::Switch);
    }

    #[test]
    fn adjusts_and_checks_values() {
        let params = parse(SOURCE);
        let adjust = |name: &str, steps| {
            let param = find(&params, name);
            param.adjust(&param.raw, steps)
        };
        assert_eq!(adjust("width", 1).as_deref(), Some("65"));
        assert_eq!(adjust("width", -10).as_deref(), Some("40"), "不超出范围");
        assert_eq!(adjust("wall", 1).as_deref(), Some("1.3"));
        assert_eq!(adjust("wall", -2).as_deref(), Some("1"));
        assert_eq!(adjust("count", 1).as_deref(), Some("8"));
        assert_eq!(adjust("model_mode", -1).as_deref(), Some("\"parts\""));
        assert_eq!(adjust("lid", 1).as_deref(), Some("false"));
        assert_eq!(adjust("size", 1), None);

        assert_eq!(find(&params, "width").accept("72.5").unwrap(), "72.5");
        assert!(find(&params, "width").accept("200").unwrap_err().contains("40 到 120"));
        assert!(find(&params, "count").accept("3").is_err());
        assert_eq!(find(&params, "model_mode").accept("parts").unwrap(), "\"parts\"");
        assert!(find(&params, "size").accept("[1, x]").is_err());
        assert!(find(&params, "wall").accept("1); cube(9").is_err());
        assert_eq!(find(&params, "label").accept("\"; x").unwrap(), "\"\\\"; x\"");
    }

    #[test]
    fn writes_only_the_values() {
        let params = parse(SOURCE);
        let changes = [(find(&params, "width"), "100".into()), (find(&params, "label"), "\"新\"".into())];
        let expected = SOURCE.replace("width = 60;", "width = 100;").replace(r#""a;\"b\"""#, "\"新\"");
        assert_eq!(apply(SOURCE, &changes), expected);
    }
}
