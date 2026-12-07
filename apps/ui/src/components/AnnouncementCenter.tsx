import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { TbBell, TbExternalLink, TbRefresh, TbSpeakerphone, TbX } from 'react-icons/tb';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { fetchAnnouncement, type Announcement } from '../services/announcementService';
import { useI18n } from '../i18n';
import { Button, IconButton } from './ui';
import { useMobileWebBackLayer } from '../hooks/useMobileWebBackNavigation';

const POLL_INTERVAL_MS = 5 * 60_000;

const LEVEL_COLORS: Record<Announcement['level'], string> = {
  info: 'var(--color-info)',
  warning: 'var(--color-warning)',
  maintenance: 'var(--color-error)',
};

const LEVEL_LABEL_KEYS = {
  info: 'announcement.levelInfo',
  warning: 'announcement.levelWarning',
  maintenance: 'announcement.levelMaintenance',
} as const;

interface AnnouncementCenterProps {
  onOpen?: () => void;
}

/** Permanent announcement entry for the CAD toolbar with a periodically refreshed detail view. */
export function AnnouncementCenter({ onOpen }: AnnouncementCenterProps = {}) {
  const { locale, t } = useI18n();
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [loading, setLoading] = useState(true);
  const [isOpen, setIsOpen] = useState(false);
  useMobileWebBackLayer(isOpen, () => setIsOpen(false));

  const load = useCallback(async (showLoading: boolean) => {
    if (showLoading) setLoading(true);
    const result = await fetchAnnouncement();
    setAnnouncement(result);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load(true);
    const timer = window.setInterval(() => void load(false), POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!isOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [isOpen]);

  const open = () => {
    onOpen?.();
    setIsOpen(true);
    void load(true);
  };
  const accent = announcement ? LEVEL_COLORS[announcement.level] : 'var(--text-tertiary)';

  return (
    <>
      <Button
        data-testid="announcement-button"
        variant="secondary"
        isActive={isOpen}
        onClick={open}
        size="sm"
        className="relative px-2 py-1 text-xs"
        aria-haspopup="dialog"
        aria-label={t('announcement.buttonLabel')}
        title={t('announcement.buttonLabel')}
        aria-expanded={isOpen}
      >
        <span className="inline-flex items-center gap-1.5">
          <span className="relative inline-flex">
            <TbBell size={14} />
            {announcement ? (
              <span
                data-testid="announcement-active-indicator"
                className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full ring-1 ring-[var(--bg-secondary)]"
                style={{ backgroundColor: accent }}
              />
            ) : null}
          </span>
          <span className="workspace-header-optional-label">{t('announcement.buttonLabel')}</span>
        </span>
      </Button>

      {isOpen
        ? createPortal(
            <div
              className="fixed inset-0 z-[100] flex items-center justify-center px-4 py-8"
              style={{ backgroundColor: 'rgba(0, 0, 0, 0.56)', backdropFilter: 'blur(5px)' }}
              onMouseDown={(event) => {
                if (event.currentTarget === event.target) setIsOpen(false);
              }}
            >
              <section
                role="dialog"
                aria-modal="true"
                aria-labelledby="announcement-dialog-title"
                data-testid="announcement-dialog"
                className="flex max-h-[min(82vh,720px)] w-full max-w-2xl flex-col overflow-hidden rounded-xl shadow-2xl"
                style={{
                  backgroundColor: 'var(--bg-secondary)',
                  border: '1px solid var(--border-primary)',
                  color: 'var(--text-primary)',
                }}
              >
                <header
                  className="flex shrink-0 items-center justify-between gap-4 px-5 py-3.5"
                  style={{ borderBottom: '1px solid var(--border-subtle)' }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <TbSpeakerphone size={17} style={{ color: accent }} />
                    <div className="min-w-0">
                      <h2 id="announcement-dialog-title" className="m-0 text-sm font-semibold">
                        {t('announcement.dialogTitle')}
                      </h2>
                      <p
                        className="m-0 mt-0.5 text-[11px]"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        {announcement?.updatedAt
                          ? t('announcement.updatedAt', {
                              time: new Intl.DateTimeFormat(locale, {
                                dateStyle: 'medium',
                                timeStyle: 'short',
                              }).format(new Date(announcement.updatedAt)),
                            })
                          : t('announcement.liveStatus')}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <IconButton
                      size="sm"
                      title={t('common.refresh')}
                      aria-label={t('common.refresh')}
                      disabled={loading}
                      onClick={() => void load(true)}
                    >
                      <TbRefresh size={15} className={loading ? 'animate-spin' : ''} />
                    </IconButton>
                    <IconButton
                      size="sm"
                      title={t('common.close')}
                      aria-label={t('common.close')}
                      onClick={() => setIsOpen(false)}
                    >
                      <TbX size={16} />
                    </IconButton>
                  </div>
                </header>

                <div className="min-h-0 flex-1 overflow-y-auto">
                  {loading && !announcement ? (
                    <div
                      className="flex min-h-64 items-center justify-center gap-2 text-sm"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                      {t('announcement.loading')}
                    </div>
                  ) : announcement ? (
                    <article>
                      {announcement.imageUrl ? (
                        <div
                          className="relative aspect-[16/7] w-full overflow-hidden"
                          style={{ backgroundColor: 'var(--bg-primary)' }}
                        >
                          <img
                            src={announcement.imageUrl}
                            alt={announcement.title || t('announcement.imageAlt')}
                            className="h-full w-full object-contain object-center"
                          />
                        </div>
                      ) : null}
                      <div className="px-6 pb-6 pt-5 sm:px-8 sm:pb-8">
                        <span
                          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                          style={{
                            color: accent,
                            backgroundColor: `color-mix(in srgb, ${accent} 12%, transparent)`,
                            border: `1px solid color-mix(in srgb, ${accent} 35%, var(--border-primary))`,
                          }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: accent }}
                          />
                          {t(LEVEL_LABEL_KEYS[announcement.level])}
                        </span>
                        <h3
                          className="mb-3 mt-4 text-xl font-semibold leading-tight"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {announcement.title || t('announcement.defaultTitle')}
                        </h3>
                        <div
                          className="announcement-markdown text-sm leading-7"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            skipHtml
                            components={{
                              a: ({ children, ...props }) => (
                                <a {...props} target="_blank" rel="noreferrer">
                                  {children}
                                </a>
                              ),
                              img: () => null,
                            }}
                          >
                            {announcement.message}
                          </ReactMarkdown>
                        </div>
                        {announcement.actionLabel && announcement.actionUrl ? (
                          <a
                            data-testid="announcement-action"
                            href={announcement.actionUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-6 inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors"
                            style={{
                              backgroundColor: 'var(--accent-primary)',
                              color: 'var(--text-inverse)',
                            }}
                          >
                            {announcement.actionLabel}
                            <TbExternalLink size={13} />
                          </a>
                        ) : null}
                      </div>
                    </article>
                  ) : (
                    <div className="flex min-h-72 flex-col items-center justify-center px-8 text-center">
                      <div
                        className="mb-4 flex h-12 w-12 items-center justify-center rounded-full"
                        style={{
                          color: 'var(--text-tertiary)',
                          backgroundColor: 'var(--bg-primary)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        <TbBell size={21} />
                      </div>
                      <h3 className="m-0 text-base font-semibold">
                        {t('announcement.emptyTitle')}
                      </h3>
                      <p
                        className="mb-0 mt-2 max-w-sm text-sm leading-6"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        {t('announcement.emptyDescription')}
                      </p>
                    </div>
                  )}
                </div>
              </section>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
