import { useEffect } from 'react';
import { desktopBridge } from './kernel';
import { useViewedTitle } from './viewedFile';

/** 窗口标题（任务栏、调度中心、切换窗口时看到的）跟着当前项目和正在看的文件。 */
export function DesktopWindowTitle() {
  const title = useViewedTitle();
  useEffect(() => {
    desktopBridge().window.setTitle(title ? `${title} — INNO Studio` : 'INNO Studio');
  }, [title]);
  return null;
}
