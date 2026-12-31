// 旧版把所有项目的 `.scad` 平铺在 `<数据目录>/projects/` 里，共用一个 `.innotitan/`。这里拆成一个目录一个项目。
//
// 旧的 `projects/` 整个留在 `<数据目录>/backups/`，新的先在旁边做好再换上去；做到哪一步记在日志文件里，
// 中途断了（退出、断电、文件被占用）下次启动接着做。对话按项目 ID 记，ID 不变；内核的会话、
// 零件计划和建模台账跟着改到新位置。

import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, utimes } from 'node:fs/promises';
import { dirname, join, posix, sep } from 'node:path';
import type { ConversationRecord } from '../shared/bridge.js';
import { conversationProject, newProjectKey } from '../shared/projectKey.js';
import { listFiles, readText, resolveInProject, writeAtomic } from './projectFiles.js';
import { updateProjectState } from './projects.js';

interface MovedProject {
  key: string;
  id: string;
  /** 旧的渲染目标，相对旧的 `projects/`。 */
  target: string;
  entry: string;
  /** 旧路径 → 项目里的路径。 */
  files: Record<string, string>;
}

interface Journal {
  version: 1;
  /** 备份目录名里的时间。 */
  stamp: string;
  /** 旧 `projects/` 的真实路径，内核的会话和台账按它记。 */
  oldRoot: string;
  /** 已经是一个目录一个项目的，原样搬回来。 */
  keep: string[];
  projects: MovedProject[];
  active: string | null;
}

type Conversations = Array<Pick<ConversationRecord, 'conversationId' | 'projectFileId' | 'threadId'>>;

const isScad = (path: string) => path.toLowerCase().endsWith('.scad');
const at = (root: string, path: string) => join(root, ...path.split('/'));

function withoutComments(code: string): string {
  return code.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (token) => (token[0] === '"' ? token : ' '));
}

/** 源码用到的文件，写的是什么样就什么样；`dynamic` 是文件名要算出来才知道的导入。 */
export function references(source: string): { paths: string[]; dynamic: boolean } {
  const code = withoutComments(source);
  const paths = [...code.matchAll(/\b(?:include|use)\s*<([^>]+)>/g)].map((match) => match[1]!.trim());
  let dynamic = false;
  for (const [, args] of code.matchAll(/\b(?:import|surface)\s*\(([^)]*)/g)) {
    const literal = /^\s*(?:file\s*=\s*)?"((?:\\.|[^"\\])*)"\s*(?:,|$)/.exec(args!) ?? /\bfile\s*=\s*"((?:\\.|[^"\\])*)"\s*(?:,|$)/.exec(args!);
    if (literal) paths.push(literal[1]!);
    else dynamic = true;
  }
  return { paths, dynamic };
}

/** 从 `target` 出发用到的全部文件（含它自己）。 */
function closure(target: string, sources: Record<string, string>, all: ReadonlySet<string>): Set<string> {
  const used = new Set<string>();
  const queue = [target];
  while (queue.length) {
    const path = queue.pop()!;
    if (used.has(path)) continue;
    used.add(path);
    const { paths, dynamic } = references(sources[path] ?? '');
    for (const reference of paths) {
      const found = [posix.dirname(path), posix.dirname(target)]
        .map((dir) => posix.normalize(posix.join(dir, reference.replace(/\\/g, '/'))))
        .find((candidate) => all.has(candidate));
      if (found) queue.push(found);
    }
    if (dynamic) for (const other of all) if (!isScad(other)) used.add(other);
  }
  return used;
}

function commonFolder(paths: string[]): string {
  let common = posix.dirname(paths[0]!).split('/');
  for (const path of paths) {
    const parts = posix.dirname(path).split('/');
    let same = 0;
    while (same < common.length && common[same] === parts[same]) same += 1;
    common = common.slice(0, same);
  }
  const folder = common.join('/');
  return folder === '.' ? '' : folder;
}

/** 旧工作区里有哪些项目、各带哪些文件。被别的模型引用、又没有自己对话的 `.scad` 是零件，不单独成项目。 */
export function planProjects(
  files: string[],
  sources: Record<string, string>,
  hasConversation: (path: string) => boolean
): Array<Pick<MovedProject, 'target' | 'entry' | 'files'>> {
  const all = new Set(files);
  const scads = files.filter(isScad);
  const uses = new Map(scads.map((path) => [path, closure(path, sources, all)]));
  const usedByOthers = (path: string) => scads.some((other) => other !== path && uses.get(other)!.has(path));
  const targets = scads.filter((path) => !usedByOthers(path) || hasConversation(path));
  // 互相引用成一圈的，哪个都不是起点：都留下。
  const covered = new Set(targets.flatMap((path) => [...uses.get(path)!]));
  targets.push(...scads.filter((path) => !covered.has(path)));
  return targets.map((target) => {
    const used = uses.get(target)!;
    const folder = commonFolder([...used]);
    // 自己有目录的（导入的项目包），目录里没人用的附件一起带上。
    if (folder) for (const path of files) if (!isScad(path) && path.startsWith(`${folder}/`)) used.add(path);
    const moved = Object.fromEntries([...used].map((path) => [path, folder ? path.slice(folder.length + 1) : path]));
    const selfUsed = [...used].some((path) => path !== target && uses.get(path)?.has(target));
    const inner = moved[target]!;
    if (!inner.includes('/') && !selfUsed && !Object.values(moved).includes('main.scad')) moved[target] = 'main.scad';
    return { target, entry: moved[target]!, files: moved };
  });
}

/** 内核在 Windows 上用 `\\?\` 开头的路径。 */
const plain = (path: string) => path.replace(/^\\\\\?\\/, '');
const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? plain(a).toLowerCase() === plain(b).toLowerCase() : a === b;
const kernelPath = (path: string) => (process.platform === 'win32' ? `\\\\?\\${plain(path)}` : path);
/** 同内核 `ModelingStore::scope_key`。 */
const ledgerName = (root: string, target: string) =>
  `${createHash('sha256').update(`workspace:${kernelPath(root)}\0${target}`).digest('hex')}.json`;

async function json<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

export async function migrateProjects(
  dataHome: string,
  conversations: Conversations
): Promise<void> {
  const projects = join(dataHome, 'projects');
  const staging = join(dataHome, 'projects.new');
  const journalPath = join(dataHome, 'projects.migration.json');

  let journal = await json<Journal>(journalPath);
  if (!journal) {
    if (!(await isOldLayout(projects))) return;
    await rm(staging, { recursive: true, force: true }); // 上次没做完的半成品，旧文件还没动。
    journal = await stage(projects, staging, conversations);
    await writeAtomic(journalPath, JSON.stringify(journal, null, 2) + '\n');
  }

  const backup = join(dataHome, 'backups', `projects-${journal.stamp}`);
  if (!existsSync(backup)) {
    await mkdir(dirname(backup), { recursive: true });
    await rename(projects, backup);
  }
  if (existsSync(staging)) {
    if (existsSync(projects)) await rmdir(projects);
    await rename(staging, projects);
  }
  for (const name of journal.keep) {
    if (existsSync(join(backup, name)) && !existsSync(join(projects, name))) await rename(join(backup, name), join(projects, name));
  }
  await moveSessions(dataHome, journal, conversations);
  await copyLedgers(dataHome, journal);
  const registry = join(dataHome, 'projects.json');
  if (journal.active && !existsSync(registry)) {
    await writeAtomic(registry, JSON.stringify({ version: 1, active: journal.active, folders: [] }, null, 2) + '\n');
  }
  await rm(journalPath, { force: true });
}

async function isOldLayout(projects: string): Promise<boolean> {
  const entries = await readdir(projects, { withFileTypes: true }).catch(() => []);
  return (
    entries.some((entry) => entry.isFile() && !entry.name.startsWith('.') && isScad(entry.name)) ||
    existsSync(join(projects, '.innotitan', 'desktop.json'))
  );
}

/** 在旁边做好新的目录，旧文件只读不改。 */
async function stage(
  projects: string,
  staging: string,
  conversations: Conversations
): Promise<Journal> {
  const meta = await json<{ fileIds?: Record<string, string>; renderTarget?: string | null }>(join(projects, '.innotitan', 'desktop.json'));
  const fileIds = meta?.fileIds ?? {};
  const keep: string[] = [];
  for (const entry of await readdir(projects, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(projects, entry.name, '.innotitan', 'project.json'))) keep.push(entry.name);
  }
  const files = (await listFiles(projects)).filter((path) => !keep.includes(path.split('/')[0]!));
  const sources: Record<string, string> = {};
  for (const path of files.filter(isScad)) sources[path] = (await readText(at(projects, path))) ?? '';
  const talked = new Set(conversations.map(conversationProject));
  const plans = (await json<Record<string, object>>(join(projects, '.innotitan', 'part-plans.json'))) ?? {};

  const taken = new Set(keep);
  const ids = new Set<string>();
  const moved: MovedProject[] = [];
  await mkdir(staging, { recursive: true });
  for (const plan of planProjects(files, sources, (path) => talked.has(fileIds[path] ?? ''))) {
    const info = await stat(at(projects, plan.target));
    const created = info.birthtimeMs > 0 ? info.birthtime : info.mtime;
    const key = newProjectKey((candidate) => taken.has(candidate), created);
    taken.add(key);
    const recorded = fileIds[plan.target];
    const id = typeof recorded === 'string' && recorded && !ids.has(recorded) ? recorded : randomUUID();
    ids.add(id);
    const root = join(staging, key);
    for (const [from, to] of Object.entries(plan.files)) {
      const target = resolveInProject(root, to);
      if (!target) throw new Error(`路径无效：${to}`);
      await mkdir(dirname(target), { recursive: true });
      await cp(at(projects, from), target, { preserveTimestamps: true });
    }
    await updateProjectState(root, {
      id,
      name: oldName(plan.target),
      nameSource: 'default',
      renderTarget: plan.entry,
      createdAt: created.toISOString(),
    });
    const partPlan = plans[plan.target];
    if (partPlan) {
      const text = JSON.stringify({ [plan.entry]: { ...partPlan, target: plan.entry } }, null, 2);
      await writeAtomic(join(root, '.innotitan', 'part-plans.json'), text);
    }
    moved.push({ key, id, ...plan });
  }
  const last = meta?.renderTarget;
  const active = moved.find((project) => project.target === last) ?? moved.find((project) => last && last in project.files);
  return {
    version: 1,
    stamp: new Date().toISOString().replace(/[:.]/g, '-'),
    oldRoot: await realpath(projects),
    keep,
    projects: moved,
    active: active?.key ?? (last && keep.includes(last.split('/')[0]!) ? last.split('/')[0]! : null),
  };
}

/** 以前显示的名字：文件名；导入的项目包是目录名。界面存着的名字由界面换上。 */
function oldName(target: string): string {
  const [folder, file] = target.split('/').slice(-2);
  if (file === 'main.scad' && folder!.startsWith('import-')) return folder!.slice('import-'.length);
  return (file ?? folder!).replace(/\.scad$/i, '');
}

/** 内核的会话按项目目录找：把指向旧目录的改到各自的新目录。改之前留一份。 */
async function moveSessions(
  dataHome: string,
  journal: Journal,
  conversations: Conversations
): Promise<void> {
  const dir = join(dataHome, 'sessions');
  const saved = join(dataHome, 'backups', `sessions-${journal.stamp}`);
  const root = await realpath(join(dataHome, 'projects'));
  const owner = new Map(conversations.map((record) => [record.threadId, conversationProject(record)]));
  for (const name of await readdir(dir).catch(() => [])) {
    if (!name.endsWith('.jsonl')) continue;
    const raw = await readFile(join(dir, name), 'utf8');
    const end = raw.indexOf('\n');
    const head = parseLine(end < 0 ? raw : raw.slice(0, end));
    if (head?.type !== 'thread' || typeof head.projectRoot !== 'string' || !samePath(head.projectRoot, journal.oldRoot)) continue;
    const lines = raw.split('\n');
    const targets = lines
      .filter((line) => line.startsWith('{"type":"renderTarget"'))
      .map((line) => String(parseLine(line)?.path ?? ''));
    const id = owner.get(String(head.threadId));
    const last = targets.at(-1) ?? '';
    const project =
      journal.projects.find((item) => item.id === id) ??
      journal.projects.find((item) => item.target === last) ??
      journal.projects.find((item) => last in item.files);
    if (!project) continue;
    head.projectRoot = kernelPath(join(root, project.key));
    lines[0] = JSON.stringify(head);
    for (const [index, line] of lines.entries()) {
      if (index === 0 || !line.startsWith('{"type":"renderTarget"')) continue;
      const value = parseLine(line);
      if (value) lines[index] = JSON.stringify({ ...value, path: project.files[String(value.path)] ?? project.entry });
    }
    await mkdir(saved, { recursive: true });
    if (!existsSync(join(saved, name))) await cp(join(dir, name), join(saved, name), { preserveTimestamps: true });
    const { atime, mtime } = await stat(join(dir, name));
    await writeAtomic(join(dir, name), lines.join('\n'));
    await utimes(join(dir, name), atime, mtime); // 会话列表按时间排。
  }
}

function parseLine(line: string): Record<string, unknown> | null {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function copyLedgers(dataHome: string, journal: Journal): Promise<void> {
  const dir = join(dataHome, 'modeling');
  const root = await realpath(join(dataHome, 'projects'));
  for (const project of journal.projects) {
    for (const [from, to] of Object.entries(project.files)) {
      const old = join(dir, ledgerName(journal.oldRoot, from));
      const next = join(dir, ledgerName([root, project.key].join(sep), to));
      if (existsSync(old) && !existsSync(next)) await cp(old, next, { preserveTimestamps: true });
    }
  }
}
