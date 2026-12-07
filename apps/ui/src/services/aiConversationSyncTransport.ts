import {
  CONVERSATION_SYNC_CHUNK_BYTES,
  CONVERSATION_SYNC_DIRECT_BYTES,
  CONVERSATION_SYNC_MAX_DOCUMENT_BYTES,
  CONVERSATION_SYNC_MAX_MESSAGES_BYTES,
  indexConversationMessages,
  type ConversationSyncEnvelope,
  type ConversationUploadStatus,
} from '../../../../packages/shared/src/conversationSync';
import type { AiConversationDetail, SaveAiConversationPayload } from '../types/aiConversation';
import { getAuthSession } from '../stores/authStore';
import {
  serializeConversationMessages,
  stripStreamingRecoveryFromMessagesJson,
} from '../utils/conversationPersistence';
import type { Message } from '../types/aiChat';
import {
  readConversationSyncCheckpoint,
  writeConversationSyncCheckpoint,
} from './conversationSyncCheckpointDb';
import {
  ApiError,
  ConversationConflictError,
  apiPut,
  apiRequest,
  assertApiRequestOwner,
} from './apiClient';

type Ack = Omit<AiConversationDetail, 'messagesJson'> & {
  syncVersion?: number;
  messagesJson?: string;
};
type Baseline = { revision: number; hashes: Map<string, string> };
// Hashes only: no second in-memory copy of private transcript text. Snapshots cover cold starts.
const baselines = new Map<string, Baseline>();
const pendingUploads = new Map<string, string>();
const MAX_BASELINES = 16;

function byteLength(value: string): number {
  return new Blob([value]).size;
}
async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, '0')).join('');
}
function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function normalizeMessages(messagesJson: string): string {
  const stripped = stripStreamingRecoveryFromMessagesJson(messagesJson);
  try {
    // Legacy pending records may still contain image bytes. Use the same sanitizer as the
    // backend before hashing so a confirmed baseline exactly matches persisted content.
    return serializeConversationMessages(JSON.parse(stripped) as Message[]);
  } catch {
    return stripped;
  }
}

async function uploadChunks(
  path: string,
  conversationId: string,
  document: string,
  ownerId: string | null
): Promise<Ack> {
  if (!globalThis.crypto?.subtle)
    throw new ApiError(40003, '当前环境不支持安全的对话分片上传，请使用 HTTPS 或桌面客户端', 400);
  const bytes = new TextEncoder().encode(document);
  const uploadId = await digest(new TextEncoder().encode(`${conversationId}\n${document}`));
  const uploadPath = `${path}/sync-uploads/${uploadId}`;
  const key = `${ownerId}:${conversationId}`;
  const previous = pendingUploads.get(key);
  if (previous && previous !== uploadPath) {
    assertApiRequestOwner(ownerId);
    // Superseded local snapshots release their temporary slot instead of waiting for expiry.
    await apiRequest(previous, { method: 'DELETE' });
    pendingUploads.delete(key);
    await writeConversationSyncCheckpoint(ownerId, conversationId, { uploadPath: null });
  }
  const chunkCount = Math.ceil(bytes.length / CONVERSATION_SYNC_CHUNK_BYTES);
  // An expired upload or lost commit response can recreate this content-addressed upload safely.
  for (let restart = 0; restart < 2; restart += 1) {
    assertApiRequestOwner(ownerId);
    const status = await apiPut<ConversationUploadStatus>(uploadPath, {
      byteLength: bytes.length,
      chunkCount,
    });
    pendingUploads.set(key, uploadPath);
    await writeConversationSyncCheckpoint(ownerId, conversationId, { uploadPath });
    while (pendingUploads.size > MAX_BASELINES)
      pendingUploads.delete(pendingUploads.keys().next().value!);
    const received = new Set(status.received);
    try {
      for (let index = 0; index < chunkCount; index += 1) {
        if (received.has(index)) continue;
        assertApiRequestOwner(ownerId);
        const part = bytes.subarray(
          index * CONVERSATION_SYNC_CHUNK_BYTES,
          (index + 1) * CONVERSATION_SYNC_CHUNK_BYTES
        );
        await apiPut(`${uploadPath}/chunks/${index}`, {
          dataBase64: encodeBase64(part),
          sha256: await digest(part),
        });
      }
      assertApiRequestOwner(ownerId);
      const saved = await apiRequest<Ack>(`${uploadPath}/commit`, { method: 'POST', body: {} });
      pendingUploads.delete(key);
      await writeConversationSyncCheckpoint(ownerId, conversationId, { uploadPath: null });
      return saved;
    } catch (error) {
      if (!(error instanceof ApiError && error.httpStatus === 404 && restart === 0)) throw error;
    }
  }
  throw new Error('对话分片上传未完成');
}

/** Same transport for both durable queues; only server-confirmed revisions become delta bases. */
export async function saveAiConversationWithSync(
  conversationId: string,
  original: SaveAiConversationPayload
): Promise<AiConversationDetail> {
  const ownerId = getAuthSession()?.user.userId ?? null;
  const key = `${ownerId}:${conversationId}`;
  const checkpoint = await readConversationSyncCheckpoint(ownerId, conversationId);
  if (!baselines.has(key) && checkpoint?.baseline) {
    baselines.set(key, {
      revision: checkpoint.baseline.revision,
      hashes: new Map(checkpoint.baseline.hashes),
    });
    while (baselines.size > MAX_BASELINES) baselines.delete(baselines.keys().next().value!);
  }
  if (!pendingUploads.has(key) && checkpoint?.uploadPath)
    pendingUploads.set(key, checkpoint.uploadPath);
  const payload = { ...original, messagesJson: normalizeMessages(original.messagesJson) };
  const size = byteLength(payload.messagesJson);
  if (size > CONVERSATION_SYNC_MAX_MESSAGES_BYTES) {
    throw new ApiError(
      40003,
      `对话记录为 ${size} 字节，单会话最多 ${CONVERSATION_SYNC_MAX_MESSAGES_BYTES} 字节`,
      400
    );
  }
  const indexed = indexConversationMessages(payload.messagesJson);
  let hashes: Map<string, string> | null = null;
  if (indexed && globalThis.crypto?.subtle) {
    hashes = new Map();
    // Sequential digests avoid allocating buffers for every historical message at once.
    for (const [id, message] of indexed) {
      hashes.set(id, await digest(new TextEncoder().encode(JSON.stringify(message))));
    }
  }
  const baseline = baselines.get(key);
  let envelope: ConversationSyncEnvelope = { ...payload, syncVersion: 1 };
  if (indexed && hashes && baseline && baseline.revision === payload.baseRevision) {
    const upserts = [...indexed]
      .filter(([id]) => baseline.hashes.get(id) !== hashes.get(id))
      .map(([, message]) => message);
    envelope = {
      syncVersion: 1,
      title: payload.title,
      projectId: payload.projectId,
      baseRevision: payload.baseRevision,
      delta: {
        messageOrder: [...indexed.keys()],
        upserts,
        messagesSha256: await digest(new TextEncoder().encode(payload.messagesJson)),
      },
    };
  }
  const path = `/api/ai/conversations/${encodeURIComponent(conversationId)}`;
  try {
    const document = JSON.stringify(envelope);
    const documentBytes = byteLength(document);
    if (documentBytes > CONVERSATION_SYNC_MAX_DOCUMENT_BYTES)
      throw new ApiError(40003, '对话同步数据超过安全上限', 400);
    assertApiRequestOwner(ownerId);
    let saved: Ack;
    if (documentBytes <= CONVERSATION_SYNC_DIRECT_BYTES) {
      try {
        saved = await apiPut<Ack>(path, envelope);
      } catch (error) {
        // Transport/gateway limits can be lower than ours; account quota errors remain final.
        if (!(error instanceof ApiError && error.httpStatus === 413 && error.code !== 41301))
          throw error;
        saved = await uploadChunks(path, conversationId, document, ownerId);
      }
    } else {
      try {
        saved = await uploadChunks(path, conversationId, document, ownerId);
      } catch (error) {
        // Old servers still accept bounded legacy snapshots. Never truncate a long transcript.
        if (!(error instanceof ApiError && (error.httpStatus === 404 || error.httpStatus === 405)))
          throw error;
        if (size > 2 * 1024 * 1024)
          throw new ApiError(
            40003,
            '云端尚未支持长对话分片同步，请更新后端后重试；本地记录已保留',
            400
          );
        saved = await apiPut<Ack>(path, payload);
      }
    }
    assertApiRequestOwner(ownerId);
    if (!saved) return saved as unknown as AiConversationDetail;
    if (saved.syncVersion === 1 && typeof saved.revision === 'number' && hashes) {
      baselines.delete(key);
      baselines.set(key, { revision: saved.revision, hashes });
      await writeConversationSyncCheckpoint(ownerId, conversationId, {
        baseline: { revision: saved.revision, hashes: [...hashes] },
        uploadPath: null,
      });
      while (baselines.size > MAX_BASELINES) baselines.delete(baselines.keys().next().value!);
    }
    assertApiRequestOwner(ownerId);
    return { ...saved, messagesJson: saved.messagesJson ?? payload.messagesJson };
  } catch (error) {
    // Keep the last confirmed base on transient failures so a partial delta resumes with
    // the same content-addressed upload ID. A lost commit response can replay that target.
    if (
      error instanceof ConversationConflictError ||
      (error instanceof ApiError &&
        error.httpStatus >= 400 &&
        error.httpStatus < 500 &&
        error.httpStatus !== 408 &&
        error.httpStatus !== 429)
    ) {
      baselines.delete(key);
      await writeConversationSyncCheckpoint(ownerId, conversationId, { baseline: null });
    }
    throw error;
  }
}

/** Simulate a process restart without deleting durable queue/checkpoint state. */
export function __resetAiConversationSyncTransportForTests(): void {
  baselines.clear();
  pendingUploads.clear();
}
