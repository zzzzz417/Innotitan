//! `apply_edit` 的精确替换，移植自 Web 端 `aiService.ts` 的 `resolveExactReplacement`。
//!
//! 规则：`old_string` 必须在文件中唯一出现；CRLF/LF 差异自动处理。旧文本块只在外层缩进上
//! 漂移、而改动只落在一行内时，可以退回到那一整行的内容，前提是该行内容在文件中唯一。
//! 不做其他模糊匹配。

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Replacement {
    pub content: String,
    pub matched_old: String,
    pub replacement: String,
}

fn count_occurrences(content: &str, search: &str) -> usize {
    if search.is_empty() {
        return 0;
    }
    content.matches(search).count()
}

fn has_line_break(value: &str) -> bool {
    value.contains(['\r', '\n'])
}

pub fn normalize_line_endings(value: &str) -> String {
    value.replace("\r\n", "\n").replace('\r', "\n")
}

fn line_ending_variants(value: &str) -> Vec<String> {
    if !has_line_break(value) {
        return vec![value.to_string()];
    }
    let normalized = normalize_line_endings(value);
    let crlf = normalized.replace('\n', "\r\n");
    let mut variants = vec![value.to_string()];
    for candidate in [normalized, crlf] {
        if !variants.contains(&candidate) {
            variants.push(candidate);
        }
    }
    variants
}

fn replacement_for_matched_line_endings(value: &str, matched_old: &str, content: &str) -> String {
    if !has_line_break(value) {
        return value.to_string();
    }
    let normalized = normalize_line_endings(value);
    if matched_old.contains("\r\n") || (!matched_old.contains('\n') && content.contains("\r\n")) {
        normalized.replace('\n', "\r\n")
    } else {
        normalized
    }
}

fn floor_boundary(s: &str, mut index: usize) -> usize {
    while index > 0 && !s.is_char_boundary(index) {
        index -= 1;
    }
    index
}

/// 改动只落在一行内时，退回到那一整行的内容。
fn resolve_unique_changed_line(content: &str, old: &str, new: &str) -> Option<Replacement> {
    let old = normalize_line_endings(old);
    let new = normalize_line_endings(new);
    if old == new {
        return None;
    }
    let (ob, nb) = (old.as_bytes(), new.as_bytes());

    let shared = ob.len().min(nb.len());
    let mut prefix = 0;
    while prefix < shared && ob[prefix] == nb[prefix] {
        prefix += 1;
    }
    prefix = floor_boundary(&old, prefix);

    let mut suffix = 0;
    while suffix < ob.len() - prefix
        && suffix < nb.len() - prefix
        && ob[ob.len() - 1 - suffix] == nb[nb.len() - 1 - suffix]
    {
        suffix += 1;
    }
    while suffix > 0
        && (!old.is_char_boundary(ob.len() - suffix) || !new.is_char_boundary(nb.len() - suffix))
    {
        suffix -= 1;
    }

    let old_change_end = ob.len() - suffix;
    let new_change_end = nb.len() - suffix;
    if old[prefix..old_change_end].contains('\n') || new[prefix..new_change_end].contains('\n') {
        return None;
    }

    let line_start = |s: &str| if prefix == 0 { 0 } else { s[..prefix].rfind('\n').map_or(0, |i| i + 1) };
    let line_end = |s: &str, from: usize| s[from..].find('\n').map_or(s.len(), |i| from + i);
    let old_body = old[line_start(&old)..line_end(&old, old_change_end)].trim();
    let new_body = new[line_start(&new)..line_end(&new, new_change_end)].trim();
    if old_body.is_empty() || old_body == new_body {
        return None;
    }

    let matching_lines = normalize_line_endings(content)
        .split('\n')
        .filter(|line| line.trim() == old_body)
        .count();
    if matching_lines != 1 || count_occurrences(content, old_body) != 1 {
        return None;
    }

    let index = content.find(old_body)?;
    Some(Replacement {
        content: format!("{}{}{}", &content[..index], new_body, &content[index + old_body.len()..]),
        matched_old: old_body.to_string(),
        replacement: new_body.to_string(),
    })
}

/// 解析一次唯一、无歧义的替换；找不到或有多处匹配时返回 None。
pub fn resolve_exact_replacement(content: &str, old: &str, new: &str) -> Option<Replacement> {
    if old.is_empty() {
        return None;
    }
    for candidate in line_ending_variants(old) {
        match count_occurrences(content, &candidate) {
            0 => continue,
            1 => {
                let index = content.find(&candidate)?;
                let replacement = replacement_for_matched_line_endings(new, &candidate, content);
                return Some(Replacement {
                    content: format!(
                        "{}{}{}",
                        &content[..index],
                        replacement,
                        &content[index + candidate.len()..]
                    ),
                    matched_old: candidate,
                    replacement,
                });
            }
            _ => return None,
        }
    }
    resolve_unique_changed_line(content, old, new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_unique_exact_match() {
        let r = resolve_exact_replacement("a = 1;\nb = 2;\n", "b = 2;", "b = 3;").unwrap();
        assert_eq!(r.content, "a = 1;\nb = 3;\n");
    }

    #[test]
    fn rejects_ambiguous_and_missing() {
        assert!(resolve_exact_replacement("x;\nx;\n", "x;", "y;").is_none());
        assert!(resolve_exact_replacement("x;\n", "z;", "y;").is_none());
        assert!(resolve_exact_replacement("x;\n", "", "y;").is_none());
    }

    #[test]
    fn tolerates_crlf_differences() {
        let content = "a = 1;\r\nb = 2;\r\n";
        let r = resolve_exact_replacement(content, "a = 1;\nb = 2;", "a = 1;\nb = 5;").unwrap();
        assert_eq!(r.content, "a = 1;\r\nb = 5;\r\n");
    }

    #[test]
    fn single_line_insert_into_crlf_file_uses_crlf() {
        let content = "a = 1;\r\nb = 2;\r\n";
        let r = resolve_exact_replacement(content, "a = 1;", "a = 1;\nc = 3;").unwrap();
        assert_eq!(r.content, "a = 1;\r\nc = 3;\r\nb = 2;\r\n");
    }

    #[test]
    fn recovers_one_line_delta_from_drifted_block() {
        let content = "module m() {\n    cube([10, 10, 10]);\n    sphere(5);\n}\n";
        // 外层缩进猜错了，但改动只在一行内，且该行唯一。
        let old = "module m() {\n  cube([10, 10, 10]);\n  sphere(5);\n}";
        let new = "module m() {\n  cube([10, 10, 20]);\n  sphere(5);\n}";
        let r = resolve_exact_replacement(content, old, new).unwrap();
        assert_eq!(r.content, "module m() {\n    cube([10, 10, 20]);\n    sphere(5);\n}\n");
        assert_eq!(r.matched_old, "cube([10, 10, 10]);");
    }

    #[test]
    fn does_not_recover_multi_line_delta() {
        let content = "a();\n    b();\n    c();\n";
        let old = "a();\n  b();\n  c();";
        let new = "a();\n  x();\n  y();";
        assert!(resolve_exact_replacement(content, old, new).is_none());
    }

    #[test]
    fn handles_multibyte_text() {
        let content = "// 盒子\nwidth = 30; // 宽度\n";
        let r = resolve_exact_replacement(content, "// 宽度", "// 宽").unwrap();
        assert_eq!(r.content, "// 盒子\nwidth = 30; // 宽\n");
        let old = "  // 盒子\n  width = 30; // 宽度";
        let new = "  // 盒子\n  width = 40; // 宽度";
        let r = resolve_exact_replacement(content, old, new).unwrap();
        assert_eq!(r.content, "// 盒子\nwidth = 40; // 宽度\n");
    }
}
