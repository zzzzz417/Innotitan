//! 一轮的预算：步数和工具调用次数。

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
