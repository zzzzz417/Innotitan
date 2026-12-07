import { TbArrowUpRight, TbBell } from 'react-icons/tb';
import { useCommunitySiteConfig } from './CommunitySiteConfigContext';
export function CommunityAnnouncement() {
  const { announcement } = useCommunitySiteConfig();
  if (!announcement.enabled) return null;
  return (
    <section
      className={`community-announcement community-announcement-${announcement.level}`}
      aria-label="社区公告"
    >
      <TbBell size={18} aria-hidden />
      <div className="community-announcement-copy">
        {announcement.title && <strong>{announcement.title}</strong>}
        {announcement.message && <p>{announcement.message}</p>}
        {announcement.imageUrl && (
          <img src={announcement.imageUrl} alt={announcement.title || '社区公告'} loading="lazy" />
        )}
      </div>
      {announcement.actionUrl && announcement.actionLabel && (
        <a href={announcement.actionUrl} target="_blank" rel="noopener noreferrer">
          {announcement.actionLabel}
          <TbArrowUpRight size={15} aria-hidden />
        </a>
      )}
    </section>
  );
}
