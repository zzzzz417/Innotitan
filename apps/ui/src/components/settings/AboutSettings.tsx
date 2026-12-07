import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { getOrCreateAiUsageDid } from '../../services/aiUsageService';
import { buildCadRequestUrl } from '../../services/cadRequestContext';
import { useAuthSession } from '../../stores/authStore';
import { BrandLogo } from '../BrandLogo';
import { Button, Text } from '../ui';
import { SettingsCard, SettingsCardSection } from './SettingsPrimitives';

interface VersionResponse {
  code: number;
  data?: {
    gitSha?: string;
  };
}

function IdentifierRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Text variant="caption" color="tertiary">
        {label}
      </Text>
      <code
        className="break-all text-xs leading-5"
        style={{ color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}
      >
        {value}
      </code>
    </div>
  );
}

interface AboutSettingsProps {
  onDeveloperModeUnlock?: () => void;
}

const DEVELOPER_MODE_UNLOCK_CLICK_COUNT = 8;

export function AboutSettings({ onDeveloperModeUnlock }: AboutSettingsProps) {
  const session = useAuthSession();
  const unavailable = t('settings.aboutShaUnavailable');
  const frontendGitSha = import.meta.env?.VITE_FRONTEND_GIT_SHA?.trim() || unavailable;
  const [backendGitSha, setBackendGitSha] = useState(t('settings.aboutShaLoading'));
  const logoClickCountRef = useRef(0);
  const did = getOrCreateAiUsageDid();

  const handleLogoClick = () => {
    logoClickCountRef.current += 1;
    if (logoClickCountRef.current === DEVELOPER_MODE_UNLOCK_CLICK_COUNT) {
      onDeveloperModeUnlock?.();
    }
  };

  useEffect(() => {
    let active = true;

    void fetch(buildCadRequestUrl('/api/version'), {
      headers: {
        Accept: 'application/json',
      },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = (await response.json()) as VersionResponse;
        const sha = payload.code === 200 ? payload.data?.gitSha?.trim() : null;
        if (active) setBackendGitSha(sha || unavailable);
      })
      .catch(() => {
        if (active) setBackendGitSha(unavailable);
      });

    return () => {
      active = false;
    };
  }, [unavailable]);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-5" data-testid="about-settings">
      <div className="flex justify-center px-6 pb-2 pt-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto p-0 focus:ring-0 focus:ring-offset-0"
          style={{ cursor: 'default', boxShadow: 'none' }}
          onClick={handleLogoClick}
        >
          <BrandLogo compact />
        </Button>
      </div>

      <SettingsCard>
        <SettingsCardSection>
          <IdentifierRow
            label={t('settings.aboutUid')}
            value={session ? String(session.user.userId) : t('settings.aboutUidSignedOut')}
          />
        </SettingsCardSection>
        <SettingsCardSection divided>
          <IdentifierRow label={t('settings.aboutDid')} value={did} />
        </SettingsCardSection>
        <SettingsCardSection divided>
          <IdentifierRow label={t('settings.aboutFrontendGitSha')} value={frontendGitSha} />
        </SettingsCardSection>
        <SettingsCardSection divided>
          <IdentifierRow label={t('settings.aboutBackendGitSha')} value={backendGitSha} />
        </SettingsCardSection>
      </SettingsCard>
    </div>
  );
}
