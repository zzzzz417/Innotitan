export type AgentSessionEventType =
  | 'turn_started'
  | 'tool_call'
  | 'tool_result'
  | 'checkpoint'
  | 'compaction'
  | 'retry'
  | 'turn_finished'
  | 'branch_created';

export interface AgentSessionEvent {
  id: string;
  sessionId: string;
  turnId?: string;
  type: AgentSessionEventType;
  timestamp: number;
  parentEventId?: string | null;
  payload: Record<string, unknown>;
}

const eventsBySession = new Map<string, AgentSessionEvent[]>();
const STORAGE_KEY = 'innocad-agent-session-events-v1';
const MAX_EVENTS_PER_SESSION = 500;

function hydrate(): void {
  if (eventsBySession.size > 0 || typeof localStorage === 'undefined') return;
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<
      string,
      AgentSessionEvent[]
    >;
    for (const [sessionId, events] of Object.entries(parsed)) {
      if (Array.isArray(events)) eventsBySession.set(sessionId, events);
    }
  } catch {
    // Corrupt local telemetry must never block the Agent.
  }
}

function persist(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(eventsBySession)));
  } catch {
    // Storage quota is best effort; the in-memory log remains available.
  }
}

export function appendAgentSessionEvent(
  event: Omit<AgentSessionEvent, 'id' | 'timestamp'> &
    Partial<Pick<AgentSessionEvent, 'id' | 'timestamp'>>
): AgentSessionEvent {
  hydrate();
  const next: AgentSessionEvent = {
    ...event,
    id:
      event.id ??
      `${event.sessionId}:${event.turnId ?? 'session'}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    timestamp: event.timestamp ?? Date.now(),
  };
  const events = eventsBySession.get(next.sessionId) ?? [];
  events.push(next);
  if (events.length > MAX_EVENTS_PER_SESSION)
    events.splice(0, events.length - MAX_EVENTS_PER_SESSION);
  eventsBySession.set(next.sessionId, events);
  persist();
  return next;
}

export function getAgentSessionEvents(sessionId: string): AgentSessionEvent[] {
  hydrate();
  return [...(eventsBySession.get(sessionId) ?? [])];
}

export function clearAgentSessionEvents(sessionId?: string): void {
  hydrate();
  if (sessionId) eventsBySession.delete(sessionId);
  else eventsBySession.clear();
  persist();
}
