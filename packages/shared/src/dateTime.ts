const UTC_PLUS_8_TIME_ZONE = 'Asia/Shanghai';

/**
 * Format an instant in UTC+8 with minute precision.
 *
 * Returns null for missing or invalid values so each surface can supply its own
 * localized empty-state label.
 */
export function formatUtc8Minute(
  value: string | number | Date | null | undefined,
  locale?: string
): string | null {
  if (value === null || value === undefined || value === '') return null;
  const date =
    value instanceof Date
      ? value
      : new Date(
          typeof value === 'number' && Math.abs(value) < 100_000_000_000 ? value * 1000 : value
        );
  if (Number.isNaN(date.getTime())) return null;

  return new Intl.DateTimeFormat(locale, {
    timeZone: UTC_PLUS_8_TIME_ZONE,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}
