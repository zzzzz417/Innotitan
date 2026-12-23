//! 模型回答里常见的 Markdown：标题、列表、引用、代码块、表格、粗体和行内代码。其余原样显示。

use crossterm::style::{Color, ContentStyle, Stylize};

use super::text::{Line, bold, colored, dim, line_width, plain, styled, text_width, wrap};

const CODE: Color = Color::Cyan;

pub fn render(text: &str, width: usize) -> Vec<Line> {
    let mut out: Vec<Line> = Vec::new();
    let mut lines = text.trim_end().lines().peekable();
    let mut fence: Option<&str> = None;
    while let Some(line) = lines.next() {
        let trimmed = line.trim_start();
        if let Some(mark) = fence {
            if trimmed.starts_with(mark) {
                fence = None;
            } else {
                out.extend(wrap(&vec![plain("  "), colored(line, CODE)], width, 2));
            }
            continue;
        }
        if let Some(mark) = ["```", "~~~"].into_iter().find(|mark| trimmed.starts_with(mark)) {
            fence = Some(mark);
            continue;
        }
        if trimmed.starts_with('|') {
            let mut rows = vec![trimmed];
            while let Some(next) = lines.next_if(|next| next.trim_start().starts_with('|')) {
                rows.push(next.trim_start());
            }
            out.extend(table(&rows, width));
            continue;
        }
        let lead = line.len() - trimmed.len();
        let level = trimmed.bytes().take_while(|b| *b == b'#').count();
        if (1..=6).contains(&level) && trimmed[level..].starts_with(' ') {
            out.extend(wrap(&inline(trimmed[level..].trim(), ContentStyle::new().bold()), width, 0));
        } else if trimmed.len() >= 3 && trimmed.chars().all(|c| c == '-') {
            out.push(vec![dim("─".repeat(width.min(40)))]);
        } else if let Some(rest) = trimmed.strip_prefix('>') {
            let mut quote = vec![dim("│ ")];
            quote.extend(inline(rest.trim_start(), ContentStyle::new().dim()));
            out.extend(wrap(&quote, width, 2));
        } else if let Some((marker, rest)) = list_item(trimmed) {
            let head = format!("{}{marker} ", " ".repeat(lead));
            let indent = text_width(&head);
            let mut item = vec![plain(head)];
            item.extend(inline(rest, ContentStyle::new()));
            out.extend(wrap(&item, width, indent));
        } else {
            out.extend(wrap(&inline(line, ContentStyle::new()), width, 0));
        }
    }
    out
}

fn list_item(text: &str) -> Option<(&str, &str)> {
    if let Some(rest) = ["- ", "* ", "+ "].iter().find_map(|m| text.strip_prefix(m)) {
        return Some(("•", rest));
    }
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    let rest = text[digits..].strip_prefix(". ")?;
    (digits > 0).then(|| (&text[..digits + 1], rest))
}

/// `**粗体**` 和 `` `代码` ``；没有配对的符号原样保留。
fn inline(text: &str, base: ContentStyle) -> Line {
    let mut line = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find(['*', '`']) {
        let mark = if rest[at..].starts_with("**") {
            "**"
        } else if rest[at..].starts_with('`') {
            "`"
        } else {
            line.push(styled(&rest[..at + 1], base));
            rest = &rest[at + 1..];
            continue;
        };
        let body = &rest[at + mark.len()..];
        match body.find(mark).filter(|end| *end > 0) {
            Some(end) => {
                line.push(styled(&rest[..at], base));
                let style = if mark == "`" { base.with(CODE) } else { base.bold() };
                line.push(styled(&body[..end], style));
                rest = &body[end + mark.len()..];
            }
            None => {
                line.push(styled(&rest[..at + mark.len()], base));
                rest = body;
            }
        }
    }
    line.push(styled(rest, base));
    line.retain(|span| !span.text.is_empty());
    line
}

fn table(rows: &[&str], width: usize) -> Vec<Line> {
    let is_rule = |row: &str| row.contains('-') && row.chars().all(|c| matches!(c, '|' | '-' | ':' | ' '));
    let cells: Vec<Vec<Line>> = rows
        .iter()
        .filter(|row| !is_rule(row))
        .map(|row| {
            row.trim().trim_matches('|').split('|').map(|cell| inline(cell.trim(), ContentStyle::new())).collect()
        })
        .collect();
    let columns = cells.iter().map(Vec::len).max().unwrap_or(0);
    let widths: Vec<usize> =
        (0..columns).map(|c| cells.iter().filter_map(|row| row.get(c)).map(line_width).max().unwrap_or(0)).collect();
    if widths.iter().sum::<usize>() + columns.saturating_sub(1) * 3 > width {
        // 放不下就不对齐了，每行照常折行。
        return rows
            .iter()
            .filter(|row| !is_rule(row))
            .flat_map(|row| wrap(&inline(row, ContentStyle::new()), width, 2))
            .collect();
    }
    let mut out = Vec::new();
    for (index, row) in cells.into_iter().enumerate() {
        let mut line: Line = Vec::new();
        for (column, cell) in row.into_iter().enumerate() {
            if column > 0 {
                line.push(dim(" │ "));
            }
            let padding = widths[column] - line_width(&cell);
            if index == 0 {
                line.extend(cell.into_iter().map(|span| bold(span.text)));
            } else {
                line.extend(cell);
            }
            line.push(plain(" ".repeat(padding)));
        }
        out.push(line);
        if index == 0 {
            out.push(vec![dim(widths.iter().map(|w| "─".repeat(*w)).collect::<Vec<_>>().join("─┼─"))]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::text::to_text;
    use super::*;

    fn rendered(text: &str, width: usize) -> Vec<String> {
        render(text, width).iter().map(|line| to_text(line).trim_end().to_string()).collect()
    }

    #[test]
    fn renders_common_blocks() {
        let text = "## 尺寸\n- 孔 **6.5** mm\n1. 第一\n> 注意\n```scad\ncube([1, 2, 3]);\n```\n完成";
        assert_eq!(rendered(text, 40), ["尺寸", "• 孔 6.5 mm", "1. 第一", "│ 注意", "  cube([1, 2, 3]);", "完成"]);
    }

    #[test]
    fn keeps_unpaired_marks() {
        assert_eq!(rendered("2 * 3 ** 4 `x", 40), ["2 * 3 ** 4 `x"]);
        assert_eq!(rendered("#include <a>", 40), ["#include <a>"]);
    }

    #[test]
    fn aligns_tables_that_fit() {
        let text = "| 名称 | 值 |\n|---|---|\n| 宽 | 30 |";
        assert_eq!(rendered(text, 40), ["名称 │ 值", "─────┼───", "宽   │ 30"]);
        assert!(rendered(text, 8).iter().all(|row| text_width(row) <= 8));
    }
}
