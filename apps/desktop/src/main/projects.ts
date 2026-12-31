// 工作区：一个目录一个项目。新建的在 `<数据目录>/projects/<日期-随机串>/`，也可以把别处的文件夹打开成项目，
// 位置记在 `<数据目录>/projects.json`。每个项目的信息在它自己的 `.innotitan/project.json`，内核也写这个文件。
//
// 界面里所有项目的文件在一棵树上，路径是 `<项目键>/<相对路径>`；这里把键换成真正的目录。

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, parse, relative, sep } from 'node:path';
import type {
  OpenedProject,
  ProjectInfo,
  ProjectNameOrigin,
  ProjectPatch,
  ProjectProblem,
  WorkspaceSnapshot,
} from '../shared/bridge.js';
import { newFolderKey, splitPath } from '../shared/projectKey.js';
import { emptyFolders, isDirectory, listFiles, MAX_FILES, readText, resolveInProject, writeAtomic } from './projectFiles.js';

const STATE_DIR = '.innotitan';
const STATE_FILE = 'project.json';
/** 打开的文件夹里可能什么都有，只加载 OpenSCAD 用得到的文本文件。 */
const TEXT_TYPES = new Set(
  '.scad .csg .dxf .svg .stl .off .amf .obj .txt .csv .tsv .json .dat .md .yaml .yml .toml .xml'.split(' ')
);
/** 每个打开的文件夹最多加载这么多文本。 */
const MAX_FOLDER_TEXT = 64 * 1024 * 1024;

interface Registry {
  version: 1;
  active: string | null;
  /** `id` 用来在文件夹换了位置、又没带着 project.json 时接上原来的对话。 */
  folders: Array<{ key: string; path: string; name: string; id: string | null }>;
}

/** 要用户决定、要系统做的事，由主进程的窗口提供。 */
export interface ProjectHost {
  /** 文件夹里没有模型，问要不要在里面新建一个。 */
  confirmCreate(folder: string): Promise<boolean>;
  /** 有好几个 .scad，让用户选一个入口；返回完整路径。 */
  pickEntry(folder: string, candidates: string[]): Promise<string | null>;
  trash(path: string): Promise<void>;
}

type State = Record<string, unknown>;

const isScad = (path: string) => path.toLowerCase().endsWith('.scad');
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function readProjectState(root: string): Promise<State> {
  try {
    const value = JSON.parse(await readFile(join(root, STATE_DIR, STATE_FILE), 'utf8')) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as State) : {};
  } catch {
    return {};
  }
}

/** 只改给出的字段：内核可能刚写过别的。 */
export async function updateProjectState(root: string, patch: State): Promise<State> {
  const next = { version: 1, ...(await readProjectState(root)), ...patch };
  await writeAtomic(join(root, STATE_DIR, STATE_FILE), JSON.stringify(next, null, 2) + '\n');
  return next;
}

const text = (value: unknown, max = 200): string | null =>
  typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null;

const origin = (value: unknown): ProjectNameOrigin | null =>
  value === 'default' || value === 'auto' || value === 'user' ? value : null;

/** 入口文件，规则同内核：记着的 → `main.scad` → 顶层唯一的 `.scad`。都不是时返回 null，要问用户。 */
function findEntry(state: State, files: readonly string[]): string | null {
  const recorded = text(state.renderTarget, 4096);
  if (recorded && isScad(recorded) && files.includes(recorded)) return recorded;
  if (files.includes('main.scad')) return 'main.scad';
  const scads = files.filter(isScad);
  const top = scads.filter((path) => !path.includes('/'));
  return top.length === 1 ? top[0]! : scads.length === 1 ? scads[0]! : null;
}

/** `path` 是不是在 `parent` 里面，或者就是它。 */
export function isInside(parent: string, path: string): boolean {
  const rel = relative(parent, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export class Projects {
  /** 默认位置。 */
  readonly dir: string;
  private readonly registryPath: string;
  private registry: Registry = { version: 1, active: null, folders: [] };
  private readonly open = new Map<string, ProjectInfo>();
  /** 上次读写时每个文件的样子，用来发现应用外面的修改。 */
  private readonly seen = new Map<string, string>();

  constructor(
    private readonly dataHome: string,
    private readonly home: string,
    private readonly host: ProjectHost
  ) {
    this.dir = join(dataHome, 'projects');
    this.registryPath = join(dataHome, 'projects.json');
  }

  async load(): Promise<WorkspaceSnapshot> {
    await mkdir(this.dir, { recursive: true });
    await this.readRegistry();
    this.open.clear();
    this.seen.clear();
    const snapshot: WorkspaceSnapshot = { projects: [], problems: [], active: this.registry.active, files: {}, folders: [] };
    const ids = new Set<string>();
    const add = async (key: string, root: string, name: string, external: boolean) => {
      const problem = (reason: ProjectProblem['reason']) =>
        snapshot.problems.push({ key, path: root, name, external, reason });
      if (!(await isDirectory(root))) return problem('missing');
      try {
        const loaded = await this.read(key, root, external, ids);
        if (!loaded) {
          // 默认位置里没有模型的目录不是项目，不用提。
          if (external || (await listFiles(root)).some(isScad)) problem('unreadable');
          return;
        }
        ids.add(loaded.project.id);
        snapshot.projects.push(loaded.project);
        Object.assign(snapshot.files, loaded.files);
        snapshot.folders.push(...loaded.folders);
      } catch (error) {
        console.error(`[projects] 打不开 ${root}：${message(error)}`);
        problem('unreadable');
      }
    };
    for (const entry of (await readdir(this.dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) await add(entry.name, join(this.dir, entry.name), entry.name, false);
    }
    for (const folder of this.registry.folders) await add(folder.key, folder.path, folder.name, true);
    return snapshot;
  }

  /** 读一个项目；没有能读的入口文件时返回 null。`taken` 是已经用掉的 ID：复制出来的文件夹要换新的。 */
  private async read(key: string, root: string, external: boolean, taken: ReadonlySet<string>): Promise<OpenedProject | null> {
    const paths = await listFiles(root);
    const state = await readProjectState(root);
    const entry = findEntry(state, paths) ?? paths.find(isScad);
    if (!entry) return null;
    const files: Record<string, string> = {};
    let total = 0;
    // 入口先读，其他的放得下才读。
    for (const path of [entry, ...paths.filter((path) => path !== entry)]) {
      if (external && path !== entry) {
        if (!TEXT_TYPES.has(extname(path).toLowerCase())) continue;
        const size = await stat(join(root, path)).then((info) => info.size, () => 0);
        if (total + size > MAX_FOLDER_TEXT) {
          await this.remember(key, root, path);
          continue;
        }
        total += size;
      }
      const content = await readText(join(root, ...path.split('/')));
      if (content !== null) files[`${key}/${path}`] = content;
      else if (path === entry) return null;
      await this.remember(key, root, path);
    }
    const recorded = text(state.id);
    const id = recorded && !taken.has(recorded) ? recorded : randomUUID();
    const name = text(state.name) ?? basename(root);
    // 打开的文件夹用文件夹的名字，不自动改。
    const nameSource = origin(state.nameSource) ?? (external ? 'user' : 'default');
    const project: ProjectInfo = { key, root: await realpath(root), id, name, nameSource, entry, external };
    if (id !== state.id || name !== state.name || nameSource !== state.nameSource || entry !== state.renderTarget) {
      const createdAt = text(state.createdAt) ?? new Date().toISOString();
      await updateProjectState(root, { id, name, nameSource, renderTarget: entry, createdAt });
    }
    this.open.set(key, project);
    return { project, files, folders: external ? [] : (await emptyFolders(root)).map((path) => `${key}/${path}`) };
  }

  private async readRegistry(): Promise<void> {
    this.registry = { version: 1, active: null, folders: [] };
    let raw: string;
    try {
      raw = await readFile(this.registryPath, 'utf8');
    } catch {
      return;
    }
    try {
      const value = JSON.parse(raw) as Partial<Registry>;
      this.registry.active = text(value.active);
      for (const folder of Array.isArray(value.folders) ? value.folders : []) {
        const key = text(folder?.key);
        if (!key?.startsWith('ext-') || typeof folder.path !== 'string' || !isAbsolute(folder.path)) continue;
        this.registry.folders.push({ key, path: folder.path, name: text(folder.name) ?? basename(folder.path), id: text(folder.id) });
      }
    } catch {
      // 坏了的留一份，不直接覆盖掉。
      await rename(this.registryPath, `${this.registryPath}.bad`).catch(() => undefined);
    }
  }

  private saveRegistry(): Promise<void> {
    return writeAtomic(this.registryPath, JSON.stringify(this.registry, null, 2) + '\n');
  }

  private folder(key: string) {
    return this.registry.folders.find((folder) => folder.key === key);
  }

  /** 项目的目录。没登记过的键是默认位置里新建的项目。 */
  private root(key: unknown): string {
    if (typeof key !== 'string') throw new Error('项目无效');
    const folder = this.folder(key);
    if (folder) return folder.path;
    const root = key.startsWith('ext-') || key.includes('/') ? null : resolveInProject(this.dir, key);
    if (!root || dirname(root) !== this.dir) throw new Error(`没有这个项目：${key}`);
    return root;
  }

  private resolve(path: unknown): { key: string; inner: string; root: string; full: string } {
    const parts = typeof path === 'string' ? splitPath(path.replace(/\\/g, '/')) : null;
    if (!parts) throw new Error(`路径不在项目里：${String(path)}`);
    const root = this.root(parts.key);
    const full = resolveInProject(root, parts.inner);
    if (!full) throw new Error(`路径不在项目里：${String(path)}`);
    return { ...parts, root, full };
  }

  /** 要往里写东西时用：打开的文件夹不在了（移走、U 盘拔了）不能在原处重新建一个。 */
  private async writable(path: unknown) {
    const target = this.resolve(path);
    if (this.folder(target.key) && !(await isDirectory(target.root))) throw new Error(`找不到文件夹：${target.root}`);
    return target;
  }

  private async remember(key: string, root: string, inner: string): Promise<void> {
    const mark = await fingerprint(join(root, ...inner.split('/')));
    if (mark) this.seen.set(`${key}/${inner}`, mark);
    else this.seen.delete(`${key}/${inner}`);
  }

  async readFiles(paths: unknown): Promise<Record<string, string | null>> {
    if (!Array.isArray(paths)) throw new Error('路径列表无效');
    const result: Record<string, string | null> = {};
    for (const path of paths) {
      const { key, inner, root, full } = this.resolve(path);
      await this.remember(key, root, inner);
      result[String(path)] = await readText(full);
    }
    return result;
  }

  async write(path: unknown, content: unknown): Promise<void> {
    if (typeof content !== 'string') throw new Error('文件内容必须是文本');
    const { key, inner, root, full } = await this.writable(path);
    await writeAtomic(full, content);
    await this.remember(key, root, inner);
  }

  async remove(path: unknown): Promise<void> {
    const { key, inner, full } = this.resolve(path);
    await rm(full, { force: true });
    this.seen.delete(`${key}/${inner}`);
  }

  async makeFolder(path: unknown): Promise<void> {
    await mkdir((await this.writable(path)).full, { recursive: true });
  }

  /** 只删空的：里面可能有界面没加载的文件（大网格、图片）。 */
  async removeFolder(path: unknown): Promise<void> {
    await rmdir(this.resolve(path).full).catch(() => undefined);
  }

  /** 上次读写之后在应用外面改过的文件。 */
  async changes(): Promise<{ changed: string[]; removed: string[] }> {
    const changed: string[] = [];
    const found = new Set<string>();
    const looked = new Set<string>();
    for (const { key, root, external } of [...this.open.values()]) {
      if (!(await isDirectory(root))) continue; // 整个不见了不当成文件都删了。
      looked.add(key);
      for (const inner of await listFiles(root)) {
        const path = `${key}/${inner}`;
        found.add(path);
        const mark = await fingerprint(join(root, ...inner.split('/')));
        if (!mark || mark === this.seen.get(path)) continue;
        this.seen.set(path, mark);
        if (!external || TEXT_TYPES.has(extname(inner).toLowerCase())) changed.push(path);
      }
    }
    const removed = [...this.seen.keys()].filter((path) => !found.has(path) && looked.has(splitPath(path)!.key));
    for (const path of removed) this.seen.delete(path);
    return { changed, removed };
  }

  async saveProject(key: unknown, patch: unknown): Promise<ProjectInfo> {
    const root = this.root(key);
    const { id, name, nameSource, entry } = (patch ?? {}) as ProjectPatch;
    const known = this.open.get(key as string);
    if (!known && !(text(id) && text(name) && text(entry, 4096))) throw new Error('项目信息不全');
    if (this.folder(key as string) && !(await isDirectory(root))) throw new Error(`找不到文件夹：${root}`);
    await mkdir(root, { recursive: true });
    const project: ProjectInfo = {
      ...(known ?? { key: key as string, root: await realpath(root), external: false, nameSource: 'default' }),
      ...(text(id) ? { id: text(id)! } : {}),
      ...(text(name) ? { name: text(name)! } : {}),
      ...(origin(nameSource) ? { nameSource: origin(nameSource)! } : {}),
      ...(text(entry, 4096) ? { entry: text(entry, 4096)! } : {}),
    } as ProjectInfo;
    const written: State = {};
    if (id) written.id = project.id;
    if (name) written.name = project.name;
    if (nameSource) written.nameSource = project.nameSource;
    if (entry) written.renderTarget = project.entry;
    if (!known) written.createdAt = new Date().toISOString();
    await updateProjectState(root, written);
    this.open.set(project.key, project);
    const folder = this.folder(project.key);
    if (folder && (folder.name !== project.name || folder.id !== project.id)) {
      Object.assign(folder, { name: project.name, id: project.id });
      await this.saveRegistry();
    }
    return project;
  }

  async setActive(key: unknown): Promise<void> {
    if (typeof key !== 'string' || key === this.registry.active) return;
    this.registry.active = key;
    await this.saveRegistry();
  }

  /** 把用户选的文件夹打开成项目；`relocate` 是找不到的那个项目的键，换到这个位置。 */
  async openFolder(chosen: string, relocate?: unknown): Promise<{ key: string; opened: OpenedProject | null } | null> {
    const path = await realpath(chosen);
    const same = async (other: string) => (await realpath(other).catch(() => other)) === path;
    const projectsDir = await realpath(this.dir);
    if (dirname(path) === projectsDir && this.open.has(basename(path))) return { key: basename(path), opened: null };
    for (const folder of this.registry.folders) {
      if (folder.key !== relocate && this.open.has(folder.key) && (await same(folder.path))) return { key: folder.key, opened: null };
    }
    const dataHome = await realpath(this.dataHome);
    const home = await realpath(this.home);
    if (path === parse(path).root || isInside(path, home) || isInside(path, dataHome)) {
      throw new Error('这个文件夹范围太大，不能当项目打开。请选一个只放这个模型的文件夹。');
    }
    if (isInside(dataHome, path)) throw new Error('这是应用自己的数据目录，不能当项目打开。');

    const files = await listFiles(path);
    if (files.length >= MAX_FILES) throw new Error(`文件夹里的文件太多（超过 ${MAX_FILES} 个），请选一个只放这个模型的文件夹。`);
    const state = await readProjectState(path);
    let entry = findEntry(state, files);
    const scads = files.filter(isScad);
    if (!entry && scads.length) {
      const picked = await this.host.pickEntry(path, scads);
      if (!picked) return null;
      const inner = relative(path, await realpath(picked)).split(sep).join('/');
      if (!files.includes(inner) || !isScad(inner)) throw new Error('入口文件要在这个文件夹里面。');
      entry = inner;
    } else if (!entry) {
      if (!(await this.host.confirmCreate(path))) return null;
      entry = 'main.scad';
      await writeAtomic(join(path, entry), '');
    }
    if ((await readText(join(path, ...entry.split('/')))) === null) {
      throw new Error(`${entry} 读不了：太大，或者不是 UTF-8 编码。`);
    }

    const existing = typeof relocate === 'string' ? this.folder(relocate) : undefined;
    const key = existing?.key ?? newFolderKey();
    const opened = await (async () => {
      try {
        await updateProjectState(path, { renderTarget: entry, ...(existing?.id && !text(state.id) ? { id: existing.id } : {}) });
        return await this.read(key, path, true, new Set([...this.open.values()].map((project) => project.id)));
      } catch (error) {
        throw new Error(`文件夹不能写入：${message(error)}`);
      }
    })();
    if (!opened) throw new Error(`打不开 ${path}`);
    // 以前登记过、当时找不到的同一个位置不留两条。
    const others = [];
    for (const folder of this.registry.folders) if (folder.key !== key && !(await same(folder.path))) others.push(folder);
    this.registry.folders = [...others, { key, path, name: opened.project.name, id: opened.project.id }];
    this.registry.active = key;
    await this.saveRegistry();
    return { key, opened };
  }

  /** 默认位置的移到回收站；打开的文件夹只从列表里去掉，一个文件也不动。 */
  async removeProject(key: unknown): Promise<void> {
    const root = this.root(key);
    if (this.folder(key as string)) {
      this.registry.folders = this.registry.folders.filter((folder) => folder.key !== key);
      await this.saveRegistry();
    } else if (existsSync(root)) {
      await this.host.trash(root);
    }
    this.open.delete(key as string);
    for (const path of [...this.seen.keys()]) if (path.startsWith(`${String(key)}/`)) this.seen.delete(path);
  }

  list(key: unknown): Promise<string[]> {
    return listFiles(this.root(key));
  }

  /** 在文件管理器里要选中的文件；不给 `inner` 就是主文件。 */
  filePath(key: unknown, inner?: unknown): string {
    const root = this.root(key);
    if (inner !== undefined) return this.resolve(`${String(key)}/${String(inner)}`).full;
    const entry = this.open.get(key as string)?.entry;
    return entry ? join(root, ...entry.split('/')) : root;
  }
}

async function fingerprint(full: string): Promise<string | null> {
  const info = await stat(full).catch(() => null);
  return info ? `${info.mtimeMs}:${info.size}` : null;
}
