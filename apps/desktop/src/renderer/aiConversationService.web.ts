import { getAuthSession, isLoggedIn } from '@ui/stores/authStore';
import {
  ApiError,
  ConversationConflictError,
  NotAuthenticatedError,
  apiGet,
  apiDelete,
} from '@ui/services/apiClient';
import type {
  AiConversationDetail,
  AiConversationListItem,
  AiConversationSyncIndexItem,
  SaveAiConversationPayload,
} from '@ui/types/aiConversation';
import type { AttachmentRecord, AttachmentStore, Message } from '@ui/types/aiChat';
import { clearConversationModel } from '@ui/stores/conversationModelStore';
import { createRandomId } from '@ui/utils/randomId';
import { getProjectCloudBinding } from '@ui/stores/cloudWorkspaceStore';
import { getProjectConversationIdPrefix } from './projectConversationScope.web';
import { getWebFileConversationId } from './webConversationScope';
import {
  deleteConversationImages,
  getConversationImageOwnerKey,
  hydrateConversationImages,
  reassignConversationImages,
} from './conversationImageStore.web';
import {
  clearConversationAssetCache,
  hydrateGeneratedImagesFromOss,
  hydratePromptAttachmentsFromOss,
} from './conversationAssetSync.web';
import {
  disableAiConversationQueueStorage,
  getAiConversationQueueStorage,
  type PendingAiConversationRecord,
} from './aiConversationQueue.web';
import { stripStreamingRecoveryFromMessagesJson } from '@ui/utils/conversationPersistence';
import { isCanonicalPrefix, normalizeMessageSequence } from './conversationComparison.web';
import {
  CLOUD_SYNC_MAX_CONSECUTIVE_FAILURES,
  getCloudSyncRetryDecision,
} from '@ui/services/cloudSyncRetryPolicy';
import { conversationLastMessageTime } from '@ui/utils/conversationPresentation';
import { saveAiConversationWithSync } from '@ui/services/aiConversationSyncTransport';
import { forkConversationRoutingMessagesJson } from '@ui/utils/conversationRouting';

const LEGACY_LOCAL_CONVERSATIONS_KEY = 'innocad-ai-conversations';
const LOCAL_CONVERSATIONS_KEY_PREFIX = 'innocad-ai-conversations-v2:';
const LOCAL_CONVERSATION_LIMIT = 50;
const LOCAL_TOOL_DETAILS_OMITTED = '[本地存储空间不足，工具详情已省略]';
export const AI_CONVERSATIONS_CHANGED_EVENT = 'innocad:ai-conversations-changed';
export const AI_CONVERSATION_SYNC_STATE_EVENT = 'innocad:ai-conversation-sync-state';
export const AI_CONVERSATIONS_CLOUD_PULL_EVENT = 'innocad:ai-conversations-cloud-pull';
export const AI_CONVERSATION_CONFLICT_FORK_EVENT = 'innocad:ai-conversation-conflict-fork';

export interface AiConversationConflictForkDetail {
  sourceConversationId: string;
  forkConversationId: string;
}

export interface AiConversationSyncState {
  status: 'idle' | 'syncing' | 'retrying' | 'blocked';
  pendingCount: number;
  retryAt: number | null;
  error: string | null;
}

export interface ProjectConversationFilter {
  projectId: number;
  projectFileId: string;
}

interface LocalAiConversationRecord {
  conversationId: string;
  title: string;
  messagesJson: string;
  attachmentsJson?: string;
  projectId?: number | null;
  updateTime: string;
  /** Missing means a pre-state-field record that must be confirmed in MySQL with no base revision. */
  cloudSynced?: boolean;
  cloudRevision?: number;
  ownerUserId?: string | null;
  /** Read-time compatibility marker; stripped before records are persisted again. */
  legacyRoundedOwnerUserId?: number;
}

let conversationSyncTimer: ReturnType<typeof setTimeout> | null = null;
let conversationSyncRequested = false;
let conversationSyncDrainPromise: Promise<void> | null = null;
const pendingFullConversationPayloads = new Map<string, SaveAiConversationPayload>();
const anonymousConversationIdsCreatedThisRuntime = new Set<string>();
const pendingAnonymousQueueClaims = new Map<string, Set<string>>();
let conversationSyncForceRequested = false;
const hydratedAttachmentCache = new Map<string, AttachmentStore>();
const fallbackSyncAttempts = new Map<string, number>();
let conversationSyncState: AiConversationSyncState = {
  status: 'idle',
  pendingCount: 0,
  retryAt: null,
  error: null,
};

function isRetryableCloudError(error: unknown): boolean {
  return !(
    error instanceof ApiError &&
    error.httpStatus >= 400 &&
    error.httpStatus < 500 &&
    error.httpStatus !== 408 &&
    error.httpStatus !== 429
  );
}

function readLocalRecords(): LocalAiConversationRecord[] {
  migrateLegacyLocalConversationStorage();
  claimAnonymousLocalRecordsForCurrentUser();
  return claimRecoverableRoundedOwnerRecords(readLocalRecordsForOwner(currentUserId()));
}

function localConversationsStorageKey(ownerUserId: string | null): string {
  return `${LOCAL_CONVERSATIONS_KEY_PREFIX}${ownerUserId ?? 'anonymous'}`;
}

function readLocalRecordsForOwner(ownerUserId: string | null): LocalAiConversationRecord[] {
  try {
    const raw = window.localStorage.getItem(localConversationsStorageKey(ownerUserId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const records = parsed.flatMap((value) => {
      const record = normalizeLocalRecord(value);
      return record ? [record] : [];
    });
    return records;
  } catch {
    return [];
  }
}

function writeRawLocalRecordsForOwner(
  ownerUserId: string | null,
  records: LocalAiConversationRecord[]
): void {
  window.localStorage.setItem(
    localConversationsStorageKey(ownerUserId),
    JSON.stringify(records.map(normalizePersistedRecord))
  );
}

/**
 * Split the old mixed browser-wide cache into owner-specific stores. Records
 * without a trustworthy owner stay anonymous instead of being assigned to
 * whichever authenticated account happens to load first.
 */
function migrateLegacyLocalConversationStorage(): void {
  const raw = window.localStorage.getItem(LEGACY_LOCAL_CONVERSATIONS_KEY);
  if (!raw) return;

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      window.localStorage.removeItem(LEGACY_LOCAL_CONVERSATIONS_KEY);
      return;
    }

    const activeUserId = currentUserId();
    const recordsByOwner = new Map<string | null, LocalAiConversationRecord[]>();
    const unmatchedLegacyRecords: unknown[] = [];
    for (const value of parsed) {
      const record = normalizeLocalRecord(value);
      if (!record) continue;
      if (record.legacyRoundedOwnerUserId !== undefined) {
        if (activeUserId === null || Number(activeUserId) !== record.legacyRoundedOwnerUserId) {
          unmatchedLegacyRecords.push(value);
          continue;
        }
        record.ownerUserId = activeUserId;
        record.legacyRoundedOwnerUserId = undefined;
        record.cloudSynced = undefined;
      }
      const ownerUserId = record.ownerUserId ?? null;
      const records = recordsByOwner.get(ownerUserId) ?? [];
      records.push({ ...record, ownerUserId });
      recordsByOwner.set(ownerUserId, records);
    }

    for (const [ownerUserId, records] of recordsByOwner) {
      const existing = readLocalRecordsForOwner(ownerUserId);
      const merged = new Map(existing.map((record) => [record.conversationId, record]));
      for (const record of records) {
        const previous = merged.get(record.conversationId);
        if (!previous || Date.parse(record.updateTime) >= Date.parse(previous.updateTime)) {
          merged.set(record.conversationId, record);
        }
      }
      writeRawLocalRecordsForOwner(ownerUserId, [...merged.values()]);
    }
    if (unmatchedLegacyRecords.length > 0) {
      window.localStorage.setItem(
        LEGACY_LOCAL_CONVERSATIONS_KEY,
        JSON.stringify(unmatchedLegacyRecords)
      );
    } else {
      window.localStorage.removeItem(LEGACY_LOCAL_CONVERSATIONS_KEY);
    }
  } catch (error) {
    console.warn('[webAiConversationService] Failed to migrate local conversations:', error);
  }
}

function claimAnonymousLocalRecordsForCurrentUser(): void {
  const userId = currentUserId();
  if (userId === null) return;
  const anonymousRecords = readLocalRecordsForOwner(null).filter((record) =>
    anonymousConversationIdsCreatedThisRuntime.has(record.conversationId)
  );
  if (anonymousRecords.length === 0) return;

  const records = readLocalRecordsForOwner(userId);
  const merged = new Map(records.map((record) => [record.conversationId, record]));
  const claimedIds = new Set<string>();
  for (const anonymous of anonymousRecords) {
    claimedIds.add(anonymous.conversationId);
    const claimed = { ...anonymous, ownerUserId: userId };
    const existing = merged.get(claimed.conversationId);
    if (!existing || Date.parse(claimed.updateTime) >= Date.parse(existing.updateTime)) {
      merged.set(claimed.conversationId, claimed);
    }

    const anonymousRuntimeKey = `anonymous:${anonymous.conversationId}`;
    const userRuntimeKey = `${userId}:${anonymous.conversationId}`;
    const pendingPayload = pendingFullConversationPayloads.get(anonymousRuntimeKey);
    if (pendingPayload) pendingFullConversationPayloads.set(userRuntimeKey, pendingPayload);
    pendingFullConversationPayloads.delete(anonymousRuntimeKey);
    const fallbackAttempts = fallbackSyncAttempts.get(anonymousRuntimeKey);
    if (fallbackAttempts !== undefined) fallbackSyncAttempts.set(userRuntimeKey, fallbackAttempts);
    fallbackSyncAttempts.delete(anonymousRuntimeKey);
    anonymousConversationIdsCreatedThisRuntime.delete(anonymous.conversationId);
  }
  writeRawLocalRecordsForOwner(userId, [...merged.values()]);
  writeRawLocalRecordsForOwner(
    null,
    readLocalRecordsForOwner(null).filter((record) => !claimedIds.has(record.conversationId))
  );
  const pendingClaims = pendingAnonymousQueueClaims.get(userId) ?? new Set<string>();
  for (const conversationId of claimedIds) pendingClaims.add(conversationId);
  pendingAnonymousQueueClaims.set(userId, pendingClaims);
  window.dispatchEvent(new Event(AI_CONVERSATIONS_CHANGED_EVENT));
}

function isStorageQuotaError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const storageError = error as { name?: unknown; code?: unknown };
  return (
    storageError.name === 'QuotaExceededError' ||
    storageError.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    storageError.code === 22 ||
    storageError.code === 1014
  );
}

function compactMessagesForLocalStorage(messagesJson: string): string {
  try {
    const parsed = JSON.parse(messagesJson) as unknown;
    if (!Array.isArray(parsed)) return messagesJson;
    return JSON.stringify(
      parsed.map((value) => {
        if (typeof value !== 'object' || value === null) return value;
        const message = value as Record<string, unknown>;
        if (message.type !== 'tool-call') return message;
        const { args: _args, result, errorText, ...summary } = message;
        return {
          ...summary,
          ...(result === undefined && message.state !== 'completed'
            ? {}
            : { result: LOCAL_TOOL_DETAILS_OMITTED }),
          ...(typeof errorText === 'string' && errorText.length > 1_000
            ? { errorText: `${errorText.slice(0, 1_000)}…` }
            : errorText === undefined
              ? {}
              : { errorText }),
        };
      })
    );
  } catch {
    return messagesJson;
  }
}

function compactAttachmentsForLocalStorage(attachmentsJson?: string): string | undefined {
  if (!attachmentsJson) return attachmentsJson;
  try {
    const parsed = JSON.parse(attachmentsJson) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return attachmentsJson;
    }
    return JSON.stringify(
      Object.fromEntries(
        Object.entries(parsed).map(([id, value]) => {
          if (typeof value !== 'object' || value === null) return [id, value];
          const attachment = value as Record<string, unknown>;
          const {
            normalizedData: _normalizedData,
            previewUrl: _previewUrl,
            ...recoverableMetadata
          } = attachment;
          return [id, recoverableMetadata];
        })
      )
    );
  } catch {
    return attachmentsJson;
  }
}

function legacyPayloadFingerprint(payload: SaveAiConversationPayload): string {
  return JSON.stringify([
    payload.title,
    payload.messagesJson,
    payload.projectId === undefined ? null : payload.projectId,
  ]);
}

function digestPayloadFingerprint(serializedPayload: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < serializedPayload.length; index += 1) {
    const code = serializedPayload.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return `v2:${serializedPayload.length}:${(first >>> 0).toString(16)}:${(second >>> 0).toString(16)}`;
}

function normalizePersistedRecord(record: LocalAiConversationRecord): LocalAiConversationRecord {
  const { legacyRoundedOwnerUserId: _legacyRoundedOwnerUserId, ...persisted } = record;
  return persisted;
}

function compactRecordForLocalStorage(
  record: LocalAiConversationRecord
): LocalAiConversationRecord {
  return {
    ...record,
    messagesJson: compactMessagesForLocalStorage(record.messagesJson),
    attachmentsJson: compactAttachmentsForLocalStorage(record.attachmentsJson),
  };
}

function persistLocalRecords(records: LocalAiConversationRecord[]): void {
  window.localStorage.setItem(
    localConversationsStorageKey(currentUserId()),
    JSON.stringify(records)
  );
  window.dispatchEvent(new Event(AI_CONVERSATIONS_CHANGED_EVENT));
}

function removeOldestQuotaCandidate(
  records: LocalAiConversationRecord[]
): LocalAiConversationRecord[] {
  let removeIndex = -1;
  for (let index = records.length - 1; index >= 1; index -= 1) {
    if (!isPendingLocalRecord(records[index])) {
      removeIndex = index;
      break;
    }
  }
  if (removeIndex === -1) removeIndex = records.length - 1;
  return records.filter((_record, index) => index !== removeIndex);
}

function writeLocalRecords(records: LocalAiConversationRecord[]): boolean {
  let persistedRecords = records.slice(0, LOCAL_CONVERSATION_LIMIT).map(normalizePersistedRecord);
  try {
    persistLocalRecords(persistedRecords);
    return true;
  } catch (error) {
    if (!isStorageQuotaError(error)) {
      console.warn('[webAiConversationService] Failed to save local conversation history:', error);
      return false;
    }
  }

  while (persistedRecords.length > 1) {
    persistedRecords = removeOldestQuotaCandidate(persistedRecords);
    try {
      persistLocalRecords(persistedRecords);
      return true;
    } catch (error) {
      if (!isStorageQuotaError(error)) {
        console.warn(
          '[webAiConversationService] Failed to save local conversation history:',
          error
        );
        return false;
      }
    }
  }

  if (persistedRecords.length === 1) {
    try {
      persistLocalRecords([compactRecordForLocalStorage(persistedRecords[0])]);
      return true;
    } catch (error) {
      console.warn('[webAiConversationService] Failed to save local conversation history:', error);
      return false;
    }
  }

  try {
    window.localStorage.setItem(
      localConversationsStorageKey(currentUserId()),
      JSON.stringify(persistedRecords)
    );
    window.dispatchEvent(new Event(AI_CONVERSATIONS_CHANGED_EVENT));
    return true;
  } catch (error) {
    console.warn('[webAiConversationService] Failed to save local conversation history:', error);
    return false;
  }
}

function normalizeLegacyOwnerUserId(
  value: unknown
):
  | { valid: true; value: string | null | undefined; legacyRoundedValue?: number }
  | { valid: false } {
  if (value === undefined || value === null) return { valid: true, value };
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value <= 0) return { valid: false };
    return Number.isSafeInteger(value)
      ? { valid: true, value: String(value) }
      : { valid: true, value: undefined, legacyRoundedValue: value };
  }
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return { valid: false };
  try {
    const normalized = BigInt(value);
    if (normalized > 9_223_372_036_854_775_807n) return { valid: false };
    return { valid: true, value: normalized.toString() };
  } catch {
    return { valid: false };
  }
}

function normalizeLocalRecord(value: unknown): LocalAiConversationRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const hasRequiredFields =
    typeof record.conversationId === 'string' &&
    typeof record.title === 'string' &&
    typeof record.messagesJson === 'string' &&
    typeof record.updateTime === 'string';
  if (!hasRequiredFields) return null;
  const owner = normalizeLegacyOwnerUserId(record.ownerUserId);
  if (!owner.valid) return null;
  const currentRecord = { ...record };
  delete currentRecord.cloudSyncedFingerprint;
  delete currentRecord.cloudResyncReason;
  return {
    ...(currentRecord as unknown as LocalAiConversationRecord),
    cloudSynced: typeof record.cloudSynced === 'boolean' ? record.cloudSynced : undefined,
    ownerUserId: owner.value,
    legacyRoundedOwnerUserId: owner.legacyRoundedValue,
  };
}

function countMessages(messagesJson: string): number {
  try {
    const parsed = JSON.parse(messagesJson) as unknown;
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function currentUserId(): string | null {
  return getAuthSession()?.user.userId ?? null;
}

function conversationRuntimeKey(conversationId: string, ownerUserId = currentUserId()): string {
  return `${ownerUserId ?? 'anonymous'}:${conversationId}`;
}

function claimRecoverableRoundedOwnerRecords(
  records: LocalAiConversationRecord[]
): LocalAiConversationRecord[] {
  const userId = currentUserId();
  if (userId === null) return records;
  const roundedUserId = Number(userId);
  let changed = false;
  const claimed = records.map((record) => {
    if (
      record.legacyRoundedOwnerUserId === undefined ||
      record.legacyRoundedOwnerUserId !== roundedUserId
    ) {
      return record;
    }
    changed = true;
    return {
      ...record,
      ownerUserId: userId,
      legacyRoundedOwnerUserId: undefined,
      // Old builds could not have uploaded this record with the exact UID.
      // Queue it again now that ownership has been repaired.
      cloudSynced: undefined,
    };
  });
  if (changed) writeLocalRecords(claimed);
  return claimed;
}

function setConversationSyncState(next: AiConversationSyncState): void {
  conversationSyncState = next;
  window.dispatchEvent(
    new CustomEvent<AiConversationSyncState>(AI_CONVERSATION_SYNC_STATE_EVENT, { detail: next })
  );
}

export function getAiConversationSyncState(): AiConversationSyncState {
  return conversationSyncState;
}

function currentConversationImageOwnerKey(): string {
  return getConversationImageOwnerKey(currentUserId());
}

function attachmentCacheKey(conversationId: string): string {
  return `${currentConversationImageOwnerKey()}:${conversationId}`;
}

function isVisibleLocalRecord(record: LocalAiConversationRecord): boolean {
  const userId = currentUserId();
  if (record.legacyRoundedOwnerUserId !== undefined) {
    return userId !== null && Number(userId) === record.legacyRoundedOwnerUserId;
  }
  const ownerUserId = record.ownerUserId ?? null;
  return ownerUserId === userId;
}

function isAttachmentRecord(value: unknown): value is AttachmentRecord {
  if (typeof value !== 'object' || value === null) return false;
  const attachment = value as Partial<AttachmentRecord>;
  return (
    typeof attachment.id === 'string' &&
    typeof attachment.filename === 'string' &&
    typeof attachment.sourceMimeType === 'string' &&
    typeof attachment.sizeBytes === 'number' &&
    typeof attachment.status === 'string' &&
    typeof attachment.dedupeKey === 'string'
  );
}

function restoreAttachmentRecord(attachment: AttachmentRecord): AttachmentRecord {
  if (attachment.previewUrl || !attachment.normalizedData) return attachment;
  const mimeType = attachment.normalizedMimeType || attachment.sourceMimeType || 'image/png';
  return {
    ...attachment,
    previewUrl: `data:${mimeType};base64,${attachment.normalizedData}`,
  };
}

function parseAttachmentsJson(attachmentsJson?: string): AttachmentStore {
  if (!attachmentsJson) return {};

  try {
    const parsed = JSON.parse(attachmentsJson) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};

    const attachments: AttachmentStore = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (!isAttachmentRecord(value)) continue;
      attachments[id] = restoreAttachmentRecord(value);
    }
    return attachments;
  } catch {
    return {};
  }
}

function serializeAttachments(attachments: AttachmentStore): string {
  const serializable = Object.fromEntries(
    Object.entries(attachments).map(([id, attachment]) => {
      const { previewUrl: _previewUrl, normalizedData: uploadedData, ...rest } = attachment;
      if (!attachment.assetId) {
        return [id, { ...rest, normalizedData: uploadedData }];
      }
      return [id, rest];
    })
  );
  return JSON.stringify(serializable);
}

function isProjectConversationRecord(
  record: Pick<LocalAiConversationRecord, 'conversationId' | 'projectId'>,
  filter: ProjectConversationFilter
): boolean {
  const prefix = getProjectConversationIdPrefix(filter.projectFileId);
  const legacyConversationId = getWebFileConversationId(filter.projectFileId);
  return (
    record.projectId === filter.projectId ||
    (prefix !== null && record.conversationId.startsWith(prefix)) ||
    record.conversationId === legacyConversationId
  );
}

function localConversationContentKey(
  record: Pick<LocalAiConversationRecord, 'messagesJson' | 'projectId'>,
  ignoreStoredProject = false
): string | null {
  const sequence = normalizeMessageSequence(record.messagesJson);
  return sequence && sequence.length > 0
    ? `${ignoreStoredProject ? 'filtered' : (record.projectId ?? 'unbound')}:${JSON.stringify(sequence)}`
    : null;
}

function dedupeLocalConversationRecords(
  records: LocalAiConversationRecord[],
  ignoreStoredProject = false
): LocalAiConversationRecord[] {
  const seenContentKeys = new Set<string>();
  return records.filter((record) => {
    const contentKey = localConversationContentKey(record, ignoreStoredProject);
    if (contentKey === null) return true;
    if (seenContentKeys.has(contentKey)) return false;
    seenContentKeys.add(contentKey);
    return true;
  });
}

function dedupeConversationItemsUsingLocalCache(
  items: AiConversationListItem[],
  ignoreStoredProject = false
): AiConversationListItem[] {
  const recordsByConversationId = new Map(
    readLocalRecords()
      .filter(isVisibleLocalRecord)
      .map((record) => [record.conversationId, record])
  );
  const seenContentKeys = new Set<string>();
  return items.filter((item) => {
    const record = recordsByConversationId.get(item.conversationId);
    const contentKey = record ? localConversationContentKey(record, ignoreStoredProject) : null;
    if (contentKey === null) return true;
    if (seenContentKeys.has(contentKey)) return false;
    seenContentKeys.add(contentKey);
    return true;
  });
}

function listLocalConversations(
  page = 1,
  size = 20,
  filter?: ProjectConversationFilter
): AiConversationListItem[] {
  const offset = Math.max(page - 1, 0) * size;
  const records = readLocalRecords()
    .filter(
      (record) =>
        isVisibleLocalRecord(record) && (!filter || isProjectConversationRecord(record, filter))
    )
    .sort((left, right) => Date.parse(right.updateTime) - Date.parse(left.updateTime));
  return dedupeLocalConversationRecords(records, Boolean(filter))
    .slice(offset, offset + size)
    .map((record, index) => ({
      id: offset + index + 1,
      conversationId: record.conversationId,
      title: record.title,
      messageCount: countMessages(record.messagesJson),
      lastMessageTime: conversationLastMessageTime(record.messagesJson),
      updateTime: record.updateTime,
      revision: record.cloudRevision,
      projectId: record.projectId ?? null,
    }));
}

function getLocalConversation(conversationId: string): AiConversationDetail | null {
  const record = findLocalConversationRecord(conversationId);
  if (!record) return null;
  return {
    id: 0,
    conversationId: record.conversationId,
    title: record.title,
    messagesJson: record.messagesJson,
    updateTime: record.updateTime,
    revision: record.cloudRevision,
    projectId: record.projectId ?? null,
  };
}

function findLocalConversationRecord(
  conversationId: string
): LocalAiConversationRecord | undefined {
  return readLocalRecords().find(
    (item) => item.conversationId === conversationId && isVisibleLocalRecord(item)
  );
}

function payloadFingerprint(payload: SaveAiConversationPayload): string {
  return digestPayloadFingerprint(legacyPayloadFingerprint(payload));
}

function payloadFromRecord(record: LocalAiConversationRecord): SaveAiConversationPayload {
  return {
    title: record.title,
    messagesJson: record.messagesJson,
    projectId: record.projectId ?? null,
  };
}

function isPendingLocalRecord(record: LocalAiConversationRecord): boolean {
  if (record.ownerUserId === undefined) return false;
  return record.cloudSynced !== true;
}

export function isLocalAiConversationPending(conversationId: string): boolean {
  const record = findLocalConversationRecord(conversationId);
  return Boolean(record && isPendingLocalRecord(record));
}

export function getLocalAiConversation(conversationId: string): AiConversationDetail | null {
  return getLocalConversation(conversationId);
}

export function getLocalAiConversationAttachments(conversationId: string): AttachmentStore {
  const record = readLocalRecords().find(
    (item) => item.conversationId === conversationId && isVisibleLocalRecord(item)
  );
  if (!record) return {};
  return {
    ...parseAttachmentsJson(record.attachmentsJson),
    ...(hydratedAttachmentCache.get(attachmentCacheKey(conversationId)) ?? {}),
  };
}

export function saveLocalAiConversationAttachments(
  conversationId: string,
  attachments: AttachmentStore
): void {
  hydratedAttachmentCache.set(attachmentCacheKey(conversationId), attachments);
  const records = readLocalRecords();
  const index = records.findIndex(
    (record) => record.conversationId === conversationId && isVisibleLocalRecord(record)
  );
  if (index === -1) return;

  records[index] = {
    ...records[index],
    ownerUserId: currentUserId(),
    attachmentsJson: serializeAttachments(attachments),
  };
  writeLocalRecords(records);
}

export function deleteLocalAiConversation(conversationId: string): void {
  clearConversationModel(conversationId);
  clearConversationAssetCache(conversationId);
  hydratedAttachmentCache.delete(attachmentCacheKey(conversationId));
  deleteLocalConversation(conversationId);
  void discardQueuedConversation(conversationId);
}

async function purgeLocalConversationForCloudTombstone(conversationId: string): Promise<void> {
  const hadPendingPayload = pendingFullConversationPayloads.has(
    conversationRuntimeKey(conversationId)
  );
  clearConversationModel(conversationId);
  clearConversationAssetCache(conversationId);
  hydratedAttachmentCache.delete(attachmentCacheKey(conversationId));
  const removedLocalRecord = deleteLocalConversation(conversationId);
  await discardQueuedConversation(conversationId);
  if (removedLocalRecord || hadPendingPayload) {
    await deleteConversationImages(conversationId, currentConversationImageOwnerKey());
  }
}

export function deleteLocalProjectAiConversations(fileId: string): string[] {
  const prefix = getProjectConversationIdPrefix(fileId);
  const legacyConversationId = getWebFileConversationId(fileId);
  const records = readLocalRecords();
  const deletedConversationIds = records
    .filter(
      (record) =>
        isVisibleLocalRecord(record) &&
        ((prefix !== null && record.conversationId.startsWith(prefix)) ||
          record.conversationId === legacyConversationId)
    )
    .map((record) => record.conversationId);

  if (deletedConversationIds.length === 0) return [];

  const deletedIds = new Set(deletedConversationIds);
  for (const conversationId of deletedIds) {
    clearConversationModel(conversationId);
    hydratedAttachmentCache.delete(attachmentCacheKey(conversationId));
    void discardQueuedConversation(conversationId);
    void deleteConversationImages(conversationId, currentConversationImageOwnerKey());
  }
  writeLocalRecords(
    records.filter(
      (record) => !isVisibleLocalRecord(record) || !deletedIds.has(record.conversationId)
    )
  );
  return [...deletedIds];
}

/**
 * Best-effort cloud cleanup for a legacy conversation that was re-saved under
 * a new active ID. A 40902 conflict means the cloud copy moved ahead of the
 * local snapshot, so it is left untouched instead of tombstoning newer work.
 */
async function deleteCloudConversationBestEffort(
  conversationId: string,
  baseRevision: number | undefined
): Promise<void> {
  if (!isLoggedIn()) return;
  try {
    await apiDelete<{ revision: number }>(`/api/ai/conversations/${conversationId}`, {
      baseRevision,
    });
  } catch (error) {
    if (
      error instanceof ConversationConflictError ||
      (error instanceof ApiError && error.httpStatus === 404)
    ) {
      return;
    }
    throw error;
  }
}

export interface LegacyConversationMigration {
  conversation: AiConversationDetail | null;
  migration: Promise<void>;
}

/**
 * Re-save a legacy `web-file-conv:` conversation under the active
 * project-scoped ID and remove the legacy cloud copy, so one conversation
 * stops occupying two cloud rows that both appear in history. Local records
 * and attachments move synchronously; the cloud delete follows after the
 * new-ID save acknowledges.
 */
export function migrateLegacyLocalConversation(
  legacyConversationId: string,
  targetConversationId: string,
  projectId: number | null
): LegacyConversationMigration {
  const legacyConversation = getLocalConversation(legacyConversationId);
  if (!legacyConversation) return { conversation: null, migration: Promise.resolve() };

  const legacyAttachments = getLocalAiConversationAttachments(legacyConversationId);
  const legacyCloudRevision = legacyConversation.revision;
  void reassignConversationImages(
    legacyConversationId,
    targetConversationId,
    currentConversationImageOwnerKey()
  );
  const migration = (async () => {
    try {
      await saveAiConversation(targetConversationId, {
        title: legacyConversation.title,
        messagesJson: legacyConversation.messagesJson,
        projectId: projectId ?? legacyConversation.projectId,
      });
      await deleteCloudConversationBestEffort(legacyConversationId, legacyCloudRevision);
    } catch (error) {
      console.warn('[webAiConversationService] Failed to migrate legacy conversation:', error);
    }
  })();
  saveLocalAiConversationAttachments(targetConversationId, legacyAttachments);
  deleteLocalAiConversation(legacyConversationId);
  return { conversation: legacyConversation, migration };
}

export function bindLocalProjectAiConversations(fileId: string, projectId: number): number {
  const records = readLocalRecords();
  let updatedCount = 0;
  const next = records.map((record) => {
    if (
      !isVisibleLocalRecord(record) ||
      !isProjectConversationRecord(record, { projectId, projectFileId: fileId }) ||
      record.projectId === projectId
    ) {
      return record;
    }
    updatedCount += 1;
    const runtimeKey = conversationRuntimeKey(record.conversationId);
    const pendingPayload = pendingFullConversationPayloads.get(runtimeKey);
    if (pendingPayload) {
      pendingFullConversationPayloads.set(runtimeKey, {
        ...pendingPayload,
        projectId,
      });
    }
    return {
      ...record,
      projectId,
      ownerUserId: currentUserId(),
      cloudSynced: record.cloudSynced === undefined ? undefined : false,
    };
  });
  if (updatedCount > 0) {
    writeLocalRecords(next);
  }
  return updatedCount;
}

export function bindLocalWorkspaceAiConversations(fileIds: Record<string, string>): number {
  let updatedCount = 0;
  for (const [path, fileId] of Object.entries(fileIds)) {
    if (!path.toLowerCase().endsWith('.scad')) continue;
    const binding = getProjectCloudBinding(fileId);
    if (!binding) continue;
    updatedCount += bindLocalProjectAiConversations(fileId, binding.projectId);
  }
  return updatedCount;
}

function saveLocalConversation(
  conversationId: string,
  payload: SaveAiConversationPayload,
  cloudConfirmed = false,
  cloudRevision?: number,
  cloudUpdateTime?: string
): boolean {
  const runtimeKey = conversationRuntimeKey(conversationId);
  if (currentUserId() === null) {
    anonymousConversationIdsCreatedThisRuntime.add(conversationId);
  }
  if (cloudConfirmed) {
    pendingFullConversationPayloads.delete(runtimeKey);
  } else {
    pendingFullConversationPayloads.set(runtimeKey, payload);
  }
  const ownerUserId = currentUserId();
  const existing = readLocalRecords().find(
    (record) => record.conversationId === conversationId && isVisibleLocalRecord(record)
  );
  const nextCloudSynced = cloudConfirmed
    ? true
    : cloudRevision !== undefined || existing?.cloudSynced !== undefined
      ? false
      : existing
        ? undefined
        : false;
  const records = readLocalRecords().filter((record) => {
    const recordOwnerUserId = record.ownerUserId ?? null;
    return (
      record.conversationId !== conversationId ||
      (recordOwnerUserId !== ownerUserId && !(ownerUserId !== null && recordOwnerUserId === null))
    );
  });
  records.unshift({
    conversationId,
    title: payload.title,
    messagesJson: payload.messagesJson,
    attachmentsJson: existing?.attachmentsJson,
    projectId: payload.projectId ?? null,
    updateTime:
      cloudConfirmed && cloudUpdateTime && Number.isFinite(Date.parse(cloudUpdateTime))
        ? cloudUpdateTime
        : new Date().toISOString(),
    cloudSynced: nextCloudSynced,
    cloudRevision: cloudRevision ?? existing?.cloudRevision,
    ownerUserId,
  });
  return writeLocalRecords(records);
}

/**
 * Durably update browser recovery storage without waiting for the backend.
 * Streaming callers use this before asset uploads so a refresh cannot lose
 * assistant text or tool-call results that are already visible on screen.
 */
export function saveLocalAiConversation(
  conversationId: string,
  payload: SaveAiConversationPayload
): void {
  saveLocalConversation(conversationId, payload);
}

function acknowledgeLocalConversationUpload(
  conversationId: string,
  fingerprint: string,
  cloudRevision?: number,
  ownerUserId = currentUserId(),
  accepted?: { payload: SaveAiConversationPayload; updatedAt: number; replaceOlderCache: boolean }
): void {
  if (currentUserId() !== ownerUserId) return;
  const records = readLocalRecords();
  const index = records.findIndex(
    (record) => record.conversationId === conversationId && isVisibleLocalRecord(record)
  );
  if (index === -1) return;
  const currentPayload = payloadFromRecord(records[index]);
  const runtimePayload = pendingFullConversationPayloads.get(
    conversationRuntimeKey(conversationId, ownerUserId)
  );
  const runtimeMatches = !runtimePayload || payloadFingerprint(runtimePayload) === fingerprint;
  const compactedUploadMatches = Boolean(
    accepted &&
    runtimeMatches &&
    currentPayload.messagesJson.includes(LOCAL_TOOL_DETAILS_OMITTED) &&
    payloadFingerprint({
      ...accepted.payload,
      messagesJson: compactMessagesForLocalStorage(accepted.payload.messagesJson),
    }) === payloadFingerprint(currentPayload)
  );
  const olderCacheAcknowledged = Boolean(
    accepted?.replaceOlderCache &&
    Date.parse(records[index].updateTime) <= accepted.updatedAt &&
    runtimeMatches
  );
  const uploadedPayloadIsCurrent =
    payloadFingerprint(currentPayload) === fingerprint ||
    compactedUploadMatches ||
    olderCacheAcknowledged;
  const hadExplicitSyncState = records[index].cloudSynced !== undefined;
  records[index] = {
    ...records[index],
    cloudSynced: uploadedPayloadIsCurrent,
    cloudRevision:
      cloudRevision === undefined
        ? hadExplicitSyncState
          ? records[index].cloudRevision
          : undefined
        : hadExplicitSyncState
          ? Math.max(records[index].cloudRevision ?? 0, cloudRevision)
          : cloudRevision,
    ownerUserId,
  };
  writeLocalRecords(records);
}

function acknowledgeLegacyCloudTarget(
  conversationId: string,
  cloudRevision: number,
  ownerUserId = currentUserId()
): void {
  if (currentUserId() !== ownerUserId) return;
  const records = readLocalRecords();
  const index = records.findIndex(
    (record) => record.conversationId === conversationId && isVisibleLocalRecord(record)
  );
  if (index === -1 || records[index].cloudSynced !== undefined) return;
  records[index] = {
    ...records[index],
    cloudSynced: false,
    cloudRevision,
    ownerUserId,
  };
  writeLocalRecords(records);
}

function scheduleConversationSyncRetry(retryAt: number): void {
  if (!isLoggedIn()) return;
  if (conversationSyncTimer) clearTimeout(conversationSyncTimer);
  const delay = Math.max(0, retryAt - Date.now());
  conversationSyncTimer = setTimeout(() => {
    conversationSyncTimer = null;
    void flushPendingAiConversations();
  }, delay);
}

function claimAnonymousConversationsForCurrentUser(): void {
  migrateLegacyLocalConversationStorage();
  claimAnonymousLocalRecordsForCurrentUser();
}

function recoverQueuedPayload(
  record: LocalAiConversationRecord,
  queued: PendingAiConversationRecord | undefined
): SaveAiConversationPayload {
  const local = payloadFromRecord(record);
  if (!queued) return local;
  const compacted = local.messagesJson.includes(LOCAL_TOOL_DETAILS_OMITTED);
  if (
    queued.updatedAt >= (Date.parse(record.updateTime) || 0) &&
    (compacted || queued.payload.messagesJson.length >= local.messagesJson.length)
  ) {
    return { ...queued.payload, projectId: record.projectId ?? queued.payload.projectId ?? null };
  }
  if (!compacted) return local;
  const oldMessages = parseMessageSequence(queued.payload.messagesJson);
  const localMessages = parseMessageSequence(local.messagesJson);
  if (!oldMessages || !localMessages) return local;
  const fullById = new Map(
    oldMessages
      .filter((message): message is Record<string, unknown> =>
        Boolean(message && typeof message === 'object' && 'id' in message)
      )
      .map((message) => [message.id, message])
  );
  const restored = localMessages.map((value) => {
    if (!value || typeof value !== 'object') return value;
    const message = value as Record<string, unknown>;
    const full = fullById.get(message.id);
    if (message.type !== 'tool-call' || message.result !== LOCAL_TOOL_DETAILS_OMITTED || !full)
      return message;
    return {
      ...message,
      ...(full.args === undefined ? {} : { args: full.args }),
      ...(full.result === undefined ? {} : { result: full.result }),
    };
  });
  return { ...local, messagesJson: JSON.stringify(restored) };
}

async function queuePendingLocalRecords(): Promise<void> {
  const storage = getAiConversationQueueStorage();
  const ownerUserId = currentUserId();
  if (!storage || ownerUserId === null) return;
  const existingQueue = new Map(
    (await storage.list(ownerUserId)).map((record) => [record.conversationId, record])
  );
  const pending = readLocalRecords().filter(
    (record) => isVisibleLocalRecord(record) && isPendingLocalRecord(record)
  );
  for (const record of pending) {
    const queued = existingQueue.get(record.conversationId);
    const payload =
      pendingFullConversationPayloads.get(conversationRuntimeKey(record.conversationId)) ??
      recoverQueuedPayload(record, queued);
    const queuedPayload = {
      ...payload,
      baseRevision:
        record.cloudSynced === undefined
          ? null
          : (payload.baseRevision ?? record.cloudRevision ?? null),
    };
    const resumeLegacyQueue =
      record.cloudSynced === undefined &&
      queued !== undefined &&
      queued.payload.baseRevision !== null;
    await storage.putLatest(
      {
        conversationId: record.conversationId,
        ownerUserId,
        payload: queuedPayload,
        fingerprint: payloadFingerprint(queuedPayload),
        updatedAt: Date.parse(record.updateTime) || Date.now(),
      },
      resumeLegacyQueue
    );
  }
}

function cloudErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '聊天记录同步失败';
}

function normalizeCloudRevision(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function parseMessageSequence(messagesJson: string): unknown[] | null {
  try {
    const messages = JSON.parse(messagesJson) as unknown;
    return Array.isArray(messages) ? messages : null;
  } catch {
    return null;
  }
}

function isMessagePrefix(prefix: unknown[], messages: unknown[]): boolean {
  if (prefix.length > messages.length) return false;
  return prefix.every(
    (message, index) => JSON.stringify(message) === JSON.stringify(messages[index])
  );
}

/**
 * Recovery snapshots may carry the synthetic streaming-recovery assistant
 * message; it keeps a refresh from losing visible text locally but must never
 * reach cloud storage.
 */
function uploadPayloadWithoutRecoveryMessages(
  payload: SaveAiConversationPayload
): SaveAiConversationPayload {
  const messagesJson = stripStreamingRecoveryFromMessagesJson(payload.messagesJson);
  return messagesJson === payload.messagesJson ? payload : { ...payload, messagesJson };
}

function conflictForkConversationId(conversationId: string): string {
  const separator = conversationId.lastIndexOf(':');
  if (conversationId.startsWith('web-project-conv:') && separator >= 0) {
    return `${conversationId.slice(0, separator + 1)}${createRandomId()}`;
  }
  return `conv-${createRandomId()}`;
}

function conflictForkTitle(title: string): string {
  const suffix = '（冲突副本）';
  return `${title.slice(0, Math.max(0, 100 - suffix.length))}${suffix}`;
}

async function acceptRemoteConversation(
  record: PendingAiConversationRecord,
  remote: AiConversationDetail
): Promise<void> {
  const storage = getAiConversationQueueStorage();
  if (!storage) return;
  const removed = await storage.remove(record.key, record.revision);
  if (!removed) return;
  pendingFullConversationPayloads.delete(conversationRuntimeKey(record.conversationId));
  saveLocalConversation(
    remote.conversationId,
    {
      title: remote.title,
      messagesJson: remote.messagesJson,
      projectId: remote.projectId ?? null,
    },
    true,
    normalizeCloudRevision(remote.revision),
    remote.updateTime
  );
}

async function forkConflictingConversation(
  record: PendingAiConversationRecord,
  conflict: ConversationConflictError['conflict']
): Promise<void> {
  const storage = getAiConversationQueueStorage();
  if (!storage) return;
  const sourceConversationId = record.conversationId;
  const forkConversationId = conflictForkConversationId(sourceConversationId);
  const attachments = getLocalAiConversationAttachments(sourceConversationId);
  const forkPayload: SaveAiConversationPayload = {
    ...record.payload,
    messagesJson: forkConversationRoutingMessagesJson(
      record.payload.messagesJson,
      `fork:${createRandomId()}`
    ),
    title: conflictForkTitle(record.payload.title),
    baseRevision: null,
  };
  if (!saveLocalConversation(forkConversationId, forkPayload)) {
    throw new Error('浏览器本地空间不足，无法保存聊天冲突副本');
  }
  saveLocalAiConversationAttachments(forkConversationId, attachments);

  const removed = await storage.remove(record.key, record.revision);
  if (!removed) {
    deleteLocalConversation(forkConversationId);
    return;
  }
  await storage.putLatest(
    {
      conversationId: forkConversationId,
      ownerUserId: currentUserId(),
      payload: forkPayload,
      fingerprint: payloadFingerprint(forkPayload),
      updatedAt: Date.now(),
    },
    true
  );
  pendingFullConversationPayloads.delete(conversationRuntimeKey(sourceConversationId));
  await reassignConversationImages(
    sourceConversationId,
    forkConversationId,
    currentConversationImageOwnerKey()
  );
  hydratedAttachmentCache.delete(attachmentCacheKey(sourceConversationId));
  if (conflict.current) {
    saveLocalConversation(
      sourceConversationId,
      {
        title: conflict.current.title,
        messagesJson: conflict.current.messagesJson,
        projectId: conflict.current.projectId ?? null,
      },
      true,
      conflict.currentRevision,
      conflict.current.updateTime
    );
  } else {
    deleteLocalConversation(sourceConversationId);
  }
  conversationSyncRequested = true;
  window.dispatchEvent(
    new CustomEvent<AiConversationConflictForkDetail>(AI_CONVERSATION_CONFLICT_FORK_EVENT, {
      detail: { sourceConversationId, forkConversationId },
    })
  );
}

async function resolveConversationConflict(
  record: PendingAiConversationRecord,
  conflict: ConversationConflictError['conflict']
): Promise<void> {
  const remote = conflict.current;
  if (conflict.deleted) {
    await purgeLocalConversationForCloudTombstone(record.conversationId);
    return;
  }
  if (!remote) {
    await recreateMissingCloudConversation(record.conversationId, record.payload, record.updatedAt);
    return;
  }

  const localMessages = parseMessageSequence(record.payload.messagesJson);
  const remoteMessages = parseMessageSequence(remote.messagesJson);
  if (!localMessages || !remoteMessages) {
    await forkConflictingConversation(record, conflict);
    return;
  }

  const localPayload = payloadFromRecord({
    conversationId: record.conversationId,
    title: record.payload.title,
    messagesJson: record.payload.messagesJson,
    projectId: record.payload.projectId,
    updateTime: new Date(record.updatedAt).toISOString(),
    ownerUserId: currentUserId(),
  });
  const remotePayload: SaveAiConversationPayload = {
    title: remote.title,
    messagesJson: remote.messagesJson,
    projectId: remote.projectId ?? null,
  };
  // One conversation's local recovery copy and cloud copy serialize images in
  // different shapes (IndexedDB vs OSS asset references) and recovery
  // snapshots can carry the synthetic streaming-recovery message, so raw
  // bytes differ even when the content is identical. Canonical comparison
  // keeps those cases from forking duplicate conversations.
  const localCanonical = normalizeMessageSequence(record.payload.messagesJson);
  const remoteCanonical = normalizeMessageSequence(remote.messagesJson);
  if (
    payloadFingerprint(localPayload) === payloadFingerprint(remotePayload) ||
    (remoteMessages.length > localMessages.length &&
      isMessagePrefix(localMessages, remoteMessages)) ||
    isCanonicalPrefix(localCanonical, remoteCanonical)
  ) {
    await acceptRemoteConversation(record, remote);
    return;
  }

  if (
    isMessagePrefix(remoteMessages, localMessages) ||
    isCanonicalPrefix(remoteCanonical, localCanonical)
  ) {
    const storage = getAiConversationQueueStorage();
    if (!storage) return;
    acknowledgeLegacyCloudTarget(record.conversationId, conflict.currentRevision);
    const rebasedPayload = { ...record.payload, baseRevision: conflict.currentRevision };
    pendingFullConversationPayloads.set(
      conversationRuntimeKey(record.conversationId),
      rebasedPayload
    );
    await storage.putLatest(
      {
        conversationId: record.conversationId,
        ownerUserId: record.ownerUserId,
        payload: rebasedPayload,
        fingerprint: record.fingerprint,
        updatedAt: Date.now(),
      },
      true
    );
    conversationSyncRequested = true;
    return;
  }

  await forkConflictingConversation(record, conflict);
}

async function forkFallbackConversation(
  record: LocalAiConversationRecord,
  payload: SaveAiConversationPayload,
  conflict: ConversationConflictError['conflict']
): Promise<void> {
  const sourceConversationId = record.conversationId;
  const forkConversationId = conflictForkConversationId(sourceConversationId);
  const attachments = getLocalAiConversationAttachments(sourceConversationId);
  const forkPayload: SaveAiConversationPayload = {
    ...payload,
    messagesJson: forkConversationRoutingMessagesJson(
      payload.messagesJson,
      `fork:${createRandomId()}`
    ),
    title: conflictForkTitle(payload.title),
    baseRevision: null,
  };
  if (!saveLocalConversation(forkConversationId, forkPayload)) {
    throw new Error('浏览器本地空间不足，无法保存聊天冲突副本');
  }
  saveLocalAiConversationAttachments(forkConversationId, attachments);
  pendingFullConversationPayloads.delete(conversationRuntimeKey(sourceConversationId));
  await reassignConversationImages(
    sourceConversationId,
    forkConversationId,
    currentConversationImageOwnerKey()
  );
  hydratedAttachmentCache.delete(attachmentCacheKey(sourceConversationId));
  if (conflict.current) {
    saveLocalConversation(
      sourceConversationId,
      {
        title: conflict.current.title,
        messagesJson: conflict.current.messagesJson,
        projectId: conflict.current.projectId ?? null,
      },
      true,
      conflict.currentRevision,
      conflict.current.updateTime
    );
  } else {
    deleteLocalConversation(sourceConversationId);
  }
  conversationSyncRequested = true;
  window.dispatchEvent(
    new CustomEvent<AiConversationConflictForkDetail>(AI_CONVERSATION_CONFLICT_FORK_EVENT, {
      detail: { sourceConversationId, forkConversationId },
    })
  );
}

async function resolveFallbackConversationConflict(
  record: LocalAiConversationRecord,
  payload: SaveAiConversationPayload,
  conflict: ConversationConflictError['conflict']
): Promise<void> {
  const remote = conflict.current;
  if (conflict.deleted) {
    await purgeLocalConversationForCloudTombstone(record.conversationId);
    return;
  }
  if (!remote) {
    await recreateMissingCloudConversation(
      record.conversationId,
      payload,
      Date.parse(record.updateTime)
    );
    return;
  }
  const localMessages = parseMessageSequence(payload.messagesJson);
  const remoteMessages = parseMessageSequence(remote.messagesJson);
  if (!localMessages || !remoteMessages) {
    await forkFallbackConversation(record, payload, conflict);
    return;
  }
  const remotePayload: SaveAiConversationPayload = {
    title: remote.title,
    messagesJson: remote.messagesJson,
    projectId: remote.projectId ?? null,
  };
  const localCanonical = normalizeMessageSequence(payload.messagesJson);
  const remoteCanonical = normalizeMessageSequence(remote.messagesJson);
  if (
    payloadFingerprint(payload) === payloadFingerprint(remotePayload) ||
    (remoteMessages.length > localMessages.length &&
      isMessagePrefix(localMessages, remoteMessages)) ||
    isCanonicalPrefix(localCanonical, remoteCanonical)
  ) {
    pendingFullConversationPayloads.delete(conversationRuntimeKey(record.conversationId));
    saveLocalConversation(
      record.conversationId,
      remotePayload,
      true,
      conflict.currentRevision,
      remote.updateTime
    );
    return;
  }
  if (
    isMessagePrefix(remoteMessages, localMessages) ||
    isCanonicalPrefix(remoteCanonical, localCanonical)
  ) {
    saveLocalConversation(
      record.conversationId,
      { ...payload, baseRevision: conflict.currentRevision },
      false,
      conflict.currentRevision
    );
    conversationSyncRequested = true;
    return;
  }
  await forkFallbackConversation(record, payload, conflict);
}

async function uploadQueuedConversation(record: PendingAiConversationRecord): Promise<void> {
  const storage = getAiConversationQueueStorage();
  if (!storage) return;
  try {
    const saved = await saveAiConversationWithSync(
      record.conversationId,
      uploadPayloadWithoutRecoveryMessages(record.payload)
    );
    const savedRevision = normalizeCloudRevision(saved?.revision);
    const removed = await storage.remove(record.key, record.revision);
    acknowledgeLocalConversationUpload(
      record.conversationId,
      record.fingerprint,
      savedRevision,
      record.ownerUserId,
      { payload: record.payload, updatedAt: record.updatedAt, replaceOlderCache: removed }
    );
    if (removed) {
      const runtimeKey = conversationRuntimeKey(record.conversationId);
      const latestPendingPayload = pendingFullConversationPayloads.get(runtimeKey);
      if (
        !latestPendingPayload ||
        payloadFingerprint(latestPendingPayload) === record.fingerprint
      ) {
        pendingFullConversationPayloads.delete(runtimeKey);
      }
    } else if (savedRevision !== undefined) {
      const rebased = await storage.rebaseNewer(record.key, record.revision, savedRevision);
      if (rebased) {
        pendingFullConversationPayloads.set(
          conversationRuntimeKey(record.conversationId, record.ownerUserId),
          rebased.payload
        );
        conversationSyncRequested = true;
      }
    }
  } catch (error) {
    if (error instanceof ConversationConflictError) {
      await resolveConversationConflict(record, error.conflict);
      return;
    }
    const authInterrupted = error instanceof NotAuthenticatedError || !isLoggedIn();
    const attemptCount = record.attemptCount + 1;
    const retryable = !authInterrupted && isRetryableCloudError(error);
    const decision = retryable
      ? getCloudSyncRetryDecision(attemptCount)
      : { shouldRetry: false, delayMs: null };
    await storage.updateFailure(record.key, record.revision, {
      attemptCount: authInterrupted ? record.attemptCount : attemptCount,
      nextRetryAt:
        decision.shouldRetry && decision.delayMs !== null ? Date.now() + decision.delayMs : null,
      blocked: authInterrupted ? false : !decision.shouldRetry,
      lastError: cloudErrorMessage(error),
    });
    console.warn('[webAiConversationService] Failed to sync conversation to backend:', error);
  }
}

async function updateConversationSyncStateFromQueue(): Promise<void> {
  const userId = currentUserId();
  const storage = getAiConversationQueueStorage();
  if (userId === null || !storage) return;
  const remaining = await storage.list(userId);
  if (remaining.length === 0) {
    if (conversationSyncTimer) {
      clearTimeout(conversationSyncTimer);
      conversationSyncTimer = null;
    }
    setConversationSyncState({ status: 'idle', pendingCount: 0, retryAt: null, error: null });
    return;
  }
  const blocked = remaining.find((record) => record.blocked);
  const retryAt =
    remaining
      .map((record) => record.nextRetryAt)
      .filter((value): value is number => value !== null)
      .sort((left, right) => left - right)[0] ?? null;
  setConversationSyncState({
    status: blocked ? 'blocked' : 'retrying',
    pendingCount: remaining.length,
    retryAt,
    error: blocked?.lastError ?? remaining.find((record) => record.lastError)?.lastError ?? null,
  });
  if (retryAt !== null) scheduleConversationSyncRetry(retryAt);
}

async function discardQueuedConversation(conversationId: string): Promise<void> {
  const storage = getAiConversationQueueStorage();
  if (!storage) return;
  const userId = currentUserId();
  try {
    await storage.deleteConversation(conversationId, userId);
    if (userId !== null) await storage.deleteConversation(conversationId, null);
    await updateConversationSyncStateFromQueue();
  } catch (error) {
    console.warn('[webAiConversationService] Failed to discard queued conversation:', error);
  }
}

async function recreateMissingCloudConversation(
  conversationId: string,
  fallbackPayload: SaveAiConversationPayload,
  updatedAt: number
): Promise<void> {
  const ownerUserId = currentUserId();
  const records = readLocalRecords();
  const index = records.findIndex(
    (record) => record.conversationId === conversationId && isVisibleLocalRecord(record)
  );
  const localRecord = index >= 0 ? records[index] : undefined;
  if (
    localRecord &&
    (localRecord.cloudSynced !== undefined || localRecord.cloudRevision !== undefined)
  ) {
    records[index] = {
      ...localRecord,
      cloudSynced: undefined,
      cloudRevision: undefined,
      ownerUserId,
    };
    writeLocalRecords(records);
  }

  const storage = getAiConversationQueueStorage();
  let latestPayload =
    pendingFullConversationPayloads.get(conversationRuntimeKey(conversationId)) ??
    (localRecord ? payloadFromRecord(localRecord) : fallbackPayload);
  if (storage && ownerUserId !== null) {
    try {
      const queued = (await storage.list(ownerUserId)).find(
        (record) => record.conversationId === conversationId
      );
      if (queued) latestPayload = queued.payload;
    } catch (error) {
      disableAiConversationQueueStorage();
      console.warn(
        '[webAiConversationService] Failed to inspect missing conversation queue:',
        error
      );
    }
  }

  const recreatePayload: SaveAiConversationPayload = {
    ...latestPayload,
    baseRevision: null,
  };
  pendingFullConversationPayloads.set(
    conversationRuntimeKey(conversationId, ownerUserId),
    recreatePayload
  );
  if (storage && ownerUserId !== null) {
    try {
      await storage.putLatest(
        {
          conversationId,
          ownerUserId,
          payload: recreatePayload,
          fingerprint: payloadFingerprint(recreatePayload),
          updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
        },
        true
      );
    } catch (error) {
      disableAiConversationQueueStorage();
      console.warn('[webAiConversationService] Failed to queue missing conversation:', error);
    }
  }
  conversationSyncRequested = true;
}

async function flushPendingAiConversationsPass(force: boolean): Promise<void> {
  claimAnonymousConversationsForCurrentUser();
  const userId = currentUserId();
  const storage = getAiConversationQueueStorage();
  if (storage && userId !== null) {
    try {
      const queueClaims = new Set(pendingAnonymousQueueClaims.get(userId) ?? []);
      for (const conversationId of anonymousConversationIdsCreatedThisRuntime) {
        queueClaims.add(conversationId);
      }
      if (queueClaims.size > 0) {
        await storage.claimAnonymous(userId, queueClaims);
        pendingAnonymousQueueClaims.delete(userId);
        for (const conversationId of queueClaims) {
          anonymousConversationIdsCreatedThisRuntime.delete(conversationId);
        }
      }
      await queuePendingLocalRecords();
      for (const record of await storage.list(userId)) {
        if (
          record.blocked &&
          !record.sizeLimitRecoveryAttempted &&
          /对话文本不能超过\s+2097152\s+字节/.test(record.lastError ?? '')
        ) {
          await storage.updateFailure(record.key, record.revision, {
            attemptCount: 0,
            nextRetryAt: null,
            blocked: false,
            lastError: null,
            sizeLimitRecoveryAttempted: true,
          });
        }
      }
      if (force) await storage.resetFailures(userId);
      const now = Date.now();
      const pending = (await storage.list(userId)).filter(
        (record) =>
          force || (!record.blocked && (record.nextRetryAt === null || record.nextRetryAt <= now))
      );
      if (pending.length > 0) {
        setConversationSyncState({
          status: 'syncing',
          pendingCount: pending.length,
          retryAt: null,
          error: null,
        });
      }
      for (const record of pending) await uploadQueuedConversation(record);
      await updateConversationSyncStateFromQueue();
      return;
    } catch (error) {
      disableAiConversationQueueStorage();
      conversationSyncRequested = true;
      conversationSyncForceRequested = conversationSyncForceRequested || force;
      console.warn(
        '[webAiConversationService] IndexedDB queue unavailable; using local fallback:',
        error
      );
      return;
    }
  }

  if (force) fallbackSyncAttempts.clear();
  const pending = readLocalRecords().filter(
    (record) => isVisibleLocalRecord(record) && isPendingLocalRecord(record)
  );
  let retryAt: number | null = null;
  let errorMessage: string | null = null;
  let blocked = false;
  for (const record of pending) {
    if (
      !force &&
      (fallbackSyncAttempts.get(conversationRuntimeKey(record.conversationId)) ?? 0) >=
        CLOUD_SYNC_MAX_CONSECUTIVE_FAILURES
    ) {
      blocked = true;
      errorMessage ??= '聊天记录自动同步连续失败';
      continue;
    }
    const localPayload = payloadFromRecord(record);
    const runtimeKey = conversationRuntimeKey(record.conversationId);
    const stagedPayload = pendingFullConversationPayloads.get(runtimeKey);
    const payload = {
      ...(stagedPayload ?? localPayload),
      baseRevision:
        record.cloudSynced === undefined
          ? null
          : (stagedPayload?.baseRevision ?? record.cloudRevision ?? null),
    };
    const fingerprint = payloadFingerprint(localPayload);
    try {
      const saved = await saveAiConversationWithSync(
        record.conversationId,
        uploadPayloadWithoutRecoveryMessages(payload)
      );
      acknowledgeLocalConversationUpload(
        record.conversationId,
        fingerprint,
        normalizeCloudRevision(saved?.revision),
        currentUserId(),
        { payload, updatedAt: Date.parse(record.updateTime), replaceOlderCache: true }
      );
      if (pendingFullConversationPayloads.get(runtimeKey) === stagedPayload) {
        pendingFullConversationPayloads.delete(runtimeKey);
      }
      fallbackSyncAttempts.delete(runtimeKey);
    } catch (error) {
      if (error instanceof ConversationConflictError) {
        await resolveFallbackConversationConflict(record, payload, error.conflict);
        fallbackSyncAttempts.delete(runtimeKey);
        continue;
      }
      errorMessage = cloudErrorMessage(error);
      const attemptCount = (fallbackSyncAttempts.get(runtimeKey) ?? 0) + 1;
      const decision = isRetryableCloudError(error)
        ? getCloudSyncRetryDecision(attemptCount)
        : { shouldRetry: false, delayMs: null };
      fallbackSyncAttempts.set(
        runtimeKey,
        decision.shouldRetry ? attemptCount : CLOUD_SYNC_MAX_CONSECUTIVE_FAILURES
      );
      blocked ||= !decision.shouldRetry;
      if (decision.delayMs !== null) retryAt = Date.now() + decision.delayMs;
      console.warn('[webAiConversationService] Failed to sync conversation to backend:', error);
    }
  }
  setConversationSyncState({
    status: blocked ? 'blocked' : errorMessage ? 'retrying' : 'idle',
    pendingCount: errorMessage || blocked ? pending.length : 0,
    retryAt,
    error: errorMessage,
  });
  if (retryAt) scheduleConversationSyncRetry(retryAt);
  else if (!errorMessage && conversationSyncTimer) {
    clearTimeout(conversationSyncTimer);
    conversationSyncTimer = null;
  }
}

export function flushPendingAiConversations(options: { force?: boolean } = {}): Promise<void> {
  if (!isLoggedIn()) return Promise.resolve();

  conversationSyncRequested = true;
  conversationSyncForceRequested = conversationSyncForceRequested || Boolean(options.force);
  if (conversationSyncDrainPromise) return conversationSyncDrainPromise;

  conversationSyncDrainPromise = (async () => {
    try {
      while (conversationSyncRequested && isLoggedIn()) {
        const force = conversationSyncForceRequested;
        conversationSyncRequested = false;
        conversationSyncForceRequested = false;
        await flushPendingAiConversationsPass(force);
      }
    } finally {
      conversationSyncDrainPromise = null;
    }
  })();

  return conversationSyncDrainPromise;
}

export async function syncAiConversationsWithCloud(
  options: { force?: boolean } = {}
): Promise<void> {
  if (!isLoggedIn()) return;
  await flushPendingAiConversations(options);
  window.dispatchEvent(new Event(AI_CONVERSATIONS_CLOUD_PULL_EVENT));
}

function deleteLocalConversation(conversationId: string): boolean {
  pendingFullConversationPayloads.delete(conversationRuntimeKey(conversationId));
  const records = readLocalRecords();
  const remaining = records.filter(
    (record) => record.conversationId !== conversationId || !isVisibleLocalRecord(record)
  );
  if (remaining.length === records.length) return false;
  writeLocalRecords(remaining);
  return true;
}

export async function listAiConversations(
  page = 1,
  size = 20,
  filter?: ProjectConversationFilter
): Promise<AiConversationListItem[]> {
  if (!isLoggedIn()) return listLocalConversations(page, size, filter);

  try {
    const [remote, syncIndex] = await Promise.all([
      listCloudAiConversations(page, size, filter),
      listCloudAiConversationSyncIndex(filter).catch((error) => {
        // Mixed-version deployments may briefly serve the list endpoint before
        // the sync index exists. Keep the old non-destructive merge in that case.
        console.warn(
          '[webAiConversationService] Cloud conversation sync index unavailable:',
          error
        );
        return null;
      }),
    ]);
    if (Array.isArray(syncIndex)) {
      await reconcileLocalConversationsWithCloud(syncIndex, filter);
    }
    const merged = new Map(remote.map((item) => [item.conversationId, item]));
    for (const localItem of listLocalConversations(1, LOCAL_CONVERSATION_LIMIT, filter)) {
      const localRecord = findLocalConversationRecord(localItem.conversationId);
      if (localRecord && isPendingLocalRecord(localRecord)) {
        merged.set(localItem.conversationId, localItem);
      }
    }
    const sorted = [...merged.values()].sort(
      (left, right) => Date.parse(right.updateTime) - Date.parse(left.updateTime)
    );
    return dedupeConversationItemsUsingLocalCache(sorted, Boolean(filter)).slice(0, size);
  } catch (error) {
    console.warn('[webAiConversationService] Falling back to local conversation list:', error);
    return listLocalConversations(page, size, filter);
  }
}

async function reconcileLocalConversationsWithCloud(
  syncIndex: AiConversationSyncIndexItem[],
  filter?: ProjectConversationFilter
): Promise<void> {
  const cloudState = new Map(
    syncIndex
      .filter((item) => typeof item?.conversationId === 'string')
      .map((item) => [item.conversationId, item.deleted === true] as const)
  );
  const tombstonedIds = new Set(
    [...cloudState].filter(([, deleted]) => deleted).map(([conversationId]) => conversationId)
  );
  for (const conversationId of tombstonedIds) {
    await purgeLocalConversationForCloudTombstone(conversationId);
  }

  const missingRecords = readLocalRecords().filter(
    (record) =>
      isVisibleLocalRecord(record) &&
      (!filter || isProjectConversationRecord(record, filter)) &&
      !cloudState.has(record.conversationId)
  );
  for (const record of missingRecords) {
    await recreateMissingCloudConversation(
      record.conversationId,
      payloadFromRecord(record),
      Date.parse(record.updateTime)
    );
  }
  if (missingRecords.length > 0) void flushPendingAiConversations();
}

export function listCloudAiConversations(
  page = 1,
  size = 20,
  filter?: ProjectConversationFilter
): Promise<AiConversationListItem[]> {
  return apiGet<AiConversationListItem[]>('/api/ai/conversations/list', {
    page: String(page),
    size: String(size),
    projectId: filter?.projectId,
    projectFileId: filter?.projectFileId,
  });
}

export function listCloudAiConversationSyncIndex(
  filter?: ProjectConversationFilter
): Promise<AiConversationSyncIndexItem[]> {
  return apiGet<AiConversationSyncIndexItem[]>('/api/ai/conversations/sync-index', {
    projectId: filter?.projectId,
    projectFileId: filter?.projectFileId,
  });
}

export async function getAiConversation(conversationId: string): Promise<AiConversationDetail> {
  const localRecord = findLocalConversationRecord(conversationId);
  const local = getLocalConversation(conversationId);
  const ownerUserId = currentUserId();
  const storage = getAiConversationQueueStorage();
  if (ownerUserId !== null && storage && (!localRecord || isPendingLocalRecord(localRecord))) {
    try {
      const queued = (await storage.list(ownerUserId)).find(
        (record) => record.conversationId === conversationId
      );
      if (ownerUserId !== currentUserId())
        throw new NotAuthenticatedError('登录账号已变更，请重新操作。');
      if (queued) {
        const payload =
          pendingFullConversationPayloads.get(conversationRuntimeKey(conversationId)) ??
          (localRecord ? recoverQueuedPayload(localRecord, queued) : queued.payload);
        return hydrateConversationDetail({
          id: local?.id ?? 0,
          conversationId,
          title: payload.title,
          messagesJson: payload.messagesJson,
          projectId: payload.projectId,
          revision: payload.baseRevision ?? local?.revision,
          updateTime: local?.updateTime ?? new Date(queued.updatedAt).toISOString(),
        });
      }
    } catch (error) {
      if (error instanceof NotAuthenticatedError) throw error;
      console.warn('[webAiConversationService] Failed to read queued recovery:', error);
    }
  }
  if (localRecord && isPendingLocalRecord(localRecord)) {
    return hydrateConversationDetail(local!);
  }

  if (isLoggedIn()) {
    try {
      const remote = await apiGet<AiConversationDetail>(`/api/ai/conversations/${conversationId}`);
      saveLocalConversation(
        remote.conversationId,
        {
          title: remote.title,
          messagesJson: remote.messagesJson,
          projectId: remote.projectId ?? null,
        },
        true,
        normalizeCloudRevision(remote.revision),
        remote.updateTime
      );
      return hydrateConversationDetail(remote);
    } catch (error) {
      console.warn('[webAiConversationService] Falling back to local conversation detail:', error);
    }
  }

  if (local) return hydrateConversationDetail(local);
  throw new Error('对话不存在');
}

async function hydrateConversationDetail(
  conversation: AiConversationDetail
): Promise<AiConversationDetail> {
  try {
    const parsed = JSON.parse(conversation.messagesJson) as unknown;
    if (!Array.isArray(parsed)) return conversation;
    const localMessages = await hydrateConversationImages(parsed as Message[]);
    const messages = await hydrateGeneratedImagesFromOss(localMessages);
    const remoteAttachments = await hydratePromptAttachmentsFromOss(messages);
    if (Object.keys(remoteAttachments).length > 0) {
      saveLocalAiConversationAttachments(conversation.conversationId, remoteAttachments);
    }
    return {
      ...conversation,
      messagesJson: JSON.stringify(messages),
    };
  } catch (error) {
    console.warn('[webAiConversationService] Failed to restore local conversation images:', error);
    return conversation;
  }
}

export async function saveAiConversation(
  conversationId: string,
  payload: SaveAiConversationPayload
): Promise<void> {
  const existing = findLocalConversationRecord(conversationId);
  const queuedPayload: SaveAiConversationPayload = {
    ...payload,
    baseRevision:
      existing?.cloudSynced === undefined
        ? null
        : (payload.baseRevision ?? existing?.cloudRevision ?? null),
  };
  const localSaved = saveLocalConversation(conversationId, queuedPayload);
  const storage = getAiConversationQueueStorage();
  if (storage) {
    try {
      await storage.putLatest(
        {
          conversationId,
          ownerUserId: currentUserId(),
          payload: queuedPayload,
          fingerprint: payloadFingerprint(queuedPayload),
          updatedAt: Date.now(),
        },
        true
      );
      if (isLoggedIn()) await flushPendingAiConversations();
      return;
    } catch (error) {
      disableAiConversationQueueStorage();
      console.warn(
        '[webAiConversationService] IndexedDB queue unavailable; using local fallback:',
        error
      );
    }
  }
  if (!localSaved) {
    if (!isLoggedIn()) throw new Error('浏览器本地空间不足，聊天记录无法保存');
    const saved = await saveAiConversationWithSync(
      conversationId,
      uploadPayloadWithoutRecoveryMessages(queuedPayload)
    );
    acknowledgeLocalConversationUpload(
      conversationId,
      payloadFingerprint(queuedPayload),
      normalizeCloudRevision(saved?.revision),
      currentUserId(),
      { payload: queuedPayload, updatedAt: Date.now(), replaceOlderCache: true }
    );
    pendingFullConversationPayloads.delete(conversationRuntimeKey(conversationId));
    return;
  }
  if (isLoggedIn()) await flushPendingAiConversations();
}

export async function deleteAiConversation(conversationId: string): Promise<void> {
  const localRecord = findLocalConversationRecord(conversationId);
  if (isLoggedIn()) {
    await apiDelete<{ revision: number }>(`/api/ai/conversations/${conversationId}`, {
      baseRevision: localRecord?.cloudRevision,
      projectId: localRecord?.projectId,
    });
  }

  clearConversationModel(conversationId);
  hydratedAttachmentCache.delete(attachmentCacheKey(conversationId));
  deleteLocalConversation(conversationId);
  await discardQueuedConversation(conversationId);
  await deleteConversationImages(conversationId, currentConversationImageOwnerKey());
}

/** Conservative cleanup guard, including drafts not yet uploaded. */
export function hasLocalProjectConversations(fileId: string): boolean {
  return readLocalRecords().some(
    (record) =>
      isVisibleLocalRecord(record) &&
      isProjectConversationRecord(record, { projectId: -1, projectFileId: fileId }) &&
      countMessages(record.messagesJson) > 0
  );
}
