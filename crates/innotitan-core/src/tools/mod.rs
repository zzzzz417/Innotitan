//! 内核执行的工具，移植自 CAD 仓库 `apps/ui/src/services/aiService.ts` 的 `buildTools`。
//!
//! 工具名、参数和说明与 TS 版保持一致（同一份评测才能对比）。`update_project_name` 不做
//! （桌面端项目就是本地目录）。
//!
//! 这里的 [`Toolbox`] 执行项目相关的工具；`update_design_state`、`ask_user`、
//! `validate_step_export` 和参考图工具要用对话状态、模型客户端或宿主，由 Agent 执行，这里只给定义。

pub mod acceptance;
pub mod ask_user;
pub mod design_state;
pub mod modeling;
pub mod multipart;
pub mod hardware;
pub mod outline;
pub mod part_plan;
pub mod reference;
pub mod review;
pub mod simulate;
pub mod step;
pub mod vision;
pub mod web_search;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};

use crate::edit::resolve_exact_replacement;
use crate::mesh;
use crate::render::{RenderError, RenderInput, Renderer, View, format_diagnostics};
use crate::project::{Project, ProjectError, is_untouched_starter, normalize_path, params_file, references};
use crate::model::{FunctionTool, ImageData};

const MAX_TEXT_TOOL_OUTPUT_CHARS: usize = 40_000;
const MAX_CONTEXT_LINES: usize = 200;
const TRUNCATION_LINES: usize = 150;
const READ_FILE_MAX_LINES: usize = 400;
/// 常见打印件的最小壁厚（毫米），同系统提示词。
const MIN_PRINTABLE_WALL: f64 = 1.2;
/// 编辑后等待渲染目标重新渲染的上限。
const MUTATION_GEOMETRY_WAIT: Duration = Duration::from_secs(45);

pub struct ToolOutput {
    pub text: String,
    /// 失败结果（以 ❌ 开头，或要求重试）。
    pub failed: bool,
    /// 截图类工具的图片。
    pub images: Vec<ImageData>,
}

impl ToolOutput {
    pub fn ok(text: impl Into<String>) -> Self {
        Self { text: text.into(), failed: false, images: Vec::new() }
    }

    pub fn fail(text: impl Into<String>) -> Self {
        Self { text: text.into(), failed: true, images: Vec::new() }
    }

    fn from_text(text: String) -> Self {
        let failed = text.starts_with('❌');
        Self { text, failed, images: Vec::new() }
    }
}

/// 本轮可用的能力，决定提供哪些工具。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ToolCaps {
    /// 档位支持看图：提供截图、正交视图、剖面。
    pub images: bool,
    /// 宿主能向用户提问。
    pub ask_user: bool,
    /// 有本机建模台账：提供规格驱动建模工具。
    pub modeling: bool,
    /// 宿主能做可编辑 STEP 校验。
    pub step_export: bool,
    /// 本轮有参考图：提供参考图分析和对比。
    pub reference_images: bool,
    /// 能看图、又没有参考图可对比：提供独立审稿。
    pub detail_review: bool,
    /// 用模型服务自带的搜索联网（`auth.json` 里没关）。
    pub web_search: bool,
}

/// 本轮的工具，顺序同 Web 端：建模工具、项目工具、`ask_user`、
/// `update_design_state`、参考图工具。
pub fn definitions(caps: ToolCaps) -> Vec<FunctionTool> {
    let mut tools = Vec::new();
    if caps.modeling {
        tools.extend(modeling::definitions());
    }
    for tool in project_definitions() {
        let name = tool.name.clone();
        tools.push(tool);
        // Web 端截图在 read_file 后，正交视图和剖面在 inspect_geometry 后。
        let insert: &[&str] = match name.as_str() {
            "read_file" => &[vision::SCREENSHOT],
            "inspect_geometry" => &[vision::ORTHOGRAPHIC, vision::SECTION],
            _ => &[],
        };
        if caps.images {
            tools.extend(insert.iter().filter_map(|n| vision::definition(n)));
        }
        if name == "replace_file" && caps.step_export {
            tools.push(step::definition());
        }
    }
    tools.push(acceptance::definition());
    tools.push(outline::definition());
    tools.extend(part_plan::definitions());
    if caps.detail_review {
        tools.push(review::definition());
    }
    tools.extend(simulate::definitions());
    if caps.web_search {
        tools.push(web_search::definition());
    }
    if caps.ask_user {
        tools.push(ask_user::definition());
    }
    tools.push(design_state::definition());
    if caps.reference_images {
        tools.extend(reference::definitions());
    }
    tools
}

// ---------------------------------------------------------------------------
// 工具定义
// ---------------------------------------------------------------------------

fn project_definitions() -> Vec<FunctionTool> {
    let empty = json!({"type": "object", "properties": {}, "additionalProperties": false});
    vec![
        FunctionTool::new(
            "get_project_context",
            "Get an overview of the project: the render target path, its source code, and a top-level file/folder listing. Call this first to understand what you are working with. If the returned render-target source is complete and untruncated, it also authorizes a revision-safe replace_file call.",
            empty.clone(),
        ),
        FunctionTool::new(
            "list_folder_contents",
            "List files and subfolders at a specific directory level in the project. Omit path or pass empty string for the project root.",
            json!({
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Folder path to list (e.g. \"lib\" or \"parts/v2\"). Omit for project root."}
                },
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            "read_file",
            "Read up to 400 lines from a project file. Use start_line/end_line to page through large files; untruncated pages for the same revision are accumulated, and covering every line authorizes replace_file. Paths come from get_project_context or list_folder_contents.",
            json!({
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Relative path to the file (e.g. \"parts.scad\" or \"lib/utils.scad\")"},
                    "start_line": {"type": "integer", "exclusiveMinimum": 0, "description": "First 1-based line to return."},
                    "end_line": {"type": "integer", "exclusiveMinimum": 0, "description": "Last 1-based line to return."}
                },
                "required": ["path"],
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            "inspect_geometry",
            "Analyze exact 3D geometry facts: bounding box, volume, surface area, disconnected shell count with per-shell dimensions and gaps, watertightness, and non-manifold problems. Use model_mode=\"assembly\" or \"parts\" to render that branch of a declared multi-part model without changing the source. Parts mode also returns a strict PASS/FAIL for separate watertight parts on Z=0 with at least 5 units clearance. A passing render alone only means the code compiled.",
            json!({
                "type": "object",
                "properties": {
                    "file_path": {"type": "string", "description": vision::FILE_PATH},
                    "model_mode": {"type": "string", "enum": ["current", "assembly", "parts"], "default": "current", "description": "Inspect the current preview, or render the assembly/parts branch of a declared multi-part model without mutating source."}
                },
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            "apply_edit",
            "Apply a small, localized exact string replacement to an authored OpenSCAD file. Never use this on a blank or untouched default starter project: initialize it with replace_file (one part) or plan_parts and build_part (several parts), and for a 3D request do not save a top-level 2D construction stage. Copy a short unique old_string from the latest read_file result; when changing one value or sign, send only that complete changed line rather than its surrounding block. CRLF/LF differences are handled automatically. For broad rewrites, use replace_file after inspecting the source. If the user has an active file (shown as \"User is currently editing: ...\" in get_project_context), use that file_path. Omit file_path to edit the user's currently active file (falls back to the render target if no file is active).",
            json!({
                "type": "object",
                "properties": {
                    "file_path": {"type": "string", "description": "Relative path of the file to edit (e.g. \"lib/utils.scad\"). If the user has an active file, prefer using that path. Omit to edit the render target."},
                    "old_string": {"type": "string", "description": "The exact text to find (must be unique in the file)"},
                    "new_string": {"type": "string", "description": "The replacement text"}
                },
                "required": ["old_string", "new_string"],
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            "replace_file",
            "Replace the complete contents of an existing OpenSCAD file atomically. Use this once to initialize a blank or untouched default starter with a complete single-part model; a new model with several parts goes through plan_parts and build_part instead. For a 3D request, the first saved source must already produce 3D geometry rather than a top-level 2D construction stage. Authored user content must first be inspected completely. Exact source revisions written by tools earlier in this turn can be corrected directly. The replacement is rejected if the file changed after its starter, read, or same-turn tool snapshot. If the user has an active file, use that file_path; omit it to use the active file or render target.",
            json!({
                "type": "object",
                "properties": {
                    "file_path": {"type": "string", "description": "Relative path of the existing file to replace. Omit to use the active file or render target."},
                    "new_content": {"type": "string", "description": "The complete new OpenSCAD source for the file."}
                },
                "required": ["new_content"],
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            "get_diagnostics",
            "Get current OpenSCAD compilation errors and warnings",
            empty.clone(),
        ),
        FunctionTool::new(
            "create_file",
            "Create a new file in the project. Use this ONLY for genuinely new/separate files, not to write code into an existing file. For an existing file, use apply_edit for localized changes or replace_file for a broad rewrite after inspecting its complete source.",
            json!({
                "type": "object",
                "properties": {
                    "file_path": {"type": "string", "description": "Relative path for the new file (e.g. \"lib/utils.scad\" or \"box_lid.scad\")"},
                    "content": {"type": "string", "description": "Initial file content"},
                    "rationale": {"type": "string", "description": "Human-readable explanation of why this file is being created"}
                },
                "required": ["file_path", "content", "rationale"],
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            "set_render_target",
            "Change which file is compiled and previewed. The render target is the entry point file that OpenSCAD compiles.",
            json!({
                "type": "object",
                "properties": {
                    "file_path": {"type": "string", "description": "Relative path of the file to set as the render target"}
                },
                "required": ["file_path"],
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            "rename_project",
            "Rename the current project. Use it only when the user asks to rename the project or gives it a name. It changes the project's display name, not the names of files or folders.",
            json!({
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "The new project name, exactly as the user worded it", "minLength": 1, "maxLength": 60}
                },
                "required": ["name"],
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            "set_measurement_unit",
            "Change the display unit for measurements shown in the viewer panels",
            json!({
                "type": "object",
                "properties": {
                    "unit": {"type": "string", "enum": ["mm", "cm", "in", "units"], "description": "The unit to display measurements in"}
                },
                "required": ["unit"],
                "additionalProperties": false
            }),
        ),
    ]
}

// ---------------------------------------------------------------------------
// 参数读取
// ---------------------------------------------------------------------------

fn arg_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

/// 部分模型（Gemini）把数字写成字符串，如 `"start_line":"10"`，同 TS 版 `numericInput`。
fn arg_positive_int(args: &Value, key: &str) -> Result<Option<usize>, String> {
    let value = match args.get(key) {
        None | Some(Value::Null) => return Ok(None),
        Some(value) => value,
    };
    let number = match value {
        Value::Number(n) => n.as_f64(),
        Value::String(s) if !s.trim().is_empty() => s.trim().parse::<f64>().ok(),
        _ => None,
    };
    match number {
        Some(n) if n.fract() == 0.0 && n >= 1.0 => Ok(Some(n as usize)),
        _ => Err(format!("❌ Invalid argument {key}: expected a positive integer.")),
    }
}

fn required_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    arg_str(args, key).ok_or_else(|| format!("❌ Missing required string argument: {key}."))
}

// ---------------------------------------------------------------------------
// 读取覆盖（同 TS 版 FileReadCoverage）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct Coverage {
    content: String,
    total_lines: usize,
    ranges: Vec<(usize, usize)>,
}

fn line_count(content: &str) -> usize {
    content.split('\n').count()
}

#[derive(Default)]
struct CoverageMap(HashMap<String, Coverage>);

impl CoverageMap {
    fn sync(&mut self, path: &str, content: &str) -> &mut Coverage {
        let total_lines = line_count(content);
        let fresh = match self.0.get(path) {
            Some(existing) => existing.content != content || existing.total_lines != total_lines,
            None => true,
        };
        if fresh {
            self.0.insert(
                path.to_string(),
                Coverage { content: content.to_string(), total_lines, ranges: Vec::new() },
            );
        }
        self.0.get_mut(path).expect("just inserted")
    }

    fn record(&mut self, path: &str, content: &str, start: usize, end: usize) {
        let coverage = self.sync(path, content);
        let mut ranges = coverage.ranges.clone();
        ranges.push((start, end));
        ranges.sort_by_key(|r| r.0);
        let mut merged: Vec<(usize, usize)> = Vec::new();
        for range in ranges {
            match merged.last_mut() {
                Some(last) if range.0 <= last.1 + 1 => last.1 = last.1.max(range.1),
                _ => merged.push(range),
            }
        }
        coverage.ranges = merged;
    }

    fn complete_snapshot(&self, path: &str) -> Option<&str> {
        let coverage = self.0.get(path)?;
        let first = coverage.ranges.first()?;
        (first.0 == 1 && first.1 >= coverage.total_lines).then_some(coverage.content.as_str())
    }

    fn remove(&mut self, path: &str) {
        self.0.remove(path);
    }
}

fn bound_text(value: String, continuation: &str) -> (String, bool) {
    if value.chars().count() <= MAX_TEXT_TOOL_OUTPUT_CHARS {
        return (value, false);
    }
    let cut: String = value.chars().take(MAX_TEXT_TOOL_OUTPUT_CHARS).collect();
    (
        format!(
            "{cut}\n\n[Tool output truncated at {MAX_TEXT_TOOL_OUTPUT_CHARS} characters. {continuation}]"
        ),
        true,
    )
}

/// 同 `studioTooling.ts` 的 `listFolderEntries`。
pub fn list_folder_entries(files: &[String], folder: &str, render_target: Option<&str>) -> String {
    let prefix = if folder.is_empty() { String::new() } else { format!("{folder}/") };
    let mut folders = std::collections::BTreeSet::new();
    let mut entries = Vec::new();
    for path in files {
        let Some(rest) = path.strip_prefix(&prefix) else { continue };
        match rest.split_once('/') {
            Some((dir, _)) => {
                folders.insert(dir.to_string());
            }
            None => entries.push(rest.to_string()),
        }
    }
    entries.sort();
    let mut lines: Vec<String> = folders.into_iter().map(|dir| format!("  📁 {dir}/")).collect();
    for file in entries {
        let full = format!("{prefix}{file}");
        if Some(full.as_str()) == render_target {
            lines.push(format!("  {file} (render target)"));
        } else {
            lines.push(format!("  {file}"));
        }
    }
    lines.join("\n")
}

/// 只有模块和变量的文件没有几何，不算编译错误。
fn is_empty_model(message: &str) -> bool {
    let message = message.to_lowercase();
    message.contains("no top level geometry") || message.contains("top level object is empty")
}

pub fn is_project_context_source_complete(content: &str) -> bool {
    line_count(content) <= MAX_CONTEXT_LINES
}

/// 多文件模型的参数文件：和渲染目标一起给模型，太长就让它自己读。
fn shown_params(project: &Project, target: &str, source: &str) -> Option<(String, String)> {
    let path = params_file(target, source)?;
    let params = project.read_file(&path).filter(|params| is_project_context_source_complete(params))?;
    Some((path, params))
}

/// 同 `studioTooling.ts` 的 `buildProjectContextSummary`（命令行没有"正在编辑的文件"）。
pub fn project_context_summary(project: &Project) -> String {
    let files = project.list_files();
    let target = project.render_target();
    let mut parts = Vec::new();
    match target {
        Some(target) => {
            parts.push(format!("Render target: {target}"));
            if let Some(content) = project.read_file(target).filter(|c| !c.is_empty()) {
                let lines: Vec<&str> = content.split('\n').collect();
                if lines.len() > MAX_CONTEXT_LINES {
                    parts.push(format!(
                        "\n--- {target} (showing {TRUNCATION_LINES} of {} lines) ---\n{}\n\n[Truncated. Use read_file to see the full content.]",
                        lines.len(),
                        lines[..TRUNCATION_LINES].join("\n")
                    ));
                } else {
                    parts.push(format!("\n--- {target} ---\n{content}"));
                }
                if let Some((path, params)) = shown_params(project, target, &content) {
                    parts.push(format!("\n--- {path} (shared parameters) ---\n{params}"));
                }
            }
        }
        None => parts.push("No render target set.".into()),
    }
    if files.is_empty() {
        parts.push("\nNo project files.".into());
        return parts.join("\n");
    }
    parts.push(format!(
        "\nProject files ({} total):\n{}",
        files.len(),
        list_folder_entries(&files, "", target)
    ));
    parts.join("\n")
}

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------

/// 一轮对话里工具共享的状态。跨轮保留读取覆盖；工具写入的快照只在写入它的那一轮有效。
pub struct Toolbox {
    pub project: Project,
    renderer: Arc<Renderer>,
    pub measurement_unit: String,
    turn_id: String,
    coverage: CoverageMap,
    tool_authored: HashMap<String, (String, String)>,
    modeling: Option<crate::modeling::storage::ModelingStore>,
    user_request: Option<crate::modeling::integrity::UserRequest>,
    /// 用户同意了接下来这次大仿真。
    simulation_consented: bool,
    /// 这一轮声明的验收数字，和动手之前的模型。
    acceptance: Option<acceptance::Acceptance>,
    before: acceptance::Before,
    /// 当前渲染目标的零件计划，和这一轮用没用它。
    plan: Option<part_plan::Plan>,
    plan_used: bool,
    home: Option<std::path::PathBuf>,
}

impl Toolbox {
    pub fn new(project: Project, renderer: Arc<Renderer>) -> Self {
        Self {
            project,
            renderer,
            measurement_unit: "mm".into(),
            turn_id: String::new(),
            coverage: CoverageMap::default(),
            tool_authored: HashMap::new(),
            modeling: None,
            user_request: None,
            simulation_consented: false,
            acceptance: None,
            before: acceptance::Before::default(),
            plan: None,
            plan_used: false,
            home: None,
        }
    }

    /// 数据目录，仿真从里面读用户自己的材料。
    pub fn set_home(&mut self, home: std::path::PathBuf) {
        self.home = Some(home);
    }

    pub fn begin_turn(&mut self, turn_id: &str) {
        self.turn_id = turn_id.to_string();
        self.user_request = None;
        self.simulation_consented = false;
        self.begin_acceptance();
        self.begin_part_plan();
    }

    /// 渲染目标还是起始代码：这一轮多半是从零做模型。
    pub fn is_untouched_project(&self) -> bool {
        self.project.render_target().and_then(|t| self.project.read_file(t)).is_some_and(|source| is_untouched_starter(&source))
    }

    pub fn renderer(&self) -> &Renderer {
        &self.renderer
    }

    pub async fn execute(&mut self, name: &str, arguments: &str) -> ToolOutput {
        let args: Value = if arguments.trim().is_empty() {
            json!({})
        } else {
            match serde_json::from_str(arguments) {
                Ok(value @ Value::Object(_)) => value,
                _ => {
                    return ToolOutput::fail(format!(
                        "❌ Invalid arguments for {name}: expected a JSON object. Retry with valid JSON arguments."
                    ));
                }
            }
        };
        let result = match name {
            "get_project_context" => Ok(self.get_project_context()),
            "list_folder_contents" => Ok(self.list_folder_contents(&args)),
            "read_file" => self.read_file(&args),
            "inspect_geometry" => Ok(self.inspect_geometry(&args).await),
            "apply_edit" => self.apply_edit(&args).await,
            "replace_file" => self.replace_file(&args).await,
            "get_diagnostics" => Ok(self.get_diagnostics().await),
            "create_file" => self.create_file(&args).await,
            "set_render_target" => self.set_render_target(&args),
            "rename_project" => self.rename_project(&args),
            "set_measurement_unit" => self.set_measurement_unit(&args),
            simulate::SIMULATE => {
                let consented = std::mem::take(&mut self.simulation_consented);
                self.simulate(&args, consented).await
            },
            simulate::MATERIALS => self.list_materials(),
            acceptance::NAME => self.set_acceptance(&args),
            outline::NAME => self.outline_assembly(&args).await,
            part_plan::PLAN => self.plan_parts(&args).await,
            part_plan::BUILD => self.build_part(&args).await,
            part_plan::INSTALL => self.install_group(&args).await,
            name if vision::NAMES.contains(&name) => self.execute_vision(name, &args).await,
            name if modeling::is_modeling_tool(name) && self.modeling.is_some() => self.execute_modeling(name, &args).await,
            _ => Err(format!("❌ Unknown tool: {name}.")),
        };
        match result {
            Ok(output) => output,
            Err(message) => ToolOutput::fail(message),
        }
    }

    /// 渲染目标和它直接引用的文件，合在一起看模型有多复杂。
    pub(super) fn model_source(&self) -> Option<String> {
        let target = self.project.render_target()?;
        let mut source = self.project.read_file(target)?;
        for file in references(target, &source) {
            source.push('\n');
            source.push_str(&self.project.read_file(&file.path).unwrap_or_default());
        }
        Some(source)
    }

    fn available_files_message(&self, prefix: &str) -> String {
        let files = self.project.list_files();
        if files.is_empty() {
            return format!("{prefix}\n\nNo project files are available.");
        }
        let list = files.iter().map(|p| format!("  {p}")).collect::<Vec<_>>().join("\n");
        format!("{prefix}\n\nAvailable files:\n{list}")
    }

    fn get_project_context(&mut self) -> ToolOutput {
        let summary = project_context_summary(&self.project);
        let (text, truncated) = bound_text(
            summary,
            "Use read_file with a narrow start_line/end_line range to inspect more source.",
        );
        if let Some(target) = self.project.render_target().map(str::to_string)
            && let Some(content) = self.project.read_file(&target)
        {
            self.coverage.sync(&target, &content);
            if is_project_context_source_complete(&content) && !truncated {
                let lines = line_count(&content);
                self.coverage.record(&target, &content, 1, lines);
            }
            if let Some((path, params)) = shown_params(&self.project, &target, &content).filter(|_| !truncated) {
                self.coverage.sync(&path, &params);
                self.coverage.record(&path, &params, 1, line_count(&params));
            }
        }
        ToolOutput::ok(text)
    }

    fn list_folder_contents(&self, args: &Value) -> ToolOutput {
        let files = self.project.list_files();
        if files.is_empty() {
            return ToolOutput::ok("No project files found.");
        }
        let folder = arg_str(args, "path").unwrap_or("").trim_end_matches('/');
        let listing = list_folder_entries(&files, folder, self.project.render_target());
        if listing.is_empty() {
            let place = if folder.is_empty() { "project root" } else { folder };
            return ToolOutput::ok(format!("No files found in {place}."));
        }
        let header =
            if folder.is_empty() { "Project root:".to_string() } else { format!("Contents of {folder}/") };
        ToolOutput::ok(
            bound_text(format!("{header}\n{listing}"), "Use list_folder_contents on a narrower subfolder.").0,
        )
    }

    fn read_file(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let path = required_str(args, "path")?;
        let start = arg_positive_int(args, "start_line")?;
        let end = arg_positive_int(args, "end_line")?;
        let Some(content) = self.project.read_file(path) else {
            self.coverage.remove(path);
            return Ok(ToolOutput::fail(
                self.available_files_message(&format!("❌ File not found: {path}")),
            ));
        };
        let path = normalize_path(path).map_err(|e| format!("❌ {e}"))?;
        let lines: Vec<&str> = content.split('\n').collect();
        self.coverage.sync(&path, &content);
        let requested_start = start.unwrap_or(1);
        let requested_end = end.unwrap_or(requested_start + READ_FILE_MAX_LINES - 1);
        if requested_end < requested_start {
            return Err("❌ end_line must be greater than or equal to start_line.".into());
        }
        let first = requested_start.min(lines.len().max(1));
        let last = requested_end.min(first + READ_FILE_MAX_LINES - 1).min(lines.len());
        let excerpt = lines[first - 1..last].join("\n");
        let (text, truncated) = bound_text(excerpt, "Retry with a narrower start_line/end_line range.");
        if !truncated {
            self.coverage.record(&path, &content, first, last);
        }
        if first == 1 && last == lines.len() && !truncated {
            return Ok(ToolOutput::ok(text));
        }
        let continuation = if last < lines.len() {
            format!(" Call read_file with start_line={}.", last + 1)
        } else {
            String::new()
        };
        let notice = if truncated {
            format!(
                " The selected lines exceeded {MAX_TEXT_TOOL_OUTPUT_CHARS} characters; narrow the requested line range."
            )
        } else {
            String::new()
        };
        Ok(ToolOutput::ok(format!(
            "[Lines {first}-{last} of {}.{continuation}{notice}]\n{text}",
            lines.len()
        )))
    }

    fn render_error(error: RenderError) -> String {
        format!("❌ {error}")
    }

    /// 一个文件当前（磁盘上）的 3D 几何报告。
    async fn geometry_of(&self, target: &str) -> Result<String, String> {
        let overrides = HashMap::new();
        let input = RenderInput { project: &self.project, target, overrides: &overrides };
        let result = self.renderer.render(&input, View::ThreeD).await.map_err(Self::render_error)?;
        if result.output.trim().is_empty() {
            let errors: Vec<_> = result.errors().collect();
            let detail = if errors.is_empty() {
                "The render produced no 3D mesh. If this is a 2D design, it has no 3D geometry to inspect.".to_string()
            } else {
                format_diagnostics(errors)
            };
            return Err(format!("❌ No 3D geometry available.\n{detail}"));
        }
        let mesh = mesh::parse_off(&result.output).map_err(|e| format!("❌ {e}"))?;
        Ok(format!(
            "{}\n\nDimensions are in OpenSCAD model units (conventionally mm).{}",
            mesh::format_report(&mesh::analyze_mesh(&mesh)),
            self.thin_wall_note(&mesh)
        ))
    }

    /// 薄壁提醒。阈值按毫米定，别的单位只在声明了最小壁厚时检查。
    fn thin_wall_note(&self, mesh: &mesh::Mesh) -> String {
        let declared = self.acceptance.as_ref().and_then(|a| a.min_wall);
        let Some(limit) = declared.or((self.measurement_unit == "mm").then_some(MIN_PRINTABLE_WALL)) else {
            return String::new();
        };
        // 留一点余量，刚好等于下限的不报。
        let Some((thickness, at)) = crate::wall::thinnest_below(mesh, limit * 0.99) else { return String::new() };
        let [x, y, z] = at.map(mesh::format_number);
        format!(
            "\n\n⚠ Thin wall: about {} at ({x}, {y}, {z}), below {}. Found by sampling, so there may be others. Thicken it unless it is intended.",
            mesh::format_number(thickness),
            mesh::format_number(limit)
        )
    }

    async fn inspect_geometry(&self, args: &Value) -> ToolOutput {
        let mode = match args.get("model_mode") {
            None | Some(Value::Null) => "current",
            Some(Value::String(mode)) if matches!(mode.as_str(), "current" | "assembly" | "parts") => mode.as_str(),
            Some(_) => return ToolOutput::fail("❌ Invalid argument model_mode: expected one of current, assembly, parts."),
        };
        let result = match self.looked_at(args) {
            Ok(target) if mode == "current" => self.geometry_of(&target).await,
            Ok(target) => self.inspect_model_mode(&target, mode).await,
            Err(message) => Err(message),
        };
        match result {
            Ok(text) => ToolOutput::ok(text),
            Err(text) => ToolOutput::fail(text),
        }
    }

    /// 把多零件模型临时切到装配或拆件分支渲染，不改文件。同 Web 端 `inspect_geometry` 的 model_mode。
    async fn inspect_model_mode(&self, target: &str, mode: &str) -> Result<String, String> {
        let code = self.project.read_file(target).unwrap_or_default();
        match multipart::contract(&code) {
            multipart::Contract::NotDeclared => {
                return Err("❌ This model does not declare @studio role=\"model_mode\". Add the multi-part modeling contract before validating assembly or parts mode.".into());
            }
            multipart::Contract::Invalid(reason) => {
                return Err(format!("❌ Invalid multi-part modeling contract: {reason}"));
            }
            multipart::Contract::Declared { .. } => {}
        }
        let source = multipart::switch_mode(&code, mode).map_err(|e| format!("❌ Failed to inspect {mode} mode: {e}"))?;
        let overrides = HashMap::from([(target.to_string(), source)]);
        let input = RenderInput { project: &self.project, target, overrides: &overrides };
        let result = self
            .renderer
            .render(&input, View::ThreeD)
            .await
            .map_err(|e| format!("❌ Failed to inspect {mode} mode: {e}"))?;
        if result.output.trim().is_empty() {
            let errors: Vec<_> = result.errors().map(|d| d.message.clone()).collect();
            let detail = if errors.is_empty() { "The render produced no 3D mesh.".to_string() } else { errors.join("\n") };
            return Err(format!("❌ Failed to inspect {mode} mode:\n{detail}"));
        }
        let report = mesh::analyze_off(&result.output).map_err(|e| format!("❌ Failed to inspect {mode} mode: {e}"))?;
        let mut sections = vec![
            format!("{} mode (temporary validation render):", if mode == multipart::PARTS { "Parts" } else { "Assembly" }),
            mesh::format_report(&report),
            String::new(),
            "Dimensions are in OpenSCAD model units (conventionally mm).".into(),
        ];
        if mode == multipart::PARTS {
            sections.push(String::new());
            sections.push(multipart::assess_parts_layout(&report));
        }
        Ok(sections.join("\n"))
    }

    async fn get_diagnostics(&self) -> ToolOutput {
        let Some(target) = self.project.render_target() else {
            return ToolOutput::fail(
                "❌ No render target set. Create a file with create_file, then select it with set_render_target.",
            );
        };
        let overrides = HashMap::new();
        let input = RenderInput { project: &self.project, target, overrides: &overrides };
        match self.renderer.check(&input).await {
            Err(error) => ToolOutput::fail(Self::render_error(error)),
            Ok(result) if result.diagnostics.is_empty() => {
                ToolOutput::ok("✅ No errors or warnings. The code compiles successfully.")
            }
            Ok(result) => ToolOutput::ok(format!(
                "Current diagnostics:\n\n{}",
                format_diagnostics(&result.diagnostics)
            )),
        }
    }

    /// 写盘前的编译检查：把 `path` 的新内容覆盖进去，编译渲染目标（或在改的不是渲染目标、
    /// 也没有渲染目标时，直接编译该文件）。返回警告文字后缀；有错误时返回拒绝信息。
    async fn compile_check(&self, path: &str, content: &str, rejected: &str) -> Result<(usize, String), String> {
        let overrides = HashMap::from([(path.to_string(), content.to_string())]);
        let target = self.project.render_target().unwrap_or(path);
        let input = RenderInput { project: &self.project, target, overrides: &overrides };
        let result = self.renderer.check(&input).await.map_err(Self::render_error)?;
        let errors: Vec<_> = result.errors().collect();
        if !errors.is_empty() {
            return Err(format!("❌ {rejected}\n\n{}", format_diagnostics(errors)));
        }
        // 被 use 的文件写坏了，渲染目标可能只报一条警告，所以它自己也要能编译。
        if target != path && path.ends_with(".scad") {
            let input = RenderInput { project: &self.project, target: path, overrides: &overrides };
            let alone = self.renderer.check(&input).await.map_err(Self::render_error)?;
            let errors: Vec<_> = alone.errors().filter(|d| !is_empty_model(&d.message)).collect();
            if !errors.is_empty() {
                return Err(format!("❌ {rejected}\n\n{}", format_diagnostics(errors)));
            }
        }
        let warnings: Vec<_> = result.warnings().collect();
        let suffix = if warnings.is_empty() {
            String::new()
        } else {
            format!(" Compiled with {} warning(s):\n{}", warnings.len(), format_diagnostics(warnings.iter().copied()))
        };
        Ok((warnings.len(), suffix))
    }

    /// 编辑成功后附上渲染目标的几何结果，省掉单独的 get_diagnostics / inspect_geometry。
    async fn verification_note(&self) -> String {
        let Some(target) = self.project.render_target() else { return String::new() };
        match tokio::time::timeout(MUTATION_GEOMETRY_WAIT, self.geometry_of(target)).await {
            Err(_) => "\n\nThe preview is still rendering, so geometry was not checked yet. Use inspect_geometry if exact dimensions matter.".into(),
            // 2D 预览没有网格；渲染失败也不在这里报。
            Ok(Err(_)) => String::new(),
            Ok(Ok(report)) => format!("\n\nRendered geometry after this edit:\n{report}"),
        }
    }

    fn record_tool_authored(&mut self, path: &str, content: &str) {
        self.tool_authored.insert(path.to_string(), (content.to_string(), self.turn_id.clone()));
    }

    fn tool_authored_snapshot(&mut self, path: &str, current: &str) -> Option<String> {
        let (content, turn) = self.tool_authored.get(path)?;
        if *turn == self.turn_id && content == current {
            return Some(content.clone());
        }
        self.tool_authored.remove(path);
        None
    }

    fn edit_target(&self, args: &Value) -> Result<(String, bool), String> {
        match arg_str(args, "file_path") {
            Some(path) => Ok((normalize_path(path).map_err(|e| format!("❌ {e}"))?, true)),
            None => self
                .project
                .render_target()
                .map(|t| (t.to_string(), false))
                .ok_or_else(|| "❌ No render target set. Pass file_path to edit an existing file, or create a file with create_file, then select it with set_render_target.".to_string()),
        }
    }

    async fn apply_edit(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let old = required_str(args, "old_string")?;
        let new = required_str(args, "new_string")?;
        let (target, explicit) = self.edit_target(args)?;
        let label = if explicit { format!(" to {target}") } else { String::new() };
        let Some(current) = self.project.read_file(&target) else {
            return Err(format!("❌ Failed to apply edit{label}: file not found."));
        };
        if is_untouched_starter(&current) {
            return Ok(ToolOutput::fail(
                "Starter project kept unchanged. Call replace_file once with the complete source of a single-part model, or plan_parts for a model with several parts. For a 3D request, the first saved source must already produce 3D geometry; keep any 2D profiles inside the final extrusion or rotation instead of saving an intermediate 2D model.",
            ));
        }
        let Some(replacement) = resolve_exact_replacement(&current, old, new) else {
            // 多文件模型里常见的错：参数在另一个文件，却没写 file_path。
            let elsewhere: Vec<String> = references(&target, &current)
                .into_iter()
                .map(|r| r.path)
                .filter(|path| self.project.read_file(path).is_some_and(|text| resolve_exact_replacement(&text, old, new).is_some()))
                .collect();
            if let [path] = &elsewhere[..] {
                return Err(format!("❌ Failed to apply edit{label}: old_string is not in {target}, but it is in {path}. Retry with file_path \"{path}\". No file was modified."));
            }
            let hint = if self.coverage.complete_snapshot(&target) == Some(current.as_str()) {
                "A complete source snapshot is already available. If this is a broad rewrite, call replace_file now with the complete desired source."
            } else {
                "If most of the file must change, inspect the complete source with get_project_context or read_file, then use replace_file."
            };
            return Err(format!(
                "❌ Failed to apply edit{label}: old_string does not match the current file exactly and uniquely. Do not retry the same payload. Use a short unique snippet from the latest read_file result for a localized change. {hint} The file was not modified."
            ));
        };
        let (_, warning_suffix) = self
            .compile_check(&target, &replacement.content, "Edit rejected because the updated OpenSCAD does not compile.")
            .await?;
        // 校验期间文件被别人改了：拒绝，避免覆盖。
        if self.project.read_file(&target).as_deref() != Some(current.as_str()) {
            self.coverage.remove(&target);
            return Err(format!(
                "❌ Failed to apply edit{label}: the file changed while the edit was being validated. Call read_file again before retrying."
            ));
        }
        self.remember_before(&target, &current);
        self.project.write_file(&target, &replacement.content).map_err(|e| format!("❌ Failed to apply edit{label}: {e}"))?;
        self.coverage.remove(&target);
        self.record_tool_authored(&target, &replacement.content);
        let note = self.verification_note().await;
        let is_target = self.project.render_target() == Some(target.as_str());
        let message = if is_target && !explicit {
            format!("✅ Edit applied successfully.{warning_suffix}{note}")
        } else {
            format!("✅ Edit applied to {target}.{warning_suffix}{note}")
        };
        Ok(ToolOutput::ok(message))
    }

    async fn replace_file(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let new_content = required_str(args, "new_content")?;
        let (target, _) = self.edit_target(args)?;
        let Some(current) = self.project.read_file(&target) else {
            self.coverage.remove(&target);
            return Err(format!("❌ Failed to replace {target}: file not found."));
        };
        let snapshot = self
            .coverage
            .complete_snapshot(&target)
            .map(str::to_string)
            .or_else(|| is_untouched_starter(&current).then(|| current.clone()))
            .or_else(|| self.tool_authored_snapshot(&target, &current));
        let Some(snapshot) = snapshot else {
            return Err(format!(
                "❌ Failed to replace {target}: no complete source snapshot is available. Files with authored content must be inspected first: call get_project_context, or use read_file to cover every page without truncated output, then retry replace_file."
            ));
        };
        if snapshot != current {
            self.coverage.remove(&target);
            return Err(format!(
                "❌ Failed to replace {target}: the file changed after it was read. Call read_file again before retrying so newer user or tool changes are not overwritten."
            ));
        }
        if let Some(refusal) = self.whole_file_refusal(&target, &current, new_content) {
            return Err(refusal);
        }
        let (_, warning_suffix) = self
            .compile_check(&target, new_content, "File replacement rejected because the updated OpenSCAD does not compile.")
            .await?;
        if self.project.read_file(&target).as_deref() != Some(snapshot.as_str()) {
            self.coverage.remove(&target);
            return Err(format!(
                "❌ Failed to replace {target}: the file changed while the replacement was being validated. Call read_file again before retrying so newer user or tool changes are not overwritten."
            ));
        }
        self.remember_before(&target, &current);
        self.project
            .write_file(&target, new_content)
            .map_err(|e| format!("❌ Failed to replace {target}: {e}\n\nThe file was not modified. Call read_file again before retrying."))?;
        self.coverage.remove(&target);
        self.record_tool_authored(&target, new_content);
        let note = self.verification_note().await;
        Ok(ToolOutput::ok(format!("✅ Replaced {target} successfully.{warning_suffix}{note}")))
    }

    async fn create_file(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let path = required_str(args, "file_path")?;
        let content = required_str(args, "content")?;
        let path = normalize_path(path).map_err(|e| format!("❌ Failed to create {path}: {e}"))?;
        if path.ends_with(".scad") {
            // 新文件单独编译：它可能是被 include 的库，不需要产出几何。
            let overrides = HashMap::from([(path.clone(), content.to_string())]);
            let input = RenderInput { project: &self.project, target: &path, overrides: &overrides };
            let result = self.renderer.check(&input).await.map_err(Self::render_error)?;
            let errors: Vec<_> = result
                .errors()
                .filter(|d| !is_empty_model(&d.message))
                .collect();
            if !errors.is_empty() {
                return Err(format!(
                    "❌ File creation rejected because the OpenSCAD source does not compile.\n\n{}",
                    format_diagnostics(errors)
                ));
            }
        }
        match self.project.create_file(&path, content) {
            Ok(_) => {}
            Err(ProjectError::AlreadyExists(_)) => {
                return Err(format!(
                    "❌ Failed to create {path}: file already exists\n\nUse `apply_edit` for a localized change, or inspect the complete existing file and use `replace_file` for a broad rewrite."
                ));
            }
            Err(e) => return Err(format!("❌ Failed to create {path}: {e}")),
        }
        self.record_tool_authored(&path, content);
        Ok(ToolOutput::ok(format!(
            "✅ Created {path}\n\nThe file is now available for `include`/`use` from other files."
        )))
    }

    fn set_render_target(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let path = required_str(args, "file_path")?;
        if self.project.read_file(path).is_none() {
            return Err(self.available_files_message(&format!("❌ File not found: {path}")));
        }
        self.project
            .set_render_target(path)
            .map_err(|_| self.available_files_message(&format!("❌ File not found: {path}")))?;
        Ok(ToolOutput::ok(format!(
            "✅ Render target changed to {path}. The preview now compiles and renders this file."
        )))
    }

    fn rename_project(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let name = self.project.rename(required_str(args, "name")?).map_err(|e| format!("❌ {e}"))?;
        Ok(ToolOutput::ok(format!("✅ Project renamed to {name}.")))
    }

    fn set_measurement_unit(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let unit = required_str(args, "unit")?;
        let label = match unit {
            "mm" => "millimeters (mm)",
            "cm" => "centimeters (cm)",
            "in" => "inches (in)",
            "units" => "dimensionless units",
            _ => return Err("❌ Invalid unit: expected one of mm, cm, in, units.".into()),
        };
        self.measurement_unit = unit.to_string();
        Ok(ToolOutput::from_text(format!("✅ Measurement unit changed to {label}.")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn toolbox(dir: &std::path::Path) -> Toolbox {
        let project = Project::open(dir).unwrap();
        // 不依赖本机 OpenSCAD：这些测试只走不需要渲染的路径。
        Toolbox::new(project, Arc::new(Renderer::unavailable("找不到 OpenSCAD")))
    }

    #[tokio::test]
    async fn read_file_pages_and_records_coverage() {
        let dir = tempfile::tempdir().unwrap();
        let mut tb = toolbox(dir.path());
        let content: String = (1..=450).map(|i| format!("x{i} = {i};\n")).collect();
        tb.project.write_file("main.scad", &content).unwrap();

        let out = tb.execute("read_file", r#"{"path":"main.scad"}"#).await;
        assert!(out.text.starts_with("[Lines 1-400 of 451. Call read_file with start_line=401.]\nx1 = 1;"));
        assert!(tb.coverage.complete_snapshot("main.scad").is_none());

        let out = tb.execute("read_file", r#"{"path":"main.scad","start_line":"401"}"#).await;
        assert!(out.text.starts_with("[Lines 401-451 of 451.]\nx401 = 401;"));
        assert_eq!(tb.coverage.complete_snapshot("main.scad"), Some(content.as_str()));

        let out = tb.execute("read_file", r#"{"path":"nope.scad"}"#).await;
        assert!(out.failed);
        assert!(out.text.contains("Available files:\n  main.scad"));
    }

    #[tokio::test]
    async fn apply_edit_refuses_starter_and_unmatched_text() {
        let dir = tempfile::tempdir().unwrap();
        let mut tb = toolbox(dir.path());
        let out = tb.execute("apply_edit", r#"{"old_string":"cube","new_string":"sphere"}"#).await;
        assert!(out.failed);
        assert!(out.text.starts_with("Starter project kept unchanged."));

        tb.project.write_file("main.scad", "a = 1;\n").unwrap();
        let out = tb.execute("apply_edit", r#"{"old_string":"b = 1;","new_string":"b = 2;"}"#).await;
        assert!(out.failed);
        assert!(out.text.contains("does not match the current file exactly and uniquely"));
    }

    #[tokio::test]
    async fn replace_file_requires_complete_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let mut tb = toolbox(dir.path());
        tb.project.write_file("main.scad", "a = 1;\n").unwrap();
        let out = tb.execute("replace_file", r#"{"new_content":"b = 2;"}"#).await;
        assert!(out.text.contains("no complete source snapshot is available"));

        tb.execute("get_project_context", "{}").await;
        // 读过之后文件又被改了：拒绝。
        tb.project.write_file("main.scad", "a = 3;\n").unwrap();
        let out = tb.execute("replace_file", r#"{"new_content":"b = 2;"}"#).await;
        assert!(out.text.contains("changed after it was read"));

        // 读过且没变：进入编译检查（这里没有 OpenSCAD，返回找不到可执行文件）。
        tb.execute("get_project_context", "{}").await;
        let out = tb.execute("replace_file", r#"{"new_content":"b = 2;"}"#).await;
        assert!(out.text.contains("找不到 OpenSCAD"), "{}", out.text);
    }

    #[tokio::test]
    async fn project_context_lists_files() {
        let dir = tempfile::tempdir().unwrap();
        let mut tb = toolbox(dir.path());
        tb.project.write_file("lib/util.scad", "module u() {}").unwrap();
        let out = tb.execute("get_project_context", "{}").await;
        assert!(out.text.starts_with("Render target: main.scad\n\n--- main.scad ---\n// Adjustable starter model"));
        assert!(out.text.ends_with("Project files (2 total):\n  📁 lib/\n  main.scad (render target)"));
        let out = tb.execute("list_folder_contents", r#"{"path":"lib/"}"#).await;
        assert_eq!(out.text, "Contents of lib/\n  util.scad");
    }

    #[tokio::test]
    async fn bad_arguments_are_reported() {
        let dir = tempfile::tempdir().unwrap();
        let mut tb = toolbox(dir.path());
        assert!(tb.execute("read_file", "not json").await.text.contains("expected a JSON object"));
        assert!(tb.execute("read_file", "{}").await.text.contains("Missing required string argument: path"));
        assert!(tb.execute("read_file", r#"{"path":"main.scad","start_line":0}"#).await.failed);
        assert!(tb.execute("nope", "{}").await.text.contains("Unknown tool"));
    }
}
