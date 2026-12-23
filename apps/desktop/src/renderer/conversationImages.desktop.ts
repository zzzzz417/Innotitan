// 工具结果里的截图（正交视图、预览截图、剖面）单独存成文件，对话记录里只留 `image_asset_id`：
// 共享的 serializeConversationMessages 会把消息里的 data: URL 换成“[本地图片未上传]”，
// 不先拿出来，重新打开对话截图就没了。同 Web 端 conversationImageStore.web（存在 IndexedDB），
// 桌面端存在 `<数据目录>/conversations/<对话 ID>.images/`，删对话时一起删。

import type { Message, ToolCallMessage } from '@ui/types/aiChat';
import { desktopBridge } from './desktop/kernel';

export const IMAGE_ASSET_ID_KEY = 'image_asset_id';
export const IMAGE_MIME_TYPE_KEY = 'image_mime_type';

type ImageResultRecord = Record<string, unknown> & {
  image_data_url?: unknown;
  image_asset_id?: unknown;
};

/** 已经存过的截图（对话 ID + 图片 ID）：工具结果出来后不会再变，不用每次保存都重写。 */
const saved = new Set<string>();
const pending = new Map<string, Promise<void>>();

function parseImageResult(
  result: unknown
): { record: ImageResultRecord; serialize: (value: ImageResultRecord) => unknown } | null {
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    return { record: result as ImageResultRecord, serialize: (value) => value };
  }
  if (typeof result !== 'string') return null;
  if (result.startsWith('data:image/')) return { record: { image_data_url: result }, serialize: (value) => value };
  if (!result.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(result) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return { record: parsed as ImageResultRecord, serialize: (value) => JSON.stringify(value) };
  } catch {
    return null;
  }
}

function decodeDataUrl(dataUrl: string): { mimeType: string; bytes: Uint8Array } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=_-]+)$/i.exec(dataUrl);
  if (!match) return null;
  try {
    const binary = atob(match[2]!.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return { mimeType: match[1]!.toLowerCase(), bytes };
  } catch {
    return null;
  }
}

function encodeDataUrl(mimeType: string, bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('读不了截图'));
    reader.readAsDataURL(new Blob([bytes as BlobPart], { type: mimeType }));
  });
}

/** 流式回答时每次更新都会走到这里：存过的截图不再解码。 */
function saveImage(conversationId: string, imageId: string, dataUrl: string): boolean {
  const key = `${conversationId}\n${imageId}`;
  if (saved.has(key) || pending.has(key)) return true;
  const image = decodeDataUrl(dataUrl);
  if (!image) return false;
  const { mimeType, bytes } = image;
  const write = desktopBridge()
    .conversations.saveImage(conversationId, imageId, { mimeType, bytes })
    .then(() => {
      saved.add(key);
    })
    .catch((error) => {
      console.error(`[conversations] 保存对话 ${conversationId} 的截图失败：`, error);
    })
    .finally(() => {
      pending.delete(key);
    });
  pending.set(key, write);
  return true;
}

/** 把截图换成 `image_asset_id`，截图在后台写盘；返回的消息拿去序列化保存。 */
export function externalizeConversationImages(conversationId: string, messages: Message[]): Message[] {
  return messages.map((message) => {
    if (message.type !== 'tool-call') return message;
    const parsed = parseImageResult(message.result);
    if (!parsed || typeof parsed.record.image_data_url !== 'string') return message;
    const mimeType = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(parsed.record.image_data_url)?.[1]?.toLowerCase();
    if (!mimeType) return message;
    const imageId =
      typeof parsed.record.image_asset_id === 'string' ? parsed.record.image_asset_id : message.toolCallId;
    if (!saveImage(conversationId, imageId, parsed.record.image_data_url)) return message;
    const next: ImageResultRecord = {
      ...parsed.record,
      [IMAGE_ASSET_ID_KEY]: imageId,
      [IMAGE_MIME_TYPE_KEY]: mimeType,
    };
    delete next.image_data_url;
    return { ...message, result: parsed.serialize(next) } satisfies ToolCallMessage;
  });
}

/** 载入对话时把截图读回消息里。读不到的保持原样（界面显示没有图）。 */
export async function hydrateConversationImages(conversationId: string, messages: Message[]): Promise<Message[]> {
  return Promise.all(
    messages.map(async (message) => {
      if (message.type !== 'tool-call') return message;
      const parsed = parseImageResult(message.result);
      const imageId = parsed?.record.image_asset_id;
      if (!parsed || typeof imageId !== 'string') return message;
      if (typeof parsed.record.image_data_url === 'string' && parsed.record.image_data_url.startsWith('data:image/')) {
        return message;
      }
      try {
        const image = await desktopBridge().conversations.loadImage(conversationId, imageId);
        if (!image) return message;
        saved.add(`${conversationId}\n${imageId}`);
        return {
          ...message,
          result: parsed.serialize({
            ...parsed.record,
            image_data_url: await encodeDataUrl(image.mimeType, image.bytes),
            [IMAGE_MIME_TYPE_KEY]: image.mimeType,
          }),
        } satisfies ToolCallMessage;
      } catch (error) {
        console.warn(`[conversations] 读对话 ${conversationId} 的截图失败：`, error);
        return message;
      }
    })
  );
}

/** 等后台的截图写完。 */
export async function flushConversationImages(): Promise<void> {
  await Promise.all(pending.values());
}

/** 对话删掉后，它的截图文件也删了：下次同 ID 的截图要重新写。 */
export function forgetConversationImages(conversationId: string): void {
  for (const key of saved) if (key.startsWith(`${conversationId}\n`)) saved.delete(key);
}
