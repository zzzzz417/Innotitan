import { useSyncExternalStore } from 'react';
import { getAuthSession } from './authStore';
import { importedProjectName } from '../services/projectEntries';

const STORAGE_KEY_PREFIX = 'innocad-project-metadata-v1:';
const SOURCE_STORAGE_KEY_PREFIX = 'innocad-project-name-sources-v1:';
const listeners = new Set<() => void>();
const memoryNamesByStorageKey = new Map<string, Record<string, string>>();
const memorySourcesByStorageKey = new Map<string, Record<string, ProjectNameSource>>();
let revision = 0;

export type ProjectNameSource = 'user' | 'ai' | 'system';

export interface ProjectNameMetadata {
  name: string;
  source: ProjectNameSource;
}

function notify(): void {
  revision += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): number {
  return revision;
}

function storageKey(): string {
  return `${STORAGE_KEY_PREFIX}${getAuthSession()?.user.userId ?? 'anonymous'}`;
}

function sourceStorageKey(): string {
  return `${SOURCE_STORAGE_KEY_PREFIX}${getAuthSession()?.user.userId ?? 'anonymous'}`;
}

function readNames(): Record<string, string> {
  const key = storageKey();
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown;
    const names = parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    memoryNamesByStorageKey.set(key, names);
    return names;
  } catch {
    return memoryNamesByStorageKey.get(key) ?? {};
  }
}

function writeNames(names: Record<string, string>): void {
  const key = storageKey();
  memoryNamesByStorageKey.set(key, names);
  try {
    localStorage.setItem(key, JSON.stringify(names));
  } catch {
    // The current render still receives the change notification when storage is unavailable.
  }
  notify();
}

function readSources(): Record<string, ProjectNameSource> {
  const key = sourceStorageKey();
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown;
    const candidates =
      parsed && typeof parsed === 'object' ? (parsed as Record<string, ProjectNameSource>) : {};
    const sources = Object.fromEntries(
      Object.entries(candidates).filter(([, source]) => ['user', 'ai', 'system'].includes(source))
    ) as Record<string, ProjectNameSource>;
    memorySourcesByStorageKey.set(key, sources);
    return sources;
  } catch {
    return memorySourcesByStorageKey.get(key) ?? {};
  }
}

function writeSources(sources: Record<string, ProjectNameSource>): void {
  const key = sourceStorageKey();
  memorySourcesByStorageKey.set(key, sources);
  try {
    localStorage.setItem(key, JSON.stringify(sources));
  } catch {
    // The current render still receives the change notification when storage is unavailable.
  }
  notify();
}

function fallbackProjectName(path: string | null | undefined): string {
  const imported = path ? importedProjectName(path) : null;
  if (imported) return imported;
  const leaf = path?.split('/').pop() ?? '';
  return leaf.replace(/\.scad$/i, '').trim() || '未命名项目';
}

function normalizeProjectName(name: string): string {
  return name
    .trim()
    .replace(/\.scad$/i, '')
    .trim()
    .slice(0, 100);
}

export function getStoredProjectName(projectFileId: string | null): string | null {
  if (!projectFileId) return null;
  return readNames()[projectFileId] ?? null;
}

export function getProjectDisplayName(
  projectFileId: string | null,
  fallbackPath?: string | null
): string {
  const stored = getStoredProjectName(projectFileId);
  // Older imported packages inherited the generic entry filename as their cloud title.
  if (
    stored === 'main' &&
    getProjectNameSource(projectFileId) === 'system' &&
    fallbackPath &&
    importedProjectName(fallbackPath)
  )
    return importedProjectName(fallbackPath)!;
  return stored ?? fallbackProjectName(fallbackPath);
}

export function getProjectNameSource(projectFileId: string | null): ProjectNameSource {
  if (!projectFileId) return 'system';
  const explicitSource = readSources()[projectFileId];
  if (explicitSource) return explicitSource;

  // Names written before ownership tracking existed may have been chosen by a user. Treating them
  // as user-owned is deliberately conservative: an old AI name may stay stable, but a real user
  // name can never be silently overwritten.
  return getStoredProjectName(projectFileId) ? 'user' : 'system';
}

export function getProjectNameMetadata(
  projectFileId: string | null,
  fallbackPath?: string | null
): ProjectNameMetadata {
  return {
    name: getProjectDisplayName(projectFileId, fallbackPath),
    source: getProjectNameSource(projectFileId),
  };
}

export function setProjectDisplayName(
  projectFileId: string,
  name: string,
  options: { source?: ProjectNameSource } = {}
): string {
  const normalized = normalizeProjectName(name) || '未命名项目';
  const names = readNames();
  const sources = readSources();
  const source = options.source ?? 'user';
  if (names[projectFileId] === normalized && sources[projectFileId] === source) return normalized;
  if (names[projectFileId] !== normalized) {
    writeNames({ ...names, [projectFileId]: normalized });
  }
  if (sources[projectFileId] !== source) {
    writeSources({ ...sources, [projectFileId]: source });
  }
  return normalized;
}

export function removeProjectDisplayName(projectFileId: string): void {
  const names = readNames();
  const sources = readSources();
  if (projectFileId in names) {
    delete names[projectFileId];
    writeNames(names);
  }
  if (projectFileId in sources) {
    delete sources[projectFileId];
    writeSources(sources);
  }
}

export function useProjectDisplayName(
  projectFileId: string | null,
  fallbackPath?: string | null
): string {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return getProjectDisplayName(projectFileId, fallbackPath);
}

/** Subscribe to project-name changes when a parent needs to derive sorted entries. */
export function useProjectMetadataRevision(): number {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return revision;
}
