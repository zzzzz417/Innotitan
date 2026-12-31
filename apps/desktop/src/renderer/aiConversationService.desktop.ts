// 桌面端的对话记录：替换 Web 端的 aiConversationService（浏览器存储 + 云同步）。
// 每段对话一个文件，在 `<数据目录>/conversations`；启动时全部读进内存，之后的读取都是同步的，
// 写入在后台按对话排队。没有云端：同步、云端列表这些接口保留给 Web 端代码调用，什么也不做。
//
// 对话和内核会话一一对应：第一次发消息时开内核会话（`threadId` 记在对话里），
// 删对话时一起删内核会话。

import type {
  AiConversationDetail,
  AiConversationListItem,
  SaveAiConversationPayload,
} from '@ui/types/aiConversation';
import type { AttachmentStore } from '@ui/types/aiChat';
import { clearConversationModel } from '@ui/stores/conversationModelStore';
import { conversationLastMessageTime } from '@ui/utils/conversationPresentation';
import type { ConversationRecord } from '../shared/bridge';
import { conversationProject } from '../shared/projectKey';
import { getProjectConversationIdPrefix } from './projectConversationScope.web';
import { getWebFileConversationId } from './webConversationScope';
import { call, desktopBridge, KernelError, onNotification } from './desktop/kernel';
import { nameProjectOnce } from './desktop/projectNames';
import {
  flushConversationImages,
  forgetConversationImages,
  hydrateConversationImages,
} from './conversationImages.desktop';
import type { Message } from '@ui/types/aiChat';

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

/** 对话保存频率：流式回答时 Web 端每 500ms 存一次，整段对话（带截图）重写不必那么勤。 */
const WRITE_DELAY_MS = 1000;

const records = new Map<string, ConversationRecord>();
const writes = new Map<string, { timer: ReturnType<typeof setTimeout> | null; running: Promise<void> | null }>();
let loaded = false;
let stopTitles: (() => void) | null = null;
let lastWriteError: string | null = null;

/** 启动时读一次；界面渲染前调用。 */
export async function loadConversationRecords(): Promise<void> {
  records.clear();
  for (const record of await desktopBridge().conversations.load()) {
    records.set(record.conversationId, record);
  }
  loaded = true;
  stopTitles?.();
  stopTitles = onNotification('thread/titleChanged', ({ threadId, title, projectName }) => {
    const record = [...records.values()].find((item) => item.threadId === threadId);
    if (!record) return;
    records.set(record.conversationId, { ...record, title, kernelTitle: title });
    scheduleWrite(record.conversationId);
    notifyChanged();
    const projectId = conversationProject(record);
    if (projectId) nameProjectOnce(projectId, projectName ?? title);
  });
}

function requireLoaded(): void {
  if (!loaded) throw new Error('对话记录还没加载');
}

function notifyChanged(): void {
  window.dispatchEvent(new Event(AI_CONVERSATIONS_CHANGED_EVENT));
}

function scheduleWrite(conversationId: string, delay = WRITE_DELAY_MS): void {
  const state = writes.get(conversationId) ?? { timer: null, running: null };
  writes.set(conversationId, state);
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    state.timer = null;
    void writeNow(conversationId);
  }, delay);
}

async function writeNow(conversationId: string): Promise<void> {
  const state = writes.get(conversationId) ?? { timer: null, running: null };
  writes.set(conversationId, state);
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  // 同一段对话的写入一个接一个，后写的总是最新内容。
  const previous = state.running ?? Promise.resolve();
  const next = previous.then(async () => {
    const record = records.get(conversationId);
    try {
      if (record) await desktopBridge().conversations.save(record);
      else await desktopBridge().conversations.remove(conversationId);
      lastWriteError = null;
    } catch (error) {
      lastWriteError = error instanceof Error ? error.message : String(error);
      console.error(`[conversations] 保存对话 ${conversationId} 失败：`, error);
    }
  });
  state.running = next;
  await next;
  if (state.running === next) state.running = null;
}

/** 等所有待写的对话落盘。 */
export async function flushPendingAiConversations(_options: { force?: boolean } = {}): Promise<void> {
  await Promise.all([...writes.keys()].map((id) => writeNow(id)));
  await flushConversationImages();
}

export function conversationWriteError(): string | null {
  return lastWriteError;
}

/** 对话 ID 里带着项目文件 ID（见 projectConversationScope.web）；老的按文件 ID 生成的也认。 */
function fileIdFromConversationId(conversationId: string): string | null {
  const match = /^web-project-conv:([^:]+):/.exec(conversationId);
  if (match) {
    try {
      return decodeURIComponent(match[1]!);
    } catch {
      return null;
    }
  }
  return null;
}

function belongsToFile(record: ConversationRecord, fileId: string): boolean {
  if (record.projectFileId) return record.projectFileId === fileId;
  const prefix = getProjectConversationIdPrefix(fileId);
  return (
    (prefix !== null && record.conversationId.startsWith(prefix)) ||
    record.conversationId === getWebFileConversationId(fileId)
  );
}

function countMessages(messagesJson: string): number {
  try {
    const parsed = JSON.parse(messagesJson) as unknown;
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function toDetail(record: ConversationRecord): AiConversationDetail {
  return {
    id: 0,
    conversationId: record.conversationId,
    title: record.title,
    messagesJson: record.messagesJson,
    updateTime: record.updateTime,
    projectId: null,
  };
}

function toListItem(record: ConversationRecord): AiConversationListItem {
  return {
    id: 0,
    conversationId: record.conversationId,
    title: record.title,
    messageCount: countMessages(record.messagesJson),
    lastMessageTime: conversationLastMessageTime(record.messagesJson),
    updateTime: record.updateTime,
    projectId: null,
  };
}

function visibleRecords(filter?: { projectFileId: string }): ConversationRecord[] {
  requireLoaded();
  return [...records.values()]
    .filter((record) => countMessages(record.messagesJson) > 0)
    .filter((record) => !filter || belongsToFile(record, filter.projectFileId))
    .sort((a, b) => Date.parse(b.updateTime) - Date.parse(a.updateTime));
}

export async function listAiConversations(
  page = 1,
  size = 20,
  filter?: ProjectConversationFilter
): Promise<AiConversationListItem[]> {
  const start = Math.max(0, (page - 1) * size);
  return visibleRecords(filter).slice(start, start + size).map(toListItem);
}

/** 载入对话：截图从文件读回消息里（见 conversationImages.desktop）。 */
/** 以前版本的对话绑着后端的档位，现在没有了：去掉绑定，接着聊时用新对话的模型。 */
const RETIRED_TIER = /^tier-(low|medium|high|ultra|direct)$/;

function dropRetiredTiers(messages: Message[]): Message[] {
  return messages.map((message) => {
    if (message.type !== 'user' || !message.routing || !RETIRED_TIER.test(message.routing.tier)) return message;
    const { routing: _routing, ...rest } = message;
    return rest;
  });
}

export async function getAiConversation(conversationId: string): Promise<AiConversationDetail> {
  requireLoaded();
  const record = records.get(conversationId);
  if (!record) throw new Error('对话不存在');
  const detail = toDetail(record);
  let messages: unknown;
  try {
    messages = JSON.parse(record.messagesJson);
  } catch {
    return detail;
  }
  if (!Array.isArray(messages)) return detail;
  const hydrated = await hydrateConversationImages(conversationId, dropRetiredTiers(messages as Message[]));
  return { ...detail, messagesJson: JSON.stringify(hydrated) };
}

export function getLocalAiConversation(conversationId: string): AiConversationDetail | null {
  requireLoaded();
  const record = records.get(conversationId);
  return record && countMessages(record.messagesJson) > 0 ? toDetail(record) : null;
}

function upsert(
  conversationId: string,
  update: Partial<Omit<ConversationRecord, 'version' | 'conversationId'>>
): ConversationRecord {
  requireLoaded();
  const now = new Date().toISOString();
  const existing = records.get(conversationId);
  const record: ConversationRecord = {
    version: 1,
    conversationId,
    title: existing?.title ?? '',
    messagesJson: existing?.messagesJson ?? '[]',
    attachmentsJson: existing?.attachmentsJson,
    projectFileId: existing?.projectFileId ?? fileIdFromConversationId(conversationId),
    threadId: existing?.threadId,
    kernelTitle: existing?.kernelTitle,
    createTime: existing?.createTime ?? now,
    updateTime: now,
    ...update,
  };
  records.set(conversationId, record);
  return record;
}

/** 同步更新内存，后台写盘（页面关闭前的保存也能马上生效）。 */
export function saveLocalAiConversation(
  conversationId: string,
  payload: SaveAiConversationPayload
): boolean {
  const existing = records.get(conversationId);
  const title = existing?.kernelTitle ?? payload.title;
  if (existing && existing.messagesJson === payload.messagesJson && existing.title === title) {
    return true;
  }
  upsert(conversationId, { title, messagesJson: payload.messagesJson });
  scheduleWrite(conversationId);
  notifyChanged();
  return true;
}

export async function saveAiConversation(
  conversationId: string,
  payload: SaveAiConversationPayload
): Promise<void> {
  saveLocalAiConversation(conversationId, payload);
  await writeNow(conversationId);
}

export function getLocalAiConversationAttachments(conversationId: string): AttachmentStore {
  const json = records.get(conversationId)?.attachmentsJson;
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as AttachmentStore) : {};
  } catch {
    return {};
  }
}

export function saveLocalAiConversationAttachments(
  conversationId: string,
  attachments: AttachmentStore
): void {
  const stored = Object.fromEntries(
    Object.entries(attachments).map(([id, attachment]) => {
      // 预览地址是这次运行的 blob: URL，存了也没用。
      const { previewUrl: _previewUrl, ...rest } = attachment;
      return [id, rest];
    })
  );
  const json = Object.keys(stored).length ? JSON.stringify(stored) : undefined;
  const existing = records.get(conversationId);
  if (!existing && !json) return;
  if (existing?.attachmentsJson === json) return;
  upsert(conversationId, { attachmentsJson: json });
  scheduleWrite(conversationId);
}

export function getConversationThreadId(conversationId: string): string | null {
  requireLoaded();
  return records.get(conversationId)?.threadId ?? null;
}

/** 记下对话对应的内核会话，马上落盘：内核会话已经建好了。 */
export async function setConversationThread(
  conversationId: string,
  threadId: string | null,
  projectFileId: string | null
): Promise<void> {
  const existing = records.get(conversationId);
  upsert(conversationId, {
    threadId: threadId ?? undefined,
    projectFileId: existing?.projectFileId ?? projectFileId ?? fileIdFromConversationId(conversationId),
    updateTime: existing?.updateTime ?? new Date().toISOString(),
  });
  await writeNow(conversationId);
}

async function deleteThread(threadId: string | undefined): Promise<void> {
  if (!threadId) return;
  try {
    await call('thread/delete', { threadId });
  } catch (error) {
    // 会话正在跑或内核没起来：对话照删，内核里的会话留着（不会再被引用）。
    if (!(error instanceof KernelError)) throw error;
    console.warn('[conversations] 删除内核会话失败：', error.message);
  }
}

export async function deleteAiConversation(conversationId: string): Promise<void> {
  const record = records.get(conversationId);
  await deleteThread(record?.threadId);
  records.delete(conversationId);
  clearConversationModel(conversationId);
  await writeNow(conversationId);
  forgetConversationImages(conversationId);
  notifyChanged();
}

export function deleteLocalAiConversation(conversationId: string): void {
  void deleteAiConversation(conversationId);
}

/** 删项目时删它的所有对话；返回删掉的对话 ID。 */
export function deleteLocalProjectAiConversations(fileId: string): string[] {
  requireLoaded();
  const ids = [...records.values()].filter((record) => belongsToFile(record, fileId)).map((r) => r.conversationId);
  for (const id of ids) void deleteAiConversation(id);
  return ids;
}

export function hasLocalProjectConversations(fileId: string): boolean {
  return visibleRecords({ projectFileId: fileId }).length > 0;
}

// ---------------------------------------------------------------------------
// 云同步：桌面端没有，保留接口
// ---------------------------------------------------------------------------

export function isLocalAiConversationPending(_conversationId: string): boolean {
  return false;
}

export function getAiConversationSyncState(): AiConversationSyncState {
  return { status: 'idle', pendingCount: 0, retryAt: null, error: null };
}

export async function syncAiConversationsWithCloud(): Promise<void> {}

export async function listCloudAiConversations(): Promise<AiConversationListItem[]> {
  return [];
}

export function migrateLegacyLocalConversation(): { conversation: AiConversationDetail | null } {
  return { conversation: null };
}

export function bindLocalProjectAiConversations(_fileId: string, _projectId: number): number {
  return 0;
}

export function bindLocalWorkspaceAiConversations(_fileIds: Record<string, string>): number {
  return 0;
}
