import type { AttachmentStore, Message, ToolCall } from '../types/aiChat';

interface ConversationContextInput {
  messages: Message[];
  attachments: AttachmentStore;
  currentModel: string;
  currentToolCalls: ToolCall[];
  isStreaming: boolean;
  streamingResponse: string | null;
  errorMessage: string | null;
}

const SECRET_KEY =
  /^(authorization|proxyAuthorization|apiKey|xApiKey|accessToken|refreshToken|idToken|password|secret|clientSecret|cookie|setCookie|credential|credentials)$/i;
const BINARY_KEY = /^(normalizedData|base64|imageBase64|encryptedContent|signature)$/i;

function redactText(value: string): string {
  return value
    .replace(/data:[^\s"']*;base64,[a-z\d+/=]+/gi, '[image/binary data omitted]')
    .replace(/\bblob:[^\s"']+/gi, '[local blob URL omitted]')
    .replace(/\bBearer\s+[a-z\d._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(
      /([?&](?:api[_-]?key|access[_-]?token|token|signature|x-oss-signature)=)[^&#\s"']+/gi,
      '$1[redacted]'
    )
    .replace(/\bsk-[a-z\d_-]{16,}/gi, '[redacted]');
}

/** Debug-only export: never includes global settings, auth state or image bytes. */
export function serializeAiConversationContext(input: ConversationContextInput): string {
  const referencedAttachmentIds = new Set(
    input.messages.flatMap((message) =>
      message.type === 'user'
        ? message.parts.flatMap((part) => (part.type === 'image' ? [part.attachmentId] : []))
        : []
    )
  );
  const attachments = [...referencedAttachmentIds].map((id) => {
    const attachment = input.attachments[id];
    if (!attachment) return { id, missing: true };
    return {
      id,
      filename: attachment.filename,
      sourceMimeType: attachment.sourceMimeType,
      normalizedMimeType: attachment.normalizedMimeType,
      sizeBytes: attachment.sizeBytes,
      width: attachment.width,
      height: attachment.height,
      status: attachment.status,
      errorMessage: attachment.errorMessage,
      assetId: attachment.assetId,
    };
  });

  const ancestors = new WeakSet<object>();
  function sanitize(value: unknown, depth = 0): unknown {
    if (typeof value === 'string') {
      // Some screenshot tools return bare base64 instead of data URLs.
      if (value.length > 256 && /^[a-z\d+/]+={0,2}$/i.test(value)) {
        return '[image/binary data omitted]';
      }
      return redactText(value);
    }
    if (typeof value === 'bigint') return value.toString();
    if (value === null || typeof value !== 'object') return value;
    if (ancestors.has(value)) return '[circular reference omitted]';
    if (depth >= 64) return '[depth limit reached]';
    if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      return '[binary data omitted]';
    }
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Error) return { name: value.name, message: redactText(value.message) };
    ancestors.add(value);
    const result = Array.isArray(value)
      ? value.map((item) => sanitize(item, depth + 1))
      : Object.fromEntries(
          Object.entries(value).map(([key, item]) => {
            const normalizedKey = key.replace(/[_-]/g, '');
            return [
              key,
              SECRET_KEY.test(normalizedKey)
                ? '[redacted]'
                : BINARY_KEY.test(normalizedKey)
                  ? '[opaque/binary data omitted]'
                  : sanitize(item, depth + 1),
            ];
          })
        );
    ancestors.delete(value);
    return result;
  }

  return JSON.stringify(
    sanitize({
      schemaVersion: 1,
      kind: 'local-conversation-context',
      exportedAt: new Date().toISOString(),
      note: 'Local transcript snapshot, not the backend upstream request. Images and common credentials are omitted. Review project content before sharing.',
      currentModel: input.currentModel,
      messages: input.messages,
      attachments,
      currentToolCalls: input.currentToolCalls,
      stream: {
        isStreaming: input.isStreaming,
        response: input.streamingResponse,
        error: input.errorMessage,
      },
    }),
    null,
    2
  );
}
