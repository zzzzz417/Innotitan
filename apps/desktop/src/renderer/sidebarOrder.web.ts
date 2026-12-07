const SIDEBAR_ORDER_STORAGE_KEY = 'innocad-sidebar-orders-v1';

interface SidebarOrderStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type SidebarOrders = Record<string, string[]>;

function getBrowserStorage(): SidebarOrderStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readAllOrders(storage: SidebarOrderStorage | null): SidebarOrders {
  if (!storage) return {};
  try {
    const parsed = JSON.parse(storage.getItem(SIDEBAR_ORDER_STORAGE_KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const orders: SidebarOrders = {};
    for (const [scopeKey, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      orders[scopeKey] = value.filter((id): id is string => typeof id === 'string');
    }
    return orders;
  } catch {
    return {};
  }
}

export function reconcileSidebarOrder(
  availableIds: readonly string[],
  preferredIds: readonly string[]
): string[] {
  const available = new Set(availableIds);
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const id of preferredIds) {
    if (!available.has(id) || seen.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }

  for (const id of availableIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }

  return ordered;
}

export function moveSidebarOrder(
  orderedIds: readonly string[],
  activeId: string,
  overId: string
): string[] {
  const fromIndex = orderedIds.indexOf(activeId);
  const toIndex = orderedIds.indexOf(overId);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return [...orderedIds];

  const next = [...orderedIds];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function readSidebarOrder(
  scopeKey: string,
  storage: SidebarOrderStorage | null = getBrowserStorage()
): string[] {
  return readAllOrders(storage)[scopeKey] ?? [];
}

export function writeSidebarOrder(
  scopeKey: string,
  orderedIds: readonly string[],
  storage: SidebarOrderStorage | null = getBrowserStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(
      SIDEBAR_ORDER_STORAGE_KEY,
      JSON.stringify({
        ...readAllOrders(storage),
        [scopeKey]: [...orderedIds],
      })
    );
  } catch {
    // Drag sorting still works for the current session when storage is unavailable.
  }
}

export function deleteSidebarOrder(
  scopeKey: string,
  storage: SidebarOrderStorage | null = getBrowserStorage()
): void {
  if (!storage) return;
  try {
    const orders = readAllOrders(storage);
    if (!(scopeKey in orders)) return;
    delete orders[scopeKey];
    storage.setItem(SIDEBAR_ORDER_STORAGE_KEY, JSON.stringify(orders));
  } catch {
    // Ordering is optional local UI state.
  }
}

export function removeSidebarOrderItem(
  scopeKey: string,
  itemId: string,
  storage: SidebarOrderStorage | null = getBrowserStorage()
): void {
  if (!storage) return;
  const current = readSidebarOrder(scopeKey, storage);
  if (!current.includes(itemId)) return;
  writeSidebarOrder(
    scopeKey,
    current.filter((id) => id !== itemId),
    storage
  );
}
