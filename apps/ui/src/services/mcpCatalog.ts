import { apiGet } from './apiClient';

export type McpApproval = 'always-ask' | 'automatic';

export interface PublishedMcpTool {
  id: string;
  modelToolName: string;
  displayName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  schemaHash: string;
  approval: McpApproval;
}

export interface PublishedMcpServer {
  key: string;
  displayName: string;
  description: string;
  tools: PublishedMcpTool[];
}

export interface McpCatalog {
  revision: number;
  servers: PublishedMcpServer[];
}

let catalog: McpCatalog = { revision: 0, servers: [] };

function cloneCatalog(value: McpCatalog): McpCatalog {
  return JSON.parse(JSON.stringify(value)) as McpCatalog;
}

export async function refreshMcpCatalog(): Promise<McpCatalog> {
  const next = await apiGet<McpCatalog>('/api/ai/mcp/catalog');
  catalog = {
    revision: next.revision,
    servers: next.servers.filter((server) => server.tools.length > 0),
  };
  return cloneCatalog(catalog);
}

export function getMcpCatalog(): McpCatalog {
  return cloneCatalog(catalog);
}

export function __resetMcpCatalogForTests(): void {
  catalog = { revision: 0, servers: [] };
}
