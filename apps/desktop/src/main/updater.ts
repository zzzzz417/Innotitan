// 自己的更新流程：下清单、验签、只下变了的文件、放进版本目录，重启后由外壳（src/boot）换上。
// Electron 或外壳变了时换整个安装包。不依赖 Electron，网络和收尾动作由 main.ts 传进来。

import { createWriteStream } from 'node:fs';
import { chmod, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { UpdateInfo, UpdateStatus } from '../shared/bridge.js';
import {
  checkPayload,
  compareVersions,
  openManifest,
  readState,
  sha256,
  SHELL,
  versionDir,
  writeState,
  type Boot,
  type ReleaseManifest,
} from './release.js';

export const DEFAULT_URL = 'https://github.com/zzzzz417/Innotitan/releases/latest/download';
const MAX_MANIFEST = 4 * 1024 * 1024;
const RETRIES = 3;
const KEEP_DOWNLOADS_MS = 7 * 24 * 3600_000;

export interface UpdateSettings {
  auto: boolean;
  url: string;
}

/** `settings.json` 里的 `update`：`{ "auto": false, "url": "https://…" }`，都可以不写。 */
export async function readUpdateSettings(home: string): Promise<UpdateSettings> {
  let raw: { auto?: unknown; url?: unknown } = {};
  try {
    raw = (JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')) as { update?: typeof raw }).update ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`settings.json 读不了：${message(error)}`);
  }
  const url = typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim().replace(/\/+$/, '') : DEFAULT_URL;
  if (!/^https?:\/\//.test(url)) throw new Error('settings.json 里的 update.url 要以 http:// 或 https:// 开头');
  return { auto: raw.auto !== false, url };
}

/** 已经下好、等重启的更新。 */
export type Ready = { kind: 'payload'; version: string } | { kind: 'installer'; version: string; path: string };

export interface UpdaterOptions {
  boot: Boot;
  home: string;
  electron: string;
  fetch: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
  /** 这个平台能不能自己换安装包；不能就给下载链接。 */
  canInstall: boolean;
  onStatus: (status: UpdateStatus) => void;
  log: (line: string) => void;
  /** 这么久没收到数据就断开重来。 */
  idleMs?: number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Updater {
  private status: UpdateStatus = { phase: 'idle' };
  private running: Promise<void> | null = null;
  ready: Ready | null = null;

  constructor(private readonly options: UpdaterOptions) {}

  async info(): Promise<UpdateInfo> {
    const { boot, home } = this.options;
    const settings = await readUpdateSettings(home).catch(() => ({ auto: true, url: '' }));
    return { version: boot.version, ...settings, status: this.current };
  }

  get current(): UpdateStatus {
    const { updates, disabled } = this.options.boot;
    return updates ? this.status : { phase: 'disabled', message: disabled ?? '不能更新' };
  }

  /** 检查，有新版就下载。`asked` 是用户点的：退回过的版本也再试一次。正在检查时等那一次。 */
  check(asked: boolean): Promise<void> {
    if (!this.options.boot.updates || this.ready) {
      this.options.onStatus(this.current);
      return Promise.resolve();
    }
    this.running ??= this.run(asked)
      .catch((error: unknown) => {
        this.options.log(`更新失败：${message(error)}`);
        this.set({ phase: 'error', message: message(error) });
      })
      .finally(() => (this.running = null));
    return this.running;
  }

  /** 确认这一版能用之后，删掉别的旧版和没用的下载。 */
  async clean(): Promise<void> {
    const { updates } = this.options.boot;
    if (!updates || this.running || this.ready) return;
    const state = readState(updates);
    const keep = new Set([state.active, state.previous]);
    for (const name of await readdir(join(updates, 'versions')).catch(() => [])) {
      if (!keep.has(name)) await remove(join(updates, 'versions', name));
    }
    // 没下完的留着下次接着下，放久了的才删。
    const downloads = join(updates, 'downloads');
    for (const name of await readdir(downloads).catch(() => [])) {
      const { mtimeMs } = await stat(join(downloads, name));
      if (Date.now() - mtimeMs > KEEP_DOWNLOADS_MS) await remove(join(downloads, name));
    }
  }

  private set(status: UpdateStatus): void {
    this.status = status;
    this.options.onStatus(status);
  }

  private async run(asked: boolean): Promise<void> {
    const { boot, electron, canInstall } = this.options;
    const updates = boot.updates!;
    this.set({ phase: 'checking' });
    const { url } = await readUpdateSettings(this.options.home);
    const text = await this.fetchText(`${url}/update-${boot.platform}.json`);
    const release = openManifest(text, boot.keys, boot.platform);
    const { version } = release;
    if (compareVersions(version, boot.version) <= 0) return this.set({ phase: 'latest' });
    const rejected = readState(updates).rejected.includes(version);
    if (rejected && !asked) {
      this.options.log(`${version} 之前没能启动，不自动装`);
      return this.set({ phase: 'latest' });
    }
    this.options.log(`发现 ${version}（现在 ${boot.version}）`);

    if (release.electron === electron && release.shell === SHELL) {
      await this.stage(url, text, release);
      this.ready = { kind: 'payload', version };
    } else if (canInstall) {
      const { asset, size, sha256: hash } = release.installer;
      const path = join(updates, 'downloads', asset);
      const progress = this.progress(version, size);
      if ((await hashOf(path)) !== hash) {
        await this.download(url, asset, size, path, progress);
        if ((await hashOf(path)) !== hash) {
          await remove(path);
          throw new Error(`${asset} 下载的内容不对`);
        }
      }
      this.ready = { kind: 'installer', version, path };
    } else {
      return this.set({ phase: 'manual', version, url: `${url}/${release.installer.asset}` });
    }
    this.set({ phase: 'ready', version });
    this.options.log(`${version} 准备好了，重启后换上`);
  }

  /** 凑齐一版载荷：没变的从现在这一版复制，变了的下载。全部核对过才记成下次启动用的版本。 */
  private async stage(url: string, text: string, release: ReleaseManifest): Promise<void> {
    const { boot, electron } = this.options;
    const updates = boot.updates!;
    const { version } = release;
    const target = versionDir(updates, version);
    const shell = { keys: boot.keys, platform: boot.platform, electron };
    let complete = true;
    try {
      checkPayload(target, version, shell);
    } catch {
      complete = false;
    }
    if (!complete) {
      const work = `${target}.tmp`;
      await remove(work);
      const missing: ReleaseManifest['packs'] = [];
      for (const pack of release.packs) {
        const local = await Promise.all(
          pack.files.map(async (file) => {
            const from = file.path.startsWith('bin/') ? boot.kernel : join(boot.root, file.path);
            const data = await readFile(from).catch(() => null);
            return data && sha256(data) === file.sha256 ? data : null;
          })
        );
        if (local.some((data) => data === null)) missing.push(pack);
        else for (const [i, file] of pack.files.entries()) await put(work, file.path, local[i]!);
      }
      const total = missing.reduce((sum, pack) => sum + pack.size, 0);
      const progress = this.progress(version, total);
      let done = 0;
      for (const pack of missing) {
        const path = join(updates, 'downloads', pack.asset);
        await this.download(url, pack.asset, pack.size, path, (got) => progress(done + got));
        done += pack.size;
        try {
          await unpack(path, pack.files, work);
        } catch (error) {
          await remove(path); // 坏的不留着续传。
          throw new Error(`${pack.asset} 下载的内容不对：${message(error)}`);
        }
        await remove(path);
      }
      await writeFile(join(work, 'release.json'), text);
      await remove(target);
      await move(work, target);
    }
    const state = readState(updates);
    writeState(updates, {
      active: version,
      previous: boot.root === versionDir(updates, boot.version) ? boot.version : null,
      tries: 0,
      confirmed: false,
      rejected: state.rejected.filter((item) => item !== version),
    });
  }

  private progress(version: string, total: number): (got: number) => void {
    let last = -1;
    const report = (got: number) => {
      const percent = total ? Math.min(100, Math.floor((got / total) * 100)) : 100;
      if (percent === last) return;
      last = percent;
      this.set({ phase: 'downloading', version, percent, bytes: total });
    };
    report(0);
    return report;
  }

  private async request(url: string, headers: Record<string, string>): Promise<{ response: Response; read: () => ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>; abort: () => void }> {
    const controller = new AbortController();
    const idle = <T>(work: Promise<T>): Promise<T> => {
      let timer: NodeJS.Timeout;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('下载太久没有响应'));
          controller.abort();
        }, this.options.idleMs ?? 30_000);
      });
      return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
    };
    const response = await idle(this.options.fetch(url, { headers, signal: controller.signal }));
    const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
    return {
      response,
      read: () => (reader ? idle(reader.read()) : Promise.resolve({ done: true, value: undefined })),
      abort: () => controller.abort(),
    };
  }

  private async fetchText(url: string): Promise<string> {
    const { response, read, abort } = await this.request(url, { 'Cache-Control': 'no-cache' });
    if (!response.ok) {
      abort();
      throw new Error(response.status === 404 ? `更新地址上没有这个平台的清单（${url}）` : `取更新清单失败：HTTP ${response.status}`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (let part = await read(); !part.done; part = await read()) {
      size += part.value.length;
      if (size > MAX_MANIFEST) {
        abort();
        throw new Error('更新清单太大');
      }
      chunks.push(part.value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  /** 下到 `path`，断了接着下；上次没下完的也接着下。 */
  private async download(url: string, asset: string, size: number, path: string, progress: (got: number) => void): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const part = `${path}.part`;
    for (let attempt = 1; ; attempt += 1) {
      try {
        let got = (await stat(part).catch(() => null))?.size ?? 0;
        if (got > size) {
          await remove(part);
          got = 0;
        }
        if (got < size) await this.fetchTo(`${url}/${asset}`, part, got, size, progress);
        await move(part, path);
        return;
      } catch (error) {
        if (attempt >= RETRIES) throw new Error(`下载 ${asset} 失败：${message(error)}`);
        this.options.log(`下载 ${asset} 第 ${attempt} 次断了：${message(error)}`);
      }
    }
  }

  private async fetchTo(url: string, part: string, from: number, size: number, progress: (got: number) => void): Promise<void> {
    const { response, read, abort } = await this.request(url, from ? { Range: `bytes=${from}-` } : {});
    if (!response.ok) {
      abort();
      throw new Error(`HTTP ${response.status}`);
    }
    // 服务器不支持续传时会从头给。
    const resumed = response.status === 206 && (response.headers.get('content-range') ?? '').startsWith(`bytes ${from}-`);
    if (from && response.status === 206 && !resumed) {
      abort();
      throw new Error('续传的位置不对');
    }
    let got = resumed ? from : 0;
    const file = createWriteStream(part, { flags: resumed ? 'a' : 'w' });
    const failed = new Promise<never>((_, reject) => file.once('error', reject));
    failed.catch(() => undefined);
    try {
      progress(got);
      for (let chunk = await read(); !chunk.done; chunk = await read()) {
        got += chunk.value.length;
        if (got > size) throw new Error('比清单里写的大');
        if (!file.write(chunk.value)) await Promise.race([new Promise<void>((done) => file.once('drain', done)), failed]);
        progress(got);
      }
    } catch (error) {
      abort();
      throw error;
    } finally {
      if (!file.destroyed) await Promise.race([new Promise<void>((done) => file.end(() => done())), failed]);
    }
    if (got !== size) throw new Error(`只收到 ${got} / ${size} 字节`);
  }
}

async function unpack(path: string, files: ReleaseManifest['packs'][number]['files'], target: string): Promise<void> {
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const data = await promisify(gunzip)(await readFile(path), { maxOutputLength: Math.max(total, 1) });
  if (data.length !== total) throw new Error('大小不对');
  let offset = 0;
  for (const file of files) {
    const body = data.subarray(offset, (offset += file.size));
    if (sha256(body) !== file.sha256) throw new Error(`${file.path} 的校验和不对`);
    await put(target, file.path, body);
  }
}

async function put(root: string, path: string, data: Uint8Array): Promise<void> {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
  if (path.startsWith('bin/')) await chmod(file, 0o755);
}

/** 分块算，安装包一百多 MB，不整个读进内存。 */
async function hashOf(path: string): Promise<string | null> {
  const file = await open(path).catch(() => null);
  if (!file) return null;
  const hash = createHash('sha256');
  for await (const chunk of file.createReadStream()) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

const remove = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

/** Windows 上刚写完的文件可能正被杀毒软件扫，改名会暂时失败。 */
async function move(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await rename(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error;
      await new Promise((done) => setTimeout(done, 300));
    }
  }
}
