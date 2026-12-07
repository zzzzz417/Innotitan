import type { AttachmentStore, Message } from '@ui/types/aiChat';
import {
  serializeConversationMessages,
  stripStreamingRecoveryMessages,
} from '@ui/utils/conversationPersistence';
import {
  flushPendingAiConversations,
  saveAiConversation,
  saveLocalAiConversation,
  saveLocalAiConversationAttachments,
} from './aiConversationService.web';
import { syncGeneratedImagesToOss, syncPromptAttachmentsToOss } from './conversationAssetSync.web';

export type ConversationSnapshot = {
  conversationId: string;
  title: string;
  messagesJson: string;
  attachments: AttachmentStore;
  attachmentsJson: string;
  projectId: number | null;
  imagesReady: Promise<void>;
  messages: Message[];
};

/**
 * The shared agent keeps the currently streaming text outside `messages` until
 * the provider closes that text part. Include the visible text in Web recovery
 * snapshots so pagehide/refresh cannot leave only the already-completed tools.
 */
export function includeStreamingAssistantInRecovery(
  messages: Message[],
  streamingResponse: string | null,
  conversationId: string,
  timestamp = Date.now()
): Message[] {
  const content = streamingResponse?.trim();
  if (!content) return messages;

  const latestUserMessage = [...messages].reverse().find((message) => message.type === 'user');
  const recoveryTurnId = `streaming-recovery:${latestUserMessage?.id ?? conversationId}`;
  return [
    ...messages,
    {
      type: 'assistant',
      id: recoveryTurnId,
      turnId: recoveryTurnId,
      content,
      state: 'cancelled',
      timestamp,
    },
  ];
}

export function persistConversationSnapshotDurably(
  snapshot: ConversationSnapshot,
  authenticatedUserId: string | null,
  isLatestSnapshot: () => boolean
): void {
  // Text, assistant replies, and tool-call results are the durable core of
  // the conversation. Save them synchronously before waiting for IndexedDB
  // image writes or OSS uploads: pagehide/beforeunload does not keep those
  // asynchronous tasks alive.
  saveLocalAiConversation(snapshot.conversationId, {
    title: snapshot.title,
    messagesJson: snapshot.messagesJson,
    projectId: snapshot.projectId,
  });
  saveLocalAiConversationAttachments(snapshot.conversationId, snapshot.attachments);
  if (authenticatedUserId === null) return;

  void flushPendingAiConversations();
  void snapshot.imagesReady.then(async () => {
    try {
      // The synthetic streaming-recovery assistant message protects local
      // recovery only; it must never reach cloud storage.
      const cloudMessages = await syncGeneratedImagesToOss(
        authenticatedUserId,
        snapshot.conversationId,
        stripStreamingRecoveryMessages(snapshot.messages)
      );
      const cloudMessagesJson = serializeConversationMessages(cloudMessages);
      const synced = await syncPromptAttachmentsToOss(
        authenticatedUserId,
        snapshot.conversationId,
        cloudMessagesJson,
        snapshot.attachments
      );
      // Asset uploads from an earlier streaming snapshot may finish after the
      // final turn. Never let that older payload replace newer text or
      // completed tool calls in local storage or MySQL.
      if (!isLatestSnapshot()) return;
      await saveAiConversation(snapshot.conversationId, {
        title: snapshot.title,
        messagesJson: synced.messagesJson,
        projectId: snapshot.projectId,
      });
      saveLocalAiConversationAttachments(snapshot.conversationId, synced.attachments);
    } catch (error) {
      console.warn('[useAiAgent.web] Failed to persist conversation images:', error);
    }
  });
}
