//! 带样式的文字行：清洗、宽度计算、折行。中文和表情按两格算。

use crossterm::style::{Color, ContentStyle, Stylize};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

#[derive(Debug, Clone, PartialEq)]
pub struct Span {
    pub text: String,
    pub style: ContentStyle,
}

pub type Line = Vec<Span>;

pub fn styled(text: impl AsRef<str>, style: ContentStyle) -> Span {
    Span { text: clean(text.as_ref()), style }
}

pub fn plain(text: impl AsRef<str>) -> Span {
    styled(text, ContentStyle::new())
}

pub fn dim(text: impl AsRef<str>) -> Span {
    styled(text, ContentStyle::new().dim())
}

pub fn bold(text: impl AsRef<str>) -> Span {
    styled(text, ContentStyle::new().bold())
}

pub fn colored(text: impl AsRef<str>, color: Color) -> Span {
    styled(text, ContentStyle::new().with(color))
}

/// 去掉控制字符：模型和文件里的内容不能带着转义序列操纵终端。
fn clean(text: &str) -> String {
    text.replace('\t', "    ").chars().filter(|c| !c.is_control()).collect()
}

pub fn text_width(text: &str) -> usize {
    text.width()
}

pub fn line_width(line: &Line) -> usize {
    line.iter().map(|span| text_width(&span.text)).sum()
}

struct Cell<'a> {
    text: &'a str,
    style: ContentStyle,
    width: usize,
}

fn cells(line: &Line) -> Vec<Cell<'_>> {
    line.iter()
        .flat_map(|span| {
            span.text.graphemes(true).map(|text| Cell { text, style: span.style, width: text_width(text) })
        })
        .collect()
}

fn join(cells: &[Cell<'_>]) -> Line {
    let mut line: Line = Vec::new();
    for cell in cells {
        match line.last_mut() {
            Some(last) if last.style == cell.style => last.text.push_str(cell.text),
            _ => line.push(Span { text: cell.text.to_string(), style: cell.style }),
        }
    }
    line
}

/// 折行：西文在空格处断，中文任意字间可断，断不开的长词硬断。续行缩进 `indent` 格。
pub fn wrap(line: &Line, width: usize, indent: usize) -> Vec<Line> {
    let cells = cells(line);
    let width = width.max(2);
    let indent = if indent + 2 > width { 0 } else { indent };
    let mut rows = Vec::new();
    let mut start = 0;
    loop {
        let room = if start == 0 { width } else { width - indent };
        let (mut end, mut used, mut break_at) = (start, 0, None);
        while end < cells.len() && used + cells[end].width <= room {
            used += cells[end].width;
            end += 1;
            let wide = |index: usize| cells.get(index).is_some_and(|c| c.width > 1);
            if cells[end - 1].text == " " || wide(end - 1) || wide(end) {
                break_at = Some(end);
            }
        }
        let done = end == cells.len();
        if !done {
            // 刚好在空格前放满：就在这里断。
            if cells[end].text != " " {
                end = break_at.unwrap_or(end);
            }
            end = end.max(start + 1);
        }
        let mut row = join(&cells[start..end]);
        if start > 0 && indent > 0 {
            row.insert(0, plain(" ".repeat(indent)));
        }
        rows.push(row);
        if done {
            return rows;
        }
        start = end;
        while cells.get(start).is_some_and(|c| c.text == " ") {
            start += 1;
        }
        if start == cells.len() {
            return rows;
        }
    }
}

/// 截成一行，放不下时以 … 结尾。
pub fn fit(line: &Line, width: usize) -> Line {
    if line_width(line) <= width {
        return line.clone();
    }
    let cells = cells(line);
    let (mut end, mut used) = (0, 0);
    while end < cells.len() && used + cells[end].width < width {
        used += cells[end].width;
        end += 1;
    }
    let mut row = join(&cells[..end]);
    row.push(dim("…"));
    row
}

#[cfg(test)]
pub fn to_text(line: &Line) -> String {
    line.iter().map(|span| span.text.as_str()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wrapped(text: &str, width: usize, indent: usize) -> Vec<String> {
        wrap(&vec![plain(text)], width, indent).iter().map(to_text).collect()
    }

    #[test]
    fn wraps_words_and_chinese() {
        assert_eq!(wrapped("hello big world", 9, 0), ["hello big", "world"]);
        assert_eq!(wrapped("做一个方板子", 6, 0), ["做一个", "方板子"]);
        assert_eq!(wrapped("abcdefgh", 3, 0), ["abc", "def", "gh"]);
        assert_eq!(wrapped("- one two", 6, 2), ["- one ", "  two"]);
        assert_eq!(wrapped("", 10, 0), [""]);
        for row in wrapped("孔径 6.5mm，wall thickness 2mm 👩‍👩‍👧 ok", 7, 2) {
            assert!(text_width(&row) <= 7, "{row:?}");
        }
    }

    #[test]
    fn strips_escape_sequences_and_truncates() {
        assert_eq!(plain("a\x1b[2Jb\r\n\tc").text, "a[2Jb    c");
        assert_eq!(to_text(&fit(&vec![plain("一二三四")], 5)), "一二…");
        assert_eq!(to_text(&fit(&vec![plain("abc")], 3)), "abc");
    }
}
