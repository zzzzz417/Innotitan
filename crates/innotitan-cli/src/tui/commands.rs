//! 斜杠命令：名字和说明、参数解析、`/render`、`/shot`、`/export`、`/sim` 的执行。

use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;

use innotitan_core::export::{Format, Model};
use innotitan_core::mesh;
use innotitan_core::project::Project;
use innotitan_core::render::{Camera, PresetView, RenderInput, View, format_diagnostics};
use innotitan_core::runtime::Runtime;

use super::app::Choice;
use super::params::Change;
use super::text::{Line, bold, dim, plain, text_width};

/// (名字, 必填参数, 说明)
const COMMANDS: [(&str, &str, &str); 15] = [
    ("model", "", "换模型；/model <ID> 可以用列表之外的"),
    ("new", "", "开一段新对话"),
    ("resume", "", "接着以前的会话"),
    ("title", "", "按整段对话重新起标题；/title 新标题 自己改"),
    ("image", "<路径>", "附一张参考图，也可以直接把图片拖进来"),
    ("params", "", "调尺寸、选项和开关，改完截图；/params width=80 直接改"),
    ("paramsWithoutShot", "", "同 /params，改完不截图"),
    ("render", "", "编译当前模型，看诊断和尺寸"),
    ("shot", "", "截图并打开，不影响正在进行的一轮；/shot front，或 /shot 30 20（方位角 仰角）；只拍一个文件：/shot parts/lid.scad front"),
    ("export", "<格式>", "导出到项目目录，不影响正在进行的一轮；/export glb，或 3mf、stl、obj"),
    ("sim", "", "按 <入口名>.sim.json 算强度和变形，打开彩图，不影响正在进行的一轮"),
    ("target", "", "换渲染目标"),
    ("help", "", "命令和快捷键"),
    ("quit", "", "退出"),
    ("exit", "", "退出"),
];

/// 输入是命令时返回名字和参数。`/Users/...` 这样的路径不算。
pub fn parse(text: &str) -> Option<(&str, &str)> {
    let rest = text.strip_prefix('/')?;
    let (name, argument) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
    if name.is_empty() || name.contains(['/', '*']) {
        return None;
    }
    Some((if matches!(name, "exit" | "q") { "quit" } else { name }, argument.trim()))
}

pub fn matching(prefix: &str) -> Vec<Choice> {
    COMMANDS
        .iter()
        .filter(|(name, ..)| name.to_lowercase().starts_with(&prefix.to_lowercase()) && (*name != "exit" || prefix.starts_with('e')))
        .map(|(name, argument, detail)| Choice {
            label: format!("/{name}"),
            detail: detail.to_string(),
            value: if argument.is_empty() { format!("/{name}") } else { format!("/{name} ") },
        })
        .collect()
}

pub fn help() -> Vec<Line> {
    let keys = [
        ("Enter", "发送；一轮进行中时排队"),
        ("Ctrl+J", "换行（Shift+Enter、Alt+Enter 或行尾 \\ 再回车也行）"),
        ("Ctrl+V", "粘贴剪贴板里的图片（Windows 用 Alt+V），显示成 [image#1]，删掉它就不发；Cmd+V 看终端是否支持"),
        ("←", "回答提问时回上一题修改"),
        ("Esc", "中断这一轮"),
        ("↑ ↓", "翻以前说过的话"),
        ("滚轮 PgUp PgDn", "翻看记录；Shift+↑↓ 一次一行"),
        ("@", "补全项目里的文件名"),
        ("Ctrl+C", "清空输入或中断，连按两次退出"),
        ("选中文字", "按住 Option（iTerm2）、Fn（系统终端）或 Shift（多数其他终端）再拖动"),
    ];
    let row = |name: String, detail: &str| {
        let padding = " ".repeat(20usize.saturating_sub(text_width(&name)).max(1));
        vec![plain(format!("  {name}{padding}")), dim(detail)]
    };
    let mut lines = vec![vec![bold("命令")]];
    let commands = COMMANDS.iter().filter(|(name, ..)| *name != "exit");
    lines.extend(commands.map(|(name, argument, detail)| row(format!("/{name} {argument}"), detail)));
    lines.push(vec![bold("按键")]);
    lines.extend(keys.map(|(name, detail)| row(name.to_string(), detail)));
    lines
}

/// `/shot` 开头可以写一个文件，只拍它；文件名里可以有空格。返回文件和剩下的参数。
pub fn shot_file(argument: &str) -> (Option<&str>, &str) {
    let end = argument.match_indices(".scad").map(|(at, ext)| at + ext.len()).find(|end| argument[*end..].chars().next().is_none_or(char::is_whitespace));
    match end {
        Some(end) => (Some(argument[..end].trim_start_matches('@')), argument[end..].trim()),
        None => (None, argument),
    }
}

/// `/shot` 的参数：空、固定视角的名字，或方位角和仰角。
pub fn camera(argument: &str) -> Result<(String, Camera), String> {
    let usage = "用法：/shot、/shot front（back、left、right、top、bottom、isometric），或 /shot 方位角 仰角（仰角 -90 到 90）；前面可以写一个文件，只拍它";
    let words: Vec<&str> = argument.split_whitespace().collect();
    let named = |preset: PresetView| {
        let (azimuth, elevation) = preset.angles();
        (preset.name().to_string(), azimuth, elevation, preset != PresetView::Isometric)
    };
    let (label, azimuth, elevation, orthographic) = match words[..] {
        [] => named(PresetView::Isometric),
        [name] => named(PresetView::parse(name).ok_or(usage)?),
        [azimuth, elevation] => {
            let number = |text: &str| text.parse::<f64>().ok().filter(|v| v.is_finite());
            let azimuth = number(azimuth).ok_or(usage)?;
            let elevation = number(elevation).filter(|v| v.abs() <= 90.0).ok_or(usage)?;
            (format!("az{azimuth}-el{elevation}"), azimuth, elevation, false)
        }
        _ => return Err(usage.into()),
    };
    Ok((label, Camera { azimuth, elevation, orthographic, width: 1200, height: 900 }))
}

/// 渲染一个文件，默认是当前目标：没给相机就报告诊断和尺寸，给了就截图、存进项目并打开。`shot` 是截图的名称和相机。
pub async fn render(runtime: &Runtime, root: &Path, target: &str, shot: Option<(String, Camera)>) -> Result<String, String> {
    let project = Project::open(root).map_err(|e| e.to_string())?;
    let overrides = HashMap::new();
    let input = RenderInput { project: &project, target, overrides: &overrides };
    let renderer = runtime.renderer();
    let result = renderer.check(&input).await.map_err(|e| e.to_string())?;
    if result.errors().next().is_some() {
        return Err(format_diagnostics(&result.diagnostics));
    }
    let Some((mut label, mut camera)) = shot else {
        let report = match result.view {
            View::ThreeD => mesh::format_report(&mesh::analyze_off(&result.output)?),
            View::TwoD => "2D 图形，编译通过".to_string(),
        };
        let diagnostics = format_diagnostics(&result.diagnostics);
        return Ok(format!("{diagnostics}\n{report}").trim().to_string());
    };
    if result.view == View::TwoD {
        label = "2d".into();
        camera = Camera { azimuth: 0.0, elevation: 90.0, orthographic: true, ..camera };
    }
    // 只拍一个零件时，文件名带上它的名字，同 AI 的截图。
    if project.render_target() != Some(target) {
        label = format!("{}-{label}", innotitan_core::tools::vision::file_label(target));
    }
    let shot = renderer.snapshot(&input, camera, None).await?;
    let path = project.save_screenshot(&label, &shot.png).map_err(|e| format!("保存截图失败：{e}"))?;
    open(&project.root().join(&path));
    Ok(format!("截图：{path}"))
}

/// 把当前目标导出到项目目录，名字同入口文件，重名就加序号。`busy` 表示 AI 正在干活。
pub async fn export(runtime: &Runtime, root: &Path, target: &str, format: Format, busy: bool) -> Result<String, String> {
    let project = Project::open(root).map_err(|e| e.to_string())?;
    let overrides = HashMap::new();
    let input = RenderInput { project: &project, target, overrides: &overrides };
    let model = Model::compile(runtime.renderer(), &input).await?;
    let stem = Path::new(target).file_stem().and_then(|name| name.to_str()).unwrap_or("model").to_string();
    let mut lines = vec![model.diagnostics.clone()];
    let root = project.root().to_path_buf();
    let saved = tokio::task::spawn_blocking(move || model.save_new(&root, &stem, format));
    let names: Vec<String> = saved
        .await
        .map_err(|e| e.to_string())??
        .iter()
        .filter_map(|path| Some(path.file_name()?.to_string_lossy().into_owned()))
        .collect();
    lines.push(format!("已导出：{}", names.join("、")));
    if busy {
        lines.push("AI 还在改，导出的是刚才那一刻的模型".into());
    }
    lines.retain(|line| !line.is_empty());
    Ok(lines.join("\n"))
}

/// 静力仿真，算完打开最危险那个工况的应力图。
pub async fn simulate(runtime: &Runtime, root: &Path, target: &str) -> Result<String, String> {
    let project = Project::open(root).map_err(|e| e.to_string())?;
    let report = innotitan_core::sim::run(runtime.renderer(), &project, target, Some(runtime.home())).await?;
    open(&report.dir.join(format!("{}-stress.png", report.worst + 1)));
    Ok(report.text)
}

/// 参数改动写进文件，`shot` 时再截一张图。先用新内容编译，有错误就不写。
pub async fn set_params(runtime: &Runtime, root: &Path, change: Change, shot: bool) -> Result<String, String> {
    let Change { target, files, summary } = change;
    let project = Project::open(root).map_err(|e| e.to_string())?;
    let overrides: HashMap<String, String> = files.iter().map(|f| (f.path.clone(), f.after.clone())).collect();
    let input = RenderInput { project: &project, target: &target, overrides: &overrides };
    let result = runtime.renderer().check(&input).await.map_err(|e| e.to_string())?;
    if result.errors().next().is_some() {
        return Err(format!("这样改编译不过，文件没有改动：\n{}", format_diagnostics(&result.diagnostics)));
    }
    if let Some(file) = files.iter().find(|f| project.read_file(&f.path).as_ref() != Some(&f.before)) {
        return Err(format!("{} 刚被改过，参数没有写进去，请重新打开 /params", file.path));
    }
    for file in &files {
        project.write_file(&file.path, &file.after).map_err(|e| e.to_string())?;
    }
    let mut lines = summary;
    if !result.diagnostics.is_empty() {
        lines.push(format_diagnostics(&result.diagnostics));
    }
    if result.view == View::ThreeD
        && let Ok(report) = mesh::analyze_off(&result.output)
    {
        let report = mesh::format_report(&report);
        lines.extend(report.lines().filter(|line| line.starts_with("Bounding box:")).map(str::to_string));
    }
    if shot {
        // 参数已经改好了，截图失败只提一句。
        let shot = render(runtime, root, &target, Some(camera("")?)).await;
        lines.push(shot.unwrap_or_else(|error| format!("参数已改好，但截图失败：{error}")));
    }
    Ok(lines.join("\n"))
}

/// 用系统默认的看图程序打开；打不开（例如远程登录）就算了，路径已经显示出来。
fn open(path: &Path) {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    let mut command = tokio::process::Command::new(program);
    let _ = command.arg(path).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_commands_but_not_paths() {
        assert_eq!(parse("/model claude-opus-5-6"), Some(("model", "claude-opus-5-6")));
        assert_eq!(parse("/exit"), Some(("quit", "")));
        assert_eq!(parse("/Users/me/a.scad 看看"), None);
        assert_eq!(parse("改成 30mm"), None);
        assert_eq!(matching("re").iter().map(|c| c.value.as_str()).collect::<Vec<_>>(), ["/resume", "/render"]);
    }

    #[test]
    fn shot_takes_a_file_first() {
        assert_eq!(shot_file("parts/lid.scad front"), (Some("parts/lid.scad"), "front"));
        assert_eq!(shot_file("my parts/lid.scad"), (Some("my parts/lid.scad"), ""));
        assert_eq!(shot_file("30 20"), (None, "30 20"));
    }

    #[test]
    fn parses_shot_angles() {
        assert!(camera("front").unwrap().1.orthographic);
        let (label, custom) = camera("-30 20").unwrap();
        assert_eq!(label, "az-30-el20");
        assert_eq!((custom.azimuth, custom.elevation, custom.orthographic), (-30.0, 20.0, false));
        for bad in ["side", "30 120", "1 2 3"] {
            assert!(camera(bad).is_err(), "{bad}");
        }
    }
}
