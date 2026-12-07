import { CommunityAnnouncement } from './CommunityAnnouncement';
import { useCommunitySiteConfig } from './CommunitySiteConfigContext';
import { Fragment, type FormEvent, type ReactNode, type RefObject } from 'react';
import {
  TbArrowUpRight,
  TbBookmark,
  TbBox,
  TbHeart,
  TbHome,
  TbPlus,
  TbSearch,
  TbMoon,
  TbSun,
  TbUpload,
} from 'react-icons/tb';
import { BrandLogo } from './BrandLogo';
import { LoginButton } from './LoginButton';
import { Button, Input } from './ui';
import { useAuthSession } from '../stores/authStore';
import { useTheme } from '../contexts/ThemeContext';
import { isLightTheme } from '../themes';
import { CommunityPublishEntry } from './CommunityPublishEntry';
import { CommunityBrandFooter } from './CommunityBrandFooter';

export type CommunityLibrary = 'discover' | 'all' | 'favorites' | 'liked' | 'my';

export function CommunityLayout({
  active,
  onSelect,
  query,
  onQuery,
  onSearch,
  children,
  scrollRef,
}: {
  active: CommunityLibrary;
  onSelect: (library: CommunityLibrary) => void;
  query: string;
  onQuery: (query: string) => void;
  onSearch: (event: FormEvent) => void;
  children: ReactNode;
  scrollRef?: RefObject<HTMLDivElement>;
}) {
  const config = useCommunitySiteConfig();
  const session = useAuthSession();
  const { theme, updateTheme } = useTheme();
  const light = isLightTheme(theme);
  const items = [
    ['discover', '发现模型', TbHome],
    ['all', '全部模型', TbBox],
    ['favorites', '我的收藏', TbBookmark],
    ['liked', '我喜欢的', TbHeart],
    ['my', '我的发布', TbUpload],
  ] as const;
  return (
    <div className="community-page community-shell">
      <aside className="community-sidebar">
        <a className="community-sidebar-brand" href="/" aria-label="返回 InnoStudio">
          <BrandLogo compact />
          <span>模型社区</span>
        </a>
        <nav className="community-navigation" aria-label="社区导航">
          {items.map(([value, label, Icon], index) => (
            <Fragment key={value}>
              {index === 2 ? <span className="community-navigation-label">我的空间</span> : null}
              <Button
                variant="ghost"
                className={`community-navigation-item ${active === value ? 'is-current' : ''} ${index === 2 ? 'community-navigation-personal' : ''}`}
                aria-pressed={active === value}
                onClick={() => onSelect(value)}
              >
                <Icon size={19} aria-hidden />
                <span>{label}</span>
              </Button>
            </Fragment>
          ))}
        </nav>
        <div className="community-sidebar-bottom">
          <a href="/" className="community-create-link">
            <TbPlus size={18} aria-hidden />
            <span>{config.hero.actionLabel}</span>
            <TbArrowUpRight size={15} aria-hidden />
          </a>
          <a href="/" className="community-workspace-link">
            <TbArrowUpRight size={15} aria-hidden />
            <span>返回工作台</span>
          </a>
        </div>
      </aside>
      <header className="community-topbar">
        <a href="/" className="community-mobile-brand" aria-label="InnoStudio 工作台">
          <BrandLogo compact />
        </a>
        <form onSubmit={onSearch} role="search" className="community-search">
          <TbSearch size={20} aria-hidden />
          <Input
            aria-label="搜索社区模型"
            value={query}
            maxLength={200}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="搜索模型、作者或标签"
          />
          <Button type="submit" size="sm" variant="ghost">
            搜索
          </Button>
        </form>
        <a href="/" className="community-create-link community-create-header">
          <TbPlus size={16} aria-hidden />
          <span>{config.hero.actionLabel}</span>
        </a>
        <div className="community-header-publish">
          <CommunityPublishEntry />
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="community-theme-control"
          aria-label="切换明暗主题"
          title={light ? '切换到深色主题' : '切换到浅色主题'}
          onClick={() => updateTheme(light ? 'solarized-dark' : 'ai-studio-light')}
        >
          {light ? <TbMoon size={19} aria-hidden /> : <TbSun size={19} aria-hidden />}
        </Button>
        <div className="community-user-control">
          {session ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="community-account-avatar"
              title={session.user.username}
              aria-label={`创作者个人空间：${session.user.username}`}
              onClick={() => onSelect('my')}
            >
              {session.user.username?.slice(0, 1).toUpperCase() || 'U'}
            </Button>
          ) : (
            <LoginButton compact />
          )}
        </div>
      </header>
      <div
        ref={scrollRef}
        data-testid="community-scroll-container"
        className="community-content-scroll"
      >
        <CommunityAnnouncement />
        {children}
        <div className="community-shell-footer">
          {config.footer.enabled ? <CommunityBrandFooter config={config.footer} /> : null}
        </div>
      </div>
    </div>
  );
}
