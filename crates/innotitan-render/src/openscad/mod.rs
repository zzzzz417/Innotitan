//! OpenSCAD 引擎。[`native`] 运行系统里的程序；其他运行 OpenSCAD 的方式（例如桌面端的 WASM）
//! 共用这里的错误输出解析和截图场景。

pub mod native;

use std::collections::HashMap;
use std::path::Path;

use crate::{ClipBox, CompileJob, Diagnostic, DiagnosticKind, RenderError, Severity, View};

pub use native::{NativeOpenScad, find_binary};

// ---------------------------------------------------------------------------
// 诊断解析（同 renderService.ts 的 parseOpenScadStderr）
// ---------------------------------------------------------------------------

fn is_implicit_error(line: &str) -> bool {
    let lower = line.trim().to_lowercase();
    lower == "current top level object is not a 2d object."
        || lower == "current top level object is not a 3d object."
        || lower == "no top level geometry to render."
}

/// 同 `/line\s+(\d+)/i`：`line` 后至少一个空白，再跟数字。
fn line_number(message: &str) -> Option<u32> {
    let lower = message.to_ascii_lowercase();
    lower.match_indices("line").find_map(|(index, _)| {
        let after = &lower[index + 4..];
        let trimmed = after.trim_start();
        if trimmed.len() == after.len() {
            return None;
        }
        let digits: String = trimmed.chars().take_while(char::is_ascii_digit).collect();
        digits.parse().ok()
    })
}

pub fn parse_stderr(stderr: &str) -> Vec<Diagnostic> {
    let mut diagnostics = Vec::new();
    for raw in stderr.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let upper = line.to_uppercase();
        let (severity, message) = if let Some(rest) = prefixed(line, &upper, "ERROR:") {
            (Severity::Error, rest)
        } else if let Some(rest) = prefixed(line, &upper, "WARNING:") {
            (Severity::Warning, rest)
        } else if let Some(rest) = prefixed(line, &upper, "ECHO:") {
            (Severity::Info, rest)
        } else if is_implicit_error(line) {
            (Severity::Error, line)
        } else {
            continue;
        };
        let message = if message.is_empty() { line } else { message };
        diagnostics.push(Diagnostic { severity, kind: kind_of(message), line: line_number(message), message: line.to_string() });
    }
    diagnostics
}

fn prefixed<'a>(line: &'a str, upper: &str, prefix: &str) -> Option<&'a str> {
    upper.starts_with(prefix).then(|| line[prefix.len()..].trim())
}

fn kind_of(message: &str) -> DiagnosticKind {
    if is_dimension_mismatch(message) {
        return DiagnosticKind::WrongDimension;
    }
    let lower = message.to_lowercase();
    let incomplete = ["unknown", "undefined", "ignoring", "can't open", "cannot open", "failed"];
    if incomplete.iter().any(|word| lower.contains(word)) {
        return DiagnosticKind::Incomplete;
    }
    DiagnosticKind::Other
}

fn is_dimension_mismatch(message: &str) -> bool {
    let lower = message.trim().to_lowercase();
    lower.contains("current top level object is not a 2d object.")
        || lower.contains("current top level object is not a 3d object.")
        || (lower.contains("2d") && lower.contains("3d mode"))
        || (lower.contains("3d") && lower.contains("2d mode"))
}

// ---------------------------------------------------------------------------
// 截图
// ---------------------------------------------------------------------------

const SNAPSHOT_MESH: &str = ".innotitan-snapshot.off";
const SNAPSHOT_SCENE: &str = ".innotitan-snapshot.scad";

/// 让 OpenSCAD 画一个现成网格的场景。
pub struct MeshScene {
    overrides: HashMap<String, String>,
}

impl MeshScene {
    /// 有剖切时，网格与盒子求交，盒子着色让切面一眼可辨。
    pub fn new(off: &str, clip: Option<ClipBox>) -> Self {
        let import = format!("import(\"{SNAPSHOT_MESH}\");");
        let scene = match clip {
            None => format!("{import}\n"),
            Some(ClipBox { min, size }) => format!(
                "intersection() {{\n  {import}\n  color(\"#d0021b\") translate([{}, {}, {}]) cube([{}, {}, {}]);\n}}\n",
                min[0], min[1], min[2], size[0], size[1], size[2]
            ),
        };
        Self {
            overrides: HashMap::from([
                (SNAPSHOT_MESH.to_string(), off.to_string()),
                (SNAPSHOT_SCENE.to_string(), scene),
            ]),
        }
    }

    pub fn job<'a>(&'a self, root: &'a Path) -> CompileJob<'a> {
        CompileJob { root, files: &[], overrides: &self.overrides, target: SNAPSHOT_SCENE, view: View::ThreeD }
    }
}

/// 没有画出图片时，用错误输出的最后一行说明原因。
pub fn capture_error(stderr: &str) -> RenderError {
    let detail = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no output");
    RenderError::Capture(detail.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::format_diagnostics;

    #[test]
    fn parses_openscad_stderr() {
        let stderr = "Compiling design (CSG Tree generation)...\n\
            WARNING: Ignoring unknown variable 'w' in file main.scad, line 3\n\
            ERROR: Parser error in file \"main.scad\", line 7: syntax error\n\
            ECHO: \"hi\"\n\
            Current top level object is not a 3D object.\n";
        let diagnostics = parse_stderr(stderr);
        assert_eq!(diagnostics.len(), 4);
        assert_eq!(diagnostics[0].severity, Severity::Warning);
        assert_eq!(diagnostics[0].line, Some(3));
        assert_eq!(diagnostics[1].severity, Severity::Error);
        assert_eq!(diagnostics[1].line, Some(7));
        assert_eq!(diagnostics[2].severity, Severity::Info);
        assert_eq!(diagnostics[3].severity, Severity::Error);
        let kinds: Vec<_> = diagnostics.iter().map(|d| d.kind).collect();
        assert_eq!(
            kinds,
            [DiagnosticKind::Incomplete, DiagnosticKind::Other, DiagnosticKind::Other, DiagnosticKind::WrongDimension]
        );
        assert_eq!(
            format_diagnostics(&diagnostics[..1]),
            "[Warning] (line 3): WARNING: Ignoring unknown variable 'w' in file main.scad, line 3"
        );
    }

    #[test]
    fn line_number_requires_whitespace_or_digits_after_line() {
        assert_eq!(line_number("in file a.scad, line 12: x"), Some(12));
        assert_eq!(line_number("line12"), None);
        assert_eq!(line_number("no location"), None);
    }

    #[test]
    fn mesh_scene_clips_with_a_box() {
        let clip = ClipBox { min: [-1.0, 0.0, 2.5], size: [10.0, 20.0, 30.0] };
        let scene = MeshScene::new("OFF", Some(clip));
        let job = scene.job(Path::new("/p"));
        assert!(job.files.is_empty());
        assert_eq!(job.overrides[SNAPSHOT_MESH], "OFF");
        assert!(job.overrides[job.target].contains("translate([-1, 0, 2.5]) cube([10, 20, 30])"));
        let plain = MeshScene::new("OFF", None);
        assert_eq!(plain.overrides[SNAPSHOT_SCENE], "import(\".innotitan-snapshot.off\");\n");
    }
}
