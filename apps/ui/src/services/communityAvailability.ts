import { useEffect, useSyncExternalStore } from 'react';
import { z } from 'zod';

/**
 * Admin-controlled global switch for every community entry point. The last known value is
 * remembered per browser so entries do not flash in or out on the next visit; until the first
 * answer arrives (or when the request fails) the community stays open, matching the behavior
 * before the switch existed.
 */
const STORAGE_KEY = 'innocad.community.enabled';
const availabilitySchema = z.object({ enabled: z.boolean() });

function readCached(): boolean | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'true' ? true : value === 'false' ? false : null;
  } catch {
    return null;
  }
}

let enabled: boolean | null = readCached();
let request: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

function publish(value: boolean) {
  enabled = value;
  try {
    window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // Storage is a convenience only; the in-memory value still applies.
  }
  for (const listener of listeners) listener();
}

export async function fetchCommunityAvailability(): Promise<boolean> {
  const { apiRequest } = await import('./apiClient');
  const response = await apiRequest<unknown>('/api/community/availability', {
    method: 'GET',
    anonymous: true,
  });
  return availabilitySchema.parse(response).enabled;
}

/** Fetches once per page load; later callers share the same request. */
export function refreshCommunityAvailability(): Promise<boolean> {
  request ??= fetchCommunityAvailability()
    .then((value) => {
      publish(value);
      return value;
    })
    .catch(() => {
      if (enabled === null) publish(true);
      return enabled ?? true;
    });
  return request;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `null` means no answer is known yet (first visit, request still in flight). */
export function useCommunityAvailabilityState(): boolean | null {
  const value = useSyncExternalStore(subscribe, () => enabled);
  useEffect(() => {
    void refreshCommunityAvailability();
  }, []);
  return value;
}

/** Entry points treat an unknown state as open to preserve the existing presentation. */
export function useCommunityEnabled(): boolean {
  return useCommunityAvailabilityState() ?? true;
}

/** Test-only reset of the module-level cache. */
export function resetCommunityAvailabilityForTests() {
  enabled = readCached();
  request = null;
  listeners.clear();
}
