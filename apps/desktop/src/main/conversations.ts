// 对话记录：`<数据目录>/conversations/<编码后的对话 ID>.json`，一段对话一个文件。
// Web 端存在浏览器里并同步到云端；桌面端只存本地。

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConversationRecord } from '../shared/bridge.js';

const SUFFIX = '.json';
/** 单个对话文件的上限（截图内联在消息里）。 */
const MAX_BYTES = 128 * 1024 * 1024;

function fileName(conversationId: unknown): string {
  if (typeof conversationId !== 'string' || !conversationId || conversationId.length > 512) {
    throw new Error('对话 ID 无效');
  }
  // encodeURIComponent 不编码 `.`，开头的点会变成隐藏文件或 `..`，单独换掉。
  return encodeURIComponent(conversationId).replace(/\./g, '%2E') + SUFFIX;
}

function isRecord(value: unknown): value is ConversationRecord {
  const record = value as Partial<ConversationRecord> | null;
  return (
    !!record &&
    record.version === 1 &&
    typeof record.conversationId === 'string' &&
    typeof record.title === 'string' &&
    typeof record.messagesJson === 'string' &&
    typeof record.updateTime === 'string'
  );
}

export async function loadConversations(dir: string): Promise<ConversationRecord[]> {
  await mkdir(dir, { recursive: true });
  const records: ConversationRecord[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(SUFFIX) || entry.name.startsWith('.')) continue;
    try {
      const value = JSON.parse(await readFile(join(dir, entry.name), 'utf8')) as unknown;
      if (isRecord(value) && fileName(value.conversationId) === entry.name) records.push(value);
    } catch (error) {
      console.warn(`[conversations] 跳过读不了的 ${entry.name}:`, error);
    }
  }
  return records;
}

export async function saveConversation(dir: string, record: unknown): Promise<void> {
  if (!isRecord(record)) throw new Error('对话记录无效');
  const content = JSON.stringify(record);
  if (Buffer.byteLength(content) > MAX_BYTES) throw new Error('对话太大，存不下');
  await mkdir(dir, { recursive: true });
  const full = join(dir, fileName(record.conversationId));
  const temp = `${full}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, content);
  try {
    await rename(temp, full);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export async function removeConversation(dir: string, conversationId: unknown): Promise<void> {
  await rm(join(dir, fileName(conversationId)), { force: true });
}
