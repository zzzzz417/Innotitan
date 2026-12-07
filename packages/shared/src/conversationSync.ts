/** Transport limits are separate from the complete transcript and account storage quota. */
export const CONVERSATION_SYNC_VERSION = 1;
export const CONVERSATION_SYNC_DIRECT_BYTES = 256 * 1024;
export const CONVERSATION_SYNC_CHUNK_BYTES = 256 * 1024;
export const CONVERSATION_SYNC_MAX_MESSAGES_BYTES = 32 * 1024 * 1024;
// A snapshot contains a JSON string inside JSON: escaping can nearly double its size.
export const CONVERSATION_SYNC_MAX_DOCUMENT_BYTES =
  CONVERSATION_SYNC_MAX_MESSAGES_BYTES * 2 + 16 * 1024;
export const CONVERSATION_SYNC_UPLOAD_TTL_MS = 60 * 60 * 1000;
export const CONVERSATION_SYNC_MAX_MESSAGES = 100_000;

export interface ConversationMessageDelta {
  /** Complete desired order; omission removes a message, including truncated/undone turns. */
  messageOrder: string[];
  upserts: Record<string, unknown>[];
  messagesSha256: string;
}

export interface ConversationSyncEnvelope {
  syncVersion: 1;
  title: string;
  projectId?: number | null;
  baseRevision?: number | null;
  /** Present for a snapshot; deltas carry no repeated historical message text. */
  messagesJson?: string;
  delta?: ConversationMessageDelta;
}

export interface ConversationUploadStatus {
  received: number[];
}

/** Older transcripts without stable unique IDs remain valid snapshots. */
export function indexConversationMessages(
  messagesJson: string
): Map<string, Record<string, unknown>> | null {
  try {
    const messages: unknown = JSON.parse(messagesJson);
    if (!Array.isArray(messages) || messages.length > CONVERSATION_SYNC_MAX_MESSAGES) return null;
    const indexed = new Map<string, Record<string, unknown>>();
    for (const message of messages) {
      if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
      const record = message as Record<string, unknown>;
      if (
        typeof record.id !== 'string' ||
        !record.id.length ||
        record.id.length > 256 ||
        indexed.has(record.id)
      )
        return null;
      indexed.set(record.id, record);
    }
    return indexed;
  } catch {
    return null;
  }
}
