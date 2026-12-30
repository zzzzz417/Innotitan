import { Menu, type MenuItemConstructorOptions } from 'electron';
import { accelerator, menuGroups, type Command, type DesktopOs, type MenuLocale } from '../shared/menu.js';

/** 剪贴板操作用系统角色：对话框、输入法这些原生控件里也能用。 */
const ROLES: Partial<Record<Command, MenuItemConstructorOptions['role']>> = {
  cut: 'cut',
  copy: 'copy',
  paste: 'paste',
  selectAll: 'selectAll',
};

/**
 * 装上应用菜单。Windows / Linux 的窗口没有系统标题栏，菜单不显示，只注册快捷键（页面里另画一份）。
 * 页面处理掉的按键（编辑器里的 ⌘Z 之类）不会再触发菜单。
 */
export function installMenu(os: DesktopOs, locale: MenuLocale, name: string, run: (command: Command) => void): void {
  const t = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const groups: MenuItemConstructorOptions[] = menuGroups(os, locale).map((group) => ({
    label: group.label,
    ...(group.id === 'help' ? { role: 'help' as const } : {}),
    submenu: group.entries.map((entry): MenuItemConstructorOptions => {
      if (entry === 'separator') return { type: 'separator' };
      const role = ROLES[entry.id];
      return {
        id: entry.id,
        label: entry.label,
        accelerator: entry.keys && accelerator(entry.keys),
        ...(role ? { role } : { click: () => run(entry.id) }),
      };
    }),
  }));
  if (os === 'darwin') {
    groups.unshift({
      label: name,
      submenu: [
        { role: 'about', label: t(`关于 ${name}`, `About ${name}`) },
        { id: 'checkUpdates', label: t('检查更新…', 'Check for Updates…'), click: () => run('checkUpdates') },
        { type: 'separator' },
        { id: 'settings', label: t('设置…', 'Settings…'), accelerator: 'Cmd+,', click: () => run('settings') },
        { type: 'separator' },
        { role: 'services', label: t('服务', 'Services') },
        { type: 'separator' },
        { role: 'hide', label: t(`隐藏 ${name}`, `Hide ${name}`) },
        { role: 'hideOthers', label: t('隐藏其他', 'Hide Others') },
        { role: 'unhide', label: t('全部显示', 'Show All') },
        { type: 'separator' },
        { role: 'quit', label: t(`退出 ${name}`, `Quit ${name}`) },
      ],
    });
    groups.splice(-1, 0, {
      label: t('窗口', 'Window'),
      role: 'window',
      submenu: [
        { role: 'minimize', label: t('最小化', 'Minimize') },
        { role: 'zoom', label: t('缩放', 'Zoom') },
        { type: 'separator' },
        { role: 'front', label: t('前置全部窗口', 'Bring All to Front') },
      ],
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(groups));
}
