export interface AiConversationListItem {
  id: number;
  conversationId: string;
  title: string;
  messageCount: number;
  /** Last persisted message timestamp; absent on older backend versions. */
  lastMessageTime?: string | null;
  updateTime: string;
  revision?: number;
  projectId?: number | null;
}

export interface AiConversationDetail {
  id: number;
  conversationId: string;
  title: string;
  messagesJson: string;
  updateTime?: string;
  revision?: number;
  projectId?: number | null;
}

export interface AiConversationSyncIndexItem {
  conversationId: string;
  revision: number;
  deleted: boolean;
}

export interface AiConversationConflict {
  conversationId: string;
  currentRevision: number;
  current: AiConversationDetail | null;
  deleted: boolean;
}

export interface SaveAiConversationPayload {
  title: string;
  messagesJson: string;
  projectId?: number | null;
  baseRevision?: number | null;
}
