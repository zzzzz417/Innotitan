//! 逐字节增量解析 Server-Sent Events。
//!
//! 只处理后端会发的部分：`event:`、`data:` 和注释行（`:` 开头，后端用它保活和
//! 宣告 fallback）。`id:`、`retry:` 忽略。

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SseFrame {
    Event { event: Option<String>, data: String },
    /// `: ...` 注释行，去掉冒号和一个前导空格。
    Comment(String),
}

#[derive(Default)]
pub struct SseParser {
    buffer: Vec<u8>,
    event: Option<String>,
    data: Vec<String>,
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// 送入一段字节，返回其中已完整的帧。
    pub fn push(&mut self, chunk: &[u8]) -> Vec<SseFrame> {
        self.buffer.extend_from_slice(chunk);
        let mut frames = Vec::new();
        while let Some(pos) = self.buffer.iter().position(|&b| b == b'\n') {
            let mut line: Vec<u8> = self.buffer.drain(..=pos).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let line = String::from_utf8_lossy(&line).into_owned();
            self.handle_line(&line, &mut frames);
        }
        frames
    }

    /// 流结束：没有以空行收尾的最后一个事件也要交出去。
    pub fn finish(&mut self) -> Vec<SseFrame> {
        let mut frames = Vec::new();
        if !self.buffer.is_empty() {
            let rest = std::mem::take(&mut self.buffer);
            let line = String::from_utf8_lossy(&rest).trim_end_matches('\r').to_string();
            self.handle_line(&line, &mut frames);
        }
        self.dispatch(&mut frames);
        frames
    }

    fn handle_line(&mut self, line: &str, frames: &mut Vec<SseFrame>) {
        if line.is_empty() {
            self.dispatch(frames);
            return;
        }
        if let Some(comment) = line.strip_prefix(':') {
            frames.push(SseFrame::Comment(
                comment.strip_prefix(' ').unwrap_or(comment).to_string(),
            ));
            return;
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line, ""),
        };
        match field {
            "event" => self.event = Some(value.to_string()),
            "data" => self.data.push(value.to_string()),
            _ => {}
        }
    }

    fn dispatch(&mut self, frames: &mut Vec<SseFrame>) {
        if self.data.is_empty() {
            self.event = None;
            return;
        }
        frames.push(SseFrame::Event {
            event: self.event.take(),
            data: std::mem::take(&mut self.data).join("\n"),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_events_split_across_chunks() {
        let mut parser = SseParser::new();
        let mut frames = parser.push(b": keepalive\n\nevent: response.created\nda");
        frames.extend(parser.push(b"ta: {\"a\":1}\r\n\r\ndata: x\ndata: y\n\n"));
        assert_eq!(
            frames,
            vec![
                SseFrame::Comment("keepalive".into()),
                SseFrame::Event { event: Some("response.created".into()), data: "{\"a\":1}".into() },
                SseFrame::Event { event: None, data: "x\ny".into() },
            ]
        );
    }

    #[test]
    fn finish_flushes_unterminated_event() {
        let mut parser = SseParser::new();
        assert!(parser.push(b"data: [DONE]").is_empty());
        assert_eq!(
            parser.finish(),
            vec![SseFrame::Event { event: None, data: "[DONE]".into() }]
        );
    }

    #[test]
    fn utf8_split_inside_line_is_preserved() {
        let text = "data: 你好\n\n".as_bytes();
        let mut parser = SseParser::new();
        let mut frames = parser.push(&text[..8]);
        frames.extend(parser.push(&text[8..]));
        assert_eq!(frames, vec![SseFrame::Event { event: None, data: "你好".into() }]);
    }
}
