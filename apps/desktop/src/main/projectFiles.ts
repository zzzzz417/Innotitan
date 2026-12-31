// 主进程替界面读写项目文件：界面跑在沙箱里没有文件系统权限。路径只能落在项目目录里。

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** 同内核 `MAX_FILES`。 */
export const MAX_FILES = 5000;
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

/** 隐藏的和装依赖的目录不算项目内容。 */
const skipped = (name: string) => name.startsWith('.') || name === 'node_modules';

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
      if (skipped(entry.name)) continue;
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

/** 界面当文本加载的文件不超过这个大小（大网格等留在磁盘上，渲染时由主进程读）。 */
const MAX_TEXT_BYTES = 16 * 1024 * 1024;

/** 读文本文件；不是 UTF-8 或太大时返回 null。 */
export async function readText(full: string): Promise<string | null> {
  try {
    const info = await stat(full);
    if (!info.isFile() || info.size > MAX_TEXT_BYTES) return null;
    return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(full));
  } catch {
    return null;
  }
}

/** 空目录（不含隐藏的）：界面的文件树要显示。 */
export async function emptyFolders(root: string): Promise<string[]> {
  const base = resolve(root);
  const result: string[] = [];
  const visit = async (dir: string): Promise<boolean> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return true; // 读不了的不当空目录。
    }
    let hasContent = false;
    for (const entry of entries) {
      if (skipped(entry.name)) continue;
      if (entry.isDirectory()) {
        await visit(join(dir, entry.name));
      }
      hasContent = true;
    }
    if (!hasContent && dir !== base) result.push(relative(base, dir).split(sep).join('/'));
    return hasContent;
  };
  await visit(base);
  return result.sort();
}

/** 先写临时文件再改名，内核和界面不会读到写了一半的文件。 */
export async function writeAtomic(full: string, content: string | Buffer): Promise<void> {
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
