import { loadImageFromDataUrl } from './imageData';

/**
 * AI captures are uploaded to the model on every step that replays them. Lossy WebP keeps
 * the alpha channel (the chat shows them over a translucent backdrop) and is accepted by the
 * vision providers and by conversation image sync, at a fraction of the PNG size.
 */
export const AI_MODEL_IMAGE_MIME_TYPE = 'image/webp';
export const AI_MODEL_IMAGE_QUALITY = 0.85;
const IMAGE_DECODE_TIMEOUT_MS = 3_000;

// Set from the selected tier at the start of each AI turn. Only an explicit false (the backend
// proved the route rejects WebP but accepts PNG) keeps captures as PNG; unknown keeps WebP.
let modelAcceptsWebp: boolean | null = null;

export function setAiModelImageWebpSupport(supported: boolean | null | undefined): void {
  modelAcceptsWebp = typeof supported === 'boolean' ? supported : null;
}

/**
 * The encoding a renderer should produce for the selected model, so a capture is encoded once.
 * Browsers without WebP encoding return PNG instead, which encodeImageForModel then handles.
 */
export function aiModelCaptureEncoding(): { type: string; quality?: number } {
  return modelAcceptsWebp === false
    ? { type: 'image/png' }
    : { type: AI_MODEL_IMAGE_MIME_TYPE, quality: AI_MODEL_IMAGE_QUALITY };
}

function loadImageWithTimeout(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Image decode timed out.')),
      IMAGE_DECODE_TIMEOUT_MS
    );
    loadImageFromDataUrl(dataUrl).then(
      (image) => {
        clearTimeout(timer);
        resolve(image);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/**
 * Re-encode a PNG capture for the model. Falls back to the original data URL when the
 * browser cannot encode WebP (it then returns PNG), when encoding fails, or when the
 * result would not be smaller. Dimensions are unchanged.
 */
export async function encodeImageForModel(dataUrl: string): Promise<string> {
  if (!dataUrl.startsWith('data:image/png;base64,')) return dataUrl;
  if (modelAcceptsWebp === false) return dataUrl;
  if (typeof document === 'undefined' || typeof Image === 'undefined') return dataUrl;
  try {
    const image = await loadImageWithTimeout(dataUrl);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) return dataUrl;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return dataUrl;
    context.drawImage(image, 0, 0, width, height);
    const encoded = canvas.toDataURL(AI_MODEL_IMAGE_MIME_TYPE, AI_MODEL_IMAGE_QUALITY);
    return encoded.startsWith(`data:${AI_MODEL_IMAGE_MIME_TYPE};base64,`) &&
      encoded.length < dataUrl.length
      ? encoded
      : dataUrl;
  } catch {
    return dataUrl;
  }
}
