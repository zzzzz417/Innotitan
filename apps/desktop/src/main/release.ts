// 热更新里外壳（src/boot）和主进程共用的部分：发布清单的验签、版本目录、当前用哪一版的记录。不依赖 Electron。
//
// 目录 `<数据目录>/updates`：
//   state.json              用哪一版、有没有确认能用
//   versions/<版本>/        一版完整的载荷：main、preload、renderer、bin，和签过名的清单 release.json
//   downloads/              下载到一半的文件
//
// 外壳装在安装包里，不会跟着热更新：改了清单、state.json 或 `Boot` 的格式，要把 SHELL 加一，让用户换安装包。

import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 外壳的版本。 */
export const SHELL = 1;
/** 新版连着这么多次没能正常启动，就退回上一版。 */
export const MAX_TRIES = 2;

export interface ReleaseFile {
  /** 载荷里的相对路径，用 `/` 分隔。 */
  path: string;
  size: number;
  sha256: string;
}

export interface ReleaseManifest {
  format: 1;
  version: string;
  /** `process.platform`-`process.arch`。 */
  platform: string;
  /** 这一版配的 Electron；和装着的不一样就要换安装包。 */
  electron: string;
  shell: number;
  /** 下载的单位：若干文件首尾相接后 gzip。 */
  packs: Array<{ asset: string; size: number; files: ReleaseFile[] }>;
  /** 完整的安装包。 */
  installer: { asset: string; size: number; sha256: string };
}

export interface UpdateState {
  active: string | null;
  previous: string | null;
  /** `active` 启动了几次还没确认能用。 */
  tries: number;
  confirmed: boolean;
  /** 起不来、退回过的版本，不再自动装。 */
  rejected: string[];
}

/** 外壳交给主进程的东西（`globalThis.innotitanBoot`）。 */
export interface Boot {
  /** 正在跑的载荷的版本。 */
  version: string;
  /** 载荷目录。 */
  root: string;
  kernel: string;
  platform: string;
  keys: string[];
  /** 更新目录；不支持更新时为 null，原因在 `disabled`。 */
  updates: string | null;
  disabled?: string;
  /** 这一版能用：页面和内核都起来了。 */
  confirm(): void;
  /** 刚打开就正常退出，不算启动失败。 */
  forgive(): void;
}

export const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
export const versionDir = (updates: string, version: string): string => join(updates, 'versions', version);

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const ASSET = /^[\w.-]+$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** 按 semver 比较：负数、0、正数。预发布版比正式版旧。 */
export function compareVersions(a: string, b: string): number {
  const split = (version: string) => {
    const [core, ...rest] = version.split('+')[0]!.split('-');
    return { core: core!.split('.').map(Number), pre: rest.join('-') };
  };
  const [x, y] = [split(a), split(b)];
  for (let i = 0; i < 3; i += 1) {
    const diff = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (diff) return diff;
  }
  if (!x.pre || !y.pre) return Number(!x.pre) - Number(!y.pre);
  const [p, q] = [x.pre.split('.'), y.pre.split('.')];
  for (let i = 0; i < Math.max(p.length, q.length); i += 1) {
    const [m, n] = [p[i], q[i]];
    if (m === n) continue;
    if (m === undefined) return -1;
    if (n === undefined) return 1;
    const [mn, nn] = [/^\d+$/.test(m), /^\d+$/.test(n)];
    if (mn && nn) return Number(m) - Number(n);
    if (mn !== nn) return mn ? -1 : 1;
    return m < n ? -1 : 1;
  }
  return 0;
}

function safePath(path: unknown): boolean {
  return (
    typeof path === 'string' &&
    /^(main|preload|renderer|bin)\//.test(path) &&
    !/[\\:\0]/.test(path) &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

const size = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

/** 验签并检查清单；`text` 是 `{ manifest, signature }`，签的是 `manifest` 这个字符串的原文。 */
export function openManifest(text: string, keys: string[], platform: string): ReleaseManifest {
  const { manifest, signature } = JSON.parse(text) as { manifest: unknown; signature: unknown };
  if (typeof manifest !== 'string' || typeof signature !== 'string') throw new Error('更新清单格式不对');
  const signed = keys.some((key) =>
    verify(
      null,
      Buffer.from(manifest),
      createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }),
      Buffer.from(signature, 'base64')
    )
  );
  if (!signed) throw new Error('更新清单的签名不对');
  const release = JSON.parse(manifest) as ReleaseManifest;
  if (release.format !== 1) throw new Error('这个版本的更新清单要用新的安装包');
  if (release.platform !== platform) throw new Error(`更新清单是 ${release.platform} 的，不是 ${platform}`);
  const files = release.packs.flatMap((pack) => pack.files);
  const ok =
    VERSION.test(release.version) &&
    release.packs.every((pack) => ASSET.test(pack.asset) && size(pack.size)) &&
    files.every((file) => safePath(file.path) && size(file.size) && SHA256.test(file.sha256)) &&
    ASSET.test(release.installer.asset) &&
    size(release.installer.size) &&
    SHA256.test(release.installer.sha256);
  if (!ok) throw new Error('更新清单内容不对');
  return release;
}

/** 检查一版载荷：清单签过名、配得上这个外壳、每个文件都没被改过。不对就抛错。 */
export function checkPayload(dir: string, version: string, shell: { keys: string[]; platform: string; electron: string }): void {
  const release = openManifest(readFileSync(join(dir, 'release.json'), 'utf8'), shell.keys, shell.platform);
  if (release.version !== version) throw new Error(`目录里是 ${release.version}，不是 ${version}`);
  if (release.electron !== shell.electron || release.shell !== SHELL) throw new Error('和安装的外壳不配');
  for (const file of release.packs.flatMap((pack) => pack.files)) {
    if (sha256(readFileSync(join(dir, file.path))) !== file.sha256) throw new Error(`${file.path} 被改过`);
  }
}

const EMPTY: UpdateState = { active: null, previous: null, tries: 0, confirmed: true, rejected: [] };

export function readState(updates: string): UpdateState {
  try {
    const raw = JSON.parse(readFileSync(join(updates, 'state.json'), 'utf8')) as Partial<UpdateState>;
    const version = (value: unknown) => (typeof value === 'string' && VERSION.test(value) ? value : null);
    return {
      active: version(raw.active),
      previous: version(raw.previous),
      tries: size(raw.tries) ? raw.tries! : 0,
      confirmed: raw.confirmed === true,
      rejected: Array.isArray(raw.rejected) ? raw.rejected.filter((item) => version(item) !== null) : [],
    };
  } catch {
    return { ...EMPTY, rejected: [] };
  }
}

export function writeState(updates: string, state: UpdateState): void {
  mkdirSync(updates, { recursive: true });
  const path = join(updates, 'state.json');
  writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${path}.tmp`, path);
}

/** `active` 不能用：换成上一版。`reject` 时记下来，不再自动装。 */
export function dropActive(state: UpdateState, reject: boolean): UpdateState {
  const rejected = reject && state.active ? [...new Set([...state.rejected, state.active])] : state.rejected;
  return { active: state.previous, previous: null, tries: 0, confirmed: true, rejected };
}

/**
 * 选这次启动用哪一版，并记下“启动过一次”。返回 null 时用安装包自带的。
 * 安装包自带的更新（刚装了新安装包）时，下载过的旧版不再用。
 */
export function selectPayload(
  updates: string,
  shell: { version: string; keys: string[]; platform: string; electron: string },
  log: (line: string) => void
): string | null {
  const before = readState(updates);
  let state = before;
  while (state.active) {
    const version = state.active;
    if (compareVersions(version, shell.version) <= 0) {
      state = dropActive(state, false);
      continue;
    }
    if (!state.confirmed && state.tries >= MAX_TRIES) {
      log(`${version} 连续 ${state.tries} 次没能正常启动，退回 ${state.previous ?? '安装包自带的版本'}`);
      state = dropActive(state, true);
      continue;
    }
    try {
      checkPayload(versionDir(updates, version), version, shell);
    } catch (error) {
      log(`${version} 不能用：${error instanceof Error ? error.message : String(error)}`);
      state = dropActive(state, false);
      continue;
    }
    if (!state.confirmed) state = { ...state, tries: state.tries + 1 };
    if (state !== before) writeState(updates, state);
    return version;
  }
  if (state !== before) writeState(updates, state);
  return null;
}
