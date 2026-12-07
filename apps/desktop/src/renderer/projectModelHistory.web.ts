import type { CloudProjectVersionContent } from '@ui/types/cloudProject';

export interface ProjectFileModelVersion {
  projectId: number;
  modelVersion: number;
  projectVersion: number;
  contentHash: string;
  sourceCode: string;
  renderTargetPath: string;
  files: Record<string, string>;
  createdAt: string;
}

interface HistoricalProjectFile {
  path: string;
  sourceCode: string;
}

function sourceForFile(
  snapshot: CloudProjectVersionContent,
  fileId: string,
  currentPath: string
): HistoricalProjectFile | null {
  const files = snapshot.files ?? {};
  const historicalPath =
    Object.entries(snapshot.fileIds ?? {}).find(([, candidateId]) => candidateId === fileId)?.[0] ??
    (files[currentPath] !== undefined ? currentPath : null);
  if (historicalPath && files[historicalPath] !== undefined) {
    return { path: historicalPath, sourceCode: files[historicalPath] };
  }
  if (snapshot.renderTarget === currentPath) {
    return { path: currentPath, sourceCode: snapshot.sourceCode };
  }
  return null;
}

export function buildProjectFileModelVersions(
  projectId: number,
  fileId: string,
  currentPath: string,
  snapshots: CloudProjectVersionContent[]
): ProjectFileModelVersion[] {
  const ascending = [...snapshots].sort((left, right) => left.version - right.version);
  const versions: ProjectFileModelVersion[] = [];
  let previousSource: string | null = null;

  for (const snapshot of ascending) {
    const historicalFile = sourceForFile(snapshot, fileId, currentPath);
    if (historicalFile === null || historicalFile.sourceCode === previousSource) continue;
    previousSource = historicalFile.sourceCode;

    const files = { ...(snapshot.files ?? {}) };
    files[historicalFile.path] = historicalFile.sourceCode;

    versions.push({
      projectId,
      modelVersion: versions.length + 1,
      projectVersion: snapshot.version,
      contentHash: snapshot.contentHash,
      sourceCode: historicalFile.sourceCode,
      renderTargetPath: historicalFile.path,
      files,
      createdAt: snapshot.createdAt,
    });
  }

  return versions.reverse();
}
