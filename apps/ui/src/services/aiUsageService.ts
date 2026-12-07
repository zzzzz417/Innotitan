import { createRandomId } from '../utils/randomId';
import { buildCadRequestUrl } from './cadRequestContext';
import {
  AI_USAGE_DID_KEY,
  __resetDeviceIdentityForTests,
  getOrCreateAiUsageDid,
} from './deviceIdentity';

export { AI_USAGE_DID_KEY, getOrCreateAiUsageDid };
export const AI_USAGE_QUEUE_KEY = 'innocad-studio:ai-usage-queue';
const MAX_QUEUED_EVENTS = 2000;
let appPageViewRecorded = false;
let flushPromise: Promise<void> | null = null;
let memoryQueue: QueuedTelemetryEvent[] = [];
let queueInitialized = false;

interface QueuedTelemetryEvent {
  id: string;
  path: string;
  method: 'POST' | 'PATCH';
  body: unknown;
}

export interface AiUsageContext {
  did: string;
  sessionId: string;
  turnId: string;
  conversationRoutingId?: string;
  selectionEpoch?: string;
}

export interface AiToolUsageEvent extends AiUsageContext {
  toolCallId: string;
  stepIndex: number;
  toolName: string;
  status: 'running' | 'success' | 'failed' | 'cancelled';
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  errorType: string | null;
}

/** Content-free description of how a turn ended, for Admin turn-quality analytics. */
export interface AiTurnOutcome {
  endReason:
    | 'completed'
    | 'unverified'
    | 'interrupted'
    | 'step_limit'
    | 'tool_budget'
    | 'error'
    | 'cancelled';
  toolBudgetKind: 'total' | 'per-tool' | 'unchanged' | null;
  /** The turn policy forced a final answer after repeated observations without progress. */
  forcedFinal: boolean;
  retryCount: number;
}

export function createAiUsageSessionId(scopeId?: string): string {
  return scopeId ? `session-${scopeId}` : `session-${createRandomId()}`;
}

function readQueue(): QueuedTelemetryEvent[] {
  if (queueInitialized) return memoryQueue;
  queueInitialized = true;
  try {
    const parsed = JSON.parse(localStorage.getItem(AI_USAGE_QUEUE_KEY) ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return memoryQueue;
    const events = parsed.filter((event): event is QueuedTelemetryEvent =>
      Boolean(
        event &&
        typeof event === 'object' &&
        typeof (event as QueuedTelemetryEvent).id === 'string' &&
        typeof (event as QueuedTelemetryEvent).path === 'string' &&
        ((event as QueuedTelemetryEvent).method === 'POST' ||
          (event as QueuedTelemetryEvent).method === 'PATCH')
      )
    );
    let migrated = false;
    memoryQueue = events.map((event) => {
      if (!event.body || typeof event.body !== 'object' || Array.isArray(event.body)) return event;
      const body = { ...(event.body as Record<string, unknown>) };
      if (typeof body.anonymousClientId === 'string' && body.did === undefined) {
        body.did = body.anonymousClientId;
        delete body.anonymousClientId;
        migrated = true;
      }
      if (event.path === '/api/ai/usage/page-views' && body.uid === undefined) {
        body.uid = null;
        migrated = true;
      }
      return { ...event, body };
    });
    if (migrated) {
      localStorage.setItem(AI_USAGE_QUEUE_KEY, JSON.stringify(memoryQueue));
    }
    return memoryQueue;
  } catch {
    return memoryQueue;
  }
}

function writeQueue(queue: QueuedTelemetryEvent[]): void {
  memoryQueue = queue.slice(-MAX_QUEUED_EVENTS);
  try {
    localStorage.setItem(AI_USAGE_QUEUE_KEY, JSON.stringify(memoryQueue));
  } catch {
    // The in-memory fallback preserves ordering for the current app lifetime.
  }
}

async function flushQueue(): Promise<void> {
  if (flushPromise) return flushPromise;
  flushPromise = (async () => {
    while (true) {
      const event = readQueue()[0];
      if (!event) return;
      try {
        const response = await fetch(buildCadRequestUrl(event.path), {
          method: event.method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(event.body),
          keepalive: true,
        });
        if (
          !response.ok &&
          (response.status >= 500 || response.status === 408 || response.status === 429)
        ) {
          return;
        }
      } catch {
        return;
      }
      const queue = readQueue();
      const index = queue.findIndex((candidate) => candidate.id === event.id);
      if (index >= 0) {
        queue.splice(index, 1);
        writeQueue(queue);
      }
    }
  })().finally(() => {
    flushPromise = null;
  });
  return flushPromise;
}

async function send(path: string, method: 'POST' | 'PATCH', body: object): Promise<void> {
  const id = createRandomId();
  const event: QueuedTelemetryEvent = {
    id,
    path,
    method,
    body: { eventId: id, ...body },
  };
  const queue = readQueue();
  queue.push(event);
  writeQueue(queue);
  await flushQueue();
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    void flushQueue();
  });
}

export function __resetAiUsageTelemetryForTests(): void {
  appPageViewRecorded = false;
  flushPromise = null;
  memoryQueue = [];
  __resetDeviceIdentityForTests();
  queueInitialized = false;
}

export function flushAiUsageTelemetry(): Promise<void> {
  return flushQueue();
}

export function queuedAiUsageEventCount(): number {
  return readQueue().length;
}

export function startAiUsageTurn(context: AiUsageContext, startedAt: string): Promise<void> {
  return send('/api/ai/usage/turns', 'POST', { ...context, startedAt });
}

export function recordAiUsagePageView(viewedAt = new Date().toISOString()): Promise<void> {
  if (appPageViewRecorded) return Promise.resolve();
  appPageViewRecorded = true;
  return send('/api/ai/usage/page-views', 'POST', {
    viewedAt,
  });
}

export function finishAiUsageTurn(
  turnId: string,
  status: 'success' | 'failed' | 'cancelled' | 'timeout',
  outcome?: AiTurnOutcome,
  completedAt = new Date().toISOString()
): Promise<void> {
  return send(`/api/ai/usage/turns/${encodeURIComponent(turnId)}`, 'PATCH', {
    status,
    completedAt,
    ...(outcome ? { outcome } : {}),
  });
}

export function recordAiToolUsage(event: AiToolUsageEvent): Promise<void> {
  return send('/api/ai/usage/tool-calls', 'POST', event);
}

export function buildAiUsageHeaders(context: AiUsageContext): Record<string, string> {
  return {
    'x-cad-ai-did': context.did,
    'x-cad-ai-session-id': context.sessionId,
    'x-cad-ai-turn-id': context.turnId,
    ...(context.conversationRoutingId
      ? { 'x-cad-conversation-id': context.conversationRoutingId }
      : {}),
    ...(context.selectionEpoch ? { 'x-cad-selection-epoch': context.selectionEpoch } : {}),
  };
}
