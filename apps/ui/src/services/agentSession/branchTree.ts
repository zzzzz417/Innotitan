export interface AgentBranchNode {
  id: string;
  sessionId: string;
  parentNodeId: string | null;
  checkpointId: string | null;
  messageCount: number;
  createdAt: number;
}

const STORAGE_KEY = 'innocad-agent-branch-tree-v1';
const nodesBySession = new Map<string, AgentBranchNode[]>();

function hydrate(): void {
  if (nodesBySession.size > 0 || typeof localStorage === 'undefined') return;
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<
      string,
      AgentBranchNode[]
    >;
    for (const [sessionId, nodes] of Object.entries(parsed)) {
      if (Array.isArray(nodes)) nodesBySession.set(sessionId, nodes);
    }
  } catch {
    // Branch metadata is recoverable UI state and must never block a turn.
  }
}

function persist(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(nodesBySession)));
  } catch {
    // Best effort; the current branch remains usable in memory.
  }
}

export function createAgentBranchNode(
  input: Omit<AgentBranchNode, 'id' | 'createdAt'>
): AgentBranchNode {
  hydrate();
  const node: AgentBranchNode = {
    ...input,
    id: `${input.sessionId}:branch:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
  };
  const nodes = nodesBySession.get(input.sessionId) ?? [];
  nodes.push(node);
  nodesBySession.set(input.sessionId, nodes.slice(-100));
  persist();
  return node;
}

export function getAgentBranchNodes(sessionId: string): AgentBranchNode[] {
  hydrate();
  return [...(nodesBySession.get(sessionId) ?? [])];
}

export function getLatestAgentBranchNode(sessionId: string): AgentBranchNode | null {
  const nodes = getAgentBranchNodes(sessionId);
  return nodes.length > 0 ? nodes[nodes.length - 1] : null;
}
