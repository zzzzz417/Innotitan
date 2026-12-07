const MS_PER_DAY = 24 * 60 * 60 * 1000;

const STREAMING_RECOVERY_MESSAGE_ID_PREFIX = 'streaming-recovery:';

export function conversationLastMessageTime(messagesJson: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(messagesJson) as unknown;
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  for (let index = parsed.length - 1; index >= 0; index -= 1) {
    const message = parsed[index];
    if (typeof message !== 'object' || message === null) continue;
    const record = message as Record<string, unknown>;
    if (
      typeof record.id === 'string' &&
      record.id.startsWith(STREAMING_RECOVERY_MESSAGE_ID_PREFIX)
    ) {
      continue;
    }
    const timestamp = record.timestamp;
    if (typeof timestamp !== 'number' && typeof timestamp !== 'string') continue;
    const date = new Date(timestamp);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }

  return null;
}

function toLocalCalendarDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY;
}

function formatClockTime(date: Date, locale: 'zh-CN' | 'en'): string {
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

export function formatConversationTimestamp(
  timestamp: number | string,
  locale: 'zh-CN' | 'en',
  now: Date = new Date()
): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return String(timestamp);

  const clockTime = formatClockTime(date, locale);
  const calendarDayDifference = toLocalCalendarDay(now) - toLocalCalendarDay(date);

  if (calendarDayDifference === 0) return clockTime;

  if (calendarDayDifference === 1) {
    return `${locale === 'zh-CN' ? '昨天' : 'Yesterday'} ${clockTime}`;
  }

  if (calendarDayDifference > 1 && calendarDayDifference < 7) {
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(date);
    return `${weekday} ${clockTime}`;
  }

  if (locale === 'zh-CN') {
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${clockTime}`;
  }

  const calendarDate = new Intl.DateTimeFormat('en', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
  return `${calendarDate}, ${clockTime}`;
}
