import { useCallback } from 'react';
import { TbLogin2 } from 'react-icons/tb';
import { Button, Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from './ui';
import { getPlatform } from '../platform';
import { redirectToSsoLogin } from '../auth/redirectToLogin';
import { t } from '../i18n';

interface LoginButtonProps {
  /** Compact (icon-only) variant for cramped toolbars. */
  compact?: boolean;
}

export function LoginButton({ compact = false }: LoginButtonProps) {
  const desktop = getPlatform().capabilities.hasNativeMenu;

  const handleClick = useCallback(() => {
    void redirectToSsoLogin();
  }, []);

  const button = (
    <Button
      data-testid="login-button"
      variant="secondary"
      size="sm"
      onClick={handleClick}
      disabled={desktop}
      aria-label={t('login.login')}
      style={{ gap: 'var(--space-control-gap)' }}
    >
      <TbLogin2 size={14} aria-hidden />
      {compact ? null : <span>{t('login.login')}</span>}
    </Button>
  );

  if (!desktop) return button;

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span style={{ display: 'inline-flex' }}>{button}</span>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('login.desktopComingSoon')}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
