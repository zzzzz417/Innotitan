// 项目文件和磁盘同步。Web 端的项目文件存在浏览器里并同步到云端；桌面端一个目录一个项目，所有项目的文件
// 放在界面的同一棵树上，路径是 `<项目键>/<相对路径>`，内核的对话只在自己那个项目的目录里工作：
//
// - 启动时全部读进来（`loadWorkspaceSnapshot`），界面照 Web 端的恢复流程放进 projectStore。
// - 界面里的修改（编辑器、导入、重命名、删除）防抖后写回磁盘（`scheduleWorkspaceFlush`）。
// - 内核改了文件（模型的编辑）推 `project/filesChanged`，读回来更新 projectStore；
//   应用外面改的，窗口回到前面时读回来。
//
// `disk` 记着磁盘上现在是什么，两个方向都先对它比较，读回来的内容不会再写一遍。
// 只有项目还在时才删它的文件：文件树整个换掉、项目从列表里去掉，都不会动磁盘。

import { activateProjectPreviewTarget } from '@ui/services/projectPreviewActivation';
import { isProjectDeleted } from '@ui/services/projectLifecycle';
import { getStoredProjectName, setProjectDisplayName } from '@ui/stores/projectMetadataStore';
import { getProjectState, getProjectStore } from '@ui/stores/projectStore';
import { getRenderArtifactState } from '@ui/stores/renderArtifactStore';
import { requestRender } from '@ui/stores/renderRequestStore';
import { workspaceStore } from '@ui/stores/workspaceStore';
import { createRandomId } from '@ui/utils/randomId';
import type { OpenedProject, ProjectInfo, ProjectPatch, WorkspaceSnapshot } from '../../shared/bridge';
import { newProjectKey, splitPath } from '../../shared/projectKey';
import { clearChanged, filesChanged } from './filesPanel';
import { desktopBridge, onNotification } from './kernel';
import { showProjectName, storedName, uniqueName } from './projectNames';
import { currentKey, entryOf, listEntries, mainOf, projects, setCurrentPath } from './projectPaths';

const FLUSH_DELAY_MS = 300;

let snapshot: WorkspaceSnapshot | null = null;
const disk = new Map<string, string>();
let diskFolders = new Set<string>();
/** 上次同步时 projectStore 里的文件：只删这些里后来没有了的，启动前的空状态不会删掉磁盘上的文件。 */
let syncedPaths = new Set<string>();
/** 正在删、已经删了的项目：不再往里写。 */
const removing = new Set<string>();
const removals = new Set<Promise<void>>();
/** 零散文件归进项目后的新路径：对话开始时记的可能还是旧的。 */
const moved = new Map<string, string>();
let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> | null = null;
let again = false;
let lastError: string | null = null;
const listeners = new Set<() => void>();

const keyOf = (path: string): string => splitPath(path)?.key ?? '';

/** `invoke` 的错误前面有一段英文，只留原话。 */
export function bridgeMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '');
}

/** 启动时读一次磁盘；界面渲染前调用，之后 `workspaceSnapshot()` 同步可用。 */
export async function loadWorkspaceSnapshot(): Promise<WorkspaceSnapshot> {
  snapshot = await desktopBridge().workspace.load().catch((error: unknown) => {
    throw new Error(bridgeMessage(error));
  });
  projects.clear();
  disk.clear();
  for (const project of snapshot.projects) await register(project);
  for (const [path, content] of Object.entries(snapshot.files)) disk.set(path, content);
  diskFolders = new Set(snapshot.folders);
  return snapshot;
}

export function workspaceSnapshot(): WorkspaceSnapshot | null {
  return snapshot;
}

/** 登记一个磁盘上的项目。以前删过、移除过的 ID 不能再用，换一个新的。 */
async function register(project: ProjectInfo): Promise<ProjectInfo> {
  const info = isProjectDeleted(project.id)
    ? await desktopBridge().workspace.saveProject(project.key, { id: createRandomId() })
    : project;
  projects.set(info.key, info);
  showProjectName(info);
  return info;
}

/** 界面恢复完后开始写盘（之前 projectStore 里只是启动时的临时内容）。 */
export function startWorkspaceSync(): void {
  if (started) return;
  started = true;
  setCurrentPath(getProjectState().renderTargetPath);
  getProjectStore().subscribe((state, previous) => {
    setCurrentPath(state.renderTargetPath);
    if (state.contentVersion !== previous.contentVersion || state.renderTargetPath !== previous.renderTargetPath) {
      scheduleWorkspaceFlush();
    }
  });
  scheduleWorkspaceFlush(0);
}

export function scheduleWorkspaceFlush(delay = FLUSH_DELAY_MS): void {
  if (!started) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void flushWorkspace().catch(() => undefined);
  }, delay);
}

/** 把 projectStore 的当前内容写到磁盘；开始对话前调用，内核读到的是最新的文件。 */
export async function flushWorkspace(): Promise<void> {
  if (!started) return;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (running) {
    again = true;
    await running;
    if (!again) return;
  }
  again = false;
  running = writeOnce().finally(() => {
    running = null;
  });
  await running;
  if (again) await flushWorkspace();
}

/** 关窗口前：文件写完，删掉的项目也处理完。 */
export async function flushBeforeClose(): Promise<void> {
  await flushWorkspace().catch(() => undefined);
  await Promise.all(removals);
}

/**
 * 没有归进项目的零散文件（第一次打开时的 main.scad、删光后的那个空的）放进一个新项目的目录；
 * 不是模型的放进正在看的项目。
 */
function adoptLooseFiles(): void {
  const store = getProjectStore().getState();
  const loose = Object.keys(getProjectState().files).filter((path) => !path.includes('/'));
  for (const path of loose.sort((a, b) => Number(b.endsWith('.scad')) - Number(a.endsWith('.scad')))) {
    const model = path.toLowerCase().endsWith('.scad');
    const key = model ? newProjectKey((candidate) => projects.has(candidate)) : currentKey();
    if (!key) continue;
    const target = model ? `${key}/main.scad` : `${key}/${path}`;
    const { files, renderTargetPath } = getProjectState();
    if (files[target]) continue;
    if (model && !getStoredProjectName(files[path]!.id)) {
      setProjectDisplayName(files[path]!.id, uniqueName('new_project', files[path]!.id), { source: 'system' });
    }
    store.renameFile(path, target);
    moved.set(path, target);
    const workspace = workspaceStore.getState();
    for (const tab of workspace.tabs) if (tab.projectPath === path) workspace.renameTab(tab.id, target, target);
    getRenderArtifactState().clearArtifactsForTarget(path);
    if (renderTargetPath === path) requestRender('tab_switch', { renderTargetPath: target });
  }
}

async function writeOnce(): Promise<void> {
  const { workspace } = desktopBridge();
  adoptLooseFiles();
  const state = getProjectState();
  const entries = new Map(listEntries(state.files).map((path) => [keyOf(path), path]));
  const live = (path: string) => entries.has(keyOf(path)) && !removing.has(keyOf(path));
  let failed: unknown = null;
  // 一个项目写不了（文件夹被移走）不能耽误别的。
  const attempt = async (step: () => Promise<void>) => {
    try {
      await step();
    } catch (error) {
      failed ??= error;
    }
  };
  for (const [path, file] of Object.entries(state.files)) {
    if (disk.get(path) === file.content || !live(path)) continue;
    await attempt(async () => {
      await workspace.write(path, file.content);
      disk.set(path, file.content);
    });
  }
  for (const key of entries.keys()) {
    if (!key || removing.has(key)) continue;
    await attempt(async () => {
      // 上面写文件时主文件可能换过，用现在的。
      const { files } = getProjectState();
      const path = entryOf(key, files);
      if (path) await saveInfo(key, path, files[path]!.id);
    });
  }
  const kept = new Set<string>();
  for (const path of syncedPaths) {
    if (state.files[path] || !disk.has(path)) continue;
    if (!live(path)) {
      disk.delete(path); // 项目不在界面上了，文件留着。
      continue;
    }
    await attempt(async () => {
      kept.add(path);
      await workspace.remove(path);
      disk.delete(path);
      kept.delete(path);
    });
  }
  const folders = new Set(state.emptyFolders.filter((folder) => folder.includes('/') && live(folder)));
  for (const folder of folders) if (!diskFolders.has(folder)) await attempt(() => workspace.mkdir(folder));
  for (const folder of diskFolders) {
    const used = folders.has(folder) || Object.keys(state.files).some((path) => path.startsWith(`${folder}/`));
    if (!used && live(folder)) await attempt(() => workspace.rmdir(folder));
  }
  diskFolders = folders;
  syncedPaths = new Set([...Object.keys(state.files), ...kept]);
  const active = state.renderTargetPath ? keyOf(state.renderTargetPath) : '';
  if (active && !removing.has(active)) await attempt(() => workspace.setActive(active));
  if (failed) {
    setError(bridgeMessage(failed));
    throw failed;
  }
  setError(null);
}

/** 项目信息变了就写进它的 project.json。 */
async function saveInfo(key: string, path: string, id: string): Promise<void> {
  const known = projects.get(key);
  const next: Required<ProjectPatch> = { id, entry: splitPath(path)!.inner, ...storedName(id, path) };
  const patch = Object.fromEntries(
    Object.entries(next).filter(([field, value]) => known?.[field as keyof ProjectPatch] !== value)
  ) as ProjectPatch;
  if (Object.keys(patch).length) projects.set(key, await desktopBridge().workspace.saveProject(key, known ? patch : next));
}

function setError(error: string | null): void {
  if (error === lastError) return;
  lastError = error;
  for (const listener of listeners) listener();
}

export function workspaceError(): string | null {
  return lastError;
}

export function onWorkspaceStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 这个文件属于哪个项目：目录（内核的 `projectRoot`）和项目里的路径。先写过盘才有。 */
export function locateProject(path: string | null): { root: string; inner: string } {
  const full = path === null ? getProjectState().renderTargetPath : (moved.get(path) ?? path);
  const parts = full ? splitPath(full) : null;
  const project = parts && projects.get(parts.key);
  if (!project) throw new Error('这个项目还没有存到磁盘上，稍后再试');
  return { root: project.root, inner: parts.inner };
}

/** 内核在 Windows 上报的路径以 `\\?\` 开头。 */
const plainRoot = (root: string) => root.replace(/^\\\\\?\\/, '').toLowerCase();

/**
 * 磁盘上的文件变了：读回来放进 projectStore（不会再写回去），并刷新预览。
 * Web 端由它自己的编辑工具请求预览，桌面端工具在内核里跑，得在这里请求。
 */
export async function applyDiskChanges(
  changed: readonly string[],
  removed: readonly string[],
  { keepEdits = false } = {}
): Promise<void> {
  const contents = changed.length ? await desktopBridge().workspace.read([...changed]) : {};
  const store = getProjectStore().getState();
  const target = getProjectState().renderTargetPath;
  const touched = new Set<string>();
  const edited: string[] = [];
  const present = (path: string) => projects.has(keyOf(path)) && !removing.has(keyOf(path));
  for (const path of changed) {
    const text = contents[path];
    if (text === null || text === undefined || !present(path)) continue; // 二进制或太大的文件只留在磁盘上。
    const current = getProjectState().files[path];
    if (keepEdits && current && current.content !== disk.get(path)) continue; // 界面里也改了还没写：以界面的为准。
    disk.set(path, text);
    syncedPaths.add(path);
    if (current?.content === text) continue;
    if (current) store.updateFileContent(path, text);
    else store.addFile(path, text);
    store.markFileSaved(path, text);
    store.setCustomizerBase(path, text); // 参数面板的“恢复默认”回到这一版，不是更早的。
    touched.add(keyOf(path));
    edited.push(path);
  }
  for (const path of removed) {
    // 入口文件不见了先留在界面上，不然整个项目会从列表里消失。
    if (!present(path) || entryOf(keyOf(path), getProjectState().files) === path) continue;
    disk.delete(path);
    syncedPaths.delete(path);
    if (!getProjectState().files[path]) continue;
    leaveFile(path);
    store.removeFile(path);
    touched.add(keyOf(path));
  }
  if (changed.length || removed.length) filesChanged(edited, getProjectState().renderTargetPath);
  // 只重画正在看的文件，改了别的不跳过去。
  if (target && touched.has(keyOf(target)) && getProjectState().renderTargetPath === target) {
    requestRender('ai_edit', { immediate: true, renderTargetPath: target });
  }
}

/** 文件要没了：正在看它就回到主文件，关掉它的标签页。 */
function leaveFile(path: string): void {
  const { files, renderTargetPath } = getProjectState();
  const main = mainOf(path, files);
  if (main === path) return;
  if (main && renderTargetPath === path) activateProjectPreviewTarget(main);
  const workspace = workspaceStore.getState();
  for (const tab of workspace.tabs) if (tab.projectPath === path && workspace.tabs.length > 1) workspace.closeTabLocal(tab.id);
  clearChanged((changed) => changed === path);
}

/**
 * 换项目的主文件：项目 ID 跟着换过去（对话、名字都按它记），预览也换过去。
 * 用户在列表里选的，或者模型调了 `set_render_target`。
 */
export async function setMainFile(path: string): Promise<void> {
  const { key, inner } = splitPath(path)!;
  if (!getProjectState().files[path]) await applyDiskChanges([path], []); // 模型刚建的，还没读进来。
  await flushWorkspace();
  const before = projects.get(key);
  if (!before || !getProjectState().files[path]) throw new Error(`项目里没有 ${inner}`);
  // 先存好再换界面上的，中间没有别的写入会看到换了一半的样子。
  const saved = await desktopBridge().workspace.saveProject(key, { entry: inner });
  const { files, contentVersion } = getProjectState();
  const old = entryOf(key, files);
  projects.set(key, saved);
  if (old && old !== path) {
    getProjectStore().setState({
      files: { ...files, [old]: { ...files[old]!, id: files[path]!.id }, [path]: { ...files[path]!, id: files[old]!.id } },
      contentVersion: contentVersion + 1,
    });
  }
  if (currentKey() === key) activateProjectPreviewTarget(path);
}

let refreshing = false;

/** 窗口回到前面时，把应用外面的修改读回来。 */
async function refreshFromDisk(): Promise<void> {
  if (!started || refreshing) return;
  refreshing = true;
  try {
    const { changed, removed } = await desktopBridge().workspace.changes();
    await applyDiskChanges(changed, removed, { keepEdits: true });
  } finally {
    refreshing = false;
  }
}

/** 订阅内核的文件变化和窗口回到前面。 */
export function installDiskWatcher(): () => void {
  const report = (error: unknown) => console.error('[workspace] 读回磁盘上的修改失败：', error);
  const onFocus = () => void refreshFromDisk().catch(report);
  window.addEventListener('focus', onFocus);
  const stop = onNotification('project/filesChanged', (params) => {
    const root = plainRoot(params.projectRoot);
    const project = [...projects.values()].find((item) => plainRoot(item.root) === root);
    if (!project) return;
    const full = (path: string) => `${project.key}/${path}`;
    void applyDiskChanges(params.changed.map(full), params.removed.map(full)).catch(report);
  });
  return () => {
    window.removeEventListener('focus', onFocus);
    stop();
  };
}

// ---- 打开、移除项目 ----

function show(key: string): void {
  const entry = entryOf(key, getProjectState().files);
  if (!entry) return;
  workspaceStore.getState().hideWelcomeScreen();
  activateProjectPreviewTarget(entry);
}

async function addOpened({ project: info, files, folders }: OpenedProject): Promise<void> {
  removing.delete(info.key);
  const project = await register(info);
  const ids = Object.fromEntries(
    Object.keys(files).map((path) => [path, path === `${project.key}/${project.entry}` ? project.id : createRandomId()])
  );
  for (const [path, content] of Object.entries(files)) {
    disk.set(path, content);
    syncedPaths.add(path);
  }
  for (const folder of folders) diskFolders.add(folder);
  const store = getProjectStore().getState();
  store.addFiles(files, ids);
  for (const [path, content] of Object.entries(files)) store.markFileSaved(path, content);
}

/** 让用户选一个文件夹当项目打开。`relocate` 是找不到的那个项目，换到新位置。 */
export async function openFolder(relocate?: string): Promise<boolean> {
  await flushWorkspace().catch(() => undefined);
  let result;
  try {
    result = await desktopBridge().workspace.openFolder(relocate);
  } catch (error) {
    throw new Error(bridgeMessage(error));
  }
  if (!result) return false;
  if (result.opened) await addOpened(result.opened);
  show(result.key);
  return true;
}

/** 当前名字是这个的项目，删除前的提示用。 */
export function projectsNamed(name: string): ProjectInfo[] {
  return [...projects.values()].filter((project) => storedName(project.id, `${project.key}/${project.entry}`).name === name);
}

export const isExternalProject = (path: string): boolean => projects.get(keyOf(path))?.external ?? false;

export const revealProject = (path: string): void => void desktopBridge().workspace.reveal(keyOf(path));

export const revealFile = (path: string): Promise<void> => desktopBridge().workspace.reveal(keyOf(path), splitPath(path)!.inner);

/** 先把入口以外的文件从界面上拿掉，入口由界面自己删；从这时起不再往这个目录里写。 */
export function beginProjectRemoval(fileId: string): void {
  const { files } = getProjectState();
  const entry = Object.keys(files).find((path) => files[path]!.id === fileId);
  const key = entry ? keyOf(entry) : '';
  if (!key) return;
  removing.add(key);
  const store = getProjectStore().getState();
  for (const path of Object.keys(files)) {
    if (path === entry || !path.startsWith(`${key}/`)) continue;
    leaveFile(path);
    store.removeFile(path);
  }
}

/** 入口也从界面上去掉之后：默认位置的移到回收站，打开的文件夹只从列表里去掉。 */
export function finishProjectRemoval(entry: string): void {
  const key = keyOf(entry);
  if (!key) return;
  removing.add(key);
  getProjectStore().getState().removeFolder(key);
  const job = (async () => {
    await running?.catch(() => undefined);
    for (const path of [...disk.keys()]) if (path.startsWith(`${key}/`)) disk.delete(path);
    for (const path of [...syncedPaths]) if (path.startsWith(`${key}/`)) syncedPaths.delete(path);
    for (const folder of [...diskFolders]) if (folder.startsWith(`${key}/`)) diskFolders.delete(folder);
    try {
      await desktopBridge().workspace.removeProject(key);
    } catch (error) {
      const { toast } = await import('sonner');
      toast.error(`项目目录没有移到回收站：${bridgeMessage(error)}`);
    }
    projects.delete(key);
  })();
  removals.add(job);
  void job.finally(() => removals.delete(job));
}
