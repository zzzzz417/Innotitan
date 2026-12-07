import { getAuthSession } from '../stores/authStore';
import type { ConversationRoutingIdentity } from '../types/aiChat';
import { apiRequest, assertApiRequestOwner } from './apiClient';
import { readAnonymousRoutingToken } from './anonymousRoutingToken';

export interface ConversationRouteCapabilities {
  tier: string;
  supportsImages: boolean;
  supportsWebSearch: boolean;
}

/** A null response means no route has been assigned to this owner's selection segment. */
export async function getConversationRouteCapabilities(
  routing: ConversationRoutingIdentity
): Promise<ConversationRouteCapabilities | null> {
  const ownerId = getAuthSession()?.user.userId ?? null;
  const token = ownerId === null ? readAnonymousRoutingToken(routing.conversationRoutingId) : null;
  const result = await apiRequest<ConversationRouteCapabilities | null>(
    '/api/ai/models/conversation-capabilities',
    {
      anonymous: ownerId === null,
      headers: {
        'x-cad-conversation-id': routing.conversationRoutingId,
        'x-cad-selection-epoch': routing.selectionEpoch,
        ...(token ? { 'x-cad-routing-token': token } : {}),
      },
    }
  );
  // Also guard anonymous requests, whose apiRequest path has no account assertion.
  assertApiRequestOwner(ownerId);
  if (result === null) return null;
  if (
    !result ||
    result.tier !== routing.tier ||
    typeof result.supportsImages !== 'boolean' ||
    typeof result.supportsWebSearch !== 'boolean'
  )
    throw new Error('Invalid conversation capability response');
  return result;
}

/**
 * Tell the server that this client abandoned one model attempt (stop, stall watchdog, stream
 * error). A disconnect alone may never reach the server through tunnels or proxies; without
 * this, the upstream call keeps generating (and billing) and holds the conversation's lease so
 * the next attempt is refused. Best effort: failures are ignored.
 */
export async function cancelConversationAttempt(
  routing: Pick<ConversationRoutingIdentity, 'conversationRoutingId' | 'selectionEpoch'>,
  attemptId: string
): Promise<void> {
  try {
    const ownerId = getAuthSession()?.user.userId ?? null;
    const token =
      ownerId === null ? readAnonymousRoutingToken(routing.conversationRoutingId) : null;
    // An anonymous conversation without a routing token never acquired a server lease.
    if (ownerId === null && !token) return;
    await apiRequest<{ cancelled: boolean }>('/api/ai/models/conversation-cancel', {
      method: 'POST',
      anonymous: ownerId === null,
      headers: {
        'x-cad-conversation-id': routing.conversationRoutingId,
        'x-cad-selection-epoch': routing.selectionEpoch,
        'x-cad-ai-attempt-id': attemptId,
        ...(token ? { 'x-cad-routing-token': token } : {}),
      },
    });
  } catch {
    // The lease still expires and the next attempt can take it over.
  }
}
