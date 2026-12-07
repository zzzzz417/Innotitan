import type { AttachmentRecord } from '../types/aiChat';
import { apiGet, apiPost, apiRequest } from './apiClient';

export type UserAssetKind = 'avatar' | 'conversation' | 'upload' | 'prompt' | 'feedback';

export interface UserAssetResponse {
  id: string;
  kind: UserAssetKind;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  url: string;
}

export interface UserAssetDataResponse {
  asset: Omit<UserAssetResponse, 'url'>;
  dataBase64: string;
  url: string;
}

export async function uploadUserImage(
  input: {
    kind: UserAssetKind;
    mimeType: string;
    dataBase64: string;
    filename: string;
    conversationId?: string;
    attachmentId?: string;
    width?: number;
    height?: number;
  },
  signal?: AbortSignal
): Promise<UserAssetResponse> {
  if (signal)
    return apiRequest<UserAssetResponse>('/api/user-assets/images', {
      method: 'POST',
      body: input,
      signal,
    });
  return apiPost<UserAssetResponse>('/api/user-assets/images', input);
}

export function getUserImageData(assetId: string): Promise<UserAssetDataResponse> {
  return apiGet<UserAssetDataResponse>(`/api/user-assets/${encodeURIComponent(assetId)}/data`);
}

export async function normalizeAvatar(file: File): Promise<{
  dataBase64: string;
  mimeType: 'image/webp';
  width: number;
  height: number;
}> {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件');
  if (file.size > 8 * 1024 * 1024) throw new Error('头像原图不能超过 8 MB');

  const bitmap = await createImageBitmap(file);
  try {
    const edge = Math.min(bitmap.width, bitmap.height);
    const sourceX = Math.max(0, (bitmap.width - edge) / 2);
    const sourceY = Math.max(0, (bitmap.height - edge) / 2);
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法处理头像图片');
    context.drawImage(bitmap, sourceX, sourceY, edge, edge, 0, 0, 512, 512);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error('无法转换头像图片'))),
        'image/webp',
        0.86
      );
    });
    const buffer = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < buffer.length; offset += 0x8000) {
      binary += String.fromCharCode(...buffer.subarray(offset, offset + 0x8000));
    }
    return { dataBase64: btoa(binary), mimeType: 'image/webp', width: 512, height: 512 };
  } finally {
    bitmap.close();
  }
}

export async function uploadConversationAttachment(
  conversationId: string,
  attachment: AttachmentRecord,
  kind: Extract<UserAssetKind, 'prompt' | 'conversation' | 'upload'> = 'prompt'
): Promise<AttachmentRecord> {
  if (attachment.assetId || !attachment.normalizedData || !attachment.normalizedMimeType) {
    return attachment;
  }
  const asset = await uploadUserImage({
    kind,
    mimeType: attachment.normalizedMimeType,
    dataBase64: attachment.normalizedData,
    filename: attachment.filename,
    conversationId,
    attachmentId: attachment.id,
    width: attachment.width,
    height: attachment.height,
  });
  return { ...attachment, assetId: asset.id, assetUrl: asset.url };
}
