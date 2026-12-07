import { isStreamingRecoveryMessage } from '@ui/utils/conversationPersistence';

/**
 * Canonical comparison form for conversation message sequences.
 *
 * Conflict resolution previously compared `messagesJson` byte-for-byte, but the
 * local recovery shape and the cloud shape of the SAME conversation are
 * structurally different:
 *
 * - Local snapshots externalize generated images into IndexedDB and carry
 *   `image_asset_id` in tool results; cloud copies carry the OSS-enriched
 *   `oss_image_asset_id` / `image_mime_type` shape instead.
 * - Cloud copies enrich user image parts with an `assetId`; local copies keep
 *   only the device-stable `attachmentId`.
 * - The backend sanitizer masks residual base64 payloads with a placeholder.
 * - Recovery snapshots may include a synthetic `streaming-recovery:` assistant
 *   message that never represents a real turn.
 *
 * Byte comparison therefore mistook identical conversations for divergent
 * ones and forked duplicates. Image identity stays anchored by `toolCallId`
 * and `attachmentId`, which the canonical form preserves.
 */

const IMAGE_ASSET_KEYS = new Set([
  'image_data_url',
  'image_asset_id',
  'oss_image_asset_id',
  'image_mime_type',
  'assetId',
]);

const DATA_URL_PATTERN = /data:[^;,]+(?:;[^;,]+)*;base64,[a-z0-9+/=_-]+/gi;
const LONG_BASE64_PATTERN = /(?<![a-z0-9])[a-z0-9+/=_-]{2048,}(?![a-z0-9])/gi;
const IMAGE_PAYLOAD_PLACEHOLDER = '[image]';

function normalizeString(value: string): string {
  return value
    .replace(DATA_URL_PATTERN, IMAGE_PAYLOAD_PLACEHOLDER)
    .replace(LONG_BASE64_PATTERN, IMAGE_PAYLOAD_PLACEHOLDER);
}

function normalizeValue(value: unknown): unknown {
  if (typeof value === 'string') return normalizeString(value);
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (!value || typeof value !== 'object') return value;

  const record = value as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    if (IMAGE_ASSET_KEYS.has(key)) continue;
    next[key] = normalizeValue(record[key]);
  }
  return next;
}

function normalizeMessage(message: unknown): unknown {
  if (typeof message !== 'object' || message === null) return message;
  const record = { ...(message as Record<string, unknown>) };
  // Completion adds display-only timing and usage to an existing user message, not a divergent edit.
  if (record.type === 'user') {
    delete record.turnDurationMs;
    delete record.turnUsage;
    delete record.turnTiming;
  }
  // Tool results are usually a serialized JSON string; parse it so the asset
  // fields inside can be normalized the same way as the rest of the message.
  if (record.type === 'tool-call' && typeof record.result === 'string') {
    try {
      record.result = JSON.parse(record.result as string) as unknown;
    } catch {
      // Not JSON — normalizeString still masks embedded image payloads.
    }
  }
  return normalizeValue(record);
}

/**
 * Parse a messages payload into canonical per-message JSON strings. Returns
 * `null` when the payload is not a parseable JSON array so callers can fall
 * back to their raw comparison instead of silently treating it as empty.
 */
export function normalizeMessageSequence(messagesJson: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(messagesJson) as unknown;
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed
    .filter((message) => !isStreamingRecoveryMessage(message))
    .map((message) => JSON.stringify(normalizeMessage(message)));
}

export function canonicalSequencesEqual(left: string[] | null, right: string[] | null): boolean {
  if (!left || !right || left.length !== right.length) return false;
  return left.every((message, index) => message === right[index]);
}

export function isCanonicalPrefix(prefix: string[] | null, sequence: string[] | null): boolean {
  if (!prefix || !sequence || prefix.length > sequence.length) return false;
  return prefix.every((message, index) => message === sequence[index]);
}

export type ConversationHydrationDecision = 'replace' | 'same' | 'preserve';

/**
 * Decide whether an asynchronously pulled conversation may replace the live transcript.
 * Hydration is deliberately monotonic: a strict extension may advance the UI, while an
 * equal, stale-prefix, malformed, or divergent snapshot must not erase in-memory work.
 */
export function decideConversationHydration(
  currentMessagesJson: string,
  incomingMessagesJson: string
): ConversationHydrationDecision {
  const current = normalizeMessageSequence(currentMessagesJson);
  const incoming = normalizeMessageSequence(incomingMessagesJson);
  if (!current || !incoming) return currentMessagesJson === '[]' ? 'replace' : 'preserve';
  if (canonicalSequencesEqual(current, incoming)) return 'same';
  if (current.length === 0 || isCanonicalPrefix(current, incoming)) return 'replace';
  return 'preserve';
}
