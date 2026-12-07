// 主进程替界面读写项目文件：界面跑在沙箱里没有文件系统权限。路径只能落在项目目录里。

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { WorkspaceMeta, WorkspaceSnapshot } from '../shared/bridge.js';

/** 同内核 `MAX_FILES`。 */
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;

/** 项目内相对路径（`/` 分隔）对应的完整路径；越界、绝对路径、隐藏路径返回 null。同内核 `normalize_path`。 */
export function resolveInProject(root: string, path: string): string | null {
  const parts = path.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  if (!parts.length || isAbsolute(path) || parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const base = resolve(root);
  const full = resolve(base, ...parts);
  const rel = relative(base, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return full;
}

class Budget {
  private total = 0;
  take(bytes: number, path: string): void {
    if (bytes > MAX_FILE_BYTES) throw new Error(`${path} 太大（${bytes} 字节）`);
    this.total += bytes;
    if (this.total > MAX_TOTAL_BYTES) throw new Error('项目文件总量超过渲染上限');
  }
}

/** 读渲染要用的文件；`skip` 里的（被覆盖的）不读。读不到的文件跳过，交给 OpenSCAD 报错。 */
export async function readFiles(
  root: string,
  paths: readonly string[],
  skip: ReadonlySet<string> = new Set()
): Promise<Record<string, Uint8Array>> {
  const budget = new Budget();
  const files: Record<string, Uint8Array> = {};
  for (const path of paths) {
    if (skip.has(path)) continue;
    const full = resolveInProject(root, path);
    if (!full) throw new Error(`路径不在项目里：${path}`);
    let bytes: Buffer;
    try {
      bytes = await readFile(full);
    } catch {
      continue;
    }
    budget.take(bytes.byteLength, path);
    files[path] = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return files;
}

/** 项目里的文件（相对路径），规则同内核 `Project::list_files`：跳过隐藏文件和目录。 */
export async function listFiles(root: string): Promise<string[]> {
  const base = resolve(root);
  const files: string[] = [];
  const stack = [base];
  while (stack.length && files.length < MAX_FILES) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) files.push(relative(base, full).split(sep).join('/'));
      if (files.length >= MAX_FILES) break;
    }
  }
  return files.sort();
}

/** 是不是一个存在的目录。 */
export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 工作区：界面的项目文件存在磁盘上，内核直接读写同一批文件。
// ---------------------------------------------------------------------------

/** 界面当文本加载的文件不超过这个大小（大网格等留在磁盘上，渲染时由主进程读）。 */
const MAX_TEXT_BYTES = 16 * 1024 * 1024;
const META_DIR = '.innotitan';
const META_FILE = 'desktop.json';

function inWorkspace(root: string, path: unknown): string {
  const full = typeof path === 'string' ? resolveInProject(root, path) : null;
  if (!full) throw new Error(`路径不在工作区里：${String(path)}`);
  return full;
}

/** 读文本文件；不是 UTF-8 或太大时返回 null。 */
async function readText(full: string): Promise<string | null> {
  try {
    const info = await stat(full);
    if (!info.isFile() || info.size > MAX_TEXT_BYTES) return null;
    const bytes = await readFile(full);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text;
  } catch {
    return null;
  }
}

/** 空目录（不含隐藏的）：界面的文件树要显示。 */
async function emptyFolders(root: string): Promise<string[]> {
  const base = resolve(root);
  const result: string[] = [];
  const visit = async (dir: string): Promise<boolean> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    let hasContent = false;
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        if (await visit(join(dir, entry.name))) hasContent = true;
      } else {
        hasContent = true;
      }
    }
    if (!hasContent && dir !== base) result.push(relative(base, dir).split(sep).join('/'));
    return true;
  };
  await visit(base);
  return result.sort();
}

export async function loadWorkspace(root: string): Promise<WorkspaceSnapshot> {
  await mkdir(root, { recursive: true });
  const files: Record<string, string> = {};
  for (const path of await listFiles(root)) {
    const text = await readText(join(root, ...path.split('/')));
    if (text !== null) files[path] = text;
  }
  let meta: WorkspaceMeta | null = null;
  try {
    const parsed = JSON.parse(await readFile(join(root, META_DIR, META_FILE), 'utf8')) as WorkspaceMeta;
    if (parsed && parsed.version === 1 && typeof parsed.fileIds === 'object') meta = parsed;
  } catch {
    // 第一次打开，或文件坏了：按没有处理。
  }
  return { root, files, folders: await emptyFolders(root), meta };
}

export async function readWorkspaceFiles(root: string, paths: unknown): Promise<Record<string, string | null>> {
  if (!Array.isArray(paths)) throw new Error('路径列表无效');
  const result: Record<string, string | null> = {};
  for (const path of paths) result[String(path)] = await readText(inWorkspace(root, path));
  return result;
}

/** 先写临时文件再改名，内核和界面不会读到写了一半的文件。 */
async function writeAtomic(full: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(full), { recursive: true });
  const temp = join(dirname(full), `.${basename(full)}.${process.pid}.${Date.now()}.tmp`);
  await writeFile(temp, content);
  try {
    await rename(temp, full);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export async function writeWorkspaceFile(root: string, path: unknown, content: unknown): Promise<void> {
  if (typeof content !== 'string') throw new Error('文件内容必须是文本');
  await writeAtomic(inWorkspace(root, path), content);
}

export async function removeWorkspaceFile(root: string, path: unknown): Promise<void> {
  await rm(inWorkspace(root, path), { force: true });
}

export async function renameWorkspaceFile(root: string, from: unknown, to: unknown): Promise<void> {
  const target = inWorkspace(root, to);
  await mkdir(dirname(target), { recursive: true });
  await rename(inWorkspace(root, from), target);
}

export async function makeWorkspaceFolder(root: string, path: unknown): Promise<void> {
  await mkdir(inWorkspace(root, path), { recursive: true });
}

export async function removeWorkspaceFolder(root: string, path: unknown): Promise<void> {
  await rm(inWorkspace(root, path), { recursive: true, force: true });
}

export async function saveWorkspaceMeta(root: string, meta: unknown): Promise<void> {
  const value = meta as WorkspaceMeta | null;
  if (!value || value.version !== 1 || typeof value.fileIds !== 'object') throw new Error('工作区记录无效');
  await writeAtomic(join(root, META_DIR, META_FILE), JSON.stringify(value, null, 2) + '\n');
}
