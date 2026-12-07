import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import {
  TbArrowUpRight,
  TbCalendarEvent,
  TbCamera,
  TbCheck,
  TbChevronLeft,
  TbChevronRight,
  TbCoin,
  TbId,
  TbLogin2,
  TbMail,
  TbPhone,
  TbRefresh,
  TbSettings,
  TbUserCircle,
  TbX,
} from 'react-icons/tb';
import { getStoredLocale, t } from '../i18n';
import {
  getBillingAccount,
  getBillingLedger,
  getBillingPlans,
  getRedemptionLinkSettings,
  redeemBillingCard,
  type BillingAccount,
  type BillingLedgerEntry,
  type BillingPlan,
} from '../services/billingService';
import { getAuthSession, updateAuthUser } from '../stores/authStore';
import { normalizeAvatar, uploadUserImage } from '../services/userAssetService';
import {
  bindEmailIdentity,
  isEmailIdentity,
  normalizeEmailIdentity,
  sendEmailIdentityCode,
} from '../services/emailIdentityService';
import {
  bindPhoneIdentity,
  isE164Phone,
  sendPhoneIdentityCode,
} from '../services/phoneIdentityService';
import {
  composeE164Phone,
  DEFAULT_PHONE_CALLING_CODE,
  normalizeNationalPhoneNumber,
  phoneCallingCodeLabel,
  PHONE_CALLING_CODE_OPTIONS,
  splitE164PhoneForEditor,
} from '../services/phoneNumberRegions';
import { getSsoUserInfo } from '../services/ssoService';
import { UserAvatarContent } from './UserAvatarContent';
import { ApiError } from '../services/apiClient';
import { formatUtc8Minute } from '../../../../packages/shared/src/dateTime';
import {
  Button,
  IconButton,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
} from './ui';
import { LedgerDateRangePicker } from './LedgerDateRangePicker';
import './UserAccountDialog.css';
import { useMobileWebBackLayer } from '../hooks/useMobileWebBackNavigation';

interface UserAccountDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenPreferences?: () => void;
  focusRedemption?: boolean;
  mobileLayout?: boolean;
}

const DEFAULT_PAGE_SIZE = 20;

function cacheBustAvatarUrl(url: string): string {
  const hashIndex = url.indexOf('#');
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  return `${base}${base.includes('?') ? '&' : '?'}v=${Date.now()}${hash}`;
}

const PAGE_SIZE_OPTIONS = [20, 30, 50] as const;

function planThemeStyle(themeColor?: string): CSSProperties {
  return themeColor ? ({ '--plan-theme-color': themeColor } as CSSProperties) : {};
}

function formatCredits(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

function planBenefits(plan: BillingPlan): string[] {
  return (
    plan.benefits ?? [
      t('account.planMonthlyBenefit', { credits: '{credits}' }),
      t('account.planExpiryBenefit'),
    ]
  ).map((benefit) => benefit.replace(/\{credits\}/gu, formatCredits(plan.monthlyCredits)));
}

function formatTime(value: string | null): string {
  if (!value) return t('account.notAvailable');
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function formatLedgerTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t('account.notAvailable');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${formatDateInput(date)} ${hours}:${minutes}:${seconds}`;
}

function formatDateInput(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function defaultLedgerDateRange(now = new Date()): { start: string; end: string } {
  const start = new Date(now);
  start.setDate(start.getDate() - 30);
  return {
    start: formatDateInput(start),
    end: formatDateInput(now),
  };
}

function isDateInput(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00`);
  return !Number.isNaN(parsed.getTime()) && formatDateInput(parsed) === value;
}

function startOfLocalDate(value: string): string | undefined {
  if (!isDateInput(value)) return undefined;
  return new Date(`${value}T00:00:00`).toISOString();
}

function endOfLocalDateExclusive(value: string): string | undefined {
  if (!isDateInput(value)) return undefined;
  const end = new Date(`${value}T00:00:00`);
  end.setDate(end.getDate() + 1);
  return end.toISOString();
}

function ledgerTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    ai_usage: t('account.filterUsage'),
    plan_grant: t('account.filterGrants'),
    registration_grant: t('account.filterGrants'),
    monthly_expiration: t('account.filterExpiration'),
    admin_adjustment: t('account.filterAdjustments'),
  };
  return labels[type] ?? type;
}

function ledgerTypeTone(type: string): string {
  if (type === 'ai_usage') return 'is-consumption';
  if (type === 'plan_grant' || type === 'registration_grant') return 'is-grant';
  if (type === 'monthly_expiration') return 'is-expiration';
  return 'is-adjustment';
}

function paginationItems(currentPage: number, pageCount: number): Array<number | string> {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }

  let start = Math.max(2, currentPage - 1);
  let end = Math.min(pageCount - 1, currentPage + 1);

  if (currentPage <= 4) end = 5;
  if (currentPage >= pageCount - 3) start = pageCount - 4;

  const items: Array<number | string> = [1];
  if (start > 2) items.push('ellipsis-start');
  for (let value = start; value <= end; value += 1) items.push(value);
  if (end < pageCount - 1) items.push('ellipsis-end');
  items.push(pageCount);
  return items;
}

export function UserAccountDialog({
  isOpen,
  onClose,
  onOpenPreferences,
  focusRedemption = false,
  mobileLayout = false,
}: UserAccountDialogProps) {
  const [account, setAccount] = useState<BillingAccount | null>(null);
  const [accountError, setAccountError] = useState('');
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [plansError, setPlansError] = useState('');
  const [ledger, setLedger] = useState<BillingLedgerEntry[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerError, setLedgerError] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [type, setType] = useState('');
  const initialDateRange = useMemo(() => defaultLedgerDateRange(), []);
  const [startDate, setStartDate] = useState(initialDateRange.start);
  const [endDate, setEndDate] = useState(initialDateRange.end);
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [loadingAccount, setLoadingAccount] = useState(false);
  const [loadingPlans, setLoadingPlans] = useState(false);
  const [loadingLedger, setLoadingLedger] = useState(false);
  const [code, setCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemMessage, setRedeemMessage] = useState('');
  const [redeemError, setRedeemError] = useState('');
  const [redemptionLink, setRedemptionLink] = useState<{ url: string; text: string } | null>(null);
  const [accountFetchedAt, setAccountFetchedAt] = useState<string | null>(null);
  const [ledgerRefreshKey, setLedgerRefreshKey] = useState(0);
  const shellRef = useRef<HTMLElement | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const ledgerRequestRef = useRef(0);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const [avatarUrl, setAvatarUrl] = useState(() => getAuthSession()?.user.avatar ?? '');
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarError, setAvatarError] = useState('');
  const [emailEditor, setEmailEditor] = useState<'closed' | 'edit'>('closed');
  const [emailValue, setEmailValue] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [emailCodeSent, setEmailCodeSent] = useState(false);
  const [emailSendingCode, setEmailSendingCode] = useState(false);
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailError, setEmailError] = useState('');
  const [emailNotice, setEmailNotice] = useState('');
  const [phoneEditor, setPhoneEditor] = useState<'closed' | 'edit'>('closed');
  const [phoneCallingCode, setPhoneCallingCode] = useState<string>(DEFAULT_PHONE_CALLING_CODE);
  const [phoneNationalNumber, setPhoneNationalNumber] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phoneCodeSent, setPhoneCodeSent] = useState(false);
  const [phoneSendingCode, setPhoneSendingCode] = useState(false);
  const [phoneSaving, setPhoneSaving] = useState(false);
  const [phoneError, setPhoneError] = useState('');
  const [phoneNotice, setPhoneNotice] = useState('');
  // One idempotency key per typed code, reused across retries: regenerating the
  // key on every click makes a retry after a committed-but-timed-out redemption
  // look like an invalid card on the backend.
  const redeemKeyRef = useRef<{ code: string; key: string } | null>(null);
  const [activeSection, setActiveSection] = useState<'overview' | 'plan-credits'>('overview');
  const [mobileHome, setMobileHome] = useState(mobileLayout);

  const loadAccount = useCallback(async () => {
    setLoadingAccount(true);
    setAccountError('');
    try {
      const [nextAccount, link] = await Promise.all([
        getBillingAccount(),
        getRedemptionLinkSettings().catch(() => null),
      ]);
      setAccount(nextAccount);
      updateAuthUser({
        avatar: nextAccount.user.avatar ?? undefined,
        email: nextAccount.user.email ?? undefined,
        phone: nextAccount.user.phone ?? undefined,
      });
      setAvatarUrl(nextAccount.user.avatar ?? '');
      setAccountFetchedAt(new Date().toISOString());
      setRedemptionLink(link?.url && link.text ? link : null);
    } catch (error) {
      setAccountError(error instanceof Error ? error.message : t('account.loadError'));
    } finally {
      setLoadingAccount(false);
    }
  }, []);

  const loadLedger = useCallback(async () => {
    // Sequence guard: a stale response (slow page 1 resolving after a fast page 2)
    // must not overwrite the newest request's rows.
    const requestId = ++ledgerRequestRef.current;
    setLoadingLedger(true);
    setLedgerError('');
    try {
      const result = await getBillingLedger(page, pageSize, {
        type: type || undefined,
        from: startOfLocalDate(startDate),
        to: endOfLocalDateExclusive(endDate),
      });
      if (ledgerRequestRef.current !== requestId) return;
      setLedger(result.items);
      setLedgerTotal(result.total);
    } catch (error) {
      if (ledgerRequestRef.current !== requestId) return;
      setLedgerError(error instanceof Error ? error.message : t('account.ledgerLoadError'));
    } finally {
      if (ledgerRequestRef.current === requestId) setLoadingLedger(false);
    }
  }, [endDate, page, pageSize, startDate, type]);

  const loadPlans = useCallback(async () => {
    setLoadingPlans(true);
    setPlansError('');
    try {
      setPlans(await getBillingPlans());
    } catch (error) {
      setPlansError(error instanceof Error ? error.message : t('account.planLoadError'));
    } finally {
      setLoadingPlans(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    setPage(1);
    setType('');
    const nextDateRange = defaultLedgerDateRange();
    setStartDate(nextDateRange.start);
    setEndDate(nextDateRange.end);
    setIsDatePickerOpen(false);
    setActiveSection(focusRedemption ? 'plan-credits' : 'overview');
    setMobileHome(mobileLayout && !focusRedemption);
    setRedeemMessage('');
    setRedeemError('');
    setCode('');
    setEmailEditor('closed');
    setEmailValue('');
    setEmailCode('');
    setEmailCodeSent(false);
    setEmailError('');
    setEmailNotice('');
    setPhoneEditor('closed');
    setPhoneCallingCode(DEFAULT_PHONE_CALLING_CODE);
    setPhoneNationalNumber('');
    setPhoneCode('');
    setPhoneCodeSent(false);
    setPhoneError('');
    setPhoneNotice('');
    redeemKeyRef.current = null;
    void loadAccount();
    window.setTimeout(() => {
      if (focusRedemption) codeRef.current?.focus();
      else shellRef.current?.focus({ preventScroll: true });
    }, 0);
    return () => {
      document.body.style.overflow = previousOverflow;
      previousFocusRef.current?.focus();
    };
  }, [focusRedemption, isOpen, loadAccount, mobileLayout]);

  useEffect(() => {
    if (isOpen) void loadLedger();
  }, [isOpen, loadLedger, ledgerRefreshKey]);

  useEffect(() => {
    if (isOpen && activeSection === 'plan-credits') void loadPlans();
  }, [activeSection, isOpen, loadPlans]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isDatePickerOpen) return;
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = shellRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isDatePickerOpen, isOpen, onClose]);

  const pageCount = Math.max(1, Math.ceil(ledgerTotal / pageSize));
  const visiblePages = paginationItems(page, pageCount);
  const session = getAuthSession();
  const registeredAt =
    account?.user.registeredAt ||
    session?.user.registeredAt ||
    session?.user.create_at ||
    session?.user.createTime ||
    null;
  const accountLocale = getStoredLocale();
  const displayName =
    account?.user.nickname ||
    account?.user.username ||
    session?.user.nickname ||
    session?.user.username ||
    t('account.title');
  const identityEmail = account?.user.email?.trim() || session?.user.email?.trim() || '';
  const identityPhone = account?.user.phone?.trim() || session?.user.phone?.trim() || '';
  const primaryIdentity = identityEmail || identityPhone || '—';
  const phoneValue = composeE164Phone(phoneCallingCode, phoneNationalNumber);
  const selectedPhoneCallingCode = PHONE_CALLING_CODE_OPTIONS.find(
    ({ callingCode }) => callingCode === phoneCallingCode
  );
  const initials = (displayName.match(/\p{L}|\p{N}/u)?.[0] ?? 'U').toUpperCase();
  const filters = useMemo(
    () => [
      ['', t('account.filterAll')],
      ['ai_usage', t('account.filterUsage')],
      // "Grants" covers both plan and registration grants — the label already does.
      ['plan_grant,registration_grant', t('account.filterGrants')],
      ['monthly_expiration', t('account.filterExpiration')],
      ['admin_adjustment', t('account.filterAdjustments')],
    ],
    []
  );

  const showSection = useCallback(
    (section: 'overview' | 'plan-credits') => {
      setActiveSection(section);
      if (mobileLayout) setMobileHome(false);
    },
    [mobileLayout]
  );

  const focusRedemptionCode = useCallback(() => {
    codeRef.current?.focus();
    codeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const openPreferences = useCallback(() => {
    onClose();
    onOpenPreferences?.();
  }, [onClose, onOpenPreferences]);

  useMobileWebBackLayer(isOpen && mobileLayout, onClose);
  useMobileWebBackLayer(isOpen && mobileLayout && !mobileHome, () => setMobileHome(true));
  useMobileWebBackLayer(isOpen && mobileLayout && isDatePickerOpen, () =>
    setIsDatePickerOpen(false)
  );

  if (!isOpen) return null;

  async function redeem(event: React.FormEvent) {
    event.preventDefault();
    const trimmedCode = code.trim();
    if (!trimmedCode || redeeming) return;
    if (redeemKeyRef.current?.code !== trimmedCode) {
      redeemKeyRef.current = { code: trimmedCode, key: crypto.randomUUID() };
    }
    setRedeeming(true);
    setRedeemError('');
    setRedeemMessage('');
    try {
      const result = await redeemBillingCard(trimmedCode, redeemKeyRef.current.key);
      setAccount(result);
      setAccountFetchedAt(new Date().toISOString());
      setCode('');
      redeemKeyRef.current = null;
      setRedeemMessage(
        result.queuedRenewals.length
          ? t('account.redeemQueued', {
              plan: result.queuedRenewals[result.queuedRenewals.length - 1]?.planName ?? '',
              date: formatTime(
                result.queuedRenewals[result.queuedRenewals.length - 1]?.startsAt ?? null
              ),
            })
          : t('account.redeemSuccess', { plan: result.currentPlan?.planName ?? '' })
      );
      setPage(1);
      setType('');
      // Bump the refresh key instead of calling loadLedger() directly: the closure
      // still captures the old page/type, and the state changes re-run the effect
      // with the new values anyway.
      setLedgerRefreshKey((value) => value + 1);
    } catch (error) {
      if (error instanceof ApiError && error.code === 40021) {
        setRedeemError(t('account.redeemErrorInvalid'));
      } else if (error instanceof ApiError && error.code === 429) {
        setRedeemError(t('account.redeemErrorRateLimited'));
      } else {
        setRedeemError(error instanceof Error ? error.message : t('account.redeemError'));
      }
    } finally {
      setRedeeming(false);
    }
  }

  async function replaceAvatar(file: File | undefined) {
    if (!file || avatarUploading) return;
    setAvatarUploading(true);
    setAvatarError('');
    try {
      const normalized = await normalizeAvatar(file);
      const asset = await uploadUserImage({
        kind: 'avatar',
        ...normalized,
        filename: 'avatar.webp',
      });
      const refreshedAvatarUrl = cacheBustAvatarUrl(asset.url);
      updateAuthUser({ avatar: refreshedAvatarUrl });
      setAvatarUrl(refreshedAvatarUrl);
    } catch (error) {
      setAvatarError(error instanceof Error ? error.message : t('account.avatarUploadFailed'));
    } finally {
      setAvatarUploading(false);
      if (avatarInputRef.current) avatarInputRef.current.value = '';
    }
  }

  function startPhoneEditor() {
    cancelEmailAction();
    const editablePhone = identityPhone
      ? splitE164PhoneForEditor(identityPhone)
      : { callingCode: DEFAULT_PHONE_CALLING_CODE, nationalNumber: '' };
    setPhoneEditor('edit');
    setPhoneCallingCode(editablePhone.callingCode);
    setPhoneNationalNumber(editablePhone.nationalNumber);
    setPhoneCode('');
    setPhoneCodeSent(false);
    setPhoneError('');
    setPhoneNotice('');
  }

  function startEmailEditor() {
    cancelPhoneAction();
    setEmailEditor('edit');
    setEmailValue(identityEmail ? normalizeEmailIdentity(identityEmail) : '');
    setEmailCode('');
    setEmailCodeSent(false);
    setEmailError('');
    setEmailNotice('');
  }

  function cancelEmailAction() {
    setEmailEditor('closed');
    setEmailValue('');
    setEmailCode('');
    setEmailCodeSent(false);
    setEmailError('');
  }

  function cancelPhoneAction() {
    setPhoneEditor('closed');
    setPhoneCallingCode(DEFAULT_PHONE_CALLING_CODE);
    setPhoneNationalNumber('');
    setPhoneCode('');
    setPhoneCodeSent(false);
    setPhoneError('');
  }

  async function refreshIdentities(sessionRequiredMessage: string) {
    const latestSession = getAuthSession();
    if (!latestSession) throw new Error(sessionRequiredMessage);
    const user = await getSsoUserInfo(latestSession.accessToken);
    await loadAccount();
    setAccount((current) =>
      current
        ? {
            ...current,
            user: {
              ...current.user,
              email: user.email ?? null,
              phone: user.phone ?? null,
            },
          }
        : current
    );
    updateAuthUser(user);
  }

  async function sendEmailCode() {
    if (emailSendingCode || emailSaving) return;
    if (!isEmailIdentity(emailValue)) {
      setEmailError(t('account.emailInvalid'));
      return;
    }
    setEmailSendingCode(true);
    setEmailError('');
    setEmailNotice('');
    try {
      await sendEmailIdentityCode(emailValue);
      setEmailValue(normalizeEmailIdentity(emailValue));
      setEmailCodeSent(true);
      setEmailNotice(t('account.emailCodeSent'));
    } catch (error) {
      setEmailError(error instanceof Error ? error.message : t('account.emailActionFailed'));
    } finally {
      setEmailSendingCode(false);
    }
  }

  async function saveEmail(event: React.FormEvent) {
    event.preventDefault();
    if (emailSaving || emailSendingCode) return;
    if (!isEmailIdentity(emailValue)) {
      setEmailError(t('account.emailInvalid'));
      return;
    }
    if (!emailCodeSent || !emailCode.trim()) {
      setEmailError(t('account.emailCodeRequired'));
      return;
    }
    setEmailSaving(true);
    setEmailError('');
    setEmailNotice('');
    try {
      await bindEmailIdentity(emailValue, emailCode);
      await refreshIdentities(t('account.emailSessionRequired'));
      cancelEmailAction();
      setEmailNotice(t(identityEmail ? 'account.emailReplaced' : 'account.emailBound'));
    } catch (error) {
      setEmailError(error instanceof Error ? error.message : t('account.emailActionFailed'));
    } finally {
      setEmailSaving(false);
    }
  }

  async function sendPhoneCode() {
    if (phoneSendingCode || phoneSaving) return;
    if (!isE164Phone(phoneValue)) {
      setPhoneError(t('account.phoneInvalid'));
      return;
    }
    setPhoneSendingCode(true);
    setPhoneError('');
    setPhoneNotice('');
    try {
      await sendPhoneIdentityCode(phoneValue);
      setPhoneNationalNumber(normalizeNationalPhoneNumber(phoneNationalNumber));
      setPhoneCodeSent(true);
      setPhoneNotice(t('account.phoneCodeSent'));
    } catch (error) {
      setPhoneError(error instanceof Error ? error.message : t('account.phoneActionFailed'));
    } finally {
      setPhoneSendingCode(false);
    }
  }

  async function savePhone(event: React.FormEvent) {
    event.preventDefault();
    if (phoneSaving || phoneSendingCode) return;
    if (!isE164Phone(phoneValue)) {
      setPhoneError(t('account.phoneInvalid'));
      return;
    }
    if (!phoneCodeSent || !phoneCode.trim()) {
      setPhoneError(t('account.phoneCodeRequired'));
      return;
    }
    setPhoneSaving(true);
    setPhoneError('');
    setPhoneNotice('');
    try {
      await bindPhoneIdentity(phoneValue, phoneCode);
      await refreshIdentities(t('account.phoneSessionRequired'));
      cancelPhoneAction();
      setPhoneNotice(t(identityPhone ? 'account.phoneReplaced' : 'account.phoneBound'));
    } catch (error) {
      setPhoneError(error instanceof Error ? error.message : t('account.phoneActionFailed'));
    } finally {
      setPhoneSaving(false);
    }
  }

  return createPortal(
    <div className="user-account-backdrop">
      <section
        ref={shellRef}
        className={`user-account-shell ${mobileLayout ? 'user-account-shell--mobile' : ''} ${mobileHome ? 'is-mobile-home' : 'is-mobile-detail'}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="user-account-title"
        tabIndex={-1}
      >
        <aside className="user-account-sidebar">
          {mobileLayout ? (
            <header className="mobile-user-account-header">
              <h2 id="user-account-title">{t('account.title')}</h2>
              <IconButton
                aria-label={t('account.close')}
                title={t('account.close')}
                onClick={onClose}
              >
                <TbX size={20} />
              </IconButton>
            </header>
          ) : null}
          <div className="user-account-identity">
            <div className="user-account-avatar-control">
              <IconButton
                type="button"
                className="user-account-avatar"
                aria-label={t('account.changeAvatar')}
                title={t('account.changeAvatar')}
                disabled={avatarUploading}
                onClick={() => avatarInputRef.current?.click()}
              >
                <UserAvatarContent
                  src={avatarUrl}
                  initials={initials}
                  imageClassName="user-account-avatar-image"
                />
                <span className="user-account-avatar-edit" aria-hidden>
                  {avatarUploading ? <TbRefresh className="spin" /> : <TbCamera />}
                </span>
              </IconButton>
              <input
                ref={avatarInputRef}
                className="user-account-avatar-input"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => void replaceAvatar(event.target.files?.[0])}
              />
              {avatarError ? (
                <span className="user-account-avatar-error">{avatarError}</span>
              ) : null}
            </div>
            <div>
              <h3 className="user-identity-name">{displayName}</h3>
              <p className="user-identity-handle">{primaryIdentity}</p>
              <span
                className="user-account-plan-chip"
                style={planThemeStyle(account?.currentPlan?.themeColor)}
              >
                {account?.currentPlan?.planName || t('account.noPlan')}
              </span>
            </div>
          </div>

          {mobileLayout ? (
            <section className="mobile-user-account-glance" aria-label={t('account.overview')}>
              <div>
                <span>{t('account.availableCredits')}</span>
                <strong>{account ? formatCredits(account.balance.availableCredits) : '—'}</strong>
              </div>
              <div style={planThemeStyle(account?.currentPlan?.themeColor)}>
                <span>{t('account.currentPlan')}</span>
                <strong>{account?.currentPlan?.planName || t('account.noPlan')}</strong>
              </div>
            </section>
          ) : null}

          <nav className="user-account-nav" aria-label={t('account.navigation')}>
            <Button
              type="button"
              variant={activeSection === 'overview' ? 'secondary' : 'ghost'}
              isActive={activeSection === 'overview'}
              className={activeSection === 'overview' ? 'is-active' : ''}
              aria-current={activeSection === 'overview' ? 'page' : undefined}
              onClick={() => showSection('overview')}
            >
              <TbUserCircle size={16} />
              <span>{t('account.overview')}</span>
              {mobileLayout ? (
                <TbChevronRight className="user-account-nav-next" aria-hidden />
              ) : null}
            </Button>
            <Button
              type="button"
              variant={activeSection === 'plan-credits' ? 'secondary' : 'ghost'}
              isActive={activeSection === 'plan-credits'}
              className={activeSection === 'plan-credits' ? 'is-active' : ''}
              aria-current={activeSection === 'plan-credits' ? 'page' : undefined}
              onClick={() => showSection('plan-credits')}
            >
              <TbCoin size={16} />
              <span>{t('account.planAndCredits')}</span>
              {mobileLayout ? (
                <TbChevronRight className="user-account-nav-next" aria-hidden />
              ) : null}
            </Button>
            <Button type="button" variant="ghost" onClick={openPreferences}>
              <TbSettings size={16} />
              <span>{t('account.preferences')}</span>
              <TbArrowUpRight size={13} className="user-account-nav-ext" aria-hidden />
            </Button>
          </nav>

          <div className="user-account-details">
            <p>{t('account.identity')}</p>
            {loadingAccount && !account ? (
              <div aria-label={t('account.loadingAccount')}>
                <div className="account-skeleton" />
                <div className="account-skeleton" />
                <div className="account-skeleton" />
              </div>
            ) : accountError && !account ? (
              <div className="account-load-error">
                <p>{accountError}</p>
                <Button size="sm" onClick={() => void loadAccount()}>
                  {t('account.retry')}
                </Button>
              </div>
            ) : account ? (
              <dl className="user-account-facts">
                <div>
                  <TbId size={14} aria-hidden />
                  <dt>{t('account.userId')}</dt>
                  <dd>{account.user.userId}</dd>
                </div>
                <div>
                  <TbMail size={14} aria-hidden />
                  <dt>{t('account.email')}</dt>
                  <dd title={account.user.email || undefined}>
                    {account.user.email || t('account.notAvailable')}
                  </dd>
                </div>
                <div>
                  <TbPhone size={14} aria-hidden />
                  <dt>{t('account.phone')}</dt>
                  <dd>{account.user.phone || t('account.notAvailable')}</dd>
                </div>
                <div>
                  <TbCalendarEvent size={14} aria-hidden />
                  <dt>{t('account.registeredAt')}</dt>
                  <dd>
                    {formatUtc8Minute(registeredAt, accountLocale) ?? t('account.notAvailable')}
                  </dd>
                </div>
                <div>
                  <TbLogin2 size={14} aria-hidden />
                  <dt>{t('account.lastLoginAt')}</dt>
                  <dd>
                    {formatUtc8Minute(account.user.lastLoginAt, accountLocale) ??
                      t('account.notAvailable')}
                  </dd>
                </div>
              </dl>
            ) : null}
          </div>
        </aside>

        <main className={`user-account-main is-${activeSection}-page`}>
          <header className="user-account-main-header">
            {mobileLayout ? (
              <IconButton
                className="mobile-user-account-back"
                aria-label={t('account.back')}
                title={t('account.back')}
                onClick={() => setMobileHome(true)}
              >
                <TbChevronLeft size={20} />
              </IconButton>
            ) : null}
            <h2 id={mobileLayout ? undefined : 'user-account-title'}>
              {activeSection === 'overview' ? t('account.overview') : t('account.planAndCredits')}
            </h2>
            <div className="user-account-header-actions">
              <IconButton
                aria-label={t('account.refresh')}
                title={t('account.refresh')}
                onClick={() => {
                  void loadAccount();
                  void loadLedger();
                  if (activeSection === 'plan-credits') void loadPlans();
                }}
              >
                <TbRefresh size={17} />
              </IconButton>
              <span>
                {t('account.dataAsOf', {
                  date: formatTime(accountFetchedAt),
                })}
              </span>
              <IconButton
                aria-label={t('account.close')}
                title={t('account.close')}
                onClick={onClose}
              >
                <TbX size={18} />
              </IconButton>
            </div>
          </header>

          {activeSection === 'overview' ? (
            <div className="user-account-overview-scroll" data-testid="account-overview-scroll">
              <section className="user-account-summary">
                <div className="credit-balance-block">
                  <strong className="credit-balance-value">
                    {account ? formatCredits(account.balance.availableCredits) : '—'}
                  </strong>
                  <p>{t('account.availableCredits')}</p>
                </div>
                <div className="account-summary-metric">
                  <span>{t('account.reservedCredits')}</span>
                  <strong>{formatCredits(account?.balance.reservedCredits ?? 0)}</strong>
                </div>
                <div className="account-summary-metric">
                  <span>{t('account.cycleRemaining')}</span>
                  <strong>{formatCredits(account?.balance.expiringCredits ?? 0)}</strong>
                </div>
                <div
                  className="account-summary-metric account-summary-plan"
                  style={planThemeStyle(account?.currentPlan?.themeColor)}
                >
                  <span>{t('account.currentPlan')}</span>
                  <strong>{account?.currentPlan?.planName || t('account.noPlan')}</strong>
                  <small>
                    {account?.currentPlan
                      ? t('account.planPeriod', {
                          start: formatTime(account.currentPlan.startsAt),
                          end: formatTime(account.coverageEndsAt ?? account.currentPlan.endsAt),
                        })
                      : t('account.noActivePlan')}
                  </small>
                  {account?.queuedRenewals.length ? (
                    <div className="queued-renewals">
                      {account.queuedRenewals.map((period) => (
                        <span key={period.id} style={planThemeStyle(period.themeColor)}>
                          {period.planName} · {formatTime(period.startsAt)}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </section>

              <section
                className="account-identity-card email-identity-card"
                aria-labelledby="email-identity-title"
              >
                <div className="account-identity-card__header">
                  <div>
                    <span className="account-identity-card__icon" aria-hidden>
                      <TbMail size={18} />
                    </span>
                    <div>
                      <h3 id="email-identity-title">{t('account.emailIdentityTitle')}</h3>
                      <p>{t('account.emailIdentityDescription')}</p>
                    </div>
                  </div>
                  {emailEditor === 'closed' ? (
                    <div className="account-identity-card__actions">
                      <Button size="sm" variant="secondary" onClick={startEmailEditor}>
                        {t(identityEmail ? 'account.emailReplace' : 'account.emailBind')}
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div className="account-identity-current">
                  <span>{t('account.emailCurrent')}</span>
                  <strong>{identityEmail || t('account.notAvailable')}</strong>
                </div>

                {emailEditor === 'edit' ? (
                  <form className="account-identity-form email-identity-form" onSubmit={saveEmail}>
                    <label htmlFor="account-email-value">{t('account.emailInput')}</label>
                    <div className="account-identity-form__row">
                      <Input
                        id="account-email-value"
                        type="email"
                        inputMode="email"
                        autoComplete="email"
                        value={emailValue}
                        placeholder="maker@example.com"
                        disabled={emailSaving}
                        error={Boolean(emailError) && !isEmailIdentity(emailValue)}
                        onChange={(event) => {
                          setEmailValue(event.target.value);
                          setEmailCodeSent(false);
                          setEmailCode('');
                          setEmailError('');
                          setEmailNotice('');
                        }}
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={emailSaving || emailSendingCode}
                        onClick={() => void sendEmailCode()}
                      >
                        {emailSendingCode
                          ? t('account.emailSendingCode')
                          : t(emailCodeSent ? 'account.emailResendCode' : 'account.emailSendCode')}
                      </Button>
                    </div>
                    <small>{t('account.emailFormatHint')}</small>

                    {emailCodeSent ? (
                      <>
                        <label htmlFor="account-email-code">{t('account.emailCodeInput')}</label>
                        <Input
                          id="account-email-code"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          value={emailCode}
                          placeholder="123456"
                          disabled={emailSaving}
                          onChange={(event) => {
                            setEmailCode(event.target.value);
                            setEmailError('');
                          }}
                        />
                      </>
                    ) : null}

                    <div className="account-identity-form__actions">
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={!emailCodeSent || emailSaving}
                      >
                        {emailSaving
                          ? t('account.emailSaving')
                          : t(
                              identityEmail
                                ? 'account.emailConfirmReplace'
                                : 'account.emailConfirmBind'
                            )}
                      </Button>
                      <Button type="button" variant="ghost" onClick={cancelEmailAction}>
                        {t('common.cancel')}
                      </Button>
                    </div>
                  </form>
                ) : null}

                {emailError ? (
                  <p className="account-identity-message is-error" role="alert">
                    {emailError}
                  </p>
                ) : null}
                {emailNotice ? (
                  <p className="account-identity-message is-success" role="status">
                    {emailNotice}
                  </p>
                ) : null}
              </section>

              <section
                className="account-identity-card phone-identity-card"
                aria-labelledby="phone-identity-title"
              >
                <div className="account-identity-card__header">
                  <div>
                    <span className="account-identity-card__icon" aria-hidden>
                      <TbPhone size={18} />
                    </span>
                    <div>
                      <h3 id="phone-identity-title">{t('account.phoneIdentityTitle')}</h3>
                      <p>{t('account.phoneIdentityDescription')}</p>
                    </div>
                  </div>
                  {phoneEditor === 'closed' ? (
                    <div className="account-identity-card__actions">
                      <Button size="sm" variant="secondary" onClick={startPhoneEditor}>
                        {t(identityPhone ? 'account.phoneReplace' : 'account.phoneBind')}
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div className="account-identity-current">
                  <span>{t('account.phoneCurrent')}</span>
                  <strong>{identityPhone || t('account.notAvailable')}</strong>
                </div>

                {phoneEditor === 'edit' ? (
                  <form className="account-identity-form phone-identity-form" onSubmit={savePhone}>
                    <label htmlFor="account-phone-value">{t('account.phoneInput')}</label>
                    <div className="account-identity-form__row">
                      <div className="phone-identity-number-fields">
                        <Select
                          value={phoneCallingCode}
                          disabled={phoneSaving}
                          onValueChange={(callingCode) => {
                            setPhoneCallingCode(callingCode);
                            setPhoneCodeSent(false);
                            setPhoneCode('');
                            setPhoneError('');
                            setPhoneNotice('');
                          }}
                        >
                          <SelectTrigger
                            className="phone-identity-country-select"
                            size="sm"
                            aria-label={t('account.phoneCountryCode')}
                          >
                            <SelectValue>
                              {selectedPhoneCallingCode
                                ? phoneCallingCodeLabel(selectedPhoneCallingCode, accountLocale)
                                : phoneCallingCode}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent align="start">
                            {PHONE_CALLING_CODE_OPTIONS.map((option) => (
                              <SelectItem key={option.callingCode} value={option.callingCode}>
                                {phoneCallingCodeLabel(option, accountLocale)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Input
                          id="account-phone-value"
                          type="tel"
                          inputMode="tel"
                          autoComplete="tel-national"
                          value={phoneNationalNumber}
                          placeholder="13800138000"
                          disabled={phoneSaving}
                          error={Boolean(phoneError) && !isE164Phone(phoneValue)}
                          onChange={(event) => {
                            const nextValue = event.target.value;
                            if (nextValue.trim().startsWith('+')) {
                              const split = splitE164PhoneForEditor(nextValue);
                              setPhoneCallingCode(split.callingCode);
                              setPhoneNationalNumber(split.nationalNumber);
                            } else {
                              setPhoneNationalNumber(nextValue);
                            }
                            setPhoneCodeSent(false);
                            setPhoneCode('');
                            setPhoneError('');
                            setPhoneNotice('');
                          }}
                        />
                      </div>
                      <Button
                        className="phone-identity-send-code"
                        type="button"
                        variant="secondary"
                        disabled={phoneSaving || phoneSendingCode}
                        onClick={() => void sendPhoneCode()}
                      >
                        {phoneSendingCode
                          ? t('account.phoneSendingCode')
                          : t(phoneCodeSent ? 'account.phoneResendCode' : 'account.phoneSendCode')}
                      </Button>
                    </div>
                    <small>{t('account.phoneFormatHint')}</small>

                    {phoneCodeSent ? (
                      <>
                        <label htmlFor="account-phone-code">{t('account.phoneCodeInput')}</label>
                        <Input
                          id="account-phone-code"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          value={phoneCode}
                          placeholder="123456"
                          disabled={phoneSaving}
                          onChange={(event) => {
                            setPhoneCode(event.target.value);
                            setPhoneError('');
                          }}
                        />
                      </>
                    ) : null}

                    <div className="account-identity-form__actions">
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={!phoneCodeSent || phoneSaving}
                      >
                        {phoneSaving
                          ? t('account.phoneSaving')
                          : t(
                              identityPhone
                                ? 'account.phoneConfirmReplace'
                                : 'account.phoneConfirmBind'
                            )}
                      </Button>
                      <Button type="button" variant="ghost" onClick={cancelPhoneAction}>
                        {t('common.cancel')}
                      </Button>
                    </div>
                  </form>
                ) : null}

                {phoneError ? (
                  <p className="account-identity-message is-error" role="alert">
                    {phoneError}
                  </p>
                ) : null}
                {phoneNotice ? (
                  <p className="account-identity-message is-success" role="status">
                    {phoneNotice}
                  </p>
                ) : null}
              </section>

              <section className="ledger-workspace">
                <div className="ledger-toolbar">
                  <h3>{t('account.ledgerTitle')}</h3>
                  <div className="ledger-controls">
                    <div
                      className="ledger-filters"
                      role="group"
                      aria-label={t('account.ledgerFilter')}
                    >
                      {filters.map(([value, label]) => (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          key={value}
                          className={type === value ? 'is-active' : ''}
                          aria-pressed={type === value}
                          onClick={() => {
                            setType(value);
                            setPage(1);
                          }}
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                    <LedgerDateRangePicker
                      startDate={startDate}
                      endDate={endDate}
                      onStartDateChange={(value) => {
                        setStartDate(value);
                        if (isDateInput(value) && isDateInput(endDate) && value > endDate) {
                          setEndDate(value);
                        }
                        setPage(1);
                      }}
                      onEndDateChange={(value) => {
                        setEndDate(value);
                        if (isDateInput(value) && isDateInput(startDate) && value < startDate) {
                          setStartDate(value);
                        }
                        setPage(1);
                      }}
                      onRangeApply={(nextStartDate, nextEndDate) => {
                        setStartDate(nextStartDate);
                        setEndDate(nextEndDate);
                        setPage(1);
                      }}
                      onOpenChange={setIsDatePickerOpen}
                    />
                  </div>
                </div>
                <div className="ledger-scroll">
                  <div className="ledger-head" aria-hidden>
                    <span>{t('account.ledgerTime')}</span>
                    <span>{t('account.ledgerType')}</span>
                    <span>{t('account.ledgerEvent')}</span>
                    <span>{t('account.ledgerChange')}</span>
                    <span>{t('account.ledgerBalance')}</span>
                  </div>
                  {loadingLedger ? (
                    <div className="ledger-empty">{t('account.loadingLedger')}</div>
                  ) : ledgerError ? (
                    <div className="ledger-empty">
                      <div>
                        <p>{ledgerError}</p>
                        <Button size="sm" onClick={() => void loadLedger()}>
                          {t('account.retry')}
                        </Button>
                      </div>
                    </div>
                  ) : ledger.length === 0 ? (
                    <div className="ledger-empty">{t('account.emptyLedger')}</div>
                  ) : (
                    ledger.map((entry) => (
                      <div className="ledger-row" key={entry.id}>
                        <span data-label={t('account.ledgerTime')}>
                          {formatLedgerTime(entry.createdAt)}
                        </span>
                        <span
                          className={`ledger-type-badge ${ledgerTypeTone(entry.type)}`}
                          data-label={t('account.ledgerType')}
                        >
                          {ledgerTypeLabel(entry.type)}
                        </span>
                        <div data-label={t('account.ledgerEvent')}>
                          <strong>
                            {entry.turnId
                              ? t(
                                  entry.requestCount === 1
                                    ? 'account.aiTurnUsageSingle'
                                    : 'account.aiTurnUsageMultiple',
                                  { count: entry.requestCount }
                                )
                              : entry.description}
                          </strong>
                          <small>
                            {entry.tier ||
                              (entry.turnId
                                ? t('account.multipleTiers')
                                : t('account.systemSource'))}
                            {' · '}
                            {entry.usageSource === 'estimated'
                              ? t('account.estimatedUsage')
                              : entry.usageSource === 'provider'
                                ? t('account.providerUsage')
                                : t('account.systemSource')}
                          </small>
                        </div>
                        <span
                          className={`ledger-delta ${entry.deltaCredits >= 0 ? 'is-positive' : 'is-negative'}`}
                          data-label={t('account.ledgerChange')}
                        >
                          {entry.deltaCredits >= 0 ? '+' : ''}
                          {formatCredits(entry.deltaCredits)}
                        </span>
                        <span data-label={t('account.ledgerBalance')}>
                          {formatCredits(entry.balanceAfterCredits)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
                <div className="ledger-pagination">
                  <span>{t('account.totalEntries', { count: ledgerTotal })}</span>
                  <div className="ledger-page-controls">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="ledger-page-button"
                      aria-label={t('account.previous')}
                      disabled={page <= 1}
                      onClick={() => setPage((value) => Math.max(1, value - 1))}
                    >
                      <TbChevronLeft size={16} aria-hidden />
                    </Button>
                    {visiblePages.map((item) =>
                      typeof item === 'number' ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className={`ledger-page-button ${page === item ? 'is-active' : ''}`}
                          aria-label={t('account.pageNumber', { page: item })}
                          aria-current={page === item ? 'page' : undefined}
                          key={item}
                          onClick={() => setPage(item)}
                        >
                          {item}
                        </Button>
                      ) : (
                        <span className="ledger-page-ellipsis" aria-hidden key={item}>
                          …
                        </span>
                      )
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="ledger-page-button"
                      aria-label={t('account.next')}
                      disabled={page >= pageCount}
                      onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
                    >
                      <TbChevronRight size={16} aria-hidden />
                    </Button>
                    <select
                      className="ledger-page-size"
                      aria-label={t('account.pageSize')}
                      value={pageSize}
                      onChange={(event) => {
                        setPageSize(Number(event.target.value));
                        setPage(1);
                      }}
                    >
                      {PAGE_SIZE_OPTIONS.map((value) => (
                        <option value={value} key={value}>
                          {t('account.itemsPerPage', { count: value })}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </section>
            </div>
          ) : (
            <div className="plan-page-scroll" data-testid="account-plan-credits-page">
              <section className="plan-page-intro">
                <div>
                  <p>{t('account.planPageIntro')}</p>
                  <div className="plan-balance-line">
                    <strong>
                      {account ? formatCredits(account.balance.availableCredits) : '—'}
                    </strong>
                    <span>{t('account.availableCredits')}</span>
                    {account?.balance.expiresAt ? (
                      <small>
                        {t('account.planCreditsExpire', {
                          credits: formatCredits(account.balance.expiringCredits),
                          date: formatTime(account.balance.expiresAt),
                        })}
                      </small>
                    ) : null}
                  </div>
                </div>
                <div
                  className="current-plan-summary"
                  style={planThemeStyle(account?.currentPlan?.themeColor)}
                >
                  <span>{t('account.currentPlan')}</span>
                  <strong>{account?.currentPlan?.planName || t('account.noPlan')}</strong>
                  <small>
                    {account?.currentPlan
                      ? t('account.planPeriod', {
                          start: formatTime(account.currentPlan.startsAt),
                          end: formatTime(account.currentPlan.endsAt),
                        })
                      : t('account.redeemToActivate')}
                  </small>
                </div>
              </section>

              <section className="plan-catalog" aria-labelledby="plan-catalog-title">
                <div className="plan-catalog-heading">
                  <div className="plan-catalog-heading-main">
                    <h3 id="plan-catalog-title">{t('account.planCatalogTitle')}</h3>
                    <Text
                      as="span"
                      variant="caption"
                      color="tertiary"
                      className="plan-catalog-invoice-tip"
                    >
                      {t('account.planInvoiceTip')}
                    </Text>
                  </div>
                </div>

                {loadingPlans && plans.length === 0 ? (
                  <div className="plan-catalog-state" aria-live="polite">
                    <div className="plan-card-skeleton" />
                    <div className="plan-card-skeleton" />
                  </div>
                ) : plansError && plans.length === 0 ? (
                  <div className="plan-catalog-message" role="alert">
                    <p>{plansError}</p>
                    <Button size="sm" onClick={() => void loadPlans()}>
                      {t('account.retry')}
                    </Button>
                  </div>
                ) : plans.length === 0 ? (
                  <div className="plan-catalog-message">{t('account.planCatalogEmpty')}</div>
                ) : (
                  <div className="plan-card-grid">
                    {plans.map((plan) => {
                      const isCurrent =
                        account?.currentPlan?.planId === plan.id ||
                        account?.currentPlan?.planCode === plan.code;
                      const planActionUrl = plan.pageUrl || redemptionLink?.url || '';
                      const benefits = planBenefits(plan);
                      return (
                        <article
                          className={`billing-plan-card ${isCurrent ? 'is-current' : ''}`}
                          style={planThemeStyle(plan.themeColor)}
                          key={plan.id}
                        >
                          <div className="billing-plan-card-topline">
                            <span>{plan.code}</span>
                            {isCurrent ? (
                              <strong>
                                <TbCheck size={13} aria-hidden />
                                {t('account.planCurrentBadge')}
                              </strong>
                            ) : null}
                          </div>
                          <h4>{plan.name}</h4>
                          <div className="billing-plan-allowance">
                            <strong>{formatCredits(plan.monthlyCredits)}</strong>
                            <span>{t('account.creditsPerMonth')}</span>
                          </div>
                          <p className="billing-plan-description">
                            {plan.description || t('account.planDefaultDescription')}
                          </p>
                          {benefits.length > 0 ? (
                            <ul>
                              {benefits.map((benefit, index) => (
                                <li key={`${plan.id}-benefit-${index}`}>
                                  <TbCheck size={15} aria-hidden />
                                  <span>{benefit}</span>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          {isCurrent ? (
                            <Button type="button" variant="secondary" disabled>
                              {t('account.planCurrentAction')}
                            </Button>
                          ) : planActionUrl ? (
                            <a
                              className="billing-plan-action"
                              href={planActionUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <span>{t('account.planChooseAction', { plan: plan.name })}</span>
                              <TbArrowUpRight size={16} aria-hidden />
                            </a>
                          ) : (
                            <Button type="button" variant="primary" onClick={focusRedemptionCode}>
                              {t('account.planRedeemAction')}
                            </Button>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="redemption-strip">
                <div className="redemption-strip-header">
                  <div>
                    <h3>{t('account.redeemTitle')}</h3>
                    <p>{t('account.redeemDescription')}</p>
                  </div>
                  {redemptionLink ? (
                    <a
                      className="redemption-external-link"
                      href={redemptionLink.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {redemptionLink.text}
                    </a>
                  ) : null}
                </div>
                <form className="redemption-form" onSubmit={redeem}>
                  <Input
                    ref={codeRef}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="CAD-XXXX-XXXX-XXXX-XXXX"
                    aria-label={t('account.redeemCode')}
                    autoComplete="off"
                    required
                    error={Boolean(redeemError)}
                  />
                  <Button variant="primary" type="submit" disabled={redeeming}>
                    {redeeming ? t('account.redeeming') : t('account.redeemAction')}
                  </Button>
                  {redeemError ? (
                    <p className="redemption-message is-error">{redeemError}</p>
                  ) : null}
                  {redeemMessage ? (
                    <p className="redemption-message is-success">{redeemMessage}</p>
                  ) : null}
                </form>
              </section>
            </div>
          )}
        </main>
      </section>
    </div>,
    document.body
  );
}
