export interface AgentRetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_AGENT_RETRY_POLICY: AgentRetryPolicy = {
  maxRetries: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 8_000,
};

/** A model step that stopped producing output, or ran past its time limit. */
export class AiStepTimeoutError extends Error {
  constructor(readonly kind: 'idle' | 'step' | 'reasoning') {
    super(
      kind === 'idle'
        ? 'AI model step timed out waiting for output'
        : kind === 'reasoning'
          ? 'AI model step timeout: kept reasoning without answering or calling a tool'
          : 'AI model step timeout: exceeded its time limit'
    );
    this.name = 'AiStepTimeoutError';
  }
}

/** Structured provider/proxy error fields, wherever the transport surfaced them. */
interface StructuredAgentError {
  status: number | null;
  code: string;
  type: string;
  param: string;
  message: string;
  /** Classification added by the CAD proxy without exposing the provider's raw body. */
  cadErrorClass: string;
}

/**
 * Why a model step failed. Only `timeout`, `context-overflow`, `rate-limit`, `transient`,
 * `server` and `network` are worth resuming; the rest fail the same way on every retry.
 */
export type AgentErrorClass =
  | 'timeout'
  | 'context-overflow'
  | 'invalid-request'
  | 'auth'
  | 'rate-limit'
  | 'transient'
  | 'server'
  | 'network'
  | 'other';

const RETRYABLE_ERROR_CLASSES = new Set<AgentErrorClass>([
  'timeout',
  'context-overflow',
  'rate-limit',
  'transient',
  'server',
  'network',
]);

const CONTEXT_OVERFLOW_CODES = new Set([
  'context_length_exceeded',
  'context_window_exceeded',
  'string_above_max_length',
  'request_too_large',
]);

// Only phrases that name the prompt/context side. Output-limit parameter errors such as
// "max_completion_tokens exceeds limit" must not match: compacting history cannot fix them.
const CONTEXT_OVERFLOW_TEXT =
  /context[_\s-]*(?:length|window)[_\s-]*(?:exceeded|overflow|limit)|maximum context length|exceeds? (?:the )?(?:model'?s? )?context (?:window|length)|prompt is too long|input is too long|too many input tokens|(?:input|prompt)[_\s-]*tokens?(?: count)?\b.{0,40}\b(?:exceeds?|too (?:long|many|large)|limit)/i;

// A rejected request field. The provider rejects an identical replay, so it is final.
const INVALID_PARAMETER_TEXT =
  /invalid[_\s-]*(?:request[_\s-]*)?param|unsupported[_\s-]*(?:parameter|value|field)|unknown[_\s-]*(?:parameter|field|argument)|unrecognized[_\s-]*(?:request[_\s-]*)?(?:argument|parameter|field)|\b(?:max_completion_tokens|max_output_tokens|max_tokens|stream_options|tool_choice|response_format|parallel_tool_calls)\b/i;

const NETWORK_TEXT =
  /fetch|network|timeout|timed out|temporar|overloaded|rate.?limit|socket|econn|429|5\d\d/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

/** The provider's error object inside an API response body, if the body is JSON. */
function parsedResponseError(body: unknown): Record<string, unknown> | null {
  if (typeof body !== 'string') return null;
  try {
    const parsed = asRecord(JSON.parse(body));
    return asRecord(parsed?.error) ?? parsed;
  } catch {
    return null;
  }
}

/**
 * Collects status/code/type/param from, in order: a Responses stream `error` event (the
 * parsed chunk the AI SDK hands over, not an Error), an APICallError's `data` and
 * `responseBody`, and one level of `cause` when a caller wrapped either.
 */
function structuredAgentError(error: unknown, depth = 0): StructuredAgentError {
  const record = asRecord(error);
  if (!record) {
    return {
      status: null,
      code: '',
      type: '',
      param: '',
      message: String(error ?? ''),
      cadErrorClass: '',
    };
  }

  const data = asRecord(record.data);
  const bodies = [
    asRecord(record.error),
    asRecord(data?.error),
    data,
    parsedResponseError(record.responseBody),
  ].filter((entry): entry is Record<string, unknown> => entry !== null);
  const pick = (key: string) => bodies.map((body) => text(body[key])).find(Boolean) ?? '';

  const rawStatus = record.status ?? record.statusCode;
  const code = pick('code');
  const status =
    typeof rawStatus === 'number' && Number.isFinite(rawStatus)
      ? rawStatus
      : // The CAD proxy reports a failure after a keepalive committed the stream with its status.
        /^\d{3}$/.test(code)
        ? Number(code)
        : null;
  const message =
    error instanceof Error
      ? error.message
      : text(asRecord(record.error)?.message) || text(record.message) || String(error);
  const own: StructuredAgentError = {
    status,
    code,
    type: pick('type'),
    param: pick('param'),
    message,
    cadErrorClass: pick('cad_error_class'),
  };
  if (depth > 0 || record.cause === undefined) return own;
  const cause = structuredAgentError(record.cause, depth + 1);
  return {
    status: own.status ?? cause.status,
    code: own.code || cause.code,
    type: own.type || cause.type,
    param: own.param || cause.param,
    message: own.message || cause.message,
    cadErrorClass: own.cadErrorClass || cause.cadErrorClass,
  };
}

export function getErrorStatus(error: unknown): number | null {
  return structuredAgentError(error).status;
}

export function getAgentErrorMessage(error: unknown): string {
  return structuredAgentError(error).message;
}

/**
 * The conversation's pinned model channel was disabled, removed or reconfigured by an
 * administrator (CAD business code 50333). It stays that way, so retrying cannot help; a new
 * conversation or another tier starts a fresh route.
 */
export function isConversationRouteUnavailable(error: unknown): boolean {
  const details = structuredAgentError(error);
  return details.cadErrorClass === 'conversation_route_unavailable' || details.code === '50333';
}

/** Structured status/code first; message text only when the transport gave nothing else. */
export function classifyAgentError(error: unknown): AgentErrorClass {
  if (error instanceof AiStepTimeoutError) return 'timeout';
  const details = structuredAgentError(error);
  const { status, cadErrorClass } = details;
  if (cadErrorClass === 'conversation_route_unavailable' || details.code === '50333') {
    return 'invalid-request';
  }
  const codes = [details.code, details.type].map((value) => value.toLowerCase());
  const searchable = `${details.code} ${details.type} ${details.message}`;

  if (cadErrorClass === 'context_overflow') return 'context-overflow';
  if (cadErrorClass === 'upstream_invalid_request') return 'invalid-request';
  if (
    status === 413 ||
    codes.some((code) => CONTEXT_OVERFLOW_CODES.has(code)) ||
    CONTEXT_OVERFLOW_TEXT.test(searchable)
  ) {
    return 'context-overflow';
  }
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate-limit';
  if (status === 408 || status === 409 || status === 425) return 'transient';
  if (status !== null && status >= 500) return 'server';
  if (status === 400 || status === 404 || status === 422) return 'invalid-request';
  if (details.param || INVALID_PARAMETER_TEXT.test(searchable)) return 'invalid-request';
  if (status === null && NETWORK_TEXT.test(details.message)) return 'network';
  return 'other';
}

export function isRetryableAgentError(error: unknown): boolean {
  return RETRYABLE_ERROR_CLASSES.has(classifyAgentError(error));
}

/** Overflow is recoverable by compacting history before the retry, not by resending it. */
export function isContextOverflowError(error: unknown): boolean {
  return classifyAgentError(error) === 'context-overflow';
}

export function retryDelayMs(
  attempt: number,
  policy: AgentRetryPolicy = DEFAULT_AGENT_RETRY_POLICY
) {
  return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** attempt);
}

export function wait(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, delayMs);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}
