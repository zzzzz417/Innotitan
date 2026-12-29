// 顶栏和系统标题栏合成一条之后，页面这边要做的：告诉样式是什么系统、是不是全屏，把主题颜色报给窗口。

import { THEME_APPLIED_EVENT, type ThemeChromeState } from '@ui/themes';
import type { WindowChrome } from '../../shared/bridge';
import { desktopBridge } from './kernel';

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

/** 任意写法的颜色 → `#rrggbb`；带透明度的不认。 */
function toHex(color: string, fallback: string): string {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return fallback;
  context.fillStyle = fallback;
  context.fillStyle = color.trim();
  return /^#[0-9a-f]{6}$/i.test(context.fillStyle) ? context.fillStyle : fallback;
}

function hexToRgb(hex: string): Rgb {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function rgbToHex([r, g, b]: Rgb): string {
  const toByte = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function parseCssRgba(color: string): Rgba | null {
  const match = color.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+%?))?\s*\)$/i);
  if (!match) return null;
  let alpha = 1;
  if (match[4] !== undefined) {
    alpha = match[4].endsWith('%') ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3]), Math.max(0, Math.min(1, alpha))];
}

function blendOver(base: Rgb, [sr, sg, sb, alpha]: Rgba): Rgb {
  const inv = 1 - alpha;
  return [sr * alpha + base[0] * inv, sg * alpha + base[1] * inv, sb * alpha + base[2] * inv];
}

/**
 * Windows / Linux 的窗口按钮（titleBarOverlay）画在网页 DOM 之上，网页里的全屏弹窗遮罩盖不住它。
 * 从右上角命中测试拿到覆盖整个视口的固定遮罩层，把它的半透明颜色叠到标题栏底色和图标色上同步更新。
 */
function sampleBackdropOverlays(): Rgba[] {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (width < 16 || height < 16) return [];
  const overlays: Rgba[] = [];
  for (const element of document.elementsFromPoint(width - 8, 8)) {
    if (!(element instanceof HTMLElement)) continue;
    const style = getComputedStyle(element);
    if (style.position !== 'fixed') continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < width - 2 || rect.height < height - 2) continue;
    const opacity = Number(style.opacity);
    if (!Number.isFinite(opacity) || opacity <= 0) continue;
    const rgba = parseCssRgba(style.backgroundColor);
    if (!rgba) continue;
    const alpha = rgba[3] * opacity;
    if (alpha > 0.01) overlays.push([rgba[0], rgba[1], rgba[2], alpha]);
  }
  // elementsFromPoint 从上到下返回，叠加时从最底层遮罩开始往里混。
  overlays.reverse();
  return overlays;
}

export function installWindowChrome(): void {
  const root = document.documentElement;
  const bridge = desktopBridge().window;
  root.dataset.os = bridge.os;
  bridge.onInfo(({ fullscreen, zoom }) => {
    root.dataset.fullscreen = String(fullscreen);
    root.style.setProperty('--window-zoom', String(zoom));
  });

  let baseChrome: WindowChrome | null = null;
  let lastKey = '';
  let rafId = 0;

  const syncOverlayChrome = () => {
    rafId = 0;
    if (!baseChrome) return;
    const overlays = sampleBackdropOverlays();
    let titleBarRgb = hexToRgb(baseChrome.titleBar);
    let symbolRgb = hexToRgb(baseChrome.symbol);
    for (const overlay of overlays) {
      titleBarRgb = blendOver(titleBarRgb, overlay);
      symbolRgb = blendOver(symbolRgb, overlay);
    }
    const transient = overlays.length > 0;
    const titleBar = transient ? rgbToHex(titleBarRgb) : baseChrome.titleBar;
    const symbol = transient ? rgbToHex(symbolRgb) : baseChrome.symbol;
    const key = `${titleBar}|${symbol}|${transient}`;
    if (key === lastKey) return;
    lastKey = key;
    bridge.setChrome({
      ...baseChrome,
      titleBar,
      symbol,
      transient,
    });
  };

  const scheduleSync = () => {
    if (rafId || (bridge.os !== 'win32' && bridge.os !== 'linux')) return;
    rafId = requestAnimationFrame(syncOverlayChrome);
  };

  root.addEventListener(THEME_APPLIED_EVENT, (event) => {
    const { backgroundColor, colorScheme } = (event as CustomEvent<ThemeChromeState>).detail;
    const style = getComputedStyle(root);
    const dark = colorScheme === 'dark';
    const background = toHex(backgroundColor, dark ? '#0d1117' : '#f7f3ea');
    baseChrome = {
      background,
      titleBar: toHex(style.getPropertyValue('--bg-secondary'), background),
      symbol: toHex(style.getPropertyValue('--text-primary'), dark ? '#ffffff' : '#111827'),
      dark,
    };
    lastKey = `${baseChrome.titleBar}|${baseChrome.symbol}|false`;
    bridge.setChrome(baseChrome);
    scheduleSync();
  });

  if (bridge.os === 'win32' || bridge.os === 'linux') {
    const observer = new MutationObserver(scheduleSync);
    const startObserver = () => {
      if (document.body) {
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style'],
        });
      }
    };
    if (document.body) startObserver();
    else window.addEventListener('DOMContentLoaded', startObserver, { once: true });
  }

  // 预览窄的时候工具条只剩图标，悬停时要能看到名字。
  document.addEventListener('pointerover', (event) => {
    const button = (event.target as Element).closest?.('.preview-action-group > button') as HTMLElement | null | undefined;
    if (button && !button.title) button.title = button.textContent?.trim() ?? '';
  });
}
