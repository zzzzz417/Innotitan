import type { Message } from '../types/aiChat';

const DATA_URL_PATTERN = /data:[^;,]+(?:;[^;,]+)*;base64,[a-z0-9+/=_-]+/gi;
const LONG_BASE64_PATTERN = /(?<![a-z0-9])[a-z0-9+/=_-]{2048,}(?![a-z0-9])/gi;
const LOCAL_IMAGE_PLACEHOLDER = '[本地图片未上传]';

/**
 * Synthetic assistant messages that recovery snapshots append for an in-flight
 * stream (see `includeStreamingAssistantInRecovery`). They keep a refresh from
 * losing visible text, but they must never reach cloud storage or load back
 * into conversation history as real turns.
 */
export const STREAMING_RECOVERY_MESSAGE_ID_PREFIX = 'streaming-recovery:';

export function isStreamingRecoveryMessage(message: unknown): boolean {
  if (typeof message !== 'object' || message === null) return false;
  const id = (message as Record<string, unknown>).id;
  return typeof id === 'string' && id.startsWith(STREAMING_RECOVERY_MESSAGE_ID_PREFIX);
}

export function stripStreamingRecoveryMessages<T>(messages: readonly T[]): T[] {
  return messages.filter((message) => !isStreamingRecoveryMessage(message));
}

export function stripStreamingRecoveryFromMessagesJson(messagesJson: string): string {
  try {
    const parsed = JSON.parse(messagesJson) as unknown;
    if (!Array.isArray(parsed)) return messagesJson;
    const stripped = stripStreamingRecoveryMessages(parsed);
    return stripped.length === parsed.length ? messagesJson : JSON.stringify(stripped);
  } catch {
    return messagesJson;
  }
}

function sanitizeString(value: string): string {
  return value
    .replace(DATA_URL_PATTERN, LOCAL_IMAGE_PLACEHOLDER)
    .replace(LONG_BASE64_PATTERN, LOCAL_IMAGE_PLACEHOLDER);
}

function sanitizeValue(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeString(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (!value || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, nested]) => [
      key,
      sanitizeValue(nested),
    ])
  );
}

/**
 * Serialize cloud conversation text without copying browser-local image bytes
 * from tool results into the persistence request.
 */
export function serializeConversationMessages(messages: Message[]): string {
  return JSON.stringify(sanitizeValue(messages));
}

function isMessageLike(value: unknown): value is Message {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).id === 'string'
  );
}

/** Parse a persisted transcript, dropping synthetic streaming-recovery turns. */
export function parseConversationMessages(messagesJson: string): Message[] {
  try {
    const parsed = JSON.parse(messagesJson) as unknown;
    if (!Array.isArray(parsed)) return [];
    return stripStreamingRecoveryMessages(parsed.filter(isMessageLike));
  } catch {
    return [];
  }
}

/**
 * A more complete copy of the same turn serializes longer (fully streamed
 * assistant text, a completed tool result vs. a pending one). Used only to
 * break same-id ties while merging divergent transcripts.
 */
function messageRichness(message: Message): number {
  try {
    return JSON.stringify(message).length;
  } catch {
    return 0;
  }
}

/**
 * Merge two conversation transcripts that diverged across devices or tabs.
 *
 * Messages are unioned by their stable id; a turn present on both sides keeps
 * the richer (more complete) copy. Remote order is the stable baseline. Local-
 * only messages are inserted before their next shared anchor when one exists,
 * or appended in local order after a divergent remote suffix. This preserves
 * both append-only histories without trusting client clocks or reordering the
 * transcript already stored by the server.
 */
export function mergeConversationsById(local: Message[], remote: Message[]): Message[] {
  const remoteClean = stripStreamingRecoveryMessages(remote);
  const localClean = stripStreamingRecoveryMessages(local);
  const result: Message[] = [];
  const remoteIndexes = new Map<string, number>();
  for (const remoteMessage of remoteClean) {
    const existingIndex = remoteIndexes.get(remoteMessage.id);
    if (existingIndex === undefined) {
      remoteIndexes.set(remoteMessage.id, result.length);
      result.push(remoteMessage);
    } else if (messageRichness(remoteMessage) > messageRichness(result[existingIndex])) {
      result[existingIndex] = remoteMessage;
    }
  }

  const rebuildIndexes = (): Map<string, number> =>
    new Map(result.map((message, index) => [message.id, index]));
  let indexes = rebuildIndexes();
  let lastLocalIndex = -1;

  for (let localIndex = 0; localIndex < localClean.length; localIndex += 1) {
    const localMessage = localClean[localIndex];
    const existingIndex = indexes.get(localMessage.id);
    if (existingIndex !== undefined) {
      if (messageRichness(localMessage) > messageRichness(result[existingIndex])) {
        result[existingIndex] = localMessage;
      }
      lastLocalIndex = existingIndex;
      continue;
    }

    let nextAnchorIndex: number | null = null;
    for (let candidate = localIndex + 1; candidate < localClean.length; candidate += 1) {
      const candidateIndex = indexes.get(localClean[candidate].id);
      if (candidateIndex !== undefined && candidateIndex > lastLocalIndex) {
        nextAnchorIndex = candidateIndex;
        break;
      }
    }

    // With no later shared anchor, keep the server's divergent suffix intact
    // and append the local suffix. Otherwise place the local-only message just
    // before the next shared anchor, after any earlier local insertions.
    const insertionIndex = nextAnchorIndex ?? result.length;
    result.splice(insertionIndex, 0, localMessage);
    indexes = rebuildIndexes();
    lastLocalIndex = insertionIndex;
  }

  return result;
}
