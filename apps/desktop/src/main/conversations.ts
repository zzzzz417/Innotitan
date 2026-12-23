// 对话记录：`<数据目录>/conversations/<编码后的对话 ID>.json`，一段对话一个文件；
// 工具结果里的截图放在旁边的 `<编码后的对话 ID>.images/<编码后的图片 ID>.<扩展名>`。
// Web 端存在浏览器里并同步到云端；桌面端只存本地。

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConversationImage, ConversationRecord } from '../shared/bridge.js';

const SUFFIX = '.json';
/** 单个对话文件的上限。 */
const MAX_BYTES = 128 * 1024 * 1024;

const IMAGES_SUFFIX = '.images';
/** 单张截图的上限。 */
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

function encodeId(id: unknown, what: string): string {
  if (typeof id !== 'string' || !id || id.length > 512) throw new Error(`${what} ID 无效`);
  // encodeURIComponent 不编码 `.`，开头的点会变成隐藏文件或 `..`，单独换掉。
  return encodeURIComponent(id).replace(/\./g, '%2E');
}

function fileName(conversationId: unknown): string {
  return encodeId(conversationId, '对话') + SUFFIX;
}

function imagesDir(dir: string, conversationId: unknown): string {
  return join(dir, encodeId(conversationId, '对话') + IMAGES_SUFFIX);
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
  await writeAtomic(join(dir, fileName(record.conversationId)), content);
}

export async function removeConversation(dir: string, conversationId: unknown): Promise<void> {
  await rm(join(dir, fileName(conversationId)), { force: true });
  await rm(imagesDir(dir, conversationId), { recursive: true, force: true });
}

async function writeAtomic(full: string, content: string | Uint8Array): Promise<void> {
  const temp = `${full}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, content);
  try {
    await rename(temp, full);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export async function saveConversationImage(
  dir: string,
  conversationId: unknown,
  imageId: unknown,
  image: unknown
): Promise<void> {
  const { mimeType, bytes } = (image ?? {}) as Partial<ConversationImage>;
  const extension = typeof mimeType === 'string' ? IMAGE_TYPES[mimeType] : undefined;
  if (!extension || !(bytes instanceof Uint8Array)) throw new Error('图片无效');
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('图片太大，存不下');
  const folder = imagesDir(dir, conversationId);
  const name = encodeId(imageId, '图片');
  await mkdir(folder, { recursive: true });
  // 换了格式时旧文件留着也读不到（按扩展名顺序找），先删掉。
  await Promise.all(
    Object.values(IMAGE_TYPES)
      .filter((other) => other !== extension)
      .map((other) => rm(join(folder, `${name}.${other}`), { force: true }))
  );
  await writeAtomic(join(folder, `${name}.${extension}`), bytes);
}

export async function loadConversationImage(
  dir: string,
  conversationId: unknown,
  imageId: unknown
): Promise<ConversationImage | null> {
  const folder = imagesDir(dir, conversationId);
  const name = encodeId(imageId, '图片');
  for (const [mimeType, extension] of Object.entries(IMAGE_TYPES)) {
    try {
      return { mimeType, bytes: new Uint8Array(await readFile(join(folder, `${name}.${extension}`))) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return null;
}
