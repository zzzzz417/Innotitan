//! `validate_step_export`：由宿主客户端做可编辑 STEP 重建校验。
//!
//! Web 端用 OpenSCAD 导出 CSG，再在 OpenCascade（WASM）里重建成可编辑曲面；内核没有等价实现，
//! 所以像 `ask_user` 一样发服务端请求给客户端（Electron 复用 Web 端的导出代码），客户端返回
//! `validateStepForAi` 形状的结果。不支持的宿主（终端 `exec`）不提供这个工具。

use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

pub use super::ask_user::BoxFuture;
use crate::responses::FunctionTool;

pub const NAME: &str = "validate_step_export";
const MAX_MESSAGE_CHARS: usize = 6000;

const OPERATIONS: &str = "cube, sphere, cylinder, square, circle, polygon, polyhedron, group, union, difference, intersection, color, render, multmatrix, hull, offset, linear_extrude, rotate_extrude";

pub fn guidance() -> String {
    format!(
        "Editable STEP modeling:\nPrefer STEP-compatible construction for new mechanical models when it preserves the user's design. When editable STEP is requested, record it in design-state acceptance criteria.\nSupported evaluated CSG operations: {OPERATIONS}. Use analytic primitives, booleans, XY profiles with straight constant-section extrusion, positive revolution up to 360 degrees, radial offsets and sharp delta offsets, rotation/reflection/uniform scale.\nHull is limited to polyhedra, XY polygons, equal-radius XY circles, and layered upright cylinders with the same XY center pattern. Other constructs (sphere hulls, mixed curved hulls, text(), import(), minkowski(), projection(), resize(), fill(), roof(), non-uniform scaling/shear, chamfered delta offsets, twisted or tapered extrusions) and kernel failures no longer block CAD STEP export: those subtrees are embedded as faceted mesh regions while the rest stays exact. When editable STEP is required, avoid the 3D ones so validate_step_export reports no meshedRegions; 2D text(), projection() and chamfered offsets become polygon outlines extruded into planar CAD faces and normally need no change.\nFor labels, preserve the wording and meaning using explicit polygon/circle/square geometry (e.g. seven-segment numbers), or discuss an optional display-only label with the user. Do not silently remove labels, openings, parts or other requested features. Explain any font/style change. Do not disable a requested feature, change assembly mode or switch to faceted STEP merely to pass validation.\nFor STEP repairs, inspect the current target and dependencies, preserve dimensions/parameters and assembly behavior, make localized revision-safe edits, render and call validate_step_export after the final edit. A syntax check or preflight alone is not proof of CAD export success. Only claim the tested geometry passes when this tool returns valid for the current revision; explain unresolved limits. The tool does not validate print-layout rules or save/download a file."
    )
}

pub fn definition() -> FunctionTool {
    FunctionTool::new(
        NAME,
        "Validate current project geometry using real editable CAD STEP reconstruction. Read-only; may take up to two minutes. Does not save a file, change source, use mesh fallback, or check print layout. Call after the final edit for STEP tasks; report errors or stale results honestly.",
        json!({"type": "object", "properties": {}, "additionalProperties": false}),
    )
}

/// 一次校验请求。
pub struct StepRequest<'a> {
    pub turn_id: &'a str,
    pub item_id: &'a str,
    /// 渲染目标（项目相对路径）。
    pub target: &'a str,
}

/// 宿主的 STEP 校验能力。返回客户端给的结果对象；取消时返回 None。
pub trait StepValidator: Send + Sync {
    fn validate<'a>(&'a self, request: StepRequest<'a>, cancel: &'a CancellationToken) -> BoxFuture<'a, Option<Result<Value, String>>>;
}

/// 只保留 `validateStepForAi` 的字段，消息截断，避免客户端多给的数据进到模型上下文。
pub fn normalize_result(result: Result<Value, String>) -> String {
    let value = match result {
        Ok(Value::Object(map)) => map,
        Ok(_) => return failure("STEP validation returned an invalid result."),
        Err(error) => return failure(&format!("STEP validation is unavailable: {error}")),
    };
    let mut out = Map::new();
    out.insert("valid".into(), json!(value.get("valid").and_then(Value::as_bool).unwrap_or(false)));
    if value.get("stale").and_then(Value::as_bool) == Some(true) {
        out.insert("stale".into(), json!(true));
    }
    if let Some(target) = value.get("target").and_then(Value::as_str) {
        out.insert("target".into(), json!(target));
    }
    if let Some(bytes) = value.get("bytes").and_then(Value::as_u64) {
        out.insert("bytes".into(), json!(bytes));
    }
    if let Some(regions) = value.get("meshedRegions").and_then(Value::as_array) {
        let regions: Vec<Value> = regions.iter().filter_map(Value::as_str).take(200).map(|s| json!(s)).collect();
        out.insert("meshedRegions".into(), Value::Array(regions));
    }
    let message: String = value.get("message").and_then(Value::as_str).unwrap_or_default().chars().take(MAX_MESSAGE_CHARS).collect();
    out.insert("message".into(), json!(message));
    Value::Object(out).to_string()
}

fn failure(message: &str) -> String {
    json!({"valid": false, "message": message}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_known_fields() {
        let result = normalize_result(Ok(json!({
            "valid": true, "target": "main.scad", "bytes": 1234, "meshedRegions": ["text"], "message": "ok", "secret": "x"
        })));
        assert_eq!(result, r#"{"valid":true,"target":"main.scad","bytes":1234,"meshedRegions":["text"],"message":"ok"}"#);
        assert_eq!(normalize_result(Err("timeout".into())), r#"{"valid":false,"message":"STEP validation is unavailable: timeout"}"#);
        assert!(guidance().contains("Supported evaluated CSG operations: cube, sphere"));
    }
}
