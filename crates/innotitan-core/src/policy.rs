//! 每一步请求前决定提供哪些工具、要不要强制调用某个工具。移植自 CAD 仓库
//! `apps/ui/src/utils/aiTurnPolicy.ts`（`decideAiTurnStep`）和 `aiTurnCompletion.ts` 里用到的判断。
//!
//! - 参考图流程由控制器驱动：先分析参考图，记设计状态，每次改动几何后对比渲染。
//! - 普通轮次：改动后没有编译或几何证据时强制检查一次。
//! - 改动后同样的观察工具、同样的参数和结果出现 3 次，强制给出回答（避免原地打转）。
//! - 每步的工具列表保持稳定（提示词缓存前缀），延后加载的工具在入口工具成功后才加入。

use serde_json::Value;

use crate::tools::{design_state, outline, part_plan};

pub const ANALYZE_REFERENCE_IMAGES: &str = "analyze_reference_images";
pub const COMPARE_REFERENCE_TO_RENDER: &str = "compare_reference_to_render";
const CONTROLLER_TOOLS: [&str; 2] = [ANALYZE_REFERENCE_IMAGES, COMPARE_REFERENCE_TO_RENDER];

pub const MUTATING_TOOLS: [&str; 6] = ["apply_edit", "replace_file", "create_file", "set_render_target", part_plan::BUILD, part_plan::INSTALL];
const EVIDENCE_TOOLS: [&str; 5] = [
    "inspect_geometry",
    "get_preview_screenshot",
    "get_orthographic_views",
    "get_section_view",
    COMPARE_REFERENCE_TO_RENDER,
];
const OBSERVATION_TOOLS: [&str; 9] = [
    "get_project_context",
    "list_folder_contents",
    "read_file",
    "get_diagnostics",
    "inspect_geometry",
    "get_preview_screenshot",
    "get_orthographic_views",
    "get_section_view",
    "validate_step_export",
];
const CORRECTION_TOOLS: [&str; 11] =
    [outline::NAME, part_plan::PLAN, part_plan::BUILD, part_plan::INSTALL, "get_project_context", "list_folder_contents", "read_file", "apply_edit", "replace_file", "get_diagnostics", "inspect_geometry"];

/// 一次执行完的工具调用。
#[derive(Debug, Clone)]
pub struct ToolEvent {
    pub step: u32,
    pub name: String,
    pub input: Value,
    pub output: String,
    /// 图片输出的指纹（同样的截图算同样的结果）。
    pub images: Vec<String>,
}

impl ToolEvent {
    pub fn success(&self) -> bool {
        is_successful_output(&self.output)
    }
}

/// 同 `isSuccessfulToolOutput`：字符串以 ❌ 开头失败；对象带 `error` 失败，带 `status` 时只有
/// `success` 算成功。
pub fn is_successful_output(output: &str) -> bool {
    match serde_json::from_str::<Value>(output) {
        Ok(Value::Object(map)) => {
            if map.contains_key("error") {
                return false;
            }
            match map.get("status") {
                Some(status) => status == "success",
                None => true,
            }
        }
        _ => !output.trim_start().starts_with('❌'),
    }
}

/// 同 `isCleanDiagnosticsOutput`。
fn is_clean_diagnostics(output: &str) -> bool {
    output.starts_with("✅ No errors or warnings.")
        || (output.starts_with("Current diagnostics:") && !output.lines().any(|l| l.starts_with("[Error]")))
}

/// 同 `mutationEvidence`：编辑类工具写盘前已编译检查；渲染目标及时重新渲染时结果里带几何。
fn mutation_evidence(event: &ToolEvent) -> (bool, bool) {
    // 逐件建模每次都编译并量过这一件。
    if matches!(event.name.as_str(), part_plan::BUILD | part_plan::INSTALL) {
        return (event.success(), event.success());
    }
    if !matches!(event.name.as_str(), "apply_edit" | "replace_file") || !event.success() {
        return (false, false);
    }
    (true, event.output.contains("Rendered geometry after this edit:"))
}

/// 工具调用方式。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToolChoice {
    Auto,
    None,
    Required,
    Tool(String),
}

impl ToolChoice {
    /// Responses 请求里的 `tool_choice`。
    pub fn to_value(&self) -> Value {
        match self {
            ToolChoice::Auto => Value::from("auto"),
            ToolChoice::None => Value::from("none"),
            ToolChoice::Required => Value::from("required"),
            ToolChoice::Tool(name) => serde_json::json!({"type": "function", "name": name}),
        }
    }
}

/// 这一步的决定：调用方式和提供的工具（按本轮完整列表的顺序）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepPlan {
    pub tool_choice: ToolChoice,
    pub tools: Vec<String>,
}

/// 延后加载的工具组（建模规格工具）。
#[derive(Debug, Clone)]
pub struct Deferred {
    pub tools: Vec<String>,
    pub entry: String,
    pub active_at_start: bool,
}

#[derive(Debug, Clone)]
pub struct PolicyOptions {
    pub has_reference_images: bool,
    pub analyze_before_initial_state: bool,
    /// 本轮完整的工具列表（顺序即请求里的顺序）。
    pub available: Vec<String>,
    pub deferred: Option<Deferred>,
}

const MAX_DESIGN_STATE_ATTEMPTS: usize = 2;
const MAX_REFERENCE_ANALYSIS_ATTEMPTS: usize = 2;
const MAX_VISUAL_REVIEWS: usize = 3;
const MAX_FORCED_CORRECTION_STEPS: u32 = 4;
const MAX_IDENTICAL_OBSERVATION_CALLS: usize = 3;
const MAX_VERIFICATION_ATTEMPTS: usize = 2;

/// `decideAiTurnPreparation` 的结果：没给的字段由 `decide` 补成稳定列表。
#[derive(Default)]
struct Preparation {
    choice: Option<ToolChoice>,
    tools: Option<Vec<String>>,
}

fn force(name: &str) -> Preparation {
    Preparation { choice: Some(ToolChoice::Tool(name.into())), tools: None }
}

fn ordinary(options: &PolicyOptions) -> Preparation {
    Preparation {
        choice: None,
        tools: Some(options.available.iter().filter(|n| !CONTROLLER_TOOLS.contains(&n.as_str())).cloned().collect()),
    }
}

fn latest(events: &[ToolEvent], predicate: impl Fn(&ToolEvent) -> bool) -> Option<&ToolEvent> {
    events.iter().rev().find(|e| predicate(e))
}

fn verdict(output: &str) -> Option<String> {
    let value: Value = serde_json::from_str(output).ok()?;
    if value.get("error").is_some() {
        return None;
    }
    value.get("verdict").and_then(Value::as_str).filter(|v| matches!(*v, "pass" | "needs-refinement")).map(str::to_string)
}

/// 键排序后的 JSON，同 `stableSerialize`。serde_json 的对象默认按键排序。
fn stable(value: &Value) -> String {
    value.to_string()
}

fn repeated_observation(events: &[ToolEvent]) -> bool {
    let last_mutation = events
        .iter()
        .filter(|e| MUTATING_TOOLS.contains(&e.name.as_str()) && e.success())
        .map(|e| e.step as i64)
        .max()
        .unwrap_or(-1);
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for event in events {
        if event.step as i64 <= last_mutation || !OBSERVATION_TOOLS.contains(&event.name.as_str()) || !event.success() {
            continue;
        }
        let signature = format!("{}\u{0}{}\u{0}{}\u{0}{}", event.name, stable(&event.input), event.output, event.images.join(","));
        let count = counts.get(&signature).copied().unwrap_or(0) + 1;
        if count >= MAX_IDENTICAL_OBSERVATION_CALLS {
            return true;
        }
        counts.insert(signature, count);
    }
    false
}

fn post_mutation_verification(events: &[ToolEvent], attempts: &[(u32, String)], options: &PolicyOptions) -> Preparation {
    let Some(mutation) = latest(events, |e| MUTATING_TOOLS.contains(&e.name.as_str()) && e.success()) else {
        return ordinary(options);
    };
    let later: Vec<&ToolEvent> = events.iter().filter(|e| e.step > mutation.step).collect();
    let can_attempt = |name: &str| {
        options.available.iter().any(|n| n == name)
            && attempts.iter().filter(|(step, n)| n == name && *step > mutation.step).count() < MAX_VERIFICATION_ATTEMPTS
    };
    let (compiled, geometry) = mutation_evidence(mutation);
    let diagnostics: Vec<&&ToolEvent> = later.iter().filter(|e| e.name == "get_diagnostics").collect();
    if diagnostics.is_empty() && !compiled {
        if can_attempt("get_diagnostics") {
            return force("get_diagnostics");
        }
        return ordinary(options);
    }
    if let Some(last) = diagnostics.last()
        && !is_clean_diagnostics(&last.output)
    {
        return ordinary(options);
    }
    let evidence = geometry || later.iter().any(|e| EVIDENCE_TOOLS.contains(&e.name.as_str()) && e.success());
    if !evidence && let Some(tool) = ["inspect_geometry", "get_preview_screenshot"].into_iter().find(|n| can_attempt(n)) {
        return force(tool);
    }
    ordinary(options)
}

/// 同 `decideAiTurnPreparation`。`step` 是已完成的步数。
fn prepare(step: u32, events: &[ToolEvent], attempts: &[(u32, String)], options: &PolicyOptions) -> Preparation {
    let count_attempts = |name: &str| attempts.iter().filter(|(_, n)| n == name).count();
    let latest_analysis = latest(events, |e| e.name == ANALYZE_REFERENCE_IMAGES && e.success());
    let can_analyze =
        latest_analysis.is_none() && count_attempts(ANALYZE_REFERENCE_IMAGES) < MAX_REFERENCE_ANALYSIS_ATTEMPTS;
    let references = options.has_reference_images;
    if references && options.analyze_before_initial_state && can_analyze {
        return force(ANALYZE_REFERENCE_IMAGES);
    }
    if repeated_observation(events) {
        return Preparation { choice: Some(ToolChoice::None), tools: None };
    }
    // 普通轮次的设计状态由模型自己决定；只有参考图流程由控制器驱动。
    if !references {
        return post_mutation_verification(events, attempts, options);
    }
    let latest_state = latest(events, |e| e.name == design_state::NAME && e.success());
    if latest_state.is_none() && count_attempts(design_state::NAME) < MAX_DESIGN_STATE_ATTEMPTS {
        return force(design_state::NAME);
    }
    let state_step = latest_state.map(|e| e.step as i64).unwrap_or(-1);
    let state_attempts_after = |after: u32| {
        attempts.iter().filter(|(step, n)| n == design_state::NAME && *step > after).count()
    };
    if can_analyze {
        return force(ANALYZE_REFERENCE_IMAGES);
    }
    if let Some(analysis) = latest_analysis
        && analysis.step as i64 > state_step
        && state_attempts_after(analysis.step) < MAX_DESIGN_STATE_ATTEMPTS
    {
        return force(design_state::NAME);
    }
    // 零件还没做全时不拿半成品去和参考图比。
    let unfinished = |e: &ToolEvent| {
        matches!(e.name.as_str(), part_plan::BUILD | part_plan::INSTALL)
            && (e.output.contains(part_plan::REMAINING) || e.output.contains(part_plan::NOT_INSTALLED))
    };
    let latest_mutation = latest(events, |e| MUTATING_TOOLS.contains(&e.name.as_str()) && e.success()).filter(|e| !unfinished(e));
    let latest_review = latest(events, |e| e.name == COMPARE_REFERENCE_TO_RENDER);
    let reviews = events.iter().filter(|e| e.name == COMPARE_REFERENCE_TO_RENDER).count();
    if let Some(mutation) = latest_mutation
        && latest_review.is_none_or(|review| mutation.step > review.step)
        && reviews < MAX_VISUAL_REVIEWS
    {
        return force(COMPARE_REFERENCE_TO_RENDER);
    }
    if let Some(review) = latest_review
        && review.step as i64 > state_step
        && state_attempts_after(review.step) < MAX_DESIGN_STATE_ATTEMPTS
    {
        return force(design_state::NAME);
    }
    if let Some(review) = latest_review
        && verdict(&review.output).as_deref() == Some("needs-refinement")
        && latest_mutation.is_none_or(|mutation| mutation.step < review.step)
        && step.saturating_sub(review.step + 1) < MAX_FORCED_CORRECTION_STEPS
    {
        return Preparation {
            choice: Some(ToolChoice::Required),
            tools: Some(CORRECTION_TOOLS.iter().map(|s| s.to_string()).collect()),
        };
    }
    post_mutation_verification(events, attempts, options)
}

/// 同 `decideAiTurnStep`：每步的工具列表固定为稳定列表（被强制的控制器工具另加），
/// 延后加载的工具只在入口工具成功后的下一步加入一次。
pub fn decide(step: u32, events: &[ToolEvent], attempts: &[(u32, String)], options: &PolicyOptions) -> StepPlan {
    let preparation = prepare(step, events, attempts, options);
    let withheld: Vec<&str> = match &options.deferred {
        None => Vec::new(),
        Some(deferred) => {
            let entered = deferred.active_at_start || events.iter().any(|e| e.name == deferred.entry && e.success());
            if !entered {
                deferred.tools.iter().map(String::as_str).collect()
            } else if deferred.active_at_start {
                vec![deferred.entry.as_str()]
            } else {
                Vec::new()
            }
        }
    };
    let offered = |name: &str| !withheld.contains(&name) && options.available.iter().any(|n| n == name);
    // 保持本轮完整列表的顺序。
    let ordered = |names: &[String]| -> Vec<String> {
        options.available.iter().filter(|n| names.contains(n) && offered(n)).cloned().collect()
    };
    let choice = preparation.choice.unwrap_or(ToolChoice::Auto);
    if let Some(tools) = preparation.tools.filter(|_| !matches!(choice, ToolChoice::Tool(_))) {
        return StepPlan { tool_choice: choice, tools: ordered(&tools) };
    }
    let mut stable: Vec<String> = options
        .available
        .iter()
        .filter(|n| !CONTROLLER_TOOLS.contains(&n.as_str()) && offered(n))
        .cloned()
        .collect();
    if let ToolChoice::Tool(forced) = &choice
        && !stable.contains(forced)
    {
        stable.push(forced.clone());
    }
    StepPlan { tool_choice: choice, tools: stable }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn event(step: u32, name: &str, output: &str) -> ToolEvent {
        ToolEvent { step, name: name.into(), input: json!({}), output: output.into(), images: vec![] }
    }

    fn options(references: bool) -> PolicyOptions {
        PolicyOptions {
            has_reference_images: references,
            analyze_before_initial_state: references,
            available: [
                "enable_modeling_tools",
                "get_modeling_spec",
                "read_file",
                "inspect_geometry",
                "get_preview_screenshot",
                "apply_edit",
                "set_render_target",
                "get_diagnostics",
                "update_design_state",
                ANALYZE_REFERENCE_IMAGES,
                COMPARE_REFERENCE_TO_RENDER,
            ]
            .map(String::from)
            .to_vec(),
            deferred: Some(Deferred {
                tools: vec!["get_modeling_spec".into()],
                entry: "enable_modeling_tools".into(),
                active_at_start: false,
            }),
        }
    }

    #[test]
    fn deferred_tools_join_after_the_entry_tool() {
        let plan = decide(0, &[], &[], &options(false));
        assert_eq!(plan.tool_choice, ToolChoice::Auto);
        assert!(!plan.tools.contains(&"get_modeling_spec".to_string()));
        assert!(!plan.tools.contains(&ANALYZE_REFERENCE_IMAGES.to_string()));
        let events = [event(0, "enable_modeling_tools", r#"{"status":"success"}"#)];
        let plan = decide(1, &events, &[(0, "enable_modeling_tools".into())], &options(false));
        assert_eq!(plan.tools[..2], ["enable_modeling_tools", "get_modeling_spec"].map(String::from));
    }

    #[test]
    fn unchecked_mutations_are_verified() {
        let events = [event(0, "set_render_target", "✅ Render target changed to a.scad.")];
        let attempts = [(0, "set_render_target".to_string())];
        assert_eq!(decide(1, &events, &attempts, &options(false)).tool_choice, ToolChoice::Tool("get_diagnostics".into()));
        let events = [event(0, "apply_edit", "✅ Edit applied successfully.")];
        assert_eq!(decide(1, &events, &attempts, &options(false)).tool_choice, ToolChoice::Tool("inspect_geometry".into()));
        let events = [event(0, "apply_edit", "✅ Edit applied successfully.\n\nRendered geometry after this edit:\nModel: 1 shell")];
        assert_eq!(decide(1, &events, &attempts, &options(false)).tool_choice, ToolChoice::Auto);
    }

    #[test]
    fn identical_observations_force_an_answer() {
        let events: Vec<_> = (0..3).map(|i| event(i, "inspect_geometry", "Model: 1 shell")).collect();
        assert_eq!(decide(3, &events[..2], &[], &options(false)).tool_choice, ToolChoice::Auto);
        assert_eq!(decide(3, &events, &[], &options(false)).tool_choice, ToolChoice::None);
    }

    #[test]
    fn reference_workflow_is_controller_driven() {
        let opts = options(true);
        let plan = decide(0, &[], &[], &opts);
        assert_eq!(plan.tool_choice, ToolChoice::Tool(ANALYZE_REFERENCE_IMAGES.into()));
        assert!(plan.tools.contains(&ANALYZE_REFERENCE_IMAGES.to_string()));
        let mut events = vec![event(0, ANALYZE_REFERENCE_IMAGES, r#"{"status":"success","analysis":{}}"#)];
        let mut attempts = vec![(0, ANALYZE_REFERENCE_IMAGES.to_string())];
        assert_eq!(decide(1, &events, &attempts, &opts).tool_choice, ToolChoice::Tool("update_design_state".into()));
        events.push(event(1, "update_design_state", r#"{"status":"success"}"#));
        attempts.push((1, "update_design_state".into()));
        assert_eq!(decide(2, &events, &attempts, &opts).tool_choice, ToolChoice::Auto);
        events.push(event(2, "apply_edit", "✅ Edit applied successfully.\n\nRendered geometry after this edit:\nx"));
        assert_eq!(decide(3, &events, &attempts, &opts).tool_choice, ToolChoice::Tool(COMPARE_REFERENCE_TO_RENDER.into()));
        events.push(event(3, COMPARE_REFERENCE_TO_RENDER, r#"{"status":"success","verdict":"needs-refinement"}"#));
        assert_eq!(decide(4, &events, &attempts, &opts).tool_choice, ToolChoice::Tool("update_design_state".into()));
        events.push(event(4, "update_design_state", r#"{"status":"success"}"#));
        attempts.push((4, "update_design_state".into()));
        let plan = decide(5, &events, &attempts, &opts);
        assert_eq!(plan.tool_choice, ToolChoice::Required);
        assert_eq!(plan.tools, ["read_file", "inspect_geometry", "apply_edit", "get_diagnostics"].map(String::from));
    }

    #[test]
    fn success_follows_the_web_rules() {
        assert!(is_successful_output("✅ ok"));
        assert!(!is_successful_output("  ❌ no"));
        assert!(!is_successful_output(r#"{"error":"x"}"#));
        assert!(!is_successful_output(r#"{"status":"answered"}"#));
        assert!(is_successful_output(r#"{"query":"q"}"#));
    }
}
