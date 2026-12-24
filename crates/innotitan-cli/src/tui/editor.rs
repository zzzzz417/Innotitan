//! 多行输入框：光标移动、删除、历史、长粘贴的折叠。光标按字素移动，折行按显示宽度。

use unicode_segmentation::UnicodeSegmentation;

use super::text::text_width;

/// 粘贴的内容超过这么多行或字，就折叠成一个占位符。
const FOLD_LINES: usize = 8;
const FOLD_CHARS: usize = 800;

#[derive(Default)]
pub struct Editor {
    text: String,
    /// 字节位置，总在字素边界上。
    cursor: usize,
    history: Vec<String>,
    /// 正在看第几条历史，以及开始翻之前的草稿。
    browsing: Option<(usize, String)>,
    /// 折叠过的粘贴：（占位符，原文）。翻历史还会用到，所以一直留着。图片的占位符原文就是它自己。
    folded: Vec<(String, String)>,
    /// 折叠过几段文字，用来编号。
    pastes: usize,
}

/// 换行统一成 `\n`，去掉其他控制字符。
fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\t', "    ")
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .collect()
}

impl Editor {
    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn cursor(&self) -> usize {
        self.cursor
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    pub fn set(&mut self, text: impl Into<String>) {
        self.text = text.into();
        self.cursor = self.text.len();
        self.browsing = None;
    }

    pub fn take(&mut self) -> String {
        self.cursor = 0;
        self.browsing = None;
        std::mem::take(&mut self.text)
    }

    /// 记进历史，↑ 可以翻出来。
    pub fn remember(&mut self, text: &str) {
        if !text.is_empty() && self.history.last().map(String::as_str) != Some(text) {
            self.history.push(text.to_string());
        }
    }

    pub fn insert(&mut self, text: &str) {
        let text = normalize(text);
        self.text.insert_str(self.cursor, &text);
        self.cursor += text.len();
        self.browsing = None;
    }

    /// 粘贴：长的折叠成占位符。
    pub fn paste(&mut self, text: &str) {
        let text = self.fold(text);
        self.insert(&text);
    }

    /// 太长时返回占位符，原文记下来；不长就原样返回。
    pub fn fold(&mut self, text: &str) -> String {
        let text = normalize(text);
        let (lines, chars) = (text.trim_end().lines().count(), text.chars().count());
        if lines <= FOLD_LINES && chars <= FOLD_CHARS {
            return text;
        }
        let size = if lines > 1 { format!("{lines} 行") } else { format!("{chars} 字") };
        self.pastes += 1;
        let mark = format!("[粘贴 #{}，{size}]", self.pastes);
        self.folded.push((mark.clone(), text));
        mark
    }

    /// 在光标处插入一个占位符，和折叠的粘贴一样是一个整体，发送时原样保留。
    pub fn insert_mark(&mut self, mark: &str) {
        self.folded.push((mark.to_string(), mark.to_string()));
        self.insert(mark);
    }

    /// 把占位符换回原文。
    pub fn unfold(&self, text: &str) -> String {
        let mut out = String::new();
        let mut rest = text;
        // 从左到右只走一遍，原文里碰巧有占位符也不会再换。
        while let Some((at, (mark, content))) =
            self.folded.iter().filter_map(|fold| Some((rest.find(&fold.0)?, fold))).min_by_key(|(at, _)| *at)
        {
            out.push_str(&rest[..at]);
            out.push_str(content);
            rest = &rest[at + mark.len()..];
        }
        out + rest
    }

    /// 位置落在占位符中间时，返回它的首尾。占位符是一个整体，光标不能停在里面。
    fn inside_fold(&self, position: usize) -> Option<(usize, usize)> {
        self.folded
            .iter()
            .flat_map(|(mark, _)| self.text.match_indices(mark.as_str()))
            .map(|(start, mark)| (start, start + mark.len()))
            .find(|(start, end)| *start < position && position < *end)
    }

    fn before_fold(&self, position: usize) -> usize {
        self.inside_fold(position).map_or(position, |(start, _)| start)
    }

    fn after_fold(&self, position: usize) -> usize {
        self.inside_fold(position).map_or(position, |(_, end)| end)
    }

    /// 把 `from` 到光标之间的内容换成 `text`。
    pub fn replace_before_cursor(&mut self, from: usize, text: &str) {
        self.text.replace_range(from..self.cursor, "");
        self.cursor = from;
        self.insert(text);
    }

    fn previous(&self) -> usize {
        self.before_fold(self.text[..self.cursor].grapheme_indices(true).next_back().map_or(0, |(index, _)| index))
    }

    fn next(&self) -> usize {
        self.after_fold(self.text[self.cursor..].graphemes(true).next().map_or(self.cursor, |g| self.cursor + g.len()))
    }

    fn word_start(&self) -> usize {
        let start = self.text[..self.cursor]
            .split_word_bound_indices()
            .rfind(|(_, word)| !word.trim().is_empty())
            .map_or(0, |(index, _)| index);
        self.before_fold(start)
    }

    fn word_end(&self) -> usize {
        let end = self.text[self.cursor..]
            .split_word_bound_indices()
            .find(|(_, word)| !word.trim().is_empty())
            .map_or(self.text.len(), |(index, word)| self.cursor + index + word.len());
        self.after_fold(end)
    }

    fn line_start(&self) -> usize {
        self.text[..self.cursor].rfind('\n').map_or(0, |index| index + 1)
    }

    fn line_end(&self) -> usize {
        self.text[self.cursor..].find('\n').map_or(self.text.len(), |index| self.cursor + index)
    }

    pub fn left(&mut self) {
        self.cursor = self.previous();
    }

    pub fn right(&mut self) {
        self.cursor = self.next();
    }

    pub fn word_left(&mut self) {
        self.cursor = self.word_start();
    }

    pub fn word_right(&mut self) {
        self.cursor = self.word_end();
    }

    pub fn home(&mut self) {
        self.cursor = self.line_start();
    }

    pub fn end(&mut self) {
        self.cursor = self.line_end();
    }

    fn remove(&mut self, from: usize, to: usize) {
        self.text.replace_range(from..to, "");
        self.cursor = from;
        self.browsing = None;
    }

    pub fn backspace(&mut self) {
        self.remove(self.previous(), self.cursor);
    }

    pub fn delete(&mut self) {
        self.remove(self.cursor, self.next());
    }

    pub fn delete_word(&mut self) {
        self.remove(self.word_start(), self.cursor);
    }

    pub fn delete_to_start(&mut self) {
        self.remove(self.line_start(), self.cursor);
    }

    pub fn delete_to_end(&mut self) {
        self.remove(self.cursor, self.line_end());
    }

    /// 折行后每一行的字节范围。
    fn rows(&self, width: usize) -> Vec<(usize, usize)> {
        let mut rows = Vec::new();
        let (mut start, mut used) = (0, 0);
        for (index, grapheme) in self.text.grapheme_indices(true) {
            if grapheme == "\n" {
                rows.push((start, index));
                (start, used) = (index + 1, 0);
                continue;
            }
            let size = text_width(grapheme);
            if used + size > width.max(2) {
                rows.push((start, index));
                (start, used) = (index, 0);
            }
            used += size;
        }
        rows.push((start, self.text.len()));
        rows
    }

    /// 每行文字，以及光标的（行，列）。
    pub fn layout(&self, width: usize) -> (Vec<&str>, (usize, usize)) {
        let rows = self.rows(width);
        let row = rows.iter().rposition(|(start, _)| *start <= self.cursor).unwrap_or(0);
        let column = text_width(&self.text[rows[row].0..self.cursor]);
        (rows.into_iter().map(|(start, end)| &self.text[start..end]).collect(), (row, column))
    }

    fn move_to(&mut self, row: (usize, usize), column: usize) {
        let mut used = 0;
        self.cursor = row.1;
        for (index, grapheme) in self.text[row.0..row.1].grapheme_indices(true) {
            if used >= column {
                self.cursor = row.0 + index;
                break;
            }
            used += text_width(grapheme);
        }
        self.cursor = self.after_fold(self.cursor);
    }

    /// 上移一行；已经在第一行时翻上一条历史。
    pub fn up(&mut self, width: usize) {
        let (row, column) = self.layout(width).1;
        if row > 0 {
            return self.move_to(self.rows(width)[row - 1], column);
        }
        let index = self.browsing.as_ref().map_or(self.history.len(), |(index, _)| *index);
        if index > 0 {
            let draft = self.browsing.take().map_or_else(|| self.text.clone(), |(_, draft)| draft);
            self.set(self.history[index - 1].clone());
            self.browsing = Some((index - 1, draft));
        }
    }

    pub fn down(&mut self, width: usize) {
        let (row, column) = self.layout(width).1;
        let rows = self.rows(width);
        if row + 1 < rows.len() {
            return self.move_to(rows[row + 1], column);
        }
        if let Some((index, draft)) = self.browsing.take() {
            if index + 1 < self.history.len() {
                self.set(self.history[index + 1].clone());
                self.browsing = Some((index + 1, draft));
            } else {
                self.set(draft);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_by_grapheme_and_word() {
        let mut editor = Editor::default();
        editor.insert("孔 6.5mm👩‍👩‍👧");
        editor.backspace();
        assert_eq!(editor.text(), "孔 6.5mm");
        editor.home();
        editor.right();
        editor.insert("径");
        assert_eq!(editor.text(), "孔径 6.5mm");
        editor.end();
        editor.insert(" plate");
        editor.delete_word();
        assert_eq!(editor.text(), "孔径 6.5mm ");
        editor.delete_to_start();
        assert!(editor.is_empty());
        editor.insert("a\x1b\r\nb");
        assert_eq!(editor.text(), "a\nb");
    }

    #[test]
    fn wraps_and_moves_between_rows() {
        let mut editor = Editor::default();
        editor.insert("一二三\nab");
        assert_eq!(editor.layout(4), (vec!["一二", "三", "ab"], (2, 2)));
        editor.up(4);
        assert_eq!(editor.layout(4).1, (1, 2));
        editor.up(4);
        assert_eq!(editor.layout(4).1, (0, 2));
        editor.down(4);
        editor.insert("x");
        assert_eq!(editor.text(), "一二三x\nab");
    }

    #[test]
    fn long_pastes_fold_into_one_unit() {
        let long = (1..=20).map(|n| n.to_string()).collect::<Vec<_>>().join("\r\n");
        let mut editor = Editor::default();
        editor.insert("看");
        editor.paste(&long);
        editor.insert("完");
        assert_eq!(editor.text(), "看[粘贴 #1，20 行]完");
        assert_eq!(editor.unfold(editor.text()), format!("看{}完", long.replace("\r\n", "\n")));
        // 光标一步跨过去，退格一次删掉。
        editor.left();
        editor.left();
        assert_eq!(editor.cursor(), "看".len());
        editor.word_right();
        editor.backspace();
        assert_eq!(editor.text(), "看完");

        editor.paste("短的\n两行");
        assert_eq!(editor.text(), "看短的\n两行完");
        assert_eq!(editor.fold(&"字".repeat(801)), "[粘贴 #2，801 字]");
        // 原文里有占位符的样子也不会被再换一次。
        let tricky = format!("[粘贴 #1，20 行]{}", "\n".repeat(20)) + "x";
        let mark = editor.fold(&tricky);
        assert_eq!(editor.unfold(&mark), tricky);
    }

    #[test]
    fn marks_are_one_unit_and_stay_as_they_are() {
        let mut editor = Editor::default();
        editor.insert("照");
        editor.insert_mark("[image#1]");
        editor.insert("做");
        assert_eq!(editor.unfold(editor.text()), "照[image#1]做");
        assert_eq!(editor.fold(&"字".repeat(801)), "[粘贴 #1，801 字]");
        editor.left();
        editor.backspace();
        assert_eq!(editor.text(), "照做");
    }

    #[test]
    fn browses_history_and_returns_to_the_draft() {
        let mut editor = Editor::default();
        editor.remember("一");
        editor.remember("二");
        editor.insert("草稿");
        editor.up(20);
        assert_eq!(editor.text(), "二");
        editor.up(20);
        editor.up(20);
        assert_eq!(editor.text(), "一");
        editor.down(20);
        editor.down(20);
        assert_eq!(editor.text(), "草稿");
    }
}
