import type { ConversationRoutingIdentity, Message, UserMessage } from '../types/aiChat';

const ROUTING_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function isUserMessage(message: unknown): message is UserMessage {
  return (
    !!message && typeof message === 'object' && (message as { type?: unknown }).type === 'user'
  );
}

export function getConversationRouting(
  messages: readonly Message[]
): ConversationRoutingIdentity | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!isUserMessage(message)) continue;
    const value = message.routing;
    if (
      value &&
      typeof value.conversationRoutingId === 'string' &&
      ROUTING_ID.test(value.conversationRoutingId) &&
      typeof value.selectionEpoch === 'string' &&
      ROUTING_ID.test(value.selectionEpoch) &&
      typeof value.tier === 'string' &&
      value.tier.trim().length > 0
    )
      return value;
  }
  return null;
}

/** Preserve complete historical message/tool IDs while separating a genuinely new fork. */
export function forkConversationRoutingMessagesJson(
  messagesJson: string,
  originId: string
): string {
  if (!ROUTING_ID.test(originId)) throw new Error('Invalid fork routing identity');
  let messages: unknown;
  try {
    messages = JSON.parse(messagesJson);
  } catch {
    return messagesJson;
  }
  if (!Array.isArray(messages)) return messagesJson;
  const previous = getConversationRouting(messages as Message[]);
  const firstUserIndex = messages.findIndex(isUserMessage);
  if (firstUserIndex < 0) return messagesJson;
  return JSON.stringify(
    messages.map((message, index) => {
      if (!isUserMessage(message)) return message;
      const routing = message.routing;
      const rest = { ...message };
      delete rest.routing;
      delete rest.routingOriginId;
      return {
        ...rest,
        ...(index === firstUserIndex ? { routingOriginId: originId } : {}),
        ...(routing && previous
          ? {
              routing: {
                conversationRoutingId: originId,
                selectionEpoch: 'initial',
                tier: previous.tier,
              },
            }
          : {}),
      };
    })
  );
}

/** The first message survives provisional/cloud ID promotion and conversation renaming. */
export async function prepareConversationRouting(
  messages: readonly Message[],
  firstNewMessageId: string,
  tier: string,
  explicitSelectionEpoch?: string
): Promise<ConversationRoutingIdentity> {
  const previous = getConversationRouting(messages);
  const firstUserMessage = messages.find(isUserMessage);
  const firstMessageId = firstUserMessage?.id ?? firstNewMessageId;
  const originId = firstUserMessage?.routingOriginId;
  let conversationRoutingId =
    typeof originId === 'string' && ROUTING_ID.test(originId)
      ? originId
      : (previous?.conversationRoutingId ?? `message:${firstMessageId}`);
  if (!ROUTING_ID.test(conversationRoutingId)) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(firstMessageId));
    conversationRoutingId = `message:${Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  }
  return {
    conversationRoutingId,
    selectionEpoch: explicitSelectionEpoch ?? previous?.selectionEpoch ?? 'initial',
    tier,
  };
}
