//! 档位：桌面端和协议按档位选模型。现在只有一个，来自 auth.json 里配的模型。

use crate::anthropic::Direct;

/// 唯一的档位。
pub const DIRECT_TIER: &str = "direct";

#[derive(Debug, Clone)]
pub struct Tier {
    pub code: String,
    pub label: String,
    pub description: String,
    pub supports_images: bool,
}

impl Tier {
    pub fn new(direct: &Direct) -> Self {
        Self {
            code: DIRECT_TIER.into(),
            label: direct.model.clone(),
            description: "直连".into(),
            supports_images: direct.images,
        }
    }

    /// 会话记录里的模型 ID。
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
