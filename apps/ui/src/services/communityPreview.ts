import { buildCadRequestUrl } from './cadRequestContext';
import type { CommunityModel } from '../types/community';
import type { PreviewSceneStyle } from './previewSceneConfig';
import { CommunityPreviewCache } from './communityPreviewCache';
import type { PresetView } from './offscreenRenderer';

export interface CommunityPreview {
  kind: 'mesh' | 'svg';
  content: string;
}

interface SharedRequest<T> {
  promise: Promise<T>;
  controller: AbortController;
  consumers: number;
  persistent: boolean;
}

const previews = new CommunityPreviewCache<CommunityPreview>(64 * 1024 * 1024);
const pending = new Map<string, SharedRequest<CommunityPreview>>();
const thumbnails = new CommunityPreviewCache<string>(16 * 1024 * 1024);
const pendingThumbnails = new Map<string, SharedRequest<string>>();

function aborted(): DOMException {
  return new DOMException('Preview request cancelled', 'AbortError');
}

/** Bound both active work and retained queued closures; cancellation removes obsolete page work. */
function createQueue(concurrency: number, maxQueued: number) {
  let active = 0;
  const queue: Array<{ start: () => void }> = [];
  const drain = () => {
    while (active < concurrency && queue.length) queue.shift()!.start();
  };
  return <T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal.aborted) return reject(aborted());
      if (queue.length >= maxQueued) return reject(new Error('预览请求较多，请稍后重试。'));
      const entry = {
        start: () => {
          signal.removeEventListener('abort', cancelQueued);
          if (signal.aborted) return reject(aborted());
          active += 1;
          const finish = () => {
            active -= 1;
            drain();
          };
          void operation().then(
            (value) => {
              finish();
              resolve(value);
            },
            (error) => {
              finish();
              reject(error);
            }
          );
        },
      };
      const cancelQueued = () => {
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
        signal.removeEventListener('abort', cancelQueued);
        reject(aborted());
      };
      signal.addEventListener('abort', cancelQueued, { once: true });
      queue.push(entry);
      drain();
    });
}

const downloadPreview = createQueue(2, 48);
const captureThumbnail = createQueue(1, 24);

/** One card leaving the page must not cancel a preview still used by another card/detail. */
function consume<T>(request: SharedRequest<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    request.persistent = true;
    return request.promise;
  }
  if (signal.aborted) return Promise.reject(aborted());
  request.consumers += 1;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const release = () => {
      settled = true;
      signal.removeEventListener('abort', cancel);
      request.consumers -= 1;
    };
    const cancel = () => {
      if (settled) return;
      release();
      if (!request.consumers && !request.persistent) request.controller.abort();
      reject(aborted());
    };
    signal.addEventListener('abort', cancel, { once: true });
    request.promise.then(
      (value) => {
        if (settled) return;
        release();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        release();
        reject(error);
      }
    );
  });
}

function keyFor(model: CommunityModel): string {
  return `${model.id}:${model.revision ?? model.version ?? model.updatedAt ?? ''}`;
}

/** Explicit retry discards derived data for this revision, including failed mesh parses. */
export function invalidateCommunityPreview(model: CommunityModel): void {
  const key = keyFor(model);
  for (const previewKey of previews.keys()) {
    if (previewKey === key || previewKey.startsWith(`${key}:mode:`)) previews.delete(previewKey);
  }
  for (const [previewKey, request] of pending) {
    if (previewKey === key || previewKey.startsWith(`${key}:mode:`)) {
      request.controller.abort();
      pending.delete(previewKey);
    }
  }
  for (const thumbnailKey of thumbnails.keys()) {
    if (thumbnailKey.startsWith(`${key}:`)) thumbnails.delete(thumbnailKey);
  }
  for (const [thumbnailKey, request] of pendingThumbnails) {
    if (!thumbnailKey.startsWith(`${key}:`)) continue;
    request.controller.abort();
    pendingThumbnails.delete(thumbnailKey);
  }
}

/** Load only derived geometry. The published source remains behind the private project APIs. */
export function loadCommunityPreview(
  model: CommunityModel,
  signal?: AbortSignal,
  mode?: string
): Promise<CommunityPreview> {
  if (signal?.aborted) return Promise.reject(aborted());
  const key = mode === undefined ? keyFor(model) : `${keyFor(model)}:mode:${mode}`;
  const cached = previews.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = pending.get(key);
  if (existing && !existing.controller.signal.aborted) return consume(existing, signal);
  const controller = new AbortController();
  const request: SharedRequest<CommunityPreview> = {
    controller,
    consumers: 0,
    persistent: false,
    promise: downloadPreview(async () => {
      const timeout = setTimeout(() => controller.abort(), 65_000);
      try {
        const response = await fetch(
          buildCadRequestUrl(
            `/api/community/models/${encodeURIComponent(model.slug || String(model.id))}/preview`,
            { revision: model.revision, mode }
          ),
          { signal: controller.signal, cache: 'no-store' }
        );
        if (!response.ok) throw new Error('模型预览生成失败，请重试。');
        const kind = response.headers.get('x-community-preview-kind');
        if (kind !== 'mesh' && kind !== 'svg') throw new Error('模型预览格式无效。');
        const content = await response.text();
        if (controller.signal.aborted) throw aborted();
        if (!content || content.length > 25 * 1024 * 1024) throw new Error('模型预览为空或过大。');
        return previews.set(key, { kind, content }, content.length * 2);
      } finally {
        clearTimeout(timeout);
      }
    }, controller.signal).finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    }),
  };
  pending.set(key, request);
  return consume(request, signal);
}

/** Downloads use a small independent pool; only WebGL captures are serialized. */
export function loadCommunityThumbnail(
  model: CommunityModel,
  sceneStyle: PreviewSceneStyle,
  signal?: AbortSignal,
  view: PresetView = 'isometric'
): Promise<string> {
  if (signal?.aborted) return Promise.reject(aborted());
  const key = `${keyFor(model)}:${JSON.stringify(sceneStyle)}:${view}`;
  const cached = thumbnails.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = pendingThumbnails.get(key);
  if (existing && !existing.controller.signal.aborted) return consume(existing, signal);
  const controller = new AbortController();
  const request: SharedRequest<string> = {
    controller,
    consumers: 0,
    persistent: false,
    promise: loadCommunityPreview(model, controller.signal)
      .then(async (preview) => {
        if (controller.signal.aborted) throw aborted();
        if (preview.kind === 'svg') {
          const image = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(preview.content)}`;
          return thumbnails.set(key, image, image.length * 2);
        }
        return captureThumbnail(async () => {
          if (controller.signal.aborted) throw aborted();
          const { captureOffscreen } = await import('./offscreenRenderer');
          if (controller.signal.aborted) throw aborted();
          const url = URL.createObjectURL(new Blob([preview.content], { type: 'text/plain' }));
          try {
            const image = await captureOffscreen(url, {
              view,
              width: 640,
              height: 480,
              sceneStyle,
              useModelColors: true,
              showAxesOverlay: false,
            });
            if (controller.signal.aborted) throw aborted();
            return thumbnails.set(key, image, image.length * 2);
          } finally {
            URL.revokeObjectURL(url);
          }
        }, controller.signal);
      })
      .finally(() => {
        if (pendingThumbnails.get(key) === request) pendingThumbnails.delete(key);
      }),
  };
  pendingThumbnails.set(key, request);
  return consume(request, signal);
}
