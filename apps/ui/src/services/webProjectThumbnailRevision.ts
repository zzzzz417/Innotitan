import type { PreviewSceneStyle } from './previewSceneConfig';
import { createSourceHash } from '../stores/renderArtifactStore';
import { parseImports, parseIncludes } from '../utils/includeParser';
import { normalizePath } from '../utils/resolveWorkingDirDeps';

const WEB_PROJECT_THUMBNAIL_PROFILE_VERSION = 1;

interface ProjectFileContent {
  content: string;
}

export interface WebProjectThumbnailRevision {
  sourceCode: string;
  entrySourceHash: string;
  geometryRevisionHash: string;
  revisionHash: string;
  auxiliaryFiles: Record<string, string>;
  dependencyPaths: string[];
  missingDependencyPaths: string[];
  isStandalone: boolean;
}

function referencedProjectPath(currentPath: string, reference: string): string {
  const slashIndex = currentPath.lastIndexOf('/');
  const directory = slashIndex >= 0 ? currentPath.slice(0, slashIndex) : '';
  return normalizePath(directory ? `${directory}/${reference}` : reference);
}

function collectProjectDependencies(
  projectPath: string,
  files: Record<string, ProjectFileContent>
): {
  dependencies: Record<string, string>;
  missingDependencyPaths: string[];
} {
  const dependencies: Record<string, string> = {};
  const missingDependencyPaths = new Set<string>();
  const visited = new Set<string>([projectPath]);

  const visitReferences = (currentPath: string, source: string) => {
    const references = [
      ...parseIncludes(source).map((directive) => directive.path),
      ...parseImports(source).map((directive) => directive.path),
    ];

    for (const reference of references) {
      const resolvedPath = referencedProjectPath(currentPath, reference);
      if (!resolvedPath || visited.has(resolvedPath)) continue;
      visited.add(resolvedPath);

      const dependency = files[resolvedPath];
      if (!dependency) {
        missingDependencyPaths.add(resolvedPath);
        continue;
      }

      dependencies[resolvedPath] = dependency.content;
      visitReferences(resolvedPath, dependency.content);
    }
  };

  const entry = files[projectPath];
  if (entry) visitReferences(projectPath, entry.content);

  return {
    dependencies,
    missingDependencyPaths: [...missingDependencyPaths].sort((left, right) =>
      left.localeCompare(right)
    ),
  };
}

const revisionCache = new Map<string, { style: string; revision: WebProjectThumbnailRevision }>();

export function buildWebProjectThumbnailRevision(
  projectPath: string,
  files: Record<string, ProjectFileContent>,
  sceneStyle: PreviewSceneStyle,
  useModelColors: boolean
): WebProjectThumbnailRevision | null {
  const entry = files[projectPath];
  if (!entry) return null;

  const style = JSON.stringify([sceneStyle, useModelColors]);
  const cached = revisionCache.get(projectPath);
  if (
    cached?.style === style &&
    cached.revision.sourceCode === entry.content &&
    cached.revision.dependencyPaths.every(
      (path) => files[path]?.content === cached.revision.auxiliaryFiles[path]
    ) &&
    cached.revision.missingDependencyPaths.every((path) => !files[path])
  ) {
    return cached.revision;
  }
  const { dependencies, missingDependencyPaths } = collectProjectDependencies(projectPath, files);
  const dependencyPaths = Object.keys(dependencies).sort((left, right) =>
    left.localeCompare(right)
  );
  const geometryRevisionHash = createSourceHash(
    JSON.stringify({
      projectPath,
      sourceCode: entry.content,
      dependencies: dependencyPaths.map((path) => [path, dependencies[path]]),
      missingDependencyPaths,
    })
  );
  const presentationHash = createSourceHash(
    JSON.stringify({
      profileVersion: WEB_PROJECT_THUMBNAIL_PROFILE_VERSION,
      sceneStyle,
      useModelColors,
    })
  );

  const revision: WebProjectThumbnailRevision = {
    sourceCode: entry.content,
    entrySourceHash: createSourceHash(entry.content),
    geometryRevisionHash,
    revisionHash: `${geometryRevisionHash}:${presentationHash}`,
    auxiliaryFiles: Object.fromEntries(dependencyPaths.map((path) => [path, dependencies[path]])),
    dependencyPaths,
    missingDependencyPaths,
    isStandalone: dependencyPaths.length === 0 && missingDependencyPaths.length === 0,
  };
  // A small working set avoids retaining mesh source from every project ever visited.
  revisionCache.delete(projectPath);
  if (revisionCache.size >= 16) revisionCache.delete(revisionCache.keys().next().value!);
  revisionCache.set(projectPath, { style, revision });
  return revision;
}
