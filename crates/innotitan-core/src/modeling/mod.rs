//! 规格驱动建模：需求台账、验收报告、模板、零件量测。
//! 移植自 CAD 仓库 `apps/ui/src/services/modeling/` 和 `packages/shared/src/modelingContracts.ts`。
//!
//! 台账按"项目目录 + 渲染目标"存在本机 `~/.innotitan/modeling/`，不上传。字段名与 Web 端一致
//! （camelCase），方便以后互相导入。

pub mod evidence;
pub mod integrity;
pub mod parts;
pub mod report;
pub mod storage;
pub mod templates;

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

pub type Vec3 = [f64; 3];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Axis {
    X,
    Y,
    Z,
}

impl Axis {
    pub fn index(self) -> usize {
        match self {
            Axis::X => 0,
            Axis::Y => 1,
            Axis::Z => 2,
        }
    }

    pub fn from_index(index: usize) -> Self {
        [Axis::X, Axis::Y, Axis::Z][index]
    }

    pub fn name(self) -> &'static str {
        ["x", "y", "z"][self.index()]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Unit {
    #[serde(rename = "mm")]
    Mm,
    #[serde(rename = "cm")]
    Cm,
    #[serde(rename = "in")]
    In,
    #[serde(rename = "mm3")]
    Mm3,
    #[serde(rename = "count")]
    Count,
    #[serde(rename = "boolean")]
    Boolean,
    #[serde(rename = "text")]
    Text,
}

impl Unit {
    pub fn name(self) -> &'static str {
        match self {
            Unit::Mm => "mm",
            Unit::Cm => "cm",
            Unit::In => "in",
            Unit::Mm3 => "mm3",
            Unit::Count => "count",
            Unit::Boolean => "boolean",
            Unit::Text => "text",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Relation {
    Equal,
    Minimum,
    Maximum,
}

impl Relation {
    pub fn name(self) -> &'static str {
        match self {
            Relation::Equal => "equal",
            Relation::Minimum => "minimum",
            Relation::Maximum => "maximum",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Confirmed,
    Assumption,
    Unknown,
}

impl Status {
    pub fn name(self) -> &'static str {
        match self {
            Status::Confirmed => "confirmed",
            Status::Assumption => "assumption",
            Status::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    User,
    Drawing,
    Datasheet,
    Template,
    Assumption,
}

impl SourceKind {
    pub fn name(self) -> &'static str {
        match self {
            SourceKind::User => "user",
            SourceKind::Drawing => "drawing",
            SourceKind::Datasheet => "datasheet",
            SourceKind::Template => "template",
            SourceKind::Assumption => "assumption",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Metric {
    SizeX,
    SizeY,
    SizeZ,
    Volume,
    Shells,
    Watertight,
    Manual,
    HoleDiameter,
    HoleDistance,
}

impl Metric {
    pub fn is_size(self) -> bool {
        matches!(self, Metric::SizeX | Metric::SizeY | Metric::SizeZ)
    }

    pub fn is_hole(self) -> bool {
        matches!(self, Metric::HoleDiameter | Metric::HoleDistance)
    }
}

/// 零件量测的方式（绑定到 manual 要求上）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PartMetric {
    SizeX,
    SizeY,
    SizeZ,
    Volume,
    Shells,
    Watertight,
    RadialDiameter,
    AxialLength,
}

impl PartMetric {
    pub fn is_axial(self) -> bool {
        matches!(self, PartMetric::RadialDiameter | PartMetric::AxialLength)
    }

    pub fn name(self) -> &'static str {
        match self {
            PartMetric::SizeX => "size_x",
            PartMetric::SizeY => "size_y",
            PartMetric::SizeZ => "size_z",
            PartMetric::Volume => "volume",
            PartMetric::Shells => "shells",
            PartMetric::Watertight => "watertight",
            PartMetric::RadialDiameter => "radial_diameter",
            PartMetric::AxialLength => "axial_length",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HoleReference {
    pub axis: Axis,
    /// 源码坐标（mm），与期望直径、距离无关。
    pub near: Vec3,
    pub search_radius: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Provenance {
    pub kind: SourceKind,
    pub reference: String,
}

/// 控制器写入的用户原话证据；模型的输入里不能带。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UserSource {
    pub policy: String,
    pub turn_id: String,
    pub quote: String,
    pub original_quote: String,
    pub requirement_key: String,
}

pub const USER_SOURCE_POLICY: &str = "quoted-user-input-v1";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Requirement {
    pub id: String,
    pub label: String,
    pub target: Option<f64>,
    pub unit: Unit,
    pub tolerance: f64,
    pub relation: Relation,
    pub status: Status,
    pub provenance: Provenance,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_source: Option<UserSource>,
    pub metric: Metric,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feature: Option<HoleReference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_feature: Option<HoleReference>,
    pub notes: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Datum {
    pub origin: Vec3,
    pub direction: Vec3,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub requirement_id: String,
    pub part_ids: Vec<String>,
    pub metric: PartMetric,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub datum_part_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Specification {
    pub title: String,
    pub requirements: Vec<Requirement>,
    /// 控制器管理的映射；普通的要求编辑不能删改。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub measurement_bindings: Option<Vec<Binding>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckStatus {
    Pass,
    Fail,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Check {
    pub requirement_id: String,
    pub label: String,
    pub status: CheckStatus,
    pub actual: Option<f64>,
    pub unit: String,
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewName {
    Front,
    Top,
    Right,
    Iso,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct View {
    pub name: ViewName,
    pub size: [f64; 2],
    pub visible_path: String,
    pub hidden_path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Hole {
    pub axis: Axis,
    pub center: Vec3,
    pub diameter: f64,
    pub low: f64,
    pub high: f64,
    pub through: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EvidenceUnit {
    Mm,
    Mm3,
    Count,
    Boolean,
}

impl EvidenceUnit {
    pub fn name(self) -> &'static str {
        match self {
            EvidenceUnit::Mm => "mm",
            EvidenceUnit::Mm3 => "mm3",
            EvidenceUnit::Count => "count",
            EvidenceUnit::Boolean => "boolean",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PartEvidence {
    pub binding: Binding,
    pub source_fingerprint: String,
    pub actual: Option<f64>,
    pub unit: EvidenceUnit,
    pub reason: String,
    pub occurrence_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub datum: Option<Datum>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportGeometry {
    pub size: Vec3,
    pub volume: Option<f64>,
    pub shells: usize,
    pub triangles: usize,
    pub watertight: bool,
}

pub const REPORT_METHOD: &str = "OpenSCAD OFF mesh / model units assumed mm";
pub const VALIDATION_VERSION: u8 = 3;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    pub schema_version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub validation_version: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires_review: Option<bool>,
    pub created_at: String,
    pub source_fingerprint: String,
    pub target_path: String,
    pub specification: Specification,
    pub checks: Vec<Check>,
    pub geometry: ReportGeometry,
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub views: Option<Vec<View>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub holes: Option<Vec<Hole>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part_measurements: Option<Vec<PartEvidence>>,
    pub elapsed_ms: f64,
    pub method: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft {
    pub schema_version: u8,
    pub revision: u64,
    pub specification: Specification,
    pub report: Option<Report>,
}

impl Default for Draft {
    fn default() -> Self {
        Self { schema_version: 1, revision: 0, specification: Specification::default(), report: None }
    }
}

// ---------------------------------------------------------------------------
// 校验（同 zod schema）
// ---------------------------------------------------------------------------

static REQUIREMENT_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$").unwrap());
static PART_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-zA-Z][a-zA-Z0-9_-]{0,79}$").unwrap());
static PATH_DATA: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[ML0-9. ,-]*$").unwrap());

pub fn is_part_id(value: &str) -> bool {
    PART_ID.is_match(value)
}

fn text_len(value: &str) -> usize {
    value.encode_utf16().count()
}

/// `shortText`：去掉首尾空白，最多 500。
fn short_text(field: &str, value: &mut String, min: usize) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.len() != value.len() {
        *value = trimmed.to_string();
    }
    let len = text_len(value);
    if len > 500 {
        return Err(format!("{field}: at most 500 characters"));
    }
    if len < min {
        return Err(format!("{field}: required"));
    }
    Ok(())
}

fn finite(field: &str, value: f64) -> Result<(), String> {
    if value.is_finite() { Ok(()) } else { Err(format!("{field}: expected a finite number")) }
}

fn vec3(field: &str, value: &Vec3) -> Result<(), String> {
    value.iter().try_for_each(|v| finite(field, *v))
}

fn hole_reference(field: &str, value: &HoleReference) -> Result<(), String> {
    vec3(&format!("{field}.near"), &value.near)?;
    if !(value.search_radius.is_finite() && value.search_radius > 0.0 && value.search_radius <= 1e6) {
        return Err(format!("{field}.searchRadius: expected 0 < searchRadius <= 1000000"));
    }
    Ok(())
}

pub fn validate_datum(datum: &Datum) -> Result<(), String> {
    vec3("datum.origin", &datum.origin)?;
    vec3("datum.direction", &datum.direction)?;
    let length = datum.direction.iter().map(|v| v * v).sum::<f64>().sqrt();
    if !(length > 1e-12 && length < 1e12) {
        return Err("Nonzero finite datum direction required".into());
    }
    Ok(())
}

pub fn validate_binding(binding: &Binding) -> Result<(), String> {
    if !REQUIREMENT_ID.is_match(&binding.requirement_id) {
        return Err("binding.requirementId: invalid id".into());
    }
    if binding.part_ids.is_empty() || binding.part_ids.len() > 16 {
        return Err("binding.partIds: 1-16 part IDs".into());
    }
    if let Some(bad) = binding.part_ids.iter().find(|id| !is_part_id(id)) {
        return Err(format!("binding.partIds: invalid part ID {bad}"));
    }
    let unique: std::collections::HashSet<_> = binding.part_ids.iter().collect();
    if unique.len() != binding.part_ids.len() {
        return Err("Duplicate part ID".into());
    }
    if let Some(datum) = &binding.datum_part_id
        && !is_part_id(datum)
    {
        return Err("binding.datumPartId: invalid part ID".into());
    }
    let datum_ok = match &binding.datum_part_id {
        Some(datum) => binding.metric.is_axial() && binding.part_ids.contains(datum),
        None => !binding.metric.is_axial(),
    };
    if !datum_ok {
        return Err("Axis metrics require a datum from one selected part; other metrics do not use a datum".into());
    }
    Ok(())
}

fn validate_requirement(index: usize, requirement: &mut Requirement) -> Result<(), String> {
    let at = |field: &str| format!("requirements[{index}].{field}");
    if !REQUIREMENT_ID.is_match(&requirement.id) {
        return Err(format!("{}: expected 1-80 letters, digits, _ or -, starting with a letter or digit", at("id")));
    }
    short_text(&at("label"), &mut requirement.label, 1)?;
    if let Some(target) = requirement.target {
        finite(&at("target"), target)?;
    }
    if !(requirement.tolerance.is_finite() && (0.0..=1e6).contains(&requirement.tolerance)) {
        return Err(format!("{}: expected 0-1000000", at("tolerance")));
    }
    short_text(&at("provenance.reference"), &mut requirement.provenance.reference, 0)?;
    if let Some(source) = &mut requirement.user_source {
        if source.policy != USER_SOURCE_POLICY {
            return Err(format!("{}: unsupported policy", at("userSource")));
        }
        short_text(&at("userSource.turnId"), &mut source.turn_id, 1)?;
        short_text(&at("userSource.quote"), &mut source.quote, 1)?;
        short_text(&at("userSource.originalQuote"), &mut source.original_quote, 1)?;
        if text_len(&source.requirement_key) > 8000 {
            return Err(format!("{}: too long", at("userSource.requirementKey")));
        }
    }
    if let Some(feature) = &requirement.feature {
        hole_reference(&at("feature"), feature)?;
    }
    if let Some(feature) = &requirement.peer_feature {
        hole_reference(&at("peerFeature"), feature)?;
    }
    if text_len(&requirement.notes) > 2000 {
        return Err(format!("{}: at most 2000 characters", at("notes")));
    }
    Ok(())
}

/// 同 `specificationSchema.parse`：就地去掉首尾空白，返回第一个问题。
pub fn validate_specification(spec: &mut Specification) -> Result<(), String> {
    short_text("title", &mut spec.title, 0)?;
    if spec.requirements.len() > 100 {
        return Err("requirements: at most 100".into());
    }
    let mut ids = std::collections::HashSet::new();
    for (index, requirement) in spec.requirements.iter_mut().enumerate() {
        validate_requirement(index, requirement)?;
        if !ids.insert(requirement.id.clone()) {
            return Err("Duplicate requirement id".into());
        }
    }
    if let Some(bindings) = &spec.measurement_bindings {
        if bindings.len() > 100 {
            return Err("measurementBindings: at most 100".into());
        }
        let mut seen = std::collections::HashSet::new();
        for binding in bindings {
            validate_binding(binding)?;
            let manual = spec.requirements.iter().any(|r| r.id == binding.requirement_id && r.metric == Metric::Manual);
            if !seen.insert(binding.requirement_id.clone()) || !manual {
                return Err("Binding must reference one distinct manual requirement".into());
            }
        }
    }
    Ok(())
}

fn validate_report(report: &mut Report) -> Result<(), String> {
    if report.schema_version != 1 {
        return Err("report.schemaVersion".into());
    }
    if !matches!(report.validation_version, None | Some(2) | Some(3)) {
        return Err("report.validationVersion".into());
    }
    if matches!(report.requires_review, Some(false)) {
        return Err("report.requiresReview".into());
    }
    if report.method != REPORT_METHOD {
        return Err("report.method".into());
    }
    validate_specification(&mut report.specification)?;
    if report.checks.len() > 102 || report.warnings.len() > 100 {
        return Err("report: too many checks or warnings".into());
    }
    if report.checks.iter().any(|c| c.actual.is_some_and(|a| !a.is_finite())) {
        return Err("report.checks: non-finite value".into());
    }
    if report.views.as_ref().is_some_and(|views| {
        views.len() > 4
            || views.iter().any(|v| {
                v.visible_path.len() > 100_000
                    || v.hidden_path.len() > 100_000
                    || !PATH_DATA.is_match(&v.visible_path)
                    || !PATH_DATA.is_match(&v.hidden_path)
            })
    }) {
        return Err("report.views".into());
    }
    if report.holes.as_ref().is_some_and(|holes| holes.len() > 256) {
        return Err("report.holes".into());
    }
    if let Some(parts) = &report.part_measurements {
        if parts.len() > 100 {
            return Err("report.partMeasurements".into());
        }
        for part in parts {
            validate_binding(&part.binding)?;
            if let Some(datum) = &part.datum {
                validate_datum(datum)?;
            }
        }
    }
    if !(report.elapsed_ms.is_finite() && report.elapsed_ms >= 0.0) {
        return Err("report.elapsedMs".into());
    }
    Ok(())
}

pub fn validate_draft(draft: &mut Draft) -> Result<(), String> {
    if draft.schema_version != 1 {
        return Err("schemaVersion".into());
    }
    validate_specification(&mut draft.specification)?;
    if let Some(report) = &mut draft.report {
        validate_report(report)?;
    }
    Ok(())
}

/// 当前时间的 ISO 8601（UTC，毫秒），同 JS `new Date().toISOString()`。
pub fn iso_now() -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let millis = now.as_millis() as i64;
    let (secs, ms) = (millis.div_euclid(1000), millis.rem_euclid(1000));
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // 公历日期（Howard Hinnant 的 civil_from_days）。
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{ms:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn requirement(id: &str) -> Requirement {
        Requirement {
            id: id.into(),
            label: "Width".into(),
            target: Some(10.0),
            unit: Unit::Mm,
            tolerance: 0.0,
            relation: Relation::Equal,
            status: Status::Assumption,
            provenance: Provenance { kind: SourceKind::Assumption, reference: String::new() },
            user_source: None,
            metric: Metric::SizeX,
            feature: None,
            peer_feature: None,
            notes: String::new(),
        }
    }

    #[test]
    fn validates_specifications() {
        let mut spec = Specification { title: "  Box ".into(), requirements: vec![requirement("w")], measurement_bindings: None };
        validate_specification(&mut spec).unwrap();
        assert_eq!(spec.title, "Box");
        spec.requirements.push(requirement("w"));
        assert_eq!(validate_specification(&mut spec).unwrap_err(), "Duplicate requirement id");
        spec.requirements.pop();
        spec.measurement_bindings = Some(vec![Binding {
            requirement_id: "w".into(),
            part_ids: vec!["rotor".into()],
            metric: PartMetric::SizeX,
            datum_part_id: None,
        }]);
        assert!(validate_specification(&mut spec).unwrap_err().contains("manual"));
        spec.requirements[0].metric = Metric::Manual;
        validate_specification(&mut spec).unwrap();
        let json = serde_json::to_value(&spec).unwrap();
        assert_eq!(json["measurementBindings"][0]["requirementId"], "w");
        assert!(json["requirements"][0].get("userSource").is_none());
    }

    #[test]
    fn formats_iso_time() {
        let now = iso_now();
        assert_eq!(now.len(), 24);
        assert!(now.ends_with('Z') && now.as_bytes()[10] == b'T');
    }
}
