//! `/params`、`/paramsWithoutShot`：调模型的参数。尺寸、选项和开关先在面板里改好，确定后再写进文件；
//! 前一个写完还会截图。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use crossterm::style::Color;
use innotitan_core::customizer::{self, Kind, Param};

use super::app::{edit, step};
use super::editor::Editor;
use super::text::{Line, bold, colored, dim, line_width, plain, text_width, wrap};

/// 最多同时显示几个参数。
const MAX_ROWS: usize = 10;

/// 一个文件改动前后的内容。
pub struct Edited {
    pub path: String,
    pub before: String,
    pub after: String,
}

/// 一次要写进项目的改动。
pub struct Change {
    pub target: String,
    pub files: Vec<Edited>,
    /// 每项一行，如“宽度：60 mm → 80 mm”。
    pub summary: Vec<String>,
}

pub enum Outcome {
    Open,
    Close,
    Apply,
}

pub struct Panel {
    target: String,
    /// 渲染目标，多文件模型再加上共用参数文件：路径和内容。
    files: Vec<(String, String)>,
    params: Vec<Param>,
    /// 每个参数在 `files` 的哪一个里。
    owners: Vec<usize>,
    /// 改过的值，和 `params` 一一对应。
    values: Vec<String>,
    selected: usize,
    typing: Option<Editor>,
    error: Option<String>,
    /// 应用之后截图。
    pub shot: bool,
}

impl Panel {
    /// 没有可调的参数时返回 `None`。
    pub fn new(target: String, files: Vec<(String, String)>, shot: bool) -> Option<Self> {
        let found = files.iter().enumerate().flat_map(|(owner, (_, source))| customizer::parse(source).into_iter().map(move |param| (owner, param)));
        let (owners, params): (Vec<usize>, Vec<Param>) = found.unzip();
        let values = params.iter().map(|param| param.raw.clone()).collect();
        (!params.is_empty()).then_some(Self { target, files, params, owners, values, selected: 0, typing: None, error: None, shot })
    }

    /// `/params width=80 lid=false`：值里可以有空格。
    pub fn assign(&mut self, text: &str) -> Result<(), String> {
        let mut pairs: Vec<(&str, String)> = Vec::new();
        for word in text.split_whitespace() {
            let named = word.split_once('=').filter(|(name, _)| self.params.iter().any(|param| param.name == *name));
            match (named, pairs.last_mut()) {
                (Some((name, value)), _) => pairs.push((name, value.to_string())),
                (None, Some((_, value))) if !word.contains('=') => {
                    value.push(' ');
                    value.push_str(word);
                }
                _ => {
                    let names: Vec<_> = self.params.iter().map(|param| param.name.as_str()).collect();
                    return Err(format!("不认识 {word}。写成 /params 名称=值，可调的有：{}", names.join("、")));
                }
            }
        }
        for (name, value) in pairs {
            let Some(index) = self.params.iter().position(|param| param.name == name) else { continue };
            self.values[index] = self.params[index].accept(&value)?;
        }
        Ok(())
    }

    /// 没有改动时返回 `None`。
    pub fn change(&self) -> Option<Change> {
        let changed: Vec<(usize, &Param, &String)> =
            self.owners.iter().zip(&self.params).zip(&self.values).filter(|((_, param), value)| param.raw != **value).map(|((o, p), v)| (*o, p, v)).collect();
        if changed.is_empty() {
            return None;
        }
        let summary = changed
            .iter()
            .map(|(_, param, value)| format!("{}：{} → {}", title(param), param.show(&param.raw), param.show(value)))
            .collect();
        let edited = |(owner, (path, before)): (usize, &(String, String))| {
            let own: Vec<(&Param, String)> = changed.iter().filter(|(o, ..)| *o == owner).map(|(_, param, value)| (*param, (*value).clone())).collect();
            (!own.is_empty()).then(|| Edited { path: path.clone(), before: before.clone(), after: customizer::apply(before, &own) })
        };
        Some(Change { target: self.target.clone(), files: self.files.iter().enumerate().filter_map(edited).collect(), summary })
    }

    pub fn paste(&mut self, text: &str) {
        if let Some(typing) = &mut self.typing {
            typing.insert(&text.replace(['\r', '\n'], " "));
        }
    }

    pub fn key(&mut self, key: KeyEvent, width: usize) -> Outcome {
        self.error = None;
        let (param, value) = (&self.params[self.selected], &mut self.values[self.selected]);
        if let Some(typing) = &mut self.typing {
            match key.code {
                KeyCode::Esc => self.typing = None,
                KeyCode::Enter => match param.accept(typing.text()) {
                    Ok(accepted) => {
                        *value = accepted;
                        self.typing = None;
                    }
                    Err(error) => self.error = Some(error),
                },
                _ => edit(typing, key, width),
            }
            return Outcome::Open;
        }
        if step(&mut self.selected, self.params.len(), key.code) {
            return Outcome::Open;
        }
        let many: i32 = if key.modifiers.contains(KeyModifiers::SHIFT) { 10 } else { 1 };
        let cycles = matches!(param.kind, Kind::Choice(_) | Kind::Switch);
        let steps = match key.code {
            KeyCode::Left => -many,
            KeyCode::Right => many,
            KeyCode::Char(' ') if cycles => 1,
            KeyCode::Esc => return Outcome::Close,
            KeyCode::Enter => return Outcome::Apply,
            // 直接打字就是填新值；退格接着改原来的值。
            KeyCode::Char(_) if !cycles && !key.modifiers.contains(KeyModifiers::CONTROL) => {
                let mut typing = Editor::default();
                edit(&mut typing, key, width);
                self.typing = Some(typing);
                return Outcome::Open;
            }
            KeyCode::Backspace if !cycles => {
                let mut typing = Editor::default();
                typing.insert(&param.editable(value));
                self.typing = Some(typing);
                return Outcome::Open;
            }
            _ => return Outcome::Open,
        };
        // 选项和开关一次只换一个。
        match param.adjust(value, if cycles { steps.signum() } else { steps }) {
            Some(next) => *value = next,
            None => self.error = Some("这个参数直接输入新值，或按退格修改原来的值".into()),
        }
        Outcome::Open
    }

    pub fn view(&self, width: usize, out: &mut Vec<Line>, cursor: &mut Option<(usize, usize)>) {
        out.push(vec![bold("调参数"), dim(format!("  {}", self.target))]);
        let first = (self.selected + 1).saturating_sub(MAX_ROWS);
        let shown = first..self.params.len().min(first + MAX_ROWS);
        let column = self.params.iter().map(|param| text_width(&title(param))).max().unwrap_or(0).min(width / 2);
        for index in shown.clone() {
            let (param, value) = (&self.params[index], &self.values[index]);
            let group = param.group.as_deref();
            if let Some(group) = group.filter(|_| index == first || group != self.params[index - 1].group.as_deref()) {
                out.push(vec![dim(group)]);
            }
            let active = index == self.selected;
            let name = title(param);
            let name = format!("{name}{}  ", " ".repeat(column.saturating_sub(text_width(&name))));
            let mut line =
                if active { vec![colored("› ", Color::Cyan), colored(name, Color::Cyan)] } else { vec![plain("  "), plain(name)] };
            if active && let Some(typing) = &self.typing {
                let used = line_width(&line);
                let (texts, (row, at)) = typing.layout(width.saturating_sub(used + 1));
                *cursor = Some((out.len(), used + at));
                line.push(plain(texts[row]));
                out.push(line);
                continue;
            }
            if *value != param.raw {
                line.push(dim(format!("{} → ", param.show(&param.raw))));
                line.push(colored(param.show(value), Color::Yellow));
            } else if !matches!(param.kind, Kind::Choice(_)) {
                line.push(plain(param.show(value)));
            }
            line.extend(hint(param, value));
            out.extend(wrap(&line, width, 4));
        }
        let hidden = self.params.len() - shown.len();
        if hidden > 0 {
            out.push(vec![dim(format!("  另有 {hidden} 个，继续按 ↑↓ 查看"))]);
        }
        if let Some(error) = &self.error {
            out.push(vec![colored(error.clone(), Color::Red)]);
        }
        let keys = match (&self.typing, self.shot) {
            (Some(_), _) => "Enter 确定这一项 · Esc 不改这一项",
            (None, true) => "↑↓ 参数 · ←→ 调整或切换 · 直接输入新值 · Enter 应用并截图 · Esc 放弃",
            (None, false) => "↑↓ 参数 · ←→ 调整或切换 · 直接输入新值 · Enter 应用 · Esc 放弃",
        };
        out.push(vec![dim(keys)]);
    }
}

fn title(param: &Param) -> String {
    match &param.label {
        Some(label) => format!("{label} {}", param.name),
        None => param.name.clone(),
    }
}

/// 值后面的说明：范围，或列出所有选项、标出选中的。
fn hint(param: &Param, value: &str) -> Line {
    match &param.kind {
        Kind::Range { min, max, .. } => vec![dim(format!("  {min} – {max}"))],
        Kind::Choice(options) => {
            let current = param.show(value);
            let changed = value != param.raw;
            let mut line = if changed { vec![plain("  ")] } else { Vec::new() };
            for (index, (_, label)) in options.iter().enumerate() {
                if index > 0 {
                    line.push(dim(" / "));
                }
                line.push(if *label == current { bold(label.clone()) } else { dim(label.clone()) });
            }
            line
        }
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parameters_go_back_to_the_file_they_came_from() {
        let files = vec![
            ("main.scad".to_string(), "mode = \"assembly\"; // [assembly, parts]\ninclude <params.scad>\n".to_string()),
            ("params.scad".to_string(), "w = 40; // [30:80]\nwall = 2;\n".to_string()),
        ];
        let mut panel = Panel::new("main.scad".into(), files, false).unwrap();
        panel.assign("w=60").unwrap();
        let change = panel.change().unwrap();
        assert_eq!((change.target.as_str(), change.files.len()), ("main.scad", 1));
        assert_eq!((change.files[0].path.as_str(), change.files[0].after.as_str()), ("params.scad", "w = 60; // [30:80]\nwall = 2;\n"));
        panel.assign("mode=parts wall=3").unwrap();
        let after: Vec<String> = panel.change().unwrap().files.into_iter().map(|f| f.after).collect();
        assert!(after[0].starts_with("mode = \"parts\";") && after[1].contains("w = 60;") && after[1].contains("wall = 3;"), "{after:?}");
    }
}
