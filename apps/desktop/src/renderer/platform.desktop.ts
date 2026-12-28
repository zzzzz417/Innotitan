// 桌面端的 platform：项目文件本来就实时存在工作区目录里，“保存”是立即写盘，不弹浏览器那种另存对话框；
// “另存一份”只写出一个副本，项目里的文件不改名。其余照用 Web 端的实现。

import type { PlatformBridge } from '../../../ui/src/platform/types';
import { getProjectState, getProjectStore } from '../../../ui/src/stores/projectStore';
import { notifySuccess } from '../../../ui/src/utils/notifications';
import { getPlatform as getWebPlatform, initializePlatform as initializeWebPlatform } from './platform.web';

export * from './platform.web';

const adapted = new WeakSet<PlatformBridge>();

function adapt(platform: PlatformBridge): PlatformBridge {
  if (adapted.has(platform)) return platform;
  adapted.add(platform);
  const saveCopy = platform.fileSaveAs.bind(platform);
  // 都返回 null：App 收到路径会把项目文件改成那个名字。
  platform.fileSave = async () => {
    const { flushWorkspace } = await import('./desktop/workspace');
    await flushWorkspace();
    const store = getProjectStore().getState();
    for (const [path, file] of Object.entries(getProjectState().files)) {
      if (file.isDirty) store.markFileSaved(path, file.content);
    }
    notifySuccess('已保存', { toastId: 'save-success' });
    return null;
  };
  platform.fileSaveAs = async (...args) => {
    const name = await saveCopy(...args);
    if (name) notifySuccess(`已另存为 ${name}`, { toastId: 'save-success' });
    return null;
  };
  return platform;
}

export const getPlatform = (): PlatformBridge => adapt(getWebPlatform());
export const initializePlatform = async (): Promise<PlatformBridge> => adapt(await initializeWebPlatform());
