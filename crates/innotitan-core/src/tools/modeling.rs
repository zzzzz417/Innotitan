//! 规格驱动建模的 9 个工具：`enable_modeling_tools` 和按需加载的台账、模板、零件量测、验收。
//! 移植自 `modeling/tools.ts`、`modeling/partTools.ts`、`modeling/parts.ts`、`modeling/bindings.ts`、
//! `modeling/review.ts`。
//!
//! 除 `enable_modeling_tools` 外的 8 个工具默认不发给模型：本轮调用 `enable_modeling_tools` 后，
//! 或项目已有台账、源码里已有部件标记、对话里用过这些工具时才加载（见 [`is_workflow_active`]）。

use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Instant;

use regex::Regex;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::{ToolOutput, Toolbox};
use crate::modeling::integrity::{UserRequest, prepare_specification};
use crate::modeling::parts::{self, PartIndex, PartMeasurement, PartRequest};
use crate::modeling::report::{self, ReportInput};
use crate::modeling::storage::ModelingStore;
use crate::modeling::templates::{self, Category};
use crate::modeling::{
    Binding, Datum, EvidenceUnit, PartEvidence, PartMetric, Requirement, Specification, Unit, evidence,
    validate_binding,
};
use crate::project::{params_file, references};
use crate::render::{DiagnosticKind, RenderInput, Severity, View};
use crate::model::FunctionTool;

pub const ENTRY: &str = "enable_modeling_tools";
pub const DEFERRED: [&str; 8] = [
    "bind_modeling_measurement",
    "list_model_parts",
    "measure_model_parts",
    "get_modeling_spec",
    "set_modeling_spec",
    "list_modeling_templates",
    "get_modeling_template",
    "validate_modeling_spec",
];

pub const WORKFLOW_GUIDANCE: &str = "Specification-led modeling: record user requirements, units, datum/source references, tolerances and unknowns with get_modeling_spec/set_modeling_spec (the tool descriptions hold the provenance and tolerance rules). For a multi-part model, first establish named module structure, proportions and interfaces, then add details. Use list_model_parts and measure_model_parts for actual local geometry; part IDs expire on source/dependency edits, so relist before remeasurement and recheck critical unchanged parts. For repeatable local checks, keep the original requirement metric manual, preserve a unique // @studio {\"part_id\":\"…\",\"datum\":{\"origin\":[0,0,0],\"direction\":[0,0,1]}} comment immediately before a complete placed geometry call, and bind it with bind_modeling_measurement; never relocate a part_id to a different object to make a check pass. Use local source edits and visual views to ensure dimension changes do not hide windows or damage unrelated features. For electronics or mechanical tasks, check list_modeling_templates/get_modeling_template for a reusable versioned example; template defaults and guessed dimensions remain assumptions. After the final edit run validate_modeling_spec, fix failed requirements within the turn budget and preserve unknown/manual checks. Global bounds do not prove internal hole pitch, wall thickness or fit. Never delete or weaken requirements to obtain a passing report, and manage the ledger through tools without asking the user to fill forms.";

pub fn entry_guidance() -> String {
    format!(
        "Specification-led modeling tools ({}) are not loaded in this turn. Call {ENTRY} first when the user gives exact dimensions or tolerances that must be verified, asks for a requirements check or model report, needs per-part measurement, or the task is electronics/mechanical work that benefits from a versioned template; the tools become available from the next step. Skip it for simple shapes, quick edits and questions.",
        DEFERRED.join(", ")
    )
}

static STUDIO_PART_MARKER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"//\s*@studio\s*\{[^}\n]*"part_id""#).unwrap());

// ---------------------------------------------------------------------------
// 定义
// ---------------------------------------------------------------------------

fn object(properties: Value, required: &[&str]) -> Value {
    json!({"type": "object", "properties": properties, "required": required, "additionalProperties": false})
}

fn hole_reference_schema() -> Value {
    json!({
        "anyOf": [
            object(
                json!({
                    "axis": {"type": "string", "enum": ["x", "y", "z"]},
                    "near": {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3},
                    "searchRadius": {"type": "number", "exclusiveMinimum": 0, "maximum": 1_000_000}
                }),
                &["axis", "near", "searchRadius"],
            ),
            {"type": "null"}
        ]
    })
}

fn requirement_schema() -> Value {
    object(
        json!({
            "id": {"type": "string", "pattern": "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$"},
            "label": {"type": "string", "minLength": 1, "maxLength": 500},
            "target": {"type": ["number", "null"]},
            "unit": {"type": "string", "enum": ["mm", "cm", "in", "mm3", "count", "boolean", "text"]},
            "tolerance": {"type": "number", "minimum": 0, "maximum": 1_000_000},
            "relation": {"type": "string", "enum": ["equal", "minimum", "maximum"]},
            "status": {"type": "string", "enum": ["confirmed", "assumption", "unknown"]},
            "provenance": object(
                json!({
                    "kind": {"type": "string", "enum": ["user", "drawing", "datasheet", "template", "assumption"]},
                    "reference": {"type": "string", "maxLength": 500}
                }),
                &["kind", "reference"],
            ),
            "metric": {"type": "string", "enum": ["size_x", "size_y", "size_z", "volume", "shells", "watertight", "manual", "hole_diameter", "hole_distance"]},
            "feature": hole_reference_schema(),
            "peerFeature": hole_reference_schema(),
            "notes": {"type": "string", "maxLength": 2000}
        }),
        &["id", "label", "target", "unit", "tolerance", "relation", "status", "provenance", "metric", "notes"],
    )
}

fn part_id_schema() -> Value {
    json!({"type": "string", "pattern": "^[a-zA-Z][a-zA-Z0-9_-]{0,79}$"})
}

pub fn definitions() -> Vec<FunctionTool> {
    let empty = json!({"type": "object", "properties": {}, "additionalProperties": false});
    let vec3 = json!({"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3});
    vec![
        FunctionTool::new(
            ENTRY,
            "Load the specification-led modeling tools (requirements ledger, versioned templates, per-part measurement, validation report). They become available from the next step.",
            empty.clone(),
        ),
        FunctionTool::new(
            "bind_modeling_measurement",
            "Persist a measurement mapping for an existing manual requirement without changing its user target, relation, tolerance or source. Use stablePartId from list_model_parts, NOT occurrence IDs. Add a unique // @studio {\"part_id\":\"rotor\",\"datum\":{\"origin\":[0,0,0],\"direction\":[0,0,1]}} immediately before its placed geometry call through normal source-edit tools if needed. Datum is local to the call and follows known source transforms. Repeated IDs are ambiguous. Axis metrics require datum_part_id from the selected parts; others omit it. Existing mappings cannot silently switch objects or metric. validate_modeling_spec and one-click HTML export will re-resolve and render bound parts after edits; missing/ambiguous evidence stays unknown.",
            object(
                json!({
                    "expected_revision": {"type": "integer", "minimum": 0},
                    "source_fingerprint": {"type": "string", "minLength": 1, "maxLength": 500},
                    "requirement_id": {"type": "string", "minLength": 1, "maxLength": 80},
                    "part_ids": {"type": "array", "items": part_id_schema(), "minItems": 1, "maxItems": 16},
                    "metric": {"type": "string", "enum": ["size_x", "size_y", "size_z", "volume", "shells", "watertight", "radial_diameter", "axial_length"]},
                    "datum_part_id": {"anyOf": [part_id_schema(), {"type": "null"}]}
                }),
                &["expected_revision", "source_fingerprint", "requirement_id", "part_ids", "metric"],
            ),
        ),
        FunctionTool::new(
            "list_model_parts",
            "List source occurrences (named modules, arrays and operation results) for independent part measurement. Returns current source/dependency fingerprint and at most 80 entries; use query to find e.g. rotor/wheel/body and nextOffset for pagination. IDs expire on edits. Read selectionIssue; operands inside difference/hull/extrude must be measured through their complete result. No geometry is measured by this listing.",
            object(
                json!({
                    "query": {"type": ["string", "null"], "maxLength": 80},
                    "offset": {"type": "integer", "minimum": 0, "default": 0}
                }),
                &[],
            ),
        ),
        FunctionTool::new(
            "measure_model_parts",
            "Independently render 1–4 selected part groups from the current source without editing files. Use exact IDs and source_fingerprint from list_model_parts. Returns actual world-space bounds, volume, shells and watertightness. Optional axis origin/direction in source coordinates gives axial length and radialEnvelopeDiameter (2 × max distance to that axis, NOT projected width or a fitted circle). Use for rotor/tire diameters and body dimensions excluding mirrors. Re-list and re-measure after changes, including unchanged critical parts. Measurements do not automatically bind or pass ledger requirements; visual occlusion, contact, assembly/motion and FDM remain separate.",
            object(
                json!({
                    "source_fingerprint": {"type": "string", "minLength": 1, "maxLength": 500},
                    "selections": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 4,
                        "items": object(
                            json!({
                                "label": {"type": "string", "minLength": 1, "maxLength": 120},
                                "part_ids": {"type": "array", "items": {"type": "string", "maxLength": 300}, "minItems": 1, "maxItems": 16},
                                "axis": {"anyOf": [object(json!({"origin": vec3, "direction": vec3}), &["origin", "direction"]), {"type": "null"}]}
                            }),
                            &["label", "part_ids"],
                        )
                    }
                }),
                &["source_fingerprint", "selections"],
            ),
        ),
        FunctionTool::new(
            "get_modeling_spec",
            "Read the current model specification ledger and its revision before changing requirements. Facts, assumptions, sources, targets and tolerances are separate from measured evidence. Manage these facts through tools.",
            empty.clone(),
        ),
        FunctionTool::new(
            "set_modeling_spec",
            "Merge requirements using expected_revision from get_modeling_spec; omitted requirements are retained and confirmed user requirements keep their IDs, labels, units and relations. For new/changed user values, provenance.reference quotes the current user input verbatim and label uses its dimension name. Tolerance is 0 unless explicitly quoted; derived or unsupported values stay assumptions. size_x/y/z are GLOBAL bounds only (never rotor/tire diameter, body-only width, hole pitch or internal size); keep other local checks manual. Hole metrics need feature (+ peerFeature for distance) with axis, near XYZ and searchRadius in mm, matched by location, not diameter. Cannot delete or weaken user requirements.",
            object(
                json!({
                    "expected_revision": {"type": "integer", "minimum": 0},
                    "specification": object(
                        json!({
                            "title": {"type": "string", "maxLength": 500},
                            "requirements": {"type": "array", "items": requirement_schema(), "maxItems": 100}
                        }),
                        &["title", "requirements"],
                    )
                }),
                &["expected_revision", "specification"],
            ),
        ),
        FunctionTool::new(
            "list_modeling_templates",
            "List versioned self-contained electronics and mechanical OpenSCAD modeling examples. Reuse a suitable example before inventing geometry. Templates include valid parameter ranges, assertions, reference links and explicit unconfirmed assumptions.",
            object(json!({"category": {"type": "string", "enum": ["all", "electronics", "mechanical"], "default": "all"}}), &[]),
        ),
        FunctionTool::new(
            "get_modeling_template",
            "Instantiate a versioned example using bounded numerical parameters. Returns source and suggested specification without changing the project. Apply source through the normal revision-safe replace_file/apply_edit tools. Confirm actual requirements independently; a template default is not a user fact.",
            object(
                json!({
                    "id": {"type": "string"},
                    "parameters": {"type": "object", "additionalProperties": {"type": "number"}, "default": {}}
                }),
                &["id"],
            ),
        ),
        FunctionTool::new(
            "validate_modeling_spec",
            "Render the current source and compare independently measured mesh geometry with the specification ledger. Saves an in-app report with HTML export. Run after the final geometry edit; fix failed checks, keep unsupported/manual checks unknown. Source/spec changes invalidate evidence. No screenshot or target copied from the prompt is treated as a measurement.",
            empty,
        ),
    ]
}

pub fn is_modeling_tool(name: &str) -> bool {
    name == ENTRY || DEFERRED.contains(&name)
}

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

fn invalid(tool: &str, problem: impl std::fmt::Display) -> String {
    format!("❌ Invalid input for tool {tool}: {problem}")
}

fn revision(args: &Value, tool: &str) -> Result<u64, String> {
    match args.get("expected_revision") {
        Some(Value::Number(n)) if n.as_u64().is_some() => Ok(n.as_u64().unwrap_or_default()),
        Some(Value::Number(n)) if n.as_f64().is_some_and(|v| v >= 0.0 && v.fract() == 0.0) => {
            Ok(n.as_f64().unwrap_or_default() as u64)
        }
        _ => Err(invalid(tool, "expected_revision must be a non-negative integer")),
    }
}

fn string_arg<'a>(args: &'a Value, key: &str, tool: &str, max: usize) -> Result<&'a str, String> {
    let value = args.get(key).and_then(Value::as_str).ok_or_else(|| invalid(tool, format!("{key} is required")))?;
    let len = value.encode_utf16().count();
    if len == 0 || len > max {
        return Err(invalid(tool, format!("{key} must be 1-{max} characters")));
    }
    Ok(value)
}

const REQUIREMENT_KEYS: [&str; 12] = [
    "id", "label", "target", "unit", "tolerance", "relation", "status", "provenance", "metric", "feature", "peerFeature", "notes",
];

/// 模型提交的规格：去掉控制器字段和未知字段，`feature`/`peerFeature` 为 null 时视为省略。
fn proposed_specification(value: &Value) -> Result<Specification, String> {
    let map = value.as_object().ok_or("specification must be an object")?;
    let title = map.get("title").and_then(Value::as_str).ok_or("specification.title is required")?;
    let requirements = map.get("requirements").and_then(Value::as_array).ok_or("specification.requirements must be an array")?;
    if requirements.len() > 100 {
        return Err("specification.requirements: at most 100".into());
    }
    let mut parsed = Vec::new();
    for (index, item) in requirements.iter().enumerate() {
        let object = item.as_object().ok_or_else(|| format!("requirements[{index}] must be an object"))?;
        let cleaned: Map<String, Value> = object
            .iter()
            .filter(|(k, v)| REQUIREMENT_KEYS.contains(&k.as_str()) && !(matches!(k.as_str(), "feature" | "peerFeature") && v.is_null()))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let requirement: Requirement =
            serde_json::from_value(Value::Object(cleaned)).map_err(|e| format!("requirements[{index}]: {e}"))?;
        parsed.push(requirement);
    }
    Ok(Specification { title: title.to_string(), requirements: parsed, measurement_bindings: None })
}

fn part_request(value: &Value, index: usize) -> Result<PartRequest, String> {
    let at = |field: &str| format!("selections[{index}].{field}");
    let map = value.as_object().ok_or_else(|| format!("selections[{index}] must be an object"))?;
    let label = map.get("label").and_then(Value::as_str).map(str::trim).unwrap_or_default();
    if label.is_empty() || label.encode_utf16().count() > 120 {
        return Err(format!("{} must be 1-120 characters", at("label")));
    }
    let ids = map.get("part_ids").and_then(Value::as_array).ok_or_else(|| format!("{} must be an array", at("part_ids")))?;
    if ids.is_empty() || ids.len() > 16 {
        return Err(format!("{} must contain 1-16 IDs", at("part_ids")));
    }
    let part_ids = ids
        .iter()
        .map(|id| id.as_str().filter(|s| s.len() <= 300).map(str::to_string))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| format!("{} must contain strings", at("part_ids")))?;
    let axis = match map.get("axis") {
        None | Some(Value::Null) => None,
        Some(axis) => {
            let datum: Datum = serde_json::from_value(axis.clone()).map_err(|e| format!("{}: {e}", at("axis")))?;
            crate::modeling::validate_datum(&datum).map_err(|_| "Axis direction must be finite and nonzero".to_string())?;
            Some(datum)
        }
    };
    Ok(PartRequest { label: label.to_string(), part_ids, axis })
}

fn binding_unit(binding: &Binding) -> EvidenceUnit {
    match binding.metric {
        PartMetric::Volume => EvidenceUnit::Mm3,
        PartMetric::Shells => EvidenceUnit::Count,
        PartMetric::Watertight => EvidenceUnit::Boolean,
        _ => EvidenceUnit::Mm,
    }
}

fn binding_value(measurement: &PartMeasurement, binding: &Binding) -> Option<f64> {
    match binding.metric {
        PartMetric::SizeX => Some(measurement.bounds.size[0]),
        PartMetric::SizeY => Some(measurement.bounds.size[1]),
        PartMetric::SizeZ => Some(measurement.bounds.size[2]),
        PartMetric::Volume => measurement.volume,
        PartMetric::Shells => Some(measurement.shells as f64),
        PartMetric::Watertight => Some(if measurement.watertight { 1.0 } else { 0.0 }),
        PartMetric::RadialDiameter => measurement.axial.as_ref().map(|a| a.radial_envelope_diameter),
        PartMetric::AxialLength => measurement.axial.as_ref().map(|a| a.length),
    }
}

fn canonical(binding: &Binding) -> Binding {
    let mut binding = binding.clone();
    binding.part_ids.sort();
    binding
}

/// 当前源码的零件快照。
struct PartSnapshot {
    target: String,
    /// 共用参数已经并进来的源码。
    code: String,
    /// 并进来的参数从第几行开始、有几行；原来只占一行。
    inlined: Option<(usize, usize)>,
    fingerprint: String,
    index: PartIndex,
    identities: parts::Identities,
}

impl PartSnapshot {
    /// 换算回渲染目标里的行号。
    fn written_line(&self, line: usize) -> usize {
        match self.inlined {
            Some((at, added)) if line >= at + added => line + 1 - added,
            Some((at, _)) if line > at => at,
            _ => line,
        }
    }
}

/// 隔离渲染的结果。
type MeasurementCacheEntry = ((Vec<String>, Option<Datum>), Result<PartMeasurement, String>);

struct PartResult {
    request: PartRequest,
    measurement: PartMeasurement,
    warnings: Vec<String>,
}

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------

impl Toolbox {
    pub fn set_modeling_store(&mut self, store: ModelingStore) {
        self.modeling = Some(store);
    }

    pub fn has_modeling(&self) -> bool {
        self.modeling.is_some()
    }

    /// 本轮用户原话，供 `set_modeling_spec` 核对引文。
    pub fn set_user_request(&mut self, text: &str) {
        self.user_request = Some(UserRequest { turn_id: self.turn_id.clone(), text: text.to_string() });
    }

    fn modeling_scope(&self) -> Result<(&ModelingStore, String), String> {
        let store = self.modeling.as_ref().ok_or("Model/account context is no longer available / 模型或账户上下文已变更")?;
        let target = self.project.render_target().ok_or("Model/account context is no longer available / 模型或账户上下文已变更")?;
        Ok((store, ModelingStore::scope_key(self.project.root(), target)))
    }

    /// 渲染输入的指纹：渲染目标和所有项目文件（依赖可能是任意文件）。
    pub fn source_fingerprint(&self) -> String {
        let mut hasher = Sha256::new();
        hasher.update(self.project.render_target().unwrap_or_default().as_bytes());
        hasher.update([0]);
        for path in self.project.list_files() {
            hasher.update(path.as_bytes());
            hasher.update([0]);
            let bytes = std::fs::read(self.project.root().join(&path)).unwrap_or_default();
            hasher.update((bytes.len() as u64).to_le_bytes());
            hasher.update(&bytes);
        }
        let digest = hasher.finalize();
        format!("sha256:{}", digest.iter().map(|b| format!("{b:02x}")).collect::<String>())
    }

    /// 本轮开始时是否已在规格流程里：对话里用过这些工具、台账有内容、或源码有部件标记。
    pub fn is_modeling_workflow_active(&self, used_tool_names: &[String]) -> bool {
        if used_tool_names.iter().any(|n| is_modeling_tool(n)) {
            return true;
        }
        if let Ok((store, key)) = self.modeling_scope() {
            let draft = store.read(&key);
            if !draft.specification.requirements.is_empty() || draft.report.is_some() {
                return true;
            }
        }
        self.project
            .list_files()
            .iter()
            .filter_map(|path| self.project.read_file(path))
            .any(|source| STUDIO_PART_MARKER.is_match(&source))
    }

    pub(super) async fn execute_modeling(&mut self, name: &str, args: &Value) -> Result<ToolOutput, String> {
        let value = match name {
            ENTRY => Ok(json!({"status": "success", "enabledTools": DEFERRED, "guidance": WORKFLOW_GUIDANCE})),
            "get_modeling_spec" => self.get_modeling_spec().await,
            "set_modeling_spec" => self.set_modeling_spec(args),
            "list_modeling_templates" => list_templates(args),
            "get_modeling_template" => get_template(args),
            "validate_modeling_spec" => self.validate_modeling_spec().await,
            "list_model_parts" => self.list_model_parts(args),
            "measure_model_parts" => self.measure_model_parts(args).await,
            "bind_modeling_measurement" => self.bind_modeling_measurement(args),
            _ => return Err(format!("❌ Unknown tool: {name}.")),
        };
        match value {
            Ok(value) => Ok(ToolOutput::ok(value.to_string())),
            Err(message) if message.starts_with('❌') => Err(message),
            Err(message) => Err(format!("❌ {message}")),
        }
    }

    async fn get_modeling_spec(&self) -> Result<Value, String> {
        let (store, key) = self.modeling_scope()?;
        let draft = store.read(&key);
        let last_report = draft.report.as_ref().map(|report| {
            let target = self.project.render_target().unwrap_or_default();
            let fingerprint = self.source_fingerprint();
            let stale = report.target_path != target || report::is_stale(report, Some(&fingerprint), &draft.specification);
            let current = !stale;
            json!({
                "createdAt": report.created_at,
                "sourceFingerprint": report.source_fingerprint,
                "validity": if current { "current" } else { "stale" },
                "counts": if current { json!(report::report_counts(report)) } else { Value::Null },
                "historicalCounts": report::report_counts(report),
                "holes": if current { json!(report.holes.clone().unwrap_or_default()) } else { json!([]) },
                "message": if current { "Evidence matches current inputs" } else { "Historical evidence is not current acceptance. Run validate_modeling_spec again." },
            })
        });
        Ok(json!({
            "revision": draft.revision,
            "specification": draft.specification,
            "lastReport": last_report,
        }))
    }

    fn set_modeling_spec(&self, args: &Value) -> Result<Value, String> {
        let tool = "set_modeling_spec";
        let expected = revision(args, tool)?;
        let proposed = proposed_specification(args.get("specification").unwrap_or(&Value::Null)).map_err(|e| invalid(tool, e))?;
        let (store, key) = self.modeling_scope()?;
        let draft = store.read(&key);
        let prepared = prepare_specification(&draft.specification, proposed, self.user_request.as_ref())?;
        let mut next = draft.clone();
        next.specification = prepared.specification;
        let saved = store.save(&key, &next, expected)?;
        Ok(json!({
            "revision": saved.revision,
            "requirements": saved.specification.requirements.len(),
            "retainedIds": prepared.retained_ids,
            "message": "Requirements merged; omitted IDs retained. Counts cover recorded requirements only, not every user instruction. Revalidate after edits.",
        }))
    }

    /// 渲染目标的源码和项目文件（给依赖检查用）。
    fn part_snapshot(&self) -> Result<PartSnapshot, String> {
        let target = self.project.render_target().ok_or("Model context changed")?.to_string();
        let written = self.project.read_file(&target).ok_or("Model context changed")?;
        let (code, inlined) = self.with_params_inlined(&target, &written);
        let fingerprint = self.source_fingerprint();
        let mut index = parts::index_parts(&code)?;
        let files: HashMap<String, String> =
            self.project.list_files().into_iter().filter_map(|p| self.project.read_file(&p).map(|c| (p, c))).collect();
        index.issues.extend(parts::dependency_issues(&code, &target, &files));
        let identities = parts::identify(&code, &index)?;
        Ok(PartSnapshot { target, code, inlined, fingerprint, index, identities })
    }

    /// 共用参数的 `include` 换成文件内容，零件的位置才算得出来；`include` 本来就是原样插入，结果一样。
    fn with_params_inlined(&self, target: &str, source: &str) -> (String, Option<(usize, usize)>) {
        let params = params_file(target, source).and_then(|path| Some((self.project.read_file(&path)?, path)));
        let Some((params, path)) = params else { return (source.to_string(), None) };
        let mut lines: Vec<&str> = source.lines().collect();
        let Some(at) = lines.iter().position(|line| references(target, line).first().is_some_and(|r| r.path == path)) else {
            return (source.to_string(), None);
        };
        let params: Vec<&str> = params.lines().collect();
        let added = params.len();
        lines.splice(at..=at, params);
        (lines.join("\n") + "\n", Some((at + 1, added)))
    }

    fn ensure_current(&self, snapshot: &PartSnapshot) -> Result<(), String> {
        if self.project.render_target() != Some(snapshot.target.as_str()) || self.source_fingerprint() != snapshot.fingerprint {
            return Err("Source, dependencies or model context changed; list parts again / 零件清单已过期".into());
        }
        Ok(())
    }

    fn list_model_parts(&self, args: &Value) -> Result<Value, String> {
        let tool = "list_model_parts";
        let query = match args.get("query") {
            None | Some(Value::Null) => None,
            Some(Value::String(q)) if q.encode_utf16().count() <= 80 => Some(q.to_lowercase()),
            Some(_) => return Err(invalid(tool, "query must be a string of at most 80 characters")),
        };
        let offset = match args.get("offset") {
            None | Some(Value::Null) => 0,
            Some(v) => v.as_u64().ok_or_else(|| invalid(tool, "Invalid part offset"))? as usize,
        };
        let snapshot = self.part_snapshot()?;
        let index = &snapshot.index;
        let matching: Vec<(usize, &parts::Component)> = index
            .components
            .iter()
            .enumerate()
            .filter(|(_, c)| query.as_ref().is_none_or(|q| c.name.to_lowercase().contains(q)))
            .collect();
        let listed: Vec<Value> = matching
            .iter()
            .skip(offset)
            .take(80)
            .map(|(i, part)| {
                let identity = snapshot.identities.parts.iter().find(|p| p.occurrence == *i);
                json!({
                    "id": part.id,
                    "parentId": part.parent_id,
                    "name": part.name,
                    "kind": part.kind,
                    "type": part.kind_type,
                    "line": snapshot.written_line(part.line),
                    "source": part.source.chars().take(240).collect::<String>(),
                    "selectionIssue": parts::selection_issue(part, index),
                    "expansionNote": part.unresolved,
                    "stablePartId": identity.map(|p| p.part_id.clone()),
                    "datum": identity.and_then(|p| p.datum.clone()),
                    "datumIssue": identity.and_then(|p| p.datum_issue.clone()),
                })
            })
            .collect();
        self.ensure_current(&snapshot)?;
        Ok(json!({
            "sourceFingerprint": snapshot.fingerprint,
            "targetPath": snapshot.target,
            "parts": listed,
            "total": matching.len(),
            "nextOffset": if offset + 80 < matching.len() { json!(offset + 80) } else { Value::Null },
            "issues": index.issues,
            "identityIssues": snapshot.identities.issues,
            "coordinates": "OpenSCAD world/source coordinates; mm",
            "instruction": "Occurrence IDs are valid only for this fingerprint; relist after edits. stablePartId comes only from an explicit source comment immediately before the geometry call: // @studio {\"part_id\":\"rotor\",\"datum\":{\"origin\":[0,0,0],\"direction\":[0,0,1]}}. Datum is local to that placed call, transformed into source/world coordinates. Preserve IDs across edits; repeated IDs are ambiguous. Use bind_modeling_measurement to persist a manual requirement mapping. No bounds are inferred from this listing.",
        }))
    }

    /// 隔离渲染并量测。先预检全部选择，避免一个坏 ID 浪费整批渲染。
    async fn measure_parts(&self, snapshot: &PartSnapshot, requests: Vec<PartRequest>) -> Result<Vec<PartResult>, String> {
        let sources = requests
            .iter()
            .map(|r| parts::isolate(&snapshot.code, &snapshot.index, &r.part_ids))
            .collect::<Result<Vec<_>, _>>()?;
        let mut results = Vec::new();
        for (request, source) in requests.into_iter().zip(sources) {
            self.ensure_current(snapshot)?;
            let overrides = HashMap::from([(snapshot.target.clone(), source)]);
            let input = RenderInput { project: &self.project, target: &snapshot.target, overrides: &overrides };
            let rendered = self.renderer.render(&input, View::ThreeD).await.map_err(|e| e.to_string())?;
            self.ensure_current(snapshot)?;
            let errors: Vec<&str> = rendered
                .diagnostics
                .iter()
                .filter(|d| d.severity == Severity::Error || (d.severity == Severity::Warning && d.kind == DiagnosticKind::Incomplete))
                .map(|d| d.message.as_str())
                .collect();
            if !errors.is_empty() || rendered.output.trim().is_empty() {
                return Err(if errors.is_empty() { "Selected parts did not render 3D geometry".into() } else { errors.join("; ") });
            }
            let axis = request.axis.clone();
            let off = rendered.output;
            let measurement = tokio::task::spawn_blocking(move || parts::measure_part_mesh(&off, axis.as_ref()))
                .await
                .map_err(|e| e.to_string())??;
            let mut warnings = measurement.warnings.clone();
            warnings.extend(rendered.diagnostics.iter().filter(|d| d.severity == Severity::Warning).map(|d| d.message.clone()));
            results.push(PartResult { request, measurement, warnings });
        }
        self.ensure_current(snapshot)?;
        Ok(results)
    }

    async fn measure_model_parts(&self, args: &Value) -> Result<Value, String> {
        let tool = "measure_model_parts";
        let fingerprint = string_arg(args, "source_fingerprint", tool, 500)?;
        let selections = args.get("selections").and_then(Value::as_array).ok_or_else(|| invalid(tool, "selections must be an array"))?;
        if selections.is_empty() || selections.len() > 4 {
            return Err("Measure 1–4 part groups per call".into());
        }
        let requests = selections.iter().enumerate().map(|(i, s)| part_request(s, i)).collect::<Result<Vec<_>, _>>().map_err(|e| invalid(tool, e))?;
        let snapshot = self.part_snapshot()?;
        if snapshot.fingerprint != fingerprint {
            return Err("Source fingerprint changed; list parts again".into());
        }
        let results = self.measure_parts(&snapshot, requests).await?;
        let results: Vec<Value> = results
            .into_iter()
            .map(|r| {
                let mut value = json!({"label": r.request.label, "part_ids": r.request.part_ids});
                if let Some(axis) = r.request.axis {
                    value["axis"] = json!(axis);
                }
                if let (Value::Object(target), Value::Object(measured)) = (&mut value, json!(r.measurement)) {
                    target.extend(measured);
                }
                value["warnings"] = json!(r.warnings);
                value
            })
            .collect();
        Ok(json!({
            "sourceFingerprint": snapshot.fingerprint,
            "targetPath": snapshot.target,
            "results": results,
            "instruction": "Fresh measurements of explicit selected geometry. No requirement is automatically passed. Preserve this evidence, relist/re-measure after edits, and verify unchanged parts. Assembly occlusion, interference, constraints and motion are separate checks.",
        }))
    }

    fn bind_modeling_measurement(&self, args: &Value) -> Result<Value, String> {
        let tool = "bind_modeling_measurement";
        let expected = revision(args, tool)?;
        let fingerprint = string_arg(args, "source_fingerprint", tool, 500)?;
        let requirement_id = string_arg(args, "requirement_id", tool, 80)?;
        let part_ids: Vec<String> = serde_json::from_value(args.get("part_ids").cloned().unwrap_or(Value::Null))
            .map_err(|_| invalid(tool, "part_ids must be an array of part IDs"))?;
        let metric: PartMetric =
            serde_json::from_value(args.get("metric").cloned().unwrap_or(Value::Null)).map_err(|e| invalid(tool, format!("metric: {e}")))?;
        let datum_part_id = match args.get("datum_part_id") {
            None | Some(Value::Null) => None,
            Some(Value::String(id)) => Some(id.clone()),
            Some(_) => return Err(invalid(tool, "datum_part_id must be a part ID")),
        };
        let binding = canonical(&Binding { requirement_id: requirement_id.to_string(), part_ids, metric, datum_part_id });
        validate_binding(&binding).map_err(|e| invalid(tool, e))?;
        let (store, key) = self.modeling_scope()?;
        let draft = store.read(&key);
        if draft.revision != expected {
            return Err("Specification changed; read the ledger again".into());
        }
        let requirement = draft
            .specification
            .requirements
            .iter()
            .find(|r| r.id == binding.requirement_id && r.metric == crate::modeling::Metric::Manual)
            .ok_or("Bind an existing manual requirement; do not replace its user facts")?;
        let unit_ok = match binding_unit(&binding) {
            EvidenceUnit::Mm => matches!(requirement.unit, Unit::Mm | Unit::Cm | Unit::In),
            unit => requirement.unit.name() == unit.name(),
        };
        if !unit_ok {
            return Err("Measurement unit does not match the original requirement".into());
        }
        let old = draft.specification.measurement_bindings.iter().flatten().find(|b| b.requirement_id == binding.requirement_id);
        if old.is_some_and(|old| canonical(old) != binding) {
            return Err("Existing measurement mapping is protected; preserve part IDs, metric and datum / 不能通过换对象或量测方式使要求通过".into());
        }
        let snapshot = self.part_snapshot()?;
        if snapshot.fingerprint != fingerprint {
            return Err("Source changed; list parts again".into());
        }
        parts::resolve_binding(&snapshot.code, &snapshot.index, &snapshot.identities, &binding)?;
        self.ensure_current(&snapshot)?;
        let mut next = draft.clone();
        if old.is_none() {
            next.specification.measurement_bindings.get_or_insert_with(Vec::new).push(binding.clone());
        }
        let saved = store.save(&key, &next, expected)?;
        Ok(json!({
            "revision": saved.revision,
            "binding": binding,
            "message": "Mapping saved; user target, tolerance and comparison unchanged. Reports re-resolve stable source IDs and render again. This is an explicit source mapping, not a semantic/manufacturing certification.",
        }))
    }

    /// 只有新渲染的证据进报告，不复用保存的量测或提示词里的目标。
    async fn collect_bound_evidence(&self, specification: &Specification, fingerprint: &str) -> Result<Vec<PartEvidence>, String> {
        let bindings = specification.measurement_bindings.clone().unwrap_or_default();
        if bindings.is_empty() {
            return Ok(Vec::new());
        }
        let unknown = |binding: &Binding, reason: &str| PartEvidence {
            binding: binding.clone(),
            source_fingerprint: fingerprint.to_string(),
            actual: None,
            unit: binding_unit(binding),
            reason: reason.chars().take(4000).collect(),
            occurrence_ids: Vec::new(),
            datum: None,
        };
        let snapshot = match self.part_snapshot() {
            Ok(snapshot) => snapshot,
            Err(error) => return Ok(bindings.iter().map(|b| unknown(b, &error)).collect()),
        };
        if snapshot.fingerprint != fingerprint {
            return Err("Source changed during part review".into());
        }
        let mut cache: Vec<MeasurementCacheEntry> = Vec::new();
        let mut evidence = Vec::new();
        for binding in &bindings {
            self.ensure_current(&snapshot)?;
            let request = match parts::resolve_binding(&snapshot.code, &snapshot.index, &snapshot.identities, binding) {
                Ok(request) => request,
                Err(error) => {
                    evidence.push(unknown(binding, &error));
                    continue;
                }
            };
            let cache_key = (request.part_ids.clone(), request.axis.clone());
            if !cache.iter().any(|(k, _)| *k == cache_key) {
                if cache.len() >= 12 {
                    evidence.push(unknown(binding, "12 distinct part groups per report exceeded / 局部量测预算已用完"));
                    continue;
                }
                let measured = self.measure_parts(&snapshot, vec![request.clone()]).await.map(|mut r| r.remove(0).measurement);
                if measured.is_err() {
                    self.ensure_current(&snapshot)?;
                }
                cache.push((cache_key.clone(), measured));
            }
            let cached = &cache.iter().find(|(k, _)| *k == cache_key).expect("cached").1;
            let measurement = match cached {
                Ok(measurement) => measurement,
                Err(error) => {
                    evidence.push(unknown(binding, error));
                    continue;
                }
            };
            let mut reason = vec![
                format!("Isolated OFF · {} · {}", binding.part_ids.join(", "), binding.metric.name()),
                measurement.limits.to_string(),
            ];
            reason.extend(measurement.warnings.iter().cloned());
            evidence.push(PartEvidence {
                binding: binding.clone(),
                source_fingerprint: fingerprint.to_string(),
                actual: binding_value(measurement, binding),
                unit: binding_unit(binding),
                reason: reason.join(" · ").chars().take(4000).collect(),
                occurrence_ids: request.part_ids.clone(),
                datum: request.axis.clone(),
            });
        }
        self.ensure_current(&snapshot)?;
        Ok(evidence)
    }

    async fn validate_modeling_spec(&self) -> Result<Value, String> {
        let (store, key) = self.modeling_scope()?;
        let draft = store.read(&key);
        let target = self.project.render_target().ok_or("No model selected / 未选择模型")?.to_string();
        let fingerprint = self.source_fingerprint();
        let started = Instant::now();
        let overrides = HashMap::new();
        let input = RenderInput { project: &self.project, target: &target, overrides: &overrides };
        let result = self.renderer.render(&input, View::ThreeD).await.map_err(|e| e.to_string())?;
        let errors: Vec<&str> = result.errors().map(|d| d.message.as_str()).collect();
        if !errors.is_empty() || result.output.trim().is_empty() {
            return Err(if errors.is_empty() { "No 3D geometry available / 无可验收的 3D 几何".into() } else { errors.join("\n") });
        }
        let render_warnings: Vec<String> = result.warnings().map(|d| d.message.clone()).collect();
        let off = result.output;
        let evidence = tokio::task::spawn_blocking(move || evidence::inspect(&off)).await.map_err(|e| e.to_string())??;
        let part_measurements = self.collect_bound_evidence(&draft.specification, &fingerprint).await?;
        let mut warnings = evidence.warnings;
        warnings.extend(render_warnings);
        let report = report::create_report(ReportInput {
            specification: &draft.specification,
            geometry: &evidence.geometry,
            source_fingerprint: fingerprint.clone(),
            target_path: target.clone(),
            elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
            warnings,
            views: evidence.views,
            holes: evidence.holes,
            part_measurements,
        });
        if self.source_fingerprint() != fingerprint || self.project.render_target() != Some(target.as_str()) {
            return Err("Source changed during review. Run again / 验收期间源码已变更，请重新运行".into());
        }
        let mut next = draft.clone();
        next.report = Some(report.clone());
        store.save(&key, &next, draft.revision)?;
        Ok(json!({
            "counts": report::report_counts(&report),
            "checks": report.checks,
            "warnings": report.warnings,
            "holes": report.holes.clone().unwrap_or_default(),
            "views": report.views.iter().flatten().map(|v| json!({"name": v.name, "size": v.size})).collect::<Vec<_>>(),
            "sourceFingerprint": report.source_fingerprint,
            "reportAvailable": true,
        }))
    }

    /// 收尾验收用：建模规格里没通过的需求。验收跑不起来时由几何检查去报，这里不重复。
    pub(super) async fn failed_requirements(&self) -> Vec<String> {
        let Ok(result) = self.validate_modeling_spec().await else { return Vec::new() };
        let checks = result["checks"].as_array().cloned().unwrap_or_default();
        checks
            .iter()
            .filter(|check| check["status"] == "fail")
            .map(|check| {
                let text = |key: &str| check[key].as_str().unwrap_or_default().to_string();
                format!("Modeling requirement {} ({}) fails: {}", text("requirementId"), text("label"), text("reason"))
            })
            .collect()
    }

    /// 当前台账最近一次验收报告的 HTML；没有报告时返回 None。客户端"导出报告"用。
    pub fn modeling_report_html(&self) -> Result<Option<String>, String> {
        let (store, key) = self.modeling_scope()?;
        let draft = store.read(&key);
        let Some(report) = draft.report.as_ref() else { return Ok(None) };
        let target = self.project.render_target().unwrap_or_default();
        let stale = report.target_path != target || report::is_stale(report, Some(&self.source_fingerprint()), &draft.specification);
        Ok(Some(report::export_html(report, stale)))
    }
}

fn list_templates(args: &Value) -> Result<Value, String> {
    let category = match args.get("category").and_then(Value::as_str) {
        None | Some("all") => None,
        Some("electronics") => Some(Category::Electronics),
        Some("mechanical") => Some(Category::Mechanical),
        Some(_) => return Err(invalid("list_modeling_templates", "category must be all, electronics or mechanical")),
    };
    let items: Vec<Value> = templates::templates()
        .into_iter()
        .filter(|t| category.is_none_or(|c| c == t.category))
        .map(|t| {
            let parameters: Map<String, Value> = t.parameters.iter().map(|(name, p)| (name.to_string(), json!(p))).collect();
            json!({
                "id": t.id,
                "version": t.version,
                "title": t.title,
                "description": t.description,
                "category": t.category,
                "parameters": parameters,
                "references": t.references,
            })
        })
        .collect();
    Ok(Value::Array(items))
}

fn get_template(args: &Value) -> Result<Value, String> {
    let tool = "get_modeling_template";
    let id = args.get("id").and_then(Value::as_str).ok_or_else(|| invalid(tool, "id is required"))?;
    let parameters = match args.get("parameters") {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(map)) => map.clone(),
        Some(_) => return Err(invalid(tool, "parameters must be an object of numbers")),
    };
    let instance = templates::instantiate(id, &parameters)?;
    Ok(json!({
        "source": instance.code,
        "specification": instance.specification,
        "references": instance.template.references,
        "templateVersion": format!("{}@{}", instance.template.id, instance.template.version),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Project;
    use crate::render::Renderer;
    use std::sync::Arc;

    fn toolbox(dir: &std::path::Path) -> Toolbox {
        let mut toolbox = Toolbox::new(Project::open(dir.join("project")).unwrap(), Arc::new(Renderer::unavailable("找不到 OpenSCAD")));
        toolbox.set_modeling_store(ModelingStore::new(dir.join("modeling")));
        toolbox
    }

    #[tokio::test]
    async fn ledger_round_trip_through_tools() {
        let dir = tempfile::tempdir().unwrap();
        let mut tb = toolbox(dir.path());
        tb.begin_turn("t1");
        tb.set_user_request("做一个盒子，宽度 80mm");
        assert!(!tb.is_modeling_workflow_active(&[]));
        let out = tb.execute("get_modeling_spec", "{}").await;
        let value: Value = serde_json::from_str(&out.text).unwrap();
        assert_eq!(value["revision"], 0);
        assert_eq!(value["lastReport"], Value::Null);

        let spec = json!({
            "expected_revision": 0,
            "specification": {"title": "Box", "requirements": [{
                "id": "w", "label": "宽度", "target": 80, "unit": "mm", "tolerance": 0, "relation": "equal",
                "status": "confirmed", "provenance": {"kind": "user", "reference": "宽度 80mm"},
                "metric": "size_x", "feature": null, "peerFeature": null, "notes": "", "userSource": {"forged": true}
            }]}
        });
        let out = tb.execute("set_modeling_spec", &spec.to_string()).await;
        assert!(!out.failed, "{}", out.text);
        assert_eq!(serde_json::from_str::<Value>(&out.text).unwrap()["revision"], 1);
        // 旧 revision 再写被拒绝。
        let out = tb.execute("set_modeling_spec", &spec.to_string()).await;
        assert!(out.text.starts_with("❌ Specification changed"), "{}", out.text);

        let out = tb.execute("get_modeling_spec", "{}").await;
        let value: Value = serde_json::from_str(&out.text).unwrap();
        let requirement = &value["specification"]["requirements"][0];
        assert_eq!(requirement["userSource"]["quote"], "宽度 80mm");
        assert_eq!(requirement["userSource"]["turnId"], "t1");
        assert!(tb.is_modeling_workflow_active(&[]));

        // 验收需要渲染：没有 OpenSCAD 时如实报错，台账不变。
        let out = tb.execute("validate_modeling_spec", "{}").await;
        assert!(out.failed && out.text.contains("找不到 OpenSCAD"), "{}", out.text);
    }

    #[tokio::test]
    async fn templates_and_parts_listing() {
        let dir = tempfile::tempdir().unwrap();
        let mut tb = toolbox(dir.path());
        let out = tb.execute("list_modeling_templates", r#"{"category":"mechanical"}"#).await;
        let list: Value = serde_json::from_str(&out.text).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 2);
        let keys: Vec<&String> = list[0]["parameters"].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["width", "depth", "height", "wall", "hole_d"]);
        let out = tb.execute("get_modeling_template", r#"{"id":"mechanical-adapter","parameters":{"width":300}}"#).await;
        assert_eq!(out.text, "❌ width: expected 20–200");

        tb.project
            .write_file("main.scad", "// @studio {\"part_id\":\"plate\"}\ncube([10, 10, 2]);\ntranslate([20, 0, 0]) sphere(3);\n")
            .unwrap();
        let out = tb.execute("list_model_parts", "{}").await;
        let listing: Value = serde_json::from_str(&out.text).unwrap();
        assert_eq!(listing["total"], 2);
        assert_eq!(listing["parts"][0]["stablePartId"], "plate");
        assert_eq!(listing["parts"][1]["name"], "球体 1");
        assert!(listing["sourceFingerprint"].as_str().unwrap().starts_with("sha256:"));
        assert!(tb.is_modeling_workflow_active(&[]));

        // 共用参数在 params.scad 里：位置照样算得出来，行号按渲染目标报，也不当成不可信的引用。
        tb.project.write_file("params.scad", "w = 20;\nh = 5;\n").unwrap();
        tb.project.write_file("parts/lid.scad", "include <../params.scad>\nmodule lid() { cube([w, w, h]); }\nlid();\n").unwrap();
        tb.project.write_file("main.scad", "include <params.scad>\nuse <parts/lid.scad>\ntranslate([w, 0, 0]) lid();\ncube([w, 5, h]);\n").unwrap();
        let out = tb.execute("list_model_parts", "{}").await;
        let listing: Value = serde_json::from_str(&out.text).unwrap();
        assert_eq!(listing["issues"], json!([]), "{listing}");
        let lines: Vec<_> = listing["parts"].as_array().unwrap().iter().map(|p| (p["line"].as_u64().unwrap(), p["selectionIssue"].clone())).collect();
        assert_eq!(lines, [(3, Value::Null), (4, Value::Null)], "{listing}");

        // 指纹不符：拒绝量测。
        let request = json!({"source_fingerprint": "sha256:old", "selections": [{"label": "plate", "part_ids": ["object/0"]}]});
        let out = tb.execute("measure_model_parts", &request.to_string()).await;
        assert_eq!(out.text, "❌ Source fingerprint changed; list parts again");
    }
}
