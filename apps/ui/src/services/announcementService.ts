import { isCadApiConfigured } from './cadApiConfig';
import { buildCadRequestUrl } from './cadRequestContext';

export type AnnouncementLevel = 'info' | 'warning' | 'maintenance';

export interface Announcement {
  level: AnnouncementLevel;
  title: string;
  message: string;
  imageUrl: string | null;
  actionLabel: string;
  actionUrl: string;
  updatedAt: string | null;
}

interface AnnouncementEnvelope {
  code?: number;
  data?: { announcement?: Announcement | null } | null;
}

/**
 * Fetch the current site-wide announcement. Public endpoint — no auth needed.
 * Returns null when there is no active announcement or the backend is unreachable;
 * announcements are informational and must never break the app.
 */
export async function fetchAnnouncement(): Promise<Announcement | null> {
  if (!isCadApiConfigured()) return null;
  try {
    const response = await fetch(buildCadRequestUrl('/api/announcement'));
    if (!response.ok) return null;
    const envelope = (await response.json()) as AnnouncementEnvelope;
    const announcement = envelope?.data?.announcement ?? null;
    if (!announcement || typeof announcement.message !== 'string' || !announcement.message) {
      return null;
    }
    const level: AnnouncementLevel =
      announcement.level === 'warning' || announcement.level === 'maintenance'
        ? announcement.level
        : 'info';
    const actionLabel =
      typeof announcement.actionLabel === 'string' ? announcement.actionLabel.trim() : '';
    const actionUrl =
      typeof announcement.actionUrl === 'string' &&
      (announcement.actionUrl.startsWith('https://') ||
        announcement.actionUrl.startsWith('http://'))
        ? announcement.actionUrl
        : '';
    const imageUrl =
      typeof announcement.imageUrl === 'string' &&
      (announcement.imageUrl.startsWith('https://') || announcement.imageUrl.startsWith('http://'))
        ? announcement.imageUrl
        : null;
    return {
      level,
      title: typeof announcement.title === 'string' ? announcement.title.trim() : '',
      message: announcement.message,
      imageUrl,
      actionLabel: actionLabel && actionUrl ? actionLabel : '',
      actionUrl: actionLabel && actionUrl ? actionUrl : '',
      updatedAt: typeof announcement.updatedAt === 'string' ? announcement.updatedAt : null,
    };
  } catch {
    return null;
  }
}
