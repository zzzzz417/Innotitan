import type { CloudProjectContent } from '../types/cloudProject';
import type { ProjectModeling } from '../../../../packages/shared/src/projectModeling';
import { validateCloudModelingTree } from './cloudModelingContract';

export interface CloudProjectFileTree {
  files: Record<string, string>;
  renderTarget: string;
  fileIds?: Record<string, string>;
  modeling?: ProjectModeling;
}

function sanitizeProjectFileName(projectName: string): string {
  const trimmed = projectName.trim().replace(/[\\/]+/g, '_');
  if (!trimmed) return 'main.scad';
  return trimmed.toLowerCase().endsWith('.scad') ? trimmed : `${trimmed}.scad`;
}

function firstFilePath(files: Record<string, string>): string | null {
  return Object.keys(files)[0] ?? null;
}

export function packCloudProjectSource(
  files: Record<string, string>,
  renderTarget: string | null,
  fileIds?: Record<string, string>,
  modeling?: ProjectModeling
): CloudProjectFileTree {
  // Legacy text projects retain their normalization; full snapshots must never lose fields.
  if (modeling !== undefined) {
    const tree = {
      files: { ...files },
      fileIds: fileIds ? { ...fileIds } : undefined,
      renderTarget: renderTarget ?? '',
    };
    return { ...tree, modeling: validateCloudModelingTree(tree, modeling) };
  }
  const fallbackTarget = firstFilePath(files) ?? 'main.scad';
  const target = renderTarget && files[renderTarget] !== undefined ? renderTarget : fallbackTarget;
  const packedFiles = Object.keys(files).length > 0 ? { ...files } : { [target]: '' };

  return {
    files: packedFiles,
    renderTarget: target,
    fileIds: fileIds
      ? Object.fromEntries(
          Object.keys(packedFiles)
            .map((path) => [path, fileIds[path]?.trim()] as const)
            .filter(([, id]) => Boolean(id))
        )
      : undefined,
  };
}

export function unpackCloudProjectContent(content: CloudProjectContent): CloudProjectFileTree {
  if (content.modeling !== undefined) {
    return packCloudProjectSource(
      content.files ?? {},
      content.renderTarget ?? null,
      content.fileIds,
      content.modeling
    );
  }
  if (content.files && Object.keys(content.files).length > 0) {
    return packCloudProjectSource(content.files, content.renderTarget ?? null, content.fileIds);
  }

  const fileName = sanitizeProjectFileName(content.projectName);
  return {
    files: { [fileName]: content.sourceCode ?? '' },
    renderTarget: fileName,
    fileIds: content.fileIds,
  };
}

export function getCloudProjectSource(tree: CloudProjectFileTree): string {
  return tree.files[tree.renderTarget] ?? '';
}
