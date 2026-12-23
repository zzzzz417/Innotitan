//! `GET /api/ai/tiers`：后端发布的档位列表和本轮预算，同 Web 端 `aiTierCatalog.ts`。

use serde::Deserialize;
use serde_json::Value;

use crate::anthropic::Direct;
use crate::responses::{ErrorClass, ModelError, ResponsesClient, classify_http_error};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tier {
    pub code: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub supports_images: bool,
    #[serde(default)]
    pub supports_web_search: bool,
}

impl Tier {
    /// 请求里 `model` 字段的值。
    pub fn model_id(&self) -> String {
        format!("tier-{}", self.code)
    }
}

/// 每轮的工具预算，默认值同 `aiToolBudget.ts`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ToolLimits {
    pub max_tool_calls: u32,
    pub max_tool_calls_per_tool: u32,
    pub max_unchanged_tool_calls: u32,
}

impl Default for ToolLimits {
    fn default() -> Self {
        Self { max_tool_calls: 100, max_tool_calls_per_tool: 30, max_unchanged_tool_calls: 20 }
    }
}

pub const DEFAULT_MAX_AGENT_STEPS: u32 = 30;

#[derive(Debug, Clone)]
pub struct TierCatalog {
    pub tiers: Vec<Tier>,
    pub default_tier_code: Option<String>,
    pub max_agent_steps: u32,
    pub tool_limits: ToolLimits,
}

impl TierCatalog {
    /// 按代码找档位（接受 `low` 或 `tier-low`）；未指定时用后端默认，再退到 `low`、第一个。
    pub fn resolve(&self, requested: Option<&str>) -> Option<&Tier> {
        if let Some(requested) = requested {
            let code = requested.strip_prefix("tier-").unwrap_or(requested);
            return self.tiers.iter().find(|tier| tier.code == code);
        }
        self.default_tier_code
            .as_deref()
            .and_then(|code| self.tiers.iter().find(|tier| tier.code == code))
            .or_else(|| self.tiers.iter().find(|tier| tier.code == "low"))
            .or_else(|| self.tiers.first())
    }
}

fn positive(value: Option<&Value>) -> Option<u32> {
    value
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n >= 1.0)
        .map(|n| n.floor().min(u32::MAX as f64) as u32)
}

pub fn parse_catalog(envelope: &Value) -> Result<TierCatalog, String> {
    let data = envelope.get("data").unwrap_or(envelope);
    let tiers = data.get("tiers").and_then(Value::as_array).ok_or("档位列表格式不对：缺少 tiers")?;
    let tiers = tiers
        .iter()
        .filter_map(|tier| serde_json::from_value::<Tier>(tier.clone()).ok())
        .collect();
    let defaults = ToolLimits::default();
    Ok(TierCatalog {
        tiers,
        default_tier_code: data
            .get("defaultTierCode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|code| !code.is_empty())
            .map(str::to_string),
        max_agent_steps: positive(data.get("maxAgentSteps")).unwrap_or(DEFAULT_MAX_AGENT_STEPS),
        tool_limits: ToolLimits {
            max_tool_calls: positive(data.get("maxToolCalls")).unwrap_or(defaults.max_tool_calls),
            max_tool_calls_per_tool: positive(data.get("maxToolCallsPerTool"))
                .unwrap_or(defaults.max_tool_calls_per_tool),
            max_unchanged_tool_calls: positive(data.get("maxUnchangedToolCalls"))
                .unwrap_or(defaults.max_unchanged_tool_calls),
        },
    })
}

/// 直连时唯一的档位，能力按本地配置来。
pub const DIRECT_TIER: &str = "direct";

fn direct_catalog(direct: &Direct) -> TierCatalog {
    TierCatalog {
        tiers: vec![Tier {
            code: DIRECT_TIER.into(),
            label: direct.model.clone(),
            description: "直连".into(),
            supports_images: direct.images,
            // 原生搜索工具的格式和 Responses 不同，还没接。
            supports_web_search: false,
        }],
        default_tier_code: Some(DIRECT_TIER.into()),
        max_agent_steps: DEFAULT_MAX_AGENT_STEPS,
        tool_limits: ToolLimits::default(),
    }
}

pub async fn fetch_catalog(client: &ResponsesClient) -> Result<TierCatalog, ModelError> {
    if let Some(direct) = client.direct() {
        return Ok(direct_catalog(direct));
    }
    let url = client.context().url("/api/ai/tiers");
    let response = client.send_authorized(|_, _| client.http().get(&url)).await?;
    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(classify_http_error(status, &body));
    }
    let value: Value = serde_json::from_str(&body).map_err(|e| ModelError {
        class: ErrorClass::Other,
        status: Some(status),
        message: format!("档位列表不是 JSON：{e}"),
    })?;
    parse_catalog(&value).map_err(|message| ModelError { class: ErrorClass::Other, status: Some(status), message })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_envelope_and_resolves_default() {
        let catalog = parse_catalog(&json!({
            "code": 200, "message": "ok",
            "data": {
                "revision": 3, "defaultTierCode": "high", "maxAgentSteps": 40, "maxToolCalls": "x",
                "tiers": [
                    {"code": "low", "label": "低", "supportsImages": true},
                    {"code": "high", "label": "高"}
                ]
            }
        }))
        .unwrap();
        assert_eq!(catalog.max_agent_steps, 40);
        assert_eq!(catalog.tool_limits, ToolLimits::default());
        assert_eq!(catalog.resolve(None).unwrap().code, "high");
        assert_eq!(catalog.resolve(Some("tier-low")).unwrap().model_id(), "tier-low");
        assert!(catalog.resolve(Some("ultra")).is_none());
    }
}
