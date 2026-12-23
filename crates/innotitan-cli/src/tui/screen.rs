//! 终端输出：占满备用屏幕，每一帧只重写变了的行。退出后终端原来的内容还在。

use std::io::{self, Write};

use crossterm::cursor::{Hide, MoveTo, Show};
use crossterm::event::{
    DisableBracketedPaste, DisableMouseCapture, EnableBracketedPaste, KeyboardEnhancementFlags,
    PopKeyboardEnhancementFlags, PushKeyboardEnhancementFlags,
};
use crossterm::style::{PrintStyledContent, StyledContent};
use crossterm::terminal::{
    self, BeginSynchronizedUpdate, Clear, ClearType, EndSynchronizedUpdate, EnterAlternateScreen, LeaveAlternateScreen,
    disable_raw_mode, enable_raw_mode,
};
use crossterm::{execute, queue};

use super::text::{Line, fit};

/// 一帧：从第一行起的内容，和光标位置（行，列）；光标为 None 时隐藏。
pub struct Frame {
    pub lines: Vec<Line>,
    pub cursor: Option<(usize, usize)>,
}

pub struct Screen {
    width: usize,
    pub height: usize,
    /// 屏幕上现在的内容；None 表示不可信，要整屏重画。
    shown: Option<Vec<Line>>,
    enhanced: bool,
}

impl Screen {
    pub fn open() -> io::Result<Self> {
        let hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            restore();
            hook(info);
        }));
        let (width, height) = terminal::size()?;
        enable_raw_mode()?;
        // 支持的终端里，这样才能分清 Shift+Enter 和 Enter。
        let enhanced = terminal::supports_keyboard_enhancement().unwrap_or(false);
        let screen = Self { width: width.into(), height: height.into(), shown: None, enhanced };
        execute!(io::stdout(), EnterAlternateScreen, EnableBracketedPaste)?;
        capture_wheel()?;
        if enhanced {
            execute!(io::stdout(), PushKeyboardEnhancementFlags(KeyboardEnhancementFlags::DISAMBIGUATE_ESCAPE_CODES))?;
        }
        Ok(screen)
    }

    /// 一行最多写这么宽：不写到最后一列，免得有的终端自己折行。
    pub fn columns(&self) -> usize {
        self.width.saturating_sub(1).max(10)
    }

    pub fn resize(&mut self, width: u16, height: u16) {
        (self.width, self.height) = (width.into(), height.into());
        self.invalidate();
    }

    pub fn invalidate(&mut self) {
        self.shown = None;
    }

    pub fn draw(&mut self, frame: Frame) -> io::Result<()> {
        let columns = self.columns();
        let mut out = io::stdout().lock();
        queue!(out, BeginSynchronizedUpdate, Hide)?;
        if self.shown.is_none() {
            queue!(out, Clear(ClearType::All))?;
        }
        let shown = self.shown.take().unwrap_or_default();
        let blank = Line::new();
        for (row, line) in frame.lines.iter().enumerate() {
            if line == shown.get(row).unwrap_or(&blank) {
                continue;
            }
            queue!(out, MoveTo(0, row as u16))?;
            for span in fit(line, columns) {
                queue!(out, PrintStyledContent(StyledContent::new(span.style, span.text)))?;
            }
            queue!(out, Clear(ClearType::UntilNewLine))?;
        }
        if let Some((row, column)) = frame.cursor {
            queue!(out, MoveTo(column as u16, row as u16), Show)?;
        }
        queue!(out, EndSynchronizedUpdate)?;
        self.shown = Some(frame.lines);
        out.flush()
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        if self.enhanced {
            let _ = execute!(io::stdout(), PopKeyboardEnhancementFlags);
        }
        restore();
    }
}

/// 只要按键和滚轮，不要鼠标移动（crossterm 的 `EnableMouseCapture` 会连移动一起报，事件太密）。
fn capture_wheel() -> io::Result<()> {
    #[cfg(windows)]
    return execute!(io::stdout(), crossterm::event::EnableMouseCapture);
    #[cfg(not(windows))]
    execute!(io::stdout(), crossterm::style::Print("\x1b[?1000h\x1b[?1006h"))
}

fn restore() {
    let _ = execute!(
        io::stdout(),
        EndSynchronizedUpdate,
        DisableMouseCapture,
        DisableBracketedPaste,
        LeaveAlternateScreen,
        Show
    );
    let _ = disable_raw_mode();
}
