import { useSyncExternalStore } from 'react';
import { createRandomId } from '@ui/utils/randomId';

const STORAGE_KEY = 'innocad-project-conversation-selection-v1';

const listeners = new Set<() => void>();
const newlyCreatedConversationIds = new Set<string>();
let revision = 0;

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

function readSelections(): Record<string, string> {
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown;
    return value && typeof value === 'object' ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeSelections(selections: Record<string, string>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(selections));
  } catch {
    // The in-memory notification still lets the current session switch conversations.
  }
  notify();
}

export function getProjectConversationScopeKey(
  userId: string | null,
  _projectId: number | null,
  fallbackFileId: string | null
): string | null {
  const owner = userId ?? 'anonymous';
  if (fallbackFileId) return `${owner}:project-file:${fallbackFileId}`;
  return null;
}

export function getProjectConversationIdPrefix(fileId: string | null): string | null {
  return fileId ? `web-project-conv:${encodeURIComponent(fileId)}:` : null;
}

export function getActiveProjectConversationId(
  scopeKey: string | null,
  legacyConversationId: string | null
): string | null {
  if (!scopeKey) return legacyConversationId;
  return readSelections()[scopeKey] || legacyConversationId;
}

export function getStoredProjectConversationId(scopeKey: string | null): string | null {
  return scopeKey ? (readSelections()[scopeKey] ?? null) : null;
}

export function isProjectConversationCreatedThisRuntime(conversationId: string): boolean {
  return newlyCreatedConversationIds.has(conversationId);
}

export function selectProjectConversationForCloudDiscovery(
  storedConversationId: string | null,
  remoteConversationIds: readonly string[],
  hasPendingLocalConversation: (conversationId: string) => boolean
): string | null {
  if (
    storedConversationId &&
    (remoteConversationIds.includes(storedConversationId) ||
      isProjectConversationCreatedThisRuntime(storedConversationId) ||
      hasPendingLocalConversation(storedConversationId))
  ) {
    return storedConversationId;
  }
  return remoteConversationIds[0] ?? null;
}

export function setActiveProjectConversationId(
  scopeKey: string | null,
  conversationId: string
): void {
  if (!scopeKey) return;
  const selections = readSelections();
  if (selections[scopeKey] === conversationId) return;
  writeSelections({ ...selections, [scopeKey]: conversationId });
}

export function clearProjectConversationSelection(scopeKey: string | null): void {
  if (!scopeKey) return;
  const selections = readSelections();
  if (!(scopeKey in selections)) return;
  delete selections[scopeKey];
  writeSelections(selections);
}

export function createProjectConversation(scopeKey: string | null, fileId?: string | null): string {
  const prefix = getProjectConversationIdPrefix(fileId ?? null) ?? '';
  const conversationId = `${prefix}${createRandomId()}`;
  newlyCreatedConversationIds.add(conversationId);
  setActiveProjectConversationId(scopeKey, conversationId);
  return conversationId;
}

export function useActiveProjectConversationId(
  scopeKey: string | null,
  legacyConversationId: string | null
): string | null {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return getActiveProjectConversationId(scopeKey, legacyConversationId);
}
