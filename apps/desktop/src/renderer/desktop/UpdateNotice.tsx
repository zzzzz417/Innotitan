// 右下角的更新提示。自动检查只在有结果要用户决定时出现；从菜单点“检查更新”时一直显示进展。

import { useEffect, useState } from 'react';
import { Button, Text } from '@ui/components/ui';
import type { UpdateStatus } from '../../shared/bridge';
import { desktopBridge } from './kernel';
import { describeUpdate, restartToUpdate, useUpdateInfo } from './updates';

export function UpdateNotice() {
  const info = useUpdateInfo();
  const [asked, setAsked] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    const { updates } = desktopBridge();
    updates.pageReady();
    return updates.onAsk(() => {
      setAsked(true);
      setDismissed(null);
    });
  }, []);

  if (!info) return null;
  const { status } = info;
  const decide = status.phase === 'ready' || status.phase === 'manual';
  if (!asked && !(decide && dismissed !== status.version)) return null;

  const close = () => {
    setAsked(false);
    if (decide) setDismissed(status.version);
  };
  return (
    <div
      role="status"
      data-testid="update-notice"
      className="fixed rounded-xl flex flex-col"
      style={{
        right: 16,
        bottom: 16,
        zIndex: 9000,
        width: 320,
        padding: 'var(--space-3) var(--space-4)',
        gap: 'var(--space-3)',
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border-primary)',
        boxShadow: '0 8px 24px rgb(0 0 0 / 18%)',
      }}
    >
      <Text variant="section-heading">{decide ? '有新版本' : '检查更新'}</Text>
      <Text variant="caption" color="secondary" style={{ overflowWrap: 'anywhere' }}>
        {describeUpdate(status)}
        {status.phase === 'latest' ? `（${info.version}）` : ''}
      </Text>
      <div className="flex justify-end" style={{ gap: 'var(--space-2)' }}>
        <Button type="button" size="sm" variant="ghost" onClick={close}>
          {decide ? '以后再说' : '关闭'}
        </Button>
        <UpdateAction status={status} />
      </div>
    </div>
  );
}

/** 当前状态下能做的那一步；没有就不显示。 */
export function UpdateAction({ status }: { status: UpdateStatus }) {
  if (status.phase === 'ready') {
    return (
      <Button type="button" size="sm" variant="primary" data-testid="update-restart" onClick={() => void restartToUpdate()}>
        重启并更新
      </Button>
    );
  }
  if (status.phase === 'manual') {
    const { url } = status;
    return (
      <Button type="button" size="sm" variant="primary" data-testid="update-download" onClick={() => void desktopBridge().openExternal(url)}>
        下载安装包
      </Button>
    );
  }
  return null;
}
