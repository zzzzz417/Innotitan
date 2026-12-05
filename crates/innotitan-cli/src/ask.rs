//! `exec` 在终端里回答 `ask_user`：问题写标准错误，从标准输入读一行。
//! 只有标准输入和标准错误都是终端时才提供（管道里跑的脚本不会卡住等输入）。

use std::io::{BufRead, IsTerminal, Write};

use innotitan_core::tools::ask_user::{AskAnswer, AskQuestion, AskRequest, BoxFuture, Selections, UserPrompter};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

pub struct TerminalPrompter;

impl TerminalPrompter {
    /// 终端可以交互时返回提问方式。
    pub fn detect() -> Option<Self> {
        (std::io::stdin().is_terminal() && std::io::stderr().is_terminal()).then_some(Self)
    }
}

/// 读一行。用独立线程：等输入时被中断，进程退出不必等这个线程。
async fn read_line(cancel: &CancellationToken) -> Option<String> {
    let (tx, rx) = oneshot::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let read = std::io::stdin().lock().read_line(&mut line);
        let _ = tx.send(matches!(read, Ok(n) if n > 0).then_some(line));
    });
    tokio::select! {
        _ = cancel.cancelled() => None,
        line = rx => line.ok().flatten(),
    }
}

/// 一行输入对应的回答；不合法时返回提示。
fn parse_answer(question: &AskQuestion, line: &str) -> Result<AskAnswer, String> {
    let text = line.trim();
    if text.is_empty() {
        return Ok(AskAnswer::Skipped);
    }
    if let Ok(number) = text.parse::<usize>()
        && (1..=question.options.len()).contains(&number)
    {
        return Ok(AskAnswer::Option { index: number - 1 });
    }
    if question.allow_custom {
        Ok(AskAnswer::Custom { text: text.to_string() })
    } else {
        Err(format!("请输入 1～{} 的编号", question.options.len()))
    }
}

fn show(index: usize, total: usize, question: &AskQuestion) {
    let mut err = std::io::stderr().lock();
    let counter = if total > 1 { format!("（{}/{}）", index + 1, total) } else { String::new() };
    let _ = writeln!(err, "\n\x1b[1m? {}{counter}\x1b[0m {}", question.header, question.question);
    for (i, option) in question.options.iter().enumerate() {
        let recommended = if option.recommended { "（推荐）" } else { "" };
        let description = option.description.as_deref().map(|d| format!(" \x1b[2m— {d}\x1b[0m")).unwrap_or_default();
        let _ = writeln!(err, "  {}. {}{recommended}{description}", i + 1, option.label);
    }
    let custom = if question.allow_custom { "，或直接输入自己的答案" } else { "" };
    let skip = if question.options.iter().any(|o| o.recommended) { "回车用推荐项" } else { "回车跳过" };
    let _ = writeln!(err, "  \x1b[2m输入编号选择{custom}；{skip}\x1b[0m");
}

impl UserPrompter for TerminalPrompter {
    fn ask<'a>(&'a self, request: AskRequest<'a>, cancel: &'a CancellationToken) -> BoxFuture<'a, Selections> {
        Box::pin(async move {
            let total = request.questions.len();
            let mut answers = Vec::with_capacity(total);
            for (index, question) in request.questions.iter().enumerate() {
                show(index, total, question);
                loop {
                    eprint!("> ");
                    let _ = std::io::stderr().flush();
                    // 输入结束（Ctrl-D）当作跳过剩下的问题。
                    let Some(line) = read_line(cancel).await else {
                        if cancel.is_cancelled() {
                            return None;
                        }
                        answers.resize(total, AskAnswer::Skipped);
                        return Some(answers);
                    };
                    match parse_answer(question, &line) {
                        Ok(answer) => {
                            answers.push(answer);
                            break;
                        }
                        Err(hint) => eprintln!("  {hint}"),
                    }
                }
            }
            eprintln!();
            Some(answers)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use innotitan_core::tools::ask_user::AskOption;

    fn question(allow_custom: bool) -> AskQuestion {
        let option = |label: &str| AskOption { label: label.into(), description: None, recommended: false };
        AskQuestion { header: "h".into(), question: "q".into(), options: vec![option("a"), option("b")], allow_custom }
    }

    #[test]
    fn parses_numbers_custom_text_and_blank() {
        assert_eq!(parse_answer(&question(true), " 2\n"), Ok(AskAnswer::Option { index: 1 }));
        assert_eq!(parse_answer(&question(true), "\n"), Ok(AskAnswer::Skipped));
        assert_eq!(parse_answer(&question(true), "3"), Ok(AskAnswer::Custom { text: "3".into() }));
        assert_eq!(parse_answer(&question(true), "磁吸\n"), Ok(AskAnswer::Custom { text: "磁吸".into() }));
        assert!(parse_answer(&question(false), "磁吸").is_err());
    }
}
