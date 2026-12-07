export interface AgentToolError {
  code: string;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export function createAgentToolError(
  code: string,
  message: string,
  retryable = false,
  details?: Record<string, unknown>
): AgentToolError {
  return { code, message, retryable, ...(details ? { details } : {}) };
}

export function isAgentToolError(value: unknown): value is AgentToolError {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AgentToolError).code === 'string' &&
    typeof (value as AgentToolError).message === 'string' &&
    typeof (value as AgentToolError).retryable === 'boolean'
  );
}
