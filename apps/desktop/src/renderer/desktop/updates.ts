// 更新的状态和文案，“关于”页和右下角的提示共用。

import { useEffect, useState } from 'react';
import type { UpdateInfo, UpdateStatus } from '../../shared/bridge';
import { confirmDialog } from '../dialogService.web';
import { desktopBridge } from './kernel';

export function useUpdateInfo(): UpdateInfo | null {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  useEffect(() => {
    const { updates } = desktopBridge();
    let live = true;
    const stop = updates.onStatus((status) => setInfo((now) => now && { ...now, status }));
    void updates.info().then((next) => live && setInfo(next));
    return () => {
      live = false;
      stop();
    };
  }, []);
  return info;
}

const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;

export function describeUpdate(status: UpdateStatus): string {
  switch (status.phase) {
    case 'idle':
      return '还没有检查过';
    case 'checking':
      return '正在检查…';
    case 'latest':
      return '已经是最新版本';
    case 'downloading':
      return `正在下载 ${status.version}：${status.percent}%${status.bytes ? `（共 ${megabytes(status.bytes)}）` : ''}`;
    case 'ready':
      return `${status.version} 已经下载好，重启后生效`;
    case 'manual':
      return `有新版本 ${status.version}，需要下载安装包来更新`;
    case 'error':
      return `更新没有成功：${status.message}`;
    case 'disabled':
      return status.message;
  }
}

export async function restartToUpdate(): Promise<void> {
  const { updates } = desktopBridge();
  if (await updates.restart(false)) return;
  const go = await confirmDialog('AI 还在处理一段对话，现在重启会中断它。', {
    title: '重启并更新',
    okLabel: '仍然重启',
    cancelLabel: '等它做完',
  });
  if (go) await updates.restart(true);
}
