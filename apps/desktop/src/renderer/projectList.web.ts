import { parseImports, parseIncludes } from '@ui/utils/includeParser';
import { normalizePath } from '@ui/utils/resolveWorkingDirDeps';
import { hashProjectContent } from './projectListSort.web';
import { isUntouchedOpenScadStarterSource } from '@ui/stores/workspaceFactories';
import { computeAutoSaveContentHash } from '@ui/services/projectContentHash';
/**
 * A project's position follows the file's insertion order. Selection is
 * deliberately not part of this function so opening a project cannot reorder
 * the project rail.
 */
export { listProjectEntryPaths as listProjectPaths } from '@ui/services/projectEntries';

/** Only unused application templates qualify; authored geometry is always retained. */
export function isEmptyStarterProject(name: string, source: string): boolean {
  return /^(main|new_project(?:_\d+)?)$/i.test(name) && isUntouchedOpenScadStarterSource(source);
}

const sourceCache = new WeakMap<{ content: string }, { hash: string; references: string[] }>();
const activityCache = new WeakMap<
  object,
  Map<string, { signature: string; localUpdatedAt: number; syncContentHash: string }>
>();
/** Hash each changed file once, including transitive dependencies, independent of thumbnails. */
export function projectContentActivity(
  path: string,
  files: Record<string, { content: string; locallyModifiedAt?: number }>
): { signature: string; localUpdatedAt: number; syncContentHash: string } {
  let byPath = activityCache.get(files);
  if (!byPath) {
    byPath = new Map();
    activityCache.set(files, byPath);
  }
  const existing = byPath.get(path);
  if (existing) return existing;
  let localUpdatedAt = 0;
  const visited = new Set<string>();
  const parts: string[] = [];
  const visit = (current: string) => {
    if (visited.has(current)) return;
    visited.add(current);
    const file = files[current];
    if (!file) {
      parts.push(`${current}:missing`);
      return;
    }
    localUpdatedAt = Math.max(localUpdatedAt, file.locallyModifiedAt ?? 0);
    let cached = sourceCache.get(file);
    if (!cached) {
      cached = {
        hash: hashProjectContent(file.content),
        references: [...parseIncludes(file.content), ...parseImports(file.content)].map(
          ({ path }) => path
        ),
      };
      sourceCache.set(file, cached);
    }
    parts.push(`${current}:${cached.hash}`);
    const directory = current.slice(0, current.lastIndexOf('/') + 1);
    for (const reference of cached.references) visit(normalizePath(directory + reference));
  };
  visit(path);
  const source = Object.fromEntries(
    [...visited].filter((path) => files[path]).map((path) => [path, files[path].content])
  );
  const activity = {
    signature: parts.sort().join('|'),
    localUpdatedAt,
    syncContentHash: computeAutoSaveContentHash(source, path),
  };
  byPath.set(path, activity);
  return activity;
}

export function projectContentSignature(
  path: string,
  files: Record<string, { content: string }>
): string {
  return projectContentActivity(path, files).signature;
}
