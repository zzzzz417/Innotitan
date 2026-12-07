import type { AttachmentRecord, AttachmentStore, Message } from '@ui/types/aiChat';
import {
  getUserImageData,
  uploadUserImage,
  uploadConversationAttachment,
} from '@ui/services/userAssetService';

const uploadedAttachmentCache = new Map<string, AttachmentRecord>();
const uploadedGeneratedImageCache = new Map<string, string>();
const OSS_IMAGE_ASSET_ID_KEY = 'oss_image_asset_id';

type ImageResultRecord = Record<string, unknown> & { image_data_url?: unknown };

function parseImageResult(result: unknown): {
  record: ImageResultRecord;
  serialize: (record: ImageResultRecord) => unknown;
} | null {
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    return { record: result as ImageResultRecord, serialize: (record) => record };
  }
  if (typeof result !== 'string') return null;
  if (result.startsWith('data:image/')) {
    return { record: { image_data_url: result }, serialize: (record) => record };
  }
  try {
    const parsed = JSON.parse(result) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return { record: parsed as ImageResultRecord, serialize: (record) => JSON.stringify(record) };
  } catch {
    return null;
  }
}

function parseImageDataUrl(value: unknown): { mimeType: string; dataBase64: string } | null {
  if (typeof value !== 'string') return null;
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-z0-9+/=_-]+)$/i.exec(value);
  return match ? { mimeType: match[1].toLowerCase(), dataBase64: match[2] } : null;
}

function cacheKey(ownerKey: string, conversationId: string, attachmentId: string): string {
  return `${ownerKey}:${conversationId}:${attachmentId}`;
}

export async function syncPromptAttachmentsToOss(
  ownerKey: string,
  conversationId: string,
  messagesJson: string,
  attachments: AttachmentStore
): Promise<{ messagesJson: string; attachments: AttachmentStore }> {
  const syncedEntries = await Promise.all(
    Object.entries(attachments).map(async ([id, attachment]) => {
      const key = cacheKey(ownerKey, conversationId, id);
      const cached = uploadedAttachmentCache.get(key);
      if (cached) return [id, cached] as const;
      try {
        const synced = await uploadConversationAttachment(conversationId, attachment);
        if (synced.assetId) uploadedAttachmentCache.set(key, synced);
        return [id, synced] as const;
      } catch (error) {
        console.warn('[conversationAssetSync] Failed to upload prompt image:', error);
        return [id, attachment] as const;
      }
    })
  );
  const syncedAttachments = Object.fromEntries(syncedEntries);

  let messages: Message[];
  try {
    messages = JSON.parse(messagesJson) as Message[];
  } catch {
    return { messagesJson, attachments: syncedAttachments };
  }
  const enriched = messages.map((message) => {
    if (message.type !== 'user') return message;
    return {
      ...message,
      parts: message.parts.map((part) => {
        if (part.type !== 'image') return part;
        const assetId = syncedAttachments[part.attachmentId]?.assetId;
        return assetId ? { ...part, assetId } : part;
      }),
    };
  });
  return { messagesJson: JSON.stringify(enriched), attachments: syncedAttachments };
}

export async function hydratePromptAttachmentsFromOss(
  messages: Message[]
): Promise<AttachmentStore> {
  const imageParts = messages.flatMap((message) =>
    message.type === 'user' && Array.isArray(message.parts)
      ? message.parts.filter((part) => part.type === 'image')
      : []
  );
  const entries = await Promise.all(
    imageParts.map(async (part): Promise<readonly [string, AttachmentRecord] | null> => {
      if (!part.assetId) return null;
      try {
        const result = await getUserImageData(part.assetId);
        const mimeType = result.asset.mimeType;
        return [
          part.attachmentId,
          {
            id: part.attachmentId,
            filename: part.filename,
            sourceMimeType: mimeType,
            normalizedMimeType: mimeType,
            sizeBytes: result.asset.sizeBytes,
            width: part.width,
            height: part.height,
            previewUrl: `data:${mimeType};base64,${result.dataBase64}`,
            normalizedData: result.dataBase64,
            status: 'ready',
            dedupeKey: `oss:${part.assetId}`,
            assetId: part.assetId,
            assetUrl: result.url,
          },
        ] as const;
      } catch (error) {
        console.warn('[conversationAssetSync] Failed to restore prompt image:', error);
        return null;
      }
    })
  );
  return Object.fromEntries(
    entries.filter((entry): entry is readonly [string, AttachmentRecord] => Boolean(entry))
  );
}

export async function syncGeneratedImagesToOss(
  ownerKey: string,
  conversationId: string,
  messages: Message[]
): Promise<Message[]> {
  return Promise.all(
    messages.map(async (message) => {
      if (message.type !== 'tool-call') return message;
      const parsed = parseImageResult(message.result);
      const image = parseImageDataUrl(parsed?.record.image_data_url);
      if (!parsed || !image) return message;
      const key = cacheKey(ownerKey, conversationId, `tool:${message.toolCallId}`);
      const existingAssetId = parsed.record[OSS_IMAGE_ASSET_ID_KEY];
      let assetId =
        typeof existingAssetId === 'string'
          ? existingAssetId
          : uploadedGeneratedImageCache.get(key);
      if (!assetId) {
        try {
          const asset = await uploadUserImage({
            kind: 'conversation',
            mimeType: image.mimeType,
            dataBase64: image.dataBase64,
            filename: `${message.toolCallId}.${image.mimeType.split('/')[1]}`,
            conversationId,
            attachmentId: message.toolCallId,
          });
          assetId = asset.id;
          uploadedGeneratedImageCache.set(key, assetId);
        } catch (error) {
          console.warn('[conversationAssetSync] Failed to upload generated image:', error);
          return message;
        }
      }
      const nextResult = {
        ...parsed.record,
        [OSS_IMAGE_ASSET_ID_KEY]: assetId,
        image_mime_type: image.mimeType,
      };
      delete nextResult.image_data_url;
      return { ...message, result: parsed.serialize(nextResult) };
    })
  );
}

export async function hydrateGeneratedImagesFromOss(messages: Message[]): Promise<Message[]> {
  return Promise.all(
    messages.map(async (message) => {
      if (message.type !== 'tool-call') return message;
      const parsed = parseImageResult(message.result);
      if (!parsed || typeof parsed.record.image_data_url === 'string') return message;
      const assetId = parsed.record[OSS_IMAGE_ASSET_ID_KEY];
      if (typeof assetId !== 'string') return message;
      try {
        const result = await getUserImageData(assetId);
        return {
          ...message,
          result: parsed.serialize({
            ...parsed.record,
            image_data_url: `data:${result.asset.mimeType};base64,${result.dataBase64}`,
          }),
        };
      } catch (error) {
        console.warn('[conversationAssetSync] Failed to restore generated image:', error);
        return message;
      }
    })
  );
}

export function clearConversationAssetCache(conversationId: string): void {
  for (const key of uploadedAttachmentCache.keys()) {
    if (key.includes(`:${conversationId}:`)) uploadedAttachmentCache.delete(key);
  }
  for (const key of uploadedGeneratedImageCache.keys()) {
    if (key.includes(`:${conversationId}:`)) uploadedGeneratedImageCache.delete(key);
  }
}
