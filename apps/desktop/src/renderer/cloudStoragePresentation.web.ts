export function formatCloudStorageBytes(bytes: number): string {
  const normalized = Math.max(0, Math.trunc(bytes));
  if (normalized < 1024) return `${normalized} B`;

  const units = ['KB', 'MB', 'GB'] as const;
  let value = normalized / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  const precision = value >= 10 || Number.isInteger(value) ? 0 : 1;
  return `${value.toFixed(precision)} ${units[unitIndex]}`;
}

export function cloudStorageUsagePercent(usedBytes: number, quotaBytes: number): number {
  if (quotaBytes <= 0) return 0;
  return Math.min(100, Math.max(0, (usedBytes / quotaBytes) * 100));
}

export function cloudStorageBreakdownPercent(
  mysqlBytes: number,
  ossBytes: number,
  quotaBytes: number
): { mysql: number; oss: number } {
  const mysql = cloudStorageUsagePercent(mysqlBytes, quotaBytes);
  const oss = Math.min(Math.max(0, 100 - mysql), cloudStorageUsagePercent(ossBytes, quotaBytes));
  return { mysql, oss };
}

export function shouldShowCloudStorageUsage<T extends { limitEnabled: boolean }>(
  usage: T | null | undefined
): usage is T {
  return usage?.limitEnabled === true;
}
