import { getAuthSession } from './authStore';

const STORAGE_KEY_PREFIX = 'innocad-project-cloud-sync-deferred-v1:';
const memoryDeferredByStorageKey = new Map<string, Set<string>>();

function storageKey(): string {
  return `${STORAGE_KEY_PREFIX}${getAuthSession()?.user.userId ?? 'anonymous'}`;
}

function readDeferredProjectIds(): Set<string> {
  const key = storageKey();
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    const projectIds = new Set(
      Array.isArray(parsed)
        ? parsed.filter((value): value is string => typeof value === 'string' && value.length > 0)
        : []
    );
    memoryDeferredByStorageKey.set(key, projectIds);
    return projectIds;
  } catch {
    return new Set(memoryDeferredByStorageKey.get(key) ?? []);
  }
}

function writeDeferredProjectIds(projectIds: Set<string>): void {
  const key = storageKey();
  memoryDeferredByStorageKey.set(key, new Set(projectIds));
  try {
    localStorage.setItem(key, JSON.stringify([...projectIds]));
  } catch {
    // The in-memory marker still prevents cloud writes for the current session.
  }
}

/**
 * Keep a newly created project local until an AI turn actually changes its model source.
 * Projects without an explicit marker remain syncable for backward compatibility.
 */
export function deferProjectCloudSyncUntilAiModeling(projectFileId: string): void {
  if (!projectFileId) return;
  const deferred = readDeferredProjectIds();
  if (deferred.has(projectFileId)) return;
  deferred.add(projectFileId);
  writeDeferredProjectIds(deferred);
}

export function isProjectCloudSyncDeferred(projectFileId: string): boolean {
  return Boolean(projectFileId && readDeferredProjectIds().has(projectFileId));
}

/** Returns true when a deferred project became eligible during this call. */
export function allowProjectCloudSyncAfterAiModeling(projectFileId: string): boolean {
  if (!projectFileId) return false;
  const deferred = readDeferredProjectIds();
  if (!deferred.delete(projectFileId)) return false;
  writeDeferredProjectIds(deferred);
  return true;
}

export function removeProjectCloudSyncDeferral(projectFileId: string): void {
  allowProjectCloudSyncAfterAiModeling(projectFileId);
}

const PAUSED_STORAGE_KEY_PREFIX = 'innocad-project-cloud-sync-paused-v1:';
const memoryPausedByStorageKey = new Map<string, PausedCloudSyncProject[]>();
// Quota can reject writes while reads still return the older list; memory wins for these keys.
const unpersistedPausedKeys = new Set<string>();
const pausedListeners = new Set<() => void>();

export interface PausedCloudSyncProject {
  fileId: string;
  projectName: string;
}

function pausedStorageKey(): string {
  return `${PAUSED_STORAGE_KEY_PREFIX}${getAuthSession()?.user.userId ?? 'anonymous'}`;
}

function readPausedProjects(): PausedCloudSyncProject[] {
  const key = pausedStorageKey();
  if (unpersistedPausedKeys.has(key)) return [...(memoryPausedByStorageKey.get(key) ?? [])];
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    const projects = Array.isArray(parsed)
      ? parsed.filter(
          (value): value is PausedCloudSyncProject =>
            typeof value === 'object' &&
            value !== null &&
            typeof (value as PausedCloudSyncProject).fileId === 'string' &&
            (value as PausedCloudSyncProject).fileId.length > 0 &&
            typeof (value as PausedCloudSyncProject).projectName === 'string'
        )
      : [];
    memoryPausedByStorageKey.set(key, projects);
    return projects;
  } catch {
    return [...(memoryPausedByStorageKey.get(key) ?? [])];
  }
}

function writePausedProjects(projects: PausedCloudSyncProject[]): void {
  const key = pausedStorageKey();
  memoryPausedByStorageKey.set(key, [...projects]);
  try {
    localStorage.setItem(key, JSON.stringify(projects));
    unpersistedPausedKeys.delete(key);
  } catch {
    // The in-memory list still keeps the project local for the current session.
    unpersistedPausedKeys.add(key);
  }
  for (const listener of pausedListeners) listener();
}

/**
 * The user chose to keep a project on this device only. Unlike the AI-modeling deferral it never
 * resumes on its own. Nothing is unbound or deleted, so resuming continues the same cloud project,
 * and a confirmed cloud deletion still applies to it.
 */
export function pauseProjectCloudSync(fileId: string, projectName: string): void {
  if (!fileId) return;
  const projects = readPausedProjects().filter((project) => project.fileId !== fileId);
  writePausedProjects([...projects, { fileId, projectName }]);
}

export function resumeProjectCloudSync(fileId: string): boolean {
  const projects = readPausedProjects();
  const remaining = projects.filter((project) => project.fileId !== fileId);
  if (remaining.length === projects.length) return false;
  writePausedProjects(remaining);
  return true;
}

/** A project that no longer exists locally keeps no local-only marker. */
export function forgetProjectCloudSyncPause(fileId: string): void {
  resumeProjectCloudSync(fileId);
}

export function isProjectCloudSyncPaused(fileId: string): boolean {
  return Boolean(fileId && readPausedProjects().some((project) => project.fileId === fileId));
}

export function listPausedCloudSyncProjects(): PausedCloudSyncProject[] {
  return readPausedProjects();
}

export function subscribePausedCloudSyncProjects(listener: () => void): () => void {
  pausedListeners.add(listener);
  return () => {
    pausedListeners.delete(listener);
  };
}
