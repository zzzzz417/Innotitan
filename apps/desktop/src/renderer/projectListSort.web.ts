/** `custom` is the user's own drag order; dragging in any other mode switches to it. */
export type ProjectSortMode = 'name' | 'created' | 'updated' | 'custom';
export type ProjectSortDirection = 'asc' | 'desc';

export interface ProjectSortEntry {
  id: string;
  path: string;
  name: string;
  /** Server creation time, or local first sighting before the first upload. */
  createdAt: number;
  /** Latest local content-change timestamp used by the modification-time sort. */
  updatedAt: number;
  /** Position in the user's persisted custom (drag) order; also the stable tie-breaker. */
  fallbackIndex: number;
  /** Position in the local project list, which follows local creation order. */
  insertionIndex: number;
}

export interface ProjectSortMetadata {
  /** Resolved creation time; server timestamps always take precedence. */
  createdAt: number;
  /** When this browser first listed the project; the creation time for local-only projects. */
  firstSeenAt?: number;
  updatedAt: number;
  signature: string;
  clockVersion?: 2 | 3;
  remoteCreatedAt?: number;
  remoteUpdatedAt?: number;
  localUpdatedAt?: number;
}

interface SortStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface StoredSortState {
  modes?: Record<string, ProjectSortMode>;
  directions?: Record<string, Partial<Record<ProjectSortMode, ProjectSortDirection>>>;
  metadata?: Record<string, Record<string, ProjectSortMetadata>>;
}

const SORT_STORAGE_KEY = 'innocad-project-list-sort-v1';
const DEFAULT_SORT_MODE: ProjectSortMode = 'updated';
const DEFAULT_SORT_DIRECTIONS: Record<ProjectSortMode, ProjectSortDirection> = {
  name: 'asc',
  created: 'asc',
  updated: 'desc',
  custom: 'asc',
};
const VALID_SORT_MODES = new Set<ProjectSortMode>(['name', 'created', 'updated', 'custom']);
const VALID_SORT_DIRECTIONS = new Set<ProjectSortDirection>(['asc', 'desc']);

export const PROJECT_SORT_OPTIONS: ReadonlyArray<{
  mode: ProjectSortMode;
  direction: ProjectSortDirection;
  label: string;
}> = [
  { mode: 'name', direction: 'asc', label: '字母顺序 · 升序' },
  { mode: 'name', direction: 'desc', label: '字母顺序 · 降序' },
  { mode: 'created', direction: 'asc', label: '创建时间 · 升序' },
  { mode: 'created', direction: 'desc', label: '创建时间 · 降序' },
  { mode: 'updated', direction: 'asc', label: '更新时间 · 最早优先' },
  { mode: 'updated', direction: 'desc', label: '更新时间 · 最近优先' },
  { mode: 'custom', direction: 'asc', label: '自定义排序' },
];

function getBrowserStorage(): SortStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readState(storage: SortStorage | null): StoredSortState {
  if (!storage) return {};
  try {
    const parsed = JSON.parse(storage.getItem(SORT_STORAGE_KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const candidate = parsed as StoredSortState;
    return {
      modes: candidate.modes && typeof candidate.modes === 'object' ? candidate.modes : {},
      directions:
        candidate.directions && typeof candidate.directions === 'object'
          ? candidate.directions
          : {},
      metadata:
        candidate.metadata && typeof candidate.metadata === 'object' ? candidate.metadata : {},
    };
  } catch {
    return {};
  }
}

function writeState(storage: SortStorage | null, state: StoredSortState): void {
  if (!storage) return;
  try {
    storage.setItem(SORT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // The current session still uses the selected mode when browser storage is unavailable.
  }
}

export function readProjectSortMode(
  scopeKey: string,
  storage: SortStorage | null = getBrowserStorage()
): ProjectSortMode {
  const mode = readState(storage).modes?.[scopeKey];
  return mode && VALID_SORT_MODES.has(mode) ? mode : DEFAULT_SORT_MODE;
}

export function writeProjectSortMode(
  scopeKey: string,
  mode: ProjectSortMode,
  storage: SortStorage | null = getBrowserStorage()
): void {
  const state = readState(storage);
  writeState(storage, {
    ...state,
    modes: {
      ...state.modes,
      [scopeKey]: mode,
    },
  });
}

export function getDefaultProjectSortDirection(mode: ProjectSortMode): ProjectSortDirection {
  return DEFAULT_SORT_DIRECTIONS[mode];
}

export function readProjectSortDirection(
  scopeKey: string,
  mode: ProjectSortMode,
  storage: SortStorage | null = getBrowserStorage()
): ProjectSortDirection {
  const direction = readState(storage).directions?.[scopeKey]?.[mode];
  return direction && VALID_SORT_DIRECTIONS.has(direction)
    ? direction
    : getDefaultProjectSortDirection(mode);
}

export function writeProjectSortDirection(
  scopeKey: string,
  mode: ProjectSortMode,
  direction: ProjectSortDirection,
  storage: SortStorage | null = getBrowserStorage()
): void {
  const state = readState(storage);
  writeState(storage, {
    ...state,
    directions: {
      ...state.directions,
      [scopeKey]: {
        ...state.directions?.[scopeKey],
        [mode]: direction,
      },
    },
  });
}

export function hashProjectContent(content: string): string {
  let hash = 2166136261;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${content.length}:${(hash >>> 0).toString(16)}`;
}

export function reconcileProjectSortMetadata(
  scopeKey: string,
  entries: readonly {
    id: string;
    signature: string;
    remoteCreatedAt?: number;
    remoteUpdatedAt?: number;
    localUpdatedAt?: number;
    hasLocalChanges?: boolean;
  }[],
  now = Date.now(),
  storage: SortStorage | null = getBrowserStorage()
): Record<string, ProjectSortMetadata> {
  const state = readState(storage);
  const previous = state.metadata?.[scopeKey] ?? {};
  const next: Record<string, ProjectSortMetadata> = { ...previous };
  let changed = false;

  for (const entry of entries) {
    const existing = previous[entry.id];
    const timestamp = (value: number | undefined) =>
      Number.isFinite(value) && value! > 0 ? value! : 0;
    const remoteCreatedAt =
      timestamp(entry.remoteCreatedAt) || timestamp(existing?.remoteCreatedAt);
    const remoteUpdatedAt =
      timestamp(entry.remoteUpdatedAt) || timestamp(existing?.remoteUpdatedAt);
    const firstSeenAt = timestamp(existing?.firstSeenAt) || now;
    const pending = entry.hasLocalChanges ?? Boolean(timestamp(entry.localUpdatedAt));
    // Local edit clocks are provisional. Acknowledgement replaces them, including
    // dates made by a device whose clock was ahead of the database clock.
    const localUpdatedAt = pending
      ? Math.max(
          timestamp(entry.localUpdatedAt),
          existing?.clockVersion === 3 ? timestamp(existing.localUpdatedAt) : 0
        )
      : 0;
    const updated: ProjectSortMetadata = {
      createdAt: resolveProjectCreatedAt(remoteCreatedAt, firstSeenAt),
      firstSeenAt,
      updatedAt: Math.max(remoteUpdatedAt, localUpdatedAt),
      signature: entry.signature,
      clockVersion: 3 as const,
      remoteCreatedAt,
      remoteUpdatedAt,
      localUpdatedAt,
    };
    if (!existing || JSON.stringify(existing) !== JSON.stringify(updated)) {
      next[entry.id] = updated;
      changed = true;
    }
  }

  if (changed) {
    writeState(storage, {
      ...state,
      metadata: {
        ...state.metadata,
        [scopeKey]: next,
      },
    });
  }
  return next;
}

export function markProjectSortMetadataUpdated(
  scopeKey: string,
  projectId: string,
  now = Date.now(),
  storage: SortStorage | null = getBrowserStorage()
): Record<string, ProjectSortMetadata> {
  const state = readState(storage);
  const current = state.metadata?.[scopeKey] ?? {};
  const existing = current[projectId];
  const next = {
    ...current,
    [projectId]: {
      ...existing,
      clockVersion: 3 as const,
      createdAt: existing?.createdAt ?? 0,
      updatedAt: Math.max(now, existing?.remoteUpdatedAt ?? 0),
      localUpdatedAt: now,
      signature: existing?.signature ?? '',
    },
  };
  writeState(storage, {
    ...state,
    metadata: {
      ...state.metadata,
      [scopeKey]: next,
    },
  });
  return next;
}

/**
 * Use the same creation clock on every device. Local first sighting is provisional only.
 */
export function resolveProjectCreatedAt(
  remoteCreatedAt: number | undefined,
  firstSeenAt: number | undefined
): number {
  const known = [remoteCreatedAt, firstSeenAt].filter(
    (value): value is number => Number.isFinite(value) && value! > 0
  );
  return known[0] ?? 0;
}

export function sortProjectEntries(
  entries: readonly ProjectSortEntry[],
  mode: ProjectSortMode,
  direction: ProjectSortDirection = getDefaultProjectSortDirection(mode)
): ProjectSortEntry[] {
  return [...entries].sort((left, right) => {
    if (mode === 'custom') return left.fallbackIndex - right.fallbackIndex;
    if (mode === 'created') {
      // Equal times (e.g. projects first seen together) fall back to local creation order,
      // which flips with the direction so ascending and descending are true reverses.
      const difference =
        left.createdAt - right.createdAt || left.insertionIndex - right.insertionIndex;
      return (
        (direction === 'asc' ? difference : -difference) || left.fallbackIndex - right.fallbackIndex
      );
    }
    if (mode === 'name') {
      const nameDifference = left.name.localeCompare(right.name, 'zh-CN', {
        sensitivity: 'base',
      });
      return (
        (direction === 'asc' ? nameDifference : -nameDifference) ||
        left.fallbackIndex - right.fallbackIndex
      );
    }

    const timeDifference = left.updatedAt - right.updatedAt;
    return (
      (direction === 'asc' ? timeDifference : -timeDifference) ||
      left.fallbackIndex - right.fallbackIndex
    );
  });
}

export function getDefaultProjectSortMode(): ProjectSortMode {
  return DEFAULT_SORT_MODE;
}
