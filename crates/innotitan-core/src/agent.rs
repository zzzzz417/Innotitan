//! Agent 主循环，对应 CAD 仓库 `apps/ui/src/hooks/useAiAgent.ts` 里一轮对话的控制逻辑。
//!
//! 一轮：预加载项目上下文 → 反复"请求一步 → 执行工具"直到模型给出回答。
//! - 历史按轮保存（[`TurnRecord`]），每步请求时用 [`replay_history`] 按 Web 端规则回放。
//! - `<turn_context>` 和 `<project_context>` 只附在本轮的用户消息后面，历史里保存的是原文，
//!   保持提示词前缀可缓存。
//! - 可恢复的错误从已完成的步骤继续，指数退避；上下文超长时强制压缩历史再重试。
//!   工具只在一步的流完整结束后才执行，所以失败的那一步不会有工具跑了一半。
//! - 一步没有文字也没有工具调用：最多催两次，然后报错。
//! - 工具预算用完后，下一步禁止调用工具，逼出最终回答。

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::history::{ContextBudget, TurnRecord, TurnStatus, count_chars, replay_history};
use crate::session::now_ms;

use innotitan_protocol::{DeltaKind, Event, Item, StepTiming, ToolCallStatus, ToolImage, Usage};
use tokio_util::sync::CancellationToken;

use crate::model::{
    ContentPart, ErrorClass, FinishReason, InputItem, MessageItem, ModelError, OutputItem, OutputKind,
    ModelClient, ModelRequest, Role, StreamDelta, ToolResult, TypedItem,
};
use crate::policy::{self, PolicyOptions, ToolChoice, ToolEvent};
use crate::limits::ToolLimits;
use crate::models::ModelInfo;
use crate::sim::Workload;
use crate::tools::ask_user::{self, AskAnswer, AskOption, AskQuestion, AskRequest, UserPrompter};
use crate::tools::reference::{self, ReferenceImage, ReferenceTurn, VisualContext};
use crate::tools::review::{self, ReviewTurn};
use crate::tools::step::{self, StepRequest, StepValidator};
use crate::tools::{self, ToolCaps, ToolOutput, Toolbox, acceptance, design_state, hardware, modeling, multipart, outline, part_plan};

const MAX_EMPTY_NUDGES: u32 = 2;
/// 收尾验收没过时，最多退回去修几次。
const MAX_ACCEPTANCE_FIXES: u32 = 2;
/// 用户没设 `effort` 时，新建模型的一轮用的思考强度。
const NEW_MODEL_EFFORT: &str = "high";
/// 剩下的步数少于这么多就不审稿，免得挑出毛病却没机会改。
const REVIEW_STEPS: u32 = 4;
const ACCEPTANCE_WAIT: Duration = Duration::from_secs(180);
const EMPTY_NUDGE: &str = "Your previous reply was empty. Continue from the completed work: call the next necessary tool, or give the user your final answer now.";

/// 同 Web 端 `DEFAULT_AGENT_RETRY_POLICY`。
#[derive(Debug, Clone, Copy)]
pub struct RetryPolicy {
    pub max_retries: u32,
    pub base_delay: Duration,
    pub max_delay: Duration,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self { max_retries: 3, base_delay: Duration::from_secs(1), max_delay: Duration::from_secs(8) }
    }
}

impl RetryPolicy {
    fn delay(&self, attempt: u32) -> Duration {
        let factor = 1u32 << attempt.saturating_sub(1).min(16);
        (self.base_delay * factor).min(self.max_delay)
    }
}

#[derive(Debug, Clone)]
pub struct AgentConfig {
    pub max_steps: u32,
    pub tool_limits: ToolLimits,
    pub retry: RetryPolicy,
    pub context: ContextBudget,
}

/// 一段对话。`id` 整个对话不变；换模型时换 epoch。
#[derive(Debug, Clone)]
pub struct Thread {
    pub id: String,
    pub selection_epoch: String,
    pub turns: Vec<TurnRecord>,
}

impl Thread {
    pub fn new() -> Self {
        Self::restore(new_id(), new_id(), Vec::new())
    }

    /// 恢复一段已保存的对话。
    pub fn restore(id: String, selection_epoch: String, turns: Vec<TurnRecord>) -> Self {
        Self { id, selection_epoch, turns }
    }
}

impl Default for Thread {
    fn default() -> Self {
        Self::new()
    }
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[derive(Debug, Clone)]
pub struct TurnOutcome {
    pub turn_id: String,
    /// 最后一步的回答文字。
    pub final_text: String,
    pub usage: Usage,
    pub status: TurnStatus,
    /// 失败或中断的原因。
    pub error: Option<String>,
    /// 已追加到 `thread.turns` 的这一轮记录，调用方据此持久化。
    pub record: TurnRecord,
}

/// 一轮提前结束的原因。
enum Stop {
    Cancelled,
    Failed(String),
}

pub struct Agent {
    client: ModelClient,
    pub toolbox: Toolbox,
    pub config: AgentConfig,
    pub thread: Thread,
    /// 用户这时在预览里看的文件；宿主每轮开始前设，和渲染目标不同时告诉模型。
    pub viewing: Option<String>,
    /// 宿主提供的提问方式；没有时不提供 `ask_user`。
    prompter: Option<Arc<dyn UserPrompter>>,
    /// 宿主的 STEP 校验；没有时不提供 `validate_step_export`。
    step_validator: Option<Arc<dyn StepValidator>>,
    /// 本轮的参考图；有时提供参考图分析和对比。
    reference: Option<ReferenceTurn>,
    /// 本轮审稿的状态。
    review: ReviewTurn,
}

/// 本轮工具预算，同 `aiToolBudget.ts`：总次数、单个工具次数、连续没有改动项目的次数。
struct Budget {
    limits: ToolLimits,
    total: u32,
    per_tool: HashMap<String, u32>,
    unchanged: u32,
}

impl Budget {
    fn new(limits: ToolLimits) -> Self {
        Self { limits, total: 0, per_tool: HashMap::new(), unchanged: 0 }
    }

    fn exhausted(&self, name: &str) -> Option<String> {
        let per_tool = self.per_tool.get(name).copied().unwrap_or(0);
        let reason = if self.total >= self.limits.max_tool_calls {
            format!("{} tool executions this turn", self.total)
        } else if per_tool >= self.limits.max_tool_calls_per_tool {
            format!("{per_tool} executions of {name} this turn")
        } else if self.unchanged >= self.limits.max_unchanged_tool_calls {
            format!("{} consecutive executions without a project source or render-target change", self.unchanged)
        } else {
            return None;
        };
        Some(format!(
            "❌ Tool budget exhausted ({reason}). The tool was not run. Stop calling tools and give the user your final answer now, clearly stating anything that remains unverified."
        ))
    }

    fn record(&mut self, name: &str, changed_project: bool) {
        self.total += 1;
        *self.per_tool.entry(name.to_string()).or_insert(0) += 1;
        self.unchanged = if changed_project { 0 } else { self.unchanged + 1 };
    }
}

fn unit_label(unit: &str) -> &'static str {
    match unit {
        "cm" => "centimeters",
        "in" => "inches",
        "units" => "dimensionless units",
        _ => "millimeters",
    }
}

/// 拼进系统提示词的本轮说明。取自 `useAiAgent.ts` 的 `dynamicContext`，只保留内核
/// 现有工具适用的部分。
fn dynamic_context(limits: &ToolLimits, tool_names: &[String], caps: ToolCaps, modeling_active: bool) -> String {
    [
        "The latest user message ends with <turn_context> (unit, design state and other values for this turn) and <project_context> (the current output of get_project_context). Treat both as authoritative and already read; call get_project_context again only if project files may have changed since.".to_string(),
        format!(
            "Tool budgets for this turn: {} total executions, {} executions per tool, {} consecutive executions without a project source or render-target change. plan_parts raises them for every planned part. Finish within these budgets; never make irrelevant edits just to reset them.",
            limits.max_tool_calls, limits.max_tool_calls_per_tool, limits.max_unchanged_tool_calls
        ),
        format!("Available tools for this turn: {}.", tool_names.join(", ")),
        "Editing policy: a new model with several separate parts goes through plan_parts and build_part, one complete part at a time, and through outline_assembly before that when it consists of subassemblies; so does redoing or broadly improving an existing one. Initialize a blank or untouched default starter for a single-part model with exactly one replace_file call containing the complete model with its planned features; never use apply_edit or save construction stages first. Refining afterwards with apply_edit is expected, not a sign of failure. For a 3D request, the first mutation must already produce 3D geometry, with any 2D profiles contained inside their final extrusion or rotation. Use apply_edit only for a short unique snippet copied from the latest read_file result, and pass file_path when the text is not in the render target; for one value or sign, send only the complete changed line. Inspect authored user content before a broad rewrite; exact revisions written by tools earlier in this turn may be corrected directly. After the first write, fix problems with apply_edit on the lines that change: old_string may be copied from source you wrote earlier in this turn if nothing has changed it since. Call replace_file again only when most of the file must change; rewriting a whole file to adjust a few values is a long, silent output step. Never retry the same stale old_string after a mismatch.".into(),
        if caps.images {
            "Use only evidence tools listed above.".into()
        } else {
            "Image evidence tools are unavailable for this model. Do not claim to have visually inspected the preview.".into()
        },
        if caps.web_search {
            tools::web_search::GUIDANCE.into()
        } else {
            "You have no web access: do not claim to have looked anything up.".into()
        },
        multipart::GUIDANCE.into(),
        part_plan::GUIDANCE.into(),
        hardware::GUIDANCE.into(),
        acceptance::GUIDANCE.into(),
        if caps.detail_review { review::GUIDANCE.into() } else { String::new() },
        tools::simulate::GUIDANCE.into(),
        if caps.step_export { step::guidance() } else { String::new() },
        if caps.ask_user { ask_user::GUIDANCE.into() } else { String::new() },
        "Language: write everything the user reads in the language of the user's latest message, including short progress notes between tool calls, update_design_state text (objective, parameter names and values, constraints, assumptions, acceptance criteria, unresolved questions) and ask_user headers, questions and options. When your thinking is shown to the user, think in that language too when you can. Keep source code, file names, identifiers and product names as they are.".into(),
        "Call update_design_state when this request establishes or materially changes design facts (dimensions, components, constraints, acceptance criteria); skip it for small tweaks and questions. Replace the complete state: preserve valid prior facts, add the current request and new evidence, identify assumptions, and keep acceptance criteria testable.".into(),
        match (caps.modeling, modeling_active) {
            (false, _) => String::new(),
            (true, true) => modeling::WORKFLOW_GUIDANCE.into(),
            (true, false) => modeling::entry_guidance(),
        },
        if caps.images {
            "Edits are compile-checked before they are written: errors reject the edit, and warnings are listed in the result. After an edit that affects the render target, the result also reports the re-rendered geometry (bounding box, shells, watertightness). Use that evidence instead of calling get_diagnostics or inspect_geometry again; add screenshots, orthographic or section views only when appearance, proportions, or interiors matter. After changing one part that has its own file, view that part alone with file_path first, then the assembly. Never claim verified completion without compile and geometry evidence after the latest change, and clearly report any remaining uncertainty.".into()
        } else {
            "Edits are compile-checked before they are written: errors reject the edit, and warnings are listed in the result. After an edit that affects the render target, the result also reports the re-rendered geometry (bounding box, shells, watertightness). Use that evidence instead of calling get_diagnostics or inspect_geometry again. Never claim verified completion without compile and geometry evidence after the latest change, and clearly report any remaining uncertainty.".into()
        },
        if caps.images {
            "Each model step is a slow round trip. Request independent read-only checks together as parallel tool calls in one step instead of one per step: after an edit, ask for every check it needs at once (for example inspect_geometry for parts mode with get_orthographic_views and get_section_view; the edit result already reports the default-mode geometry), and read several files together. Keep edits sequential, and do not batch a check that depends on an edit that has not run yet.".into()
        } else {
            "Each model step is a slow round trip. Request independent read-only checks together as parallel tool calls in one step instead of one per step, and read several files together. Keep edits sequential, and do not batch a check that depends on an edit that has not run yet.".into()
        },
        "Scope: do not add functions, parts or mechanisms the user did not ask for. When the user leaves the mechanism or part count open (for example \"foldable\" or \"adjustable\"), choose the simplest mechanism that delivers it, say so in one sentence, and offer the richer version instead of building it unasked. This limits extra functions, not structure or finish: still split a complex object into the parts it needs, as the multi-part policy describes, and still model the visible detail that makes each part recognisable and finished. A request for something refined, realistic or detailed asks for that detail throughout, not only for a correct outline.".into(),
    ]
    .into_iter()
    .filter(|line: &String| !line.is_empty())
    .collect::<Vec<_>>()
    .join("\n")
}

/// 对话里调用过的工具名。
fn used_tool_names(turns: &[TurnRecord]) -> Vec<String> {
    turns
        .iter()
        .flat_map(|t| t.items.iter())
        .filter_map(|item| match item {
            InputItem::Typed(TypedItem::FunctionCall { name, .. }) => Some(name.clone()),
            _ => None,
        })
        .collect()
}

/// 本轮生效的参考图，同 Web 端：最近 32 张里，本轮新附的或设计状态（参考图重建）还在用的，取最后 4 张。
/// 第二项为是否含本轮新附的图。
fn active_reference_images(
    turns: &[TurnRecord],
    current: &[ReferenceImage],
    state: Option<&design_state::DesignState>,
) -> (Vec<ReferenceImage>, bool) {
    let retained: Vec<&str> = state
        .filter(|s| s.task_mode == "reference-reconstruction")
        .map(|s| s.reference_images.iter().map(|i| i.filename.as_str()).collect())
        .unwrap_or_default();
    let all: Vec<(&ReferenceImage, bool)> = turns
        .iter()
        .flat_map(|t| t.images.iter().map(|i| (i, false)))
        .chain(current.iter().map(|i| (i, true)))
        .collect();
    let recent = &all[all.len().saturating_sub(32)..];
    let selected: Vec<(&ReferenceImage, bool)> =
        recent.iter().filter(|(i, new)| *new || retained.contains(&i.filename.as_str())).copied().collect();
    let selected = &selected[selected.len().saturating_sub(reference::MAX_REFERENCE_IMAGES)..];
    (selected.iter().map(|(i, _)| (*i).clone()).collect(), selected.iter().any(|(_, new)| *new))
}

/// 为没有服务端 ID 的条目生成一个稳定的显示 ID。
fn display_id(turn_id: &str, step: u32, raw: &str, kind: &str) -> String {
    if raw.is_empty() { format!("{turn_id}-{step}-{kind}") } else { raw.to_string() }
}

/// 会改动项目的工具；成功执行后重置"连续无改动"计数。
fn mutates_project(name: &str) -> bool {
    matches!(name, "apply_edit" | "replace_file" | "create_file" | "set_render_target" | outline::NAME | part_plan::PLAN | part_plan::BUILD | part_plan::INSTALL)
}

fn changes_spec(name: &str) -> bool {
    matches!(name, "set_modeling_spec" | "bind_modeling_measurement")
}

/// 会改变收尾验收结果的工具。
fn affects_acceptance(name: &str) -> bool {
    mutates_project(name) || changes_spec(name) || name == acceptance::NAME
}

/// 中断时可以直接丢下的工具：不写项目、不写建模规格。仿真只在一开始写一次说明，之后都是计算；
/// 写零件时文件是一次写完的，前后都是渲染。
fn interruptible(name: &str) -> bool {
    tools::vision::NAMES.contains(&name)
        || matches!(name, "inspect_geometry" | "list_model_parts" | "measure_model_parts" | tools::simulate::SIMULATE | part_plan::BUILD | part_plan::INSTALL)
}

async fn sleep_or_cancel(delay: Duration, cancel: &CancellationToken) -> bool {
    tokio::select! {
        _ = cancel.cancelled() => false,
        _ = tokio::time::sleep(delay) => true,
    }
}

impl Agent {
    pub fn new(client: ModelClient, toolbox: Toolbox, config: AgentConfig, thread: Thread) -> Self {
        Self { client, toolbox, config, thread, viewing: None, prompter: None, step_validator: None, reference: None, review: ReviewTurn { request: String::new(), done: Vec::new() } }
    }

    /// 设置 STEP 校验方式（下一轮起生效）。
    pub fn set_step_validator(&mut self, validator: Option<Arc<dyn StepValidator>>) {
        self.step_validator = validator;
    }

    /// 换模型（下一轮起生效）；真换了才开新的 epoch。
    pub fn set_model(&mut self, model: ModelInfo) {
        if self.client.model().id != model.id {
            self.thread.selection_epoch = new_id();
        }
        self.client = self.client.with_model(model);
    }

    pub fn model(&self) -> &ModelInfo {
        self.client.model()
    }

    pub fn client(&self) -> &ModelClient {
        &self.client
    }

    fn viewing_context(&self) -> String {
        let target = self.toolbox.project.render_target();
        match self.viewing.as_deref() {
            Some(file) if target != Some(file) && self.toolbox.project.list_files().iter().any(|f| f == file) => format!(
                "The user is currently viewing {file} in the preview, not the render target{}. Words like \"this\" or \"here\" most likely refer to {file}: look at it with file_path before changing it, and change that file unless the request clearly concerns the whole model. Do not change the render target just because of this.",
                target.map(|t| format!(" {t}")).unwrap_or_default()
            ),
            _ => String::new(),
        }
    }

    /// 本轮能不能带这些图；`supports_images` 是这一轮要用的模型能不能看图。
    pub fn check_images(supports_images: bool, images: &[ReferenceImage]) -> Result<(), String> {
        if !images.is_empty() && !supports_images {
            return Err("当前模型不支持看图，不能附带参考图。请换一个能看图的模型，或去掉图片。".into());
        }
        if images.len() > reference::MAX_REFERENCE_IMAGES {
            return Err(format!("一轮最多附带 {} 张参考图。", reference::MAX_REFERENCE_IMAGES));
        }
        Ok(())
    }

    /// 设置向用户提问的方式（下一轮起生效）。
    pub fn set_prompter(&mut self, prompter: Option<Arc<dyn UserPrompter>>) {
        self.prompter = prompter;
    }

    /// 本轮可用的能力。
    pub fn caps(&self) -> ToolCaps {
        ToolCaps {
            images: self.client.supports_images(),
            ask_user: self.prompter.is_some(),
            modeling: self.toolbox.has_modeling(),
            step_export: self.step_validator.is_some(),
            reference_images: self.client.supports_images() && self.reference.is_some(),
            detail_review: self.client.supports_images() && self.reference.is_none(),
            web_search: self.client.direct.web_search,
        }
    }

    /// 跑完一轮。事件按顺序交给 `emit`；总以 `turn/completed`、`turn/failed` 或 `turn/interrupted`
    /// 结束。这一轮的记录会追加到 `thread.turns`。
    pub async fn run_turn(
        &mut self,
        user_text: &str,
        cancel: &CancellationToken,
        emit: &mut (dyn FnMut(Event) + Send),
    ) -> TurnOutcome {
        self.run_turn_with_id(new_id(), user_text, Vec::new(), cancel, emit).await
    }

    /// 同 [`Agent::run_turn`]，轮次 ID 由调用方给（app-server 要先把 ID 回给客户端），可附参考图。
    pub async fn run_turn_with_id(
        &mut self,
        turn_id: String,
        user_text: &str,
        images: Vec<ReferenceImage>,
        cancel: &CancellationToken,
        emit: &mut (dyn FnMut(Event) + Send),
    ) -> TurnOutcome {
        // 收集完成的条目，写进本轮记录给客户端恢复界面用。流失败作废的空条目不收。
        let mut display: Vec<Item> = Vec::new();
        let mut emit = |event: Event| {
            if let Event::ItemCompleted { item } = &event {
                let empty = matches!(item, Item::AgentMessage { text, .. } | Item::Reasoning { text, .. } if text.is_empty());
                if !empty {
                    display.push(item.clone());
                }
            }
            emit(event);
        };
        let started_at = now_ms();
        let started = Instant::now();
        emit(Event::TurnStarted { turn_id: turn_id.clone() });
        self.toolbox.begin_turn(&turn_id);
        self.toolbox.set_user_request(user_text);
        let image_error = Self::check_images(self.client.supports_images(), &images).err();
        let images = if image_error.is_some() { Vec::new() } else { images };

        // 每轮先加载项目上下文（同时登记读取覆盖，允许直接 replace_file）。
        self.review = ReviewTurn { request: user_text.to_string(), done: Vec::new() };
        // 从零开始做模型时多想一些；整轮不变，不然提示词缓存会失效。
        let effort = self.toolbox.is_untouched_project().then_some(NEW_MODEL_EFFORT);
        let project_context = self.toolbox.execute("get_project_context", "{}").await.text;
        let unit = self.toolbox.measurement_unit.clone();
        let design_state = design_state::latest(&self.thread.turns, &[]);
        let (reference_images, has_new_reference_images) =
            active_reference_images(&self.thread.turns, &images, design_state.as_ref());
        self.reference = (!reference_images.is_empty() && self.client.supports_images())
            .then(|| ReferenceTurn { images: reference_images, latest_analysis: None });
        let turn_context = [
            format!("Current measurement unit: {unit} ({}) — all displayed dimensions use this unit.", unit_label(&unit)),
            design_state::prompt_text(design_state.as_ref()),
            self.toolbox.part_plan_context(),
            self.viewing_context(),
            if self.reference.is_some() { reference::TURN_CONTEXT_LINE.to_string() } else { String::new() },
        ]
        .into_iter()
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
        let mut content = crate::history::user_content(user_text, &images, true);
        content.push(ContentPart::InputText { text: format!("<turn_context>\n{turn_context}\n</turn_context>") });
        content.push(ContentPart::InputText { text: format!("<project_context>\n{project_context}\n</project_context>") });
        let user_with_context = InputItem::Message(MessageItem { role: Role::User, content });

        let caps = self.caps();
        let tool_defs = tools::definitions(caps);
        let tool_names: Vec<String> = tool_defs.iter().map(|t| t.name.clone()).collect();
        // 思考块和工具列表、前文绑在一起：一轮里工具列表固定、对话只追加，规格工具不延后加载
        // （和 Web 端不同），历史也只在开头（和强制压缩时）算一次。
        let modeling_active = caps.modeling && self.toolbox.is_modeling_workflow_active(&used_tool_names(&self.thread.turns));
        let dynamic = dynamic_context(&self.config.tool_limits, &tool_names, caps, modeling_active);

        let mut policy_options = PolicyOptions {
            has_reference_images: false,
            analyze_before_initial_state: self.reference.is_some() && has_new_reference_images,
            available: tool_names.clone(),
            deferred: None,
        };

        let mut state = TurnState {
            items: Vec::new(),
            usage: Usage::default(),
            timings: Vec::new(),
            final_text: String::new(),
            events: Vec::new(),
            attempts: Vec::new(),
        };
        let mut budget = Budget::new(self.config.tool_limits);
        let mut retries = 0u32;
        let mut empty_nudges = 0u32;
        let mut nudge_next = false;
        let mut force_final = false;
        let mut failed_checks = 0u32;
        let mut checked_revision: Option<usize> = None;
        let mut accepted = false;
        // 上次为审稿退回时的情形，同样的情形只提一次。
        let mut review_asked: Option<(usize, bool)> = None;
        let mut compact = false;
        let mut step: u32 = 0;
        // 追加给模型的控制提示：位置（在 `state.items` 的第几条之前）和内容。不写进历史。
        let mut hints: Vec<(usize, InputItem)> = Vec::new();
        let mut last_hint: Option<(String, usize)> = None;
        let mut frozen_history: Option<(bool, Vec<InputItem>)> = None;

        let result: Result<(), Stop> = loop {
            if let Some(message) = &image_error {
                break Err(Stop::Failed(message.clone()));
            }
            if cancel.is_cancelled() {
                break Err(Stop::Cancelled);
            }
            // 逐件建模按零件数多给步数和工具次数。
            let max_steps = self.config.max_steps + self.toolbox.extra_steps();
            budget.limits = self.toolbox.widen(self.config.tool_limits);
            if step >= max_steps {
                break Err(Stop::Failed(format!(
                    "达到本轮步骤上限（{} 步），模型仍未给出回答。",
                    max_steps
                )));
            }
            let last_step = step + 1 == max_steps;

            let current_chars = count_chars(std::slice::from_ref(&user_with_context)) + count_chars(&state.items);
            let mut input = match frozen_history.take().filter(|(compacted, _)| *compacted == compact) {
                Some((_, history)) => history,
                None => replay_history(&self.thread.turns, user_text, current_chars, self.config.context, compact),
            };
            frozen_history = Some((compact, input.clone()));
            input.push(user_with_context.clone());
            if nudge_next {
                hints.push((state.items.len(), InputItem::user_text(EMPTY_NUDGE)));
                nudge_next = false;
            }
            policy_options.has_reference_images = self.reference.as_ref().is_some_and(|r| {
                has_new_reference_images
                    || design_state::latest(&self.thread.turns, &state.items).is_some_and(|s| {
                        s.task_mode == "reference-reconstruction"
                            && r.images.iter().any(|i| s.reference_images.iter().any(|si| si.filename == i.filename))
                    })
            });
            let plan = policy::decide(step, &state.events, &state.attempts, &policy_options);
            let tool_choice = if force_final || last_step { ToolChoice::None } else { plan.tool_choice };
            if let Some(hint) = controller_hint(&tool_choice, &plan.tools) {
                // 同一个要求只说一次，项目又改过才再说。
                let mutations = state.events.iter().filter(|e| mutates_project(&e.name)).count();
                let key = Some((hint.clone(), mutations));
                if last_hint != key {
                    hints.push((state.items.len(), InputItem::user_text(hint)));
                    last_hint = key;
                }
            }
            let mut pending_hints = hints.iter().peekable();
            for (index, item) in state.items.iter().enumerate() {
                while let Some((_, hint)) = pending_hints.next_if(|(at, _)| *at <= index) {
                    input.push(hint.clone());
                }
                input.push(item.clone());
            }
            input.extend(pending_hints.map(|(_, hint)| hint.clone()));
            let request = ModelRequest {
                input,
                tools: tool_defs.clone(),
                instructions: None,
                dynamic_context: Some(dynamic.clone()),
                max_output_tokens: None,
                tool_choice: Some(tool_choice.to_value()),
                effort,
                text_format: None,
            };

            let step_started = Instant::now();
            // 本步已开始的文字和思考条目，及其种类。
            let mut started_items: HashMap<String, DeltaKind> = HashMap::new();
            let stream_result = {
                let turn_id = &turn_id;
                let started_items = &mut started_items;
                let emit = &mut emit;
                let mut on_delta = |delta: StreamDelta| {
                    let (raw_id, kind, text) = match delta {
                        StreamDelta::FirstEvent => return,
                        StreamDelta::OutputItemAdded { item_id, kind: OutputKind::Message } => {
                            (item_id, DeltaKind::AgentMessage, None)
                        }
                        StreamDelta::OutputItemAdded { item_id, kind: OutputKind::Reasoning } => {
                            (item_id, DeltaKind::Reasoning, None)
                        }
                        StreamDelta::OutputItemAdded { .. } => return,
                        StreamDelta::TextDelta { item_id, delta } => (item_id, DeltaKind::AgentMessage, Some(delta)),
                        StreamDelta::ReasoningDelta { item_id, delta } => (item_id, DeltaKind::Reasoning, Some(delta)),
                    };
                    let kind_name = if kind == DeltaKind::AgentMessage { "message" } else { "reasoning" };
                    let id = display_id(turn_id, step, &raw_id, kind_name);
                    if started_items.insert(id.clone(), kind).is_none() {
                        let item = match kind {
                            DeltaKind::AgentMessage => Item::AgentMessage { id: id.clone(), text: String::new() },
                            DeltaKind::Reasoning => Item::Reasoning { id: id.clone(), text: String::new() },
                        };
                        emit(Event::ItemStarted { item });
                    }
                    if let Some(delta) = text.filter(|d| !d.is_empty()) {
                        emit(Event::ItemDelta { item_id: id, kind, delta });
                    }
                };
                self.client.stream_step(&request, cancel, &mut on_delta).await
            };

            let result = match stream_result {
                Ok(ok) => ok,
                Err(error) if error.class == ErrorClass::Cancelled => break Err(Stop::Cancelled),
                Err(error) => {
                    // 已开始的条目作废：交给客户端收尾，重试会产生新的条目。
                    for (id, kind) in started_items {
                        let item = match kind {
                            DeltaKind::AgentMessage => Item::AgentMessage { id, text: String::new() },
                            DeltaKind::Reasoning => Item::Reasoning { id, text: String::new() },
                        };
                        emit(Event::ItemCompleted { item });
                    }
                    match self.plan_retry(&error, &mut retries, &mut compact) {
                        Some(delay) => {
                            emit(Event::TurnRetrying {
                                attempt: retries,
                                delay_ms: delay.as_millis() as u64,
                                reason: error.message.clone(),
                            });
                            if !sleep_or_cancel(delay, cancel).await {
                                break Err(Stop::Cancelled);
                            }
                            continue;
                        }
                        None => break Err(Stop::Failed(describe_error(&error))),
                    }
                }
            };
            retries = 0;
            if let Some(usage) = &result.usage {
                state.usage.add(usage);
            }
            let model_ms = step_started.elapsed().as_millis() as u64;

            // 文字和思考条目收尾。
            let mut step_text = String::new();
            let mut calls = Vec::new();
            for output in &result.output {
                match output {
                    OutputItem::Message { id, text } => {
                        let id = display_id(&turn_id, step, id, "message");
                        if !text.is_empty() || started_items.contains_key(&id) {
                            if started_items.insert(id.clone(), DeltaKind::AgentMessage).is_none() {
                                emit(Event::ItemStarted { item: Item::AgentMessage { id: id.clone(), text: String::new() } });
                            }
                            emit(Event::ItemCompleted { item: Item::AgentMessage { id, text: text.clone() } });
                        }
                        step_text.push_str(text);
                    }
                    OutputItem::Reasoning { id, summary_text, .. } => {
                        let id = display_id(&turn_id, step, id, "reasoning");
                        if !summary_text.is_empty() || started_items.contains_key(&id) {
                            if started_items.insert(id.clone(), DeltaKind::Reasoning).is_none() {
                                emit(Event::ItemStarted { item: Item::Reasoning { id: id.clone(), text: String::new() } });
                            }
                            emit(Event::ItemCompleted { item: Item::Reasoning { id, text: summary_text.clone() } });
                        }
                    }
                    OutputItem::FunctionCall { call_id, name, arguments, .. } => {
                        calls.push((call_id.clone(), name.clone(), arguments.clone()));
                    }
                }
            }
            // 被截断的一步可能带着没写完的工具调用，不回放也不执行。
            let truncated = matches!(result.finish, FinishReason::Incomplete(_));
            if truncated {
                calls.clear();
                if !step_text.is_empty() {
                    state.items.push(InputItem::assistant_text(step_text.clone()));
                }
            } else {
                state.items.extend(result.output.iter().filter_map(OutputItem::to_input));
            }

            if calls.is_empty() {
                state.timings.push(StepTiming { step, first_event_ms: result.first_event_ms, model_ms, tools_ms: 0 });
                step += 1;
                if !step_text.trim().is_empty() {
                    state.final_text = step_text;
                    // 改过模型才验收；上次验收之后什么都没动，说明模型已经知道结果，不再重复。
                    let revision = state.events.iter().filter(|e| affects_acceptance(&e.name) && e.success()).count();
                    let mutated = state.events.iter().any(|e| mutates_project(&e.name) && e.success());
                    if mutated && checked_revision != Some(revision) {
                        checked_revision = Some(revision);
                        let Some(checked) = self.final_check(&state.events, cancel).await else { break Err(Stop::Cancelled) };
                        let (issues, could_check) = match checked {
                            Ok(issues) => (issues, true),
                            Err(reason) => (vec![format!("The finished model could not be checked: {reason}")], false),
                        };
                        accepted = issues.is_empty();
                        if !accepted {
                            failed_checks += 1;
                            emit_failed_check(&turn_id, failed_checks, &issues, &mut emit);
                            if force_final || last_step || !could_check {
                                break Ok(());
                            }
                            let give_up = failed_checks > MAX_ACCEPTANCE_FIXES;
                            hints.push((state.items.len(), InputItem::user_text(acceptance_hint(&issues, give_up))));
                            force_final = give_up;
                            continue;
                        }
                    }
                    // 几何没问题了，再看做得细不细。
                    if accepted
                        && caps.detail_review
                        && !force_final
                        && step + REVIEW_STEPS <= max_steps
                        && self.toolbox.is_detailed_model()
                        && let Some((stage, request)) = review_request(&state.events)
                        && review_asked != Some(stage)
                    {
                        review_asked = Some(stage);
                        hints.push((state.items.len(), InputItem::user_text(controller_message(&request))));
                        continue;
                    }
                    break Ok(());
                }
                if empty_nudges < MAX_EMPTY_NUDGES {
                    empty_nudges += 1;
                    nudge_next = true;
                    continue;
                }
                break Err(Stop::Failed(match result.finish {
                    FinishReason::Incomplete(reason) => format!("模型输出被截断（{reason}），没有给出回答。"),
                    FinishReason::Completed => "模型连续返回空回复。".into(),
                }));
            }

            let tools_started = Instant::now();
            let mut cancelled = false;
            for (call_id, name, arguments) in calls {
                let item_id = format!("tool-{call_id}");
                emit(Event::ItemStarted {
                    item: Item::ToolCall {
                        id: item_id.clone(),
                        call_id: call_id.clone(),
                        name: name.clone(),
                        arguments: arguments.clone(),
                        output: None,
                        status: ToolCallStatus::Running,
                        images: Vec::new(),
                    },
                });
                let cancelled_output = || ToolOutput::fail("Tool execution was cancelled.");
                let was_cancelled = cancelled || cancel.is_cancelled();
                state.attempts.push((step, name.clone()));
                let output = if cancelled || cancel.is_cancelled() {
                    cancelled = true;
                    cancelled_output()
                } else if let Some(message) = budget.exhausted(&name) {
                    force_final = true;
                    ToolOutput::fail(message)
                } else {
                    // 大仿真先由内核问用户，不靠模型自觉。
                    let big = if name == tools::simulate::SIMULATE { self.toolbox.big_simulation(&arguments) } else { None };
                    let agreed = match big {
                        Some(workload) => self.confirm_simulation(&turn_id, &call_id, &workload, &mut emit, cancel).await,
                        None => Ok(()),
                    };
                    let done = match agreed {
                        Ok(()) => self.execute_tool(&turn_id, &item_id, &name, &arguments, &state.items, cancel).await,
                        Err(_) if cancel.is_cancelled() => None,
                        // 说明照样存下来，用户以后可以自己算。
                        Err(message) => Some(ToolOutput::fail(self.toolbox.save_simulation(&arguments).err().unwrap_or(message))),
                    };
                    match done {
                        Some(output) => {
                            budget.record(&name, mutates_project(&name) && !output.failed);
                            output
                        }
                        None => {
                            cancelled = true;
                            cancelled_output()
                        }
                    }
                };
                let ToolOutput { text, failed, images } = output;
                if !was_cancelled && !cancelled {
                    state.events.push(ToolEvent {
                        step,
                        name: name.clone(),
                        input: serde_json::from_str(&arguments).unwrap_or(serde_json::Value::Null),
                        output: text.clone(),
                        images: images.iter().map(|i| image_digest(&i.data)).collect(),
                    });
                }
                emit(Event::ItemCompleted {
                    item: Item::ToolCall {
                        id: item_id,
                        call_id: call_id.clone(),
                        name,
                        arguments,
                        output: Some(text.clone()),
                        status: if failed { ToolCallStatus::Failed } else { ToolCallStatus::Completed },
                        images: images
                            .iter()
                            .map(|i| ToolImage { media_type: i.media_type.clone(), data: i.data.clone() })
                            .collect(),
                    },
                });
                state.items.push(InputItem::Typed(TypedItem::FunctionCallOutput {
                    call_id,
                    output: ToolResult { text, images },
                }));
            }
            state.timings.push(StepTiming {
                step,
                first_event_ms: result.first_event_ms,
                model_ms,
                tools_ms: tools_started.elapsed().as_millis() as u64,
            });
            step += 1;
            if cancelled {
                break Err(Stop::Cancelled);
            }
        };

        let duration_ms = started.elapsed().as_millis() as u64;
        let (status, error) = match result {
            Ok(()) => {
                emit(Event::TurnCompleted {
                    turn_id: turn_id.clone(),
                    usage: state.usage,
                    duration_ms,
                    steps: state.timings,
                });
                (TurnStatus::Completed, None)
            }
            Err(Stop::Cancelled) => {
                emit(Event::TurnInterrupted { turn_id: turn_id.clone() });
                (TurnStatus::Cancelled, Some("已取消".to_string()))
            }
            Err(Stop::Failed(message)) => {
                emit(Event::TurnFailed { turn_id: turn_id.clone(), message: message.clone() });
                (TurnStatus::Failed, Some(message))
            }
        };

        // 本轮写进历史：用户原文（不带本轮上下文）和本轮所有条目。
        let record = TurnRecord {
            turn_id: turn_id.clone(),
            user_text: user_text.to_string(),
            images,
            items: state.items,
            display,
            status,
            error: error.clone(),
            usage: state.usage,
            model: self.client.model().id.clone(),
            started_at,
            completed_at: now_ms(),
        };
        self.thread.turns.push(record.clone());
        TurnOutcome {
            turn_id,
            final_text: state.final_text,
            usage: state.usage,
            status,
            error,
            record,
        }
    }

    /// 收尾验收，见 [`acceptance`]。返回不合格的说明，`Err` 是没法验收的原因；None 表示被用户中断。
    async fn final_check(&self, events: &[ToolEvent], cancel: &CancellationToken) -> Option<Result<Vec<String>, String>> {
        let spec_changed = events.iter().any(|e| changes_spec(&e.name) && e.success());
        let checked = tokio::select! {
            _ = cancel.cancelled() => return None,
            checked = tokio::time::timeout(ACCEPTANCE_WAIT, self.toolbox.final_check(spec_changed)) => checked,
        };
        Some(checked.unwrap_or_else(|_| Err(format!("rendering took longer than {} s.", ACCEPTANCE_WAIT.as_secs()))))
    }

    /// 问用户要不要算这么大的仿真。不同意时返回给模型的说明。
    /// 提问单独成一个 `ask_user` 条目，客户端按它显示提问；不进模型的历史。
    async fn confirm_simulation(
        &mut self,
        turn_id: &str,
        call_id: &str,
        workload: &Workload,
        emit: &mut (dyn FnMut(Event) + Send),
        cancel: &CancellationToken,
    ) -> Result<(), String> {
        // 没法提问时不拦在这里，工具自己会拒绝并说明。
        let Some(prompter) = self.prompter.clone() else { return Ok(()) };
        let option = |label: &str, description: &str| AskOption {
            label: label.into(),
            description: Some(description.into()),
            recommended: false,
        };
        let questions = [AskQuestion {
            header: "仿真量较大".into(),
            question: format!("这次要算 {}。现在算吗？", workload.describe()),
            options: vec![option("开始计算", "算的时候可以随时中断"), option("先不算", "让 AI 挑最要紧的几个工况")],
            allow_custom: true,
        }];
        let id = format!("ask-{call_id}");
        let item = |output: Option<String>, status| Item::ToolCall {
            id: id.clone(),
            call_id: id.clone(),
            name: ask_user::NAME.into(),
            arguments: serde_json::json!({"questions": &questions}).to_string(),
            output,
            status,
            images: Vec::new(),
        };
        emit(Event::ItemStarted { item: item(None, ToolCallStatus::Running) });
        let selections = prompter.ask(AskRequest { turn_id, item_id: &id, questions: &questions }, cancel).await;
        let answer = ask_user::result_text(&questions, &selections);
        emit(Event::ItemCompleted { item: item(Some(answer), ToolCallStatus::Completed) });
        // 花多少时间要用户明确同意，跳过不算。
        let reply = match selections.as_deref() {
            Some([AskAnswer::Option { index: 0 }]) => {
                self.toolbox.allow_big_simulation();
                return Ok(());
            }
            Some([AskAnswer::Custom { text }]) => format!("The user answered: {text}"),
            Some([AskAnswer::Option { .. }]) => "The user chose not to run it now.".into(),
            _ => "The user did not agree.".into(),
        };
        Err(format!(
            "❌ Not run: {reply} It would have been {}. Follow the answer; otherwise simulate only the cases that matter most, at most {}, and say which ones were left out. The spec is saved, so the user can also run it later with /sim or `innotitan sim`.",
            workload.describe(),
            crate::sim::FREELY
        ))
    }

    /// 执行一个工具。内核自己处理设计状态和提问，其余交给 [`Toolbox`]。
    /// 返回 None 表示执行中被取消。
    async fn execute_tool(
        &mut self,
        turn_id: &str,
        item_id: &str,
        name: &str,
        arguments: &str,
        current_items: &[InputItem],
        cancel: &CancellationToken,
    ) -> Option<ToolOutput> {
        let caps = self.caps();
        let unavailable = || ToolOutput::fail(format!("❌ Tool {name} is not available in this turn."));
        match name {
            design_state::NAME => Some(match design_state::execute(arguments) {
                Ok((_, output)) => ToolOutput::ok(output),
                Err(message) => ToolOutput::fail(message),
            }),
            ask_user::NAME => {
                let Some(prompter) = self.prompter.clone() else { return Some(unavailable()) };
                let questions = match ask_user::parse_questions(arguments) {
                    Ok(questions) => questions,
                    Err(message) => return Some(ToolOutput::fail(message)),
                };
                let request = AskRequest { turn_id, item_id, questions: &questions };
                let selections = prompter.ask(request, cancel).await;
                Some(ToolOutput::ok(ask_user::result_text(&questions, &selections)))
            }
            tools::web_search::NAME if !caps.web_search => Some(unavailable()),
            tools::web_search::NAME => tools::web_search::run(&self.client, arguments, cancel).await,
            step::NAME => {
                let Some(validator) = self.step_validator.clone() else { return Some(unavailable()) };
                let Some(target) = self.toolbox.project.render_target().map(|t| t.to_string()) else {
                    return Some(ToolOutput::fail(step::normalize_result(Err("no render target is selected".into()))));
                };
                let result = validator.validate(StepRequest { turn_id, item_id, target: &target }, cancel).await?;
                let text = step::normalize_result(result);
                let failed = !text.starts_with("{\"valid\":true");
                Some(ToolOutput { text, failed, images: Vec::new() })
            }
            review::NAME if !caps.detail_review => Some(unavailable()),
            review::NAME => {
                let images = self.toolbox.review_images().await;
                let state = design_state::latest(&self.thread.turns, current_items)
                    .and_then(|s| serde_json::to_value(s).ok());
                let ctx = VisualContext { client: &self.client, cancel };
                Some(match self.review.run(ctx, images, state, self.toolbox.outline_context()).await? {
                    Ok(text) => ToolOutput::ok(text),
                    Err(text) => ToolOutput::fail(text),
                })
            }
            reference::ANALYZE | reference::COMPARE if !caps.reference_images => Some(unavailable()),
            reference::ANALYZE => {
                let ctx = VisualContext {
                    client: &self.client,
                    cancel,
                };
                let reference = self.reference.as_mut()?;
                let text = reference.analyze(ctx, arguments).await?;
                Some(ToolOutput { failed: text.starts_with("{\"error\""), text, images: Vec::new() })
            }
            reference::COMPARE => {
                let render = self.current_render().await;
                let state = design_state::latest(&self.thread.turns, current_items)
                    .and_then(|s| serde_json::to_value(s).ok());
                let ctx = VisualContext {
                    client: &self.client,
                    cancel,
                };
                let reference = self.reference.as_ref()?;
                let text = reference.compare(ctx, arguments, render, state).await?;
                Some(ToolOutput { failed: text.starts_with("{\"error\""), text, images: Vec::new() })
            }
            _ if tools::vision::NAMES.contains(&name) && !caps.images => Some(unavailable()),
            // 只读、只等渲染的工具可以中途放弃（渲染可能要几分钟）；改文件和规格的工具跑完，
            // 免得写到一半。
            _ if interruptible(name) => tokio::select! {
                mut output = self.toolbox.execute(name, arguments) => {
                    // 仿真和零件检查不看图也有用，只是不把图发给看不了的模型。
                    if !caps.images {
                        output.images.clear();
                    }
                    Some(output)
                }
                _ = cancel.cancelled() => None,
            },
            _ => Some(self.toolbox.execute(name, arguments).await),
        }
    }

    /// 对比参考图用的当前渲染：正交四视图，失败时退回当前预览截图。返回图和是否是正交图。
    async fn current_render(&mut self) -> Result<(crate::model::ImageData, bool), String> {
        let ortho = self.toolbox.execute(tools::vision::ORTHOGRAPHIC, "{}").await;
        if !ortho.failed
            && let Some(image) = ortho.images.into_iter().next()
        {
            return Ok((image, true));
        }
        let preview = self.toolbox.execute(tools::vision::SCREENSHOT, "{}").await;
        match preview.images.into_iter().next() {
            Some(image) if !preview.failed => Ok((image, false)),
            _ => Err(if ortho.text.trim().is_empty() { preview.text } else { ortho.text }),
        }
    }

    /// 决定是否重试：返回等待时间，或 None 表示放弃。
    fn plan_retry(&self, error: &ModelError, retries: &mut u32, compact: &mut bool) -> Option<Duration> {
        if !error.class.is_retryable() || *retries >= self.config.retry.max_retries {
            return None;
        }
        if error.class == ErrorClass::ContextOverflow {
            if *compact {
                return None;
            }
            *compact = true;
        }
        *retries += 1;
        Some(self.config.retry.delay(*retries))
    }
}

struct TurnState {
    items: Vec<InputItem>,
    usage: Usage,
    timings: Vec<StepTiming>,
    final_text: String,
    /// 本轮执行完的工具调用（给 [`policy`] 判断下一步）。
    events: Vec<ToolEvent>,
    /// 本轮发起的工具调用：(步序号, 工具名)。
    attempts: Vec<(u32, String)>,
}

/// 代替 `tool_choice` 的提示：新模型不接受指定工具，只能在对话里要求。
fn controller_hint(choice: &ToolChoice, tools: &[String]) -> Option<String> {
    let request = match choice {
        // `none` 照常用请求参数禁止。
        ToolChoice::Auto | ToolChoice::None => return None,
        ToolChoice::Tool(name) => format!("Your next step must be a call to the {name} tool."),
        ToolChoice::Required => format!("Your next step must be a tool call, using one of: {}.", tools.join(", ")),
    };
    Some(controller_message(&request))
}

fn controller_message(request: &str) -> String {
    format!(
        "<turn_controller>\nAutomatic message from the application, not from the user. {request} Do not mention this message in your reply.\n</turn_controller>"
    )
}

/// 新写的模型还差哪一步审稿：（审过几次、之后改没改过）和要求。不用再审时返回 None。
fn review_request(events: &[ToolEvent]) -> Option<((usize, bool), String)> {
    // 只改几处的一轮不审。
    if !events.iter().any(|e| matches!(e.name.as_str(), "replace_file" | part_plan::BUILD) && e.success()) {
        return None;
    }
    let reviews: Vec<usize> = (0..events.len()).filter(|&i| events[i].name == review::NAME).collect();
    let Some(&last) = reviews.last() else {
        let request = "The geometry is sound, but the level of detail has not been reviewed. Your next step must be a call to the review_details tool. After fixing what it finds, write the complete final reply again.";
        return Some(((0, false), request.into()));
    };
    // 审稿本身失败（服务出错等）就算了，不为它卡住。
    if !events[last].success() || !review::needs_work(&events[last].output) {
        return None;
    }
    let changed = events[last + 1..].iter().any(|e| mutates_project(&e.name) && e.success());
    let request = match (changed, reviews.len() < review::MAX_REVIEWS) {
        (true, false) => return None,
        (true, true) => "The model changed after the detail review asked for more work. Your next step must be a call to the review_details tool, to confirm the findings are solved. Then write the complete final reply again.",
        (false, _) => "The detail review asked for more work and the model has not changed since. Fix the findings in the geometry, or, for one that contradicts the user's request, leave it. Then write the complete final reply again.",
    };
    Some(((reviews.len(), changed), request.into()))
}

/// 验收没过：前几次要求修，最后一次要求如实告诉用户。
fn acceptance_hint(issues: &[String], give_up: bool) -> String {
    let list = issues.iter().map(|i| format!("- {i}")).collect::<Vec<_>>().join("\n");
    let request = if give_up {
        "Do not call more tools. Write the final reply again, and tell the user plainly which of these problems remain."
    } else {
        "Find the cause and fix the model, then write the complete final reply again. If a finding is intended, declare it with set_acceptance. If one cannot be fixed, tell the user plainly in the reply."
    };
    controller_message(&format!("The finished model did not pass the final check:\n{list}\n{request}"))
}

/// 把没过的验收显示给用户。不进模型的历史。
fn emit_failed_check(turn_id: &str, round: u32, issues: &[String], emit: &mut (dyn FnMut(Event) + Send)) {
    let id = format!("check-{turn_id}-{round}");
    let item = |output: Option<String>, status| Item::ToolCall {
        id: id.clone(),
        call_id: id.clone(),
        name: acceptance::CHECK.into(),
        arguments: "{}".into(),
        output,
        status,
        images: Vec::new(),
    };
    emit(Event::ItemStarted { item: item(None, ToolCallStatus::Running) });
    emit(Event::ItemCompleted { item: item(Some(format!("❌ {}", issues.join("\n"))), ToolCallStatus::Failed) });
}

/// 图片内容的指纹，用来判断两次截图是否相同。
fn image_digest(data: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(data.as_bytes()).iter().take(12).map(|b| format!("{b:02x}")).collect()
}

fn describe_error(error: &ModelError) -> String {
    match error.class {
        ErrorClass::Auth => format!("{}。请检查 auth.json 里 anthropic 的密钥。", error.message),
        ErrorClass::Billing => format!("{}。模型服务的额度不足或计费未开通。", error.message),
        _ => error.message.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_delay_backs_off_and_caps() {
        let policy = RetryPolicy::default();
        assert_eq!(policy.delay(1), Duration::from_secs(1));
        assert_eq!(policy.delay(2), Duration::from_secs(2));
        assert_eq!(policy.delay(3), Duration::from_secs(4));
        assert_eq!(policy.delay(5), Duration::from_secs(8));
    }

    #[test]
    fn budget_tracks_unchanged_calls() {
        let mut budget = Budget::new(ToolLimits { max_tool_calls: 10, max_tool_calls_per_tool: 3, max_unchanged_tool_calls: 2 });
        budget.record("read_file", false);
        budget.record("read_file", false);
        assert!(budget.exhausted("get_diagnostics").unwrap().contains("2 consecutive executions"));
        budget.record("apply_edit", true);
        assert!(budget.exhausted("get_diagnostics").is_none());
        assert!(budget.exhausted("read_file").is_none());
        budget.record("read_file", false);
        assert!(budget.exhausted("read_file").unwrap().contains("3 executions of read_file"));
    }
}
