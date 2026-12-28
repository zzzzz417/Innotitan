// 窗口的位置大小、界面缩放和标题栏颜色：记在界面数据目录的 window.json，下次照原样打开。

import { readFileSync, writeFileSync } from 'node:fs';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 页面主题的颜色：开窗时的底色、Windows / Linux 标题栏按钮的底色和图标色。 */
export interface ChromeColors {
  background: string;
  titleBar: string;
  symbol: string;
  dark: boolean;
}

export interface WindowState {
  bounds?: Rect;
  maximized: boolean;
  zoom: number;
  colors: ChromeColors;
}

/** 标题栏高度（界面 100% 时），和 `desktop.css` 的 `--app-header-h` 一致。 */
export const TITLE_BAR_HEIGHT = 44;
export const MIN_SIZE = { width: 900, height: 600 };
const DEFAULT_SIZE = { width: 1440, height: 920 };
const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];

export const DEFAULT_STATE: WindowState = {
  maximized: false,
  zoom: 1,
  colors: { background: '#f7f3ea', titleBar: '#fffaf0', symbol: '#111827', dark: false },
};

const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

export function parseColors(value: unknown): ChromeColors | null {
  const colors = value as ChromeColors | null | undefined;
  if (!colors || !isColor(colors.background) || !isColor(colors.titleBar) || !isColor(colors.symbol)) return null;
  return {
    background: colors.background,
    titleBar: colors.titleBar,
    symbol: colors.symbol,
    dark: colors.dark === true,
  };
}

/** 读上次的窗口；文件没有或坏了就用默认的。 */
export function loadWindowState(path: string): WindowState {
  let raw: Partial<WindowState> | null;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<WindowState> | null;
  } catch {
    return { ...DEFAULT_STATE };
  }
  const bounds = raw?.bounds;
  const valid = bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every((n) => Number.isFinite(n));
  return {
    bounds: valid ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : undefined,
    maximized: raw?.maximized === true,
    zoom: ZOOM_STEPS.includes(raw?.zoom ?? 0) ? raw!.zoom! : 1,
    colors: parseColors(raw?.colors) ?? DEFAULT_STATE.colors,
  };
}

export function saveWindowState(path: string, state: WindowState): void {
  try {
    writeFileSync(path, JSON.stringify(state));
  } catch {
    // 记不住窗口位置不影响使用。
  }
}

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/**
 * 开窗的位置大小：上次的窗口还有一部分在某个屏幕上就放回那里（超出屏幕的收进来）；
 * 屏幕拔掉了或第一次打开就居中，不给坐标。`screens` 是各屏幕的可用区域，主屏在最前。
 */
export function placeWindow(saved: Rect | undefined, screens: Rect[]): { width: number; height: number; x?: number; y?: number } {
  const home = saved && [...screens].sort((a, b) => overlap(saved, b) - overlap(saved, a))[0];
  const visible = saved && home && overlap(saved, home) > 0;
  const area = visible ? home : screens[0];
  const size = visible ? saved : DEFAULT_SIZE;
  const width = area ? clamp(size.width, Math.min(MIN_SIZE.width, area.width), area.width) : size.width;
  const height = area ? clamp(size.height, Math.min(MIN_SIZE.height, area.height), area.height) : size.height;
  if (!visible || !area) return { width, height };
  return {
    width,
    height,
    x: clamp(saved.x, area.x, area.x + area.width - width),
    y: clamp(saved.y, area.y, area.y + area.height - height),
  };
}

/** 缩放一档。放大后窗口的可用宽度不能小于界面的最小宽度，所以小屏幕放不到最大。 */
export function nextZoom(current: number, step: 1 | -1, screenWidth: number): number {
  const index = ZOOM_STEPS.indexOf(current);
  const next = ZOOM_STEPS[(index < 0 ? ZOOM_STEPS.indexOf(1) : index) + step];
  if (next === undefined || (step > 0 && MIN_SIZE.width * next > screenWidth)) return current;
  return next;
}
