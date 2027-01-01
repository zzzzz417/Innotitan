//! 记录里的内容块：用户的话、回答、工具调用、统计。

use crossterm::style::{Color, ContentStyle, Stylize};
use innotitan_core::protocol::{AskAnswer, AskQuestion, Item, ToolCallStatus, Usage};
use innotitan_core::tools::{ask_user, vision, web_search};
use serde_json::Value;

use super::text::{Line, bold, colored, dim, plain, styled, wrap};
use crate::common::truncate;

/// 改动对比最多显示几行。
const MAX_DIFF_LINES: usize = 12;
/// 用户的话最多显示几行，长的多半是粘贴的。
const MAX_USER_LINES: usize = 10;

pub fn user(text: &str, images: usize, width: usize) -> Vec<Line> {
    let mut out = Vec::new();
    for (index, line) in text.trim_end().lines().enumerate() {
        let mark = if index == 0 { "› " } else { "  " };
        out.extend(wrap(&vec![colored(mark, Color::Cyan), bold(line)], width, 2));
    }
    let hidden = out.len().saturating_sub(MAX_USER_LINES);
    if hidden > 1 {
        out.truncate(MAX_USER_LINES);
        out.push(vec![dim(format!("  …另 {hidden} 行"))]);
    }
    if images > 0 {
        out.push(vec![dim(format!("  附 {images} 张参考图"))]);
    }
    out
}

pub fn note(text: &str, width: usize) -> Vec<Line> {
    text.lines().flat_map(|line| wrap(&vec![dim(line)], width, 2)).collect()
}

pub fn error(text: &str, width: usize) -> Vec<Line> {
    text.lines()
        .enumerate()
        .flat_map(|(index, line)| {
            wrap(&vec![colored(if index == 0 { "✗ " } else { "  " }, Color::Red), plain(line)], width, 2)
        })
        .collect()
}

pub fn summary(steps: usize, duration_ms: u64, usage: &Usage) -> String {
    format!(
        "完成 · {steps} 步 · {:.1} 秒 · 输入 {}（缓存 {}）· 输出 {}",
        duration_ms as f64 / 1000.0,
        tokens(usage.input_tokens),
        tokens(usage.cached_input_tokens),
        tokens(usage.output_tokens)
    )
}

fn tokens(count: u64) -> String {
    if count < 1000 { count.to_string() } else { format!("{:.1}k", count as f64 / 1000.0) }
}

pub fn answer_text<'a>(question: &'a AskQuestion, answer: &'a AskAnswer) -> &'a str {
    match answer {
        AskAnswer::Option { index } => question.options.get(*index).map_or("", |o| o.label.as_str()),
        AskAnswer::Custom { text } => text,
        AskAnswer::Skipped => "（跳过，用推荐项）",
    }
}

pub fn answers(questions: &[AskQuestion], answers: &[AskAnswer], width: usize) -> Vec<Line> {
    questions
        .iter()
        .zip(answers)
        .flat_map(|(question, answer)| {
            let answer = answer_text(question, answer);
            wrap(&vec![colored("? ", Color::Cyan), plain(format!("{}：", question.header)), bold(answer)], width, 2)
        })
        .collect()
}

/// 工具名和主要参数的一句话说明。
pub fn tool_label(name: &str, arguments: &str) -> String {
    let title = match name {
        "get_project_context" => "查看项目",
        "list_folder_contents" => "列目录",
        "read_file" => "读",
        "create_file" => "新建",
        "apply_edit" => "修改",
        "replace_file" => "重写",
        "set_render_target" => "切换渲染目标",
        "rename_project" => "改项目名",
        "get_diagnostics" => "检查编译",
        "inspect_geometry" => "检查几何",
        "get_preview_screenshot" => "截图",
        "get_orthographic_views" => "三视图",
        "get_section_view" => "剖面图",
        "simulate" => "仿真",
        "list_materials" => "查材料",
        "update_design_state" => "记录设计",
        "outline_assembly" => "定总体方案",
        "plan_parts" => "定零件计划",
        "build_part" => "做零件",
        "install_group" => "装入部件",
        "set_acceptance" => "定验收数字",
        "final_check" => "收尾验收",
        "review_details" => "审查细节",
        "set_measurement_unit" => "设置单位",
        "analyze_reference_images" => "分析参考图",
        "compare_reference_to_render" => "对比参考图",
        web_search::NAME => "联网搜索",
        ask_user::NAME => "提问",
        other => other,
    };
    let value: Value = serde_json::from_str(arguments).unwrap_or_default();
    let detail =
        ["file_path", "path", "name", "unit", "query", "view", "axis"].iter().find_map(|key| value[*key].as_str());
    match detail {
        Some(detail) => format!("{title} {}", truncate(detail, 80)),
        None => title.to_string(),
    }
}

/// 完成的工具调用：一行标题，下面是改动对比或结果的第一行。
pub fn tool(item: &Item, width: usize) -> Vec<Line> {
    let Item::ToolCall { name, arguments, output, status, images, .. } = item else { return Vec::new() };
    let failed = *status == ToolCallStatus::Failed;
    let mut title = vec![colored("● ", if failed { Color::Red } else { Color::Green }), plain(tool_label(name, arguments))];
    if !images.is_empty() {
        title.push(dim(format!("（{} 张图片）", images.len())));
    }
    let mut out = wrap(&title, width, 2);
    let output = output.as_deref().unwrap_or_default();
    let lines: Vec<&str> = output.lines().filter(|line| !line.trim().is_empty()).collect();
    if failed {
        for line in lines.iter().take(4) {
            out.extend(wrap(&vec![plain("  "), colored(truncate(line, 300), Color::Red)], width, 4));
        }
        return out;
    }
    let value: Value = serde_json::from_str(arguments).unwrap_or_default();
    match name.as_str() {
        "apply_edit" => {
            out.extend(diff(value["old_string"].as_str().unwrap_or(""), value["new_string"].as_str().unwrap_or(""), width));
        }
        "replace_file" | "create_file" => {
            let content = value["new_content"].as_str().or(value["content"].as_str()).unwrap_or("");
            out.push(vec![dim(format!("  {} 行", content.lines().count()))]);
        }
        web_search::NAME => {
            let result: Value = serde_json::from_str(output).unwrap_or_default();
            for source in result["sources"].as_array().into_iter().flatten().take(3) {
                let url = truncate(source["url"].as_str().unwrap_or(""), 160);
                out.extend(wrap(&vec![dim(format!("  {url}"))], width, 2));
            }
        }
        _ if vision::NAMES.contains(&name.as_str()) && output.contains(vision::SAVED_TO) => {
            let path = output.rsplit_once(vision::SAVED_TO).map_or("", |(_, path)| path);
            out.extend(wrap(&vec![dim(format!("  {path}"))], width, 2));
        }
        _ => {
            if let Some(first) = lines.first() {
                let more = if lines.len() > 1 { format!("（另 {} 行）", lines.len() - 1) } else { String::new() };
                out.extend(wrap(&vec![dim(format!("  {}{more}", truncate(first, 160)))], width, 2));
            }
        }
    }
    out
}

/// 去掉首尾相同的行，剩下的先删后加。
fn diff(old: &str, new: &str, width: usize) -> Vec<Line> {
    let (old, new): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
    let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    let changes: Vec<Line> = [("-", Color::Red, &old[head..old.len() - tail]), ("+", Color::Green, &new[head..new.len() - tail])]
        .into_iter()
        .flat_map(|(mark, color, lines)| {
            lines.iter().map(move |line| vec![styled(format!("  {mark} {line}"), ContentStyle::new().with(color))])
        })
        .collect();
    let hidden = changes.len().saturating_sub(MAX_DIFF_LINES);
    let mut out: Vec<Line> = changes.iter().take(MAX_DIFF_LINES).flat_map(|line| wrap(line, width, 4)).collect();
    if hidden > 0 {
        out.push(vec![dim(format!("  …另 {hidden} 行改动"))]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::text::to_text;
    use super::*;

    fn call(name: &str, arguments: Value, output: &str, status: ToolCallStatus) -> Vec<String> {
        let item = Item::ToolCall {
            id: "i".into(),
            call_id: "c".into(),
            name: name.into(),
            arguments: arguments.to_string(),
            output: Some(output.into()),
            status,
            images: vec![],
        };
        tool(&item, 60).iter().map(to_text).collect()
    }

    #[test]
    fn edits_show_only_changed_lines() {
        let arguments = serde_json::json!({
            "file_path": "main.scad", "old_string": "a = 1;\nb = 2;\nc = 3;", "new_string": "a = 1;\nb = 5;\nc = 3;"
        });
        assert_eq!(
            call("apply_edit", arguments, "ok", ToolCallStatus::Completed),
            ["● 修改 main.scad", "  - b = 2;", "  + b = 5;"]
        );
    }

    #[test]
    fn failures_show_the_reason() {
        let lines = call("get_diagnostics", serde_json::json!({}), "❌ 编译失败\n\nline 3", ToolCallStatus::Failed);
        assert_eq!(lines, ["● 检查编译", "  ❌ 编译失败", "  line 3"]);
    }
}
