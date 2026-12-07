import { z } from 'zod';
import {
  cloudOriginalSchema,
  MAX_REFERENCE_GROUP_BYTES,
  projectSnapshotCapabilities,
  type CloudOriginal,
} from '../../../../packages/shared/src/projectModeling';
import { apiRequest, assertApiRequestOwner, ApiError } from './apiClient';

export interface CloudAssetContext {
  /** Capture the account when the operation is admitted, never after an async preparation. */
  ownerId: string;
  signal?: AbortSignal;
}

export function assertCloudAssetContext(context: CloudAssetContext) {
  context.signal?.throwIfAborted();
  assertApiRequestOwner(context.ownerId);
}

const descriptorSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  format: z.enum(['stl', 'obj', '3mf', 'step', 'mtl']),
  sizeBytes: z.number().int().positive().max(MAX_REFERENCE_GROUP_BYTES),
  status: z.literal('ready'),
});
const capabilitiesSchema = z.object({
  modelingSchemaVersion: z.literal(1),
  contentHashPrecondition: z.literal(true),
  maxSnapshotBytes: z.number().int().positive(),
  maxReviewBytes: z.number().int().positive(),
  maxReferences: z.number().int().positive(),
  maxOriginals: z.number().int().positive(),
});
export type CloudSnapshotCapabilities = z.infer<typeof capabilitiesSchema>;

/** No process-wide owner cache: a retry/reconnection checks the current backend capabilities. */
export async function getCloudSnapshotCapabilities(context: CloudAssetContext) {
  return withCloudRequestDeadline(context, async (signal) => {
    const result = await apiRequest<unknown>('/api/project/capabilities', { signal });
    const parsed = capabilitiesSchema.safeParse(result);
    if (!parsed.success) throw new Error('服务器暂不支持当前完整工程格式，请更新服务器后重试');
    return {
      ...parsed.data,
      maxSnapshotBytes: Math.min(
        parsed.data.maxSnapshotBytes,
        projectSnapshotCapabilities.maxSnapshotBytes
      ),
      maxReviewBytes: Math.min(
        parsed.data.maxReviewBytes,
        projectSnapshotCapabilities.maxReviewBytes
      ),
      maxReferences: Math.min(parsed.data.maxReferences, projectSnapshotCapabilities.maxReferences),
      maxOriginals: Math.min(parsed.data.maxOriginals, projectSnapshotCapabilities.maxOriginals),
    };
  });
}

export async function withCloudRequestDeadline<T>(
  context: CloudAssetContext,
  operation: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  assertCloudAssetContext(context);
  const controller = new AbortController();
  const abort = () => controller.abort(context.signal?.reason);
  context.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new DOMException('CAD 原件传输超时，请重试', 'TimeoutError')),
    75_000
  );
  let rejectAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(controller.signal.reason);
    controller.signal.addEventListener('abort', rejectAbort, { once: true });
  });
  try {
    const result = await Promise.race([operation(controller.signal), aborted]);
    controller.signal.throwIfAborted();
    assertCloudAssetContext(context);
    return result;
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener('abort', rejectAbort);
    context.signal?.removeEventListener('abort', abort);
    // Also stop a response body when owner validation rejects before its reader is acquired.
    controller.abort();
  }
}

export async function cadOriginalSha256(bytes: Uint8Array) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
}

export function cadOriginalFormat(name: string): CloudOriginal['format'] {
  const extension = name.split('.').pop()?.toLowerCase();
  if (extension === 'stp') return 'step';
  if (
    extension === 'stl' ||
    extension === 'obj' ||
    extension === '3mf' ||
    extension === 'step' ||
    extension === 'mtl'
  )
    return extension;
  throw new Error('不支持的 CAD 原件扩展名');
}

/** Original display names stay in the snapshot; deduplicated transport names are bounded ASCII. */
export async function uploadCadOriginal(
  original: { name: string; bytes: Uint8Array; sha256: string },
  context: CloudAssetContext
): Promise<CloudOriginal> {
  assertCloudAssetContext(context);
  const expected = cloudOriginalSchema.parse({
    assetId: original.sha256,
    sha256: original.sha256,
    name: original.name,
    format: cadOriginalFormat(original.name),
    sizeBytes: original.bytes.byteLength,
  });
  // Freeze the exact bytes being hashed and sent, including across a token refresh.
  const bytes = original.bytes.slice();
  if ((await cadOriginalSha256(bytes)) !== expected.sha256)
    throw new Error('CAD 原件 SHA-256 与记录不一致，未上传');
  assertCloudAssetContext(context);
  return withCloudRequestDeadline(context, async (signal) => {
    const value = await apiRequest<unknown>(`/api/project-assets/originals/${expected.sha256}`, {
      method: 'PUT',
      query: { format: expected.format, filename: `${expected.sha256}.${expected.format}` },
      rawBody: bytes,
      signal,
    });
    const asset = descriptorSchema.parse(value);
    if (
      asset.sha256 !== expected.sha256 ||
      asset.format !== expected.format ||
      asset.sizeBytes !== expected.sizeBytes
    )
      throw new ApiError(502, '服务器返回的 CAD 原件与上传内容不一致', 502);
    return { ...expected, assetId: asset.id };
  });
}

export async function downloadCadOriginal(
  descriptor: CloudOriginal,
  context: CloudAssetContext
): Promise<Uint8Array> {
  assertCloudAssetContext(context);
  const expected = cloudOriginalSchema.parse(descriptor);
  if (cadOriginalFormat(expected.name) !== expected.format)
    throw new Error('CAD 原件文件名与格式不一致');
  return withCloudRequestDeadline(context, async (signal) => {
    const bytes = await apiRequest<Uint8Array>(`/api/project-assets/${expected.assetId}/data`, {
      signal,
      binaryResponseLimit: expected.sizeBytes,
    });
    if (
      bytes.byteLength !== expected.sizeBytes ||
      (await cadOriginalSha256(bytes)) !== expected.sha256
    )
      throw new ApiError(502, '下载的 CAD 原件大小或 SHA-256 校验失败', 502);
    return bytes;
  });
}
