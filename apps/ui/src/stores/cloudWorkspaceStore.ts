/**
 * Lightweight registry that maps stable local identities to cloud metadata.
 *
 * New project-centered callers key bindings by the SCAD project's stable file
 * ID. Legacy unified-workspace callers can still use tab IDs while old cloud
 * rows are being migrated.
 */

import { useSyncExternalStore } from 'react';
import type { CloudProjectBinding } from '../types/cloudProject';
import { getAuthSession, useAuthSession } from './authStore';

type TabId = string;
type ProjectFileId = string;
const STORAGE_KEY_PREFIX = 'innocad-cloud-directory-bindings-v1:';

let bindings: ReadonlyMap<TabId, CloudProjectBinding> = new Map();
let bindingOwners: ReadonlyMap<TabId, string | null> = new Map();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ReadonlyMap<TabId, CloudProjectBinding> {
  return bindings;
}

function currentUserStorageKey(): string | null {
  const userId = currentUserId();
  return userId ? `${STORAGE_KEY_PREFIX}${userId}` : null;
}

function currentUserId(): string | null {
  return getAuthSession()?.user.userId ?? null;
}

function readPersistedBindings(): Record<string, CloudProjectBinding> {
  const key = currentUserStorageKey();
  if (!key) return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown;
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, CloudProjectBinding>)
      : {};
  } catch {
    return {};
  }
}

function persistBinding(binding: CloudProjectBinding): void {
  const key = currentUserStorageKey();
  const clientSyncKey = binding.clientSyncKey?.trim();
  if (!key || !clientSyncKey) return;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        ...readPersistedBindings(),
        [clientSyncKey]: binding,
      })
    );
  } catch {
    // Auto-sync still works for this session when browser storage is unavailable.
  }
}

function removePersistedBinding(clientSyncKey: string | null | undefined): void {
  const key = currentUserStorageKey();
  const normalizedKey = clientSyncKey?.trim();
  if (!key || !normalizedKey) return;
  try {
    const persisted = readPersistedBindings();
    if (!(normalizedKey in persisted)) return;
    delete persisted[normalizedKey];
    localStorage.setItem(key, JSON.stringify(persisted));
  } catch {
    // The in-memory binding is still removed when browser storage is unavailable.
  }
}

// ----------------------------------------------------------------------------
// Imperative API
// ----------------------------------------------------------------------------

export function bindTabToCloudProject(tabId: TabId, binding: CloudProjectBinding): void {
  const next = new Map(bindings);
  const nextOwners = new Map(bindingOwners);
  next.set(tabId, binding);
  nextOwners.set(tabId, currentUserId());
  bindings = next;
  bindingOwners = nextOwners;
  persistBinding(binding);
  notify();
}

export function unbindTabFromCloudProject(tabId: TabId): void {
  if (!bindings.has(tabId)) return;
  const next = new Map(bindings);
  const nextOwners = new Map(bindingOwners);
  next.delete(tabId);
  nextOwners.delete(tabId);
  bindings = next;
  bindingOwners = nextOwners;
  notify();
}

export function updateCloudBinding(tabId: TabId, patch: Partial<CloudProjectBinding>): void {
  const existing = getCloudBinding(tabId);
  if (!existing) return;
  const next = new Map(bindings);
  const updated = { ...existing, ...patch };
  next.set(tabId, updated);
  bindings = next;
  persistBinding(updated);
  notify();
}

export function getCloudBinding(tabId: TabId): CloudProjectBinding | undefined {
  if (bindingOwners.get(tabId) !== currentUserId()) return undefined;
  return bindings.get(tabId);
}

export function restoreCloudBinding(
  tabId: TabId,
  clientSyncKey: string
): CloudProjectBinding | undefined {
  const persisted = readPersistedBindings()[clientSyncKey];
  if (!persisted) return undefined;
  bindTabToCloudProject(tabId, persisted);
  return persisted;
}

export function clearAllCloudBindings(): void {
  if (bindings.size === 0) return;
  bindings = new Map();
  bindingOwners = new Map();
  notify();
}

// ----------------------------------------------------------------------------
// React hooks
// ----------------------------------------------------------------------------

export function useCloudBinding(tabId: TabId | null): CloudProjectBinding | undefined {
  const map = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const userId = useAuthSession()?.user.userId ?? null;
  return tabId && bindingOwners.get(tabId) === userId ? map.get(tabId) : undefined;
}

// ----------------------------------------------------------------------------
// Project-centered aliases
// ----------------------------------------------------------------------------

export function bindProjectToCloud(
  projectFileId: ProjectFileId,
  binding: CloudProjectBinding
): void {
  bindTabToCloudProject(projectFileId, binding);
}

export function unbindProjectFromCloud(projectFileId: ProjectFileId): void {
  const binding = getProjectCloudBinding(projectFileId);
  unbindTabFromCloudProject(projectFileId);
  removePersistedBinding(binding?.clientSyncKey);
}

export function updateProjectCloudBinding(
  projectFileId: ProjectFileId,
  patch: Partial<CloudProjectBinding>
): void {
  updateCloudBinding(projectFileId, patch);
}

export function getProjectCloudBinding(
  projectFileId: ProjectFileId
): CloudProjectBinding | undefined {
  return getCloudBinding(projectFileId);
}

export function restoreProjectCloudBinding(
  projectFileId: ProjectFileId,
  clientSyncKey: string
): CloudProjectBinding | undefined {
  return restoreCloudBinding(projectFileId, clientSyncKey);
}

export function useProjectCloudBinding(
  projectFileId: ProjectFileId | null
): CloudProjectBinding | undefined {
  return useCloudBinding(projectFileId);
}

/** Observe all binding updates; read individual entries through the owner-scoped getter. */
export function useProjectCloudBindingsRevision(): ReadonlyMap<string, CloudProjectBinding> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
