// 顶栏和系统标题栏合成一条之后，页面这边要做的：告诉样式是什么系统、是不是全屏，把主题颜色报给窗口。

import { THEME_APPLIED_EVENT, type ThemeChromeState } from '@ui/themes';
import { desktopBridge } from './kernel';

/** 任意写法的颜色 → `#rrggbb`；带透明度的不认。 */
function toHex(color: string, fallback: string): string {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return fallback;
  context.fillStyle = fallback;
  context.fillStyle = color.trim();
  return /^#[0-9a-f]{6}$/i.test(context.fillStyle) ? context.fillStyle : fallback;
}

export function installWindowChrome(): void {
  const root = document.documentElement;
  const bridge = desktopBridge().window;
  root.dataset.os = bridge.os;
  bridge.onInfo(({ fullscreen, zoom }) => {
    root.dataset.fullscreen = String(fullscreen);
    root.style.setProperty('--window-zoom', String(zoom));
  });

  root.addEventListener(THEME_APPLIED_EVENT, (event) => {
    const { backgroundColor, colorScheme } = (event as CustomEvent<ThemeChromeState>).detail;
    const style = getComputedStyle(root);
    const dark = colorScheme === 'dark';
    const background = toHex(backgroundColor, dark ? '#0d1117' : '#f7f3ea');
    bridge.setChrome({
      background,
      titleBar: toHex(style.getPropertyValue('--bg-secondary'), background),
      symbol: toHex(style.getPropertyValue('--text-primary'), dark ? '#ffffff' : '#111827'),
      dark,
    });
  });

  // 预览窄的时候工具条只剩图标，悬停时要能看到名字。
  document.addEventListener('pointerover', (event) => {
    const button = (event.target as Element).closest?.('.preview-action-group > button') as HTMLElement | null | undefined;
    if (button && !button.title) button.title = button.textContent?.trim() ?? '';
  });
}
