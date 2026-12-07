/**
 * AI conversation persistence service — talks to the CAD Fastify backend.
 */

import { ApiError, apiGet, apiDelete } from './apiClient';
import { saveAiConversationWithSync } from './aiConversationSyncTransport';
import type {
  AiConversationListItem,
  AiConversationDetail,
  SaveAiConversationPayload,
} from '../types/aiConversation';
import { clearConversationModel } from '../stores/conversationModelStore';

/** GET /api/ai/conversations/list */
export function listAiConversations(page = 1, size = 20): Promise<AiConversationListItem[]> {
  return apiGet<AiConversationListItem[]>('/api/ai/conversations/list', {
    page: String(page),
    size: String(size),
  });
}

/** GET /api/ai/conversations/{conversationId} */
export function getAiConversation(conversationId: string): Promise<AiConversationDetail> {
  return apiGet<AiConversationDetail>(`/api/ai/conversations/${conversationId}`);
}

/**
 * PUT /api/ai/conversations/{conversationId}
 *
 * The caller MUST pass the `baseRevision` the payload was composed against so
 * the backend can enforce optimistic concurrency. `null` means create-or-unknown
 * and lets the backend surface a `ConversationConflictError` (rather than a
 * silent overwrite) when the conversation already exists at a newer revision.
 * Fetching the latest revision here would defeat that lock and clobber a
 * concurrent update, so it is intentionally not done — merge/retry is the
 * sync manager's responsibility.
 */
export async function saveAiConversation(
  conversationId: string,
  payload: SaveAiConversationPayload & { baseRevision: number | null }
): Promise<AiConversationDetail> {
  return saveAiConversationWithSync(conversationId, {
    ...payload,
  });
}

/** DELETE /api/ai/conversations/{conversationId} */
export async function deleteAiConversation(
  conversationId: string,
  baseRevision?: number | null
): Promise<{ revision: number }> {
  clearConversationModel(conversationId);
  if (baseRevision === undefined) {
    try {
      baseRevision = (await getAiConversation(conversationId)).revision;
    } catch (error) {
      if (!(error instanceof ApiError && error.httpStatus === 404)) throw error;
    }
  }
  return apiDelete<{ revision: number }>(`/api/ai/conversations/${conversationId}`, {
    baseRevision,
  });
}
