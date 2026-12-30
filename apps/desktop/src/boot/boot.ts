// 外壳：应用的入口，跟着安装包走，不会被热更新。选一版载荷（下载的，或安装包自带的），加载它的主进程。
// 这里要尽量少改：改了要用户重新装安装包才生效。

import { appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app } from 'electron';
import builtinKeys from '../../update-keys.json';
import { dropActive, readState, selectPayload, versionDir, writeState, type Boot } from '../main/release.js';

const dev = !app.isPackaged;
if (dev && process.env.INNOTITAN_DESKTOP_USER_DATA) app.setPath('userData', process.env.INNOTITAN_DESKTOP_USER_DATA);

// 已经开着一个：交给它，这次不算启动。
if (!app.requestSingleInstanceLock()) app.quit();
else await start();

async function start(): Promise<void> {
  // 开发自测：INNOTITAN_DESKTOP_UPDATE_KEY=公钥 时，没打包也走更新。
  const testKey = dev ? process.env.INNOTITAN_DESKTOP_UPDATE_KEY : undefined;
  const keys: string[] = testKey ? [testKey] : builtinKeys;
  const disabled = dev && !testKey ? '开发版不更新' : keys.length === 0 ? '这个安装包没有配置更新公钥' : undefined;
  const updates = join(process.env.INNOTITAN_HOME || join(homedir(), '.innotitan'), 'updates');
  const platform = `${process.platform}-${process.arch}`;
  const exe = process.platform === 'win32' ? 'innotitan.exe' : 'innotitan';

  const builtin = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const shell = { version: app.getVersion(), keys, platform, electron: process.versions.electron! };
  let version: string | null = null;
  if (!disabled) {
    try {
      version = selectPayload(updates, shell, log);
    } catch (error) {
      log(`选版本出错，用安装包自带的：${String(error)}`);
    }
  }

  const root = version ? versionDir(updates, version) : builtin;
  const update = (change: (state: ReturnType<typeof readState>) => ReturnType<typeof readState>) => {
    const state = readState(updates);
    // 运行中可能已经下好了更新的一版，那时记录说的不是现在这一版。
    if (version && state.active === version && !state.confirmed) writeState(updates, change(state));
  };
  const boot: Boot = {
    version: version ?? shell.version,
    root,
    kernel: version
      ? join(root, 'bin', exe)
      : dev
        ? resolve(app.getAppPath(), '../../target/debug', exe) // 开发时用仓库里编译出来的内核（先 cargo build）。
        : join(process.resourcesPath, 'bin', exe),
    platform,
    keys,
    updates: disabled ? null : updates,
    disabled,
    confirm: () => update((state) => ({ ...state, confirmed: true, tries: 0 })),
    forgive: () => update((state) => ({ ...state, tries: Math.max(0, state.tries - 1) })),
  };
  (globalThis as { innotitanBoot?: Boot }).innotitanBoot = boot;

  try {
    // 要等它加载完：里面有必须在 app ready 之前做的事（注册 app:// 协议）。
    await import(pathToFileURL(join(root, 'main', 'main.mjs')).href);
  } catch (error) {
    if (!version) throw error;
    log(`${version} 加载失败，换回上一版：${error instanceof Error ? error.stack : String(error)}`);
    writeState(updates, dropActive(readState(updates), true));
    app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : undefined);
    app.exit(1);
  }
}

function log(line: string): void {
  if (dev) console.error(`[更新] ${line}`);
  try {
    appendFileSync(join(app.getPath('logs'), 'update.log'), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // 日志写不了不影响启动。
  }
}
