import type { ToolSet } from 'ai';

export interface AiToolLimits {
  maxToolCalls: number;
  maxToolCallsPerTool: number;
  maxUnchangedToolCalls: number;
}

export const DEFAULT_AI_TOOL_LIMITS: AiToolLimits = {
  maxToolCalls: 100,
  maxToolCallsPerTool: 30,
  maxUnchangedToolCalls: 20,
};

export interface AiToolBudgetReason {
  kind: 'total' | 'per-tool' | 'unchanged';
  count: number;
  toolName: string;
}

/** One budget per user turn, shared by native, vision, search and MCP tools. */
export function createAiToolBudget(limits: AiToolLimits, getModelSnapshot: () => string) {
  let total = 0;
  let unchanged = 0;
  const callsByTool = new Map<string, number>();
  let reason: AiToolBudgetReason | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const run = <T>(toolName: string, execute: () => Promise<T>, signal?: AbortSignal) => {
    // SDK tools in a single step may execute concurrently. Serialize admission and
    // execution so no queued mutation can slip past the unchanged-model threshold.
    const task = queue.then(async () => {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      if (reason) {
        throw new Error(`AI_TOOL_BUDGET: ${reason.kind} (${reason.count}); no tool was executed.`);
      }
      const before = getModelSnapshot();
      total += 1;
      const toolCount = (callsByTool.get(toolName) ?? 0) + 1;
      callsByTool.set(toolName, toolCount);
      try {
        return await execute();
      } finally {
        unchanged = before === getModelSnapshot() ? unchanged + 1 : 0;
        if (total >= limits.maxToolCalls) reason = { kind: 'total', count: total, toolName };
        else if (toolCount >= limits.maxToolCallsPerTool) {
          reason = { kind: 'per-tool', count: toolCount, toolName };
        } else if (unchanged >= limits.maxUnchangedToolCalls) {
          reason = { kind: 'unchanged', count: unchanged, toolName };
        }
      }
    });
    queue = task.catch(() => undefined);
    return task;
  };

  return {
    run,
    getReason: () => reason,
    wrapTools: (tools: ToolSet): ToolSet =>
      Object.fromEntries(
        Object.entries(tools).map(([name, tool]) => {
          const execute = tool.execute;
          return [
            name,
            execute
              ? {
                  ...tool,
                  execute: (input: unknown, options: Parameters<typeof execute>[1]) =>
                    run(name, async () => execute(input, options), options.abortSignal),
                }
              : tool,
          ];
        })
      ),
  };
}
