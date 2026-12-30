// 设置里的“关于”：桌面端的版本和更新。Web 端的这一页是账号和前后端的提交号。

import { useRef } from 'react';
import { BrandLogo } from '@ui/components/BrandLogo';
import { Button } from '@ui/components/ui';
import { SettingsCard, SettingsCardHeader, SettingsControlRow } from '@ui/components/settings/SettingsPrimitives';
import { desktopBridge } from './desktop/kernel';
import { UpdateAction } from './desktop/UpdateNotice';
import { describeUpdate, useUpdateInfo } from './desktop/updates';

interface AboutSettingsProps {
  onDeveloperModeUnlock?: () => void;
}

/** 同 Web 端：连点商标打开开发者选项。 */
const UNLOCK_CLICKS = 8;

export function AboutSettings({ onDeveloperModeUnlock }: AboutSettingsProps) {
  const info = useUpdateInfo();
  const clicks = useRef(0);
  const phase = info?.status.phase;
  const busy = phase === 'checking' || phase === 'downloading';

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-5" data-testid="about-settings">
      <div className="flex justify-center px-6 pb-2 pt-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto p-0 focus:ring-0 focus:ring-offset-0"
          style={{ cursor: 'default', boxShadow: 'none' }}
          onClick={() => {
            clicks.current += 1;
            if (clicks.current === UNLOCK_CLICKS) onDeveloperModeUnlock?.();
          }}
        >
          <BrandLogo compact />
        </Button>
      </div>

      {info ? (
        <SettingsCard>
          <SettingsCardHeader title={`版本 ${info.version}`} />
          <SettingsControlRow
            label="更新"
            description={<span data-testid="update-status">{describeUpdate(info.status)}</span>}
            control={
              phase === 'ready' || phase === 'manual' ? (
                <UpdateAction status={info.status} />
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  data-testid="update-check"
                  disabled={busy || phase === 'disabled'}
                  onClick={() => void desktopBridge().updates.check()}
                >
                  检查更新
                </Button>
              )
            }
          />
          <SettingsControlRow
            divided
            label={info.auto ? '自动检查并下载' : '自动检查已关闭'}
            description={
              <span style={{ overflowWrap: 'anywhere' }}>
                {info.url ? `更新来源：${info.url}` : '配置目录的 settings.json 里 update.url 写得不对。'}
                <br />
                在配置目录的 settings.json 里用 update.url 换来源，用 update.auto 开关自动检查。
              </span>
            }
          />
        </SettingsCard>
      ) : null}
    </div>
  );
}
