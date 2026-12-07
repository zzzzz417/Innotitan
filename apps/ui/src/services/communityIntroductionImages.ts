import { uploadUserImage } from './userAssetService';

export interface CommunityIntroductionImage {
  filename: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataUrl: string;
}

export async function readCommunityIntroductionImages(
  files: File[],
  existingCount: number
): Promise<CommunityIntroductionImage[]> {
  if (existingCount + files.length > 5) throw new Error('最多上传 5 张介绍图片，请减少选择数量。');
  for (const file of files) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
      throw new Error('介绍图片仅支持 PNG、JPEG 或 WebP。');
    if (!file.size || file.size > 2 * 1024 * 1024) throw new Error('每张介绍图片不能超过 2 MiB。');
  }
  return Promise.all(
    files.map(async (file) => ({
      filename: file.name,
      mimeType: file.type as CommunityIntroductionImage['mimeType'],
      dataUrl: await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('图片读取失败，请重新选择。'));
        reader.readAsDataURL(file);
      }),
    }))
  );
}

/** Same owner upload namespace, deadline and retry reuse as generated publication views. */
export async function uploadCommunityIntroductionImages(
  images: CommunityIntroductionImage[],
  uploaded: Map<CommunityIntroductionImage, string>,
  assertOwner: () => void,
  signal: AbortSignal
): Promise<string[]> {
  const ids: string[] = [];
  for (const image of images) {
    if (signal.aborted) throw new DOMException('上传已取消', 'AbortError');
    assertOwner();
    let id = uploaded.get(image);
    if (!id) {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener('abort', cancel, { once: true });
      const timeout = setTimeout(cancel, 30_000);
      try {
        const asset = await uploadUserImage(
          {
            kind: 'upload',
            filename: image.filename,
            mimeType: image.mimeType,
            dataBase64: image.dataUrl.split(',')[1]!,
          },
          controller.signal
        );
        if (signal.aborted) throw new DOMException('上传已取消', 'AbortError');
        assertOwner();
        id = asset.id;
        uploaded.set(image, id);
      } catch (error) {
        if (controller.signal.aborted && !signal.aborted)
          throw new Error('介绍图片上传超时，请重试。');
        throw error;
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
      }
    }
    ids.push(id);
  }
  return ids;
}
