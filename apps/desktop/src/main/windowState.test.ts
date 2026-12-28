import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { menuGroups, shortcutLabel, type DesktopOs } from '../shared/menu';
import { DEFAULT_STATE, loadWindowState, nextZoom, placeWindow, saveWindowState } from './windowState';

const main = { x: 0, y: 25, width: 1440, height: 875 };
const second = { x: 1440, y: 0, width: 1920, height: 1080 };

test('窗口放回上次的位置，屏幕没了就居中', () => {
  const saved = { x: 1600, y: 100, width: 1200, height: 800 };
  assert.deepEqual(placeWindow(saved, [main, second]), { width: 1200, height: 800, x: 1600, y: 100 });
  assert.deepEqual(placeWindow(saved, [main]), { width: 1440, height: 875 });
  assert.deepEqual(placeWindow(undefined, [second]), { width: 1440, height: 920 });
  // 一半在屏幕外的收进来；比屏幕大的缩小。
  assert.deepEqual(placeWindow({ x: -500, y: 600, width: 1000, height: 700 }, [main]), { width: 1000, height: 700, x: 0, y: 200 });
  assert.deepEqual(placeWindow({ x: 0, y: 0, width: 3000, height: 2000 }, [main]), { width: 1440, height: 875, x: 0, y: 25 });
});

test('缩放一档一档来，小屏幕不放到界面放不下', () => {
  assert.equal(nextZoom(1, 1, 1440), 1.1);
  assert.equal(nextZoom(1.25, 1, 1440), 1.5);
  assert.equal(nextZoom(1.25, 1, 1280), 1.25);
  assert.equal(nextZoom(0.8, -1, 1440), 0.8);
});

test('窗口记录存取；文件坏了用默认的', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'innotitan-window-')), 'window.json');
  assert.deepEqual(loadWindowState(path), DEFAULT_STATE);
  const state = { bounds: main, maximized: true, zoom: 1.25, colors: { ...DEFAULT_STATE.colors, dark: true } };
  saveWindowState(path, state);
  assert.deepEqual(loadWindowState(path), state);
  for (const broken of ['{', 'null', '{"zoom":9,"bounds":{"x":1},"colors":{"background":"red"}}']) {
    writeFileSync(path, broken);
    assert.deepEqual({ bounds: undefined, ...loadWindowState(path) }, { bounds: undefined, ...DEFAULT_STATE });
  }
});

test('快捷键按系统显示，同一个系统里不重复', () => {
  assert.equal(shortcutLabel('Mod+Shift+S', 'darwin'), '⇧⌘S');
  assert.equal(shortcutLabel('Mod+Shift+S', 'win32'), 'Ctrl+Shift+S');
  assert.equal(shortcutLabel('Mod+Enter', 'darwin'), '⌘↩');
  for (const os of ['darwin', 'win32', 'linux'] satisfies DesktopOs[]) {
    const keys = menuGroups(os, 'zh-CN').flatMap((group) => group.entries.flatMap((entry) => (entry === 'separator' || !entry.keys ? [] : [entry.keys])));
    assert.equal(new Set(keys).size, keys.length, os);
  }
});
