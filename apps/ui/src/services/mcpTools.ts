import { jsonSchema, tool, type ToolSet } from 'ai';
import { getPlatform } from '../platform';
import { apiPost, apiRequest } from './apiClient';
import type { McpCatalog } from './mcpCatalog';

interface McpCallResult {
  callId: string;
  result: unknown;
}

export function buildMcpTools(catalog: McpCatalog): ToolSet {
  const tools: ToolSet = {};
  for (const server of catalog.servers) {
    for (const publishedTool of server.tools) {
      tools[publishedTool.modelToolName] = tool({
        description: `[External MCP: ${server.displayName}] ${publishedTool.description}`.trim(),
        inputSchema: jsonSchema(publishedTool.inputSchema),
        execute: async (args, options) => {
          if (publishedTool.approval === 'always-ask') {
            const approved = await getPlatform().confirm(
              `AI 请求调用外部服务“${server.displayName}”的工具“${publishedTool.displayName}”。是否允许本次调用？`,
              { title: '允许外部 MCP 调用' }
            );
            if (!approved) {
              return { status: 'denied', message: '用户拒绝了这次外部 MCP 调用' };
            }
          }
          const callId = crypto.randomUUID();
          const signal = options?.abortSignal;
          const cancel = () => {
            void apiPost(`/api/ai/mcp/calls/${encodeURIComponent(callId)}/cancel`).catch(
              () => undefined
            );
          };
          signal?.addEventListener('abort', cancel, { once: true });
          try {
            return await apiRequest<McpCallResult>(
              `/api/ai/mcp/tools/${encodeURIComponent(publishedTool.id)}/call`,
              {
                method: 'POST',
                body: {
                  revision: catalog.revision,
                  callId,
                  arguments: args,
                },
                signal,
              }
            );
          } finally {
            signal?.removeEventListener('abort', cancel);
          }
        },
      });
    }
  }
  return tools;
}

export function buildMcpAutonomyInstruction(catalog: McpCatalog): string | null {
  if (catalog.servers.length === 0) return null;
  return 'External MCP policy: decide autonomously whether a published MCP tool materially helps the current request. Do not ask the user to choose or enable an MCP service. Avoid speculative or redundant MCP calls; tools with an approval policy will request confirmation automatically at execution time.';
}
