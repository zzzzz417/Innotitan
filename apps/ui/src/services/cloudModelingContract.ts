import {
  canonicalModeling,
  projectModelingSchema,
  projectOriginals,
  type ProjectModeling,
} from '../../../../packages/shared/src/projectModeling';
import type { CloudSnapshotCapabilities } from './cloudCadAssets';

export interface ModelingSourceTree {
  files: Record<string, string>;
  fileIds?: Record<string, string>;
  renderTarget: string;
}
/** Validate associations before network mutation or restoration, not after stripping unknown IDs. */
export function validateCloudModelingTree(
  tree: ModelingSourceTree,
  value: unknown
): ProjectModeling {
  const result = projectModelingSchema.parse(value);
  const paths = Object.keys(tree.files);
  if (
    !paths.length ||
    paths.length > 128 ||
    !tree.renderTarget.toLowerCase().endsWith('.scad') ||
    !Object.prototype.hasOwnProperty.call(tree.files, tree.renderTarget)
  )
    throw new Error('完整工程缺少有效的渲染目标或文件清单');
  const identities = new Map<string, string>();
  let sourceBytes = 0;
  for (const path of paths) {
    const source = tree.files[path];
    if (
      typeof source !== 'string' ||
      !path ||
      path.length > 512 ||
      path.startsWith('/') ||
      path.includes('\\') ||
      path.includes('\0') ||
      path.split('/').some((part) => !part || part === '.' || part === '..')
    )
      throw new Error('完整工程的源码或相对路径无效');
    const size = new TextEncoder().encode(source).length;
    sourceBytes += size;
    if (size > 1024 * 1024 || sourceBytes > 5 * 1024 * 1024)
      throw new Error('完整工程源码超过单文件 1 MiB 或总计 5 MiB 的限制');
    const id = tree.fileIds?.[path];
    if (
      !id ||
      id.length > 128 ||
      [...id].some((character) => character.charCodeAt(0) < 32) ||
      ['__proto__', 'constructor', 'prototype'].includes(id) ||
      id !== id.trim() ||
      identities.has(id) ||
      !['.scad', '.h'].some((extension) => path.toLowerCase().endsWith(extension))
    )
      throw new Error('完整工程的文件身份缺失、重复或无效');
    identities.set(id, path);
  }
  if (
    Object.keys(tree.fileIds ?? {}).some(
      (path) => !Object.prototype.hasOwnProperty.call(tree.files, path)
    )
  )
    throw new Error('文件身份包含不存在的源码路径');
  for (const id of Object.keys(result.files)) {
    if (!identities.get(id)?.toLowerCase().endsWith('.scad'))
      throw new Error('建模记录没有对应的 SCAD 文件');
  }
  return canonicalModeling(result);
}

export function checkCloudModelingBudget(
  tree: ModelingSourceTree,
  modeling: ProjectModeling,
  caps: CloudSnapshotCapabilities
) {
  const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  // Match the complete server envelope instead of counting only the metadata subtree.
  const envelope = {
    format: 'innocad-project',
    version: 1,
    files: tree.files,
    fileIds: tree.fileIds,
    renderTarget: tree.renderTarget,
    modeling,
  };
  if (byteLength(envelope) > caps.maxSnapshotBytes)
    throw new Error('完整工程快照超出服务器大小限制');
  let references = 0;
  for (const file of Object.values(modeling.files)) {
    references += file.references?.length ?? 0;
    if (file.review && byteLength(file.review) > caps.maxReviewBytes)
      throw new Error('建模报告超出服务器大小限制');
  }
  if (references > caps.maxReferences || projectOriginals(modeling).length > caps.maxOriginals)
    throw new Error('工程参考件或原件数量超出服务器限制');
}
