import type { RenderArtifact } from '../stores/renderArtifactStore';
import type { CommunityImageView, CommunityImageTheme } from '../types/community';
import type { CommunityPublicationSnapshot } from './communityPublication';
import {
  generateRenderInputFingerprint,
  hasOnlyTopLevelDimensionMismatchErrors,
  WasmRenderService,
} from './renderService';
import { uploadUserImage } from './userAssetService';

export interface CommunityPublicationImage {
  view: CommunityImageView;
  theme: CommunityImageTheme;
  dataUrl: string;
}

export interface CommunityPublicationImageContext {
  artifact?: RenderArtifact | null;
  /** Used only to verify the existing viewer; never uploaded with the publication. */
  renderFiles?: Record<string, string>;
  workingDir?: string | null;
}

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('截图已取消', 'AbortError');
}

function auxiliaryFiles(files: Record<string, string>, target: string) {
  return Object.fromEntries(Object.entries(files).filter(([path]) => path !== target));
}

/** Freeze the exact publication mesh, then photograph it without moving the editor camera. */
export async function captureCommunityPublicationImages(
  snapshot: CommunityPublicationSnapshot,
  context: CommunityPublicationImageContext,
  signal: AbortSignal
): Promise<CommunityPublicationImage[]> {
  checkCancelled(signal);
  if (snapshot.error || !snapshot.renderTarget)
    throw new Error(snapshot.error || '请先选择要发布的模型。');
  const target = snapshot.renderTarget;
  const artifact = context.artifact;
  let source: Blob | null = null;
  let kind = artifact?.previewKind ?? 'mesh';
  // A source-only comparison misses edits in included files. Match the complete render input.
  const fingerprint = await generateRenderInputFingerprint(snapshot.sourceCode, {
    inputPath: target,
    auxiliaryFiles: auxiliaryFiles(context.renderFiles ?? snapshot.files, target),
    workingDir: context.workingDir ?? undefined,
  });
  checkCancelled(signal);
  if (
    artifact?.previewSrc &&
    !artifact.error &&
    !artifact.diagnostics.some((item) => item.severity === 'error') &&
    artifact.renderTargetPath === target &&
    artifact.sourceHash === fingerprint
  ) {
    try {
      const response = await fetch(artifact.previewSrc, { signal });
      if (response.ok) source = await response.blob();
    } catch {
      checkCancelled(signal);
      // The editor can revoke an old Blob URL during an update. Render the frozen snapshot.
    }
  }
  checkCancelled(signal);
  if (!source?.size) {
    const service = new WasmRenderService();
    const abort = () => service.dispose();
    signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 60_000);
    try {
      const options = {
        inputPath: target,
        auxiliaryFiles: auxiliaryFiles(snapshot.files, target),
        backend: 'manifold' as const,
      };
      let result = await service.render(snapshot.sourceCode, { ...options, view: '3d' });
      if (
        !result.output.length &&
        (hasOnlyTopLevelDimensionMismatchErrors(result.diagnostics) ||
          result.diagnostics.every((item) => item.severity !== 'error'))
      ) {
        checkCancelled(signal);
        result = await service.render(snapshot.sourceCode, { ...options, view: '2d' });
      }
      if (!result.output.length || result.diagnostics.some((item) => item.severity === 'error'))
        throw new Error('模型未能生成截图，请先检查模型是否能正常预览。');
      kind = result.kind;
      source = new Blob([result.output], {
        type: kind === 'svg' ? 'image/svg+xml' : 'text/plain',
      });
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      service.dispose();
    }
  }
  checkCancelled(signal);
  const { captureCommunityGeometryImages } = await import('./communityGeometryImages');
  return captureCommunityGeometryImages(source, kind === 'svg' ? 'svg' : 'off', signal);
}

/** Reuse completed uploads after a failed submit; always guard the original account. */
export async function uploadCommunityPublicationImages(
  images: CommunityPublicationImage[],
  uploaded: Map<CommunityPublicationImage, string>,
  assertOwner: () => void,
  signal?: AbortSignal
): Promise<Array<{ view: CommunityImageView; theme: CommunityImageTheme; assetId: string }>> {
  const result: Array<{ view: CommunityImageView; theme: CommunityImageTheme; assetId: string }> =
    [];
  for (const image of images) {
    if (signal) checkCancelled(signal);
    assertOwner();
    let assetId = uploaded.get(image);
    if (!assetId) {
      const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(image.dataUrl);
      if (!match) throw new Error('模型截图格式无效，请重新生成。');
      const controller = new AbortController();
      let timedOut = false;
      const cancel = () => controller.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 30_000);
      try {
        const asset = await uploadUserImage(
          {
            kind: 'upload',
            mimeType: 'image/png',
            dataBase64: match[1],
            filename: `community-${image.theme}-${image.view}.png`,
            width: 768,
            height: 576,
          },
          controller.signal
        );
        if (timedOut) throw new Error('模型图片上传超时，请重试。');
        if (signal) checkCancelled(signal);
        assertOwner();
        assetId = asset.id;
        uploaded.set(image, assetId);
      } catch (error) {
        if (timedOut) throw new Error('模型图片上传超时，请重试。');
        throw error;
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
      }
    }
    result.push({ view: image.view, theme: image.theme, assetId });
  }
  return result;
}
