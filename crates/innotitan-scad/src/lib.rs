//! OpenSCAD 语言的 Rust 实现：解析、求值、生成网格。不依赖外部程序。
//!
//! 诊断的文字和 OpenSCAD 一致（`WARNING: … in file x.scad, line 3`），现有的解析和模型的
//! 使用习惯都能沿用。还不支持的功能会报错，不会悄悄给出残缺的结果。

mod ast;
mod cache;
mod color;
mod eval;
mod functions;
mod geom;
mod import;
mod lexer;
mod modules;
mod output;
mod parser;
mod text;
mod value;

use manifold_rust::cancel::CancelToken;

pub use cache::Cache;
use eval::Interp;
use geom::Geom;

/// 语言行为参照的 OpenSCAD 版本，也是 `version()` 的返回值。
pub const LANGUAGE_VERSION: [f64; 3] = [2026.0, 10.0, 11.0];

/// 深递归要用的栈。只是保留地址空间，用多少才占多少。
const STACK: usize = 2 << 30;

/// 读项目文件。路径用 `/` 分隔，相对项目根目录。
pub trait Files: Sync {
    fn read(&self, path: &str) -> Option<Vec<u8>>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// 3D 实体，输出 OFF。
    Solid,
    /// 2D 图形，输出 SVG。
    Flat,
    /// 2D 图形拉成薄片，输出 OFF，截图用。
    Plate,
}

/// 从别的线程中止编译。
#[derive(Clone, Default)]
pub struct Cancel {
    token: CancelToken,
}

impl Cancel {
    pub fn cancel(&self) {
        self.token.cancel();
    }

    pub fn is_cancelled(&self) -> bool {
        self.token.is_cancelled()
    }
}

pub struct Output {
    /// OFF 或 SVG，见 [`Mode`]；出错或没有对象时为空。
    pub text: String,
    /// 一行一条，格式同 OpenSCAD 的标准错误。
    pub log: Vec<String>,
}

/// 编译 `target`。会一直占着当前线程，直到完成或被取消。
/// `cache` 留着给下次编译用，没变的部分就不用重算。
pub fn compile(files: &dyn Files, target: &str, mode: Mode, cancel: &Cancel, cache: &Cache) -> Output {
    std::thread::scope(|scope| {
        let worker = std::thread::Builder::new().name("scad".into()).stack_size(STACK);
        let handle = worker.spawn_scoped(scope, || run(files, target, mode, cancel, cache));
        match handle.map(|h| h.join()) {
            Ok(Ok(output)) => output,
            // 几何库内部出错不能带垮整个程序。
            Ok(Err(_)) => failed("ERROR: The geometry engine failed on this model"),
            Err(error) => failed(&format!("ERROR: Can't start the compiler thread: {error}")),
        }
    })
}

fn failed(message: &str) -> Output {
    Output { text: String::new(), log: vec![message.to_string()] }
}

fn run(files: &dyn Files, target: &str, mode: Mode, cancel: &Cancel, cache: &Cache) -> Output {
    let mut interp = Interp::new(files, cancel);
    interp.geometry.cache = cache.clone();
    let result = interp.run(target);
    let mut text = String::new();
    if let Ok(parts) = result {
        let whole = modules::union(&mut interp, parts, ast::Pos { file: 0, line: 1 });
        let geom = interp.root.take().unwrap_or(whole);
        let complaint = match (&geom, mode) {
            (Geom::Empty, _) => Some("Current top level object is empty."),
            (Geom::Flat(_), Mode::Solid) => Some("Current top level object is not a 3D object."),
            (Geom::Solid(_), Mode::Flat | Mode::Plate) => Some("Current top level object is not a 2D object."),
            _ => None,
        };
        match (complaint, geom) {
            (Some(message), _) => interp.say(message.into()),
            (None, Geom::Flat(parts)) => {
                let paths = geom::merge_flat(&parts);
                text = if mode == Mode::Plate { output::plate(&paths) } else { output::svg(&paths) };
            }
            (None, Geom::Solid(parts)) => {
                text = geom::merge_solids(cache, &parts).map_or_else(String::new, |p| output::off(&p.placed(), cache));
            }
            (None, Geom::Empty) => {}
        }
        if text.is_empty() && complaint.is_none() {
            interp.say("Current top level object is empty.".into());
        }
    }
    interp.dispose();
    if cancel.is_cancelled() {
        return failed("ERROR: Compilation was cancelled");
    }
    Output { text, log: std::mem::take(&mut interp.log) }
}

/// `include`、`import` 的路径依次在这些位置找：当前文件旁边、项目根目录、`libraries/`。
fn candidates(from: &str, path: &str) -> Vec<String> {
    let folder = from.rsplit_once('/').map_or("", |(folder, _)| folder);
    let mut out: Vec<String> = Vec::new();
    for base in [folder, "", "libraries"] {
        if let Some(path) = normalize(base, path)
            && !out.contains(&path)
        {
            out.push(path);
        }
    }
    out
}

/// 去掉 `.` 和 `..`。跑出项目目录的返回 `None`。
fn normalize(base: &str, path: &str) -> Option<String> {
    let path = path.replace('\\', "/");
    if path.starts_with('/') || path.contains(':') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in base.split('/').chain(path.split('/')) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}
