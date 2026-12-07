import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { TbChevronRight, TbCoin, TbLogout, TbUserCircle } from 'react-icons/tb';
import { useAuthSession } from '../stores/authStore';
import { terminateAuthSession } from '../auth/authTermination';
import { Text } from './ui';
import { notifySuccess } from '../utils/notifications';
import { t } from '../i18n';
import { UserAccountDialog } from './UserAccountDialog';
import { MobileUserAccountDialog } from './MobileUserAccountDialog';
import { BILLING_REQUIRED_EVENT } from '../services/billingEvents';
import { getBillingAccount } from '../services/billingService';
import { isCadApiConfigured } from '../services/cadApiConfig';
import { UserAvatarContent } from './UserAvatarContent';
import { useMobileWebBackLayer } from '../hooks/useMobileWebBackNavigation';

interface UserMenuProps {
  mobileDrawerMode?: boolean;
  onOpenPreferences?: () => void;
  onOpenAccount?: () => void;
  accountOpen?: boolean;
  accountFocusRedemption?: boolean;
  onAccountOpenChange?: (open: boolean) => void;
}

export function UserMenu({
  mobileDrawerMode = false,
  onOpenPreferences,
  onOpenAccount,
  accountOpen,
  accountFocusRedemption = false,
  onAccountOpenChange,
}: UserMenuProps) {
  const session = useAuthSession();
  const [open, setOpen] = useState(false);
  const [uncontrolledAccountOpen, setUncontrolledAccountOpen] = useState(false);
  const [focusRedemption, setFocusRedemption] = useState(false);
  const [availableCredits, setAvailableCredits] = useState<number | null>(null);
  const [menuPosition, setMenuPosition] = useState({ left: 0, top: 0 });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const isAccountOpen = accountOpen ?? uncontrolledAccountOpen;
  const shouldFocusRedemption = accountFocusRedemption || focusRedemption;

  const setAccountDialogOpen = useCallback(
    (nextOpen: boolean) => {
      setUncontrolledAccountOpen(nextOpen);
      onAccountOpenChange?.(nextOpen);
    },
    [onAccountOpenChange]
  );

  useEffect(() => {
    if (!open || !session || !isCadApiConfigured()) return;
    let cancelled = false;
    getBillingAccount()
      .then((account) => {
        if (!cancelled) setAvailableCredits(account.balance.availableCredits);
      })
      .catch(() => {
        // Balance in the menu is best-effort; keep the last known value on failure.
      });
    return () => {
      cancelled = true;
    };
  }, [open, session]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;

    const updateMenuPosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;

      const rect = trigger.getBoundingClientRect();
      if (!mobileDrawerMode) {
        setMenuPosition({
          left: Math.max(8, rect.right - 220),
          top: rect.bottom + 4,
        });
        return;
      }

      const menuWidth = menuRef.current?.offsetWidth || 220;
      const menuHeight = menuRef.current?.offsetHeight || 148;
      const viewportMargin = 8;
      const gap = 4;
      const belowTop = rect.bottom + gap;
      const aboveTop = rect.top - gap - menuHeight;
      setMenuPosition({
        left: Math.min(
          Math.max(viewportMargin, rect.right - menuWidth),
          Math.max(viewportMargin, window.innerWidth - menuWidth - viewportMargin)
        ),
        top:
          belowTop + menuHeight <= window.innerHeight - viewportMargin
            ? belowTop
            : Math.max(viewportMargin, aboveTop),
      });
    };

    updateMenuPosition();
    window.addEventListener('resize', updateMenuPosition);
    window.addEventListener('scroll', updateMenuPosition, true);
    return () => {
      window.removeEventListener('resize', updateMenuPosition);
      window.removeEventListener('scroll', updateMenuPosition, true);
    };
  }, [mobileDrawerMode, open]);

  useEffect(() => {
    const handleBillingRequired = () => {
      setOpen(false);
      setFocusRedemption(true);
      setAccountDialogOpen(true);
    };
    window.addEventListener(BILLING_REQUIRED_EVENT, handleBillingRequired);
    return () => window.removeEventListener(BILLING_REQUIRED_EVENT, handleBillingRequired);
  }, [setAccountDialogOpen]);

  const handleLogout = useCallback(() => {
    setOpen(false);
    notifySuccess(t('userMenu.logoutSuccess'));
    void terminateAuthSession({ reason: 'manual', revokeRemote: true });
  }, []);

  const handleOpenAccount = useCallback(() => {
    setOpen(false);
    onOpenAccount?.();
    setFocusRedemption(false);
    setAccountDialogOpen(true);
  }, [onOpenAccount, setAccountDialogOpen]);

  useMobileWebBackLayer(mobileDrawerMode && open, () => setOpen(false));

  if (!session) return null;

  const displayName =
    session.user.nickname?.trim() ||
    session.user.username ||
    t('userMenu.defaultUser', { id: session.user.userId });
  const identityLabel = session.user.email?.trim() || session.user.phone?.trim() || '';
  const initials = (displayName.match(/\p{L}|\p{N}/u)?.[0] ?? 'U').toUpperCase();

  return (
    <>
      <div
        ref={rootRef}
        className={mobileDrawerMode ? 'mobile-user-menu' : undefined}
        style={{ position: 'relative' }}
      >
        {/* eslint-disable-next-line no-restricted-syntax -- avatar trigger has a custom layout (round avatar + name) and bespoke padding; <Button> doesn't fit */}
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          title={displayName}
          aria-label={displayName}
          className={mobileDrawerMode ? 'mobile-user-menu__trigger' : undefined}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: mobileDrawerMode ? 'flex-start' : 'center',
            padding: 2,
            borderRadius: 'var(--radius-full)',
            backgroundColor: 'transparent',
            border: 'none',
            boxShadow: open ? '0 0 0 2px var(--accent-primary)' : 'none',
            color: 'var(--text-primary)',
            cursor: 'pointer',
            transition: 'box-shadow 120ms',
          }}
        >
          <span
            aria-hidden
            className={mobileDrawerMode ? 'mobile-user-menu__avatar' : undefined}
            style={{
              width: mobileDrawerMode ? 36 : 26,
              height: mobileDrawerMode ? 36 : 26,
              borderRadius: '50%',
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--text-inverse)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12,
              fontWeight: 600,
              overflow: 'hidden',
            }}
          >
            <UserAvatarContent
              src={session.user.avatar}
              initials={initials}
              imageStyle={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          </span>
          {mobileDrawerMode ? (
            <>
              <span className="mobile-user-menu__identity">
                <strong>{displayName}</strong>
                <small>{identityLabel || t('userMenu.accountSettings')}</small>
              </span>
              <TbChevronRight className="mobile-user-menu__chevron" size={18} aria-hidden />
            </>
          ) : null}
        </button>
      </div>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            data-testid="user-menu-popover"
            className="glass-overlay"
            style={{
              position: 'fixed',
              left: menuPosition.left,
              top: menuPosition.top,
              minWidth: 220,
              border: '1px solid var(--border-primary)',
              borderRadius: 'var(--radius-md)',
              boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
              padding: '6px',
              zIndex: 9999,
            }}
          >
            <div
              style={{
                padding: '8px 10px',
                borderBottom: '1px solid var(--border-primary)',
                marginBottom: 4,
              }}
            >
              <Text variant="caption" color="secondary" weight="medium">
                {displayName}
              </Text>
              {identityLabel && (
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                  {identityLabel}
                </div>
              )}
              {availableCredits !== null && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 11,
                    color: 'var(--text-secondary)',
                    marginTop: 4,
                  }}
                >
                  <TbCoin size={12} aria-hidden />
                  <span>
                    {t('userMenu.availableCredits')}
                    {': '}
                    {new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
                      availableCredits
                    )}
                  </span>
                </div>
              )}
            </div>
            <MenuItem icon={<TbUserCircle size={14} />} onClick={handleOpenAccount}>
              {t('userMenu.accountSettings')}
            </MenuItem>
            <div style={{ height: 1, backgroundColor: 'var(--border-primary)', margin: '4px 0' }} />
            <MenuItem icon={<TbLogout size={14} />} onClick={handleLogout} danger>
              {t('userMenu.logout')}
            </MenuItem>
          </div>,
          document.body
        )}
      {mobileDrawerMode ? (
        <MobileUserAccountDialog
          isOpen={isAccountOpen}
          focusRedemption={shouldFocusRedemption}
          onClose={() => setAccountDialogOpen(false)}
          onOpenPreferences={onOpenPreferences}
        />
      ) : (
        <UserAccountDialog
          isOpen={isAccountOpen}
          focusRedemption={shouldFocusRedemption}
          onClose={() => setAccountDialogOpen(false)}
          onOpenPreferences={onOpenPreferences}
        />
      )}
    </>
  );
}

function MenuItem({
  icon,
  children,
  onClick,
  disabled,
  danger,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    // eslint-disable-next-line no-restricted-syntax -- menu items need custom hover + icon + danger styling; <Button> variants don't cover this
    <button
      type="button"
      role="menuitem"
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        padding: '8px 10px',
        background: 'transparent',
        border: 'none',
        color: danger ? 'var(--color-error)' : 'var(--text-primary)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        borderRadius: 'var(--radius-md)',
        fontSize: 13,
        textAlign: 'left',
      }}
      onMouseEnter={(e) => {
        if (!disabled) e.currentTarget.style.backgroundColor = 'var(--bg-elevated)';
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.backgroundColor = 'transparent';
      }}
    >
      <span aria-hidden style={{ display: 'inline-flex' }}>
        {icon}
      </span>
      {children}
    </button>
  );
}
