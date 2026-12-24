//! 词法分析。

use std::rc::Rc;

#[derive(Debug, Clone, PartialEq)]
pub enum Tok {
    Num(f64),
    Str(Rc<str>),
    Ident(Rc<str>),
    /// `include <…>`、`use <…>`。
    Include(Rc<str>),
    Use(Rc<str>),
    Sym(&'static str),
    End,
}

#[derive(Debug, Clone)]
pub struct Token {
    pub tok: Tok,
    pub line: u32,
}

/// 长的在前，保证 `<=` 不会读成 `<`。
const SYMBOLS: &[&str] = &[
    "<=", ">=", "==", "!=", "&&", "||", "<<", ">>", "(", ")", "[", "]", "{", "}", ";", ",", ":", "?", "=", "+", "-",
    "*", "/", "%", "^", "<", ">", "!", "#", "&", "|", "~", ".",
];

/// 出错时返回行号。
pub fn tokenize(source: &str) -> Result<Vec<Token>, u32> {
    let bytes = source.as_bytes();
    let mut tokens = Vec::new();
    let mut line = 1u32;
    let mut i = if source.starts_with('\u{feff}') { 3 } else { 0 };
    while i < bytes.len() {
        let c = bytes[i];
        if c == b'\n' {
            line += 1;
            i += 1;
        } else if c.is_ascii_whitespace() {
            i += 1;
        } else if source[i..].starts_with('\u{a0}') {
            i += 2;
        } else if bytes[i..].starts_with(b"//") {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
        } else if bytes[i..].starts_with(b"/*") {
            let end = source[i + 2..].find("*/").ok_or(line)? + i + 4;
            line += count_lines(&source[i..end]);
            i = end;
        } else if c == b'"' {
            let start = line;
            let (text, next) = string(source, i + 1, &mut line)?;
            tokens.push(Token { tok: Tok::Str(text.into()), line: start });
            i = next;
        } else if c.is_ascii_digit() || (c == b'.' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit)) {
            let end = number_end(bytes, i);
            let word_end = word_end(bytes, i);
            // `2dshape` 这样以数字开头的名字是合法的。
            if word_end > end {
                tokens.push(Token { tok: Tok::Ident(source[i..word_end].into()), line });
                i = word_end;
            } else {
                let text = &source[i..end];
                let value = match text.strip_prefix("0x").or(text.strip_prefix("0X")) {
                    Some(hex) => u64::from_str_radix(hex, 16).map_err(|_| line)? as f64,
                    None => text.parse().map_err(|_| line)?,
                };
                tokens.push(Token { tok: Tok::Num(value), line });
                i = end;
            }
        } else if c == b'$' || c == b'_' || c.is_ascii_alphabetic() {
            let end = word_end(bytes, i + 1);
            let word = &source[i..end];
            i = end;
            if (word == "include" || word == "use")
                && let Some((path, next)) = angle_path(source, i)
            {
                let tok = if word == "use" { Tok::Use(path.into()) } else { Tok::Include(path.into()) };
                tokens.push(Token { tok, line });
                line += count_lines(&source[i..next]);
                i = next;
                continue;
            }
            tokens.push(Token { tok: Tok::Ident(word.into()), line });
        } else {
            let symbol = SYMBOLS.iter().find(|s| bytes[i..].starts_with(s.as_bytes())).ok_or(line)?;
            tokens.push(Token { tok: Tok::Sym(symbol), line });
            i += symbol.len();
        }
    }
    tokens.push(Token { tok: Tok::End, line });
    Ok(tokens)
}

fn count_lines(text: &str) -> u32 {
    text.bytes().filter(|b| *b == b'\n').count() as u32
}

fn word_end(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && (bytes[i] == b'_' || bytes[i].is_ascii_alphanumeric()) {
        i += 1;
    }
    i
}

fn number_end(bytes: &[u8], start: usize) -> usize {
    let mut i = start;
    if bytes[i] == b'0' && matches!(bytes.get(i + 1), Some(b'x' | b'X')) {
        i += 2;
        while bytes.get(i).is_some_and(u8::is_ascii_hexdigit) {
            i += 1;
        }
        return i;
    }
    while bytes.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1;
    }
    if bytes.get(i) == Some(&b'.') {
        i += 1;
        while bytes.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
    }
    if matches!(bytes.get(i), Some(b'e' | b'E')) {
        let mut j = i + 1;
        if matches!(bytes.get(j), Some(b'+' | b'-')) {
            j += 1;
        }
        if bytes.get(j).is_some_and(u8::is_ascii_digit) {
            while bytes.get(j).is_some_and(u8::is_ascii_digit) {
                j += 1;
            }
            i = j;
        }
    }
    i
}

fn angle_path(source: &str, from: usize) -> Option<(&str, usize)> {
    let rest = &source[from..];
    let open = rest.len() - rest.trim_start().len();
    let inner = rest[open..].strip_prefix('<')?;
    let len = inner.find('>')?;
    Some((&inner[..len], from + open + 1 + len + 1))
}

fn string(source: &str, from: usize, line: &mut u32) -> Result<(String, usize), u32> {
    let mut out = String::new();
    let mut chars = source[from..].char_indices();
    while let Some((offset, c)) = chars.next() {
        match c {
            '"' => return Ok((out, from + offset + 1)),
            '\n' => {
                *line += 1;
                out.push(c);
            }
            '\\' => {
                let (at, escaped) = chars.next().ok_or(*line)?;
                let digits = match escaped {
                    'n' => { out.push('\n'); 0 }
                    't' => { out.push('\t'); 0 }
                    'r' => { out.push('\r'); 0 }
                    '\\' => { out.push('\\'); 0 }
                    '"' => { out.push('"'); 0 }
                    'x' => 2,
                    'u' => 4,
                    'U' => 6,
                    other => {
                        out.push('\\');
                        out.push(other);
                        0
                    }
                };
                if digits > 0 {
                    let start = from + at + 1;
                    let code = source.get(start..start + digits).and_then(|h| u32::from_str_radix(h, 16).ok());
                    match code.and_then(char::from_u32) {
                        Some(decoded) => {
                            out.push(decoded);
                            for _ in 0..digits {
                                chars.next();
                            }
                        }
                        None => {
                            out.push('\\');
                            out.push(escaped);
                        }
                    }
                }
            }
            _ => out.push(c),
        }
    }
    Err(*line)
}
